import type { Request, Result } from "../protocol.ts";
import { fromHex } from "../wire/bytes.ts";
import { encodeTicket } from "../wire/pairing.ts";
import { cleanName, printable } from "../wire/text.ts";
import type { Pairing, Ticket } from "./pairing.ts";
import type { Peer } from "./peer.ts";
import { WispError } from "./session.ts";

const ADMIN = new Set([
  "list_devices",
  "approve_device",
  "reject_device",
  "revoke_device",
  "set_device",
  "create_ticket",
  "unpair",
  "introduce",
]);

export function isDeviceRequest(r: Request): boolean {
  return ADMIN.has(r.type);
}

/** Answers the requests that manage devices. Undefined for any other request. */
export function deviceRequest(pairing: Pairing, peer: Peer, r: Request): Result | undefined {
  if (!ADMIN.has(r.type)) return undefined;
  if (r.type === "unpair") return unpair(pairing, peer);
  if (!pairing.mayApprove(peer)) {
    throw new WispError("forbidden", "this device may not manage devices: an approver or the core's machine can");
  }
  // A lost approver phone must not leave a second approver, or a machine that takes work, behind it.
  const flag = (r as { approver?: unknown }).approver;
  const grants = r.type === "approve_device" || r.type === "create_ticket" || r.type === "set_device";
  if (!peer.local && grants && (r.type === "set_device" ? flag !== undefined : flag === true)) {
    const refusal = "only the core's machine may make a device an approver or change that flag: do it there";
    throw new WispError("forbidden", refusal);
  }
  const sets = r.type === "set_device" || r.type === "create_ticket";
  // An approver invites like the core's machine does (kb/owner-devices.md). Changing a paired device stays there.
  if (!peer.local && r.type === "set_device" && r.worker !== undefined) {
    throw new WispError("forbidden", "only the core's machine may let a device take work: do it there");
  }
  if (!peer.local && r.type === "set_device" && r.reach !== undefined) {
    throw new WispError("forbidden", "only the core's machine may set what a device reaches: do it there");
  }
  const limited = (r as { limited?: unknown }).limited;
  if (!peer.local && r.type === "set_device" && limited !== undefined) {
    throw new WispError("forbidden", "only the core's machine may limit a device: do it there");
  }
  if (sets && r.reach !== undefined && r.reach !== "all" && r.reach !== "own") {
    throw new WispError("bad_request", "reach is all or own");
  }
  const done: Result = { type: "done" };
  const approverFlag = (asked: unknown) => (typeof asked === "boolean" ? asked : peer.local);
  const { around, store } = pairing;
  switch (r.type) {
    case "list_devices":
      return pairing.listing();
    case "create_ticket": {
      pairing.sweep();
      if (pairing.tickets.length >= pairing.limits.tickets) pairing.tickets.shift();
      const ticket: Ticket = {
        id: crypto.getRandomValues(new Uint8Array(8)),
        secret: crypto.getRandomValues(new Uint8Array(16)),
        expiresAt: Date.now() + pairing.limits.pairingMs,
        approver: false,
        ...(r.worker === true ? { worker: true } : {}),
      };
      // A worker ticket is for someone else's machine unless the owner says it is theirs: `own` reach.
      const reach = r.reach ?? (r.worker === true ? "own" : "all");
      if (reach === "own" && r.approver === true) {
        throw new WispError("bad_request", "a device that reaches only its own sessions cannot be an approver");
      }
      ticket.approver = reach === "own" ? false : approverFlag(r.approver);
      if (reach === "own") ticket.reach = "own";
      if (r.pool !== undefined) {
        if (typeof r.pool !== "string" || reach !== "own") {
          throw new WispError("bad_request", "a pool invite is a guest's ticket for one pool");
        }
        if (!pairing.around.hasPool?.(r.pool)) throw new WispError("bad_request", "no such pool");
        ticket.pool = r.pool;
      }
      pairing.tickets.push(ticket);
      around.note(`ticket made by ${who(peer)}`);
      const encoded = encodeTicket({
        id: ticket.id,
        secret: ticket.secret,
        coreKey: around.coreKey,
        addresses: around.addresses(reach === "own"),
      });
      return { type: "ticket", ticket: encoded, expiresAt: ticket.expiresAt };
    }
    case "approve_device": {
      const name = cleanName(r.name);
      if (!name) throw new WispError("bad_request", "a device needs a name");
      if (typeof r.pending === "string") {
        const w = pairing.waiting.get(r.pending);
        if (!w?.code) {
          throw new WispError("bad_request", "no device waits under that id: it may have gone or expired");
        }
        pairing.forget(r.pending);
        const stored = store.byKey(w.peer.key);
        if (stored) {
          pairing.admit(w.peer, stored);
          return alreadyPaired(stored);
        }
        const device = store.add(w.peer.key, name, approverFlag(r.approver));
        pairing.admit(w.peer, device);
        pairing.paired(device, "code");
        return done;
      }
      const key = typeof r.key === "string" ? fromHex(r.key) : undefined;
      if (key?.length !== 32) {
        throw new WispError("bad_request", "approve_device needs pending, or key as 64 hex characters");
      }
      const stored = store.byKey(key);
      if (stored) return alreadyPaired(stored);
      const device = store.add(key, name, approverFlag(r.approver));
      renameLive(pairing, device.id, device.name);
      // A connection already waiting under this key is let in now, and no longer listed as waiting.
      const waiting = [...pairing.waiting.values()].filter((w) => w.key === device.key);
      for (const w of waiting) pairing.forget(w.pending);
      for (const w of waiting) pairing.admit(w.peer, device);
      pairing.paired(device, "key", waiting.length > 0);
      return done;
    }
    case "reject_device":
      if (!pairing.waiting.get(r.pending)?.code) {
        throw new WispError("bad_request", "no device waits under that id");
      }
      pairing.drop(r.pending, "the owner turned this device away");
      return done;
    case "revoke_device": {
      if (!store.remove(r.device)) throw new WispError("bad_request", `no device ${printable(r.device)}`);
      forgotten(pairing, r.device, `revoked by ${who(peer)}`);
      return done;
    }
    case "set_device": {
      const change: { name?: string; approver?: boolean; worker?: boolean; reach?: "all" | "own"; limited?: boolean } =
        {};
      if (r.name !== undefined) {
        const name = cleanName(r.name);
        if (!name) throw new WispError("bad_request", "a device needs a name");
        change.name = name;
      }
      if (r.approver !== undefined) {
        if (typeof r.approver !== "boolean") throw new WispError("bad_request", "approver is true or false");
        change.approver = r.approver;
      }
      if (r.reach !== undefined) change.reach = r.reach;
      const stored = store.byId(r.device);
      const approver = change.approver ?? stored?.approver;
      if (approver && (change.reach ?? stored?.reach ?? "all") === "own") {
        throw new WispError("bad_request", "a device that reaches only its own sessions cannot be an approver");
      }
      if (r.worker !== undefined) {
        if (typeof r.worker !== "boolean") throw new WispError("bad_request", "worker is true or false");
        change.worker = r.worker;
      }
      if (r.limited !== undefined) {
        if (typeof r.limited !== "boolean") throw new WispError("bad_request", "limited is true or false");
        change.limited = r.limited;
      }
      if (!store.update(r.device, change)) throw new WispError("bad_request", `no device ${printable(r.device)}`);
      if (change.name) renameLive(pairing, r.device, change.name);
      pairing.push();
      return done;
    }
  }
  return undefined;
}

function alreadyPaired(d: { id: string; name: string; approver: boolean }): Result {
  return { type: "already_paired", device: { id: d.id, name: d.name, approver: d.approver } };
}

/** A device removes its own pairing. Its other connections are cut, this one ends after the reply. */
function unpair(pairing: Pairing, peer: Peer): Result {
  const id = peer.device?.id;
  if (peer.local || !id) throw new WispError("bad_request", "only a paired device can unpair itself");
  if (!pairing.store.remove(id)) throw new WispError("bad_request", "this device is no longer paired");
  forgotten(pairing, id, "unpaired by itself", peer);
  setTimeout(() => peer.close(), 0);
  return { type: "done" };
}

function forgotten(pairing: Pairing, id: string, how: string, except?: Peer) {
  for (const p of pairing.around.live()) {
    if (p.device?.id === id && p !== except) p.drop(how);
  }
  pairing.around.forgotten?.(id);
  pairing.around.note(`device ${printable(id)} ${how}`);
  pairing.push();
}

/** `by.device` is the same object, so live connections act under the new name. */
function renameLive(pairing: Pairing, id: string, name: string) {
  for (const p of pairing.around.live()) {
    if (p.device?.id === id) p.device.name = name;
  }
}

function who(peer: Peer): string {
  return peer.device ? `device ${printable(peer.device.name)}` : "the core's machine";
}
