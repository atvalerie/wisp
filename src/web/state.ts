import type { KnownCore } from "../client/cores.ts";
import type { Draft } from "../client/drafts.ts";
import { type Landmark, landmarkOf } from "../client/landmarks.ts";
import type { Update } from "../client/lines.ts";
import type { NoteBook } from "../client/note-sync.ts";
import type { Stats } from "../client/stats.ts";
import { Transcript } from "../client/transcript.ts";
import type {
  Command,
  CoreMessage,
  Device,
  FileProgress,
  GuestNote,
  IntroducedCore,
  LimitWindow,
  ModelOption,
  Option,
  Pool,
  PoolSeen,
  Profile,
  SessionId,
  SessionInfo,
  StandingWindow,
  WorkerInfo,
} from "../protocol.ts";
import { holdSlots, type Slot } from "./cores.ts";
import { initialPush, type PushView } from "./push.ts";

export type Welcome = Extract<CoreMessage, { type: "welcome" }>;

export type Conn =
  | { state: "off" }
  | { state: "connecting" }
  | { state: "connected" }
  | { state: "lost"; reason: string; retryAt: number }
  | { state: "refused"; reason: string }
  /** The computer no longer lets this device in: dialled again only slowly, until it is forgotten. */
  | { state: "removed"; reason: string; retryAt: number };

/** A file that arrived on the session's computer, as a line between its items. */
export type FileMark = {
  turn: number;
  at: number;
  kind: "file";
  from: string;
  name: string;
  path: string;
  bytes: number;
};

/** `notes`: the session's shared notes as this page holds them, once attached. `drafts`: what the others type. */
export type Staged = Pick<SessionView, "transcript" | "lastSeq" | "marks">;

export type SessionView = {
  transcript: Transcript;
  lastSeq: number;
  marks: (Landmark | FileMark)[];
  /** Earlier turns being loaded whole: the session replayed again into this, which takes the view's place once done. */
  staging?: Staged;
  notes?: NoteBook;
  drafts?: Draft[];
};

/** A picture attached on the page: its bytes as base64, what it weighs, and a URL for its thumbnail. */
export type WebPicture = { mime: string; data: string; bytes: number; width?: number; height?: number; url: string };

export type Sheet = {
  title: string;
  /** `bar`, `files`, `usage`, `keys` and `cores` draw their own rows from the state. */
  kind:
    | "model"
    | "effort"
    | "subagentModel"
    | "mode"
    | "account"
    | "subagents"
    | "background"
    | "changes"
    | "bar"
    | "files"
    | "usage"
    | "keys"
    | "cores"
    | "notes"
    | "rewind"
    | "share"
    | "mcp"
    | "invite"
    | "import"
    | "export";
  /** A `heading` row only names the rows under it. */
  options: { id: string; label: string; detail?: string; current?: boolean; disabled?: boolean; heading?: boolean }[];
  model?: string;
  /** The rewind sheet: files changed since the agents' last turn, the prompts whose files were saved, and the one asked about. */
  rewind?: { changed: number; saved: number[]; confirm?: number };
  /** The share sheet's session, and the line a picked row copies. */
  session?: SessionId;
  copy?: string;
};

export type Pairing = {
  busy?: boolean;
  code?: string;
  expiresAt?: number;
  error?: string;
  ticket?: string;
  name: string;
  address: string;
  /** What to call the core here. Empty: a name from its address. */
  coreName: string;
  scanning?: boolean;
  /** Let in by code: the code to confirm, and whom to ask about. The key is kept only on yes. */
  confirm?: string;
  coreLabel?: string;
};

/** A session link being joined, and the name its visitor goes by. */
export type Joining = { link: string; who: string; busy?: boolean; error?: string };

export type AgentOptions = { models: ModelOption[]; modes: Option[]; profiles: Profile[]; commands?: Command[] };

export type Screen = "cores" | "pair" | "join" | "sessions" | "session" | "devices" | "usage" | "keys";

/** A profile's limit windows, and when the core read them. */
export type Limits = Record<string, { windows: LimitWindow[]; at?: number }>;

/** A limited device's own allowance by profile, from the core's `standing` push (kb/guest-limits.md). */
export type Standing = Record<string, StandingWindow[]>;

/** The list over the prompt: commands while it is a bare `/word`, files while the cursor is in an `@` word. */
export type Completion = {
  kind: "slash" | "files";
  /** What it was opened for: the `/word`, or the `@` word's query. */
  query: string;
  rows: { id: string; label: string; description?: string; dir?: boolean }[];
  selected: number;
};

/** A core in the introduce list: `ready`, `checking`, or why it is not available. `outcome` once sent. */
export type IntroRow = {
  name: string;
  status: string;
  picked: boolean;
  already?: boolean;
  outcome?: { text: string; ok: boolean };
};

/** One core's devices, for an approver. `introduce`: letting `device` into this page's other cores. */
export type DevicesView = {
  core: string;
  list?: Device[];
  error?: string;
  introduce?: { device: Device; rows: IntroRow[]; sending?: boolean; result?: { text: string; ok: boolean } };
};

/** An introduction that came through `via`, and how each core stands here. Nothing is kept until agreed. */
export type WebOffer = {
  via: string;
  by: string;
  cores: { core: IntroducedCore; standing: "new" | "known" | "conflict" }[];
};

export type FileOfferShown = Omit<Extract<CoreMessage, { type: "file_offer" }>, "type"> & { core: string };

export type WebState = {
  screen: Screen;
  cores: KnownCore[];
  /** The core shown, by name: its sessions, its open session and its devices. Every core stays connected. */
  core?: string;
  /** Each core's own connection and sessions, by name. The fields `PER_CORE` names read the shown core's. */
  slots: Map<string, Slot>;
  conn: Conn;
  welcome?: Welcome;
  sessions: SessionInfo[];
  open?: SessionId;
  views: Map<SessionId, SessionView>;
  profiles: Profile[];
  /** The core's connected workers, from `core_info`. Undefined until it answers or when it does not tell. */
  workers?: WorkerInfo[];
  note?: GuestNote;
  /** Note versions hidden with a tap: a changed note shows again. */
  notesHidden: string[];
  /** A new folder's name being asked for. `underFolder`: asked from a folder row, not a computer's heading. */
  newFolder?: { core: string; worker: string; cwd: string; underFolder: boolean };
  unfolded: Set<string>;
  notice?: { text: string; level: "info" | "warn" | "error"; until: number };
  /** The place the new-session form starts with, from a tapped notice. */
  where?: { core: string; worker: string; cwd: string };
  pairing: Pairing;
  joining?: Joining;
  devices?: DevicesView;
  offers: WebOffer[];
  push: PushView;
  sheet?: Sheet;
  options?: AgentOptions;
  /** The shown core's limits by profile, from its pushes and `core_info`. */
  limits: Limits;
  /** Its own allowance by profile, when the core holds this device to one. */
  standing: Standing;
  myPools?: PoolSeen[];
  pools?: Pool[];
  /** Who used how much, asked each time the usage page opens. */
  stats?: Stats;
  completion?: Completion;
  /** The prompt text a list was closed for with escape: it stays closed until the text changes. */
  dismissed?: string;
  /** On a phone, the sessions list over the page. On a wide screen, whether the sidebar is hidden. */
  drawer: boolean;
  sideHidden: boolean;
  /** The session whose title is being typed. */
  renaming?: SessionId;
  /** The session a delete waits to be confirmed for. */
  deleting?: SessionId;
  /** The session note whose delete button asks again. */
  noteDeleting?: string;
  /** Archived sessions listed too. */
  archived: boolean;
  draft: string;
  /** Pictures waiting to go with the next prompt, already shrunk to fit. */
  attached: WebPicture[];
  /** Files between computers that this device was told of, newest first. */
  transfers: FileProgress[];
  /** Files offered to this device to accept, oldest first. */
  fileOffers: FileOfferShown[];
  /** Where the page came from, said once at pairing. */
  origin: string;
  now: number;
};

export function initialState(origin: string, cores: KnownCore[] = []): WebState {
  const state = {
    screen: cores.length ? "cores" : "pair",
    cores,
    slots: new Map(),
    unfolded: new Set(),
    notesHidden: [],
    drawer: false,
    sideHidden: false,
    archived: false,
    pairing: { name: "phone", address: "", coreName: "" },
    offers: [],
    push: initialPush(),
    draft: "",
    attached: [],
    transfers: [],
    fileOffers: [],
    origin,
    now: Date.now(),
  } as unknown as WebState;
  return holdSlots(state);
}

export function viewOf(state: WebState, session: SessionId): SessionView {
  let view = state.views.get(session);
  if (!view) {
    view = { transcript: new Transcript(), lastSeq: 0, marks: [] };
    state.views.set(session, view);
  }
  return view;
}

/** An event or delta: an event already seen, as replay after a reconnect can resend, is skipped. */
export function applyUpdate(state: WebState, update: Update) {
  const view = viewOf(state, update.session);
  const into = view.staging ?? view;
  if (update.type === "event") {
    if (update.event.seq <= into.lastSeq) return;
    into.lastSeq = update.event.seq;
  }
  into.transcript.apply(update);
  if (update.type !== "event") return;
  const e = update.event;
  // The models and commands listed were the other agent's.
  if (e.type === "agent_addressed" && update.session === state.open) state.options = undefined;
  if (e.type === "file_received") {
    const turn = into.transcript.turns.at(-1);
    const at = { turn: turn?.seq ?? -1, at: turn?.items.length ?? 0 };
    into.marks.push({ ...at, kind: "file", from: e.from, name: e.name, path: e.path, bytes: e.bytes });
    return;
  }
  const mark = landmarkOf(into.transcript, e);
  if (mark) into.marks.push(mark);
}

export function applySession(state: WebState, info: SessionInfo) {
  const at = state.sessions.findIndex((s) => s.id === info.id);
  if (at === -1) state.sessions.push(info);
  else state.sessions[at] = info;
}

export function notice(state: WebState, text: string, level: "info" | "warn" | "error" = "info", ms = 6000) {
  state.notice = { text, level, until: Date.now() + ms };
}

export function connText(state: WebState): string {
  const name = state.core ?? "no computer";
  const c = state.conn;
  if (c.state === "off") return state.cores.length ? "no computer attached" : "not paired yet";
  if (c.state === "connecting") return `connecting to ${name}`;
  if (c.state === "connected") return `on ${name}`;
  if (c.state === "refused") return `${name} refused this device`;
  if (c.state === "removed") return `${name} removed this device`;
  const s = Math.max(0, Math.ceil((c.retryAt - state.now) / 1000));
  return `${name}: ${c.reason}, retrying ${s ? `in ${s}s` : "now"}`;
}

export function running(state: WebState): boolean {
  const view = state.open ? state.views.get(state.open) : undefined;
  return !!view && Object.values(view.transcript.agents).some((a) => a.state === "working");
}
