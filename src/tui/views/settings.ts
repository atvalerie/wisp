import type { Value } from "../../config-edit.ts";
import { profileLabel } from "../accounts.ts";
import { whose } from "../cores.ts";
import type { Editor } from "../editor.ts";
import { fieldView } from "../field.ts";
import type { Grid, Line } from "../grid.ts";
import { isOwn } from "../reach.ts";
import type { State } from "../state.ts";
import { width } from "../text.ts";
import { home, tokens } from "./parts.ts";
import { accountRows } from "./settings-account.ts";
import { remoteRows } from "./settings-remote.ts";

/** What enter, or the keys a row names, does on it. */
export type SettingAct =
  | { kind: "profile"; id: string }
  | { kind: "add"; backend: "claude" | "codex"; gateway?: "nexus" }
  | { kind: "signIn"; profile: string; dir?: string }
  | { kind: "picker"; panel: "model" | "mode" | "profile" }
  | { kind: "set"; table: string; key: string; values: readonly Value[]; now: Value }
  | { kind: "number"; key: string; now: number }
  | { kind: "order"; id: string }
  | { kind: "segment" }
  | { kind: "keys" }
  | { kind: "listen"; on: boolean }
  | { kind: "relay" }
  | { kind: "devices" }
  | { kind: "copy"; text: string };

/** `about`: a fact, not a setting, drawn dim and selected without the editing highlight. */
export type SettingRow = {
  line: Line;
  id?: string;
  act?: SettingAct;
  copy?: string;
  about?: boolean;
  hint?: string;
  cursor?: number;
  /**
   * A one-line field after `line`, scrolled to fit what is left of the row, then `after`. `column`:
   * the field takes at least that many cells and one space more than its text, as a name column does.
   */
  field?: { editor: Editor; after?: Line; column?: number };
};

/** The numeric `[layout]` values the screen changes with left and right or by typing. */
export const NUMBERS = [
  "sidebarWidth",
  "sidePanePercent",
  "proseWidth",
  "promptMaxLines",
  "promptPadding",
  "panelMaxRows",
  "queueMaxRows",
  "wheelLines",
  "imageMaxRows",
  "summaryWidth",
  "folderSessions",
] as const;

/** What enter steps `[agent] idleCompact` through: off, then the context it compacts from (kb/idle-compact.md). */
const IDLE_COMPACT = [false, 50_000, 100_000, 200_000] as const;

export const LABEL = 20;
function shown(v: unknown): string {
  if (v === true) return "on";
  if (v === false) return "off";
  return String(v);
}

/** A width a divider was dragged to, which wins over the setting until a double click on it. */
function dragged(state: State, key: (typeof NUMBERS)[number]): string {
  const { sidebar, side } = state.sizes;
  if (key === "sidebarWidth" && sidebar !== undefined) return `   dragged to ${sidebar}`;
  if (key === "sidePanePercent" && side !== undefined) return `   dragged to ${Math.round(side * 100)}`;
  return "";
}

/** The settings screen's rows: accounts, the agent's defaults, the interface, keys, then the facts. */
export function settingsRows(state: State): SettingRow[] {
  const view = state.settingsView;
  const rows: SettingRow[] = [heading(whose(state, "Settings", "Settings for"))];
  for (const problem of state.configProblems) {
    rows.push({ line: [{ text: `config: ${problem}`, style: { fg: "warn" } }], copy: problem });
  }
  if (!view?.info) {
    if (view?.error)
      rows.push({ line: [{ text: `could not read the settings: ${view.error}`, style: { fg: "error" } }] });
    else rows.push({ line: [{ text: "loading", style: { fg: "textMute" } }] });
    return rows;
  }
  const info = view.info;
  const { layout } = state.settings;
  // A device that only lends a folder may change none of the core's settings: its own are left.
  if (!isOwn(state)) coreRows(state, info, rows);
  rows.push(blank(), heading("Interface"));
  const set = (key: string, values: readonly Value[]) => {
    const now = layout[key as keyof typeof layout] as Value;
    rows.push(row(`layout.${key}`, key, shown(now), { kind: "set", table: "layout", key, values, now }));
  };
  set("sidebarShown", [true, false]);
  set("thinkingOpen", [false, true]);
  set("sidebar", ["left", "right"]);
  set("statusSpan", ["main", "full"]);
  set("meterUsedFirst", [true, false]);
  set("showEmail", [false, true]);
  set("promptRule", [true, false]);
  set("accountLabel", ["auto", "always", "never"]);
  set("foldersByActivity", [true, false]);
  rows.push(row("layout.account", "account pill", shown(layout.status.includes("account")), { kind: "segment" }));
  for (const key of NUMBERS) {
    const input = view.input?.id === `layout.${key}` ? view.input : undefined;
    const text = input ? "" : `${layout[key]}${dragged(state, key)}`;
    const r = row(`layout.${key}`, key, text, { kind: "number", key, now: layout[key] }, "left/right - change");
    if (!input) {
      rows.push(r);
      continue;
    }
    rows.push({ ...r, field: { editor: input.editor }, hint: "enter - keep   escape - drop" });
  }
  if (view.hint) {
    const line = [
      { text: "by hand:  ", style: { fg: "warn" } },
      { text: view.hint, style: { fg: "text" } },
    ];
    rows.push({ line, copy: view.hint });
  }
  rows.push(blank(), heading("Keys"), row("keys", "keys", "/keys", { kind: "keys" }));
  rows.push(blank(), heading("About"));
  rows.push(fact("about.build", "build", info.core));
  if (isOwn(state)) return rows;
  if (info.config) rows.push(fact("about.config", "config file", home(info.config, state.home), info.config));
  rows.push(
    fact("about.data", "data folder", home(info.data, state.home), info.data),
    fact("about.socket", "socket", home(info.socket, state.home), info.socket),
  );
  rows.push(fact("about.bypass", "yolo", shown(info.allowBypass)));
  rows.push(fact("about.apiKey", "keep API key", shown(info.keepApiKey)));
  return rows;
}

/** The account, the agent's defaults and remote access: what the core's settings are. */
function coreRows(state: State, info: NonNullable<NonNullable<State["settingsView"]>["info"]>, rows: SettingRow[]) {
  const label = (id?: string) => profileLabel(state.profiles, id ?? "default");
  rows.push(blank(), heading("Account"), ...accountRows(state));
  const d = info.defaults;
  rows.push(blank(), heading("Agent defaults"));
  const model = d.model ?? "the backend's default";
  rows.push(row("agent.model", "model", model, { kind: "picker", panel: "model" }, "enter - pick"));
  const effort = d.effort ?? "default";
  rows.push(row("agent.effort", "effort", effort, { kind: "picker", panel: "model" }, "enter - pick, with the model"));
  rows.push(row("agent.mode", "mode", d.mode ?? "default", { kind: "picker", panel: "mode" }, "enter - pick"));
  rows.push(row("agent.profile", "profile", label(d.profile), { kind: "picker", panel: "profile" }, "enter - pick"));
  const switchOnLimit: SettingAct = {
    kind: "set",
    table: "agent",
    key: "switchOnLimit",
    values: [true, false],
    now: d.switchOnLimit,
  };
  rows.push(row("agent.switchOnLimit", "switch on limit", shown(d.switchOnLimit), switchOnLimit));
  const idle: SettingAct = {
    kind: "set",
    table: "agent",
    key: "idleCompact",
    values: IDLE_COMPACT,
    now: d.idleCompact ?? false,
  };
  const idleText = d.idleCompact ? `from ${tokens(d.idleCompact)}` : "off";
  rows.push(row("agent.idleCompact", "idle compaction", idleText, idle));
  const { moveUp, moveDown } = state.settings.keys;
  const moveHint = `${moveUp[0] ?? ""} and ${moveDown[0] ?? ""} move it`;
  d.switchOrder.forEach((id, i) => {
    rows.push(row(`order.${id}`, i ? "" : "switch order", `${i + 1}  ${label(id)}`, { kind: "order", id }, moveHint));
  });
  // Messages between two sessions before the rest wait for a person (kb/session-message-cap.md).
  const cap = d.messageCap ?? 6;
  const messageCap: SettingAct = { kind: "set", table: "agent", key: "messageCap", values: [6, 12, 24, 3], now: cap };
  rows.push(row("agent.messageCap", "session messages", `${cap}, then held`, messageCap));
  rows.push(...remoteRows(state));
}

const heading = (text: string): SettingRow => ({ line: [{ text, style: { fg: "accent2", bold: true } }] });
const blank = (): SettingRow => ({ line: [] });

function row(id: string, name: string, text: string, act: SettingAct, hint?: string): SettingRow {
  return {
    id,
    act,
    copy: text,
    ...(hint ? { hint } : {}),
    line: [
      { text: `  ${name.padEnd(LABEL - 2)}`, style: { fg: "textDim" } },
      { text, style: { fg: "text" } },
    ],
  };
}

function fact(id: string, name: string, text: string, copy = text): SettingRow {
  return {
    id,
    about: true,
    act: { kind: "copy", text: copy },
    copy,
    line: [
      { text: `  ${name.padEnd(LABEL - 2)}`, style: { fg: "textMute" } },
      { text, style: { fg: "textDim" } },
    ],
  };
}

export function settingsTop(state: State, rows: SettingRow[], height: number): number {
  return Math.max(0, Math.min(state.settingsView!.top, rows.length - height));
}

/** A selected setting is highlighted. A selected fact only gets a mark, since enter copies it and nothing changes. */
export function drawSettings(state: State, grid: Grid, pane: Pane) {
  const rows = settingsRows(state);
  drawRows(state, grid, pane, rows, settingsTop(state, rows, pane.height), state.settingsView?.selected);
}

type Pane = { x: number; y: number; width: number; height: number };

/** A row's field drawn into its line, in the cells its other spans leave, at least a few. */
function withField(state: State, row: SettingRow, cells: number): SettingRow {
  if (!row.field) return row;
  const at = width(row.line.map((s) => s.text).join(""));
  const after = row.field.after ?? [];
  const column = row.field.column;
  const room = Math.max(8, cells - at - width(after.map((s) => s.text).join("")) - (column ? 1 : 0));
  const view = fieldView(row.field.editor, room, state.settings.glyphs.ellipsis);
  const shown = width(view.spans.map((s) => s.text).join(""));
  const gap = column ? [{ text: " ".repeat(Math.max(1, column - shown)) }] : [];
  return { ...row, line: [...row.line, ...view.spans, ...gap, ...after], cursor: at + view.cursor };
}

/** Rows of a settings-like screen from `top`, the selected one highlighted. Its keys are in the footer. */
export function drawRows(state: State, grid: Grid, pane: Pane, rows: SettingRow[], top: number, chosen?: string) {
  rows.slice(top, top + pane.height).forEach((shown, i) => {
    const row = withField(state, shown, pane.width);
    const y = pane.y + i;
    const selected = row.id !== undefined && row.id === chosen;
    if (!selected) {
      grid.line(pane.x, y, row.line, pane.x + pane.width);
      return;
    }
    if (row.cursor !== undefined) grid.cursor = { x: pane.x + row.cursor, y };
    if (row.about) {
      grid.line(pane.x, y, row.line, pane.x + pane.width);
      grid.put(pane.x, y, state.settings.glyphs.prompt, { fg: "accent" });
      return;
    }
    grid.fill(pane.x, y, pane.width, 1, { fg: "onAccent", bg: "accent" });
    const lit = row.line.map((s) => ({ text: s.text, style: { ...s.style, fg: "onAccent", bg: "accent" } }));
    grid.line(pane.x, y, lit, pane.x + pane.width);
  });
}
