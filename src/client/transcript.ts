import type { AgentId, AskId, CallId, Event, SubagentId, Usage } from "../protocol.ts";
import { agentName } from "./accounts.ts";
import type { Update } from "./lines.ts";
import { type AgentView, type Item, inner, type Subagent, type Turn } from "./transcript-types.ts";

export * from "./transcript-types.ts";

/** Folds a session's events, and the deltas between them, into what a face renders. */
export class Transcript {
  cwd = "";
  title = "";
  worker?: { name: string; os: string; device?: string };
  turns: Turn[] = [];
  agents: Record<AgentId, AgentView> = {};
  /** The agent a prompt goes to when it names none. */
  current: AgentId = "a1";
  archived = false;
  /** Turns before this seq came as an outline: a prompt and an end, nothing between (kb/attach-outline.md). */
  outlineBefore = 0;
  /** Lines added and removed per file by edits and writes, in the order files were first changed. */
  files: Record<string, { added: number; removed: number }> = {};
  #partial = new Map<string, Item & { kind: "thinking" | "message" }>();
  #tools = new Map<CallId, Item & { kind: "tool" }>();
  #questions = new Map<AskId, Item & { kind: "question" }>();
  #subagents = new Map<string, Subagent>();
  #streaming = new Set<string>();
  /** The turns each rewind hid, by the seq of its `rewound`, until it is taken back. */
  #rewound = new Map<number, Turn[]>();

  /** The agent prompts go to. */
  get agent(): AgentView | undefined {
    return this.agents[this.current] ?? Object.values(this.agents)[0];
  }

  /** The name of the agent a turn is of, in a session where more than one has had a turn. */
  speaker(turn: Turn): string | undefined {
    if (!this.turns.some((t) => t.agent !== this.turns[0]!.agent)) return undefined;
    const agent = this.agents[turn.agent];
    return agent && agentName(agent.backend);
  }

  /** Turns that came as an outline, oldest first. */
  outlined(): Turn[] {
    return this.turns.filter((t) => t.seq < this.outlineBefore);
  }

  /** Turns that came whole, oldest first. */
  whole(): Turn[] {
    return this.turns.filter((t) => t.seq >= this.outlineBefore);
  }

  apply(update: Update): void {
    if (update.type === "outline") {
      this.outlineBefore = update.before;
      return;
    }
    if (update.type === "event") {
      this.#event(update.event);
      return;
    }
    if (update.type === "subagent_progress") {
      const live = this.#subagents.get(key(update.agent, update.subagent));
      if (live) live.progress = update.usage;
      return;
    }
    if (update.type === "subagent_context") {
      const live = this.#subagents.get(key(update.agent, update.subagent));
      if (!live) return;
      if (update.model) live.model = update.model;
      live.context = {
        usedTokens: update.usedTokens,
        ...(update.windowTokens ? { windowTokens: update.windowTokens } : {}),
      };
      return;
    }
    let item = this.#partial.get(update.id);
    if (!item) {
      const turn = this.#open(update.agent) ?? this.#late(update);
      if (!turn) return;
      item = { kind: update.kind, id: update.id, text: "", done: false };
      this.#partial.set(update.id, item);
      if (update.subagent !== undefined) this.#streaming.add(update.id);
      this.#put(turn, item, update.agent, update.parent, update.subagent);
    }
    item.text += update.text;
  }

  #event(e: Event): void {
    if (e.type === "tool_result" && e.change) {
      const file = this.files[e.change.path] ?? { added: 0, removed: 0 };
      this.files[e.change.path] = { added: file.added + e.change.added, removed: file.removed + e.change.removed };
    }
    switch (e.type) {
      case "session_created":
        this.cwd = e.cwd;
        this.title = e.title;
        if (e.worker) this.worker = { name: e.worker.name, os: e.worker.os, device: e.worker.device };
        return;
      case "agent_added":
        this.agents[e.agent] = {
          backend: e.backend,
          state: "idle",
          profile: "default",
          usage: emptyUsage(),
          queue: [],
        };
        return;
      case "agent_addressed":
        this.current = e.agent;
        return;
      case "agent_state":
        this.agents[e.agent] = { ...this.agents[e.agent]!, state: e.state, message: e.message };
        return;
      case "agent_context":
        this.agents[e.agent] = {
          ...this.agents[e.agent]!,
          context: {
            usedTokens: e.usedTokens,
            windowTokens: e.windowTokens,
            ...(e.compactAt ? { compactAt: e.compactAt } : {}),
          },
        };
        return;
      case "agent_model":
        this.agents[e.agent] = { ...this.agents[e.agent]!, model: e.model, resolved: e.resolved, modelName: e.name };
        return;
      case "agent_effort":
        this.agents[e.agent] = { ...this.agents[e.agent]!, effort: e.effort ?? undefined };
        return;
      case "agent_ultracode":
        this.agents[e.agent] = { ...this.agents[e.agent]!, ultracode: e.on || undefined };
        return;
      case "agent_subagent_model":
        this.agents[e.agent] = { ...this.agents[e.agent]!, subagentModel: e.model ?? undefined };
        return;
      case "agent_mode":
        this.agents[e.agent] = { ...this.agents[e.agent]!, mode: e.mode };
        return;
      case "agent_profile":
        this.agents[e.agent] = { ...this.agents[e.agent]!, profile: e.profile };
        return;
      case "agent_folders":
        this.agents[e.agent] = { ...this.agents[e.agent]!, folders: e.folders };
        return;
      case "compacted":
        this.agents[e.agent] = {
          ...this.agents[e.agent]!,
          compacted: {
            seq: e.seq,
            auto: e.auto,
            tokensBefore: e.tokensBefore,
            ...(e.tokensAfter ? { tokensAfter: e.tokensAfter } : {}),
          },
        };
        return;
      case "prompt_queued":
        this.#queue(e.agent, (q) => [
          ...q,
          {
            queued: e.queued,
            seq: e.seq,
            text: e.text,
            ...(e.images?.length ? { images: e.images } : {}),
            ...(e.from ? { from: e.from } : {}),
            ...(e.held ? { held: true as const } : {}),
          },
        ]);
        return;
      case "prompt_released":
        this.#queue(e.agent, (q) => q.map((p) => (p.queued === e.queued ? released(p) : p)));
        return;
      // Lines between items, not part of a turn: landmarks.ts.
      case "peer_sent":
      case "peers_linked":
        return;
      case "prompt_unqueued":
        this.#queue(e.agent, (q) => q.filter((p) => p.queued !== e.queued));
        return;
      case "prompt_taken": {
        this.#queue(e.agent, (q) => q.filter((p) => p.queued !== e.queued));
        const turn = this.#open(e.agent);
        const images = e.images?.length ? { images: e.images } : {};
        const from = e.from ? { from: e.from } : {};
        turn?.items.push({ kind: "prompt", seq: e.seq, by: e.by, text: e.text, ...images, ...from });
        return;
      }
      case "session_archived":
        this.archived = e.archived;
        return;
      // The listing carries the pool and the link: SessionInfo.pool and .link.
      case "session_pooled":
      case "session_linked":
        return;
      case "prompt":
        if (e.queued) this.#queue(e.agent, (q) => q.filter((p) => p.queued !== e.queued));
        this.turns.push({
          seq: e.seq,
          agent: e.agent,
          by: e.by,
          prompt: e.text,
          ...(e.images?.length ? { images: e.images } : {}),
          ...(e.from ? { from: e.from } : {}),
          items: [],
          cancelRequested: false,
        });
        return;
      case "answered": {
        const question = this.#questions.get(e.ask);
        if (question) question.answer = e.choice;
        if (question && e.answers) question.answers = e.answers;
        return;
      }
      case "session_titled":
        this.title = e.title;
        return;
      // A line between items, not part of a turn: landmarks.ts.
      case "file_received":
        return;
      // The events from `to` on are hidden: every turn from there ended before the rewind (kb/rewind.md).
      case "rewound": {
        const from = this.turns.findIndex((t) => t.seq >= e.to);
        if (from !== -1) this.#rewound.set(e.seq, this.turns.splice(from));
        this.#recount();
        return;
      }
      case "rewind_undone": {
        const back = this.#rewound.get(e.rewound) ?? [];
        this.#rewound.delete(e.rewound);
        this.turns = [...this.turns, ...back].sort((a, b) => a.seq - b.seq);
        this.#recount();
        return;
      }
    }
    const turn = this.#open(e.agent) ?? this.#late(e);
    if (!turn) return;
    switch (e.type) {
      case "thinking":
      case "message": {
        const partial = this.#partial.get(e.id);
        if (partial) this.#remove(turn.items, partial);
        this.#partial.delete(e.id);
        this.#streaming.delete(e.id);
        this.#put(
          turn,
          {
            kind: e.type,
            id: e.id,
            text: e.text,
            done: true,
            ...(e.type === "message" && e.plain ? { plain: true as const } : {}),
          },
          e.agent,
          e.parent,
          e.subagent,
        );
        return;
      }
      case "tool_call": {
        const tool: Item & { kind: "tool" } = {
          kind: "tool",
          call: e.call,
          name: e.name,
          title: e.title,
          input: e.input,
          children: [],
        };
        this.#tools.set(e.call, tool);
        this.#put(turn, tool, e.agent, e.parent, e.subagent);
        return;
      }
      case "tool_result": {
        const tool = this.#tools.get(e.call);
        // An outlined turn has no calls, only the files they changed.
        if (!tool && e.change && turn.seq < this.outlineBefore) turn.changes = [...(turn.changes ?? []), e.change];
        if (tool)
          tool.result = {
            ok: e.ok,
            text: e.text,
            ...(e.images ? { images: e.images } : {}),
            ...(e.denied ? { denied: e.denied } : {}),
            ...(e.change ? { change: e.change } : {}),
          };
        return;
      }
      case "asked": {
        const question: Item & { kind: "question" } = {
          kind: "question",
          ask: e.ask,
          call: e.call,
          title: e.title,
          choices: e.choices,
          ...(e.questions ? { questions: e.questions } : {}),
        };
        if (e.subagent !== undefined) {
          question.subagent = e.subagent;
          this.#subagent(turn, e.agent, e.subagent);
        }
        this.#questions.set(e.ask, question);
        turn.items.push(question);
        return;
      }
      case "subagent_started": {
        const sub = this.#subagent(turn, e.agent, e.subagent);
        Object.assign(sub, {
          known: true,
          started: e.at,
          description: e.description,
          ...(e.kind ? { type: e.kind } : {}),
          ...(e.model ? { model: e.model } : {}),
          ...(e.background ? { background: true } : {}),
          ...(e.call ? { call: e.call } : {}),
        });
        let asked: unknown;
        if (e.call) asked = (this.#tools.get(e.call)?.input as { prompt?: unknown } | undefined)?.prompt;
        if (typeof asked === "string" && asked.trim()) sub.prompt = asked;
        const home = this.#home(turn, e.agent, e.call, e.parent);
        if (!home.includes(sub)) {
          this.#remove(turn.items, sub);
          home.push(sub);
        }
        return;
      }
      case "subagent_model":
        this.#subagent(turn, e.agent, e.subagent).model = e.model;
        return;
      case "subagent_ended": {
        const sub = this.#subagent(turn, e.agent, e.subagent);
        sub.ended = { outcome: e.outcome, ...pick(e, ["message", "summary", "model", "usage"]) };
        for (const [id, partial] of this.#partial)
          if (this.#streaming.has(id) && this.#remove(sub.items, partial)) this.#partial.delete(id);
        return;
      }
      case "cancel_requested":
        turn.cancelRequested = true;
        return;
      case "turn_ended": {
        for (const [id, partial] of this.#partial)
          if (!this.#streaming.has(id) && this.#remove(turn.items, partial)) this.#partial.delete(id);
        turn.ended = { reason: e.reason, message: e.message, usage: e.usage };
        if (e.profile) turn.profile = e.profile;
        const agent = this.agents[e.agent];
        if (agent && e.usage) agent.usage = addUsage(agent.usage, e.usage);
        return;
      }
    }
  }

  /** The changed files and each agent's spend, from the turns still seen. */
  #recount() {
    this.files = {};
    for (const agent of Object.values(this.agents)) agent.usage = emptyUsage();
    const count = (items: Item[]) => {
      for (const item of items) {
        const change = item.kind === "tool" ? item.result?.change : undefined;
        if (change) {
          const file = this.files[change.path] ?? { added: 0, removed: 0 };
          this.files[change.path] = { added: file.added + change.added, removed: file.removed + change.removed };
        }
        count(inner(item));
      }
    };
    for (const turn of this.turns) {
      count(turn.items);
      for (const change of turn.changes ?? []) {
        const file = this.files[change.path] ?? { added: 0, removed: 0 };
        this.files[change.path] = { added: file.added + change.added, removed: file.removed + change.removed };
      }
      const agent = this.agents[turn.agent];
      if (agent && turn.ended?.usage) agent.usage = addUsage(agent.usage, turn.ended.usage);
    }
  }

  #queue(agent: AgentId, change: (queue: AgentView["queue"]) => AgentView["queue"]) {
    const view = this.agents[agent];
    if (view) this.agents[agent] = { ...view, queue: change(view.queue) };
  }

  #open(agent: AgentId): Turn | undefined {
    const turn = this.turns.findLast((t) => t.agent === agent);
    return turn && !turn.ended ? turn : undefined;
  }

  /**
   * The turn holding a late event's subagent or tool: a background subagent can speak after its turn
   * ended. One never seen before goes to the agent's last turn.
   */
  #late(e: { agent?: AgentId; parent?: CallId; subagent?: SubagentId; type: string }): Turn | undefined {
    if (e.agent === undefined) return undefined;
    const sub = e.subagent === undefined ? undefined : this.#subagents.get(key(e.agent, e.subagent));
    const tool = e.parent === undefined ? undefined : this.#tools.get(e.parent);
    const held = sub ?? tool;
    if (held) return this.turns.findLast((t) => t.agent === e.agent && this.#holds(t.items, held));
    return e.subagent === undefined ? undefined : this.turns.findLast((t) => t.agent === e.agent);
  }

  #holds(items: Item[], target: Item): boolean {
    return items.some((i) => i === target || this.#holds(inner(i), target));
  }

  #put(turn: Turn, item: Item, agent: AgentId, parent: CallId | undefined, subagent: SubagentId | undefined) {
    if (subagent !== undefined) {
      this.#subagent(turn, agent, subagent, parent).items.push(item);
      return;
    }
    const tool = parent === undefined ? undefined : this.#tools.get(parent);
    (tool ? tool.children : turn.items).push(item);
  }

  /** The subagent by id. One not started yet is made in place, under the call named if there is one. */
  #subagent(turn: Turn, agent: AgentId, id: SubagentId, call?: CallId): Subagent {
    let sub = this.#subagents.get(key(agent, id));
    if (!sub) {
      sub = { kind: "subagent", id, known: false, description: "", items: [] };
      this.#subagents.set(key(agent, id), sub);
      this.#home(turn, agent, call).push(sub);
    }
    return sub;
  }

  #home(turn: Turn, agent: AgentId, call?: CallId, parent?: SubagentId): Item[] {
    const tool = call === undefined ? undefined : this.#tools.get(call);
    if (tool) return tool.children;
    const up = parent === undefined ? undefined : this.#subagents.get(key(agent, parent));
    return up ? up.items : turn.items;
  }

  #remove(items: Item[], target: Item): boolean {
    const at = items.indexOf(target);
    if (at !== -1) {
      items.splice(at, 1);
      return true;
    }
    return items.some((i) => this.#remove(inner(i), target));
  }
}

const key = (agent: AgentId, id: SubagentId) => `${agent}\u0000${id}`;

function pick<T extends object, K extends keyof T>(from: T, keys: K[]): Partial<Pick<T, K>> {
  const out: Partial<Pick<T, K>> = {};
  for (const k of keys) if (from[k] !== undefined) out[k] = from[k];
  return out;
}

function emptyUsage(): Usage {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, durationMs: 0 };
}

function addUsage(a: Usage, b: Usage): Usage {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    costUsd: (a.costUsd ?? 0) + (b.costUsd ?? 0),
    durationMs: a.durationMs + b.durationMs,
  };
}

/** A queued prompt that no longer waits for a person. */
function released<T extends { held?: true }>(prompt: T): Omit<T, "held"> {
  const { held: _, ...rest } = prompt;
  return rest;
}
