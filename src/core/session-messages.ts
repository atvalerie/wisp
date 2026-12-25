import type { Actor, Event, PeerSession, SessionId } from "../protocol.ts";
import type { PreparedMessage, SessionMessages } from "./driver.ts";
import type { HandlerContext } from "./handler.ts";
import { seesSession } from "./reach.ts";
import type { Session } from "./session.ts";

const CORE: Actor = { kind: "core" };

type Around = Pick<HandlerContext, "sessions" | "hooks" | "pools" | "links" | "shares">;

/** The two sessions of a pair, in one order whichever sent. */
const pairOf = (a: SessionId, b: SessionId) => (a < b ? `${a} ${b}` : `${b} ${a}`);

const ref = (s: Session): PeerSession => ({ session: s.id, title: s.info().title || s.id });

/**
 * Messages between sessions' agents (kb/session-messages.md). `cap`: how many go between two
 * sessions before the rest wait for a person (kb/session-message-cap.md).
 */
export function sessionMessages(around: Around, cap: () => number) {
  /** Messages between each pair since a person last prompted either. In memory only. */
  const counts = new Map<string, number>();

  const guestDevice = (device: string | undefined) => !!device && around.hooks.deviceReach?.(device) === "own";

  /**
   * A guest's session reaches only what its guest sees. The owner's reach their own: not one a
   * guest started or that runs on a guest's computer, unless the two are linked already.
   */
  function reaches(from: Session, to: Session): boolean {
    if (from.linkedWith(to.id)) return true;
    if (guestDevice(from.starter)) return seesSession(around, to.id, from.starter!);
    return !guestDevice(to.starter) && !guestDevice(to.workerDevice) && !to.guests;
  }

  function reachable(self: Session): Session[] {
    return [...around.sessions.values()].filter((s) => s !== self && reaches(self, s));
  }

  /** In the same folder on the same computer. */
  const beside = (a: Session, b: Session) => {
    const x = a.info();
    const y = b.info();
    return x.cwd === y.cwd && (x.worker ?? "") === (y.worker ?? "");
  };

  function forSession(self: Session): SessionMessages {
    return {
      list(all) {
        const open = reachable(self).filter((s) => !s.info().archived && !s.blank);
        const shown = all ? open : open.filter((s) => beside(self, s) || self.linkedWith(s.id));
        const more = all ? 0 : open.length - shown.length;
        const rest = more ? `\n${more} more elsewhere: all: true lists them.` : "";
        if (!shown.length) return all || !more ? "No other session this one can message." : rest.trim();
        const lines = shown
          .sort((a, b) => Number(b.busy) - Number(a.busy) || b.info().updatedAt - a.info().updatedAt)
          .map((s) => describe(s, self.linkedWith(s.id)));
        return lines.join("\n") + rest;
      },
      prepare(to) {
        const all = reachable(self);
        const byId = all.find((s) => s.id === to);
        const titled = all.filter((s) => s.info().title === to);
        if (to === self.id) return { refused: "That is this session." };
        if (!byId && titled.length > 1)
          return { refused: `${titled.length} sessions are titled ${to}: name one by id.` };
        const target = byId ?? titled[0];
        if (!target) return { refused: `No session ${to} that this one can message. sessions lists them.` };
        return prepared(self, target);
      },
    };
  }

  function prepared(self: Session, target: Session): PreparedMessage {
    const name = `"${ref(target).title}"`;
    return {
      title: `message session ${name}`,
      linked: self.linkedWith(target.id),
      send(text, always) {
        if (around.sessions.get(target.id) !== target) return { ok: false, text: `The session ${name} is gone.` };
        if (always) {
          self.linkPeer(ref(target));
          target.linkPeer(ref(self));
        }
        const pair = pairOf(self.id, target.id);
        const sent = counts.get(pair) ?? 0;
        const held = sent >= cap();
        let how: ReturnType<Session["deliver"]>;
        try {
          how = target.deliver(ref(self), text, held);
        } catch (error) {
          return { ok: false, text: `The session ${name} did not take it: ${(error as Error).message}` };
        }
        if (!held) counts.set(pair, sent + 1);
        self.peerSent(ref(target), text, held);
        const to = `${name} (${target.id})`;
        if (how === "prompted") return { ok: true, text: `Sent to ${to}. Its agent starts on it now.` };
        if (how === "queued") return { ok: true, text: `Sent to ${to}. Its agent is working and reads it next.` };
        return {
          ok: true,
          text: `Held in ${to}: ${sent} messages went between these sessions since a person last prompted either. It goes once a person prompts or lets it through. Do not send it again.`,
        };
      },
    };
  }

  /**
   * A person prompted, or let a queue run: the pairs of that session start counting again, and
   * what they held goes on.
   */
  function recorded(session: Session, event: Event) {
    if (event.by.kind !== "user") return;
    if (event.type !== "prompt" && event.type !== "prompt_queued" && event.type !== "prompt_released") return;
    let any = false;
    for (const pair of [...counts.keys()]) {
      if (!pair.split(" ").includes(session.id)) continue;
      counts.delete(pair);
      any = true;
    }
    if (!any && event.type === "prompt_released") return;
    // After the event that called: a release records events of its own.
    queueMicrotask(() => {
      session.letThrough(CORE);
      for (const other of around.sessions.values()) if (other !== session) other.letThrough(CORE, session.id);
    });
  }

  return { forSession, recorded };
}

/** A session as `sessions` lists it: id, title, folder, agent and whether it works. */
function describe(session: Session, linked: boolean): string {
  const info = session.info();
  const agent = info.agents[0];
  const where = info.worker ? `${info.cwd} on ${info.worker}` : info.cwd;
  const state = session.busy ? "working" : "idle";
  const parts = [`${info.id}: ${info.title || "untitled"}`, where, agent?.backend ?? "", state];
  if (linked) parts.push("linked");
  return parts.filter(Boolean).join("   ");
}
