import type {
  AgentId,
  AskId,
  BackgroundTask,
  CallId,
  Command,
  EventBody,
  Image,
  LimitWindow,
  McpServerInfo,
  McpToolInfo,
  ModelOption,
  Option,
  QuestionAnswer,
  QueuedId,
  SessionId,
  SubagentId,
  SubagentUsage,
  WorkChange,
  WorkerAgent,
  WorkflowProgress,
  WorkImage,
  WorkTool,
} from "../protocol.ts";
import type { ProfileSpec } from "./profiles.ts";

type WithoutAgent<T> = T extends unknown ? Omit<T, "agent"> : never;

/** What a driver reports: event bodies for its own agent, minus what the session records itself. */
export type DriverOutput =
  | WithoutAgent<
      Extract<
        EventBody,
        {
          type:
            | "agent_state"
            | "agent_model"
            | "agent_mode"
            | "agent_context"
            | "compacted"
            | "thinking"
            | "message"
            | "tool_call"
            | "tool_result"
            | "asked"
            | "turn_ended"
            | "subagent_started"
            | "subagent_model"
            | "subagent_ended";
        }
      >
    >
  | { type: "delta"; id: string; kind: "message" | "thinking"; text: string; parent?: CallId; subagent?: SubagentId }
  /** A running subagent's spend so far. Not stored: a client gets it while it runs or not at all. */
  | { type: "subagent_progress"; subagent: SubagentId; usage: SubagentUsage }
  /** A subagent's context after its last request, with its model and that model's window when known. */
  | {
      type: "subagent_context";
      subagent: SubagentId;
      usedTokens: number;
      windowTokens?: number;
      model?: string;
    }
  /** How the profile stands against its limit, each time the backend tells. */
  | { type: "limit_status"; rejected: boolean; resetsAt?: number }
  /** The conversation could not be carried to another profile. The next turn starts fresh. */
  | { type: "fresh"; reason: string }
  /** Every task the agent has running in the background now, replacing the last such list. */
  | { type: "background"; tasks: BackgroundTask[] }
  /** A background workflow's phases and agents now (kb/workflow-progress.md). */
  | { type: "workflow"; task: string; progress: WorkflowProgress }
  /** The backend started a turn on its own, for example because a background task finished. */
  | { type: "woke"; text: string }
  /** The agent took a prompt given by `steer` (kb/prompt-steer.md). With no turn open, it starts one. */
  | { type: "steered"; queued: QueuedId }
  /** A prompt given by `steer` that the agent will not take: it waits for the turn's end again. */
  | { type: "unsteered"; queued: QueuedId }
  /**
   * Where the conversation stands as a turn ends: the backend's own id for it, and its own point
   * in it, for a rewind to go back to (kb/rewind.md). Sent just before `turn_ended`.
   */
  | { type: "conversation_point"; conversation: string; at: string }
  /** How long the prompt cache the last request wrote lives, as the backend reports it (kb/idle-compact.md). Not stored. */
  | { type: "cache_ttl"; ms: number }
  /** A title the backend made up for the conversation. The session decides whether to use it. */
  | { type: "title"; title: string }
  /** The account's usage limits as the backend reports them: every window it knows, not stored. */
  | { type: "limits"; windows: LimitWindow[] }
  /** Tokens a running turn just spent, its subagents' too: the change since the last report. Not stored. */
  | { type: "turn_tokens"; input: number; output: number; cacheRead: number; cacheWrite: number };

/** A profile's plan limits, asked. `nothing`: they do not apply, or the answer has a shape not known. */
export type UsageAnswer = { windows: LimitWindow[] } | { nothing: true } | { unsupported: true };

/** What a backend says a prompt runs with when nothing is chosen, asked without a turn. */
export type Baseline = { models: { id: string; name: string; resolved?: string }[]; model: string; mode?: string };

/** What a person or the config chose. A key left out is not chosen. `effort: null` is the backend's default. */
/** `folders`: on the core's machine, beside the session's (kb/add-dir.md). */
export type AgentChoice = {
  model?: string;
  effort?: string | null;
  mode?: string;
  profile?: string;
  folders?: string[];
  /** Claude Code's standing workflows, off unless a person turned them on (kb/ultracode.md). */
  ultracode?: boolean;
  /** The model Claude Code's subagents default to. `null` or unset: the agent's own (kb/subagent-model.md). */
  subagentModel?: string | null;
};

export type DriverContext = {
  session: SessionId;
  agent: AgentId;
  cwd: string;
  /** Folder for files the driver stores beside the log (tool images). */
  blobs: string;
  /** The backend's own conversation id from an earlier core, if one was remembered. */
  resume?: string;
  /**
   * A point `resume` reported in a `conversation_point`: the session was rewound, so the conversation
   * goes on as a copy of `resume` cut after that point, the first time the backend opens it.
   */
  fork?: string;
  /** Applied whenever the backend process starts. */
  chosen: AgentChoice;
  remember(resume: string): void;
  emit(out: DriverOutput): void;
  /** A profile's folder by id, as the config last named it, including one removed since. */
  profileSpec?(id: string): ProfileSpec | undefined;
  /** Sending files from this session's computer to another (transfers.ts). */
  files?: SessionFiles;
  /** Threads the agent starts beside this session (threads.ts). */
  threads?: SessionThreads;
  /** Other sessions the agent may message (session-messages.ts). */
  messages?: SessionMessages;
  /** Other agents this one can have do a task (cross-agents.ts). */
  agents?: SessionAgents;
  /** Another agent of the session runs this one for a task, so what the session leaves behind is not this one's to stop. */
  child?: boolean;
  /** Every tool runs on this worker, and `cwd` is a path there. `call` always resolves. */
  worker?: {
    name: string;
    os: string;
    shell?: string;
    /** An empty folder here for the backend's own working directory. */
    scratch: string;
    /** `own` for a guest's machine, whose session loads nothing of the owner's. */
    reach: "all" | "own";
    /** What that computer lends beside the session's folder, now. */
    folders?(): string[];
    /** The tools of that computer's own MCP servers, now (kb/worker-mcp.md). */
    tools?(): McpToolInfo[];
    /** That computer's own Claude Code custom agents (kb/worker-custom-agents.md). */
    customAgents?(): WorkerAgent[];
    call(
      tool: WorkTool | "mcp_call",
      input: Record<string, unknown>,
    ): Promise<{ ok: boolean; text: string; change?: WorkChange; image?: WorkImage; data?: string }>;
  };
};

/** A send checked and described, to be asked about and then run. */
export type PreparedSend = {
  /** What the person approves: `send build.zip to nook   4.2 MB`. */
  title: string;
  /** The file goes to another person's computer: asked in every mode. */
  asks: boolean;
  /** Always resolves: a failure is text the agent reads. */
  run(call: CallId | undefined, signal?: AbortSignal): Promise<{ ok: boolean; text: string }>;
};

/** A fetch checked, run once the tool is called: the holding computer is asked inside `run`. */
export type PreparedFetch = {
  /** `fetch ~/build.zip from nook`. */
  title: string;
  /** Always resolves: a failure is text the agent reads. */
  run(call: CallId | undefined, signal?: AbortSignal): Promise<{ ok: boolean; text: string }>;
};

/** What `ask_agent` reaches of the session (kb/cross-agents.md). */
export type SessionAgents = {
  /** Why no other agent can be asked now, or undefined. */
  refused(): string | undefined;
  /** Runs another agent on `prompt` until it is done. Always resolves. */
  run(
    input: { agent: string; prompt: string; model?: string; continue?: string },
    around: { call: CallId | undefined; mode: string | undefined; signal: AbortSignal },
  ): Promise<{ ok: boolean; text: string }>;
};

export type SessionFiles = {
  /** Where files can go, as the `computers` tool says it. */
  computers(): string;
  prepare(input: { path?: unknown; to?: unknown; note?: unknown }): Promise<PreparedSend | { refused: string }>;
  /** A file of another computer for this session's (kb/file-fetch.md). */
  prepareFetch?(input: {
    from?: unknown;
    path?: unknown;
    note?: unknown;
  }): Promise<PreparedFetch | { refused: string }>;
};

/** Lists the backend's own MCP servers, `server` turned on or off first. */
export type McpAsk = { action: "list" | "on" | "off"; server?: string };

/** The session's view of one agent's backend. The driver starts its process on the first prompt. */
export type Driver = {
  /** `images`: pictures stored beside the log, sent before the text. */
  prompt(text: string, images?: Image[]): void;
  /** `answers`: checked against the ask's questions, with the choice `answer`. */
  answer(ask: AskId, choice: string, answers?: QuestionAnswer[]): void;
  cancel(): void;
  /**
   * Gives a queued prompt to the running turn, for the agent to take after its current tool call.
   * False when it cannot now. Absent for a backend that has no way (kb/prompt-steer.md).
   */
  steer?(queued: QueuedId, text: string, images?: Image[]): boolean;
  /** Takes back a prompt given by `steer` before the agent takes it. False when it is too late. */
  withdraw?(queued: QueuedId): Promise<boolean>;
  /** What the agent can be set to. May start something to ask, but never a model turn. */
  options(): Promise<{ models: ModelOption[]; modes: Option[]; commands: Command[] }>;
  /** The MCP servers the backend itself runs with here. Never a model turn. Absent when it has none to tell. */
  mcp?(ask: McpAsk): Promise<McpServerInfo[]>;
  /** Applies a choice now and at every later start. Resolves with what is in effect, which can differ. */
  configure(change: AgentChoice): Promise<AgentChoice>;
  /** Ends the process. Nothing is emitted once it resolves. */
  stop(): Promise<void>;
  /** Stops one of the tasks it reported running in the background. */
  stopTask?(task: string): Promise<void>;
};

export type DriverFactory = (backend: string, ctx: DriverContext) => Driver;

/** What `start_thread` and `threads` reach of the core (kb/agent-threads.md). */
export type SessionThreads = {
  /** Why no thread can be started from this session now, or undefined. */
  refused(): string | undefined;
  /** Starts a session beside this one with `prompt` as its first prompt. Always resolves. */
  start(prompt: string, title?: string): { ok: boolean; text: string };
  /** One thread this session started, or all of them, as text for the agent. */
  read(thread?: string): string;
};

/** A message to another session, checked and ready to send (kb/session-messages.md). */
export type PreparedMessage = {
  /** What the person approves: `message session "hv"`. */
  title: string;
  /** The two sessions are linked, so nobody is asked. */
  linked: boolean;
  /** `always`: link the two sessions first. Always resolves: a failure is text the agent reads. */
  send(text: string, always: boolean): { ok: boolean; text: string };
};

/** What `sessions` and `message_session` reach of the core (kb/session-messages.md). */
export type SessionMessages = {
  /** The sessions this one may message, as text for the agent: those beside it, or `all`. */
  list(all?: boolean): string;
  /** The session `to` names by id or exact title, or why it cannot be messaged. */
  prepare(to: string): PreparedMessage | { refused: string };
};
