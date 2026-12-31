// Shared by core and clients: types and constants only, no I/O and no imports.
// Messages are JSON, one per line, UTF-8.

export const PROTOCOL = 1;

/** The largest line either side accepts. A peer that sends more is dropped. */
export const MAX_LINE = 4 * 1024 * 1024;

export type SessionId = string;
/** An agent within one session: `a1`, `a2`, … */
export type AgentId = string;
export type CallId = string;
export type AskId = string;
/** A subagent started by the Agent (or Task) tool, by the backend's task id. Unique within the agent. */
export type SubagentId = string;

/** A person on an approved remote device carries `device`. One on the core's own machine has none. */
export type Actor =
  | { kind: "user"; name: string; device?: { id: string; name: string } }
  | { kind: "agent"; agent: AgentId }
  | { kind: "core" };

export type Event = { seq: number; at: number; by: Actor } & EventBody;

export type EventBody =
  /**
   * `worker`: the agent's tools run on that worker (`offer_worker`), and `cwd` is a path there.
   * `worker.reach` is `own` when the worker's device was a guest's when the session was made.
   * `from`: the session whose agent started this one as a thread (`start_thread`).
   */
  | {
      type: "session_created";
      cwd: string;
      title: string;
      worker?: { name: string; os: string; device: string; shell?: string; reach?: "own" };
      from?: SessionId;
    }
  /** Set by a person, or by the core from the first prompt. */
  | { type: "session_titled"; title: string }
  | { type: "agent_added"; agent: AgentId; backend: string }
  /** A prompt that names no agent goes to this one from now on. The session's first until one says so. */
  | { type: "agent_addressed"; agent: AgentId }
  | { type: "agent_state"; agent: AgentId; state: AgentState; message?: string }
  /**
   * By a person or the core: a choice, applied again when the agent restarts. By the agent: the
   * chosen id or the backend's, with `resolved` when the backend's id differs, or before any turn
   * what a prompt would run with. `name`: the backend's name for `model`.
   */
  | { type: "agent_model"; agent: AgentId; model: string; resolved?: string; name?: string }
  /** `null` is the backend's default. */
  | { type: "agent_effort"; agent: AgentId; effort: string | null }
  /** Ultracode on or off: Claude Code's standing workflows, for sessions that run its own tools (kb/ultracode.md). */
  | { type: "agent_ultracode"; agent: AgentId; on: boolean }
  /** The model Claude Code's subagents run on unless one asks for another. `null`: the agent's own (kb/subagent-model.md). */
  | { type: "agent_subagent_model"; agent: AgentId; model: string | null }
  /** As chosen (by a person or the core) or as the backend reports it (by the agent). */
  | { type: "agent_mode"; agent: AgentId; mode: string }
  /** `reason` when the core moved it on its own, as when a profile reached its limit. */
  | { type: "agent_profile"; agent: AgentId; profile: string; reason?: string }
  /** Folders the agent may use beside the session's, real paths on the core's machine (kb/add-dir.md). */
  | { type: "agent_folders"; agent: AgentId; folders: string[] }
  /** The backend could not carry the conversation over: the next turn starts without its context. */
  | { type: "agent_fresh"; agent: AgentId; reason: string }
  /**
   * A turn starts. By a person: what they sent, `queued` when it waited. By the agent: the backend
   * started a turn on its own, and `text` says why, or with `from`, another session's agent sent
   * `text` (kb/session-messages.md).
   */
  | { type: "prompt"; agent: AgentId; text: string; queued?: QueuedId; images?: Image[]; from?: PeerSession }
  /**
   * A prompt sent during a turn waits in the agent's queue. `held`: a message from another session
   * past the cap, which waits for a person (kb/session-message-cap.md).
   */
  | {
      type: "prompt_queued";
      agent: AgentId;
      queued: QueuedId;
      text: string;
      images?: Image[];
      from?: PeerSession;
      held?: true;
    }
  | { type: "prompt_unqueued"; agent: AgentId; queued: QueuedId }
  /** A held message was let through: it waits as any queued prompt now. */
  | { type: "prompt_released"; agent: AgentId; queued: QueuedId }
  /** The agent took a queued prompt into its running turn, between tool calls (kb/prompt-steer.md). */
  | { type: "prompt_taken"; agent: AgentId; queued: QueuedId; text: string; images?: Image[]; from?: PeerSession }
  /** By the agent: it sent `text` to another session. `held`: past the cap, so it waits there. */
  | { type: "peer_sent"; agent: AgentId; to: PeerSession; text: string; held?: true }
  /** The two sessions message each other without asking from now on, recorded in both. */
  | { type: "peers_linked"; peer: PeerSession }
  /** The session left the default listing (`archived`) or came back to it. */
  | { type: "session_archived"; archived: boolean }
  /** Shared with a pool's members (kb/pools.md), or with no pool, back to its own people only. */
  | { type: "session_pooled"; pool?: string }
  /** A link lets anyone who holds it in, or no longer does (kb/session-links.md). Never the link itself. */
  | { type: "session_linked"; on: boolean }
  /**
   * By a person: the conversation went back to before the prompt at seq `to`. Clients hide the events
   * from `to` up to this one. `files`: the folder went back to how it was then too (kb/rewind.md).
   */
  | { type: "rewound"; to: number; files: boolean }
  /** The rewind at seq `rewound` was taken back: what it hid shows again, and its files came back. */
  | { type: "rewind_undone"; rewound: number }
  /**
   * `parent`: the Agent tool call whose subagent wrote it. `subagent`: that subagent, when the
   * backend said which. A client that ignores both shows it flat.
   */
  | { type: "thinking"; agent: AgentId; id: string; text: string; parent?: CallId; subagent?: SubagentId }
  /** `plain`: not markdown, such as a slash command's output. Its line breaks and indents are kept. */
  | { type: "message"; agent: AgentId; id: string; text: string; plain?: true; parent?: CallId; subagent?: SubagentId }
  | {
      type: "tool_call";
      agent: AgentId;
      call: CallId;
      name: string;
      title: string;
      input: unknown;
      parent?: CallId;
      subagent?: SubagentId;
    }
  | {
      type: "tool_result";
      agent: AgentId;
      call: CallId;
      ok: boolean;
      text: string;
      images?: Image[];
      /** The backend refused to run the call (a permission rule or mode), with no question asked. */
      denied?: { reason?: string };
      /** A file the call edited or wrote, as the backend reports it. Shell commands give none. */
      change?: FileChange;
      subagent?: SubagentId;
    }
  | {
      type: "asked";
      agent: AgentId;
      ask: AskId;
      call: CallId;
      title: string;
      choices: Choice[];
      /** The subagent that asks: the question still waits for a person. */
      subagent?: SubagentId;
      /**
       * The agent's own questions (AskUserQuestion), answered with `answer`'s `answers`, never a
       * permission. `choices` is then only `dismiss`: an older client shows that one, and it
       * leaves the questions unanswered.
       */
      questions?: AskQuestion[];
    }
  /**
   * `call`: the Agent tool call that started it. `parent`: the subagent that started it, when nested.
   * `description`: at most 200 characters. `kind`: its agent type, as "general-purpose". `model`: when known at its start.
   * `background`: it runs on after the call returned and can outlive the turn.
   */
  | {
      type: "subagent_started";
      agent: AgentId;
      subagent: SubagentId;
      call?: CallId;
      parent?: SubagentId;
      description: string;
      kind?: string;
      model?: string;
      background?: boolean;
    }
  /**
   * `outcome` "lost": no end was reported (the process ended, the core stopped or the turn ended),
   * and `message` says which. `summary`: its last report, at most 2000 characters.
   */
  /** The model a subagent runs, once its agent says and again if it changes. */
  | { type: "subagent_model"; agent: AgentId; subagent: SubagentId; model: string }
  | {
      type: "subagent_ended";
      agent: AgentId;
      subagent: SubagentId;
      outcome: SubagentOutcome;
      message?: string;
      summary?: string;
      model?: string;
      usage?: SubagentUsage;
    }
  /** Recorded after a turn when the backend tells. `compactAt`: where the backend compacts on its own. */
  | { type: "agent_context"; agent: AgentId; usedTokens: number; windowTokens: number; compactAt?: number }
  /** On its own (`auto`) or because it was asked to. `idle`: the core asked, before the cache expired (kb/idle-compact.md). */
  | { type: "compacted"; agent: AgentId; auto: boolean; tokensBefore: number; tokensAfter?: number; idle?: true }
  /** `choice` is null when the question was withdrawn: the turn was cancelled or the agent died. */
  /** `answers`: with the choice `answer`, one per question of the ask, in its order. */
  | { type: "answered"; agent: AgentId; ask: AskId; choice: string | null; answers?: QuestionAnswer[] }
  | { type: "cancel_requested"; agent: AgentId }
  /**
   * By the core, in a session on the computer a file was sent to while someone had it open. The
   * agent is not told: a person may give it `path` in a later prompt.
   */
  | { type: "file_received"; from: string; name: string; path: string; bytes: number }
  | {
      type: "turn_ended";
      agent: AgentId;
      reason: EndReason;
      message?: string;
      usage?: Usage;
      /** The profile whose account answered, the one it ended on after a switch. Older logs lack it. */
      profile?: string;
    };

/**
 * `idle`: no process, nothing wrong. `starting` → `ready` ⇄ `working`. `needs_login`: the agent's
 * own sign-in is missing, `message` says what to run. `failed`: it died, `message` says why.
 */
export type AgentState = "idle" | "starting" | "ready" | "working" | "needs_login" | "failed";

export type SubagentOutcome = "completed" | "failed" | "stopped" | "lost";
/** As the backend counts it. `tokens` is all tokens in. */
export type SubagentUsage = { tokens: number; toolUses: number; durationMs: number };

export type EndReason = "completed" | "cancelled" | "refused" | "max_tokens" | "failed";

export type Choice = { id: string; label: string; kind: "allow" | "allow_always" | "reject" };

/** A question the agent asks a person, as Claude Code's AskUserQuestion gives it. Any other answer may be typed. */
export type AskQuestion = {
  question: string;
  /** A short tag, at most about 12 characters. */
  header: string;
  options: { label: string; description: string }[];
  multiSelect: boolean;
};

/** The answer to one question: the labels picked, and any answer typed instead or as well. */
export type QuestionAnswer = { picked: string[]; other?: string };

/** The choice that answers a questions ask with `answers`, and the one that leaves it unanswered. */
export const ANSWER_CHOICE = "answer";
export const DISMISS_CHOICE = "dismiss";

/**
 * A picture stored beside the log. `path` is absolute on the core's machine. A client elsewhere asks
 * for its bytes with `read_image`.
 */
export type Image = { path: string; mime: string; width?: number; height?: number };

/**
 * Base64 bytes of a PNG, JPEG, GIF or WebP, or a path the core reads, which only a client on the
 * core's machine may send.
 */
export type ImageInput = { mime: string; data: string } | { path: string };

/** Sent or read. As base64 it still fits in one `MAX_LINE` with room for the text. */
export const MAX_IMAGE_BYTES = 2.5 * 1024 * 1024;

/** One change to a core-owned table of the config file: set or remove a key, or remove a profile. */
export type ConfigEdit =
  | { table: string; key: string; value: boolean | string | number | string[] }
  | { table: string; key: string; unset: true }
  | { table: string; drop: true };

export const MAX_CONFIG_EDITS = 32;

export type Usage = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  costUsd?: number;
  durationMs: number;
  /** Output tokens over the time they streamed, summed over the main agent's requests (kb/tokens-per-second.md). */
  streamed?: { tokens: number; ms: number };
};

/**
 * The first line a client sends. Over the encrypted channel a device adds `pair`: its name, and the
 * ticket (id and secret in hex) or `commit`, the hex `pairingCommit` of its nonce for code pairing.
 * A known device's `pair` is ignored.
 */
export type Hello = {
  type: "hello";
  protocol: number;
  client: string;
  pair?: { name: string; ticket?: { id: string; secret: string }; commit?: string };
  /** A session link, given at every connect: lets this device into that one session (kb/session-links.md). */
  link?: { id: string; secret: string; name: string };
};

/** Code pairing, after `pair_nonce`. The only line the core reads between the hello and `pending`. */
export type PairReveal = { type: "pair_reveal"; nonce: string };

/** Keepalive, any time after the hello, without an id. The core answers `pong`. */
export type Ping = { type: "ping" };

export type Request = { id: number } & RequestBody;

export type RequestBody =
  | { type: "core_info" }
  /**
   * Asks for the plan limits of `profile`, or of every profile. Replies `refreshing` at once and
   * pushes `limits`. A profile asked in the last 30 s is not asked again.
   */
  | { type: "refresh_limits"; profile?: string }
  /** Reads a profile's models and account again. Answers at once, then pushes `profiles` and `core_info`. */
  | { type: "refresh_profile"; profile: string }
  /** Archived sessions are left out unless `archived` is true. */
  | { type: "list_sessions"; archived?: boolean }
  /**
   * `like`: a session whose model, effort and mode the new one starts with, ignored if gone.
   * `worker`: a connected worker's name, and `cwd` is then a path on it, inside its root.
   */
  | { type: "create_session"; cwd: string; title?: string; like?: SessionId; worker?: string }
  /**
   * Makes the folder `name` inside `parent`, on `worker` or else the core's machine. `name` may hold
   * `/` (and `\` for a Windows worker) for nested folders. Replies `folder` with its real path.
   */
  | { type: "make_folder"; parent: string; name: string; worker?: string }
  /**
   * Stored events from seq `from` on, then live ones with no gap. The reply follows the stored ones.
   * `outline`: older turns come as an outline (kb/attach-outline.md). Whole turns before `end` (or
   * the log's end) are sent, newest first, while they fit in `budget` bytes, at least one of them.
   * Everything from `end` on is whole too.
   */
  | { type: "attach"; session: SessionId; from: number; outline?: { budget: number; end?: number } }
  | { type: "detach"; session: SessionId }
  | { type: "set_title"; session: SessionId; title: string }
  /** `agent` may be left out while the session has one agent. Replies with the prompt's seq. */
  | { type: "prompt"; session: SessionId; agent?: AgentId; text: string; images?: ImageInput[] }
  /** Named by its `Image.path`. Replies `image`. */
  | { type: "read_image"; session: SessionId; path: string }
  /**
   * Writes one key of `[agent]`, `[remote]` or a `[profiles.<name>]` table, or removes a profile,
   * keeping the file's comments and order. `edits` is checked whole and written once: one refused
   * edit refuses them all. The reload pushes confirm it.
   */
  | { type: "set_config"; edit: ConfigEdit }
  | { type: "set_config"; edits: ConfigEdit[] }
  /** For an ask with `questions`: `choice` is `answer` with `answers`, one per question, or `dismiss`. */
  | { type: "answer"; session: SessionId; ask: AskId; choice: string; answers?: QuestionAnswer[] }
  | { type: "cancel"; session: SessionId; agent?: AgentId }
  /** Stops one task the agent runs in the background, as its listing names it. */
  | { type: "stop_task"; session: SessionId; agent: AgentId; task: string }
  | { type: "unqueue"; session: SessionId; queued: QueuedId }
  /** Starts the next queued prompt when no turn runs. Cancelling or a failed turn holds the queue. */
  | { type: "run_queue"; session: SessionId; agent?: AgentId }
  /** Under the session's folder, best first. `limit` defaults to 50. */
  | { type: "list_files"; session: SessionId; query: string; limit?: number }
  | { type: "archive_session"; session: SessionId; archived: boolean }
  /** Removes the session's log and files for good. Refused while a turn runs. */
  | { type: "delete_session"; session: SessionId }
  | { type: "agent_options"; session: SessionId; agent?: AgentId }
  /** Sets what is given, for the running process if there is one and for every later start. */
  | {
      type: "configure_agent";
      session: SessionId;
      agent?: AgentId;
      model?: string;
      effort?: string | null;
      mode?: string;
      profile?: string;
      /** Ultracode on or off. Not for a session on another computer (kb/ultracode.md). */
      ultracode?: boolean;
      /** The model subagents run on, or `null` for the agent's own. Claude Code only (kb/subagent-model.md). */
      subagentModel?: string | null;
      /**
       * A folder on the core's machine the agent may use too, or one to take back (kb/add-dir.md).
       * Not for a session on another computer: its folders are added there.
       */
      addFolder?: string;
      removeFolder?: string;
    }
  | { type: "shutdown" }
  // Notes for guests: the core's own machine only.
  /** Replies `notes`. */
  | { type: "list_notes" }
  /** The note for one guest device, or for every guest without `device`. An empty text removes it. */
  | { type: "set_note"; device?: string; text: string }
  /** Replies `guest_accounts`. */
  | { type: "list_guest_accounts" }
  /**
   * The profiles a guest's sessions run on, in order: the first for a new session, the rest at a
   * limit. For one device, or every guest without a list of its own without `device`. Empty removes it.
   */
  | { type: "set_guest_accounts"; device?: string; profiles: string[] }
  /** Replies `guest_limits` (kb/guest-limits.md). */
  | { type: "list_guest_limits" }
  /**
   * `reserve` replaces the owner's reserve. `rule` replaces the rule of `device`, or of every guest
   * without one of its own without `device`. An empty one removes it.
   */
  | { type: "set_guest_limits"; reserve?: LimitValues; device?: string; rule?: GuestRule }
  // Pools of guests (kb/pools.md): the core's own machine only, but `share_session`.
  /** Replies `pools`. */
  | { type: "list_pools" }
  /** Creates a pool without `pool`, else changes what is given of that one. Replies `pool`. */
  | {
      type: "set_pool";
      pool?: string;
      name?: string;
      members?: string[];
      profiles?: string[];
      share?: LimitValues;
    }
  /** Its sessions go back to their own people. */
  | { type: "delete_pool"; pool: string }
  /**
   * Shares a session with a pool's members, or with none for `null`. From the core's machine or a
   * device of full access, or from a guest for its own session and a pool it is in.
   */
  | { type: "share_session"; session: SessionId; pool: string | null }
  /**
   * A link to this one session for anyone who holds it, made or given again with `on`, or turned
   * off, which closes the connections it let in. The core's machine and devices of full access
   * only. Replies `link` (kb/session-links.md).
   */
  | { type: "share_link"; session: SessionId; on: boolean }
  /**
   * Shares a session, or a folder of the core's machine, with one guest, or stops. In a folder it
   * sees every session and starts its own. The core's machine and devices of full access only.
   * Replies `shares` (kb/shares.md).
   */
  | { type: "share_with"; device: string; session?: SessionId; folder?: string; on: boolean }
  /** Replies `shares`. The core's machine and devices of full access only. */
  | { type: "list_shares" }
  // Devices: local connections and approver devices only.
  /** Replies `devices`. */
  | { type: "list_devices" }
  /**
   * Approves a waiting device (`pending`) or a hex public key before it ever connects (`key`).
   * `approver` defaults to true from a local connection, false otherwise.
   */
  | { type: "approve_device"; pending?: string; key?: string; name: string; approver?: boolean }
  | { type: "reject_device"; pending: string }
  /** Forgets a device and closes its connections at once. */
  | { type: "revoke_device"; device: string }
  /** From a paired device about itself: the core forgets it, and the connection closes after the reply. */
  | { type: "unpair" }
  /** `approver` and `worker` change only from the core's machine. */
  /** `limited`: the owner's limits apply to a device of `all` reach too (kb/guest-limits.md). */
  | {
      type: "set_device";
      device: string;
      name?: string;
      approver?: boolean;
      worker?: boolean;
      reach?: Reach;
      limited?: boolean;
    }
  /**
   * A one-use pairing ticket, live five minutes. `worker`: the device may offer a worker at once.
   * `approver` and `worker` only from the core's machine. Replies `ticket`. `pool`: from the core's
   * machine, a guest's ticket whose device joins that pool as it pairs (kb/pool-invites.md).
   */
  | { type: "create_ticket"; approver?: boolean; worker?: boolean; reach?: Reach; pool?: string }
  /**
   * Sends `introduced` to the paired device now, or when it next connects within ten minutes.
   * At most 8 cores. Replies `introduction`.
   */
  | { type: "introduce"; device: string; cores: IntroducedCore[] }
  // Push: a paired remote device only, about itself. Each replies `push_info` but `push_test`.
  | { type: "push_info" }
  /** `PushSubscription.toJSON()`. One with the same endpoint is replaced. */
  | { type: "push_subscribe"; subscription: PushSubscriptionInput }
  /** Removes one subscription of this device, or all of them without `endpoint`. */
  | { type: "push_unsubscribe"; endpoint?: string }
  /** Kinds left out keep their setting. */
  | { type: "push_kinds"; kinds: Partial<PushKinds> }
  /** Replies `push_tested` once every subscription of the device was tried. */
  | { type: "push_test" }
  // Remote hands: a paired device the core's machine marked `worker` only.
  /**
   * This connection runs tools for worker sessions under `root` until it closes. One per device.
   * `shell`: what `run` runs commands in, told to the model, such as "Windows PowerShell".
   */
  | {
      type: "offer_worker";
      name: string;
      os: string;
      root: string;
      shell?: string;
      folders?: string[];
      /** The tools of this computer's own MCP servers that are on (kb/worker-mcp.md). */
      tools?: McpToolInfo[];
      /** This computer's own custom agents (kb/worker-custom-agents.md). */
      agents?: WorkerAgent[];
    }
  /** From a worker: the tools of its MCP servers now, whenever they change. */
  | { type: "worker_tools"; tools: McpToolInfo[] }
  /**
   * This computer's MCP servers: listed, or one turned on or off. Answered only for a device that
   * lends a folder now, by its own worker. Replies `mcp_servers`.
   */
  | { type: "worker_mcp"; action: "list" | "on" | "off"; server?: string }
  /**
   * The agent's own MCP servers on the core's machine, for a client there only: those of `session`,
   * or without one those a session in `cwd` would have. Replies `mcp_servers`.
   */
  | { type: "core_mcp"; action: "list" | "on" | "off"; server?: string; session?: SessionId; cwd?: string }
  /** From a worker: the folders it lends beside `root` now, as the person there set them (kb/add-dir.md). */
  | { type: "worker_folders"; folders: string[] }
  /**
   * Answers `work`. `text` is all the agent sees. `change.file` is absolute on the worker. `data`:
   * what a file operation brings back, as base64 bytes or JSON.
   */
  | {
      type: "work_done";
      call: string;
      ok: boolean;
      text: string;
      change?: WorkChange;
      data?: string;
      /** A picture `read` found, for the model to see (kb/worker-pictures.md). */
      image?: WorkImage;
    }
  // Files between computers (kb/file-transfers.md).
  /** Answers `file_offer`: from the worker it was offered to, or a local connection for the core's machine. */
  | { type: "file_answer"; transfer: string; accept: boolean }
  /** Local only: this connection shows a person the files offered to the core's machine. */
  | { type: "watch_files" }
  /**
   * A person sends `path` from the computer they type on to the computer `to` (kb/send-command.md):
   * the core's machine for a local connection, else the folders this device lends now. No `to`:
   * the only computer it could go to.
   */
  | { type: "send_file"; path: string; to?: string }
  /**
   * Who spent how much of the accounts, from the core's ledger (kb/usage-ledger.md). A guest sees
   * itself as `you` and the rest as `owner` or `guest N`. Replies `stats`.
   */
  | { type: "stats" }
  // A session's shared notes (kb/session-notes.md). Each change goes to everyone attached.
  /** `text` at most `SESSION_NOTE_MAX` characters. Replies `session_note`. */
  | { type: "create_session_note"; session: SessionId; text?: string; forAgent?: boolean }
  /**
   * One replace against `version`, the last version this client applied (kb/note-transform.md).
   * `tag` comes back on the push, so the client knows its own edit. Replies `session_note_edited`,
   * or `session_note_behind` with the whole note when `version` is older than the core keeps.
   */
  | { type: "edit_session_note"; session: SessionId; note: NoteId; version: number; edit: NoteEdit; tag: string }
  | { type: "delete_session_note"; session: SessionId; note: NoteId }
  /** Whether the session's agents get the note at their next prompt (kb/notes-to-agent.md). */
  | { type: "set_session_note_agent"; session: SessionId; note: NoteId; forAgent: boolean }
  /**
   * What this client has typed in its prompt box for a session it is attached to, at most
   * `DRAFT_MAX` characters. Empty: nothing now. Goes to the others attached as `draft`, never logged
   * (kb/drafts.md).
   */
  | { type: "draft"; session: SessionId; text: string }
  /** The prompts a rewind can go back to. Replies `rewind_points` (kb/rewind.md). */
  | { type: "rewind_points"; session: SessionId }
  /** Back to just before the prompt at seq `to`: its files and the conversation. Refused while a turn runs. */
  | { type: "rewind"; session: SessionId; to: number }
  /** Takes back the last rewind, while no prompt has run since. */
  | { type: "undo_rewind"; session: SessionId }
  /**
   * From the owner's own devices. A Claude Code transcript, or a bundle `export_session` wrote,
   * becomes a session that shows its history and resumes it (kb/claude-import.md). `cwd` and `profile` default to the transcript's folder
   * and the default profile.
   */
  | { type: "import_session"; path: string; cwd?: string; profile?: string }
  /**
   * From the owner's own devices. Writes the session to `path` as a bundle another wisp imports
   * (kb/session-bundle.md), or with `claude` hands its conversation to the Claude Code CLI.
   */
  | { type: "export_session"; session: SessionId; path?: string; claude?: true }
  /** From the owner's own devices. What `import_session` can take in a folder: Claude Code's conversations there and `.wisp` files. */
  | { type: "import_choices"; cwd: string };

/** The longest a draft may be, in UTF-16 code units. */
export const DRAFT_MAX = 2000;

/** The longest a session's note may be, in UTF-16 code units. */
export const SESSION_NOTE_MAX = 20_000;

/** A note's id, unique within its session. */
export type NoteId = string;

/** Replaces `remove` characters at `at` with `insert`. Offsets count UTF-16 code units. */
export type NoteEdit = { at: number; remove: number; insert: string };

/** A session's note as it is now. `version` counts its edits. `by` changed it last, at `updatedAt`. */
export type SessionNote = {
  id: NoteId;
  text: string;
  version: number;
  forAgent: boolean;
  updatedAt: number;
  by: Actor;
};

/** Most folders a computer lends beside the one it was started in (kb/add-dir.md). */
export const FOLDERS_MAX = 20;

/** What a worker's MCP servers may offer (kb/worker-mcp.md): tools a server and in all, a result's text, a description. */
export const MCP_LIMITS = { perServer: 30, tools: 60, result: 100_000, description: 2048, schema: 16_384 };

/** A PNG, JPEG, GIF or WebP of at most `MAX_IMAGE_BYTES`, as base64. */
export type WorkImage = { mime: string; data: string };

/** Hunks in Claude Code's own shape. */
export type WorkChange = { file: string; created: boolean; hunks: Hunk[] };

/** Inputs use Claude Code's own names (file_path, old_string, command...). */
export type WorkTool = "read" | "write" | "edit" | "glob" | "grep" | "run";
/**
 * What a worker is asked: an agent's tool, `folder` for a person's new folder, or a step of a file
 * sent from or to it (`file_*`). Only `WorkTool`s are ever the agent's.
 */
export type WorkOp = WorkTool | "folder" | FileOp | McpOp;
/** `mcp_call`: a tool of one of its MCP servers. `mcp`: its servers listed or turned on or off. */
export type McpOp = "mcp_call" | "mcp";

/**
 * A custom agent of a worker's Claude Code, from its `.claude/agents` (kb/worker-custom-agents.md).
 * `tools` are Claude Code's names, `model` an alias or id.
 */
export type WorkerAgent = { name: string; description: string; prompt: string; tools?: string[]; model?: string };

/** What a worker sends of its custom agents at most: more or longer is cut. */
export const AGENT_LIMITS = { agents: 50, description: 2000, prompt: 32_000, tools: 50 };

/** A tool of an MCP server on a worker, as its server gave it. `inputSchema` is JSON Schema. */
export type McpToolInfo = {
  server: string;
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  readOnly?: boolean;
};

/**
 * An MCP server on a worker. `folder`: the lent folder whose `.mcp.json` names it, absent for
 * one of that computer's wisp config. `off` until its person turns on one from a folder.
 */
export type McpServerInfo = {
  name: string;
  folder?: string;
  transport: "stdio" | "http" | "sse";
  /** `sign in`: only an agent's own server says so. */
  state: "off" | "starting" | "on" | "failed" | "sign in";
  tools: number;
  /** Where the agent has it from, as its backend names it. Only in the answer to `core_mcp`. */
  scope?: string;
  error?: string;
};
export type FileOp = "file_list" | "file_read" | "file_open" | "file_write" | "file_end" | "file_abort";

/** What `send_file` sends: one file, or a folder as its files. `path` is relative, with `/`. */
export type FileListing = {
  name: string;
  kind: "file" | "folder";
  files: { path: string; bytes: number; sha256: string }[];
  bytes: number;
  /** Links and other entries that are not plain files, left out of a folder. */
  skipped: number;
};

/** A file on its way, as the people at either end see it. `call`: the sending agent's tool call. */
export type FileProgress = {
  transfer: string;
  from: string;
  to: string;
  name: string;
  bytes: number;
  sent: number;
  state: "waiting" | "sending" | "done" | "failed";
  session?: SessionId;
  call?: CallId;
  /** Where it landed, as the receiving computer names it, once done. Why not, once failed. */
  text?: string;
};

/** In `core_info` for local connections and approvers. `device` is its device id. */
/** `folders`: what it lends beside `root`, added by the person at that computer. */
export type WorkerInfo = { name: string; os: string; root: string; device: string; shell?: string; folders?: string[] };

/** A browser's `PushSubscription.toJSON()` without `expirationTime`. Keys are base64url. */
export type PushSubscriptionInput = { endpoint: string; keys: { p256dh: string; auth: string } };

/**
 * Each on by default. `needs_you`: an agent asks for a permission or a plan decision. `limits`: an
 * account reached its limit, or the core switched profiles because of it.
 */
export type PushKinds = { needs_you: boolean; completed: boolean; failed: boolean; limits: boolean };

/**
 * Sealed to the subscription. `title`: the session's, or "a session" when `[remote] pushTitles` is
 * false. `core`: the first 8 hex of the core's key. `tag` is the same for every push of one session.
 */
export type PushPayload = {
  v: 1;
  kind: "needs_you" | "completed" | "failed" | "limit" | "switched" | "test";
  session?: SessionId;
  title: string;
  core: string;
  tag: string;
};

export type CoreMessage =
  /**
   * The answer to `hello`. `user`: who the core takes this connection to be. `modes`: each backend's
   * permission modes. `local`: on the core's own machine, else `device` names the approved device and
   * core paths mean nothing to the client. `cwd`: where the core started, the default for a session
   * a client elsewhere creates.
   */
  | {
      type: "welcome";
      protocol: number;
      core: string;
      user: string;
      modes: Record<string, Option[]>;
      profiles: Profile[];
      local: boolean;
      /** The core's machine, or a device that may approve others: it invites and runs pools, MCP and folders. */
      owner?: boolean;
      device?: { id: string; name: string };
      /** The core machine's host name, for a device to keep the core under. */
      name?: string;
      /** Absent on the local socket. */
      reach?: Reach;
      home: string;
      cwd: string;
      /** To a guest: its own note, else the one for every guest. */
      note?: GuestNote;
      /** To a device a session link let in: that session. */
      session?: SessionId;
    }
  | { type: "reply"; id: number; result: Result }
  /** To a guest when the note it reads changes. No `note`: there is none now. */
  | { type: "note"; note?: GuestNote }
  /** To the owner's own devices when a pool changes: all of them. */
  | { type: "pools"; pools: Pool[] }
  /** To a device in a pool, at welcome and when one of its pools changes: those it is in. */
  | { type: "my_pools"; pools: PoolSeen[] }
  /** To the session's own people attached to it: a guest's prompt was refused for the session's mode. */
  | { type: "guest_refused"; session: SessionId; by: string; mode: string }
  /** To a guest, at welcome and when they change: the folders of the core's machine shared with it. */
  | { type: "my_folders"; folders: string[] }
  | { type: "error"; id?: number; code: ErrorCode; message: string }
  | { type: "event"; session: SessionId; event: Event }
  /** A session was created or its listing changed. Sent to every client, attached or not. */
  | { type: "session"; session: SessionInfo }
  | { type: "session_deleted"; session: SessionId }
  /**
   * What a prompt in a new session would run with: the `[agent]` settings, else what the backend
   * reports. Sent after `welcome` once known, and to every client when it changes.
   */
  | {
      type: "agent_defaults";
      backend: string;
      model?: string;
      resolved?: string;
      modelName?: string;
      effort?: string;
      mode?: string;
      profile: string;
    }
  /** Code pairing, to a device that committed in its hello. */
  | { type: "pair_nonce"; nonce: string }
  /** The core shows the owner the same code. `dial()` checks it against its own. */
  | { type: "pending"; code: string; expiresAt: number }
  | { type: "pong" }
  /**
   * To local connections, approver devices and the worker's own device. `first`: its first offer
   * since pairing. Not sent when the same worker comes back within the grace after a drop.
   */
  | { type: "worker_joined"; name: string; os: string; root: string; device: string; first: boolean }
  /** A worker's link has been gone longer than the grace (ten seconds), to the same peers. */
  | { type: "worker_left"; name: string; device: string }
  /** The device offered again from another connection: this one no longer takes work. */
  | { type: "worker_replaced"; message: string }
  /** `cwd` is under the worker's root. Answered with `work_done` for `call`. */
  | { type: "work"; call: string; cwd: string; tool: WorkOp; input: Record<string, unknown> }
  /**
   * A file for this computer, answered with `file_answer` within `expiresAt`. `auto`: between the
   * owner's own computers, so one of full access takes it without asking.
   */
  | {
      type: "file_offer";
      transfer: string;
      from: string;
      name: string;
      bytes: number;
      files: number;
      expiresAt: number;
      auto?: boolean;
      /** A session on this computer fetched it, so its tools' computer takes it (kb/file-fetch.md). */
      fetched?: boolean;
      /** The sending agent's word on what it is, at most 200 characters. */
      note?: string;
    }
  /**
   * A session on `from` asks for a file of this computer (kb/file-fetch.md). Answered with
   * `file_answer` within `expiresAt`. Nothing leaves without a person's yes.
   */
  | { type: "file_request"; transfer: string; from: string; path: string; expiresAt: number; note?: string }
  /** The offer or request was answered, by another screen or by nobody in time. */
  | { type: "file_offer_ended"; transfer: string }
  | ({ type: "file_progress" } & FileProgress)
  /** To local connections and approver devices whenever they change. */
  | { type: "devices"; devices: Device[]; pending: PendingDevice[] }
  /** To local connections and approver devices. */
  | { type: "device_paired"; device: Device; how: "ticket" | "code" | "key" }
  /** `by`: the approver device's name, or "this machine". Keep nothing until the person agrees. */
  | { type: "introduced"; by: string; cores: IntroducedCore[] }
  /** Sent to every client after the config changed or a profile was asked again. */
  | { type: "profiles"; profiles: Profile[] }
  /** Sent to every client after the config changed or a profile was asked again. */
  | ({ type: "core_info" } & CoreInfo)
  /** As the backend last reported them. Sent to every client. `at`: when they were learned, in ms. */
  | { type: "limits"; backend: string; profile: string; windows: LimitWindow[]; at?: number }
  /**
   * Text as it is written, never stored. The finished `message` or `thinking` with the same `id`
   * replaces it. A client that attaches mid-block gets only the rest of the block.
   */
  | {
      type: "delta";
      session: SessionId;
      agent: AgentId;
      id: string;
      kind: "message" | "thinking";
      text: string;
      parent?: CallId;
      subagent?: SubagentId;
    }
  /** A running subagent's spend so far, as the backend reports it. Never stored (kb/subagent-bar.md). */
  | {
      type: "subagent_progress";
      session: SessionId;
      agent: AgentId;
      subagent: SubagentId;
      usage: SubagentUsage;
    }
  /**
   * A subagent's own context after its last request, and the window of its model once known. Never
   * stored, and only when the backend says which subagent wrote the message.
   */
  | {
      type: "subagent_context";
      session: SessionId;
      agent: AgentId;
      subagent: SubagentId;
      usedTokens: number;
      windowTokens?: number;
      model?: string;
    }
  /**
   * A limited device's own place in each window of an account (kb/guest-limits.md). To that device
   * alone: its allowance, its estimate and the owner's reserve are its own.
   */
  | { type: "standing"; profile: string; windows: StandingWindow[]; at?: number }
  /**
   * Sent first on an `attach` that asked for an outline: events before seq `before` come outlined,
   * with each turn's prompt and end but nothing it did in between. 0: nothing is outlined.
   */
  | { type: "outline"; session: SessionId; before: number }
  /** A session's notes, sent on `attach` before any change to them. */
  | { type: "session_notes"; session: SessionId; notes: SessionNote[] }
  /** A note made, to everyone attached. To one client whose edit came too late, the note as it is now. */
  | { type: "session_note"; session: SessionId; note: SessionNote }
  /** An edit as the core applied it, taking the note to `version`. `tag`: the sender's. */
  | {
      type: "session_note_edit";
      session: SessionId;
      note: NoteId;
      version: number;
      edit: NoteEdit;
      by: Actor;
      at: number;
      tag: string;
    }
  | { type: "session_note_agent"; session: SessionId; note: NoteId; forAgent: boolean; by: Actor; at: number }
  | { type: "session_note_deleted"; session: SessionId; note: NoteId; by: Actor }
  /**
   * What someone else attached is typing, to the rest attached. `key`: their connection, so two
   * devices of one person stay apart. An empty `text`: their draft is gone. Sent on `attach` for
   * each draft open then.
   */
  | { type: "draft"; session: SessionId; key: string; name: string; text: string };

/** `name` is the backend's own, such as `five_hour`. `resetsAt` is in ms. */
export type LimitWindow = { name: string; usedPercent: number; resetsAt?: number };

/** A limited device's share of one window, in percent points of the account's limit. */
export type StandingWindow = {
  name: string;
  /** Its allowance for the window. */
  allowance: number;
  /** What it has spent of it, by estimate. */
  used: number;
  resetsAt?: number;
  /** The owner's reserve: the account's used percent above which no guest starts a turn. */
  reserve?: number;
};

export type Result =
  | { type: "done" }
  | { type: "sessions"; sessions: SessionInfo[] }
  | { type: "session"; session: SessionInfo }
  /** `owner`: whether its owner rows were set to the profile's account, already were, or no account was found. */
  | { type: "imported"; session: SessionInfo; owner: "adopted" | "kept" | "unknown" }
  /** `command`: what resumes it in the Claude Code CLI. */
  | { type: "exported"; path?: string; command?: string }
  | { type: "import_choices"; claude: ClaudeConversation[]; files: { path: string; at: number }[] }
  | { type: "prompted"; seq: number }
  /** The prompt waits behind the running turn. `seq` is its `prompt_queued` event. */
  | { type: "queued"; queued: QueuedId; seq: number }
  | { type: "files"; files: FileEntry[] }
  | { type: "image"; mime: string; data: string }
  | { type: "devices"; devices: Device[]; pending: PendingDevice[] }
  | { type: "ticket"; ticket: string; expiresAt: number }
  /** Nothing changed. Renaming and the approver flag go through `set_device`. */
  | { type: "already_paired"; device: { id: string; name: string; approver: boolean } }
  /** `delivered`: the device was connected and has it. Otherwise it is held for its next connection. */
  | { type: "introduction"; delivered: boolean }
  /** `publicKey`: the core's VAPID key, base64url of the uncompressed point, for `applicationServerKey`. */
  | {
      type: "push_info";
      available: boolean;
      reason?: string;
      publicKey?: string;
      kinds: PushKinds;
      endpoints: string[];
    }
  | { type: "push_tested"; delivered: number; failed: number }
  | { type: "agent_options"; models: ModelOption[]; modes: Option[]; commands: Command[]; profiles: Profile[] }
  | { type: "refreshing" }
  | { type: "notes"; general?: string; devices: Record<string, string> }
  | { type: "guest_accounts"; general?: string[]; devices: Record<string, string[]> }
  | ({ type: "guest_limits" } & GuestLimitsList)
  | { type: "pools"; pools: Pool[] }
  | { type: "pool"; pool: Pool }
  /** `link`: the `wisp1s:` text, absent once turned off. */
  | { type: "link"; link?: string }
  | { type: "shares"; shares: Share[] }
  | { type: "folder"; cwd: string }
  /** `send_file` began: its `file_progress` carries `transfer`. */
  | { type: "sending"; transfer: string; name: string }
  | { type: "mcp_servers"; servers: McpServerInfo[] }
  | { type: "stats"; people: StatsPerson[]; accounts: StatsAccount[] }
  | { type: "session_note"; note: SessionNote }
  | { type: "session_note_edited"; version: number }
  /**
   * Newest first. `files`: the session's files are saved before each prompt (not on another
   * computer, nor without git). `saved`: this prompt's were. `changed`: files that differ from
   * how the agents left them. `undo`: the last rewind can be taken back.
   */
  | { type: "rewind_points"; points: RewindPoint[]; files: boolean; changed: number; undo: boolean }
  | { type: "session_note_behind"; note: SessionNote }
  | ({ type: "core_info" } & CoreInfo);

/** A person's prompt a rewind can go back to before. `text` is cut to 200 characters. */
export type RewindPoint = { seq: number; at: number; by: string; text: string; saved: boolean };

/** Tokens as stats show them. `input` holds cache writes and the subagents' tokens too. `cacheRead`: cache in. */
export type StatsTokens = { input: number; output: number; cacheRead: number };

/**
 * One person's lifetime numbers. `who` is a name for a viewer of full access, else `you`, `owner`
 * or `guest N`. Days are the core's local days.
 */
export type StatsPerson = {
  who: string;
  you?: boolean;
  /** The device of the row, for the core's machine only: there `l` opens its limits. */
  device?: string;
  turns: number;
  tokens: StatsTokens;
  /** The most tokens of every kind in one day. */
  peakDay: number;
  longestTurnMs: number;
  /** Days in a row with a turn, ending today or yesterday. */
  streak: number;
  longestStreak: number;
};

/**
 * A plan window of one profile: what each person used since it began. `spans`: for a viewer of full
 * access, how many spans of readings the estimate rests on, absent when it is the share of the
 * window's tokens instead.
 */
export type StatsWindow = {
  name: string;
  /** Since when it counts, in ms. From the known reset time, else the window's length back from now. */
  since: number;
  resetsAt?: number;
  usedPercent?: number;
  spans?: number;
  people: {
    who: string;
    you?: boolean;
    tokens: StatsTokens;
    /** Percent points of the account's window, by estimate (kb/guest-limits.md). */
    used?: number;
    /** A guest's allowance in percent points: for the guest itself and the owner. */
    allowance?: number;
  }[];
};

export type StatsAccount = { profile: string; windows: StatsWindow[] };

/** A value per plan window, in percent points of the account's limit. */
export type LimitValues = { five_hour?: number; seven_day?: number };

/**
 * What a guest may use and pick. `pool`: for every guest together, split evenly among those who can
 * use the account, in the general rule only. `allowance`: one guest's own, in a device's rule only.
 * `models`: the ids it may pick, all when absent. `effort`: the highest level. `sessions`: turns
 * running at once.
 */
export type GuestRule = {
  pool?: LimitValues;
  allowance?: LimitValues;
  models?: string[];
  effort?: string;
  sessions?: number;
};

/** `reserve`: the used percent of an account window above which no guest starts a turn. */
export type GuestLimitsList = { reserve?: LimitValues; general?: GuestRule; devices: Record<string, GuestRule> };

/**
 * Guest devices that share sessions and accounts. `profiles`: what its sessions run on, and what
 * its members may run their own on. `share`: percent points of each account window for the pool
 * together, split evenly among its members.
 */
export type Pool = { id: string; name: string; members: string[]; profiles?: string[]; share?: LimitValues };

/** A session or a folder of the core's machine shared with one guest's device. */
export type Share = { device: string; session?: SessionId; folder?: string };

/** A pool as one of its members sees it: the other members by name. */
export type PoolSeen = { id: string; name: string; people: string[] };

/** The owner's note a guest reads, never given to the agent. `version` changes with the text. */
export type GuestNote = { text: string; version: string };

/**
 * A backend config folder the owner signed into. `default` has no `dir`. `reason`: why unavailable.
 * `backend`: which agent runs on it, absent for Claude Code.
 */
export type Profile = {
  id: string;
  backend?: string;
  dir?: string;
  label?: string;
  available: boolean;
  reason?: string;
  account?: Account;
  /** The provider the agent is pointed at instead of its own, as `nexus`. */
  gateway?: string;
  /** What to run to sign in, when it is not the agent's own sign-in: the gateway's. */
  signIn?: string[];
};

/** As the backend reports it. Private to the owner: sent only on the local socket, never logged. */
export type Account = { email?: string; organization?: string; plan?: string; provider?: string };

/** What the core runs with, for a settings screen. Read only. */
export type CoreInfo = {
  limits?: { backend: string; profile: string; windows: LimitWindow[]; at?: number }[];
  core: string;
  data: string;
  socket: string;
  /** Absolute. */
  config?: string;
  configExists?: boolean;
  allowBypass: boolean;
  keepApiKey: boolean;
  /** The `[agent]` settings in force. `switchOrder` is the order the core would switch in. */
  defaults: {
    model?: string;
    effort?: string | null;
    mode?: string;
    profile?: string;
    switchOnLimit: boolean;
    switchOrder: string[];
    /** The context, in tokens, at which an idle session compacts before its cache expires. Absent: off. */
    idleCompact?: number;
    /** Messages between two sessions before they wait for a person (kb/session-message-cap.md). */
    messageCap?: number;
  };
  profiles: Profile[];
  /** Local connections and approvers only. */
  workers?: WorkerInfo[];
  /** `key`: the core's public key, once the listener first started. `problem`: why it does not listen. */
  remote?: {
    listen?: string;
    listening: boolean;
    /** As `host:port`: a wildcard host stays a wildcard. */
    address?: string;
    /** ws:// URLs a device dials, one per interface for a wildcard bind, at most 4. */
    addresses?: string[];
    key?: string;
    problem?: string;
    showEmail: boolean;
    /** The modes a guest prompts a shared session in: `ask` (Ask, Plan, Strict), `auto` adds Auto and Accept edits, `any`. */
    guestModes?: "ask" | "auto" | "any";
    /** A device dials the relay at `<url>/c/<key>`. */
    relay?: { url: string; connected: boolean; problem?: string };
  };
};

/** `name` is without the slash. `argumentHint` such as `<file>`. */
export type Command = { name: string; description: string; argumentHint?: string };

/** `id` is what to send back. `name` and `description` are the backend's words, for a person. */
export type Option = { id: string; name: string; description: string };

/**
 * `efforts`: empty when it has none. `resolved`: the id an alias stands for. `overflow`: listed below
 * the main choices. `badge`: a program it is offered under ("CVP: Defense Access"). `note`: such as
 * "Leaves Dec 17". `program`: offered only through a program.
 */
export type ModelOption = Option & {
  efforts: string[];
  resolved?: string;
  overflow?: boolean;
  badge?: string;
  note?: string;
  program?: boolean;
};

export type SessionInfo = {
  id: SessionId;
  cwd: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** The one a prompt goes to comes first. `waiting`: a question is open. `model`, `effort` and `mode` are the latest recorded. */
  agents: {
    agent: AgentId;
    backend: string;
    state: AgentState;
    waiting: boolean;
    model?: string;
    resolved?: string;
    modelName?: string;
    effort?: string;
    ultracode?: true;
    mode?: string;
    profile?: string;
    queued?: number;
    /** Work it left running in the background: shells, monitors, subagents and workflows. */
    background?: BackgroundTask[];
  }[];
  archived?: true;
  worker?: string;
  /** The pool it is shared with. */
  pool?: string;
  /** A link lets anyone who holds it in. */
  link?: true;
  changed?: { files: number; added: number; removed: number };
};

export type QueuedId = string;

/** A Claude Code conversation `import_session` can open. `at`: when it last changed. */
export type ClaudeConversation = { id: string; title: string; path: string; at: number };

/** `kind` as the backend names it, such as `local_bash` or `local_agent`. */
export type BackgroundTask = { id: string; kind: string; description: string; workflow?: WorkflowProgress };

/** A running workflow's phases and agents, as Claude Code last reported them (kb/workflow-progress.md). */
export type WorkflowProgress = { phases: string[]; agents: WorkflowAgent[] };

/** `phase` counts from 1. `state` is Claude Code's word, such as `queued`, `running` or `done`. */
export type WorkflowAgent = {
  label: string;
  state: string;
  phase?: number;
  model?: string;
  tokens?: number;
  tools?: number;
  lastTool?: string;
};

/** Another session, as a message between sessions names it: its title when it was sent. */
/** `notice`: written by wisp about that session, not by its agent (kb/peer-turn-ended.md). */
export type PeerSession = { session: SessionId; title: string; notice?: true };

/** `path` is relative to the session's folder, with `/` between parts. */
export type FileEntry = { path: string; dir: boolean };

/** Lines as in a unified diff: a first character of ` `, `-` or `+`, then the line. */
export type Hunk = { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] };

/** `path` is relative to the session's folder when inside it. */
export type FileChange = { path: string; added: number; removed: number; hunks?: Hunk[] };

/**
 * `key`: static public key, 64 lowercase hex. `addresses`: at most 4 ws:// or wss:// URLs.
 * `relay`: a wss:// URL. `name`: at most 40 printable characters.
 */
export type IntroducedCore = { name: string; key: string; addresses?: string[]; relay?: string };

/** `key` is its static public key in hex. */
export type Device = {
  id: string;
  key: string;
  name: string;
  added: number;
  lastSeen?: number;
  approver: boolean;
  worker?: true;
  reach?: Reach;
  /** The owner's limits apply to it though its reach is `all`. A device of `own` reach always has them. */
  limited?: true;
  connected: boolean;
};

/**
 * `all`: every session. `own`: only sessions bound to a worker this device offers, for a machine
 * someone else lent. Set from the core's machine only. A worker ticket makes `own` unless it says `all`.
 */
export type Reach = "all" | "own";

/** A device that completed the handshake and waits. `code` is what it shows. */
export type PendingDevice = {
  pending: string;
  device: string;
  key: string;
  name?: string;
  code: string;
  address: string;
  at: number;
  expiresAt: number;
};

export type ErrorCode =
  | "bad_request"
  | "unsupported"
  | "unknown_session"
  | "unknown_agent"
  | "unknown_ask"
  | "turn_running"
  | "no_turn"
  | "shutting_down"
  /** A message over `MAX_LINE`, or a picture over `MAX_IMAGE_BYTES`. */
  | "too_large"
  | "local_only"
  /** A guest over the owner's reserve, its allowance or a cap (kb/guest-limits.md). */
  | "over_limit"
  /** An `attach` whose replay a later attach, a detach or the session's end cut short. */
  | "cancelled"
  /** A device not yet approved, or one that is not an approver. */
  | "forbidden"
  | "internal";
