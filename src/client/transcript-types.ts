import type {
  Actor,
  AgentId,
  AgentState,
  AskId,
  AskQuestion,
  CallId,
  Choice,
  EndReason,
  FileChange,
  Image,
  PeerSession,
  QuestionAnswer,
  QueuedId,
  SubagentId,
  SubagentOutcome,
  SubagentUsage,
  Usage,
} from "../protocol.ts";

export type Item =
  | { kind: "thinking" | "message"; id: string; text: string; done: boolean; plain?: true }
  | {
      kind: "tool";
      call: CallId;
      name: string;
      title: string;
      input: unknown;
      /** `denied`: refused by a rule, mode or classifier without asking a person. */
      result?: { ok: boolean; text: string; images?: Image[]; denied?: { reason?: string }; change?: FileChange };
      children: Item[];
    }
  /** `subagent`: the subagent that asks, by id, when one does. The question still waits at the top of its turn. */
  | {
      kind: "question";
      ask: AskId;
      call: CallId;
      title: string;
      choices: Choice[];
      answer?: string | null;
      subagent?: SubagentId;
      /** The agent's own questions, answered with `answers` rather than a choice. */
      questions?: AskQuestion[];
      answers?: QuestionAnswer[];
    }
  | Subagent
  /**
   * A queued prompt the agent took during the turn, where it took it. `seq` is its `prompt_taken`.
   * `from`: another session's agent sent it.
   */
  | { kind: "prompt"; seq: number; by: Actor; text: string; images?: Image[]; from?: PeerSession };

/** `known`: a `subagent_started` came, so `description` is its own. */
export type Subagent = {
  kind: "subagent";
  id: SubagentId;
  known: boolean;
  description: string;
  type?: string;
  background?: boolean;
  call?: CallId;
  /** What the agent asked of it: the `prompt` of the Agent call that started it. */
  prompt?: string;
  started?: number;
  /** The model it runs, from its first message, else from its end. */
  model?: string;
  /** What it has spent so far, as the backend reports it while it runs (kb/subagent-bar.md). */
  progress?: SubagentUsage;
  /** Its own context after the last request, and the window of its model when the backend tells. */
  context?: { usedTokens: number; windowTokens?: number };
  items: Item[];
  ended?: { outcome: SubagentOutcome; message?: string; summary?: string; model?: string; usage?: SubagentUsage };
};

export function inner(item: Item): Item[] {
  if (item.kind === "tool") return item.children;
  if (item.kind === "subagent") return item.items;
  return [];
}

export function runningSubagents(items: Item[]): Subagent[] {
  return items.flatMap((i) => [...(i.kind === "subagent" && !i.ended ? [i] : []), ...runningSubagents(inner(i))]);
}

export type Turn = {
  seq: number;
  agent: AgentId;
  by: Actor;
  prompt: string;
  images?: Image[];
  /** Another session's agent sent the prompt (kb/session-messages.md). */
  from?: PeerSession;
  items: Item[];
  cancelRequested: boolean;
  ended?: { reason: EndReason; message?: string; usage?: Usage };
  /** The profile whose account finished the turn. Absent while it runs and in old logs. */
  profile?: string;
  /** The files an outlined turn changed, since its calls are not there to hold them. */
  changes?: FileChange[];
};

export type AgentView = {
  backend: string;
  state: AgentState;
  message?: string;
  model?: string;
  /** The backend's id for `model`, when it differs. */
  resolved?: string;
  /** The backend's name for `model`, when known. */
  modelName?: string;
  /** Absent: the backend's default. */
  effort?: string;
  /** Claude Code's standing workflows are on (kb/ultracode.md). */
  ultracode?: true;
  /** The model its subagents run on, when not its own (kb/subagent-model.md). */
  subagentModel?: string;
  mode?: string;
  profile?: string;
  /** Folders on the core's machine it may use beside the session's (kb/add-dir.md). */
  folders?: string[];
  /** Tokens in the context after the last turn, the model's window, and where the backend compacts. */
  context?: { usedTokens: number; windowTokens: number; compactAt?: number };
  compacted?: { seq: number; auto: boolean; tokensBefore: number; tokensAfter?: number };
  usage: Usage;
  /** Prompts waiting for the running turn to end, oldest first. `held`: a message waiting for a person. */
  queue: { queued: QueuedId; seq: number; text: string; images?: Image[]; from?: PeerSession; held?: true }[];
};
