import { codexSignIn } from "../codex-program.ts";
import type { EndReason, Image, QueuedId } from "../protocol.ts";
import { type Units, units } from "../units.ts";
import { toolTitle } from "./claude-results.ts";
import { lentText, makeScratch } from "./claude-worker.ts";
import { codexAsked } from "./codex-asked.ts";
import { ALLOW, REJECT } from "./codex-asks.ts";
import { carryThread } from "./codex-carry.ts";
import { codexEnv, codexHome } from "./codex-env.ts";
import { CodexEvents, finished } from "./codex-events.ts";
import { codexWindows } from "./codex-limits.ts";
import { type CodexLink, openLink, type StartTransport } from "./codex-link.ts";
import { modeOf, policyOf } from "./codex-modes.ts";
import {
  askAccount,
  askCodexMcp,
  askConfig,
  codexDown,
  codexLists,
  codexMcp,
  codexModel,
  codexUp,
} from "./codex-probe.ts";
import { mcpSpecs, toolSpec } from "./codex-tools.ts";
import { COMPACT, type CodexConfig, type ThreadOpened, type Turn, type TurnError } from "./codex-types.ts";
import { EPHEMERAL, LOCAL_ITEMS, workerThread } from "./codex-worker.ts";
import type { AgentChoice, Driver, DriverContext, McpAsk } from "./driver.ts";
import { gatewayLoginMessage, gatewayModels } from "./gateway.ts";
import { BYPASS, modesFor } from "./permission-modes.ts";
import { DEFAULT_PROFILE, type ProfileSpec } from "./profiles.ts";

export type CodexOptions = {
  keepApiKey: boolean;
  /** Offer yolo: `[core] yolo` or --allow-bypass (kb/yolo.md). */
  allowBypass?: boolean;
  /** Text added to Codex's own instructions, asked for each time a conversation starts. */
  append?: () => string | undefined;
  units?: Units;
  /** Tests give their own Codex. */
  start?: StartTransport;
};

type Run = {
  link: CodexLink;
  home: string;
  scope?: string;
  /** Settles once the thread is open. */
  ready: Promise<void>;
  thread?: ThreadOpened;
  config: CodexConfig;
};

type Input = Record<string, unknown>[];
// biome-ignore lint/suspicious/noExplicitAny: each message has its own shape, read where it is handled
type Params = any;

const IMPLEMENT = "The plan is approved. Implement it now.";

class NeedsLogin extends Error {}

function loginMessage(profile: ProfileSpec): string {
  if (profile.gateway) return gatewayLoginMessage(profile);
  const whose = profile.id === DEFAULT_PROFILE || !profile.dir ? "" : ` for the profile ${profile.id}`;
  return `Codex is not signed in${whose}. Run \`${codexSignIn(profile.dir)}\` in a terminal, then send the prompt again.`;
}

/** One `codex app-server` process per agent, with one thread of it as the conversation (kb/codex-app-server.md). */
export function codexDriver(ctx: DriverContext, options: CodexOptions): Driver {
  let run: Run | undefined;
  let turn = false;
  /** Codex's id of the running turn, once it said so. */
  let turnId: string | undefined;
  let cancelled = false;
  let stopping = false;
  /** The process ended, and why is still being asked. */
  let dying = false;
  /** Why wisp interrupted the turn by itself. */
  let stopWhy: string | undefined;
  let threadId = ctx.resume || undefined;
  /** The turn to fork `threadId` after the first time it opens: the session was rewound (kb/rewind.md). */
  let forkAt = ctx.fork || undefined;
  /** The turn that just ended, for the point a rewind can come back to. */
  let doneTurn: string | undefined;
  /** The mode in force: chosen, or what the person's own Codex config gives. */
  let modeNow: string | undefined;
  let beforePlan: string | undefined;
  /** Codex keeps a turn's plan mode and effort for the next one, so each is taken back by name. */
  let planSent = false;
  let effortSent = false;
  let toldLent = "";
  /** Prompts given to the running turn by `turn/steer`, by the id Codex tells them back by (kb/codex-steer.md). */
  const steers = new Map<string, QueuedId>();
  const chosen: AgentChoice = { ...ctx.chosen };
  const placer = options.units ?? units;
  const limits = new Map<string, ReturnType<typeof codexWindows>[number]>();
  const events = new CodexEvents(ctx, () => run?.thread?.thread.id ?? threadId);
  // On another computer yolo is wisp's own: that computer's tools run unasked (kb/yolo.md).
  const away = ctx.worker !== undefined;
  const guest = ctx.worker?.reach === "own";
  const allowBypass = away || (options.allowBypass ?? false);
  const modes = modesFor(allowBypass);
  const probe = { keepApiKey: options.keepApiKey, ...(options.start ? { start: options.start } : {}) };
  const profile = (id = chosen.profile ?? DEFAULT_PROFILE): ProfileSpec => ctx.profileSpec?.(id) ?? { id };
  const mode = () => chosen.mode ?? modeNow;
  const lists = () => codexLists(profile(), away ? ctx.worker!.scratch : ctx.cwd, probe);

  const asks = codexAsked(ctx, {
    events,
    mode,
    chosenMode: () => chosen.mode,
    quiet: () => cancelled || stopping,
    stopping: () => stopping,
  });

  // The process and its thread.

  function begin(): Run {
    const spec = profile();
    const where: { scope?: string } = {};
    ctx.emit({ type: "agent_state", state: "starting" });
    const link = openLink({
      env: codexEnv(options.keepApiKey, spec.dir),
      cwd: ctx.worker ? makeScratch(ctx.worker) : ctx.cwd,
      // Its own scope, so the memory killer takes this session and not the core (kb/systemd-units.md).
      place(command) {
        const placed = placer.agent(ctx.session, ctx.agent, command);
        where.scope = placed?.scope;
        return placed?.command ?? command;
      },
      ...(options.start ? { start: options.start } : {}),
      notified: (method, params) => {
        if (run?.link === link && !stopping) notified(method, params);
      },
      asked: (method, params) => asks.asked(method, params),
      ended: (why) => void ended(link, why),
    });
    const made: Run = { link, home: codexHome(spec.dir), config: {}, ready: Promise.resolve(), ...where };
    made.ready = open(made, spec);
    codexUp(made.home, link);
    return made;
  }

  async function open(made: Run, spec: ProfileSpec) {
    const { link } = made;
    const { account, requiresOpenaiAuth } = await askAccount(link);
    if (!account && requiresOpenaiAuth) throw new NeedsLogin(loginMessage(spec));
    made.config = await askConfig(link, ctx.worker?.scratch ?? ctx.cwd).catch(() => ({}));
    toldLent = JSON.stringify(ctx.worker?.folders?.() ?? []);
    const params = threadParams(made.config);
    if (threadId === EPHEMERAL) {
      threadId = undefined;
      ctx.emit({ type: "fresh", reason: "a guest's conversation is not kept when its process ends" });
    }
    if (threadId && forkAt) {
      const { dynamicTools: _, ...rest } = params;
      // A copy, so the rewind can be taken back: `thread/revert` would cut the thread itself.
      made.thread = await link
        .request<ThreadOpened>("thread/fork", { threadId, lastTurnId: forkAt, excludeTurns: true, ...rest })
        .catch((error: Error) => {
          ctx.emit({ type: "fresh", reason: `Codex could not go back to that turn: ${error.message}` });
          return undefined;
        });
      forkAt = undefined;
    } else if (threadId) {
      const { dynamicTools: _, ...rest } = params;
      made.thread = await link
        .request<ThreadOpened>("thread/resume", { threadId, excludeTurns: true, ...rest })
        .catch((error: Error) => {
          if (!/no rollout|not found|no such/i.test(error.message)) throw error;
          ctx.emit({ type: "fresh", reason: `Codex no longer has the conversation: ${error.message}` });
          return undefined;
        });
    }
    made.thread ??= await link.request<ThreadOpened>("thread/start", params);
    if (stopping || run !== made) return;
    threadId = made.thread.thread.id;
    ctx.remember(guest ? EPHEMERAL : threadId);
    ctx.emit({ type: "agent_model", model: made.thread.model });
    if (chosen.mode === undefined) {
      const own = away ? "default" : modeOf(made.thread);
      // Yolo is this core's to allow, not the Codex config's (kb/codex-modes.md).
      if (own === BYPASS && !allowBypass) chosen.mode = "acceptEdits";
      modeNow = chosen.mode ?? own;
    }
    ctx.emit({ type: "agent_mode", mode: mode()! });
    ctx.emit({ type: "agent_state", state: turn ? "working" : "ready" });
  }

  function threadParams(config: CodexConfig) {
    const append = options.append?.();
    const specs = [...asks.tools().map(toolSpec), ...(ctx.worker ? mcpSpecs(ctx.worker.tools?.() ?? []) : [])];
    const model = chosen.model ? { model: chosen.model } : {};
    if (ctx.worker) {
      const servers = Object.keys(config.mcp_servers ?? {});
      return { ...workerThread(ctx.worker, ctx.cwd, append, servers), ...model, dynamicTools: specs };
    }
    const policy = chosen.mode ? policyOf(chosen.mode) : undefined;
    const names = { dangerFullAccess: "danger-full-access", readOnly: "read-only", workspaceWrite: "workspace-write" };
    // Codex takes one text here, so the person's own is kept in front.
    const instructions = [config.developer_instructions, append].filter(Boolean).join("\n\n");
    return {
      cwd: ctx.cwd,
      ...model,
      ...(policy
        ? {
            approvalPolicy: policy.approvalPolicy,
            approvalsReviewer: policy.approvalsReviewer,
            sandbox: names[policy.sandboxPolicy.type as keyof typeof names],
          }
        : {}),
      // Its questions to the person outside plan mode too (kb/codex-asks.md).
      config: { "features.default_mode_request_user_input": true },
      ...(instructions ? { developerInstructions: instructions } : {}),
      dynamicTools: specs,
    };
  }

  async function ended(link: CodexLink, why: string) {
    if (stopping || run?.link !== link) return;
    const { home, scope } = run;
    run = undefined;
    codexDown(home, link);
    asks.withdraw();
    dying = true;
    const oom = !!scope && (await placer.outOfMemory(scope));
    dying = false;
    // A prompt or a stop while systemd was asked belongs to what came after.
    if (stopping || run) return;
    const said = why ? `the Codex process ended: ${why}` : "the Codex process ended";
    const message = oom ? "stopped: out of memory" : said;
    events.subagents.processEnded("the agent's process ended");
    if (turn) end("failed", message);
    ctx.emit({ type: "agent_state", state: "failed", message });
  }

  function close() {
    if (!run) return;
    dropSteers();
    const { link, home } = run;
    run = undefined;
    turnId = undefined;
    codexDown(home, link);
    asks.withdraw();
    if (!stopping) events.subagents.processEnded("the agent's process was closed");
    link.close();
  }

  // The turn.

  async function deliver(make: (run: Run) => Promise<unknown>) {
    try {
      run ??= begin();
      const mine = run;
      await mine.ready;
      if (run !== mine || !turn) return;
      if (cancelled) return finish("cancelled");
      await make(mine);
      if (cancelled) interrupt();
    } catch (error) {
      failed(error as Error);
    }
  }

  function failed(error: Error) {
    // A process that ended says so itself.
    if (stopping || dying || !turn) return;
    if (error instanceof NeedsLogin) return needsLogin(error.message);
    const open = !!run?.thread;
    if (!open) close();
    end("failed", error.message);
    ctx.emit({ type: "agent_state", state: open ? "ready" : "failed", ...(open ? {} : { message: error.message }) });
  }

  function needsLogin(message: string) {
    end("failed", message);
    ctx.emit({ type: "agent_state", state: "needs_login", message });
    close();
  }

  async function startTurn(run: Run, input: Input) {
    const { turn: started } = await run.link.request<{ turn: Turn }>("turn/start", {
      threadId: run.thread!.thread.id,
      input,
      ...(await turnSettings(run)),
    });
    if (turn) turnId ??= started.id;
  }

  /** What the next turn runs with. Codex keeps each for later turns, so what was sent once is always sent. */
  async function turnSettings(run: Run) {
    const now = mode()!;
    const model = chosen.model ?? run.thread!.model;
    let effort = chosen.effort ?? undefined;
    if (effort !== undefined || effortSent) {
      const known = (await lists().catch(() => undefined))?.models.find((m) => m.model === model);
      const takes = !known || known.supportedReasoningEfforts.some((e) => e.reasoningEffort === effort);
      if (effort === undefined || !takes)
        effort = known?.defaultReasoningEffort ?? run.thread!.reasoningEffort ?? undefined;
      effortSent = true;
    }
    // Only this form can say "no level", for a model whose own is not known.
    const modal = now === "plan" || planSent || (effortSent && !effort);
    planSent = now === "plan";
    const policy = away || (!chosen.mode && !chosen.folders?.length) ? {} : policyOf(now, chosen.folders, run.config);
    return {
      model,
      ...(effort ? { effort } : {}),
      ...policy,
      // Without this a thread opened again gets this machine back (kb/codex-worker.md).
      ...(away ? { environments: [] } : {}),
      ...(modal
        ? {
            collaborationMode: {
              mode: now === "plan" ? "plan" : "default",
              settings: {
                model,
                reasoning_effort: effort ?? run.thread!.reasoningEffort ?? null,
                developer_instructions: null,
              },
            },
          }
        : {}),
    };
  }

  function interrupt() {
    if (!run?.thread || !turnId) return;
    run.link.request("turn/interrupt", { threadId: run.thread.thread.id, turnId }).catch(() => {});
  }

  /** Codex leaves the commands of an interrupted turn running (kb/codex-cancel.md). */
  async function stopCommands(items: string[]) {
    const { link, thread } = run ?? {};
    if (!link || !thread || !items.length) return;
    const threadId = thread.thread.id;
    try {
      const { data } = await link.request<{ data: { itemId: string; processId: string }[] }>(
        "thread/backgroundTerminals/list",
        { threadId },
      );
      for (const { processId } of data.filter((t) => items.includes(t.itemId))) {
        await link.request("thread/backgroundTerminals/terminate", { threadId, processId });
      }
    } catch (error) {
      console.error(`${ctx.session} could not stop Codex's commands: ${(error as Error).message}`);
    }
  }

  function end(reason: EndReason, message?: string) {
    dropSteers();
    const at = turnId ?? doneTurn;
    const conversation = run?.thread?.thread.id ?? threadId;
    if (at && conversation) ctx.emit({ type: "conversation_point", conversation, at });
    doneTurn = undefined;
    turn = false;
    turnId = undefined;
    stopWhy = undefined;
    ctx.emit({ type: "turn_ended", reason, message, usage: finished(events) });
  }

  /** Given prompts no userMessage item showed taken go back to the queue. */
  function dropSteers() {
    for (const queued of steers.values()) ctx.emit({ type: "unsteered", queued });
    steers.clear();
  }

  function finish(reason: EndReason, message?: string) {
    end(reason, message);
    ctx.emit({ type: "agent_state", state: "ready" });
  }

  function turnDone(done: Turn) {
    turnId = undefined;
    doneTurn = done.id;
    events.usage.durationMs += done.durationMs ?? 0;
    if (done.status === "interrupted") void stopCommands(events.interrupted());
    if (!turn) return;
    if (cancelled) return finish("cancelled");
    if (stopWhy) return finish("failed", stopWhy);
    if (done.status === "completed") {
      const { plan } = events;
      if (plan && mode() === "plan") return void approvePlan(plan);
      return finish("completed");
    }
    if (done.status === "interrupted") return finish("cancelled");
    turnFailed(done.error ?? { message: "the turn failed" });
  }

  function turnFailed(error: TurnError) {
    const info = error.codexErrorInfo;
    if (info === "unauthorized") return needsLogin(loginMessage(profile()));
    if (info === "usageLimitExceeded") {
      const full = [...limits.values()].filter((w) => w.usedPercent >= 100 && w.resetsAt);
      const resetsAt = Math.max(0, ...full.map((w) => w.resetsAt!));
      ctx.emit({ type: "limit_status", rejected: true, ...(resetsAt ? { resetsAt } : {}) });
    }
    if (info === "cyberPolicy" || info === "bioPolicy") return finish("refused", error.message);
    finish("failed", error.message);
  }

  /**
   * Codex ends its turn with the plan and leaves the rest to its client. The question is Claude Code's,
   * and yes goes on with the work inside the same turn (kb/codex-plan.md).
   */
  async function approvePlan(plan: string) {
    events.plan = undefined;
    const call = crypto.randomUUID();
    const input = { plan };
    const title = toolTitle("ExitPlanMode", input, ctx.cwd);
    ctx.emit({ type: "tool_call", call, name: "ExitPlanMode", title, input });
    const choice = await asks.put({ call, title: "Go ahead with this plan?", choices: [ALLOW, REJECT] }, undefined);
    if (stopping || !turn) return;
    const yes = choice === "allow";
    const text = yes ? "The plan was approved." : "The plan was not approved.";
    ctx.emit({ type: "tool_result", call, ok: yes, text });
    if (cancelled || choice === null) return finish("cancelled");
    if (!yes) return finish("completed");
    chosen.mode = beforePlan ?? "default";
    ctx.emit({ type: "agent_mode", mode: chosen.mode });
    await deliver((run) => startTurn(run, [textInput(IMPLEMENT)]));
  }

  // What Codex tells.

  function notified(method: string, p: Params) {
    const id = run?.thread?.thread.id;
    const main = p.threadId === undefined || p.threadId === (id ?? threadId);
    // A thread is told of before the answer that opens it, when it is not known to be the main one.
    if (!main && !id) return;
    if (method === "turn/started" && main) {
      turnId = p.turn.id;
      if (!turn) wake();
    }
    if (away && method === "item/started" && LOCAL_ITEMS.includes(p.item.type)) {
      // Never seen: the thread has no machine to act on. If a later Codex gives it one, it stops here.
      stopWhy = "stopped: Codex tried to act on the wrong computer";
      interrupt();
    }
    // Steered input becomes a userMessage item of the running turn, with the id it was sent with.
    if (method === "item/started" && main && p.item.type === "userMessage" && steers.has(p.item.clientId)) {
      const queued = steers.get(p.item.clientId)!;
      steers.delete(p.item.clientId);
      ctx.emit({ type: "steered", queued });
    }
    events.notified(method, p, turnId);
    if (method === "turn/completed" && main) turnDone(p.turn);
    if (method === "account/rateLimits/updated") rateLimits(p);
    if (method === "thread/name/updated" && main && p.threadName) ctx.emit({ type: "title", title: p.threadName });
    if (method === "model/rerouted" && main) ctx.emit({ type: "agent_model", model: p.toModel });
  }

  function rateLimits(p: Params) {
    for (const w of codexWindows(p.rateLimits)) limits.set(w.name, w);
    if (!limits.size) return;
    const windows = [...limits.values()];
    if (windows.every((w) => w.usedPercent < 100)) ctx.emit({ type: "limit_status", rejected: false });
    ctx.emit({ type: "limits", windows });
  }

  /** Codex started a turn with no prompt, for example because a subagent finished. */
  function wake() {
    turn = true;
    cancelled = false;
    events.begin();
    ctx.emit({ type: "woke", text: "The agent started a turn on its own" });
    ctx.emit({ type: "agent_state", state: "working" });
  }

  // What a person changes.

  async function configure(change: AgentChoice): Promise<AgentChoice> {
    const { model, effort, mode: wanted } = change;
    if (change.ultracode) throw new Error("ultracode is Claude Code's own: Codex has no such setting");
    if (change.subagentModel !== undefined)
      throw new Error("a subagent model is Claude Code's own: Codex has no such setting");
    if (wanted !== undefined && !modes.some((m) => m.id === wanted)) {
      if (wanted === BYPASS) throw new Error("yolo is off on this core");
      throw new Error(`mode must be one of ${modes.map((m) => m.id).join(" ")}`);
    }
    const spec = profile();
    if (spec.gateway && (model !== undefined || effort)) {
      const rows = await gatewayModels(spec);
      if (model !== undefined && !rows.some((m) => m.id === model)) {
        throw new Error(`Nexus does not offer the model ${model}`);
      }
      const efforts = rows[0]?.efforts ?? [];
      if (effort && !efforts.includes(effort)) throw new Error(`effort must be one of ${efforts.join(" ")}`);
    } else if (model !== undefined || effort) {
      const { models } = await lists();
      if (model !== undefined && !models.some((m) => m.model === model)) {
        throw new Error(`Codex does not offer the model ${model}`);
      }
      const efforts = [...new Set(models.flatMap((m) => m.supportedReasoningEfforts.map((e) => e.reasoningEffort)))];
      if (effort && !efforts.includes(effort)) throw new Error(`effort must be one of ${efforts.join(" ")}`);
    }
    const { profile: to, ultracode: _, ...rest } = change;
    // Each turn carries these, so nothing is to be told to a process that runs.
    if (wanted === "plan" && mode() !== "plan") beforePlan = mode();
    Object.assign(chosen, rest);
    if (to !== undefined) {
      if (to !== (chosen.profile ?? DEFAULT_PROFILE)) moveTo(to);
      chosen.profile = to;
    }
    return { ...rest, ...(to !== undefined ? { profile: to } : {}) };
  }

  /** Carries the conversation to another profile's folder, or starts fresh and says so. */
  function moveTo(id: string) {
    const from = codexHome(profile().dir);
    const to = codexHome(profile(id).dir);
    close();
    limits.clear();
    if (!threadId || from === to) return;
    const guests = "a guest's conversation is kept nowhere";
    const why = guest ? guests : carryThread(from, to, threadId);
    if (!why) return;
    threadId = undefined;
    ctx.remember("");
    ctx.emit({ type: "fresh", reason: `the conversation could not be carried to the profile ${id}: ${why}` });
  }

  /** What the agent is told when the person at the worker lent or took back a folder since it last heard. */
  function lentChange(): Input {
    const now = ctx.worker?.folders?.();
    if (!now || JSON.stringify(now) === toldLent) return [];
    toldLent = JSON.stringify(now);
    return [textInput(`(wisp: the folders lent changed.) ${lentText(now)}`)];
  }

  /** `/name` runs a skill of the folder's, which Codex itself writes `$name`. */
  async function inputOf(text: string, images: Image[] | undefined): Promise<Input> {
    const pictures = (images ?? []).map((image) => ({ type: "localImage", path: image.path }));
    const named = away ? undefined : /^\/([\w:.-]+)(?=\s|$)/.exec(text)?.[1];
    const skill = named && (await lists().catch(() => undefined))?.skills.find((s) => s.name === named);
    if (!skill) return [...pictures, ...(text ? [textInput(text)] : [])];
    return [...pictures, textInput(`$${text.slice(1)}`), { type: "skill", name: skill.name, path: skill.path }];
  }

  return {
    prompt(text, images) {
      turn = true;
      cancelled = false;
      stopWhy = undefined;
      events.begin();
      if (run?.thread) ctx.emit({ type: "agent_state", state: "working" });
      if (text.trim() === `/${COMPACT.name}`) {
        events.compactAsked = true;
        void deliver((run) => run.link.request("thread/compact/start", { threadId: run.thread!.thread.id }));
        return;
      }
      void deliver(async (run) => startTurn(run, [...(await inputOf(text, images)), ...lentChange()]));
    },
    steer(queued, text, images) {
      const now = run;
      const thread = now?.thread?.thread.id;
      if (!turn || cancelled || !now || !thread || !turnId) return false;
      const expectedTurnId = turnId;
      const id = crypto.randomUUID();
      steers.set(id, queued);
      void (async () => {
        const input = [...(await inputOf(text, images)), ...lentChange()];
        await now.link.request("turn/steer", { threadId: thread, input, expectedTurnId, clientUserMessageId: id });
      })().catch(() => {
        // The turn ended first, or it takes no input now (a compaction): the prompt waits for the end.
        if (steers.delete(id)) ctx.emit({ type: "unsteered", queued });
      });
      return true;
    },
    answer(ask, choice, answers) {
      asks.answer(ask, choice, answers);
    },
    cancel() {
      if (!turn) return;
      cancelled = true;
      asks.withdraw();
      interrupt();
    },
    async options() {
      const { models, skills } = await lists();
      const commands = away ? [] : skills.map((s) => ({ name: s.name, description: s.description }));
      const spec = profile();
      const rows = spec.gateway ? await gatewayModels(spec) : models.map(codexModel);
      return { models: rows, modes, commands: [COMPACT, ...commands] };
    },
    mcp(ask: McpAsk) {
      const thread = run?.thread?.thread.id;
      return run && thread ? askCodexMcp(run.link, ctx.cwd, ask, thread) : codexMcp(profile(), ctx.cwd, ask, probe);
    },
    configure,
    async stop() {
      stopping = true;
      const done = run?.link.done;
      close();
      await Promise.race([done, Bun.sleep(3000)]);
      // For good: what the agent started and left running goes too, never at a turn's end.
      if (!ctx.child) placer.stopSession(ctx.session);
    },
  };
}

const textInput = (text: string) => ({ type: "text", text, text_elements: [] });
