import type { CoreMessage, Event, SessionId } from "../protocol.ts";
import { LOW_WATER, type Peer } from "./peer.ts";
import { type Subscriber, WispError } from "./session.ts";

/** What a feed reads of a session: its id and its log, which only grows. */
export type FedSession = { id: SessionId; events: readonly Event[] };

/**
 * Sends a session's log to one peer from `from` on, as fast as the peer takes it, then follows it
 * live. `replayed` resolves once the events stored at attach time are queued. `outline`: how each
 * stored event goes, from `outliner`.
 */
export function feed(
  peer: Peer,
  session: FedSession,
  from: number,
  outline?: (event: Event) => Event | undefined,
): { subscriber: Subscriber; replayed: Promise<void> } {
  let next = from;
  const target = session.events.length;
  let done!: () => void;
  let cancel!: () => void;
  const replayed = new Promise<void>((resolve, reject) => {
    done = resolve;
    cancel = () => {
      reject(
        new WispError(
          "cancelled",
          "this replay was cut short: a later attach, a detach or the session's end replaced it",
        ),
      );
    };
  });

  function more() {
    const events = session.events;
    while (!peer.dead && next < events.length && peer.backlog() < LOW_WATER) {
      const stored = events[next]!;
      // Moved on before sending: a send can call `more` again.
      next++;
      const event = outline ? outline(stored) : stored;
      if (event) peer.send({ type: "event", session: session.id, event });
    }
    if (next >= target || peer.dead) done();
  }

  const subscriber: Subscriber = (message: CoreMessage) => {
    if (message.type === "event") {
      more();
      return;
    }
    // A lagging peer gets the finished message instead.
    if (message.type === "delta" && next < session.events.length) return;
    peer.send(message);
  };
  peer.pumps.set(session.id, { more, cancel });
  more();
  return { subscriber, replayed };
}
