import type { AgentId, Event, SessionId } from "../protocol.ts";
import type { Session } from "./session.ts";

/** What idle compaction reads of the core. */
export type IdleAround = {
  /** The context in tokens at which an idle session compacts, undefined when it is off. */
  threshold(): number | undefined;
  sessions: ReadonlyMap<SessionId, Session>;
  /** Someone attached has a draft open in the session. */
  drafting(session: SessionId): boolean;
  /** The device's worker is connected now. */
  present(device: string): boolean;
  note(line: string): void;
};

/** How long before the cache expires the compaction starts: a twelfth of its life, at least a minute, at most a fifth. */
export function idleLead(ttl: number): number {
  return Math.min(ttl / 5, Math.max(60_000, ttl / 12));
}

/**
 * Compacts a session left idle with a large context shortly before the prompt cache its last turn
 * wrote expires, once per idle stretch (kb/idle-compact.md). Timers live in memory only.
 */
export class IdleCompaction {
  private readonly waiting = new Map<SessionId, { agent: AgentId; timer: ReturnType<typeof setTimeout> }>();
  /** Each agent's context as last recorded, by `session agent`. */
  private readonly used = new Map<string, number>();

  constructor(private readonly around: IdleAround) {}

  recorded(session: Session, event: Event): void {
    switch (event.type) {
      case "agent_context":
        this.used.set(`${session.id} ${event.agent}`, event.usedTokens);
        return;
      case "turn_ended":
        this.cancel(session.id);
        this.schedule(session, event.agent, event.reason);
        return;
      case "prompt":
      case "prompt_queued":
      case "rewound":
      case "rewind_undone":
      case "agent_profile":
        this.cancel(session.id);
        return;
      case "agent_model":
        // The cache is the model's own: one chosen now would not read it.
        if (event.by.kind === "user") this.cancel(session.id);
        return;
      case "session_archived":
        if (event.archived) this.cancel(session.id);
        return;
    }
  }

  /** Someone started typing in the session. */
  typing(session: SessionId): void {
    this.cancel(session);
  }

  stop(): void {
    for (const id of [...this.waiting.keys()]) this.cancel(id);
  }

  private cancel(session: SessionId): void {
    const waiting = this.waiting.get(session);
    if (!waiting) return;
    clearTimeout(waiting.timer);
    this.waiting.delete(session);
  }

  private schedule(session: Session, agentId: AgentId, reason: string): void {
    if (reason !== "completed" && reason !== "cancelled") return;
    const agent = session.agents.get(agentId);
    const ttl = agent?.cacheTtl;
    // The turn the core started is the compaction itself, or one like it: the stretch is over.
    if (!ttl || agent.turnBy?.kind === "core" || !this.large(session.id, agentId)) return;
    const timer = setTimeout(() => this.fire(session.id, agentId), ttl - idleLead(ttl));
    timer.unref?.();
    this.waiting.set(session.id, { agent: agentId, timer });
  }

  private large(session: SessionId, agent: AgentId): boolean {
    const threshold = this.around.threshold();
    const used = this.used.get(`${session} ${agent}`);
    return threshold !== undefined && used !== undefined && used >= threshold;
  }

  private fire(id: SessionId, agentId: AgentId): void {
    this.waiting.delete(id);
    const session = this.around.sessions.get(id);
    if (!session || !this.large(id, agentId) || !this.idle(session, agentId)) return;
    this.around.note(`${id} ${agentId} compacting while idle`);
    session.compactIdle(agentId);
  }

  /** Nobody uses the session and nobody else pays: the checks a timer set long ago makes again. */
  private idle(session: Session, agentId: AgentId): boolean {
    if (session.busy || session.guests || this.around.drafting(session.id)) return false;
    const info = session.info();
    if (info.archived || info.agents.some((a) => a.queued)) return false;
    const state = info.agents.find((a) => a.agent === agentId)?.state;
    if (state === undefined || state === "needs_login") return false;
    const device = session.workerDevice;
    return device === undefined || this.around.present(device);
  }
}
