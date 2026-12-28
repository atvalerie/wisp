import type { CoreMessage, PoolSeen, SessionId } from "../protocol.ts";
import type { Links } from "./links.ts";
import { type Peer, stopFeed } from "./peer.ts";
import type { Pools } from "./pools.ts";
import { seesSession } from "./reach.ts";
import type { Session } from "./session.ts";
import type { Shares } from "./shares.ts";

export type SightDeps = {
  sessions: Map<SessionId, Session>;
  pools: Pools;
  links?: Links;
  shares?: Shares;
  peers(): Iterable<Peer>;
  /** Only `own` peers see by pools: the rest see every session. */
  isOwn(peer: Peer): boolean;
  /** The owner's own devices, which see every pool (kb/owner-devices.md). */
  manages(peer: Peer): boolean;
  deviceName(id: string): string | undefined;
  /** A guest lost sight of a session it was attached to: its draft there ends (kb/drafts.md). */
  left?(peer: Peer, session: SessionId): void;
};

/** The pools `device` is in, each with the other members by name. */
export function poolsSeen(d: SightDeps, device: string): PoolSeen[] {
  return d.pools.of(device).map((p) => ({
    id: p.id,
    name: p.name,
    people: p.members.filter((m) => m !== device).map((m) => d.deviceName(m) ?? "a guest"),
  }));
}

/**
 * Runs `change`, then tells each connected guest what it gained or lost sight of: a session it
 * now sees arrives as `session`, one it no longer sees goes as `session_deleted` and its feed stops.
 * Its pools go as `my_pools`, the whole list to local peers as `pools`.
 */
export function reshaped(d: SightDeps, change: () => void): void {
  const guests = [...d.peers()].filter((p) => d.isOwn(p) && p.device);
  const before = new Map(guests.map((p) => [p, seen(d, p.device!.id)]));
  change();
  for (const peer of guests) {
    const device = peer.device!.id;
    const was = before.get(peer)!;
    const now = seen(d, device);
    for (const id of was) {
      if (now.has(id)) continue;
      const subscriber = peer.attached.get(id);
      if (subscriber) d.sessions.get(id)?.detach(subscriber);
      d.left?.(peer, id);
      peer.attached.delete(id);
      stopFeed(peer, id);
      peer.send({ type: "session_deleted", session: id });
    }
    for (const id of now) {
      if (!was.has(id)) peer.send({ type: "session", session: d.sessions.get(id)!.info() });
    }
    peer.send({ type: "my_pools", pools: poolsSeen(d, device) });
    peer.send({ type: "my_folders", folders: d.shares?.folders(device) ?? [] });
  }
  const all: CoreMessage = { type: "pools", pools: d.pools.list() };
  for (const peer of d.peers()) if (d.manages(peer)) peer.send(all);
}

function seen(d: SightDeps, device: string): Set<SessionId> {
  const out = new Set<SessionId>();
  for (const id of d.sessions.keys()) if (seesSession(d, id, device)) out.add(id);
  return out;
}
