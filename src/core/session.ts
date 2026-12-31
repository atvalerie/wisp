import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type {
  Actor,
  AgentId,
  AskId,
  BackgroundTask,
  CoreMessage,
  EndReason,
  ErrorCode,
  Event,
  EventBody,
  Image,
  LimitWindow,
  McpServerInfo,
  McpToolInfo,
  PeerSession,
  Profile,
  QueuedId,
  Result,
  SessionId,
  SessionInfo,
  WorkChange,
  WorkerAgent,
  WorkflowProgress,
  WorkTool,
} from "../protocol.ts";
import { ANSWER_CHOICE } from "../protocol.ts";
import { hideEmails } from "../wire/text.ts";
import { nextFolders } from "./add-dir.ts";
import { claudeForkPoint, claudeTranscript, siblingTranscripts } from "./claude-fork.ts";
import type { GuestModes } from "./config.ts";
import { CrossAgents } from "./cross-agents.ts";
import type {
  AgentChoice,
  Baseline,
  Driver,
  DriverContext,
  DriverFactory,
  DriverOutput,
  McpAsk,
  SessionFiles,
  SessionMessages,
  SessionThreads,
} from "./driver.ts";
import { type Log, openLog } from "./log.ts";
import { peerText } from "./peer-text.ts";
import { type Backend, backendOf, DEFAULT_PROFILE, type ProfileSpec } from "./profiles.ts";
import { checkAnswers } from "./questions.ts";
import {
  type ConversationPoint,
  hiddenBy,
  lastRewind,
  RewindStore,
  rewindPath,
  rewindPoints,
  visible,
} from "./rewind.ts";
import { type Agent, isRunning, newAgent, trackAgent } from "./session-agent.ts";
import { notesBlock, notesPath, SessionNotes } from "./session-notes.ts";
import { addressed, isCommand, missed, NAMES } from "./shared-session.ts";
import type { Snapshots } from "./snapshots.ts";
import type { SendFrom } from "./transfers.ts";

export class WispError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export type Subscriber = (message: CoreMessage) => void;

/** Tokens by kind, as a running turn spends them. */
export type TokenUse = { input: number; output: number; cacheRead: number; cacheWrite: number };

/** What a guest's turn would run with, for its caps. `effort` null: the backend's own level. */
export type TurnChoice = { model?: string; effort: string | null; ultracode: boolean; subagentModel?: string };

export type SessionHooks = {
  data: string;
  makeDriver: DriverFactory;
  note(line: string): void;
  /** Called once per tick in which the session's `SessionInfo` changed beyond `updatedAt`. */
  changed?(session: Session): void;
  recorded?(session: Session, event: Event): void;
  /** An account reached its limit during a turn of this session. */
  limited?(session: Session): void;
  /** A turn that took `asker`'s message ended unfinished and without answering it. */
  askerLeft?(asker: PeerSession, session: Session, reason: EndReason, message?: string): void;
  limits?(backend: string, profile: string, windows: LimitWindow[]): void;
  profiles?: {
    list(): Profile[];
    /** A profile's folder by id, kept for one removed from the config since. */
    spec(id: string): ProfileSpec | undefined;
    order: string[];
    switchOnLimit: boolean;
    /** Profiles known to be at their limit, with when they reset (null when not said). Shared by the core. */
    limited: Map<string, number | null>;
    /** The model a profile runs when none is chosen, when known. */
    defaultModel?(id: string): string | undefined;
  };
  defaults?: AgentChoice;
  /** What a device may touch now, for a worker session's strictness. */
  deviceReach?(device: string): "all" | "own";
  /** Whether this core allows yolo (`bypassPermissions`) at all (kb/yolo.md). */
  yolo?: boolean;
  /** Whether the owner's limits apply to a device: one of `own` reach, or one switched to them. */
  deviceLimited?(device: string): boolean;
  /** The owner's ordered profiles for a guest device, undefined for none or a device of full access. */
  guestProfiles?(device: string): string[] | undefined;
  /** The accounts a pool's sessions run on, in order, or undefined for none of its own. */
  poolProfiles?(pool: string): string[] | undefined;
  /** Limits on a guest's turns (kb/guest-limits.md). Absent: none. */
  guests?: {
    /** Why `device` may not start a turn on `profile` now: the owner's reserve or its allowance. */
    blocked(device: string, profile: string): string | undefined;
    /** Why `device` may not run a turn with this choice, or one more beside its others running. */
    refused(device: string, now: TurnChoice, session: SessionId): string | undefined;
    /** Why a running turn that has spent `tokens` so far is to stop: past the allowance by the margin. */
    overrun(device: string, profile: string, model: string | undefined, tokens: TokenUse): string | undefined;
  };
  /** A listed profile that is gone or signed out, said once. */
  skippedProfile?(profile: string, why: string): void;
  /** What the session's agent may send to other computers, and how (transfers.ts). */
  files?(from: SendFrom): SessionFiles;
  /** The threads the session's agent may start and read (threads.ts). */
  threads?(parent: Session): SessionThreads;
  /** The other sessions the session's agent may message (session-messages.ts). */
  messages?(session: Session): SessionMessages;
  /** The folders a device's worker lends beside its root now (kb/add-dir.md). */
  workerFolders?(device: string): string[];
  /** The tools of a device's worker's own MCP servers now (kb/worker-mcp.md). */
  workerTools?(device: string): McpToolInfo[];
  workerAgents?(device: string): WorkerAgent[];
  /** The folder's files before each prompt, for a session on the core's machine (kb/rewind-snapshots.md). */
  snapshots?: Snapshots;
  /** Runs a tool of a worker session on its worker's device (workers.ts). */
  work?(
    device: string,
    cwd: string,
    tool: WorkTool | "mcp_call",
    input: Record<string, unknown>,
  ): Promise<{ ok: boolean; text: string; change?: WorkChange; data?: string }>;
};

const CORE: Actor = { kind: "core" };
const MOVED = "the owner's accounts for this guest changed";

/** Whether a guest's prompt runs in `mode` when the owner allows `allowed` (kb/guest-modes.md). */
export function guestMayPrompt(allowed: GuestModes, mode: string): boolean {
  if (allowed === "any") return true;
  // Ask, Plan and Strict run nothing the session's people did not allow.
  if (mode === "default" || mode === "plan" || mode === "dontAsk") return true;
  return allowed === "auto" && (mode === "auto" || mode === "acceptEdits");
}

export class Session {
  readonly agents = new Map<AgentId, Agent>();
  /** The agent a prompt goes to when it names none. */
  private current: AgentId = "a1";
  private readonly subscribers = new Set<Subscriber>();
  private cwd = "";
  private worker: { name: string; os: string; device: string; shell?: string; reach?: "own" } | undefined;
  /** The device whose person made the session, undefined for the core's machine. */
  private creator: string | undefined;
  /** The session whose agent started this one as a thread. */
  private parent: SessionId | undefined;
  private title = "";
  /** Who gave the current title: a person (at creation or later) is never overridden. */
  private titledBy: "none" | "person" | "core" | "agent" = "none";
  private closed = false;
  private archived = false;
  /** Someone prompted it once, a person or another session. */
  private prompted = false;
  private pooled: string | undefined;
  private linked = false;
  /** Sessions this one messages, and is messaged by, without asking (kb/session-messages.md). */
  private readonly peers = new Set<SessionId>();
  private readonly changedFiles = new Set<string>();
  private added = 0;
  private removed = 0;
  private shape = "";
  private dirty = false;
  /** The notes everyone in the session edits, kept beside the log and never in it (kb/session-notes.md). */
  readonly notes: SessionNotes;
  /** Where each agent's conversation can go back to (kb/rewind.md). */
  private readonly rewinds: RewindStore;
  /** A rewind or its undo is changing the files and the agents: no turn starts meanwhile. */
  private rewinding = false;
  /** The session is shutting down: nothing more is saved. */
  private closing = false;

  private constructor(
    readonly id: SessionId,
    private readonly log: Log,
    private readonly hooks: SessionHooks,
  ) {
    this.rewinds = new RewindStore(rewindPath(hooks.data, id));
    for (const event of log.events) this.track(event);
    this.notes = new SessionNotes(notesPath(hooks.data, id), id, (message) => {
      for (const subscriber of this.subscribers) subscriber(message);
    });
  }

  /**
   * An empty `title` means none: the first prompt will give one. `like` holds choices copied from
   * another session, recorded by `by`. The config defaults fill what it leaves out.
   */
  static create(
    id: SessionId,
    cwd: string,
    title: string,
    by: Actor,
    hooks: SessionHooks,
    like: AgentChoice = {},
    worker?: { name: string; os: string; device: string; shell?: string; reach?: "own" },
    from?: SessionId,
  ): Session {
    const session = new Session(id, openLog(logPath(hooks.data, id)), hooks);
    session.record(by, {
      type: "session_created",
      cwd,
      title,
      ...(worker ? { worker } : {}),
      ...(from ? { from } : {}),
    });
    const defaults = hooks.defaults ?? {};
    const who = (key: keyof AgentChoice) => (like[key] ? by : CORE);
    const mode = like.mode || defaults.mode;
    const profile = like.profile || defaults.profile;
    const listed = session.listedStart();
    const backend = session.backendAt(listed ?? profile);
    session.record(CORE, { type: "agent_added", agent: "a1", backend });
    // A model and an effort are one agent's own words, so another agent does not start with them.
    const words = session.wordsAt(listed ?? profile);
    const liked = session.wordsAt(profile) === words ? like : {};
    const given = session.wordsAt(defaults.profile) === words ? defaults : {};
    const model = liked.model || given.model;
    const effort = liked.effort || given.effort;
    if (model) session.record(who("model"), { type: "agent_model", agent: "a1", model });
    if (effort) session.record(who("effort"), { type: "agent_effort", agent: "a1", effort });
    if (mode) session.record(who("mode"), { type: "agent_mode", agent: "a1", mode });
    if (profile) session.record(who("profile"), { type: "agent_profile", agent: "a1", profile });
    if (!worker && like.folders?.length) {
      session.record(by, { type: "agent_folders", agent: "a1", folders: like.folders });
    }
    session.leaveYolo(like.mode && by.kind === "user" ? by.device?.id : undefined);
    if (listed && listed !== (profile || "default")) {
      session.record(CORE, { type: "agent_profile", agent: "a1", profile: listed });
    }
    return session;
  }

  /** Records what a prompt would run with, by the agent so none of it becomes a choice. */
  fill(baseline: Baseline): void {
    if (this.closed) return;
    const agent = this.agents.get(this.current);
    if (agent && !agent.turn && agent.state === "idle") {
      const model = agent.chosen.model ?? agent.model ?? baseline.model;
      const entry = baseline.models.find((m) => m.id === model);
      if (model !== agent.model || entry?.resolved !== agent.resolved || entry?.name !== agent.modelName) {
        this.record(
          { kind: "agent", agent: agent.id },
          {
            type: "agent_model",
            agent: agent.id,
            model,
            ...(entry?.resolved ? { resolved: entry.resolved } : {}),
            ...(entry?.name ? { name: entry.name } : {}),
          },
        );
      }
      if (agent.mode === undefined && baseline.mode) {
        this.record({ kind: "agent", agent: agent.id }, { type: "agent_mode", agent: agent.id, mode: baseline.mode });
      }
    }
  }

  /** The agent that runs on a profile, by its id. */
  private backendAt(profile: string | undefined): Backend {
    return backendOf(this.hooks.profiles?.spec(profile ?? DEFAULT_PROFILE));
  }

  /** Whose model names a profile takes: its agent's, or a gateway's for that agent (kb/nexus-gateway.md). */
  private wordsAt(profile: string | undefined): string {
    const gateway = this.hooks.profiles?.spec(profile ?? DEFAULT_PROFILE)?.gateway?.kind;
    return gateway ? `${this.backendAt(profile)} ${gateway}` : this.backendAt(profile);
  }

  /** The profile of the agent prompts go to. */
  profileOf(): string {
    return this.agents.get(this.current)?.profile ?? "default";
  }

  /** What was chosen for the agent prompts go to, to start another session like it. */
  choices(): AgentChoice {
    const agent = this.agents.get(this.current);
    if (!agent) return {};
    // Said when the config's own profile is another agent's by now: the model goes with this one.
    const elsewhere = !agent.profile && this.backendAt(this.hooks.defaults?.profile) !== agent.backend;
    return { ...agent.chosen, ...(elsewhere ? { profile: DEFAULT_PROFILE } : {}) };
  }

  static open(id: SessionId, hooks: SessionHooks): Session {
    const session = new Session(id, openLog(logPath(hooks.data, id)), hooks);
    session.settle("the core stopped before this turn ended");
    // Only that computer could have set yolo on a session there, so a resumed one keeps it.
    session.leaveYolo(session.workerDevice);
    return session;
  }

  /**
   * Whether `device` (undefined for the core's machine) may put this session in yolo: on another
   * computer only that computer itself, guest or not, and here only on a core with `[core] yolo`.
   */
  mayYolo(device: string | undefined): boolean {
    const w = this.worker;
    return w ? device === w.device : this.hooks.yolo === true;
  }

  /** A session copied, made or resumed in yolo that `device` may not set goes back to the default mode. */
  private leaveYolo(device: string | undefined): void {
    if (this.mayYolo(device)) return;
    for (const agent of this.agents.values()) {
      if (agent.mode !== "bypassPermissions" && agent.chosen.mode !== "bypassPermissions") continue;
      this.record(CORE, { type: "agent_mode", agent: agent.id, mode: "default" });
    }
  }

  /** Never prompted, titled, shared or given notes: opened and left (kb/blank-sessions.md). */
  get blank(): boolean {
    return !this.prompted && !this.title && !this.pooled && !this.linked && this.notes.list().length === 0;
  }

  /** The device whose worker this session's tools run on, undefined for a session on the core's machine. */
  get workerDevice(): string | undefined {
    return this.worker?.device;
  }

  /** The device that started this session, wherever it runs: undefined for the core's machine. */
  get starter(): string | undefined {
    return this.creator ?? this.worker?.device;
  }

  /** The session whose agent started this one, if a thread. */
  get from(): SessionId | undefined {
    return this.parent;
  }

  /** Where and by whom this session was made, to start a thread like it. */
  origin(): {
    cwd: string;
    by: Actor;
    worker?: { name: string; os: string; device: string; shell?: string; reach?: "own" };
  } {
    return { cwd: this.cwd, by: this.log.events[0]?.by ?? CORE, ...(this.worker ? { worker: this.worker } : {}) };
  }

  get events(): readonly Event[] {
    return this.log.events;
  }

  info(): SessionInfo {
    const events = this.log.events;
    return {
      id: this.id,
      cwd: this.cwd,
      title: this.title,
      ...(this.worker ? { worker: this.worker.name } : {}),
      createdAt: events[0]?.at ?? 0,
      updatedAt: events.at(-1)?.at ?? 0,
      agents: this.inOrder().map((a) => ({
        agent: a.id,
        backend: a.backend,
        state: a.state,
        waiting: a.asks.size > 0,
        ...(a.model ? { model: a.model } : {}),
        ...(a.resolved ? { resolved: a.resolved } : {}),
        ...(a.modelName ? { modelName: a.modelName } : {}),
        ...(a.effort ? { effort: a.effort } : {}),
        ...(a.chosen.ultracode ? { ultracode: true as const } : {}),
        ...(a.mode ? { mode: a.mode } : {}),
        profile: a.profile ?? "default",
        ...(a.queue.length ? { queued: a.queue.length } : {}),
        ...(a.background.length ? { background: a.background.map((t) => withWorkflow(t, a.workflows)) } : {}),
      })),
      ...(this.archived ? { archived: true as const } : {}),
      ...(this.pooled ? { pool: this.pooled } : {}),
      ...(this.linked ? { link: true as const } : {}),
      ...(this.changedFiles.size
        ? { changed: { files: this.changedFiles.size, added: this.added, removed: this.removed } }
        : {}),
    };
  }

  /** The agents, the one prompts go to first. */
  private inOrder(): Agent[] {
    const all = [...this.agents.values()];
    return [...all.filter((a) => a.id === this.current), ...all.filter((a) => a.id !== this.current)];
  }

  /** Replays stored events from `from`, then sends live ones. Both happen in one tick, so nothing falls between. */
  attach(subscriber: Subscriber, from: number): void {
    this.checkFrom(from);
    for (const event of this.log.events.slice(from)) subscriber({ type: "event", session: this.id, event });
    this.subscribers.add(subscriber);
  }

  /** Adds a subscriber that reads the stored events itself, as a paced `feed` does. */
  subscribe(subscriber: Subscriber): void {
    this.subscribers.add(subscriber);
  }

  checkFrom(from: number): void {
    if (!Number.isInteger(from) || from < 0 || from > this.log.events.length) {
      throw new WispError("bad_request", `from must be 0..${this.log.events.length}`);
    }
  }

  detach(subscriber: Subscriber): void {
    this.subscribers.delete(subscriber);
  }

  /** Starts a turn now. Refused while one runs: `send` queues instead. */
  prompt(by: Actor, agentId: AgentId | undefined, text: string, images?: Image[]): number {
    if (this.busy) throw new WispError("turn_running", `${this.agent(agentId).id} is still working`);
    return this.start(this.addressee(by, agentId, text, images), by, text, images);
  }

  send(
    by: Actor,
    agentId: AgentId | undefined,
    text: string,
    images?: Image[],
  ): { type: "prompted"; seq: number } | { type: "queued"; queued: QueuedId; seq: number } {
    const agent = this.addressee(by, agentId, text, images);
    // One agent works at a time: they share the folder.
    if (!this.busy) return { type: "prompted", seq: this.start(agent, by, text, images) };
    const queued = crypto.randomUUID().slice(0, 8);
    const event = this.record(by, {
      type: "prompt_queued",
      agent: agent.id,
      queued,
      text,
      ...(images?.length ? { images } : {}),
    });
    this.handOver(agent);
    return { type: "queued", queued, seq: event.seq };
  }

  /** A prompt the agent was given mid-turn comes back only if its backend can still withdraw it. */
  async unqueue(by: Actor, queued: QueuedId): Promise<void> {
    const agent = [...this.agents.values()].find((a) => a.queue.some((p) => p.queued === queued));
    if (!agent) throw new WispError("bad_request", `no queued prompt ${queued}`);
    if (agent.handed.has(queued)) {
      const back = (await agent.driver?.withdraw?.(queued)) ?? false;
      if (!back || !agent.handed.has(queued)) {
        throw new WispError("bad_request", "the agent has this prompt already");
      }
      agent.handed.delete(queued);
    }
    if (!agent.queue.some((p) => p.queued === queued)) throw new WispError("bad_request", `no queued prompt ${queued}`);
    this.record(by, { type: "prompt_unqueued", agent: agent.id, queued });
  }

  /**
   * Gives the working agent its queued prompts while one of its own tool calls runs, so it takes
   * them when that call is done (kb/prompt-steer.md). Not while it asks a person: the prompt can
   * still be taken back then. A guest's prompt waits for a turn of its own, where its limits apply,
   * and so does a command, which only starts a turn.
   */
  private handOver(agent: Agent): void {
    const driver = agent.driver;
    if (!agent.turn || !driver?.steer || !agent.calls.size || agent.asks.size) return;
    for (const prompt of agent.queue) {
      if (agent.handed.has(prompt.queued) || prompt.held) continue;
      // The queue keeps its order: what waits for the end holds back what came after it.
      if (this.limitedBy(prompt.by) || (!prompt.from && isCommand(prompt.text))) return;
      if (!driver.steer(prompt.queued, this.told(agent, prompt.text, prompt.from), prompt.images)) return;
      agent.handed.add(prompt.queued);
    }
  }

  /** The agent took a prompt it was given: in its running turn, or as a turn of its own. */
  private taken(agent: Agent, queued: QueuedId): void {
    agent.handed.delete(queued);
    const prompt = agent.queue.find((p) => p.queued === queued);
    if (!prompt) return;
    const { by, text, images, from } = prompt;
    const shown = { ...(images?.length ? { images } : {}), ...(from ? { from } : {}) };
    if (agent.turn) {
      if (from) this.asked(agent, from);
      this.record(by, { type: "prompt_taken", agent: agent.id, queued, text, ...shown });
      return;
    }
    agent.askers = [];
    if (from) this.asked(agent, from);
    agent.last = { by, text, queued, images, ...(from ? { from } : {}) };
    agent.turnBy = by;
    agent.turnTokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    this.record(by, { type: "prompt", agent: agent.id, text, queued, ...shown });
  }

  /** The oldest prompt waiting, of any agent or of one. One the agent was given is its backend's to run. */
  private nextQueued(agentId?: AgentId) {
    return [...this.agents.values()]
      .filter((agent) => agentId === undefined || agent.id === agentId)
      .flatMap((agent) =>
        agent.queue
          .filter((p) => !agent.handed.has(p.queued) && !p.held)
          .slice(0, 1)
          .map((prompt) => ({ agent, prompt })),
      )
      .sort((a, b) => a.prompt.seq - b.prompt.seq)[0];
  }

  /**
   * Starts the next queued prompt if no turn runs. A turn that ends any way but completed holds the
   * queue. A person's `by` lets held messages through first.
   */
  runQueue(agentId: AgentId | undefined, by?: Actor): void {
    if (by) this.letThrough(by);
    const next = this.nextQueued(agentId === undefined ? undefined : this.agent(agentId).id);
    if (this.busy || !next) return;
    const { by: sender, text, images, queued, from } = next.prompt;
    this.start(next.agent, sender, text, images, queued, false, from);
  }

  /** Whether this session and `peer` message each other without asking. */
  linkedWith(peer: SessionId): boolean {
    return this.peers.has(peer);
  }

  /** Records that this session and `peer` message each other without asking from now on. */
  linkPeer(peer: PeerSession): void {
    if (!this.closed && !this.peers.has(peer.session)) this.record(CORE, { type: "peers_linked", peer });
  }

  /** Records that the agent sent `text` to `to`. */
  peerSent(to: PeerSession, text: string, held: boolean): void {
    if (this.closed) return;
    const agent = this.current;
    const own = this.agents.get(agent);
    if (own) own.askers = own.askers.filter((a) => a.session !== to.session);
    this.record({ kind: "agent", agent }, { type: "peer_sent", agent, to, text, ...(held ? { held: true } : {}) });
  }

  /** Notes that the running turn took a message from `from`, once per session. */
  private asked(agent: Agent, from: PeerSession): void {
    if (from.notice) return;
    if (!agent.askers.some((a) => a.session === from.session)) agent.askers.push(from);
  }

  /**
   * A message from another session's agent: a turn of its own when none runs, else queued as a
   * person's prompt is. `held` waits for a person (kb/session-message-cap.md). Throws as `send` does.
   */
  deliver(from: PeerSession, text: string, held: boolean): "prompted" | "queued" | "held" {
    if (this.closed) throw new WispError("bad_request", "the session is closed");
    const agent = this.agent(undefined);
    const by: Actor = { kind: "agent", agent: agent.id };
    if (!held && !this.busy) {
      this.start(agent, by, text, undefined, undefined, false, from);
      return "prompted";
    }
    const queued = crypto.randomUUID().slice(0, 8);
    this.record(by, { type: "prompt_queued", agent: agent.id, queued, text, from, ...(held ? { held: true } : {}) });
    if (held) return "held";
    this.handOver(agent);
    return "queued";
  }

  /** Lets held messages through, those from `from` or all, then runs or hands over what waits. */
  letThrough(by: Actor, from?: SessionId): void {
    if (this.closed) return;
    const held = [...this.agents.values()].flatMap((agent) =>
      agent.queue.filter((p) => p.held && (from === undefined || p.from?.session === from)).map((p) => ({ agent, p })),
    );
    for (const { agent, p } of held) this.record(by, { type: "prompt_released", agent: agent.id, queued: p.queued });
    if (!held.length) return;
    if (this.busy) for (const agent of this.agents.values()) this.handOver(agent);
    else this.release();
  }

  /** The core compacts an agent's conversation while nobody uses the session (kb/idle-compact.md). */
  compactIdle(agentId: AgentId): void {
    const agent = this.agent(agentId);
    if (this.closed || this.busy) return;
    agent.idleCompact = true;
    try {
      this.start(agent, CORE, "/compact");
    } catch (error) {
      agent.idleCompact = undefined;
      this.hooks.note(`${this.id} ${agent.id} idle compaction not started: ${(error as Error).message}`);
    }
  }

  /** Started by a guest, or on a guest's computer: what it spends is settled for the guest's own turns. */
  get guests(): boolean {
    return this.sendFrom().guest || (!!this.starter && !!this.hooks.deviceLimited?.(this.starter));
  }

  archive(by: Actor, archived: boolean): void {
    if (archived !== this.archived) this.record(by, { type: "session_archived", archived });
  }

  /** The pool it is shared with (kb/pools.md). */
  get pool(): string | undefined {
    return this.pooled;
  }

  share(by: Actor, pool: string | undefined): void {
    if (pool !== this.pooled) this.record(by, { type: "session_pooled", ...(pool ? { pool } : {}) });
  }

  /** Records that a link lets people in, or no longer does (kb/session-links.md). */
  setLinked(by: Actor, on: boolean): void {
    if (on !== this.linked) this.record(by, { type: "session_linked", on });
  }

  /**
   * Why a pool member's prompt may not run now, or undefined: every agent must ask a person before
   * a tool runs, so the session's people approve what a member's turn does (kb/pools.md).
   */
  memberRefusal(allowed: GuestModes = "ask"): { mode: string } | undefined {
    for (const agent of this.agents.values()) {
      const mode = agent.mode ?? agent.chosen.mode ?? "default";
      if (!guestMayPrompt(allowed, mode)) return { mode };
    }
    return undefined;
  }

  /** What a push may say of this session: never a title taken from prompt text. */
  get pushable(): { title?: string; cwd: string } {
    const titled = this.titledBy === "person" || this.titledBy === "agent";
    return { ...(titled ? { title: this.title } : {}), cwd: this.cwd };
  }

  get busy(): boolean {
    return this.rewinding || [...this.agents.values()].some((a) => a.turn);
  }

  private start(
    agent: Agent,
    by: Actor,
    text: string,
    images?: Image[],
    queued?: QueuedId,
    retry = false,
    from?: PeerSession,
  ): number {
    const list = retry ? undefined : this.guestList(by);
    const outside = !!list && !list.includes(agent.profile ?? "default");
    let wanted = outside ? this.listedStart(agent) : undefined;
    if (outside && !wanted) {
      throw new WispError(
        "unsupported",
        `the owner gives this session no account of ${NAMES[agent.backend as Backend]}`,
      );
    }
    let reason = MOVED;
    const guest = this.limitedBy(by);
    if (guest) {
      const away = this.guestCheck(agent, guest, wanted ?? agent.profile ?? "default", !retry);
      if (away) {
        wanted = away.profile;
        reason = away.reason;
      }
    }
    const moving = wanted !== undefined && !!agent.driver;
    if (wanted !== undefined && !agent.driver) {
      this.record(CORE, { type: "agent_profile", agent: agent.id, profile: wanted, reason });
    }
    if (!retry) agent.tried = new Set([agent.profile ?? "default"]);
    if (!retry) agent.askers = [];
    if (from) this.asked(agent, from);
    agent.last = { by, text, queued, images, ...(from ? { from } : {}) };
    agent.turnBy = by;
    agent.turnTokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    agent.limitHit = false;
    const told = this.told(agent, text, from);
    const event = this.record(by, {
      type: "prompt",
      agent: agent.id,
      text,
      ...(queued ? { queued } : {}),
      ...(images?.length ? { images } : {}),
      ...(from ? { from } : {}),
    });
    const title = from ? "" : titleFrom(addressed(text)?.rest ?? text);
    if (this.titledBy === "none" && title) this.record(CORE, { type: "session_titled", title });
    const behind =
      agent.behind && agent.driver ? { mode: agent.chosen.mode, folders: agent.chosen.folders ?? [] } : undefined;
    agent.driver ??= this.startDriver(agent);
    agent.behind = undefined;
    // The log keeps the prompt as typed: the notes go to the agent only (kb/notes-to-agent.md).
    // A command must stand first, so the notes wait for the next prompt.
    const notes = isCommand(text) ? [] : this.notes.takeForAgent(agent.id);
    const given = notes.length ? notesBlock(notes) + told : told;
    const go = () => {
      if (moving) void this.moveThenPrompt(agent, wanted!, given, images, reason);
      else if (behind) void this.catchUpThenPrompt(agent, behind, given, images);
      else agent.driver!.prompt(given, images);
    };
    const snapshots = this.snapshots;
    if (snapshots) void this.saveThenGo(snapshots, agent, event.seq, go);
    else go();
    return event.seq;
  }

  /** The folder's files are saved before the agent has the prompt, so a rewind can bring them back. */
  private async saveThenGo(snapshots: Snapshots, agent: Agent, seq: number, go: () => void) {
    await snapshots.take(this.cwd, this.id, `p${seq}`).catch((error: Error) => {
      this.hooks.note(`${this.id} files not saved: ${error.message}`);
    });
    if (this.closed || !agent.turn) return;
    // Cancelled while the files were saved: the agent never had the prompt.
    if (this.log.events.slice(seq).some((e) => e.type === "cancel_requested" && e.agent === agent.id)) {
      this.endTurn(agent, CORE, { type: "turn_ended", reason: "cancelled" });
      return;
    }
    go();
  }

  /** Snapshots of this session's folder: none for a folder on another computer, or without git. */
  private get snapshots(): Snapshots | undefined {
    const snapshots = this.hooks.snapshots;
    return !this.worker && snapshots?.on ? snapshots : undefined;
  }

  /** The prompts a rewind can go back to before, and what it would do to the files (kb/rewind.md). */
  async rewindPoints(): Promise<Extract<Result, { type: "rewind_points" }>> {
    const snapshots = this.snapshots;
    const none = new Set<string>();
    const names = snapshots ? await snapshots.names(this.cwd, this.id).catch(() => none) : none;
    const points = rewindPoints(this.log.events, (seq) => names.has(`p${seq}`));
    let changed = 0;
    if (snapshots && names.has("end"))
      changed = (await snapshots.changed(this.cwd, this.id, "end").catch(() => 0)) ?? 0;
    return { type: "rewind_points", points, files: !!snapshots, changed, undo: !!this.undoable() };
  }

  /**
   * Goes back to just before the prompt at seq `to`: the folder as it was then, saved first so this
   * can be taken back, and each agent's conversation at its last turn before it (kb/rewind.md).
   */
  async rewind(by: Actor, to: number): Promise<void> {
    if (this.busy) throw new WispError("turn_running", "a turn is running: rewind once it ends");
    const target = this.log.events[to];
    const hidden = hiddenBy(this.log.events);
    if (target?.type !== "prompt" || target.by.kind !== "user" || hidden(to)) {
      throw new WispError("bad_request", `no prompt to rewind to at ${to}`);
    }
    this.rewinding = true;
    try {
      const snapshots = this.snapshots;
      let files = false;
      if (snapshots && (await snapshots.names(this.cwd, this.id)).has(`p${to}`)) {
        // A folder too big to save now is left as it is: without the save the rewind could not be taken back.
        if (await snapshots.take(this.cwd, this.id, "undo")) {
          await snapshots.restore(this.cwd, this.id, `p${to}`);
          await snapshots.copy(this.cwd, this.id, `p${to}`, "end");
          files = true;
        }
      }
      const before = this.readResumes();
      const resumes: Record<AgentId, string> = {};
      const fork: Record<AgentId, string> = {};
      for (const agent of this.agents.values()) {
        const point = this.rewinds.pointBefore(agent.id, to, hidden) ?? this.foundPoint(agent, before[agent.id], to);
        if (!point) continue;
        resumes[agent.id] = point.conversation;
        fork[agent.id] = point.at;
      }
      await this.stopAgents();
      if (this.closed) return;
      this.writeResumes(resumes);
      this.rewinds.rewound(this.log.events.length, before, fork);
      this.record(by, { type: "rewound", to, files });
      this.closeAllSubagents();
    } finally {
      this.rewinding = false;
    }
  }

  /**
   * Where Claude's conversation stood before the prompt at `to`, read from its transcripts when wisp
   * kept no point there, as for turns from before points were kept (kb/rewind-points.md): after the
   * last prompt kept, in the conversation now, one wisp knew, or another of the same folder.
   */
  private foundPoint(agent: Agent, conversation: string | undefined, to: number): ConversationPoint | undefined {
    if (agent.backend !== "claude") return undefined;
    const hidden = hiddenBy(this.log.events);
    const own = this.log.events.filter(
      (e): e is Extract<Event, { type: "prompt" }> =>
        e.type === "prompt" && e.agent === agent.id && e.by.kind === "user" && !hidden(e.seq),
    );
    const kept = own.filter((e) => e.seq < to);
    const last = kept.at(-1);
    if (!last) return undefined;
    const earlier = kept.at(-2)?.text;
    const dir = this.hooks.profiles?.spec(agent.profile ?? this.profileOf())?.dir;
    const known = [conversation, ...this.rewinds.conversations(agent.id)].filter((c): c is string => !!c);
    const files = known.flatMap((c) => claudeTranscript([dir], c) ?? []);
    const others = files[0] ? siblingTranscripts(files[0]).filter((f) => !files.includes(f)) : [];
    for (const file of [...files, ...others]) {
      // A transcript wisp did not know must hold the prompt before too.
      const check = files.includes(file) ? undefined : earlier;
      const at = claudeForkPoint(file, last.text, kept.length - 1, check);
      if (at) return { conversation: basename(file, ".jsonl"), at };
    }
    return undefined;
  }

  /** Takes back the last rewind while nothing was prompted since: its files and the conversations before it. */
  async undoRewind(by: Actor): Promise<void> {
    if (this.busy) throw new WispError("turn_running", "a turn is running");
    const last = this.undoable();
    if (!last) throw new WispError("bad_request", "no rewind to take back");
    const undo = this.rewinds.undoOf(last.seq)!;
    this.rewinding = true;
    try {
      const snapshots = this.snapshots;
      if (last.files && snapshots && (await snapshots.names(this.cwd, this.id)).has("undo")) {
        await snapshots.restore(this.cwd, this.id, "undo");
        await snapshots.copy(this.cwd, this.id, "undo", "end");
        await snapshots.drop(this.cwd, this.id, "undo");
      }
      await this.stopAgents();
      if (this.closed) return;
      this.writeResumes(undo.resumes);
      this.rewinds.undone(undo.fork);
      this.record(by, { type: "rewind_undone", rewound: last.seq });
      this.closeAllSubagents();
    } finally {
      this.rewinding = false;
    }
  }

  private undoable() {
    const last = lastRewind(this.log.events);
    return last && this.rewinds.undoOf(last.seq) ? last : undefined;
  }

  /** Background subagents ended with their process. Said after the rewind, so the ones of turns still seen end there. */
  private closeAllSubagents(): void {
    for (const agent of this.agents.values()) this.closeSubagents(agent, "the session was rewound");
  }

  /** Ends every agent's process, so the next prompt starts each on the conversation it is to go on from. */
  private async stopAgents(): Promise<void> {
    for (const agent of this.agents.values()) {
      const driver = agent.driver;
      agent.driver = undefined;
      agent.behind = undefined;
      await driver?.stop();
      if (!this.closed && isRunning(agent.state)) {
        this.record(CORE, { type: "agent_state", agent: agent.id, state: "idle" });
      }
    }
  }

  /**
   * The pool's accounts for a shared session's member turns, else the owner's list for this session's
   * guest, or undefined: then the core's own switch applies.
   */
  private guestList(by?: Actor): string[] | undefined {
    // Without a turn to ask about, as for the account a session starts on, the pool's list stands.
    const member = by === undefined || this.byMember(by);
    const pooled = this.pooled && member ? this.hooks.poolProfiles?.(this.pooled) : undefined;
    if (pooled) return pooled;
    return this.worker ? this.hooks.guestProfiles?.(this.worker.device) : undefined;
  }

  /** Of `ids`, those that exist and are signed in. A guest's others are skipped, and said. */
  private usable(ids: string[], listed = true): string[] {
    const known = this.hooks.profiles?.list() ?? [];
    return ids.filter((id) => {
      const p = known.find((k) => k.id === id);
      if (p?.available) return true;
      if (listed) this.hooks.skippedProfile?.(id, p ? "it is signed out" : "no such profile");
      return false;
    });
  }

  private atLimit(id: string): boolean {
    const resets = this.hooks.profiles?.limited.get(id);
    return resets === null || (resets !== undefined && resets > Date.now());
  }

  /**
   * Where a guest's turn starts: the first of its list usable and not at its limit, never one outside
   * it. For a session that has its `agent`, only profiles that agent runs on.
   */
  private listedStart(agent?: Agent): string | undefined {
    const list = this.guestList()?.filter((id) => !agent || this.backendAt(id) === agent.backend);
    if (!list?.length) return undefined;
    const usable = this.usable(list);
    return usable.find((id) => !this.atLimit(id)) ?? usable[0] ?? list[0];
  }

  /** A guest's session on a profile its list no longer names moves before the prompt runs. */
  private async moveThenPrompt(agent: Agent, profile: string, text: string, images?: Image[], reason = MOVED) {
    try {
      await agent.driver!.configure({ profile });
      // A model of the profile left is another provider's name there, so the new one's default replaces it.
      const crossing = agent.chosen.model !== undefined && this.wordsAt(profile) !== this.wordsAt(agent.profile);
      const model = crossing ? this.hooks.profiles?.defaultModel?.(profile) : undefined;
      const set = model ? await agent.driver!.configure({ model }) : undefined;
      if (this.closed) return;
      this.record(CORE, { type: "agent_profile", agent: agent.id, profile, reason });
      if (set?.model !== undefined) this.record(CORE, { type: "agent_model", agent: agent.id, model: set.model });
    } catch (error) {
      this.endTurn(agent, CORE, {
        type: "turn_ended",
        reason: "failed",
        message: `could not move to ${profile}: ${error}`,
      });
      return;
    }
    if (this.closed) return;
    agent.tried = new Set([profile]);
    agent.driver!.prompt(text, images);
  }

  /** A process that ran before the other agent's turns gets the mode and folders of now before the prompt. */
  private async catchUpThenPrompt(agent: Agent, change: AgentChoice, text: string, images?: Image[]) {
    try {
      await agent.driver!.configure(change);
    } catch (error) {
      agent.behind = true;
      const message = `could not take on the session's mode: ${(error as Error).message}`;
      return this.endTurn(agent, CORE, { type: "turn_ended", reason: "failed", message });
    }
    if (!this.closed && agent.turn) agent.driver!.prompt(text, images);
  }

  /** After a completed turn the next queued prompt starts, once the driver has finished its report. */
  private release(): void {
    queueMicrotask(() => {
      const next = this.nextQueued();
      if (this.closed || this.busy || !next) return;
      const { agent, prompt } = next;
      try {
        this.start(agent, prompt.by, prompt.text, prompt.images, prompt.queued, false, prompt.from);
      } catch (error) {
        // A guest over a limit: the prompt stays queued until it is run again or taken back.
        this.hooks.note(`${this.id} ${agent.id} queue held: ${(error as Error).message}`);
      }
    });
  }

  /** A guest's turn that passes its allowance while it runs is stopped, saying why (kb/guest-limits.md). */
  private spending(agent: Agent, tokens: TokenUse) {
    if (!agent.turn) return;
    const t = agent.turnTokens;
    t.input += tokens.input;
    t.output += tokens.output;
    t.cacheRead += tokens.cacheRead;
    t.cacheWrite += tokens.cacheWrite;
    const guest = this.limitedBy(agent.turnBy ?? { kind: "agent", agent: agent.id });
    if (!guest || agent.stopWhy) return;
    const model = agent.resolved ?? agent.chosen.model ?? agent.model;
    const why = this.hooks.guests!.overrun(guest, agent.profile ?? "default", model, t);
    if (!why) return;
    agent.stopWhy = why;
    agent.driver?.cancel();
  }

  /** A turn the agent started in a guest's session over a limit is stopped at once, saying why. */
  private holdWoken(agent: Agent, by: Actor) {
    const guest = this.limitedBy(by);
    if (!guest) return;
    try {
      this.guestCheck(agent, guest, agent.profile ?? "default", false);
    } catch (error) {
      agent.stopWhy = (error as Error).message;
      agent.driver?.cancel();
    }
  }

  /**
   * The limited device a turn started by `by` is held to: a person's own device, or for a turn
   * the agent starts, the session's starter. None for the core's machine or an unlimited device.
   */
  /**
   * A person at a device without full access: a pool's member. The owner's own prompts, another
   * session's message and the core's compaction keep the account the owner chose.
   */
  private byMember(by: Actor | undefined): boolean {
    const device = by?.kind === "user" ? by.device?.id : undefined;
    return !!device && this.hooks.deviceReach?.(device) !== "all";
  }

  private limitedBy(by: Actor): string | undefined {
    const device = by.kind === "user" ? by.device?.id : this.starter;
    if (!device || !this.hooks.guests || !this.hooks.deviceLimited?.(device)) return undefined;
    return device;
  }

  /**
   * Refuses a guest's turn over a cap or limit, or names a fallback account of its list that is
   * not over, when `move` allows one. The prompt is not recorded when this throws.
   */
  private guestCheck(agent: Agent, device: string, profile: string, move: boolean) {
    const guests = this.hooks.guests!;
    const now = {
      ...((agent.chosen.model ?? agent.model) ? { model: agent.chosen.model ?? agent.model } : {}),
      effort: agent.chosen.effort !== undefined ? agent.chosen.effort : (agent.effort ?? null),
      ultracode: agent.chosen.ultracode ?? false,
      ...(agent.chosen.subagentModel ? { subagentModel: agent.chosen.subagentModel } : {}),
    };
    const refused = guests.refused(device, now, this.id);
    if (refused) throw new WispError("over_limit", refused);
    const why = guests.blocked(device, profile);
    if (!why) return undefined;
    const others = move ? this.usable(this.guestList() ?? []).filter((id) => this.backendAt(id) === agent.backend) : [];
    const away = others.find((id) => id !== profile && !this.atLimit(id) && !guests.blocked(device, id));
    if (!away) throw new WispError("over_limit", why);
    return { profile: away, reason: `${profile}: ${why}` };
  }

  setTitle(by: Actor, text: string): void {
    const title = titleFrom(text);
    if (!title) throw new WispError("bad_request", "a title needs some text");
    this.record(by, { type: "session_titled", title });
  }

  /** `answers`: for the agent's own questions, with the choice `answer` (kb/agent-questions.md). */
  answer(by: Actor, ask: AskId, choice: string, answers?: unknown): void {
    const agent = [...this.agents.values()].find((a) => a.asks.has(ask));
    if (!agent) throw new WispError("unknown_ask", `no open question ${ask}`);
    const open = agent.asks.get(ask)!;
    if (open.questions && choice === ANSWER_CHOICE) {
      const checked = checkAnswers(open.questions, answers);
      if (typeof checked === "string") throw new WispError("bad_request", checked);
      this.record(by, { type: "answered", agent: agent.id, ask, choice, answers: checked });
      agent.driver?.answer(ask, choice, checked);
      agent.others?.answer(ask, choice, checked);
      this.handOver(agent);
      return;
    }
    if (!open.choices.some((c) => c.id === choice)) {
      throw new WispError("bad_request", `${choice} is not a choice of ${ask}`);
    }
    this.record(by, { type: "answered", agent: agent.id, ask, choice });
    agent.driver?.answer(ask, choice);
    agent.others?.answer(ask, choice);
    this.handOver(agent);
  }

  cancel(by: Actor, agentId: AgentId | undefined): void {
    const now = this.agent(agentId);
    const working = agentId === undefined && !now.turn ? [...this.agents.values()].find((a) => a.turn) : undefined;
    const agent = working ?? now;
    if (!agent.turn) throw new WispError("no_turn", `${agent.id} has no turn running`);
    this.record(by, { type: "cancel_requested", agent: agent.id });
    for (const ask of agent.asks.keys()) {
      this.record(by, { type: "answered", agent: agent.id, ask, choice: null });
    }
    agent.driver?.cancel();
  }

  /** Stops a task the agent listed as running in the background. */
  async stopTask(agentId: AgentId, task: string): Promise<void> {
    const agent = this.agent(agentId);
    if (!agent.background.some((t) => t.id === task))
      throw new WispError("bad_request", "that task is not running in the background");
    if (!agent.driver?.stopTask) throw new WispError("unsupported", "this agent can't stop a background task");
    await agent.driver.stopTask(task);
  }

  /** Asks the agent's backend what it can be set to. Starts no model turn. */
  async options(agentId: AgentId | undefined): Promise<Awaited<ReturnType<Driver["options"]>>> {
    const agent = this.agent(agentId);
    agent.driver ??= this.startDriver(agent);
    return agent.driver.options().catch((error) => {
      throw new WispError("unsupported", error instanceof Error ? error.message : String(error));
    });
  }

  /** The MCP servers of the backend prompts go to, for a session on the core's own machine. */
  async mcp(ask: McpAsk): Promise<McpServerInfo[]> {
    const agent = this.agent(undefined);
    agent.driver ??= this.startDriver(agent);
    if (!agent.driver.mcp) throw new WispError("unsupported", "this agent does not tell its MCP servers");
    return agent.driver.mcp(ask).catch((error) => {
      throw new WispError("unsupported", error instanceof Error ? error.message : String(error));
    });
  }

  /** Applies a choice now and at every later start. Model and effort wait for the turn to end. */
  async configure(by: Actor, agentId: AgentId | undefined, change: AgentChoice): Promise<void> {
    const profiles = this.hooks.profiles;
    if (change.profile !== undefined && profiles && !profiles.list().some((p) => p.id === change.profile)) {
      throw new WispError("bad_request", `no profile ${change.profile}`);
    }
    let agent = this.agent(agentId);
    const other = change.profile === undefined ? agent.backend : this.backendAt(change.profile);
    // Another agent's account brings that agent in, whatever this one is doing.
    if (other !== agent.backend) agent = this.address(by, other as Backend, change.profile!);
    const waits =
      change.model !== undefined ||
      change.effort !== undefined ||
      change.profile !== undefined ||
      change.ultracode !== undefined ||
      change.subagentModel !== undefined;
    if (agent.turn && waits) {
      throw new WispError(
        "turn_running",
        `${agent.id} is still working: change the model, effort, ultracode or profile after the turn`,
      );
    }
    if (change.ultracode !== undefined && this.worker) {
      throw new WispError("unsupported", "ultracode runs only in sessions on the computer that runs the agents");
    }
    if (agent.behind && agent.driver) {
      change = { mode: agent.chosen.mode, folders: agent.chosen.folders ?? [], ...change };
    }
    agent.behind = undefined;
    agent.driver ??= this.startDriver(agent);
    // A model chosen on the profile left is another provider's name: the new one's own default replaces it.
    const crossing =
      change.profile !== undefined &&
      change.model === undefined &&
      agent.chosen.model !== undefined &&
      this.wordsAt(change.profile) !== this.wordsAt(agent.profile);
    const applied = await agent.driver.configure(change).catch((error) => {
      throw new WispError("bad_request", error instanceof Error ? error.message : String(error));
    });
    if (this.closed) return;
    const model = crossing ? this.hooks.profiles?.defaultModel?.(change.profile!) : undefined;
    if (model) {
      const set = await agent.driver.configure({ model }).catch(() => undefined);
      if (this.closed) return;
      if (set?.model !== undefined) applied.model = set.model;
    }
    if (applied.model !== undefined && applied.model !== agent.chosen.model) {
      this.record(by, { type: "agent_model", agent: agent.id, model: applied.model });
    }
    if (applied.effort !== undefined && applied.effort !== agent.chosen.effort) {
      this.record(by, { type: "agent_effort", agent: agent.id, effort: applied.effort });
    }
    if (applied.ultracode !== undefined && applied.ultracode !== (agent.chosen.ultracode ?? false)) {
      this.record(by, { type: "agent_ultracode", agent: agent.id, on: applied.ultracode });
    }
    if (applied.subagentModel !== undefined && applied.subagentModel !== (agent.chosen.subagentModel ?? null)) {
      this.record(by, { type: "agent_subagent_model", agent: agent.id, model: applied.subagentModel });
    }
    if (applied.mode !== undefined && (applied.mode !== agent.mode || agent.chosen.mode === undefined)) {
      this.record(by, { type: "agent_mode", agent: agent.id, mode: applied.mode });
    }
    if (applied.profile !== undefined && applied.profile !== agent.profile) {
      this.record(by, { type: "agent_profile", agent: agent.id, profile: applied.profile });
    }
  }

  /**
   * Makes the agent of `backend` the one prompts go to, added on `profile` when the session has none
   * yet. The mode and the folders go along. A model and an effort are each agent's own (kb/shared-session.md).
   */
  private address(by: Actor, backend: Backend, profile: string): Agent {
    const now = this.agent(undefined);
    if (now.backend === backend) return now;
    let id = [...this.agents.values()].find((a) => a.backend === backend)?.id;
    if (id === undefined) {
      id = `a${this.agents.size + 1}`;
      this.record(by, { type: "agent_added", agent: id, backend });
      this.record(by, { type: "agent_profile", agent: id, profile });
      const defaults = this.hooks.defaults ?? {};
      const given = this.wordsAt(defaults.profile) === this.wordsAt(profile) ? defaults : {};
      if (given.model) this.record(CORE, { type: "agent_model", agent: id, model: given.model });
      if (given.effort) this.record(CORE, { type: "agent_effort", agent: id, effort: given.effort });
    }
    const agent = this.agent(id);
    const { mode } = now;
    const { folders } = now.chosen;
    if (mode && mode !== agent.mode) {
      this.record(CORE, { type: "agent_mode", agent: id, mode });
      agent.behind = true;
    }
    if (JSON.stringify(folders ?? []) !== JSON.stringify(agent.chosen.folders ?? [])) {
      this.record(CORE, { type: "agent_folders", agent: id, folders: folders ?? [] });
      agent.behind = true;
    }
    this.record(by, { type: "agent_addressed", agent: id });
    return agent;
  }

  /** The agent a prompt goes to, by the name it starts with, and what that agent is to read of it. */
  private addressee(by: Actor, agentId: AgentId | undefined, text: string, images?: Image[]): Agent {
    const named = by.kind === "user" && agentId === undefined ? addressed(text) : undefined;
    const now = this.agent(agentId);
    if (!named || named.backend === now.backend) return now;
    const profile = this.accountFor(named.backend);
    // With no account of that agent the word is only a word, such as a file's name.
    if (!profile) return now;
    if (!named.rest.trim() && !images?.length) {
      throw new WispError("bad_request", `say what ${NAMES[named.backend]} should do`);
    }
    return this.address(by, named.backend, profile);
  }

  /** The account another agent joins on: the config's own when it is that agent's, else the first usable. */
  private accountFor(backend: Backend): string | undefined {
    const had = [...this.agents.values()].find((a) => a.backend === backend);
    if (had) return had.profile ?? DEFAULT_PROFILE;
    const list = this.guestList();
    // A guest's session gets another account only from the list its owner made.
    if (!list && this.sendFrom().guest) return undefined;
    const all = list ?? [
      this.hooks.defaults?.profile ?? DEFAULT_PROFILE,
      ...(this.hooks.profiles?.list() ?? []).map((p) => p.id),
    ];
    const usable = this.usable(
      all.filter((id) => this.backendAt(id) === backend),
      !!list,
    );
    return usable.find((id) => !this.atLimit(id)) ?? usable[0];
  }

  /**
   * The text a driver gets: without the name it starts with, after what the agent missed. Another
   * session's message says whose it is, and waits for a person's prompt to carry what was missed.
   */
  private told(agent: Agent, text: string, from?: PeerSession): string {
    if (from) return from.notice ? text : peerText(from, text);
    const named = addressed(text);
    const own = named?.backend === agent.backend ? named.rest : text;
    if (this.agents.size < 2 || isCommand(text)) return own;
    const before = missed(visible(this.log.events), agent.id, agent.heard);
    return before ? `${before}\n\n${own}` : own;
  }

  /**
   * Adds a folder on the core's machine for the agent, or takes one back (kb/add-dir.md). Claude
   * Code takes the list at its start, so a running process ends here and the next prompt resumes.
   */
  async changeFolders(by: Actor, agentId: AgentId | undefined, change: { add?: string; remove?: string }) {
    if (this.worker) {
      throw new WispError(
        "unsupported",
        `the folders of ${this.worker.name} are lent there: /add-dir at that computer adds one`,
      );
    }
    const agent = this.agent(agentId);
    if (agent.turn)
      throw new WispError("turn_running", `${agent.id} is still working: change its folders after the turn`);
    const folders = nextFolders(agent.chosen.folders ?? [], this.cwd, change);
    agent.driver ??= this.startDriver(agent);
    await agent.driver.configure({ folders });
    if (this.closed) return;
    this.record(by, { type: "agent_folders", agent: agent.id, folders });
  }

  /** The next profile in order this prompt has not tried, available and not known to be at its limit. */
  private nextProfile(agent: Agent): string | undefined {
    const profiles = this.hooks.profiles;
    const list = this.guestList(agent.last?.by);
    if (!profiles || (!list && !profiles.switchOnLimit)) return undefined;
    const usable = new Set(this.usable(list ?? profiles.order, !!list));
    const guest = agent.last ? this.limitedBy(agent.last.by) : undefined;
    const over = (id: string) => guest !== undefined && !!this.hooks.guests!.blocked(guest, id);
    // A guest's list is the whole order: the core's own never reaches its sessions.
    return (list ?? profiles.order).find(
      (id) =>
        !agent.tried.has(id) &&
        usable.has(id) &&
        // A limit never brings another agent in (kb/profile-agent.md).
        this.backendAt(id) === agent.backend &&
        // Nor moves a turn onto or off a gateway, which has no plan windows and bills elsewhere (kb/nexus-gateway.md).
        !profiles.spec(id)?.gateway &&
        this.wordsAt(id) === this.wordsAt(agent.profile) &&
        !this.atLimit(id) &&
        !over(id),
    );
  }

  /** Whether a turn at its limit moves on: a guest's list of more than one, else the core's setting. */
  private switches(agent: Agent): boolean {
    const list = this.guestList(agent.last?.by);
    return list ? list.length > 1 : !!this.hooks.profiles?.switchOnLimit;
  }

  private async switchProfile(agent: Agent, profile: string, from: string): Promise<void> {
    agent.tried.add(profile);
    try {
      await agent.driver!.configure({ profile });
    } catch (error) {
      this.hooks.note(`${this.id} ${agent.id} could not move to ${profile}: ${error}`);
      return;
    }
    if (this.closed) return;
    this.record(CORE, { type: "agent_profile", agent: agent.id, profile, reason: `${from} reached its limit` });
    const last = agent.last;
    if (last && !agent.turn) this.start(agent, last.by, last.text, last.images, undefined, true, last.from);
  }

  private allOut(): string {
    const resets = [...(this.hooks.profiles?.limited.values() ?? [])]
      .filter((t): t is number => typeof t === "number")
      .sort((a, b) => a - b);
    if (!resets.length) return "Every profile is at its limit.";
    return `Every profile is at its limit. The earliest resets at ${new Date(resets[0]!).toISOString()}.`;
  }

  async close(): Promise<void> {
    this.closing = true;
    const all = [...this.agents.values()];
    // The others first: the agent's own end stops everything the session started.
    await Promise.all(all.map((a) => a.others?.stop()));
    await Promise.all(all.map((a) => a.driver?.stop()));
    this.settle("the core shut down during this turn");
    this.closed = true;
    this.subscribers.clear();
    this.notes.close();
    this.log.close();
  }

  private agent(id: AgentId | undefined): Agent {
    const agent = this.agents.get(id ?? this.current);
    if (!agent) throw new WispError("unknown_agent", `no agent ${id ?? this.current}`);
    return agent;
  }

  /** Each agent's own conversation id, as its backend last told it. */
  private readResumes(): Record<AgentId, string> {
    const sidecar = sidecarPath(this.hooks.data, this.id);
    return existsSync(sidecar) ? JSON.parse(readFileSync(sidecar, "utf8")) : {};
  }

  private writeResumes(resumes: Record<AgentId, string>): void {
    writeFileSync(sidecarPath(this.hooks.data, this.id), JSON.stringify(resumes), { mode: 0o600 });
  }

  private startDriver(agent: Agent): Driver {
    const backend = agent.backend as Backend;
    agent.others ??= this.othersOf(agent);
    const offered = backend === "codex" || !agent.others.refused();
    const fork = this.rewinds.forkOf(agent.id);
    return this.hooks.makeDriver(backend, {
      ...this.place(backend),
      agent: agent.id,
      resume: this.readResumes()[agent.id],
      ...(fork ? { fork } : {}),
      chosen: { ...agent.chosen },
      remember: (resume) => {
        if (this.closed) return;
        // The backend opened a conversation of its own: any fork asked for is done.
        this.rewinds.forked(agent.id);
        // Read again each time: the session's other agent keeps its own here too.
        const resumes = this.readResumes();
        if (resumes[agent.id] === resume) return;
        resumes[agent.id] = resume;
        this.writeResumes(resumes);
      },
      emit: (out) => this.fromDriver(agent, out),
      // Codex's tools are set when its thread starts, so it has this one even while no other can be asked.
      ...(offered ? { agents: agent.others } : {}),
      ...(this.hooks.files ? { files: this.hooks.files(this.sendFrom()) } : {}),
      ...(this.hooks.threads ? { threads: this.hooks.threads(this) } : {}),
      ...(this.hooks.messages ? { messages: this.hooks.messages(this) } : {}),
    });
  }

  /** Where every agent of the session works, whichever it is. */
  private place(backend: Backend): Pick<DriverContext, "session" | "cwd" | "blobs" | "profileSpec" | "worker"> {
    return {
      session: this.id,
      cwd: this.cwd,
      blobs: join(this.hooks.data, "blobs", this.id),
      profileSpec: (id) => {
        const spec = this.hooks.profiles?.spec(id);
        // A profile the config gave to another agent since: its folder is not this one's.
        return spec && backendOf(spec) !== backend ? { id } : spec;
      },
      ...(this.worker ? { worker: this.hands(this.worker) } : {}),
    };
  }

  /** The other agents this one can have do a task (kb/cross-agents.md). */
  private othersOf(agent: Agent): CrossAgents {
    return new CrossAgents({
      backend: agent.backend as Backend,
      profile: () => agent.chosen.profile ?? DEFAULT_PROFILE,
      emit: (out) => this.fromDriver(agent, out),
      refused: () => {
        // Whose account pays, and how much, is settled for the session's own agent only.
        return this.guests ? "No other agent can be asked in a guest's session." : undefined;
      },
      profiles: () => this.hooks.profiles?.list() ?? [],
      backendAt: (profile) => this.backendAt(profile),
      atLimit: (profile) => this.atLimit(profile),
      folders: () => agent.chosen.folders,
      makeDriver: (backend, own) => this.hooks.makeDriver(backend, { ...this.place(backend), ...own, child: true }),
      limits: (backend, profile, windows) => this.hooks.limits?.(backend, profile, windows),
      limited: (profile, resetsAt) => {
        if (resetsAt === undefined) this.hooks.profiles?.limited.delete(profile);
        else this.hooks.profiles?.limited.set(profile, resetsAt);
      },
    });
  }

  /** This session's computer, for what it sends. A guest's session stays one (as `hands` does). */
  private sendFrom(): SendFrom {
    const w = this.worker;
    const guest = !!w && (w.reach === "own" || this.hooks.deviceReach?.(w.device) === "own");
    return { session: this.id, cwd: this.cwd, ...(w ? { device: w.device } : {}), guest };
  }

  /** Someone has the session open now. */
  get watched(): boolean {
    return this.subscribers.size > 0;
  }

  /** A line saying a file arrived on this session's computer. The agent is not told. */
  received(from: string, name: string, path: string, bytes: number): void {
    if (this.closed) return;
    this.record(CORE, { type: "file_received", from, name, path, bytes });
  }

  /** What the driver of a worker session gets: the worker, and a call that always answers. */
  private hands(worker: {
    name: string;
    os: string;
    device: string;
    shell?: string;
    reach?: "own";
  }): NonNullable<DriverContext["worker"]> {
    const cwd = this.cwd;
    const work = this.hooks.work;
    return {
      name: worker.name,
      os: worker.os,
      ...(worker.shell ? { shell: worker.shell } : {}),
      // Strict when the device was a guest's at creation or is now: a change never loosens a session.
      reach: worker.reach === "own" || this.hooks.deviceReach?.(worker.device) === "own" ? "own" : "all",
      // A path with no user name in it: Claude Code shows the model its own working folder.
      scratch: scratchFolder(this.id),
      folders: () => this.hooks.workerFolders?.(worker.device) ?? [],
      tools: () => this.hooks.workerTools?.(worker.device) ?? [],
      customAgents: () => this.hooks.workerAgents?.(worker.device) ?? [],
      call: (tool, input) => {
        if (!work) return Promise.resolve({ ok: false, text: "This core runs no workers." });
        return work(worker.device, cwd, tool, input);
      },
    };
  }

  private fromDriver(agent: Agent, out: DriverOutput): void {
    if (this.closed) return;
    if (out.type === "limits") {
      this.hooks.limits?.(agent.backend, agent.profile ?? "default", out.windows);
      return;
    }
    if (out.type === "turn_tokens") {
      this.spending(agent, out);
      return;
    }
    if (out.type === "limit_status") {
      const profile = agent.profile ?? "default";
      if (out.rejected) {
        this.hooks.profiles?.limited.set(profile, out.resetsAt ?? null);
      } else {
        this.hooks.profiles?.limited.delete(profile);
      }
      if (out.rejected && agent.turn && !agent.limitHit) {
        agent.limitHit = true;
        this.hooks.limited?.(this);
      }
      return;
    }
    if (out.type === "cache_ttl") {
      agent.cacheTtl = out.ms;
      return;
    }
    if (out.type === "conversation_point") {
      agent.point = { conversation: out.conversation, at: out.at };
      return;
    }
    if (out.type === "fresh") {
      this.record({ kind: "agent", agent: agent.id }, { type: "agent_fresh", agent: agent.id, reason: out.reason });
      return;
    }
    if (out.type === "title") {
      const title = titleFrom(out.title);
      if (title && title !== this.title && this.titledBy !== "person") {
        this.record({ kind: "agent", agent: agent.id }, { type: "session_titled", title });
      }
      return;
    }
    if (out.type === "delta") {
      const partial = agent.partial.get(out.id) ?? {
        kind: out.kind,
        text: "",
        parent: out.parent,
        subagent: out.subagent,
      };
      partial.text += out.text;
      agent.partial.set(out.id, partial);
      const message: CoreMessage = { ...out, session: this.id, agent: agent.id };
      for (const subscriber of this.subscribers) subscriber(message);
      return;
    }
    if (out.type === "background") {
      agent.background = out.tasks;
      for (const task of agent.workflows.keys()) {
        if (!out.tasks.some((t) => t.id === task)) agent.workflows.delete(task);
      }
      this.noticeChange();
      return;
    }
    if (out.type === "workflow") {
      agent.workflows.set(out.task, out.progress);
      this.noticeChange();
      return;
    }
    if (out.type === "subagent_progress" || out.type === "subagent_context") {
      // Live only: a watching client draws its row from it, and the log keeps none of it.
      const message: CoreMessage = { ...out, session: this.id, agent: agent.id };
      for (const subscriber of this.subscribers) subscriber(message);
      return;
    }
    if (out.type === "turn_ended") {
      if (!agent.turn) return;
      if (agent.stopWhy) {
        out = { ...out, message: agent.stopWhy };
        agent.stopWhy = undefined;
      }
      if (agent.limitHit && out.reason === "failed" && this.switches(agent)) {
        const from = agent.profile ?? "default";
        const next = this.nextProfile(agent);
        if (next) {
          this.endTurn(agent, { kind: "agent", agent: agent.id }, out, true);
          void this.switchProfile(agent, next, from);
        } else {
          this.endTurn(agent, CORE, { ...out, message: this.allOut() });
        }
        return;
      }
      this.endTurn(agent, { kind: "agent", agent: agent.id }, out);
      if (out.reason === "completed") this.release();
      return;
    }
    if (out.type === "agent_state" && !isRunning(out.state)) {
      if (agent.turn) {
        this.endTurn(agent, CORE, { type: "turn_ended", reason: "failed", message: out.message });
      }
      this.closeAsks(agent);
      this.closeSubagents(agent, "the agent's process ended");
    }
    // One start and one end each, whatever the backend repeats.
    if (out.type === "subagent_started" && agent.subagents.has(out.subagent)) return;
    if (out.type === "subagent_ended" && !agent.subagents.has(out.subagent)) return;
    if (out.type === "subagent_model" && !agent.subagents.has(out.subagent)) return;
    if (out.type === "steered") {
      this.taken(agent, out.queued);
      return;
    }
    if (out.type === "unsteered") {
      agent.handed.delete(out.queued);
      return;
    }
    if (out.type === "woke") {
      if (!agent.turn) {
        const by: Actor = { kind: "agent", agent: agent.id };
        this.record(by, { type: "prompt", agent: agent.id, text: out.text });
        agent.turnBy = by;
        agent.turnTokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
        this.holdWoken(agent, by);
      }
      return;
    }
    if (out.type === "agent_model") {
      // The model stays as chosen, or as the backend first said. What it runs goes beside it.
      const model = agent.chosen.model ?? agent.model ?? out.model;
      const resolved = out.resolved ?? (out.model !== model ? out.model : undefined);
      if (model === agent.model && resolved === agent.resolved) return;
      const name = model === agent.model ? agent.modelName : undefined;
      this.record(
        { kind: "agent", agent: agent.id },
        { type: "agent_model", agent: agent.id, model, ...(resolved ? { resolved } : {}), ...(name ? { name } : {}) },
      );
      return;
    }
    if (out.type === "agent_mode" && out.mode === agent.mode) return;
    if (out.type === "compacted" && agent.idleCompact) out = { ...out, idle: true };
    if (out.type === "agent_context") {
      const shape = `${out.usedTokens} ${out.windowTokens} ${out.compactAt ?? ""}`;
      if (shape === agent.context) return;
      agent.context = shape;
    }
    this.record({ kind: "agent", agent: agent.id }, { ...out, agent: agent.id } as EventBody);
    if (out.type === "tool_call") this.handOver(agent);
  }

  /** Records what streamed without a finished block, withdraws open questions, then ends the turn. */
  /** `retrying`: the same prompt runs again on another profile, so nobody is told it ended. */
  private endTurn(
    agent: Agent,
    by: Actor,
    end: Omit<Extract<EventBody, { type: "turn_ended" }>, "agent">,
    retrying = false,
  ): void {
    for (const [id, { kind, text, parent, subagent }] of agent.partial) {
      if (!text) continue;
      this.record(
        { kind: "agent", agent: agent.id },
        { type: kind, agent: agent.id, id, text, ...(parent ? { parent } : {}), ...(subagent ? { subagent } : {}) },
      );
    }
    agent.partial.clear();
    agent.idleCompact = undefined;
    this.closeAsks(agent);
    const event = this.record(by, { ...end, agent: agent.id, profile: agent.profile ?? "default" });
    if (!retrying) {
      const askers = agent.askers;
      agent.askers = [];
      if (end.reason !== "completed")
        for (const asker of askers) this.hooks.askerLeft?.(asker, this, end.reason, end.message);
    }
    if (agent.point) this.rewinds.point(agent.id, event.seq, agent.point);
    agent.point = undefined;
    // How the agents left the folder, to tell a change made outside them since (kb/rewind.md).
    const snapshots = this.snapshots;
    if (snapshots && !this.closing) {
      snapshots.take(this.cwd, this.id, "end").catch((error: Error) => {
        this.hooks.note(`${this.id} files not saved: ${error.message}`);
      });
    }
  }

  private closeAsks(agent: Agent): void {
    for (const ask of agent.asks.keys()) {
      this.record(CORE, { type: "answered", agent: agent.id, ask, choice: null });
    }
  }

  /** Subagents still running when their process is gone end as lost, so none runs forever in the log. */
  private closeSubagents(agent: Agent, why: string): void {
    for (const subagent of agent.subagents) {
      this.record(CORE, { type: "subagent_ended", agent: agent.id, subagent, outcome: "lost", message: why });
    }
  }

  private settle(why: string): void {
    for (const agent of this.agents.values()) {
      if (agent.turn) this.endTurn(agent, CORE, { type: "turn_ended", reason: "failed", message: why });
      this.closeAsks(agent);
      this.closeSubagents(agent, why);
      if (isRunning(agent.state)) this.record(CORE, { type: "agent_state", agent: agent.id, state: "idle" });
    }
  }

  /** Tells the hooks, once per tick, that title, agents, a state or a waiting flag changed. */
  private noticeChange(): void {
    const info = this.info();
    const shape = JSON.stringify([info.title, info.agents, info.archived, info.pool, info.link, info.changed]);
    if (shape === this.shape) return;
    this.shape = shape;
    if (this.dirty || !this.hooks.changed) return;
    this.dirty = true;
    queueMicrotask(() => {
      this.dirty = false;
      if (!this.closed) this.hooks.changed!(this);
    });
  }

  private record(by: Actor, body: EventBody): Event {
    const event = { seq: this.log.events.length, at: Date.now(), by, ...body } as Event;
    this.log.append(event);
    this.track(event);
    this.noticeChange();
    for (const subscriber of this.subscribers) subscriber({ type: "event", session: this.id, event });
    this.hooks.recorded?.(this, event);
    if (event.type === "turn_ended" || event.type === "agent_state") {
      const what = event.type === "turn_ended" ? `turn ${event.reason}` : event.state;
      const why = event.message ? `: ${hideEmails(event.message)}` : "";
      this.hooks.note(`${this.id} ${event.agent} ${what}${why}`);
    }
    return event;
  }

  private track(event: Event): void {
    switch (event.type) {
      case "session_created":
        this.cwd = event.cwd;
        this.worker = event.worker;
        if (event.by.kind === "user" && event.by.device) this.creator = event.by.device.id;
        this.parent = event.from;
        this.title = event.title;
        if (event.title) this.titledBy = "person";
        break;
      case "session_titled":
        this.title = event.title;
        this.titledBy = event.by.kind === "user" ? "person" : event.by.kind;
        break;
      case "agent_added":
        this.agents.set(event.agent, newAgent(event.agent, event.backend));
        break;
      case "agent_addressed":
        this.current = event.agent;
        break;
      case "peers_linked":
        this.peers.add(event.peer.session);
        break;
      case "session_archived":
        this.archived = event.archived;
        break;
      case "prompt":
      case "prompt_queued": {
        this.prompted = true;
        const agent = this.agents.get(event.agent);
        if (agent) trackAgent(agent, event);
        break;
      }
      case "session_pooled":
        this.pooled = event.pool;
        break;
      case "session_linked":
        this.linked = event.on;
        break;
      case "rewound":
      case "rewind_undone":
        this.afterRewind(event.seq);
        break;
      case "tool_result": {
        if (event.change) {
          this.changedFiles.add(event.change.path);
          this.added += event.change.added;
          this.removed += event.change.removed;
        }
        const agent = this.agents.get(event.agent);
        if (agent) trackAgent(agent, event);
        break;
      }
      default:
        if ("agent" in event) {
          const agent = this.agents.get(event.agent);
          if (agent) trackAgent(agent, event);
        }
    }
  }

  /**
   * What the session counts again from what is still seen once a rewind hid part of it or gave it
   * back: the changed files, and what each agent heard of the others (kb/rewind.md).
   */
  private afterRewind(seq: number): void {
    const seen = visible(this.log.events.slice(0, seq + 1));
    this.changedFiles.clear();
    this.added = 0;
    this.removed = 0;
    for (const e of seen) {
      if (e.type !== "tool_result" || !e.change) continue;
      this.changedFiles.add(e.change.path);
      this.added += e.change.added;
      this.removed += e.change.removed;
    }
    for (const agent of this.agents.values()) {
      const replay = newAgent(agent.id, agent.backend);
      for (const e of seen) if ("agent" in e && e.agent === agent.id) trackAgent(replay, e);
      agent.heard = replay.heard;
      agent.told = undefined;
    }
  }
}

export function titleFrom(text: string): string {
  const line =
    text
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l) ?? "";
  return [...line].slice(0, 80).join("");
}

export function logPath(data: string, id: SessionId): string {
  return join(data, "sessions", `${id}.jsonl`);
}

/** Removes what the core stores for a session: its log, notes, sidecar and stored images. Nothing of the backend's own. */
export function removeSessionFiles(data: string, id: SessionId): void {
  const paths = [
    logPath(data, id),
    rewindPath(data, id),
    notesPath(data, id),
    sidecarPath(data, id),
    join(data, "blobs", id),
    join(data, "scratch", id),
    scratchFolder(id),
  ];
  for (const path of paths) rmSync(path, { recursive: true, force: true });
}

/** A worker session's empty folder for Claude Code itself, in the temp folder, named by session only. */
export function scratchFolder(id: SessionId): string {
  return join(tmpdir(), `wisp-${id}`);
}

export function sidecarPath(data: string, id: SessionId): string {
  return join(data, "sessions", `${id}.json`);
}

/** A listed task with its workflow's progress, when it is a workflow that has reported any. */
function withWorkflow(task: BackgroundTask, workflows: Map<string, WorkflowProgress>): BackgroundTask {
  const workflow = workflows.get(task.id);
  return workflow ? { ...task, workflow } : task;
}
