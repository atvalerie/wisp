import { DRAFT_MAX, type SessionId } from "../protocol.ts";
import type { Peer } from "./peer.ts";
import { WispError } from "./session.ts";

type Open = { key: string; name: string; text: string };

/**
 * What each person attached to a session is typing now, sent to the others attached to it
 * (kb/drafts.md). Held in memory only: a draft is never an event.
 */
export class Drafts {
  private readonly open = new Map<SessionId, Map<Peer, Open>>();
  private readonly keys = new WeakMap<Peer, string>();

  constructor(
    private readonly peers: () => Iterable<Peer>,
    /** Someone's draft in `session` has text now. */
    private readonly typing?: (session: SessionId) => void,
  ) {}

  /** Someone attached has a draft open in `session`. */
  has(session: SessionId): boolean {
    return this.open.has(session);
  }

  /** `peer`'s draft for `session` is `text` now. An empty text ends it. */
  set(peer: Peer, session: SessionId, text: unknown): void {
    if (typeof text !== "string") throw new WispError("bad_request", "draft needs text");
    if (text.length > DRAFT_MAX) throw new WispError("too_large", `a draft is at most ${DRAFT_MAX} characters`);
    if (!peer.attached.has(session)) throw new WispError("bad_request", "attach to the session first");
    this.put(peer, session, text);
  }

  private put(peer: Peer, session: SessionId, text: string): void {
    const held = this.open.get(session) ?? new Map<Peer, Open>();
    const was = held.get(peer);
    if (was?.text === text || (!was && !text)) return;
    const draft = { key: this.keyOf(peer), name: nameOf(peer), text };
    if (text) held.set(peer, draft);
    else held.delete(peer);
    if (held.size) this.open.set(session, held);
    else this.open.delete(session);
    if (text) this.typing?.(session);
    for (const other of this.peers()) {
      if (other === peer || other.dead || !other.attached.has(session)) continue;
      other.send({ type: "draft", session, ...draft });
    }
  }

  /** The drafts open now, to a peer that just attached. */
  give(peer: Peer, session: SessionId): void {
    for (const [from, draft] of this.open.get(session) ?? []) {
      if (from !== peer) peer.send({ type: "draft", session, ...draft });
    }
  }

  /** `peer` sent its prompt or left the session: its draft ends for the others. */
  left(peer: Peer, session: SessionId): void {
    if (this.open.get(session)?.has(peer)) this.put(peer, session, "");
  }

  /** `peer` disconnected. */
  gone(peer: Peer): void {
    for (const [session, held] of [...this.open]) {
      if (held.has(peer)) this.put(peer, session, "");
    }
  }

  /** The session was deleted: nobody is attached to hear. */
  dropSession(session: SessionId): void {
    this.open.delete(session);
  }

  private keyOf(peer: Peer): string {
    let key = this.keys.get(peer);
    if (!key) {
      key = crypto.randomUUID().slice(0, 8);
      this.keys.set(peer, key);
    }
    return key;
  }
}

/** The name the others see: the device's, else the person's. */
function nameOf(peer: Peer): string {
  const by = peer.by;
  if (by.kind !== "user") return "wisp";
  return by.device?.name ?? by.name;
}
