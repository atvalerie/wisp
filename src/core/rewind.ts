// What a rewind hides of a session's log, and where each agent's conversation goes back to (kb/rewind.md).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentId, Event, RewindPoint, SessionId } from "../protocol.ts";

/** Where a backend's conversation stood when a turn ended: its own id, and its own point in it. */
export type ConversationPoint = { conversation: string; at: string };

/** What the session keeps beside its log for rewinds. */
type Stored = {
  /** Each agent's points, by the seq of the `turn_ended` they came with. */
  points: Record<AgentId, Record<string, ConversationPoint>>;
  /** Conversations to fork at a point the next time each agent starts. */
  fork: Record<AgentId, string>;
  /** What the last rewind replaced, to take it back. */
  undo?: { rewound: number; resumes: Record<AgentId, string>; fork: Record<AgentId, string> };
};

/** Points kept per agent: more than the prompts whose files are kept. */
const KEEP_POINTS = 300;

/** Whether an event is hidden by a rewind not taken back, by seq. A `rewound` event is never hidden itself. */
export function hiddenBy(events: readonly Event[]): (seq: number) => boolean {
  const ranges = new Map<number, number>();
  for (const e of events) {
    if (e.type === "rewound") ranges.set(e.seq, e.to);
    if (e.type === "rewind_undone") ranges.delete(e.rewound);
  }
  const spans = [...ranges].map(([end, from]) => [from, end] as const);
  return (seq) => spans.some(([from, end]) => seq >= from && seq < end);
}

/** The events a person still sees, in order. */
export function visible(events: readonly Event[]): Event[] {
  const hidden = hiddenBy(events);
  return events.filter((e) => !hidden(e.seq));
}

/** A person's prompts that are still seen, newest first. */
export function rewindPoints(events: readonly Event[], saved: (seq: number) => boolean): RewindPoint[] {
  return visible(events)
    .flatMap((e) =>
      e.type === "prompt" && e.by.kind === "user"
        ? [{ seq: e.seq, at: e.at, by: e.by.name, text: [...e.text].slice(0, 200).join(""), saved: saved(e.seq) }]
        : [],
    )
    .reverse();
}

/** The last rewind, when it can still be taken back: nothing was prompted since. */
export function lastRewind(events: readonly Event[]): Extract<Event, { type: "rewound" }> | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type === "prompt" || e.type === "rewind_undone") return undefined;
    if (e.type === "rewound") return e;
  }
  return undefined;
}

/** The rewind state of one session, in `<data>/sessions/<id>.rewind.json`. */
export class RewindStore {
  private stored: Stored;

  constructor(private readonly path: string) {
    this.stored = empty();
    try {
      if (existsSync(path)) this.stored = { ...empty(), ...JSON.parse(readFileSync(path, "utf8")) };
    } catch {
      // Torn by a crash: what is lost is only how far back the agents can go.
    }
  }

  /** Keeps where `agent`'s conversation stood at the turn end at `seq`. */
  point(agent: AgentId, seq: number, point: ConversationPoint): void {
    const own = this.stored.points[agent] ?? {};
    this.stored.points[agent] = own;
    own[seq] = point;
    const seqs = Object.keys(own).map(Number);
    if (seqs.length > KEEP_POINTS) {
      for (const old of seqs.sort((a, b) => a - b).slice(0, seqs.length - KEEP_POINTS)) delete own[old];
    }
    this.save();
  }

  /** The point of `agent`'s last turn that ended before `to` and is still seen, if one was kept. */
  pointBefore(agent: AgentId, to: number, hidden: (seq: number) => boolean): ConversationPoint | undefined {
    const own = this.stored.points[agent] ?? {};
    const seq = Object.keys(own)
      .map(Number)
      .filter((s) => s < to && !hidden(s))
      .sort((a, b) => b - a)[0];
    return seq === undefined ? undefined : own[seq];
  }

  /** Every conversation of `agent` wisp kept a point in or went back from, newest first. */
  conversations(agent: AgentId): string[] {
    const own = this.stored.points[agent] ?? {};
    const byTurn = Object.keys(own)
      .map(Number)
      .sort((a, b) => b - a)
      .map((seq) => own[seq]!.conversation);
    const undone = this.stored.undo?.resumes[agent];
    return [...new Set([...byTurn, ...(undone ? [undone] : [])])];
  }

  /** The point to fork `agent`'s conversation at when it next starts. */
  forkOf(agent: AgentId): string | undefined {
    return this.stored.fork[agent];
  }

  /** The agent started on a conversation of its own again. */
  forked(agent: AgentId): void {
    if (this.stored.fork[agent] === undefined) return;
    delete this.stored.fork[agent];
    this.save();
  }

  /** Sets where each agent goes on from, keeping what it replaces for `undo`. */
  rewound(rewound: number, before: Record<AgentId, string>, fork: Record<AgentId, string>): void {
    this.stored.undo = { rewound, resumes: before, fork: this.stored.fork };
    this.stored.fork = fork;
    this.save();
  }

  /** What the rewind at seq `rewound` replaced, if it is the one kept. */
  undoOf(rewound: number): { resumes: Record<AgentId, string>; fork: Record<AgentId, string> } | undefined {
    const undo = this.stored.undo;
    return undo?.rewound === rewound ? undo : undefined;
  }

  undone(fork: Record<AgentId, string>): void {
    this.stored.undo = undefined;
    this.stored.fork = fork;
    this.save();
  }

  private save(): void {
    writeFileSync(this.path, JSON.stringify(this.stored), { mode: 0o600 });
  }
}

const empty = (): Stored => ({ points: {}, fork: {} });

export function rewindPath(data: string, id: SessionId): string {
  return join(data, "sessions", `${id}.rewind.json`);
}
