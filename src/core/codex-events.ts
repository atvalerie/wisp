// What a Codex process tells of its threads, as the session's events: text, tool calls, results and
// tokens. The turn itself, its questions and its process are the driver's (codex.ts).

import type { CallId, SubagentId, Usage } from "../protocol.ts";
import { toolTitle } from "./claude-results.ts";
import { shownTool, WorkerChanges } from "./claude-worker.ts";
import { type Call, callsOf, resultsOf } from "./codex-items.ts";
import { CodexSubagents } from "./codex-subagents.ts";
import { fullName } from "./codex-tools.ts";
import type { Item, TokenUsage, Turn } from "./codex-types.ts";
import type { DriverContext } from "./driver.ts";
import { StreamRate, withStreamed } from "./stream-rate.ts";

// biome-ignore lint/suspicious/noExplicitAny: each notification has its own shape, read where it is handled
type Params = any;

export class CodexEvents {
  readonly subagents: CodexSubagents;
  readonly changes = new WorkerChanges();
  /** Calls a person was asked about: Codex says of them too that they were declined. */
  readonly asked = new Set<CallId>();
  /** The plan the running turn proposed, for the question at its end. */
  plan: string | undefined;
  /** What the running turn spent, its subagents' left out. */
  usage: Usage = emptyUsage();
  /** The main thread's generation speed (kb/tokens-per-second.md). */
  private readonly rate = new StreamRate();
  /** This response streamed reasoning text, so its reasoning tokens were timed. */
  private reasonedAloud = false;
  /** This response called a tool, whose arguments do not stream: its tokens are not all timed. */
  private calledTool = false;
  /** The context the last request filled. */
  context: { used: number; window: number } | undefined;
  /** Whether `/compact` asked for the compaction, else Codex made it by itself. */
  compactAsked = false;
  /** The context as a compaction found it: Codex tells the new size before the compaction's end. */
  private uncompacted: number | undefined;
  private readonly calls = new Map<string, Call[]>();
  /** The commands the main thread started in this turn and that have not ended. */
  readonly commands = new Set<string>();
  /** Commands told as stopped, whose own end may still come. */
  private readonly stopped = new Set<string>();
  /** The total each thread last reported: Codex repeats it when a thread is opened again. */
  private readonly totals = new Map<string, number>();
  private readonly summarised = new Set<string>();

  constructor(
    private readonly ctx: DriverContext,
    /** The main thread, known once it is open. */
    private readonly main: () => string | undefined,
  ) {
    this.subagents = new CodexSubagents((out) => ctx.emit(out));
  }

  /** The speed measured since the turn began. */
  measured(): Usage["streamed"] {
    return this.rate.take();
  }

  /** A turn of wisp's begins. */
  begin() {
    this.usage = emptyUsage();
    this.rate.take();
    this.reasonedAloud = false;
    this.calledTool = false;
    this.plan = undefined;
    this.summarised.clear();
    this.commands.clear();
  }

  /** The turn was interrupted: its open commands end here, and their items are given to stop. */
  interrupted(): string[] {
    const items = [...this.commands];
    this.commands.clear();
    for (const item of items) {
      this.stopped.add(item);
      for (const { call } of this.calls.get(item) ?? []) {
        this.ctx.emit({ type: "tool_result", call, ok: false, text: "Stopped" });
      }
      this.calls.delete(item);
    }
    return items;
  }

  /** The subagent a thread is, undefined for the main one. */
  subagentOf(thread: string | undefined): SubagentId | undefined {
    return thread === undefined || thread === this.main() ? undefined : this.subagents.of(thread);
  }

  /** The names of an item's calls, for a question about it. */
  titleOf(item: string): string | undefined {
    return this.calls
      .get(item)
      ?.map((c) => c.title)
      .join(", ");
  }

  /** The newest open call to a tool of the person's MCP servers: a question names the tool only. */
  openCall(name: string): CallId | undefined {
    return [...this.calls.values()].flat().findLast((c) => c.name === name)?.call;
  }

  /** `turn`: the main thread's running turn. */
  notified(method: string, p: Params, turn: string | undefined) {
    const main = p.threadId === undefined || p.threadId === this.main();
    switch (method) {
      case "item/started":
        this.started(p.item, p.threadId);
        return;
      case "item/completed":
        this.completed(p.item, p.threadId);
        return;
      case "item/agentMessage/delta":
        this.delta(p, "message", p.delta);
        return;
      case "item/reasoning/summaryPartAdded":
        if (p.summaryIndex > 0) this.delta(p, "thinking", "\n\n");
        return;
      case "item/reasoning/summaryTextDelta":
        this.summarised.add(p.itemId);
        this.delta(p, "thinking", p.delta);
        return;
      case "item/reasoning/textDelta":
        // The whole reasoning of an open model. With a summary of it, that is what is shown.
        if (!this.summarised.has(p.itemId)) this.delta(p, "thinking", p.delta);
        return;
      case "turn/plan/updated":
        if (main) this.todos(p);
        return;
      case "thread/tokenUsage/updated":
        this.tokens(p.threadId, p.tokenUsage, main ? p.turnId === turn : true);
        return;
      case "turn/started":
        if (!main) this.subagents.begins(p.threadId);
        return;
      case "turn/completed":
        if (!main) this.subagents.ended(p.threadId, p.turn as Turn);
        return;
    }
  }

  private from(thread: string | undefined): { subagent?: SubagentId } {
    const subagent = this.subagentOf(thread);
    return subagent ? { subagent } : {};
  }

  private delta(p: Params, kind: "message" | "thinking", text: string) {
    if (text && (p.threadId === undefined || p.threadId === this.main())) {
      this.rate.delta();
      if (kind === "thinking") this.reasonedAloud = true;
    }
    if (text) this.ctx.emit({ type: "delta", id: p.itemId, kind, text, ...this.from(p.threadId) });
  }

  /** The calls of an item. A search is told once it has its words, at its end. */
  private started(item: Item, thread: string) {
    const said = ["agentMessage", "reasoning", "userMessage", "contextCompaction"];
    if (thread === this.main() && !said.includes(item.type)) this.calledTool = true;
    if (item.type === "contextCompaction" && thread === this.main()) this.uncompacted = this.context?.used;
    if (item.type === "webSearch" && !item.query && !item.action?.url) return;
    const subagent = this.subagentOf(thread);
    const calls = item.type === "dynamicToolCall" ? [this.wispCall(item)] : callsOf(item, this.ctx.cwd);
    if (!calls.length) return;
    this.calls.set(item.id, calls);
    if (item.type === "collabAgentToolCall" && item.tool === "spawnAgent") {
      this.subagents.spawns({ call: item.id, prompt: item.prompt ?? "", ...(subagent ? { parent: subagent } : {}) });
    }
    if (subagent) this.subagents.usedTool(thread);
    else if (item.type === "commandExecution") this.commands.add(item.id);
    for (const call of calls) this.ctx.emit({ type: "tool_call", ...call, ...(subagent ? { subagent } : {}) });
  }

  private wispCall(item: Extract<Item, { type: "dynamicToolCall" }>): Call {
    const full = fullName(item.tool);
    const name = this.ctx.worker ? shownTool(full) : full;
    return {
      call: item.id,
      name,
      title: toolTitle(name, item.arguments, this.ctx.cwd),
      input: item.arguments as never,
    };
  }

  private completed(item: Item, thread: string) {
    const from = this.from(thread);
    switch (item.type) {
      case "agentMessage":
        if (from.subagent) this.subagents.said(thread, item.text);
        if (item.text) this.ctx.emit({ type: "message", id: item.id, text: item.text, ...from });
        return;
      case "reasoning": {
        const text = (item.summary.length ? item.summary : item.content).join("\n\n");
        if (text) this.ctx.emit({ type: "thinking", id: item.id, text, ...from });
        return;
      }
      case "plan":
        if (!from.subagent) this.plan = item.text;
        return;
      case "contextCompaction": {
        if (from.subagent) return;
        const after = this.context?.used;
        const before = this.uncompacted ?? after ?? 0;
        this.ctx.emit({
          type: "compacted",
          auto: !this.compactAsked,
          tokensBefore: before,
          ...(after !== undefined && after !== before ? { tokensAfter: after } : {}),
        });
        this.compactAsked = false;
        return;
      }
    }
    if (this.stopped.delete(item.id)) return;
    if (!this.calls.has(item.id)) this.started(item, thread);
    if (!this.calls.delete(item.id)) return;
    this.commands.delete(item.id);
    if (item.type === "collabAgentToolCall" && item.tool === "spawnAgent") {
      this.subagents.spawned(item.id, item.receiverThreadIds, item.model ?? undefined);
    }
    const refused = "status" in item && item.status === "declined";
    const declined = !this.asked.delete(item.id) && refused;
    for (const result of resultsOf(item, this.ctx.cwd, this.ctx.blobs)) {
      const change =
        item.type === "dynamicToolCall" && result.ok && this.ctx.worker
          ? this.changes.take(fullName(item.tool), item.arguments, this.ctx.cwd)
          : undefined;
      this.ctx.emit({
        type: "tool_result",
        ...result,
        ...(refused && !result.text ? { text: declined ? "Refused" : "The person did not allow this." } : {}),
        ...(change ? { change } : {}),
        ...(declined ? { denied: {} } : {}),
        ...from,
      });
    }
  }

  /** Codex's list of steps, shown as Claude Code's todos are. It is no item, so it gets a call of its own. */
  private todos(p: Params) {
    const states: Record<string, string> = { inProgress: "in_progress", pending: "pending", completed: "completed" };
    const todos = (p.plan as { step: string; status: string }[]).map((s) => ({
      content: s.step,
      status: states[s.status] ?? "pending",
    }));
    const call = crypto.randomUUID();
    const title = toolTitle("TodoWrite", { todos }, this.ctx.cwd);
    this.ctx.emit({ type: "tool_call", call, name: "TodoWrite", title, input: { todos } });
    this.ctx.emit({ type: "tool_result", call, ok: true, text: "" });
  }

  /** `now`: spent by the running turn, not told again of an earlier one. */
  private tokens(thread: string, usage: TokenUsage, now: boolean) {
    const main = thread === this.main();
    const before = this.totals.get(thread);
    this.totals.set(thread, usage.total.totalTokens);
    if (main && usage.modelContextWindow) {
      this.context = { used: usage.last.totalTokens, window: usage.modelContextWindow };
      this.ctx.emit({ type: "agent_context", usedTokens: this.context.used, windowTokens: this.context.window });
    }
    if (!main) this.subagents.spent(thread, usage);
    if (!now || before === usage.total.totalTokens) return;
    const { inputTokens, cachedInputTokens, cacheWriteInputTokens = 0, outputTokens } = usage.last;
    // Codex counts cached tokens inside its input, and wisp beside it.
    const spent = {
      input: Math.max(0, inputTokens - cachedInputTokens - cacheWriteInputTokens),
      output: outputTokens,
      cacheRead: cachedInputTokens,
      cacheWrite: cacheWriteInputTokens,
    };
    this.ctx.emit({ type: "turn_tokens", ...spent });
    if (!main) return;
    const hidden = this.reasonedAloud ? 0 : (usage.last.reasoningOutputTokens ?? 0);
    this.rate.ended(outputTokens - hidden, !this.calledTool);
    this.reasonedAloud = false;
    this.calledTool = false;
    this.usage.input += spent.input;
    this.usage.output += spent.output;
    this.usage.cacheRead += spent.cacheRead;
    this.usage.cacheWrite += spent.cacheWrite;
  }
}

/** The turn's usage with its measured speed, taken once at its end. */
export function finished(events: CodexEvents): Usage {
  return { ...events.usage, ...withStreamed(events.measured()) };
}

function emptyUsage(): Usage {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, durationMs: 0 };
}
