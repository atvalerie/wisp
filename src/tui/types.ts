import type { Place } from "../client/places.ts";
import type { ConfigEdit } from "../config-edit.ts";
import type {
  AskId,
  CoreInfo,
  Device,
  IntroducedCore,
  LimitValues,
  PendingDevice,
  QuestionAnswer,
  RequestBody,
  SessionId,
} from "../protocol.ts";
import type { McpDef } from "../worker/mcp-edit.ts";
import type { Attachment } from "./attach.ts";
import type { Change } from "./backend.ts";
import type { Action } from "./defaults.ts";
import type { Editor } from "./editor.ts";
import type { McpForm } from "./mcp-form.ts";
import type { Target } from "./targets.ts";

/** What the notes pane asks of the core (kb/session-notes.md). */
export type NoteRequest = Extract<
  RequestBody,
  { type: "create_session_note" | "edit_session_note" | "delete_session_note" | "set_session_note_agent" }
>;

/**
 * The notes pane beside the transcript, for the open session. `focus`: keys go to it. `editing`:
 * the note open in its editor, with the cursor. `confirm`: the note whose deletion waits for y.
 */
export type NotesPane = {
  focus: boolean;
  selected: number;
  editing?: string;
  cursor: number;
  top: number;
  confirm?: string;
};

export type DeviceRequest = Extract<
  RequestBody,
  { type: "list_devices" | "approve_device" | "reject_device" | "revoke_device" | "set_device" | "create_ticket" }
>;

export type PanelKind =
  | "model"
  | "mode"
  | "profile"
  | "slash"
  | "files"
  | "changes"
  | "subagents"
  | "invite"
  | "note"
  | "arrivals"
  | "update"
  | "changelog"
  | "send"
  | "mcp"
  | "effort"
  | "stats"
  | "share"
  | "rewind"
  | "background"
  | "subagentModel"
  | "import"
  | "export";

/** A row of the picker: `action` runs a wisp command, otherwise `id` is what is chosen. */
export type PanelRow = {
  id: string;
  label: string;
  description?: string;
  detail?: string;
  current?: boolean;
  action?: Action;
  efforts?: string[];
  /** Short quiet words after the description, such as a model's badge and note. */
  tags?: string[];
  /** Listed below the main choices, under a heading. */
  overflow?: boolean;
  /** Shown dimmed, and not chosen: enter says why. */
  unavailable?: string;
  dir?: boolean;
  /** A heading between rows: never selected or chosen. */
  heading?: boolean;
  /** The device a `/stats` row stands for, at the core's machine: `l` opens its limits. */
  device?: string;
};

export type Panel = {
  kind: PanelKind;
  title: string;
  /** Undefined while the list is loading. */
  rows?: PanelRow[];
  selected: number;
  top: number;
  /** The prompt as it was before the picker took it over as its filter. */
  saved?: Editor;
  /** The file list's query, the `@` word without its `@`. Replies for any other are dropped. */
  query?: string;
  /** The effort level picked on the model picker, `default` for the backend's own. */
  effort?: string;
  /** Picks the `[agent]` default in the config file, not the open session's. */
  defaults?: boolean;
  /** The subagent the overview has selected, kept while the list reorders. */
  pick?: string;
  /** The path `/send` sends to the computer picked here. */
  send?: string;
  /**
   * /rewind: files changed outside the agents, the prompts whose files were saved, and the prompt
   * asked about while the overwrite waits for a yes.
   */
  rewind?: { changed: number; saved: number[]; confirm?: number };
  /** /mcp: the servers of the wisp config, the add form, the one asked about before removing. */
  /** `core`: Claude Code's own servers on this machine, of a session or of a folder. */
  mcp?: {
    backend?: string;
    core?: { session: string } | { cwd: string };
    config: string[];
    form?: McpForm;
    confirm?: string;
  };
};

export type Menu = {
  x: number;
  y: number;
  target: Target;
  items: { action: Action; label: string }[];
  selected: number;
};

export type Effect =
  | { kind: "prompt"; session?: SessionId; cwd: string; text: string; images?: Attachment[]; worker?: string }
  | { kind: "attachPath"; path: string; text: string }
  | { kind: "pasteImage" }
  | { kind: "cancel"; session: SessionId }
  | { kind: "answer"; session: SessionId; ask: AskId; choice: string; answers?: QuestionAnswer[] }
  | { kind: "open"; session: SessionId }
  /** Load the outlined turns before the whole ones (kb/attach-outline.md). */
  | { kind: "earlier"; session: SessionId }
  | { kind: "rename"; session: SessionId; title: string }
  | { kind: "copy"; text: string }
  | { kind: "openFile"; path: string }
  | { kind: "saveSizes" }
  | { kind: "saveFolds" }
  | { kind: "load"; panel: PanelKind }
  | { kind: "configure"; change: Change; label: string }
  | { kind: "cycleMode" }
  | { kind: "unqueue"; session: SessionId; queued: string }
  | { kind: "stopTask"; session: SessionId; agent: string; task: string }
  | { kind: "runQueue"; session: SessionId }
  | { kind: "listFiles"; query: string }
  | { kind: "archive"; session: SessionId; archived: boolean }
  | { kind: "delete"; session: SessionId }
  | { kind: "listSessions"; archived: boolean }
  /** A new session started like `like` (its model, effort and mode), then opened. */
  | { kind: "create"; cwd: string; like: SessionId }
  /** Makes `name` in `place` and picks it. `here`: on this computer, then shares it. */
  | { kind: "newFolder"; core: string; place: Place; name: string; here?: boolean }
  | { kind: "sendFile"; path: string; to: string }
  | { kind: "mcp"; action: "list" | "on" | "off" | "add" | "remove"; server?: string; def?: McpDef }
  | { kind: "coreInfo" }
  | { kind: "stats" }
  | { kind: "importChoices"; cwd: string }
  | { kind: "import"; path: string }
  | { kind: "export"; session: SessionId; path?: string; claude?: true }
  /** Edits to the UI's own tables of the config file, written here. */
  | { kind: "writeConfig"; edits: ConfigEdit[] }
  /** Edits to the core's tables, sent with `set_config` one by one. */
  | { kind: "setConfig"; edits: ConfigEdit[] }
  | { kind: "signIn"; profile: string; dir?: string }
  | { kind: "refreshProfile"; profile: string }
  | { kind: "suspend" }
  | { kind: "update" }
  | { kind: "pairInvite"; ticket: string }
  | { kind: "addCore"; name: string; session?: SessionId }
  | { kind: "forgetCore"; name: string }
  | { kind: "device"; request: DeviceRequest }
  /** Asks each other core whether this client may approve there, for the introduce list. */
  | { kind: "probeCores" }
  /** Approves the device on each core picked, then introduces it through the core of the devices screen. */
  | { kind: "introduce" }
  /** Keeps the first offer's new cores, pinned, and dials them. */
  | { kind: "acceptOffer" }
  | { kind: "quit" }
  /** Sets a note when `text` is given, then lists them all. */
  | { kind: "note"; device?: string; text?: string }
  /** Sets a guest's accounts, or every guest's without `device`, then lists them all. */
  | { kind: "guestAccounts"; device?: string; profiles: string[] }
  | { kind: "guestLimits"; request: Extract<RequestBody, { type: "set_guest_limits" }> }
  /** Changes a pool or a session's pool, then lists the pools again (kb/tui-pools.md). */
  | {
      kind: "pool";
      request: Extract<
        RequestBody,
        { type: "set_pool" | "delete_pool" | "list_pools" | "share_session" | "share_link" }
      >;
    }
  /** /rewind: runs `request` when there is one, else lists the prompts into the picker. */
  | { kind: "rewind"; request?: Extract<RequestBody, { type: "rewind" | "undo_rewind" }> }
  /** /share's people: runs `request` when there is one, then reads the devices and who has what. */
  | { kind: "shares"; request?: Extract<RequestBody, { type: "share_with" }> }
  | { kind: "sessionNote"; request: NoteRequest }
  /** This prompt box's text, to the others attached to the session on the core `core` (kb/drafts.md). */
  | { kind: "draft"; core: string; session: SessionId; text: string };

/** A core in the introduce list: `ready`, `checking`, or why it is not available. `outcome` once sent. */
export type IntroduceRow = {
  key: string;
  name: string;
  status: string;
  picked: boolean;
  already?: boolean;
  outcome?: { text: string; ok: boolean };
};

/** The introduce list over the devices screen, for `device`. `result` is the introduction's own outcome. */
export type IntroduceView = {
  device: Device;
  rows: IntroduceRow[];
  selected: number;
  sending?: boolean;
  result?: { text: string; ok: boolean };
};

/** An introduction that came: `via` the key of the core it came through. Each core's `standing` here. */
export type Offer = {
  via: string;
  by: string;
  cores: { core: IntroducedCore; standing: "new" | "known" | "conflict" | "local" }[];
};

/** The accounts picker over the devices screen: a guest's list, or every guest's without `device`. */
export type AccountsView = {
  device?: string;
  name?: string;
  rows: { id: string; on: boolean }[];
  selected: number;
};

/** A pool's page over the devices screen: a new one without `id`. `naming` while its name is typed. */
export type PoolView = {
  id?: string;
  name: Editor;
  naming: boolean;
  members: { id: string; on: boolean }[];
  accounts: { id: string; on: boolean }[];
  share: LimitValues;
  selected: number;
  /** Deleting waits for y. */
  confirm?: boolean;
};

/** The limits of every guest, or of `device`: the field selected, and its value while typed. */
export type LimitsView = { device?: string; name?: string; selected: number; editor?: Editor };

export type DevicesView = {
  /** The core's list, absent until it answers. */
  devices?: Device[];
  pending?: PendingDevice[];
  /** Why the list is not available, as a device that is not an approver hears. */
  error?: string;
  /** Remote access is off on the core: nothing can pair, so the screen points at the switch. */
  off?: boolean;
  selected?: string;
  top: number;
  /** A name typed in place: for a waiting device being approved, or a device renamed. */
  input?: { id: string; editor: Editor };
  /** The device whose revoking waits for y or n. */
  confirm?: string;
  /** A ticket just made, shown with its QR code until it expires, is used, or is put away. */
  ticket?: { text: string; expiresAt: number; worker?: boolean; reach?: "all" | "own"; pool?: string };
  introduce?: IntroduceView;
  accounts?: AccountsView;
  limits?: LimitsView;
  pool?: PoolView;
  /** This device's own pairings, as `wisp cores` lists them, read when the screen opens. */
  pairings?: { name: string; addresses: string[] }[];
  /** The pairing whose forgetting waits for y. */
  forgetting?: string;
  /** This client may not manage the devices of this computer: that part of the screen is left out. */
  unmanaged?: boolean;
};

export type SettingsView = {
  /** The core's answer to `core_info`. Absent while it is asked. */
  info?: CoreInfo;
  error?: string;
  /** The id of the row selected. */
  selected?: string;
  top: number;
  /** A change that could not be written, or a command to run, said by hand. */
  hint?: string;
  /** A value being typed in place: an account's name, a label or a number. */
  input?: { id: string; kind: "name" | "label" | "number" | "listen" | "relay"; editor: Editor };
  /** The profile whose removal waits for y or n. */
  confirm?: string;
  /** A profile just added, offered to sign in. */
  /** `gateway`: the sign-in is the gateway's own, as `nexus login`, and `dir` is unused. */
  offer?: { profile: string; dir: string; gateway?: boolean };
};
