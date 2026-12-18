import type { SessionThreads } from "./driver.ts";
import { type HandlerContext, newSession, unshared } from "./handler.ts";
import type { Session } from "./session.ts";

/** How much of a thread's reply `threads` gives: in the list, and for one thread. */
export const REPLY_SHORT = 300;
export const REPLY_LONG = 8000;

/** What the agent of `parent` reaches of the core to start and read its threads (kb/agent-threads.md). */
export function threadsFor(ctx: HandlerContext, parent: Session): SessionThreads {
  const mine = () => [...ctx.sessions.values()].filter((s) => s.from === parent.id);
  return {
    refused() {
      if (parent.from) return "A thread cannot start threads of its own.";
      const w = parent.origin().worker;
      if (w && ctx.workers?.byName(w.name)?.device !== w.device) return `The computer ${w.name} is away.`;
      return undefined;
    },
    start(prompt, title) {
      const origin = parent.origin();
      const starter = parent.starter;
      const limited = starter && ctx.hooks.deviceLimited?.(starter) ? starter : undefined;
      const session = newSession(ctx, {
        cwd: origin.cwd,
        title: title ?? "",
        by: origin.by,
        like: parent.choices(),
        worker: origin.worker,
        limited,
        from: parent.id,
      });
      try {
        unshared(ctx, session);
        session.send({ kind: "agent", agent: "a1" }, undefined, prompt);
      } catch (error) {
        return { ok: false, text: `Thread ${session.id} was made but did not start: ${(error as Error).message}` };
      }
      return { ok: true, text: `Thread ${session.id} started: ${session.info().title}` };
    },
    read(thread) {
      const threads = mine();
      if (thread !== undefined) {
        const one = threads.find((s) => s.id === thread);
        return one ? describe(one, REPLY_LONG) : `This session started no thread ${thread}.`;
      }
      if (!threads.length) return "This session has started no threads.";
      return threads.map((s) => describe(s, REPLY_SHORT)).join("\n\n");
    },
  };
}

/** A thread as the agent reads it: id, title, where it stands, and its agent's latest reply. */
function describe(session: Session, max: number): string {
  const info = session.info();
  const lines = [`${info.id}: ${info.title}`, `  ${standing(session)}`];
  const reply = lastReply(session);
  if (reply) lines.push(`  Latest reply: ${cut(reply, max)}`);
  return lines.join("\n");
}

function standing(session: Session): string {
  const agent = session.info().agents[0];
  if (agent?.waiting) return "Waiting for the person to answer a question.";
  if (session.busy) return "Working.";
  if (agent?.state === "needs_login") return "Stopped: its account needs a sign-in.";
  const end = lastEnd(session);
  if (!end) return "Not started.";
  if (end.reason === "completed") return "Done.";
  return `Ended ${end.reason}${end.message ? `: ${end.message}` : ""}.`;
}

function lastEnd(session: Session): { reason: string; message?: string } | undefined {
  const events = session.events;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type === "turn_ended") return { reason: e.reason, ...(e.message ? { message: e.message } : {}) };
  }
  return undefined;
}

/** The main agent's latest message, not a subagent's. */
function lastReply(session: Session): string | undefined {
  const events = session.events;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type === "message" && !e.subagent && !e.parent) return e.text;
  }
  return undefined;
}

function cut(text: string, max: number): string {
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max).join("")} (cut, ${chars.length} characters in all)` : text;
}
