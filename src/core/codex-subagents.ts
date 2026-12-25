import type { CallId, SubagentId, SubagentOutcome } from "../protocol.ts";
import type { TokenUsage, Turn } from "./codex-types.ts";
import type { DriverOutput } from "./driver.ts";

type Spawn = { call: CallId; prompt: string; parent?: SubagentId };
type Child = Partial<Spawn> & {
  runs: number;
  /** Its id in the session: of the turn that runs, or of its last. */
  id?: SubagentId;
  open: boolean;
  startedAt: number;
  tokens: number;
  toolUses: number;
  model?: string;
  last?: string;
};

const MAX_DESCRIPTION = 200;
const MAX_SUMMARY = 2000;

/**
 * Codex's subagents as the session's events. Each is a thread of its own on the same connection, and
 * each turn it runs is one subagent of the session (kb/codex-subagents.md).
 */
export class CodexSubagents {
  private readonly spawning: Spawn[] = [];
  private readonly children = new Map<string, Child>();

  constructor(private readonly emit: (out: DriverOutput) => void) {}

  /** A spawn call began. Its thread is told only once it ran, and can speak before that. */
  spawns(spawn: Spawn) {
    this.spawning.push(spawn);
  }

  /** A spawn call ended, with the threads it made. */
  spawned(call: CallId, threads: string[], model: string | undefined) {
    const at = this.spawning.findIndex((s) => s.call === call);
    const spawn = at === -1 ? undefined : this.spawning.splice(at, 1)[0];
    for (const thread of threads) {
      const child = this.child(thread, spawn);
      if (!model || child.model) continue;
      child.model = model;
      if (child.id) this.emit({ type: "subagent_model", subagent: child.id, model });
    }
  }

  /** The subagent a thread is now, or was in its last turn. */
  of(thread: string): SubagentId {
    return this.children.get(thread)?.id ?? this.begins(thread);
  }

  /** A turn of a thread began. */
  begins(thread: string): SubagentId {
    const child = this.child(thread, this.children.has(thread) ? undefined : this.spawning[0]);
    if (child.open) return child.id!;
    child.open = true;
    child.runs++;
    child.id = child.runs === 1 ? thread : `${thread}:${child.runs}`;
    child.startedAt = Date.now();
    child.toolUses = 0;
    this.emit({
      type: "subagent_started",
      subagent: child.id,
      // Its later turns are not the call's any more: they stand where they happen.
      ...(child.call && child.runs === 1 ? { call: child.call } : {}),
      ...(child.parent ? { parent: child.parent } : {}),
      description: cut((child.prompt ?? "").split("\n")[0]!, MAX_DESCRIPTION),
      ...(child.model ? { model: child.model } : {}),
      background: true,
    });
    return child.id;
  }

  said(thread: string, text: string) {
    this.child(thread).last = text;
  }

  usedTool(thread: string) {
    const child = this.child(thread);
    child.toolUses++;
    this.progress(child);
  }

  spent(thread: string, usage: TokenUsage) {
    const child = this.child(thread);
    child.tokens = usage.total.totalTokens;
    this.progress(child);
    this.emit({
      type: "subagent_context",
      subagent: this.of(thread),
      usedTokens: usage.last.totalTokens,
      ...(usage.modelContextWindow ? { windowTokens: usage.modelContextWindow } : {}),
      ...(child.model ? { model: child.model } : {}),
    });
  }

  ended(thread: string, turn: Turn) {
    const outcomes: Record<string, SubagentOutcome> = { completed: "completed", interrupted: "stopped" };
    this.finish(this.child(thread), outcomes[turn.status] ?? "failed", turn.error?.message);
  }

  /** The process is gone, and its threads with it. */
  processEnded(why: string) {
    for (const child of this.children.values()) this.finish(child, "lost", why);
    this.children.clear();
    this.spawning.length = 0;
  }

  private child(thread: string, spawn?: Spawn): Child {
    let child = this.children.get(thread);
    if (!child) {
      child = { runs: 0, open: false, startedAt: 0, tokens: 0, toolUses: 0, ...spawn };
      this.children.set(thread, child);
    }
    return child;
  }

  private usage(child: Child) {
    return { tokens: child.tokens, toolUses: child.toolUses, durationMs: Date.now() - child.startedAt };
  }

  private progress(child: Child) {
    if (child.open) this.emit({ type: "subagent_progress", subagent: child.id!, usage: this.usage(child) });
  }

  private finish(child: Child, outcome: SubagentOutcome, message?: string) {
    if (!child.open) return;
    child.open = false;
    this.emit({
      type: "subagent_ended",
      subagent: child.id!,
      outcome,
      ...(message ? { message } : {}),
      ...(child.last ? { summary: cut(child.last, MAX_SUMMARY) } : {}),
      ...(child.model ? { model: child.model } : {}),
      usage: this.usage(child),
    });
    child.last = undefined;
  }
}

/** At most `max` code points. */
export function cut(text: string, max: number): string {
  const points = [...text];
  return points.length > max ? `${points.slice(0, max - 1).join("")}…` : text;
}
