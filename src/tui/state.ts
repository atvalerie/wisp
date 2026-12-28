import type { AgentDefaults, Update } from "../client/connection.ts";
import type { Draft } from "../client/drafts.ts";
import { landmarkOf, type Landmark as Shared } from "../client/landmarks.ts";
import type { NoteBook } from "../client/note-sync.ts";
import type { Place } from "../client/places.ts";
import { type AgentView, type Item, runningSubagents, Transcript } from "../client/transcript.ts";
import type {
  Device,
  GuestNote,
  LimitWindow,
  Option,
  Pool,
  PoolSeen,
  Profile,
  Result,
  SessionId,
  SessionInfo,
  Share,
  StandingWindow,
  WorkerInfo,
} from "../protocol.ts";
import type { Lent } from "../worker/lent.ts";
import { profileLabel } from "./accounts.ts";
import type { AskForm } from "./ask-form.ts";
import type { Attachment } from "./attach.ts";
import type { Choices } from "./backend.ts";
import { type CoreState, holdCores } from "./cores.ts";
import type { Segment } from "./defaults.ts";
import { type Editor, emptyEditor } from "./editor.ts";
import type { Arrival, FileOffer } from "./file-offers.ts";
import type { JoinView } from "./join-view.ts";
import type { ImageFile } from "./kitty.ts";
import { noteChoice, type Remembered, startChoice } from "./remember.ts";
import type { Settings } from "./settings.ts";
import type { DevicesView, Menu, NotesPane, Offer, Panel, SettingsView } from "./types.ts";
import type { Launch } from "./update.ts";

/** The client's landmarks, and a file that arrived on the session's computer. */
export type Landmark =
  Shared | { turn: number; at: number; kind: "file"; from: string; name: string; path: string; bytes: number };
export type { DevicesView, Effect, Menu, Panel, PanelKind, PanelRow, SettingsView } from "./types.ts";

/** The sidebar's edge, and the rule between the transcript and the subagent side pane. */
export type Divider = "sidebar" | "side";

/** A cell of the transcript: its row among all the rows, and its column in the pane. */
export type Cell = { row: number; col: number };
/** Text picked by a left drag in the transcript. `held` until the release. */
export type Selection = { from: Cell; to: Cell; held: boolean; moved: boolean };

/** `sidebar`: its width in columns. `side`: the side pane's share of the main area, 0 to 1. */
export type Sizes = { sidebar?: number; side?: number };

export type Scroll = { follow: boolean; top: number; seen: number };

export type Staged = Pick<SessionView, "transcript" | "lastSeq" | "marks">;

export type SessionView = {
  transcript: Transcript;
  lastSeq: number;
  scroll: Scroll;
  /** Tool calls and thinking blocks shown in full, by call or block id. */
  expanded: Set<string>;
  /** Tool calls whose children (a subagent's steps) are folded away. */
  folded: Set<string>;
  /** Expanded tool calls shown in full, past the line cap. */
  full: Set<string>;
  /** Compactions, switches the core made and fresh starts, at the turn and top-level item they came after. */
  marks: Landmark[];
  /** Every subagent expanded, or collapsed, by the toggle for all. Absent: `[layout] subagentsOpen`. */
  subagentsOpen?: boolean;
  /** Where Up has walked to in this session's earlier prompts, and what was typed before. */
  history?: { at: number; draft: Editor };
  /**
   * The subagent read in the side pane, by id, with its own scroll and whether keys go to it.
   * `kept`: the transcript's scroll before it opened and the one it was given then, to go back to on close.
   */
  side?: { sub: string; scroll: Scroll; focus: boolean; kept?: { was: Scroll; set: Scroll } };
  /** Earlier turns being loaded whole: the session replayed again into this, which takes the view's place once done. */
  staging?: Staged;
  /** The session's shared notes as this client holds them, once attached (kb/session-notes.md). */
  notes?: NoteBook;
  /** What the others attached are typing, oldest first (kb/drafts.md). */
  drafts?: Draft[];
};

export type Graphics = {
  /** The terminal answered the kitty graphics query with Unicode placeholder support. */
  supported: boolean;
  cell: { width: number; height: number };
  /** Each PNG's pixel size and version, read when its event arrives. */
  files: WeakMap<object, ImageFile>;
  /** False when the client is elsewhere: a picture is shown only once its bytes have come. */
  local?: boolean;
  /** Pictures brought by `read_image`, by their path on the core's machine, to open here. */
  fetched?: Map<string, ImageFile>;
};

/**
 * `removed`: the computer no longer lets this device in. `waiting`: for its owner's approval.
 * `refused`: otherwise. All dial again slowly.
 */
export type Connection = {
  state: "connecting" | "connected" | "lost" | "removed" | "waiting" | "refused";
  retryAt?: number;
  reason?: string;
};

export type State = {
  /** Each core's own state, by key: the local core's is `LOCAL`. The fields `PER_CORE` names read the open core's. */
  cores: Map<string, CoreState>;
  /** The key of the core of the open session, or where a new one goes. */
  at: string;
  settings: Settings;
  size: { width: number; height: number };
  me: string;
  /** The connection is on the core's machine, so its paths are this machine's. True until a welcome says otherwise. */
  local: boolean;
  /** The core's machine or an approver device: it invites and runs pools, MCP and folders (kb/owner-devices.md). */
  owner: boolean;
  core?: string;
  device?: { id: string; name: string };
  cwd: string;
  home: string;
  sessions: SessionInfo[];
  views: Map<SessionId, SessionView>;
  /** The session shown. Undefined shows a new one, created in `newCwd` when the first prompt is sent. */
  open?: SessionId;
  newCwd: string;
  /** The worker the next new session runs on, by name. */
  newWorker?: string;
  workers?: WorkerInfo[];
  reach?: "all" | "own";
  ownPlaced?: boolean;
  machine?: string;
  gone?: WorkerInfo[];
  guests?: Set<string>;
  editor: Editor;
  /** Pictures waiting to go with the next prompt, per session (`""` before there is one). */
  attachments: Map<string, Attachment[]>;
  sidebar: boolean;
  help: boolean;
  connection: Connection;
  notice?: { text: string; role: string; until: number; detail?: string };
  /** Text for the clipboard at the next frame. */
  toCopy?: string;
  /** `broad`: refused as a home folder or a drive. `move`: shares another folder in its place. */
  lending?: {
    root: string;
    placed?: boolean;
    refused?: boolean;
    broad?: boolean;
    stop?(): void;
    move?(root: string): void;
    /** The folders lent while it runs, which /add-dir widens (kb/add-dir.md). */
    lent?: Lent;
  };
  /** The sidebar's computer row is picked rather than a folder: a new folder goes in its base folder. */
  onComputer?: boolean;
  /** The next new session is shared with this pool as it starts (kb/tui-pools.md). */
  newPool?: string;
  /** The last thing done was picking in the sidebar, so `n` makes a folder there. */
  placeFocus?: boolean;
  /**
   * A new folder's name being typed. `here`: in the folder this computer would share, then shared.
   * `lend`: a path to lend too (lend-folders.ts).
   */
  newFolder?: { core: string; place: Place; editor: Editor; here?: boolean; computer?: boolean; lend?: boolean };
  joinView?: JoinView;
  pairings?(): { name: string; addresses: string[] }[];
  quitArmed?: number;
  now: number;
  graphics: Graphics;
  limits: Record<string, LimitWindow[]>;
  profileLimits: Record<string, LimitWindow[]>;
  /** A limited device's own allowance per profile this core told it about (kb/guest-limits.md). */
  standing: Record<string, StandingWindow[]>;
  profiles: Profile[];
  /** Per backend, what a prompt in a new session would run with, for the empty state. */
  agentDefaults: Record<string, AgentDefaults>;
  /** The first sidebar row shown once the wheel moved it. Undefined keeps the open session in view. */
  sidebarTop?: number;
  /** The row `sidebarTop` was pinned to and how far below the top it was, so a list that changes does not jump. */
  sidebarAnchor?: { key: string; offset: number };
  /** The model, effort and mode last chosen, by core and computer, for the next new session there. */
  remembered: Remembered;
  /** When this client started: an event from before is history, not a choice made now. */
  startedAt: number;
  /** Saves `remembered`, where the client keeps its own state. */
  onRemember?: () => void;
  /** Sizes set by dragging a divider or by its keys, kept across restarts. They override `[layout]` until reset. */
  sizes: Sizes;
  /** Sidebar folders folded, by `foldKey`, kept in folds.json. */
  folded: Set<string>;
  /** Folders opened past `[layout] folderSessions` with their `more` row, for this run. */
  unfoldedAll: Set<string>;
  /** The divider being dragged, from the press until the release. */
  drag?: Divider;
  /** The transcript text picked by dragging, shown until the next click, key or scroll. */
  selection?: Selection;
  /** The last press on a divider, for a double click. */
  dividerPress?: { divider: Divider; at: number };
  helpTop: number;
  /** The right-click menu, while open: it takes every key and click. */
  menu?: Menu;
  /** The core runs another build than this UI: it was started before an update. */
  staleCore?: boolean;
  panel?: Panel;
  /** What the UI could not use in the config file, listed on the settings screen. */
  configProblems: string[];
  /** The status line pill that has focus, after down from the prompt's last line. */
  barFocus?: Segment;
  settingsView?: SettingsView;
  devicesView?: DevicesView;
  /** A `/` prompt whose command list was closed: it stays closed until the text changes. */
  slashDismissed?: string;
  choices: Map<SessionId, Choices>;
  modes: Record<string, Option[]>;
  /** A session whose sidebar row asks to confirm its deletion. */
  deleting?: SessionId;
  showArchived?: boolean;
  /** An `@` word whose file list was closed: it stays closed until the word changes. */
  mentionDismissed?: string;
  /** Introductions that came, the first one shown over everything until it is answered. */
  offers?: Offer[];
  /** Files offered to this computer, the first shown in the prompt box until it is answered. */
  fileOffers?: FileOffer[];
  /** This wisp's commit, main's news and the changelog not yet seen: the launch screen's. */
  launch?: Launch;
  /** Where the person is in the agent's open questions. */
  askForm?: AskForm;
  arrivals?: Arrival[];
  renaming?: { session: SessionId; editor: Editor };
  /** A guest's note from this core, and the version of it this person opened. */
  note?: GuestNote;

  /** At the computer that runs the agents: the notes for guests, as `list_notes` gave them. */
  notes?: Extract<Result, { type: "notes" }>;
  guestAccounts?: Extract<Result, { type: "guest_accounts" }>;
  guestLimits?: Extract<Result, { type: "guest_limits" }>;
  /** At the computer that runs the agents: every pool (kb/pools.md). */
  pools?: Pool[];
  /** On a guest: the pools it is in, as `my_pools` told it. */
  myPools?: PoolSeen[];
  /** On a guest: folders of the core's machine shared with it, as `my_folders` told it. */
  myFolders?: string[];
  /** For /share: what is shared with one person each, and the devices it may go to. */
  shares?: Share[];
  people?: Device[];
  /** The open session's notes beside the transcript, while shown. */
  notesPane?: NotesPane;
  /** The owner writes a note in the prompt box: `device` for one guest's, `saved` the prompt to give back. */
  noteEdit?: { device?: string; name?: string; saved: Editor };
};

export function initialState(settings: Settings, size: State["size"], cwd: string, home: string): State {
  const local: CoreState = {
    me: "",
    local: true,
    owner: true,
    cwd,
    home,
    sessions: [],
    views: new Map(),
    newCwd: cwd,
    connection: { state: "connecting" },
    graphics: { supported: false, cell: { width: 8, height: 16 }, files: new WeakMap() },
    limits: {},
    profileLimits: {},
    standing: {},
    profiles: [],
    agentDefaults: {},
    choices: new Map(),
    modes: {},
  };
  const state = {
    settings,
    size,
    editor: emptyEditor(),
    attachments: new Map(),
    sidebar: settings.layout.sidebarShown,
    help: false,
    now: Date.now(),
    configProblems: [],
    helpTop: 0,
    sizes: {},
    folded: new Set(),
    unfoldedAll: new Set(),
    remembered: {},
    startedAt: Date.now(),
  } as unknown as State;
  return holdCores(state, local);
}

export function viewOf(state: State, session: SessionId): SessionView {
  let view = state.views.get(session);
  if (!view) {
    view = {
      transcript: new Transcript(),
      lastSeq: -1,
      scroll: { follow: true, top: 0, seen: 0 },
      expanded: new Set(),
      folded: new Set(),
      full: new Set(),
      marks: [],
    };
    state.views.set(session, view);
  }
  return view;
}

export function openView(state: State): SessionView | undefined {
  return state.open === undefined ? undefined : state.views.get(state.open);
}

/** The permission modes of the open session's backend, or of the only backend when none is open. */
export function modesOf(state: State): Option[] {
  const backend = openAgent(state)?.backend ?? Object.keys(state.modes)[0];
  return withYolo(state, backend ? (state.modes[backend] ?? []) : []);
}

const YOLO: Option = { id: "bypassPermissions", name: "Yolo", description: "Never asks, allows everything" };

/**
 * Yolo where this device may set it: on a session on another computer only from that computer, on the
 * core's machine as the core offers it (kb/yolo.md).
 */
export function withYolo(state: State, modes: Option[]): Option[] {
  const worker = state.sessions.find((s) => s.id === state.open)?.worker;
  if (!worker) return modes;
  const rest = modes.filter((m) => m.id !== YOLO.id);
  const mine = (state.workers ?? []).some((w) => w.name === worker && w.device === state.device?.id);
  return mine ? [...rest, modes.find((m) => m.id === YOLO.id) ?? YOLO] : rest;
}

/** What a picker marks as current: the `[agent]` defaults for a defaults picker, else the open agent. */
export function pickerAgent(state: State): Partial<AgentView> | undefined {
  const d = state.panel?.defaults ? state.settingsView?.info?.defaults : undefined;
  if (!d) return openAgent(state);
  return { model: d.model, effort: d.effort ?? undefined, mode: d.mode, profile: d.profile ?? "default" };
}

/** The open session's agent, else what a prompt in a new session would run with, once the core said. */
export function openAgent(state: State): AgentView | undefined {
  const view = openView(state);
  const agent = view?.transcript.agent;
  if (agent) return agent;
  const d = Object.values(state.agentDefaults)[0];
  if (!d) return undefined;
  const { type: _, ...known } = d;
  const kept = startChoice(state, state.newWorker, d.backend);
  const model =
    kept.model && kept.model !== known.model ? { model: kept.model, resolved: undefined, modelName: undefined } : {};
  return {
    ...known,
    ...model,
    ...(kept.effort ? { effort: kept.effort } : {}),
    ...(kept.mode ? { mode: kept.mode } : {}),
    state: "idle",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, durationMs: 0 },
    queue: [],
  };
}

export function applyUpdate(state: State, session: SessionId, update: Update) {
  const view = viewOf(state, session);
  const into = view.staging ?? view;
  if (update.type === "event") {
    if (update.event.seq <= into.lastSeq) return;
    into.lastSeq = update.event.seq;
  }
  into.transcript.apply(update);
  if (update.type !== "event") return;
  const e = update.event;
  noteChoice(state, view, e);
  // The models and commands listed were the other agent's.
  if (e.type === "agent_addressed") state.choices.delete(session);
  if (e.type === "file_received") {
    const turn = into.transcript.turns.at(-1);
    const at = { turn: turn?.seq ?? -1, at: turn?.items.length ?? 0 };
    into.marks.push({ ...at, kind: "file", from: e.from, name: e.name, path: e.path, bytes: e.bytes });
    return;
  }
  const mark = landmarkOf(into.transcript, e);
  if (!mark) return;
  if (mark.kind === "profile") into.marks.push({ ...mark, profile: profileLabel(state.profiles, mark.profile) });
  else into.marks.push(mark);
}

export function applySession(state: State, info: SessionInfo) {
  const at = state.sessions.findIndex((s) => s.id === info.id);
  if (at === -1) state.sessions.push(info);
  else state.sessions[at] = info;
}

/** Subagents still running, as one in the background after its turn ended. */
export function busySubagents(view: SessionView | undefined): boolean {
  return !!view && view.transcript.turns.some((t) => runningSubagents(t.items).length > 0);
}

export function running(view: SessionView | undefined): boolean {
  return !!view?.transcript.turns.some((t) => !t.ended);
}

/** The first question still waiting for an answer. After its turn only a background subagent's waits. */
export function openQuestion(view: SessionView | undefined): (Item & { kind: "question" }) | undefined {
  for (const turn of view?.transcript.turns ?? []) {
    const found = findQuestion(turn.items);
    if (found && (!turn.ended || found.subagent !== undefined)) return found;
  }
  return undefined;
}

function findQuestion(items: Item[]): (Item & { kind: "question" }) | undefined {
  for (const item of items) {
    if (item.kind === "question" && item.answer === undefined) return item;
    if (item.kind === "tool" || item.kind === "subagent") {
      const inner = findQuestion(item.kind === "tool" ? item.children : item.items);
      if (inner) return inner;
    }
  }
  return undefined;
}

export type Mark = "working" | "waiting" | "failed" | "idle";

export function markOf(state: State, info: SessionInfo): Mark {
  const view = state.views.get(info.id);
  if (info.agents.some((a) => a.waiting || a.state === "needs_login") || openQuestion(view)) return "waiting";
  const states = info.agents.map((a) => a.state);
  if (states.includes("failed")) return "failed";
  if (states.includes("working") || states.includes("starting") || running(view) || busySubagents(view)) {
    return "working";
  }
  return "idle";
}

/** Sessions by folder, newest created first so a busy one does not jump. Untitled ones show only when open. */
export function ordered(state: State): { cwd: string; sessions: SessionInfo[] }[] {
  const groups = new Map<string, SessionInfo[]>();
  const shown = (s: SessionInfo) => s.id === state.open || (titleOf(state, s) && (!s.archived || state.showArchived));
  const listed = state.sessions.filter(shown);
  for (const s of listed.sort((a, b) => b.createdAt - a.createdAt)) {
    groups.set(s.cwd, [...(groups.get(s.cwd) ?? []), s]);
  }
  return [...groups].map(([cwd, sessions]) => ({ cwd, sessions }));
}

/** A short message in the status line, with an optional `detail` shown dim after it. */
export function notice(state: State, text: string, role = "textDim", ms = 4000, detail?: string) {
  state.notice = { text, role, until: state.now + ms, ...(detail ? { detail } : {}) };
}

/** The session's title, or "" until the core or a person titles it. */
export function titleOf(state: State, info: SessionInfo): string {
  return info.title || state.views.get(info.id)?.transcript.title || "";
}

/** Keeps the config file's problems for the settings screen and says so briefly. True when there are some. */
export function configProblems(state: State, problems: string[]): boolean {
  state.configProblems = problems;
  if (problems.length) {
    const count = problems.length === 1 ? "a problem" : `${problems.length} problems`;
    notice(state, `config file: ${count}`, "warn", 6000, "/settings - see");
  }
  return problems.length > 0;
}

/** New settings from a reloaded file. A changed `sidebarShown` applies at once. */
export function applySettings(state: State, settings: Settings) {
  if (settings.layout.sidebarShown !== state.settings.layout.sidebarShown) state.sidebar = settings.layout.sidebarShown;
  state.settings = settings;
}
