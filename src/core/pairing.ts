import type { CoreMessage, Device, Hello, PendingDevice } from "../protocol.ts";
import { equalBytes, fromHex, toHex } from "../wire/bytes.ts";
import { deviceId, NONCE, pairingCode, pairingCommit } from "../wire/pairing.ts";
import { cleanName, printable } from "../wire/text.ts";
import type { DeviceStore, StoredDevice } from "./devices.ts";
import type { Peer } from "./peer.ts";

/** `pairingMs`: how long a ticket and a waiting device last. A ticket past `tickets` cancels the oldest. */
export type PairingLimits = {
  pairingMs: number;
  tickets: number;
  pending: number;
  pendingPerAddress: number;
  /** Digits of the code. Tests only, to make a match findable: the core itself never sets it. */
  codeDigits?: number;
};
export const PAIRING_LIMITS: PairingLimits = { pairingMs: 5 * 60_000, tickets: 4, pending: 8, pendingPerAddress: 2 };

/** A connection that finished the handshake. `settle` ends its deadline. */
export type ChannelPeer = Peer & { key: Uint8Array; hash: Uint8Array; address: string; settle?(): void };

export type Ticket = {
  id: Uint8Array;
  secret: Uint8Array;
  expiresAt: number;
  approver: boolean;
  worker?: boolean;
  reach?: "all" | "own";
  /** The pool its device joins as it pairs. */
  pool?: string;
};
/** A device pairing by code. Until it reveals its nonce, `code` is empty and it is not listed. */
export type Waiting = PendingDevice & {
  peer: ChannelPeer;
  timer: ReturnType<typeof setTimeout>;
  commit: Uint8Array;
  nonce: Uint8Array;
};

export type PairingAround = {
  user: string;
  coreKey: Uint8Array;
  note(line: string): void;
  /** Notes a refusal of a stranger, within the per-address log limit. */
  refused(address: string, line: string): void;
  addresses(guest: boolean): string[];
  /** Live channel peers, approved or waiting. */
  live(): Iterable<ChannelPeer>;
  local(message: CoreMessage): void;
  welcome(peer: Peer): void;
  forgotten?(id: string): void;
  /** The session a presented link opens, granted to `device` (kb/session-links.md). */
  linked?(presented: Hello["link"], device: string): string | undefined;
  /** A device a pool's ticket paired joins that pool, before it is welcomed. */
  joined?(pool: string, device: string): void;
  hasPool?(pool: string): boolean;
};

/** Who may pair, by ticket, by code or by key. */
export class Pairing {
  tickets: Ticket[] = [];
  readonly waiting = new Map<string, Waiting>();

  constructor(
    readonly store: DeviceStore,
    readonly around: PairingAround,
    readonly limits: PairingLimits = PAIRING_LIMITS,
  ) {}

  mayWork(peer: Peer): boolean {
    return peer.device !== undefined && this.store.byId(peer.device.id)?.worker === true;
  }

  /** True once per pairing: the first worker this device offers. Stored, so a restart does not repeat it. */
  firstOffer(peer: Peer): boolean {
    const d = peer.device && this.store.byId(peer.device.id);
    if (!d || d.offered) return false;
    this.store.update(d.id, { offered: true });
    return true;
  }

  /** A device a link let in has no stored entry, and reaches only what `own` does. */
  reachOf(peer: Peer): "all" | "own" {
    if (!peer.device) return "all";
    const stored = this.store.byId(peer.device.id);
    return stored ? (stored.reach ?? "all") : "own";
  }

  mayApprove(peer: Peer): boolean {
    if (peer.local) return true;
    const d = peer.device && this.store.byId(peer.device.id);
    return d?.approver === true && d.reach !== "own";
  }

  /** A ticket is burnt whatever follows. A device that is neither known nor holds one must commit to a nonce. */
  hello(peer: ChannelPeer, hello: Hello) {
    const name = cleanName(hello.pair?.name);
    const ticket = hello.pair?.ticket;
    const known = this.store.byKey(peer.key);
    const redeemed = ticket ? this.redeem(peer, ticket, name) : undefined;
    // A link opens its one session, to a paired device too. Nothing is stored for it.
    const linked = hello.link ? this.around.linked?.(hello.link, deviceId(peer.key)) : undefined;
    // A paired device keeps its own access when the link is off: only a visitor is turned away.
    if (hello.link && !linked && !known) {
      return this.refuse(peer, "this link doesn't work anymore: ask for a new one", "a session link that is off");
    }
    if (linked) peer.link = linked;
    if (linked && !known) {
      const visitor = { id: deviceId(peer.key), name: cleanName(hello.link?.name) ?? "a visitor" };
      peer.device = visitor;
      peer.by = { kind: "user", name: visitor.name, device: visitor };
      peer.settle?.();
      this.around.note(`a visitor "${printable(visitor.name)}" came in by the link of ${linked}`);
      this.around.welcome(peer);
      return;
    }
    if (known) {
      this.admit(peer, this.store.update(known.id, { lastSeen: Date.now() })!);
      return this.push();
    }
    if (ticket) {
      if (!redeemed) {
        return this.refuse(peer, "this ticket is not valid: ask for a new one", "a ticket that is not valid");
      }
      this.admit(peer, redeemed);
      return this.paired(redeemed, "ticket");
    }
    if (!hello.pair) {
      return this.refuse(peer, "this device is not paired", "an unknown device that does not offer to pair");
    }
    const commit = typeof hello.pair?.commit === "string" ? fromHex(hello.pair.commit) : undefined;
    if (commit?.length !== 32) {
      const message = "this device is not paired: use a ticket, or pair by code";
      return this.refuse(peer, message, "an unknown device without a commitment");
    }
    const fromHere = [...this.waiting.values()].filter((w) => w.address === peer.address).length;
    if (this.waiting.size >= this.limits.pending || fromHere >= this.limits.pendingPerAddress) {
      const message = "too many devices are waiting to pair: try again later";
      return this.refuse(peer, message, "too many devices waiting");
    }
    const pending = toHex(crypto.getRandomValues(new Uint8Array(6)));
    const at = Date.now();
    const timer = setTimeout(
      () => this.drop(pending, "the owner did not approve this device in time"),
      this.limits.pairingMs,
    );
    (timer as { unref?(): void }).unref?.();
    const nonce = crypto.getRandomValues(new Uint8Array(NONCE));
    const entry: Waiting = {
      pending,
      device: deviceId(peer.key),
      key: toHex(peer.key),
      ...(name ? { name } : {}),
      code: "",
      address: peer.address,
      at,
      expiresAt: at + this.limits.pairingMs,
      peer,
      timer,
      commit,
      nonce,
    };
    this.waiting.set(pending, entry);
    peer.send({ type: "pair_nonce", nonce: toHex(nonce) });
  }

  /** The device's reveal: checked against its commitment, then both sides show the code. */
  reveal(peer: ChannelPeer, nonce: unknown) {
    const w = [...this.waiting.values()].find((x) => x.peer === peer && !x.code);
    const theirs = typeof nonce === "string" ? fromHex(nonce) : undefined;
    if (!w || !theirs || theirs.length !== NONCE || !equalBytes(pairingCommit(theirs), w.commit)) {
      if (w) this.forget(w.pending);
      return this.refuse(peer, "the pairing nonce does not match its commitment", "a reveal that does not match");
    }
    w.code = pairingCode(peer.hash, theirs, w.nonce, this.limits.codeDigits);
    peer.settle?.();
    this.around.refused(peer.address, `device ${w.device} from ${printable(peer.address)} waits for approval`);
    peer.send({ type: "pending", code: w.code, expiresAt: w.expiresAt });
    this.push();
  }

  revealing(peer: Peer): boolean {
    return [...this.waiting.values()].some((w) => w.peer === peer && !w.code);
  }

  gone(peer: Peer) {
    for (const [id, w] of this.waiting) {
      if (w.peer === peer) this.drop(id);
    }
  }

  push() {
    this.toManagers(this.listing());
  }

  listing(): { type: "devices"; devices: Device[]; pending: PendingDevice[] } {
    this.sweep();
    const connected = new Set([...this.around.live()].flatMap((p) => (p.device ? [p.device.id] : [])));
    const devices: Device[] = this.store
      .list()
      .map(({ offered: _, ...d }) => ({ ...d, reach: d.reach ?? "all", connected: connected.has(d.id) }));
    const pending = [...this.waiting.values()]
      .filter((w) => w.code)
      .map(({ peer: _, timer: __, commit: ___, nonce: ____, ...w }) => w);
    return { type: "devices", devices, pending };
  }

  /** Burns the ticket whether the secret matches or not. */
  private redeem(
    peer: ChannelPeer,
    presented: { id: unknown; secret: unknown },
    name: string | undefined,
  ): StoredDevice | undefined {
    this.sweep();
    const id = typeof presented?.id === "string" ? fromHex(presented.id) : undefined;
    const secret = typeof presented?.secret === "string" ? fromHex(presented.secret) : undefined;
    const ticket = id ? this.tickets.find((t) => equalBytes(t.id, id)) : undefined;
    if (!ticket) return undefined;
    this.tickets = this.tickets.filter((t) => t !== ticket);
    if (!secret || !equalBytes(ticket.secret, secret)) {
      const from = printable(peer.address);
      this.around.refused(peer.address, `remote: a ticket was presented with a wrong secret from ${from}: it is burnt`);
      return undefined;
    }
    if (this.store.byKey(peer.key)) return undefined;
    const device = this.store.add(
      peer.key,
      name ?? `device ${deviceId(peer.key).slice(0, 6)}`,
      ticket.approver,
      ticket.worker === true,
      ticket.reach ?? "all",
    );
    if (ticket.pool) this.around.joined?.(ticket.pool, device.id);
    return device;
  }

  admit(peer: ChannelPeer, device: StoredDevice) {
    peer.device = { id: device.id, name: device.name };
    peer.by = { kind: "user", name: this.around.user, device: peer.device };
    peer.settle?.();
    this.around.welcome(peer);
  }

  paired(device: StoredDevice, how: "ticket" | "code" | "key", connected = how !== "key") {
    this.around.note(`device ${device.id} "${printable(device.name)}" paired by ${how}`);
    const { offered: _, ...shown } = device;
    this.toManagers({ type: "device_paired", device: { ...shown, reach: device.reach ?? "all", connected }, how });
    this.push();
  }

  private toManagers(message: CoreMessage) {
    this.around.local(message);
    for (const p of this.around.live()) {
      if (p.device && p.greeted && this.mayApprove(p)) p.send(message);
    }
  }

  private refuse(peer: ChannelPeer, message: string, logged: string) {
    this.around.refused(peer.address, `remote: refused ${printable(peer.address)}: ${logged}`);
    peer.send({ type: "error", code: "forbidden", message });
    peer.close();
  }

  drop(pending: string, why?: string) {
    const w = this.forget(pending);
    if (!w) return;
    if (why) {
      w.peer.send({ type: "error", code: "forbidden", message: why });
      w.peer.close();
    }
    if (w.code) this.push();
  }

  forget(pending: string): Waiting | undefined {
    const w = this.waiting.get(pending);
    if (!w) return undefined;
    clearTimeout(w.timer);
    this.waiting.delete(pending);
    return w;
  }

  sweep() {
    const now = Date.now();
    this.tickets = this.tickets.filter((t) => t.expiresAt > now);
  }

  stop() {
    for (const id of [...this.waiting.keys()]) this.forget(id);
  }
}
