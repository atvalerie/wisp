import type {
  Actor,
  AgentId,
  AgentState,
  AskId,
  AskQuestion,
  BackgroundTask,
  CallId,
  Choice,
  Event,
  Image,
  PeerSession,
  QueuedId,
  SubagentId,
  WorkflowProgress,
} from "../protocol.ts";
import type { CrossAgents } from "./cross-agents.ts";
import type { AgentChoice, Driver } from "./driver.ts";
import type { ConversationPoint } from "./rewind.ts";
import { isCommand } from "./shared-session.ts";

/** One agent of a session as its log builds it, with what the running core adds. */
export type Agent = {
  id: AgentId;
  backend: string;
  state: AgentState;
  model?: string;
  resolved?: string;
  modelName?: string;
  effort?: string;
  mode?: string;
  /** What a person or the core chose, replayed from the log and applied at every start. */
  chosen: AgentChoice;
  turn: boolean;
  profile?: string;
  /** The prompt of the running or last turn, to run it again under another profile. */
  last?: { by: Actor; text: string; queued?: QueuedId; images?: Image[]; from?: PeerSession };
  /** Profiles this prompt has tried. */
  tried: Set<string>;
  /** Who started the running or last turn, and what it has spent so far. */
  turnBy?: Actor;
  turnTokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
  /** Why the core stopped the running turn: a guest over a limit. Said when it ends. */
  stopWhy?: string;
  /** Whether the running turn hit its profile's limit. */
  limitHit: boolean;
  /** The last context recorded, to skip a repeat. */
  context?: string;
  /**
   * Prompts sent during a turn, oldest first, with who sent them. `from`: another session's
   * message, `held` while it waits for a person (kb/session-message-cap.md).
   */
  queue: {
    queued: QueuedId;
    seq: number;
    text: string;
    by: Actor;
    images?: Image[];
    from?: PeerSession;
    held?: true;
  }[];
  /** Queued prompts given to the running turn that the agent has not taken yet (kb/prompt-steer.md). */
  handed: Set<QueuedId>;
  /** The running turn's own tool calls that have no result yet: a subagent's are not counted. */
  calls: Set<CallId>;
  /** Open asks: their choices, and the questions of an agent's own question. */
  asks: Map<AskId, { choices: Choice[]; questions?: AskQuestion[] }>;
  /** The prompt it was last sent with what it had missed, and the last such one it took in. */
  told?: number;
  heard: number;
  /** Its process still has the mode and folders from before the other agent's turns. */
  behind?: boolean;
  /** Text streamed for blocks whose finished event has not come yet, by delta id. */
  partial: Map<string, { kind: "message" | "thinking"; text: string; parent?: CallId; subagent?: SubagentId }>;
  subagents: Set<SubagentId>;
  /** What the backend last said runs in the background. Live only: none is logged. */
  background: BackgroundTask[];
  /** The progress of each background workflow, by task id. Live only. */
  workflows: Map<string, WorkflowProgress>;
  driver?: Driver;
  /** Where its conversation stood as the running turn ended, until `turn_ended` is recorded. */
  point?: ConversationPoint;
  /** How long the prompt cache its backend last wrote lives, in ms, when the backend said. */
  cacheTtl?: number;
  /** The running turn is the core's own compaction of an idle session (kb/idle-compact.md). */
  idleCompact?: boolean;
  /** The other agents it has had work for it. */
  others?: CrossAgents;
  /**
   * Sessions whose message the running turn took and has not answered. Told if it ends without
   * finishing (kb/peer-turn-ended.md). Live only.
   */
  askers: PeerSession[];
};

export function newAgent(id: AgentId, backend: string): Agent {
  return {
    id,
    backend,
    state: "idle",
    chosen: {},
    turn: false,
    turnTokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    tried: new Set(),
    limitHit: false,
    heard: -1,
    queue: [],
    handed: new Set(),
    calls: new Set(),
    asks: new Map(),
    partial: new Map(),
    subagents: new Set(),
    background: [],
    workflows: new Map(),
    askers: [],
  };
}

/** Applies an event that names `agent` to it. Events of the session itself are the session's. */
export function trackAgent(agent: Agent, event: Event): void {
  switch (event.type) {
    case "subagent_started":
      agent.subagents.add(event.subagent);
      break;
    case "subagent_ended":
      agent.subagents.delete(event.subagent);
      break;
    case "agent_state":
      agent.state = event.state;
      break;
    case "agent_model": {
      agent.model = event.model;
      agent.resolved = event.resolved;
      agent.modelName = event.name;
      if (event.by.kind !== "agent") agent.chosen.model = event.model;
      break;
    }
    case "agent_effort": {
      agent.effort = event.effort ?? undefined;
      agent.chosen.effort = event.effort;
      break;
    }
    case "agent_ultracode":
      agent.chosen.ultracode = event.on;
      break;
    case "agent_subagent_model":
      agent.chosen.subagentModel = event.model;
      break;
    case "agent_profile": {
      agent.profile = event.profile;
      agent.chosen.profile = event.profile;
      break;
    }
    case "agent_folders":
      agent.chosen.folders = event.folders;
      break;
    case "agent_mode": {
      // Once someone chose a mode, the backend's own switches (leaving plan mode) are kept too.
      agent.mode = event.mode;
      if (event.by.kind !== "agent" || agent.chosen.mode !== undefined) agent.chosen.mode = event.mode;
      break;
    }
    case "agent_fresh":
      // Its conversation is gone, and what it was told of the other agent's turns with it.
      agent.told = undefined;
      agent.heard = -1;
      break;
    case "prompt": {
      agent.turn = true;
      agent.told = event.by.kind === "agent" || isCommand(event.text) ? undefined : event.seq;
      if (event.queued) agent.queue = agent.queue.filter((p) => p.queued !== event.queued);
      agent.calls.clear();
      break;
    }
    case "prompt_taken":
      agent.queue = agent.queue.filter((p) => p.queued !== event.queued);
      break;
    case "prompt_queued":
      agent.queue.push({
        queued: event.queued,
        seq: event.seq,
        text: event.text,
        by: event.by,
        ...(event.images ? { images: event.images } : {}),
        ...(event.from ? { from: event.from } : {}),
        ...(event.held ? { held: true as const } : {}),
      });
      break;
    case "prompt_released":
      for (const p of agent.queue) if (p.queued === event.queued) delete p.held;
      break;
    case "prompt_unqueued": {
      agent.queue = agent.queue.filter((p) => p.queued !== event.queued);
      break;
    }
    case "turn_ended":
      agent.turn = false;
      agent.calls.clear();
      if (event.reason === "completed") agent.heard = agent.told ?? agent.heard;
      break;
    case "message":
    case "thinking":
      agent.partial.delete(event.id);
      // Said by the model, so the prompt reached it. A `plain` one is its program's, such as "not signed in".
      if (!event.subagent && !(event.type === "message" && event.plain)) agent.heard = agent.told ?? agent.heard;
      break;
    case "tool_call":
      if (!event.subagent) agent.heard = agent.told ?? agent.heard;
      if (!event.subagent && !event.parent) agent.calls.add(event.call);
      break;
    case "tool_result":
      agent.calls.delete(event.call);
      break;
    case "asked":
      agent.asks.set(event.ask, { choices: event.choices, ...(event.questions ? { questions: event.questions } : {}) });
      break;
    case "answered":
      agent.asks.delete(event.ask);
      break;
  }
}

export function isRunning(state: AgentState): boolean {
  return state === "starting" || state === "ready" || state === "working";
}
