// Another agent run as a subagent of a session's own: Codex under Claude and Claude under Codex
// (kb/cross-agents.md).
import type { AskId, CallId, LimitWindow, Profile, QuestionAnswer, SubagentId, SubagentUsage } from "../protocol.ts";
import type { AgentChoice, Driver, DriverContext, DriverOutput, SessionAgents } from "./driver.ts";
import { type Backend, isBackend } from "./profiles.ts";
import { NAMES } from "./shared-session.ts";

const MAX_DESCRIPTION = 200;
const MAX_SUMMARY = 2000;
/** What the asking agent reads of a reply. */
const MAX_REPLY = 60_000;

export type CrossAround = {
  /** The agent that asks. */
  backend: Backend;
  /** The account it asks from. */
  profile(): string;
  emit(out: DriverOutput): void;
  /** Why this session may not have another agent work, or undefined. */
  refused(): string | undefined;
  profiles(): Profile[];
  backendAt(profile: string): Backend;
  atLimit(profile: string): boolean;
  /** Folders beside the session's, the same for both. */
  folders(): string[] | undefined;
  makeDriver(backend: Backend, own: Pick<DriverContext, "agent" | "chosen" | "emit" | "remember">): Driver;
  limits(backend: Backend, profile: string, windows: LimitWindow[]): void;
  limited(profile: string, resetsAt: number | null | undefined): void;
};

type Child = {
  id: string;
  backend: Backend;
  profile: string;
  driver: Driver;
  /** As its agent last reported it: a later task on the same child is told no other. */
  model?: string;
  /** The subagent its running task is in the session. Undefined between tasks. */
  task?: Task;
};

type Task = {
  subagent: SubagentId;
  startedAt: number;
  tokens: number;
  toolUses: number;
  /** The model its events last named. */
  told?: string;
  reply?: string;
  done(end: { ok: boolean; stopped?: boolean; text?: string }): void;
};

/** The other agents of one agent. Each stays up between tasks, so a later one can go on where it stopped. */
export class CrossAgents implements SessionAgents {
  private readonly children = new Map<string, Child>();

  constructor(private readonly around: CrossAround) {}

  refused(): string | undefined {
    const why = this.around.refused();
    if (why) return why;
    return this.others().length ? undefined : "No account of another agent is set up in wisp's config.";
  }

  async run(
    input: { agent: string; prompt: string; model?: string; continue?: string },
    o: { call: CallId | undefined; mode: string | undefined; signal: AbortSignal },
  ): Promise<{ ok: boolean; text: string }> {
    const found = input.continue ? this.known(input.continue) : this.start(input.agent, o.mode);
    if (typeof found === "string") return { ok: false, text: found };
    if (found.task) return { ok: false, text: `${NAMES[found.backend]} ${found.id} is still working on another task.` };
    // Taken before anything is awaited, so two calls do not both get it.
    const ended = this.begin(found, input.prompt, o.call);
    const stop = () => {
      found.driver.cancel();
      // One not started yet has no turn to end.
      setTimeout(() => found.task?.done({ ok: false, stopped: true }), 5_000).unref?.();
    };
    try {
      await found.driver.configure({
        mode: childMode(o.mode),
        ...(input.model ? { model: input.model } : {}),
      });
      if (o.signal.aborted) return this.finish(found, { ok: false, stopped: true });
      o.signal.addEventListener("abort", stop, { once: true });
      found.driver.prompt(input.prompt);
      return this.finish(found, await ended);
    } catch (error) {
      return this.finish(found, { ok: false, text: (error as Error).message });
    } finally {
      o.signal.removeEventListener("abort", stop);
    }
  }

  /** An answer to any question of theirs. One of another agent's is not known to them and passes. */
  answer(ask: AskId, choice: string, answers?: QuestionAnswer[]) {
    for (const child of this.children.values()) child.driver.answer(ask, choice, answers);
  }

  async stop() {
    const all = [...this.children.values()];
    this.children.clear();
    await Promise.all(all.map((child) => child.driver.stop()));
  }

  /** Accounts another agent runs on, usable now, those not at their limit first. */
  private others(): string[] {
    const { around } = this;
    const mine = around.profile();
    const onGateway = this.gateway(mine);
    const ids = around
      .profiles()
      // A gateway account runs other models, so it is another agent even on the same program.
      .filter((p) => p.available && p.id !== mine)
      .filter((p) => around.backendAt(p.id) !== around.backend || p.gateway !== undefined || onGateway)
      .map((p) => p.id);
    return [...ids.filter((id) => !around.atLimit(id)), ...ids.filter((id) => around.atLimit(id))];
  }

  private gateway(profile: string): boolean {
    return this.around.profiles().find((p) => p.id === profile)?.gateway !== undefined;
  }

  private known(id: string): Child | string {
    return this.children.get(id) ?? `There is no agent ${id} to go on with: start one without continue.`;
  }

  private start(agent: string, mode: string | undefined): Child | string {
    const wanted = agent.trim();
    const others = this.others();
    const name = wanted.toLowerCase();
    let profile = others.find((id) => id === wanted);
    if (!profile && isBackend(name)) {
      const mine = this.gateway(this.around.profile());
      if (name === this.around.backend && !mine)
        return `You are ${NAMES[name]} yourself: use your own subagents for that.`;
      // By the program's name, its own account before a gateway's.
      const named = others.filter((id) => this.around.backendAt(id) === name);
      profile = named.find((id) => !this.gateway(id)) ?? named[0];
    }
    if (!profile) return `No other agent is named ${wanted}. These can be asked: ${others.join(", ")}.`;
    const backend = this.around.backendAt(profile);
    const id = `${backend}-${crypto.randomUUID().slice(0, 6)}`;
    const folders = this.around.folders();
    const chosen: AgentChoice = { profile, mode: childMode(mode), ...(folders?.length ? { folders } : {}) };
    const child = { id, backend, profile } as Child;
    child.driver = this.around.makeDriver(backend, {
      agent: id.replace("-", "_"),
      chosen,
      // Kept while the session is open only: a restarted core starts another.
      remember: () => {},
      emit: (out) => this.heard(child, out),
    });
    this.children.set(id, child);
    return child;
  }

  private begin(child: Child, prompt: string, call: CallId | undefined) {
    const subagent = `${child.id}-${crypto.randomUUID().slice(0, 6)}`;
    const ended = new Promise<Parameters<Task["done"]>[0]>((done) => {
      child.task = { subagent, startedAt: Date.now(), tokens: 0, toolUses: 0, told: child.model, done };
    });
    this.around.emit({
      type: "subagent_started",
      subagent,
      ...(call ? { call } : {}),
      description: cut(prompt.split("\n")[0]!, MAX_DESCRIPTION),
      kind: this.kindOf(child),
      ...(child.model ? { model: child.model } : {}),
    });
    return ended;
  }

  /** Its program, or for a gateway account the account's name, since its models are another provider's. */
  private kindOf(child: Child): string {
    const gateway = this.around.profiles().find((p) => p.id === child.profile)?.gateway;
    return gateway ? child.profile : NAMES[child.backend];
  }

  private finish(child: Child, end: Parameters<Task["done"]>[0]): { ok: boolean; text: string } {
    const task = child.task!;
    child.task = undefined;
    const failed = end.stopped ? "stopped" : "failed";
    this.around.emit({
      type: "subagent_ended",
      subagent: task.subagent,
      outcome: end.ok ? "completed" : failed,
      ...(!end.ok && end.text ? { message: end.text } : {}),
      ...(task.reply ? { summary: cut(task.reply, MAX_SUMMARY) } : {}),
      ...(child.model ? { model: child.model } : {}),
      usage: usageOf(task),
    });
    const name = this.kindOf(child);
    if (end.stopped) return { ok: false, text: `${name} was stopped.` };
    if (!end.ok) return { ok: false, text: `${name} could not finish: ${end.text ?? "it did not say why"}` };
    const reply = task.reply ? cut(task.reply, MAX_REPLY) : "(it said nothing)";
    return { ok: true, text: `${reply}\n\n(${name}, continue: ${child.id})` };
  }

  /** What a child reports, as the session's events of its subagent. */
  private heard(child: Child, out: DriverOutput) {
    if (out.type === "limits") return this.around.limits(child.backend, child.profile, out.windows);
    if (out.type === "limit_status") {
      return this.around.limited(child.profile, out.rejected ? (out.resetsAt ?? null) : undefined);
    }
    if (out.type === "agent_model") child.model = out.resolved ?? out.model;
    const { task } = child;
    if (!task) {
      // Work it left in the background started a turn no one asked for.
      if (out.type === "woke") child.driver.cancel();
      return;
    }
    const { subagent } = task;
    switch (out.type) {
      case "message":
        if (!out.subagent && !out.parent) task.reply = out.text;
        this.around.emit({ ...out, subagent: out.subagent ?? subagent });
        return;
      case "tool_call":
        task.toolUses++;
        this.around.emit({ ...out, subagent: out.subagent ?? subagent });
        this.around.emit({ type: "subagent_progress", subagent, usage: usageOf(task) });
        return;
      case "delta":
      case "thinking":
      case "tool_result":
      case "asked":
        this.around.emit({ ...out, subagent: out.subagent ?? subagent });
        return;
      case "subagent_started":
        this.around.emit({ ...out, parent: out.parent ?? subagent });
        return;
      case "subagent_ended":
      case "subagent_progress":
      case "subagent_context":
        this.around.emit(out);
        return;
      case "turn_tokens":
        task.tokens += out.input + out.output + out.cacheRead + out.cacheWrite;
        return;
      case "agent_model":
        if (task.told !== child.model) this.around.emit({ type: "subagent_model", subagent, model: child.model! });
        task.told = child.model;
        return;
      case "agent_context":
        this.around.emit({
          type: "subagent_context",
          subagent,
          usedTokens: out.usedTokens,
          windowTokens: out.windowTokens,
          ...(child.model ? { model: child.model } : {}),
        });
        return;
      case "agent_state":
        if (out.state === "failed" || out.state === "needs_login") task.done({ ok: false, text: out.message });
        return;
      case "turn_ended":
        if (out.reason === "cancelled") task.done({ ok: false, stopped: true });
        else task.done({ ok: out.reason === "completed", text: out.message ?? out.reason });
    }
  }
}

/** Under plan mode the other agent only reads, and never asks to do more. */
const childMode = (mode: string | undefined) => (mode === "plan" ? "dontAsk" : (mode ?? "default"));

const usageOf = (t: Task): SubagentUsage => ({
  tokens: t.tokens,
  toolUses: t.toolUses,
  durationMs: Date.now() - t.startedAt,
});

function cut(text: string, max: number): string {
  const points = [...text];
  return points.length > max ? `${points.slice(0, max - 1).join("")}…` : text;
}
