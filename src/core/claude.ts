import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import {
  type AccountInfo,
  type EffortLevel,
  getSessionInfo,
  type ModelInfo,
  type PermissionMode,
  type PermissionResult,
  type Query,
  query,
  type SDKMessage,
  type SDKUserMessage,
  type SlashCommand,
} from "@anthropic-ai/claude-agent-sdk";
import { claudeProgram, signInCommand } from "../claude-program.ts";
import {
  type Account,
  ANSWER_CHOICE,
  type AskId,
  type AskQuestion,
  type CallId,
  type Choice,
  type Command,
  type EndReason,
  type Image,
  type LimitWindow,
  type ModelOption,
  type QuestionAnswer,
  type QueuedId,
  type SubagentId,
  type Usage,
  type WorkflowProgress,
} from "../protocol.ts";
import { spawnIn, type Units, units } from "../units.ts";
import { ASK_AGENT, agentGuard, agentTools } from "./agent-tools.ts";
import { type CatalogMarks, claudeConfigDir, readCatalog } from "./catalog.ts";
import {
  FETCH_FILE,
  FILE_TOOLS,
  type FileToolsAround,
  fetchGuard,
  fileTools,
  SEND_FILE,
  wispServer,
} from "./claude-files.ts";
import { askMcp, probeMcp } from "./claude-mcp.ts";
import { fileChange, limitWindows, resultContent, toolTitle } from "./claude-results.ts";
import { ClaudeSubagents } from "./claude-subagents.ts";
import { START_THREAD, THREAD_TOOLS, threadGuard, threadTools } from "./claude-threads.ts";
import { lentText, shownTool, WorkerChanges, workerDecision, workerOptions } from "./claude-worker.ts";
import { mcpNames } from "./claude-worker-mcp.ts";
import { foldWorkflow, type WorkflowFields } from "./claude-workflow.ts";
import type { AgentChoice, Baseline, Driver, DriverContext, McpAsk } from "./driver.ts";
import { gatewayLoginMessage, gatewayModels } from "./gateway.ts";
import { MESSAGE_TOOLS, messageGuard, messageTools } from "./message-tools.ts";
import { BYPASS, modesFor } from "./permission-modes.ts";
import { carryConversation, DEFAULT_PROFILE, type ProfileSpec } from "./profiles.ts";
import { ASK_TOOL, QUESTION_CHOICES, questionsFrom, toolAnswers } from "./questions.ts";
import { addStreamed, StreamRate, withStreamed } from "./stream-rate.ts";

export { fileChange, toolTitle } from "./claude-results.ts";

export type ClaudeOptions = {
  keepApiKey: boolean;
  /** Offer yolo, the mode that skips every permission check: `[core] yolo` or --allow-bypass (kb/yolo.md). */
  allowBypass?: boolean;
  /** A profile not listed runs as `default`. */
  profiles?: ProfileSpec[];
  /** Claude Code itself. Tests give their own, to play recorded messages without a model. */
  query?: typeof query;
  /** Text added after Claude Code's own system prompt, asked for each time a conversation starts. */
  append?: () => string | undefined;
  /** systemd's user manager, to start each agent process in a scope of the session's own. */
  units?: Units;
};

const EFFORTS: EffortLevel[] = ["low", "medium", "high", "xhigh", "max"];

function loginMessage(profile: ProfileSpec): string {
  if (profile.gateway) return gatewayLoginMessage(profile);
  if (!profile.dir) {
    return "Claude Code is not signed in. Run `claude` in a terminal, sign in with /login, then send the prompt again.";
  }
  return `Claude Code is not signed in for the profile ${profile.id}. Run \`${signInCommand(profile.dir)}\` in a terminal, sign in with /login, then send the prompt again.`;
}

/** How long a turn that goes on for given prompts waits for Claude Code to start them. */
const GO_ON_WAIT = 5_000;

/** Running Claude Code processes by config folder, so an account can be asked of one already up. */
const running = new Map<string, Set<Query>>();
/** The last account each config folder reported signed in. Kept in memory only, never logged. */
const signedIn = new Map<string, Account>();

/** What Claude Code reports as signed in under a profile, asked without a model turn. */
export async function claudeAccount(profile: ProfileSpec, keepApiKey: boolean): Promise<Account | undefined> {
  const dir = profile.dir ?? claudeConfigDir();
  const up = running.get(dir)?.values().next().value;
  if (up) return remember(dir, await up.accountInfo());
  if (signedIn.has(dir)) return signedIn.get(dir);
  const inbox = createInbox<SDKUserMessage>();
  const probe = query({
    prompt: inbox,
    options: {
      cwd: homedir(),
      env: claudeEnv(keepApiKey, profile.dir),
      pathToClaudeCodeExecutable: claudeProgram(),
    },
  });
  try {
    return remember(dir, await probe.accountInfo());
  } finally {
    inbox.end();
    probe.close();
  }
}

export function runningQuery(dir: string): Query | undefined {
  return running.get(dir)?.values().next().value;
}

/** Drops what is kept for a profile's folder, so the next ask starts a fresh probe. */
export function claudeForget(profile: ProfileSpec): void {
  const dir = profile.dir ?? claudeConfigDir();
  signedIn.delete(dir);
  for (const key of [...probes.keys()]) {
    if ((JSON.parse(key) as string[])[0] === dir) probes.delete(key);
  }
}

function remember(dir: string, info: AccountInfo): Account | undefined {
  const account = accountOf(info);
  if (account) signedIn.set(dir, account);
  else signedIn.delete(dir);
  return account;
}

export function accountOf(info: AccountInfo): Account | undefined {
  const account: Account = {};
  if (info.email) account.email = info.email;
  if (info.organization) account.organization = info.organization;
  if (info.subscriptionType) account.plan = info.subscriptionType;
  const signed =
    Object.keys(account).length > 0 || (info.apiProvider !== undefined && info.apiProvider !== "firstParty");
  if (info.apiProvider) account.provider = info.apiProvider;
  return signed ? account : undefined;
}

export function claudeEnv(keepApiKey: boolean, dir: string | undefined) {
  const env = { ...process.env };
  if (!keepApiKey) delete env.ANTHROPIC_API_KEY;
  for (const name of NESTED) delete env[name];
  if (dir) env.CLAUDE_CONFIG_DIR = dir;
  return env;
}

/** Model and command lists by profile folder and working folder, shared by every driver of the core. */
const probes = new Map<string, Promise<{ models: ModelInfo[]; commands: SlashCommand[] }>>();

/** The lists of a Claude Code process started only to ask: about 100 ms, no model turn. */
function probeLists(
  profile: ProfileSpec,
  cwd: string,
  keepApiKey: boolean,
): Promise<{ models: ModelInfo[]; commands: SlashCommand[] }> {
  const dir = profile.dir ?? claudeConfigDir();
  const key = JSON.stringify([dir, cwd]);
  const kept = probes.get(key);
  if (kept) return kept;
  const probed = (async () => {
    const inbox = createInbox<SDKUserMessage>();
    const probe = query({
      prompt: inbox,
      options: {
        cwd,
        env: claudeEnv(keepApiKey, profile.dir),
        pathToClaudeCodeExecutable: claudeProgram(),
      },
    });
    try {
      const lists = { models: await probe.supportedModels(), commands: await probe.supportedCommands() };
      await probe.accountInfo().then(
        (info) => remember(dir, info),
        () => undefined,
      );
      return lists;
    } finally {
      inbox.end();
      probe.close();
    }
  })();
  probes.set(key, probed);
  probed.catch(() => probes.delete(key));
  return probed;
}

/**
 * What Claude Code runs with under a profile when nothing is chosen (kb/model-in-force.md). No mode:
 * Claude Code says it only when a turn starts.
 */
export async function claudeBaseline(profile: ProfileSpec, keepApiKey: boolean): Promise<Baseline | undefined> {
  if (profile.dir && !isDir(profile.dir)) return undefined;
  const { models } = await probeLists(profile, homedir(), keepApiKey);
  const first = models.find((m) => m.value === "default") ?? models[0];
  if (!first) return undefined;
  return {
    models: models.map((m) => ({
      id: m.value,
      name: m.displayName,
      ...(m.resolvedModel && m.resolvedModel !== m.value ? { resolved: m.resolvedModel } : {}),
    })),
    model: first.value,
  };
}

/** Set by a Claude Code session for its own children. A core started inside one must not pass them on. */
export const NESTED = [
  "AI_AGENT",
  "CLAUDECODE",
  "CLAUDE_AGENT_SDK_VERSION",
  "CLAUDE_CODE_CHILD_NOTES_DIR",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS",
  "CLAUDE_EFFORT",
  "CLAUDE_PID",
];

const CHOICES: Choice[] = [
  { id: "allow", label: "Allow", kind: "allow" },
  { id: "allow_always", label: "Always allow", kind: "allow_always" },
  { id: "reject", label: "Reject", kind: "reject" },
];

/** One long-lived Claude Code process per agent, fed prompts through its streaming input. */
export function claudeDriver(ctx: DriverContext, options: ClaudeOptions): Driver {
  let run:
    | { q: Query; inbox: Inbox<SDKUserMessage>; done: Promise<void>; dir: string; where: { scope?: string } }
    | undefined;
  let turn = false;
  let cancelled = false;
  let refused = false;
  let loggedOut = false;
  let stopping = false;
  let starting = false;
  let costBase: number | undefined;
  let stderr = "";
  const placer = options.units ?? units;
  const asks = new Map<AskId, (choice: string | null, answers?: QuestionAnswer[]) => void>();
  const streaming = new Map<string, string>();
  const blocks = new Map<string, number>();
  /** The usage last seen of each API message this turn: Claude Code repeats it per content block. */
  const spent = new Map<string, { input: number; output: number; cacheRead: number; cacheWrite: number }>();
  /** When each running subagent's progress was last told to clients, so its row updates once a second. */
  const told = new Map<SubagentId, number>();
  /** The context window of each model this turn has run, as the backend's own report gives it. */
  const modelWindows = new Map<string, number>();
  /** Reports what a message spent beyond what it said before, so a guest's turn can be held to its allowance. */
  const spend = (
    id: string,
    u: {
      input_tokens?: number | null;
      output_tokens?: number | null;
      cache_read_input_tokens?: number | null;
      cache_creation_input_tokens?: number | null;
    },
  ) => {
    const now = {
      input: u.input_tokens ?? 0,
      output: u.output_tokens ?? 0,
      cacheRead: u.cache_read_input_tokens ?? 0,
      cacheWrite: u.cache_creation_input_tokens ?? 0,
    };
    const before = spent.get(id) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    spent.set(id, now);
    const delta = {
      input: Math.max(0, now.input - before.input),
      output: Math.max(0, now.output - before.output),
      cacheRead: Math.max(0, now.cacheRead - before.cacheRead),
      cacheWrite: Math.max(0, now.cacheWrite - before.cacheWrite),
    };
    if (delta.input + delta.output + delta.cacheRead + delta.cacheWrite > 0)
      ctx.emit({ type: "turn_tokens", ...delta });
  };
  const windows = new Map<string, LimitWindow>();
  const denied = new Map<CallId, string | undefined>();
  const asked = new Set<CallId>();
  const names = new Map<CallId, string>();
  const inputs = new Map<CallId, unknown>();
  const workerChanges = new WorkerChanges();
  /** `send_file`, `fetch_file`, `start_thread` and `ask_agent` calls not yet run, by their input: a handler is not told its call id. */
  const sends = new Map<string, CallId[]>();
  /** The life of the prompt cache the main thread last wrote, as last told. */
  let cacheLife: number | undefined;
  /** The mode Claude Code last reported, else the one chosen. */
  let modeNow: string | undefined;
  /** The folders the agent was last told its worker lends (kb/add-dir.md). */
  let toldLent = "";
  /** The worker's MCP tools the running process was started with (kb/worker-mcp.md). */
  let startedTools = "";
  let startedNames: string[] = [];
  const toolsNow = () => JSON.stringify(ctx.worker?.tools?.() ?? []);
  /** Aborted at each cancel, so a send stops between parts. */
  let sendStop = new AbortController();
  let claudeSession: string | undefined;
  let context: { model: string; used: number } | undefined;
  let window: number | undefined;
  let compactAt: number | undefined;
  const tasks = new Map<string, string>();
  /** Background tasks that finished since the last turn, as Claude Code tells them. */
  const finished: string[] = [];
  const subagents = new ClaudeSubagents((out) => ctx.emit(out));
  /** Each running workflow's progress, and the agent indexes its tool call counts name. */
  const workflows = new Map<string, { progress: WorkflowProgress; indexes: number[] }>();
  /**
   * Prompts given to the running turn, by the uuid Claude Code knows them by, until a result says it
   * had them (kb/claude-steer.md). `roundDone`: a tool round ended since. `shown`: said taken.
   * `results`: results passed since.
   */
  const given = new Map<string, { queued: QueuedId; roundDone: boolean; shown: boolean; results: number }>();
  /** The turn went on past a result, for prompts it was given. */
  let goingOn = false;
  let goOnTimer: ReturnType<typeof setTimeout> | undefined;
  /** What the turn spent before it went on. */
  let spentBefore: Usage | undefined;
  const rate = new StreamRate();
  /** The main request's output tokens as its last `message_delta` gave them. */
  let streamedOutput = 0;
  const chosen: AgentChoice = { ...ctx.chosen };
  // On another computer yolo is wisp's own: that computer's tools run unasked (workerDecision), while
  // Claude Code here keeps its default mode. Who may set it there is the handler's (kb/yolo.md).
  const away = ctx.worker !== undefined;
  const modes = modesFor(away || (options.allowBypass ?? false));
  const forClaude = (mode: string | undefined) => (away && mode === BYPASS ? "default" : mode);
  const reported = (mode: string) => (away && chosen.mode === BYPASS && mode === "default" ? BYPASS : mode);
  /** The conversation to resume at the next start. Cleared when it could not follow a profile change. */
  let resumeId = ctx.resume || undefined;
  /** Where to cut `resumeId` the first time it is resumed: the session was rewound (kb/rewind.md). */
  let forkAt = ctx.fork || undefined;
  /** The last entry of the conversation Claude Code told of: where a rewind forks it (sdk.d.ts resumeDropsTurn). */
  let lastEntry: string | undefined;
  const specOf = (id: string): ProfileSpec =>
    ctx.profileSpec?.(id) ?? options.profiles?.find((p) => p.id === id) ?? { id };
  const profile = (): ProfileSpec => specOf(chosen.profile ?? DEFAULT_PROFILE);
  const configDir = (p = profile()) => p.dir ?? claudeConfigDir();

  /** The wisp tools' view of this driver: its mode, its questions and its calls. */
  function toolsAround(): Omit<FileToolsAround, "files"> {
    return {
      mode: () => modeNow ?? chosen.mode,
      stopped: () => sendStop.signal,
      callOf(input) {
        const key = JSON.stringify(input);
        const call = sends.get(key)?.shift();
        if (!sends.get(key)?.length) sends.delete(key);
        return call;
      },
      ask: (call, title, signal, always) =>
        new Promise((resolve) => {
          const ask = crypto.randomUUID();
          if (call) asked.add(call);
          const settle = (choice: string | null) => {
            asks.delete(ask);
            resolve(choice === "allow_always" ? "always" : choice === "allow");
          };
          asks.set(ask, settle);
          signal?.addEventListener("abort", () => settle(null), { once: true });
          const subagent = call ? subagents.caller(call) : undefined;
          ctx.emit({
            type: "asked",
            ask,
            call: call ?? ask,
            title,
            choices: always ? CHOICES : CHOICES.filter((c) => c.kind !== "allow_always"),
            ...(subagent ? { subagent } : {}),
          });
        }),
    };
  }

  /**
   * AskUserQuestion: the questions go to the people, and their answers back as the tool's input
   * (sdk-tools.d.ts, AskUserQuestionInput). Dismissed, each question reads as unanswered.
   */
  function askQuestions(
    input: Record<string, unknown>,
    questions: AskQuestion[],
    signal: AbortSignal,
    call: CallId,
    agentID: string | undefined,
  ): Promise<PermissionResult> {
    return new Promise((resolve) => {
      const ask = crypto.randomUUID();
      asked.add(call);
      const settle = (choice: string | null, answers?: QuestionAnswer[]) => {
        asks.delete(ask);
        if (choice === null) return resolve({ behavior: "deny", message: "The user cancelled." });
        const given = choice === ANSWER_CHOICE ? answers : undefined;
        resolve({ behavior: "allow", updatedInput: { ...input, answers: toolAnswers(questions, given) } });
      };
      asks.set(ask, settle);
      signal.addEventListener("abort", () => settle(null));
      const subagent = agentID && subagents.known(agentID) ? agentID : subagents.caller(call);
      ctx.emit({
        type: "asked",
        ask,
        call,
        title: questions[0]!.question,
        choices: QUESTION_CHOICES,
        questions,
        ...(subagent ? { subagent } : {}),
      });
    });
  }

  function start(): boolean {
    const spec = profile();
    if (spec.dir && !isDir(spec.dir)) {
      const message = loginMessage(spec);
      if (turn) end("failed", message);
      ctx.emit({ type: "agent_state", state: "needs_login", message });
      return false;
    }
    const inbox = createInbox<SDKUserMessage>();
    const env = childEnv();
    stderr = "";
    const where: { scope?: string } = {};
    const keepTail = (data: string) => {
      stderr = (stderr + data).slice(-2000);
    };
    const resume = claudeSession ?? resumeId;
    const fork = !claudeSession && resume && forkAt ? { resumeSessionAt: forkAt, forkSession: true } : {};
    lastEntry = undefined;
    costBase = resume ? undefined : 0;
    starting = true;
    ctx.emit({ type: "agent_state", state: "starting" });
    toldLent = JSON.stringify(ctx.worker?.folders?.() ?? []);
    startedTools = toolsNow();
    startedNames = mcpNames(ctx.worker?.tools?.() ?? []);
    const own = [
      ...(ctx.files ? fileTools({ files: ctx.files, ...toolsAround() }) : []),
      ...(ctx.threads ? threadTools({ threads: ctx.threads, ...toolsAround() }) : []),
      ...(ctx.agents ? agentTools({ agents: ctx.agents, ...toolsAround() }) : []),
      ...(ctx.messages ? messageTools({ messages: ctx.messages, ...toolsAround() }) : []),
    ];
    const { append, ...hands } = ctx.worker
      ? workerOptions(
          ctx.worker,
          ctx.cwd,
          options.append?.(),
          (tool, input, change) => workerChanges.add(tool, input, change),
          own,
        )
      : {
          append: options.append?.(),
          ...(own.length
            ? {
                mcpServers: { wisp: wispServer(own) },
                hooks: { PreToolUse: [{ hooks: [fetchGuard, threadGuard, agentGuard, messageGuard] }] },
              }
            : {}),
        };
    const q = (options.query ?? query)({
      prompt: inbox,
      options: {
        cwd: ctx.cwd,
        ...hands,
        env,
        includePartialMessages: true,
        // Subagents' own text and thinking too, not only their tool calls.
        forwardSubagentText: true,
        // Not the `claude_code` preset, which swaps in a longer prompt (kb/prompt-append.md).
        ...(append ? { extraArgs: { "append-system-prompt": append } } : {}),
        pathToClaudeCodeExecutable: claudeProgram(),
        resume,
        // A copy cut after the kept turn's last entry, so the rewind can be taken back (kb/rewind.md).
        ...fork,
        // Folders beside the session's, on this machine only (kb/add-dir.md).
        ...(!ctx.worker && chosen.folders?.length ? { additionalDirectories: chosen.folders } : {}),
        model: chosen.model,
        effort: chosen.effort ? (chosen.effort as EffortLevel) : undefined,
        // Session-scoped in Claude Code, off unless a person turned it on (kb/ultracode.md).
        ...(chosen.ultracode && !ctx.worker ? { settings: { ultracode: true } } : {}),
        permissionMode: modes.some((m) => m.id === chosen.mode)
          ? (forClaude(chosen.mode) as PermissionMode)
          : undefined,
        allowDangerouslySkipPermissions: (!away && options.allowBypass) || undefined,
        stderr: keepTail,
        // Its own scope, so the memory killer takes this session and not the core (kb/systemd-units.md).
        ...(placer.slice(ctx.session)
          ? {
              spawnClaudeCodeProcess: spawnIn((command) => {
                const placed = placer.agent(ctx.session, ctx.agent, command);
                where.scope = placed?.scope;
                return placed?.command ?? command;
              }, keepTail),
            }
          : {}),
        canUseTool: (name, input, { signal, suggestions, title, toolUseID, suppressAlwaysAllowRule, agentID }) => {
          // The agent's own questions are answered, never allowed or rejected, in every mode.
          const questions = name === ASK_TOOL ? questionsFrom(input) : undefined;
          if (questions) return askQuestions(input, questions, signal, toolUseID, agentID);
          // A send or a thread asks for itself, in every mode (claude-files.ts, claude-threads.ts).
          if (
            FILE_TOOLS.includes(name) ||
            THREAD_TOOLS.includes(name) ||
            MESSAGE_TOOLS.includes(name) ||
            name === ASK_AGENT
          ) {
            return Promise.resolve({ behavior: "allow" as const });
          }
          const decided = ctx.worker ? workerDecision(name, chosen.mode, startedNames) : "ask";
          if (decided === "allow") return Promise.resolve({ behavior: "allow" as const });
          if (decided === "deny") {
            return Promise.resolve({
              behavior: "deny" as const,
              message: "Plan mode: nothing changes on the worker until the person leaves plan mode.",
            });
          }
          if (ctx.worker) title = toolTitle(shownTool(name), input, ctx.cwd);
          return new Promise((resolve) => {
            const ask = crypto.randomUUID();
            asked.add(toolUseID);
            const settle = (choice: string | null) => {
              asks.delete(ask);
              if (choice === "allow") {
                resolve({ behavior: "allow" });
              } else if (choice === "allow_always") {
                resolve({ behavior: "allow", updatedPermissions: suggestions });
              } else {
                const message = choice ? "The user rejected this." : "The user cancelled.";
                resolve({ behavior: "deny", message });
              }
            };
            asks.set(ask, settle);
            signal.addEventListener("abort", () => settle(null));
            const choices = suppressAlwaysAllowRule ? CHOICES.filter((c) => c.kind !== "allow_always") : CHOICES;
            const subagent = agentID && subagents.known(agentID) ? agentID : subagents.caller(toolUseID);
            ctx.emit({
              type: "asked",
              ask,
              call: toolUseID,
              title: title ?? toolTitle(name, input, ctx.cwd),
              choices,
              ...(subagent ? { subagent } : {}),
            });
          });
        },
      },
    });
    const current = { q, inbox, done: Promise.resolve(), dir: configDir(), where };
    current.done = consume(current);
    run = current;
    running.set(current.dir, (running.get(current.dir) ?? new Set()).add(q));
    return true;
  }

  async function consume(current: NonNullable<typeof run>) {
    let why = "the Claude Code process ended";
    try {
      for await (const message of current.q) handle(message);
    } catch (error) {
      why = error instanceof Error ? error.message : String(error);
    }
    running.get(current.dir)?.delete(current.q);
    if (stopping || run !== current) return;
    run = undefined;
    for (const settle of asks.values()) settle(null);
    const tail = stderr.trim();
    const oom = !!current.where.scope && (await placer.outOfMemory(current.where.scope));
    // A prompt or a stop while systemd was asked belongs to what came after.
    if (stopping || run) return;
    const message = oom ? "stopped: out of memory" : tail ? `${why}: ${tail}` : why;
    subagents.processEnded("the agent's process ended");
    ctx.emit({ type: "background", tasks: [] });
    dropSteers();
    if (turn) end("failed", message);
    ctx.emit({
      type: "agent_state",
      state: loggedOut ? "needs_login" : "failed",
      message: loggedOut ? loginMessage(profile()) : message,
    });
  }

  function end(reason: EndReason, message?: string, usage?: Usage) {
    turn = false;
    if (claudeSession && lastEntry)
      ctx.emit({ type: "conversation_point", conversation: claudeSession, at: lastEntry });
    const all = spentBefore && usage ? addUsage(spentBefore, usage) : (usage ?? spentBefore);
    spentBefore = undefined;
    ctx.emit({ type: "turn_ended", reason, message, usage: all });
  }

  /** Says the agent took a given prompt now. */
  function takeSteer(uuid: string) {
    const steer = given.get(uuid);
    if (!steer || steer.shown) return;
    steer.shown = true;
    ctx.emit({ type: "steered", queued: steer.queued });
  }

  /** Prompts given that the process can no longer take go back to the queue. */
  function dropSteers() {
    for (const { queued, shown } of given.values()) if (!shown) ctx.emit({ type: "unsteered", queued });
    given.clear();
    goingOn = false;
  }

  /**
   * At a result: Claude Code runs the given prompts the turn did not take next, as a turn of its
   * own. After a completed turn this one goes on through it, and true says so. After any other end
   * that turn starts as one of wisp's (`wake`), or a cancel takes them back (`cancel`).
   */
  function goesOn(consumed: string[] | undefined, completed: boolean): boolean {
    goingOn = false;
    for (const [uuid, steer] of given) {
      // A Claude Code without the list: a prompt said taken was taken.
      const had = consumed ? consumed.includes(uuid) : steer.shown;
      // One a result passed already is not waited for again.
      if (had || steer.results > 0) {
        if (had) takeSteer(uuid);
        if (!had && !steer.shown) ctx.emit({ type: "unsteered", queued: steer.queued });
        given.delete(uuid);
        continue;
      }
      steer.results++;
    }
    if (!completed || !given.size) return false;
    for (const uuid of given.keys()) takeSteer(uuid);
    goingOn = true;
    // Claude Code starts that turn at once. If none comes, this one is over.
    const waited = run;
    goOnTimer = setTimeout(() => {
      goOnTimer = undefined;
      if (!goingOn || run !== waited || !turn) return;
      given.clear();
      goingOn = false;
      end("completed");
      if (waited) void measure(waited.q, context?.used, window);
    }, GO_ON_WAIT);
    return true;
  }

  function handle(m: SDKMessage) {
    clearTimeout(goOnTimer);
    goOnTimer = undefined;
    const parent = "parent_tool_use_id" in m ? (m.parent_tool_use_id ?? undefined) : undefined;
    const subagent = "parent_tool_use_id" in m ? subagents.of(m) : undefined;
    const from = { ...(parent ? { parent } : {}), ...(subagent ? { subagent } : {}) };
    switch (m.type) {
      case "system":
        if (m.subtype === "init") {
          claudeSession = m.session_id;
          forkAt = undefined;
          ctx.remember(m.session_id);
          ctx.emit({ type: "agent_model", model: m.model });
          if (window === undefined && run) void learnWindow(run.q);
          modeNow = reported(m.permissionMode);
          ctx.emit({ type: "agent_mode", mode: modeNow });
          if (starting) {
            ctx.emit({ type: "agent_state", state: turn ? "working" : "ready" });
          } else if (!turn && !stopping) {
            wake();
          }
          starting = false;
        } else if (m.subtype === "status" && m.permissionMode) {
          modeNow = reported(m.permissionMode);
          ctx.emit({ type: "agent_mode", mode: modeNow });
        } else if (m.subtype === "compact_boundary") {
          lastEntry = m.uuid;
          const { trigger, pre_tokens, post_tokens } = m.compact_metadata;
          context = undefined;
          ctx.emit({
            type: "compacted",
            auto: trigger === "auto",
            tokensBefore: pre_tokens,
            ...(post_tokens ? { tokensAfter: post_tokens } : {}),
          });
        } else if (m.subtype === "background_tasks_changed") {
          // Ambient tasks are watchers Claude Code starts itself, not work (kb/background-tasks.md).
          const tasks = m.tasks
            .filter((t) => !t.ambient)
            .map((t) => ({ id: t.task_id, kind: t.task_type, description: t.description }));
          ctx.emit({ type: "background", tasks });
        } else if (m.subtype === "task_started") {
          if (!subagents.started(m)) tasks.set(m.task_id, m.description);
        } else if (m.subtype === "task_progress") {
          const run = workflows.get(m.task_id);
          const folded = foldWorkflow(run?.progress, run?.indexes ?? [], m as WorkflowFields);
          if (folded) workflows.set(m.task_id, folded);
          const at = Date.now();
          const last = told.get(m.task_id);
          if (folded) {
            // A whole list is a change of state, worth telling at once. Tool counts wait their second.
            if (last === undefined || at - last >= 1_000 || "workflow_progress" in m) {
              told.set(m.task_id, at);
              ctx.emit({ type: "workflow", task: m.task_id, progress: folded.progress });
            }
          } else if (last === undefined || at - last >= 1_000) {
            told.set(m.task_id, at);
            subagents.progress(m);
          }
        } else if (m.subtype === "task_updated") {
          subagents.updated(m);
        } else if (m.subtype === "task_notification") {
          // A foreground subagent answered through its call: only background work is news at a wake.
          const was = subagents.notified(m);
          if (!was || was.background) {
            finished.push(`Background task ${m.status}: ${tasks.get(m.task_id) ?? m.summary}`);
          }
          tasks.delete(m.task_id);
          workflows.delete(m.task_id);
          finished.splice(0, finished.length - 20);
        } else if (m.subtype === "model_refusal_no_fallback") {
          refused = true;
        } else if (m.subtype === "permission_denied" && !asked.has(m.tool_use_id)) {
          denied.set(m.tool_use_id, m.decision_reason || m.decision_reason_type);
        }
        return;
      case "stream_event": {
        const e = m.event;
        if (!parent) {
          if (e.type === "message_start") rate.reset();
          if (e.type === "content_block_delta") rate.delta();
          if (e.type === "message_delta") streamedOutput = e.usage.output_tokens;
          if (e.type === "message_stop") rate.ended(streamedOutput);
        }
        if (e.type === "message_start") {
          streaming.set(parent ?? "", e.message.id);
          // Claude Code takes queued prompts between a tool round and the next request (kb/claude-steer.md).
          if (!parent) {
            for (const [uuid, steer] of given) if (steer.roundDone) takeSteer(uuid);
          }
          const u = e.message.usage;
          if (!parent) {
            context = { model: e.message.model, used: requestSize(u) };
            if (window) {
              ctx.emit({
                type: "agent_context",
                usedTokens: context.used,
                windowTokens: window,
                ...(compactAt ? { compactAt } : {}),
              });
            }
          }
        }
        if (!parent) for (const uuid of m.user_message_uuids ?? []) takeSteer(uuid);
        if (e.type !== "content_block_delta") return;
        const id = `${streaming.get(parent ?? "")}:${e.index}`;
        if (e.delta.type === "text_delta") {
          ctx.emit({ type: "delta", id, kind: "message", text: e.delta.text, ...from });
        }
        if (e.delta.type === "thinking_delta" && e.delta.thinking) {
          ctx.emit({ type: "delta", id, kind: "thinking", text: e.delta.thinking, ...from });
        }
        return;
      }
      case "assistant": {
        if (m.error === "authentication_failed") {
          loggedOut = true;
          signedIn.delete(configDir());
        }
        if (m.error === "rate_limit") ctx.emit({ type: "limit_status", rejected: true });
        if (!parent) lastEntry = m.uuid;
        if (!parent) for (const uuid of m.user_message_uuids ?? []) takeSteer(uuid);
        if (!parent && m.message.usage && context?.model === m.message.model) {
          const used = requestSize(m.message.usage);
          if (used !== context.used) {
            context.used = used;
            if (window) {
              ctx.emit({
                type: "agent_context",
                usedTokens: used,
                windowTokens: window,
                ...(compactAt ? { compactAt } : {}),
              });
            }
          }
        }
        if (parent) {
          subagents.model(subagent, m.message.model);
          // Its own context, counted as the session's: what that request filled, against its model's window.
          if (subagent && m.message.usage) {
            const size = modelWindows.get(m.message.model) ?? (m.message.model === context?.model ? window : undefined);
            ctx.emit({
              type: "subagent_context",
              subagent,
              usedTokens: requestSize(m.message.usage),
              ...(size ? { windowTokens: size } : {}),
              model: m.message.model,
            });
          }
        }
        if (m.message.usage) spend(m.message.id, m.message.usage);
        const ttl = parent ? undefined : cacheTtl(m.message.usage?.cache_creation);
        if (ttl && ttl !== cacheLife) {
          cacheLife = ttl;
          ctx.emit({ type: "cache_ttl", ms: ttl });
        }
        for (const block of m.message.content) {
          const index = blocks.get(m.message.id) ?? 0;
          blocks.set(m.message.id, index + 1);
          const id = `${m.message.id}:${index}`;
          if (block.type === "text") {
            // A slash command Claude Code answers itself comes under this model name (kb/plain-message.md).
            const plain = m.message.model === "<synthetic>" ? { plain: true as const } : {};
            ctx.emit({ type: "message", id, text: block.text, ...plain, ...from });
          } else if (block.type === "thinking" && block.thinking) {
            ctx.emit({ type: "thinking", id, text: block.thinking, ...from });
          } else if (block.type === "tool_use") {
            names.set(block.id, block.name);
            if ([SEND_FILE, FETCH_FILE, START_THREAD, ASK_AGENT].includes(block.name)) {
              const key = JSON.stringify(block.input);
              sends.set(key, [...(sends.get(key) ?? []), block.id]);
            }
            if (ctx.worker) inputs.set(block.id, block.input);
            if (subagent) subagents.calledBy(block.id, subagent);
            const name = ctx.worker ? shownTool(block.name) : block.name;
            ctx.emit({
              type: "tool_call",
              call: block.id,
              name,
              title: toolTitle(name, block.input, ctx.cwd),
              input: block.input,
              ...from,
            });
          }
        }
        return;
      }
      case "user": {
        if (!parent) for (const steer of given.values()) steer.roundDone = true;
        if (!parent && m.uuid) lastEntry = m.uuid;
        if (typeof m.message.content === "string") return;
        for (const block of m.message.content) {
          if (block.type === "tool_result") {
            const call = block.tool_use_id;
            let marker = {};
            if (denied.has(call)) {
              const reason = denied.get(call);
              marker = { denied: reason ? { reason } : {} };
            }
            denied.delete(call);
            let change: ReturnType<typeof fileChange>;
            if (!block.is_error && ctx.worker) {
              change = workerChanges.take(names.get(call) ?? "", inputs.get(call), ctx.cwd);
            } else if (!block.is_error) {
              change = fileChange(names.get(call) ?? "", m.tool_use_result, ctx.cwd);
            }
            inputs.delete(call);
            names.delete(call);
            subagents.result(call, !block.is_error);
            ctx.emit({
              type: "tool_result",
              call,
              ok: !block.is_error,
              ...resultContent(ctx.blobs, call, block.content),
              ...marker,
              ...(change ? { change } : {}),
              ...(subagent ? { subagent } : {}),
            });
          }
        }
        return;
      }
      case "result": {
        const cost = costBase === undefined ? undefined : m.total_cost_usd - costBase;
        costBase = m.total_cost_usd;
        const usage = {
          input: m.usage.input_tokens,
          output: m.usage.output_tokens,
          cacheRead: m.usage.cache_read_input_tokens,
          cacheWrite: m.usage.cache_creation_input_tokens,
          // Claude Code prices a gateway's model at Anthropic's rates: no cost is better than that one.
          ...(profile().gateway ? {} : { costUsd: cost }),
          durationMs: m.duration_ms,
          ...withStreamed(rate.take()),
        };
        blocks.clear();
        spent.clear();
        asked.clear();
        told.clear();
        subagents.turnEnded(cancelled);
        if (claudeSession) void suggestTitle(claudeSession);
        if (!turn) return;
        if (loggedOut) {
          end("failed", loginMessage(profile()), usage);
          ctx.emit({ type: "agent_state", state: "needs_login", message: loginMessage(profile()) });
          close();
          return;
        }
        let failure: string | undefined;
        if (m.subtype !== "success") failure = m.errors.join("; ") || m.subtype;
        else if (m.is_error) failure = m.result;
        const clean = !cancelled && !refused && m.stop_reason !== "refusal" && m.stop_reason !== "max_tokens";
        if (goesOn(m.user_message_uuids, clean && failure === undefined)) {
          spentBefore = spentBefore ? addUsage(spentBefore, usage) : usage;
          return;
        }
        if (cancelled) {
          end("cancelled", undefined, usage);
        } else if (refused || m.stop_reason === "refusal") {
          end("refused", undefined, usage);
        } else if (m.stop_reason === "max_tokens") {
          end("max_tokens", undefined, usage);
        } else if (failure !== undefined) {
          end("failed", failure, usage);
        } else {
          end("completed", undefined, usage);
        }
        for (const [model, used] of Object.entries(m.modelUsage ?? {})) {
          if (used?.contextWindow) modelWindows.set(model, used.contextWindow);
        }
        window = (context && m.modelUsage[context.model]?.contextWindow) ?? window;
        void measure(run!.q, context?.used, window);
        return;
      }
      case "rate_limit_event": {
        const info = m.rate_limit_info;
        ctx.emit({
          type: "limit_status",
          rejected: info.status === "rejected",
          ...(info.resetsAt ? { resetsAt: info.resetsAt * 1000 } : {}),
        });
        for (const w of limitWindows(info)) windows.set(w.name, w);
        ctx.emit({ type: "limits", windows: [...windows.values()] });
        return;
      }
    }
  }

  /** The window and compact point before any turn ended, so the first one shows its context (kb/context-size.md). */
  async function learnWindow(q: Query) {
    const counted = await Promise.race([
      q.getContextUsage({ detail: "summary" }),
      Bun.sleep(2000).then(() => undefined),
    ]).catch(() => undefined);
    if (stopping || window !== undefined || !counted?.rawMaxTokens) return;
    window = counted.rawMaxTokens;
    compactAt = counted.isAutoCompactEnabled ? counted.autoCompactThreshold : undefined;
    const usedTokens = context?.used ?? counted.totalTokens;
    ctx.emit({ type: "agent_context", usedTokens, windowTokens: window, ...(compactAt ? { compactAt } : {}) });
  }

  /** Records the context after a turn, then the agent as ready (kb/context-size.md). */
  async function measure(q: Query, used: number | undefined, windowTokens: number | undefined) {
    const counted = await Promise.race([
      q.getContextUsage({ detail: "summary" }),
      Bun.sleep(2000).then(() => undefined),
    ]).catch(() => undefined);
    if (stopping) return;
    compactAt = counted?.isAutoCompactEnabled ? counted.autoCompactThreshold : undefined;
    const usedTokens = used ?? counted?.totalTokens;
    const size = windowTokens ?? counted?.rawMaxTokens;
    if (usedTokens !== undefined && size) {
      ctx.emit({ type: "agent_context", usedTokens, windowTokens: size, ...(compactAt ? { compactAt } : {}) });
    }
    if (!turn && run?.q === q) ctx.emit({ type: "agent_state", state: "ready" });
  }

  /**
   * Claude Code started a turn with no prompt: a background task finished and it reports back, or it
   * runs prompts it was given that a cancel left in its queue.
   */
  function wake() {
    turn = true;
    cancelled = false;
    refused = false;
    loggedOut = false;
    const unseen = [...given.entries()].filter(([, steer]) => !steer.shown);
    goingOn = given.size > 0;
    if (unseen.length) {
      for (const [uuid] of unseen) takeSteer(uuid);
    } else {
      const text = goingOn ? "The agent went on with a prompt it was given" : finished.splice(0).join("\n");
      ctx.emit({ type: "woke", text: text || "The agent started a turn on its own" });
    }
    ctx.emit({ type: "agent_state", state: "working" });
  }

  /** Claude Code writes its own title into its transcript during the first turn. Offer it once it is there. */
  async function suggestTitle(session: string) {
    const info = await getSessionInfo(session, { dir: ctx.cwd }).catch(() => undefined);
    if (info?.customTitle) ctx.emit({ type: "title", title: info.customTitle });
  }

  function childEnv() {
    const env = claudeEnv(options.keepApiKey, profile().dir);
    // Read once at its start: a new choice closes the process, and the next prompt starts it with this.
    if (chosen.subagentModel) env.CLAUDE_CODE_SUBAGENT_MODEL = chosen.subagentModel;
    return env;
  }

  /** The running process's lists, or those of a process started only to ask: about 100 ms, no model turn. */
  async function lists(): Promise<{ models: ModelInfo[]; commands: SlashCommand[] }> {
    if (run) {
      const q = run.q;
      return { models: await q.supportedModels(), commands: await q.supportedCommands() };
    }
    // A session on another computer has that computer's path, which is no folder here: ask from the home folder.
    return probeLists(profile(), ctx.worker ? homedir() : ctx.cwd, options.keepApiKey);
  }

  /** The running process's servers, or those a process started to ask would have. */
  const mcp = (ask: McpAsk) =>
    run ? askMcp(run.q, ask) : probeMcp({ profile: profile(), cwd: ctx.cwd, keepApiKey: options.keepApiKey }, ask);

  async function configure(change: AgentChoice): Promise<AgentChoice> {
    const { model, effort, mode, ultracode } = change;
    if (ultracode !== undefined && ctx.worker) {
      throw new Error("ultracode runs only in sessions on the computer that runs the agents");
    }
    if (effort != null && !EFFORTS.includes(effort as EffortLevel)) {
      throw new Error(`effort must be one of ${EFFORTS.join(" ")}`);
    }
    if (mode !== undefined && !modes.some((m) => m.id === mode)) {
      if (mode === BYPASS) throw new Error("yolo is off on this core");
      throw new Error(`mode must be one of ${modes.map((m) => m.id).join(" ")}`);
    }
    const sub = change.subagentModel;
    if ((model !== undefined && !run) || sub) {
      const spec = profile();
      const known = spec.gateway
        ? (await gatewayModels(spec)).map((m) => ({ value: m.id, resolvedModel: m.id }))
        : (await lists()).models;
      for (const wanted of [model !== undefined && !run ? model : undefined, sub]) {
        if (wanted && !known.some((m) => m.value === wanted || m.resolvedModel === wanted)) {
          throw new Error(`Claude Code does not offer the model ${wanted}`);
        }
      }
    }
    const applied: AgentChoice = {};
    const q = run?.q;
    if (model !== undefined) {
      await q?.setModel(model);
      chosen.model = model;
      applied.model = model;
    }
    // A new level sent alone turns ultracode off: both go together to keep it (sdk.d.ts applyFlagSettings).
    const keep = ultracode ?? (effort !== undefined && chosen.ultracode ? true : undefined);
    if (effort !== undefined || ultracode !== undefined) {
      await q?.applyFlagSettings({
        ...(effort !== undefined ? { effortLevel: effort as EffortLevel | null } : {}),
        ...(keep !== undefined ? { ultracode: keep } : {}),
      });
    }
    if (effort !== undefined) {
      chosen.effort = effort;
      applied.effort = effort;
    }
    if (ultracode !== undefined) {
      chosen.ultracode = ultracode;
      applied.ultracode = ultracode;
    }
    if (mode !== undefined) {
      let now = mode;
      if (q) now = (await q.setPermissionMode(forClaude(mode) as PermissionMode))?.mode ?? mode;
      if (away && mode === BYPASS) now = BYPASS;
      chosen.mode = now;
      applied.mode = now;
    }
    if (sub !== undefined) {
      const same = sub === (chosen.subagentModel ?? null);
      chosen.subagentModel = sub;
      applied.subagentModel = sub;
      if (!same) close();
    }
    if (change.folders !== undefined) {
      const same = JSON.stringify(change.folders) === JSON.stringify(chosen.folders ?? []);
      chosen.folders = change.folders;
      applied.folders = change.folders;
      // Claude Code reads them at its start: the next prompt starts it again, resuming.
      if (!same) close();
    }
    if (change.profile !== undefined) {
      if (change.profile !== (chosen.profile ?? DEFAULT_PROFILE)) moveTo(change.profile);
      chosen.profile = change.profile;
      applied.profile = change.profile;
    }
    return applied;
  }

  /** Carries the conversation to another profile's folder, or starts fresh and says so. */
  function moveTo(id: string) {
    const from = configDir();
    const to = configDir(specOf(id));
    close();
    windows.clear();
    const conversation = claudeSession ?? resumeId;
    if (!conversation || from === to) return;
    const failed = carryConversation(from, to, conversation);
    if (!failed) return;
    claudeSession = undefined;
    resumeId = undefined;
    forkAt = undefined;
    ctx.remember("");
    ctx.emit({ type: "fresh", reason: `the conversation could not be carried to the profile ${id}: ${failed}` });
  }

  /** What the agent is told when the person at the worker lent or took back a folder since it last heard. */
  function lentChange(): string | undefined {
    if (!ctx.worker?.folders) return undefined;
    const now = ctx.worker.folders();
    if (JSON.stringify(now) === toldLent) return undefined;
    toldLent = JSON.stringify(now);
    return `(wisp: the folders lent changed.) ${lentText(now)}`;
  }

  function close() {
    if (!run) return;
    dropSteers();
    const { q, inbox } = run;
    running.get(run.dir)?.delete(q);
    run = undefined;
    for (const settle of asks.values()) settle(null);
    if (!stopping) subagents.processEnded("the agent's process was closed");
    ctx.emit({ type: "background", tasks: [] });
    inbox.end();
    q.close();
  }

  return {
    prompt(text, images) {
      turn = true;
      finished.length = 0;
      cancelled = false;
      refused = false;
      loggedOut = false;
      // Claude Code takes its MCP servers at its start: new tools there mean a start that resumes.
      if (run && ctx.worker && toolsNow() !== startedTools) close();
      const running = !!run;
      if (run) ctx.emit({ type: "agent_state", state: "working" });
      else if (!start()) return;
      run!.inbox.push({
        type: "user",
        message: { role: "user", content: promptContent(text, images, running ? lentChange() : undefined) },
        parent_tool_use_id: null,
      });
    },
    steer(queued, text, images) {
      if (!turn || !run || starting || cancelled) return false;
      const uuid = crypto.randomUUID();
      given.set(uuid, { queued, roundDone: false, shown: false, results: 0 });
      // `next`: taken between tool rounds of the running turn, not after it (kb/claude-steer.md).
      run.inbox.push({
        type: "user",
        message: { role: "user", content: promptContent(text, images) },
        parent_tool_use_id: null,
        priority: "next",
        uuid,
      });
      return true;
    },
    async withdraw(queued) {
      const uuid = [...given].find(([, steer]) => steer.queued === queued && !steer.shown)?.[0];
      if (!uuid || !run) return false;
      const back = await (run.q as Steerable).cancelAsyncMessage(uuid).catch(() => false);
      if (back) given.delete(uuid);
      return back && !given.has(uuid);
    },
    answer(ask, choice, answers) {
      asks.get(ask)?.(choice, answers);
    },
    cancel() {
      if (!turn || !run) return;
      cancelled = true;
      for (const settle of asks.values()) settle(null);
      sendStop.abort();
      sendStop = new AbortController();
      if (!given.size) {
        run.q.interrupt().catch(() => {});
        return;
      }
      // Prompts given and not taken would run after the stop: they go back to the queue instead.
      (run.q as Steerable)
        .interrupt({ cancelQueued: true })
        .then((receipt) => {
          for (const uuid of receipt?.cancelled ?? []) {
            const steer = given.get(uuid);
            given.delete(uuid);
            if (steer && !steer.shown) ctx.emit({ type: "unsteered", queued: steer.queued });
          }
        })
        .catch(() => {});
    },
    async options() {
      const { models, commands } = await lists();
      const marks = readCatalog(configDir());
      // Claude Code lists Anthropic's models, which a gateway may not serve.
      const spec = profile();
      return {
        models: spec.gateway ? await gatewayModels(spec) : models.map((m) => modelOption(m, marks)),
        modes,
        commands: commands.map(command),
      };
    },
    mcp,
    configure,
    async stopTask(task) {
      if (!run) throw new Error("the agent's process is not running");
      await run.q.stopTask(task);
    },
    async stop() {
      stopping = true;
      const done = run?.done;
      close();
      await Promise.race([done, Bun.sleep(3000)]);
      // For good: what the agent started and left running goes too, never at a turn's end.
      if (!ctx.child) placer.stopSession(ctx.session);
    },
  };
}

/**
 * What Claude Code's process takes beyond the SDK's types: the interrupt that also drops the
 * prompts queued in it, and taking one back (sdk.mjs, `interrupt_cancel_queued_v1`).
 */
type Steerable = Query & {
  interrupt(options?: {
    cancelQueued?: boolean;
  }): Promise<{ still_queued: string[]; cancelled?: string[] } | undefined>;
  cancelAsyncMessage(uuid: string): Promise<boolean>;
};

function addUsage(a: Usage, b: Usage): Usage {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    ...(a.costUsd !== undefined || b.costUsd !== undefined ? { costUsd: (a.costUsd ?? 0) + (b.costUsd ?? 0) } : {}),
    durationMs: a.durationMs + b.durationMs,
    ...withStreamed(addStreamed(a.streamed, b.streamed)),
  };
}

function promptContent(
  text: string,
  images: Image[] | undefined,
  before?: string,
): SDKUserMessage["message"]["content"] {
  const content = promptBlocks(text, images);
  if (!before) return content;
  const blocks = typeof content === "string" ? [{ type: "text" as const, text: content }] : content;
  return [...blocks, { type: "text" as const, text: before }];
}

function promptBlocks(text: string, images: Image[] | undefined): SDKUserMessage["message"]["content"] {
  if (!images?.length) return text;
  const blocks = images.map((image) => ({
    type: "image" as const,
    source: {
      type: "base64" as const,
      media_type: image.mime as "image/png",
      data: readFileSync(image.path).toString("base64"),
    },
  }));
  return text ? [...blocks, { type: "text" as const, text }] : blocks;
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** `overflow` is in Claude Code's answer but not in the SDK's type. */
export function modelOption(m: ModelInfo & { overflow?: boolean }, marks?: Map<string, CatalogMarks>): ModelOption {
  const option: ModelOption = {
    id: m.value,
    name: m.displayName,
    description: m.description,
    efforts: m.supportedEffortLevels ?? [],
  };
  if (m.resolvedModel && m.resolvedModel !== m.value) option.resolved = m.resolvedModel;
  if (m.overflow) option.overflow = true;
  const mark = marks?.get(m.resolvedModel ?? m.value);
  if (mark?.badge) option.badge = mark.badge;
  if (mark?.note) option.note = mark.note;
  if (mark?.program) option.program = true;
  return option;
}

function command(c: SlashCommand): Command {
  return c.argumentHint
    ? { name: c.name, description: c.description, argumentHint: c.argumentHint }
    : { name: c.name, description: c.description };
}

/** How long the cache a request wrote lives, from which of its two lives it wrote. Undefined: it wrote none. */
export function cacheTtl(
  written: { ephemeral_1h_input_tokens?: number; ephemeral_5m_input_tokens?: number } | null | undefined,
): number | undefined {
  if (written?.ephemeral_1h_input_tokens) return 60 * 60_000;
  if (written?.ephemeral_5m_input_tokens) return 5 * 60_000;
  return undefined;
}

/** The context one request filled: what it read, cached or not, and what it wrote. */
export function requestSize(u: {
  input_tokens: number;
  output_tokens?: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}): number {
  return (
    u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.output_tokens ?? 0)
  );
}

type Inbox<T> = AsyncIterable<T> & { push(item: T): void; end(): void };

export function createInbox<T>(): Inbox<T> {
  const items: T[] = [];
  let ended = false;
  let wake: (() => void) | undefined;
  return {
    push(item) {
      items.push(item);
      wake?.();
    },
    end() {
      ended = true;
      wake?.();
    },
    async *[Symbol.asyncIterator]() {
      while (true) {
        if (items.length) {
          yield items.shift()!;
        } else if (ended) {
          return;
        } else {
          await new Promise<void>((r) => {
            wake = r;
          });
        }
      }
    },
  };
}
