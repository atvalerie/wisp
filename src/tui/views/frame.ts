import { homedir } from "node:os";
import type { Transcript, Turn } from "../../client/transcript.ts";
import { responseNamer } from "../accounts.ts";
import { nameOf } from "../cores.ts";
import { type Action, DESCRIPTIONS } from "../defaults.ts";
import { draftRows } from "../drafts.ts";
import { fieldView } from "../field.ts";
import { foldKey } from "../folds.ts";
import { Grid, type Line } from "../grid.ts";
import { drawJoin } from "../join-view.ts";
import { type Box, idColor, placeholder } from "../kitty.ts";
import { lendsPicked } from "../lend-folders.ts";
import { noteHead } from "../note.ts";
import { offerRows } from "../offer.ts";
import { shut } from "../pairings.ts";
import { panelWindow } from "../panel.ts";
import { queueRows } from "../queue.ts";
import { isOwn, ownWorker } from "../reach.ts";
import { dividers } from "../resize.ts";
import { selectedCols } from "../selection.ts";
import { openView, type Selection, type SessionView, type State } from "../state.ts";
import { truncate } from "../text.ts";
import { drawDevices } from "./devices.ts";
import { type LaunchRow, launchRows } from "./launch.ts";
import { drawMenu } from "./menu.ts";
import { drawNotes, notesShown } from "./notes.ts";
import { drawPanel } from "./panel.ts";
import { home } from "./parts.ts";
import { promptBox } from "./prompt.ts";
import { joinRules } from "./rules.ts";
import { drawFooter, footerRows, onScreen } from "./screen.ts";
import { drawRows, drawSettings } from "./settings.ts";
import { paintRows, sideHead, sideHints, sideOf, sideOpen, sideRows, sideSplit } from "./side.ts";
import { sidebarRows, sidebarWindow } from "./sidebar.ts";
import { sidebarFoot } from "./sidebar-foot.ts";
import { statusLine } from "./status.ts";
import { subagentSummary } from "./subagent.ts";
import { type Ctx, type Row, transcriptRows } from "./transcript.ts";

type Rule = (x: number, y: number, n: number, glyph: string) => void;

export const MIN_WIDTH = 24;
export const MIN_HEIGHT = 6;

export type Geometry = {
  /** `list`: the rows its scrolling list has, above the rows pinned at its bottom. */
  sidebar?: { x: number; width: number; height: number; list: number };
  /** The bar under the prompt has nothing to show, so the main area has its row. */
  noBar?: boolean;
  /** The transcript pane, inside its margins. */
  pane: { x: number; y: number; width: number; height: number };
  prompt: { x: number; y: number; width: number; height: number };
  /** Queued prompts, between the transcript and the drafts. */
  queue?: { x: number; y: number; width: number; height: number };
  /** What the others attached are typing, just over the prompt box's rule (kb/drafts.md). */
  drafts?: { x: number; y: number; width: number; height: number };
  status: { x: number; y: number; width: number };
  /** The row of the full-width rule above a full-width status line, when there is one. */
  statusRule?: number;
  /** The first row inside the prompt box, padding included. Its rule is the row above. */
  promptTop: number;
  /** The rule between the prompt box and the status line, when there is room for one. */
  promptRule?: number;
  /** The picker in the status line's place, its rule first. */
  panel?: { x: number; y: number; width: number; height: number };
  /** The side pane beside the transcript, its divider at `rule`. `full`: over the transcript, too narrow for both. */
  side?: { x: number; y: number; width: number; height: number; rule: number; full: boolean };
  /** The notes pane in the side pane's place, which it hides while it shows (kb/tui-notes.md). */
  notes?: { x: number; y: number; width: number; height: number; rule: number; full: boolean };
};

/** The sidebar is never narrower than this, and leaves the main area `MAIN_KEEP` columns. */
export const SIDEBAR_MIN = 16;
export const MAIN_KEEP = 40;

/**
 * The sidebar's width now, 0 when hidden or when the terminal is too narrow for it. A dragged width
 * gives way to a narrow terminal down to `SIDEBAR_MIN`. The `[layout]` one hides instead, as it did.
 */
export function sidebarWidth(state: State): number {
  const { layout } = state.settings;
  const { width } = state.size;
  const dragged = state.sizes.sidebar;
  if (!state.sidebar || (dragged === undefined && layout.sidebarWidth <= 0)) return 0;
  if (dragged === undefined) return width >= layout.sidebarWidth + MAIN_KEEP ? layout.sidebarWidth : 0;
  const most = width - MAIN_KEEP;
  return most < SIDEBAR_MIN ? 0 : Math.max(SIDEBAR_MIN, Math.min(most, dragged));
}

/** The width beside the sidebar, the conversation's and the picker's with their margins. */
export const mainWidth = (state: State) => state.size.width - sidebarWidth(state);

export function geometry(state: State): Geometry {
  const { width, height } = state.size;
  const { layout } = state.settings;
  const side = sidebarWidth(state);
  const mainX = layout.sidebar === "left" ? side : 0;
  const mainW = width - side;
  const panelH = state.panel ? 2 + panelWindow(state).visible : 0;
  const noBar = !panelH && !statusLine(state, width).length;
  const full = side > 0 && layout.statusSpan === "full" && !panelH && !noBar;
  let bottom = full ? height - 2 : height - 1;
  if (panelH) bottom = height - panelH;
  if (noBar) bottom = height;
  const promptH = promptBox(state, mainW - 2).lines.length;
  const queueH = onScreen(state) ? 0 : queueRows(state, mainW - 2).length;
  const draftsH = onScreen(state) ? 0 : draftRows(state, mainW - 2).length;
  const above = queueH + draftsH;
  const { pad, rule } = promptRoom(state, bottom - promptH - 1 - above, !panelH && !full && !noBar);
  const promptY = bottom - rule - pad - promptH;
  const top = promptY - pad;
  const sideH = full ? height - 2 : height;
  const list = sideH - (side ? sidebarFoot(state, side - 3, sideH).length : 0);
  const sidebar = { x: layout.sidebar === "left" ? 0 : width - side, width: side, height: sideH, list };
  const paneH = Math.max(0, top - 1 - above);
  const share = state.sizes.side ?? layout.sidePanePercent / 100;
  const notes = notesShown(state);
  const besideOpen = notes || sideOpen(state);
  const split = besideOpen ? sideSplit(mainW - 2, share) : 0;
  const paneW = split ? mainW - 5 - split : Math.max(1, mainW - 2);
  let beside: Geometry["side"];
  if (split)
    beside = { x: mainX + mainW - 1 - split, y: 0, width: split, height: paneH, rule: mainX + paneW + 2, full: false };
  else if (besideOpen) beside = { x: mainX + 1, y: 0, width: paneW, height: paneH, rule: -1, full: true };
  return {
    sidebar: side ? sidebar : undefined,
    pane: { x: mainX + 1, y: 0, width: paneW, height: paneH },
    side: notes ? undefined : beside,
    notes: notes ? beside : undefined,
    queue: queueH ? { x: mainX + 1, y: top - 1 - above, width: mainW - 2, height: queueH } : undefined,
    drafts: draftsH ? { x: mainX + 1, y: top - 1 - draftsH, width: mainW - 2, height: draftsH } : undefined,
    prompt: { x: mainX + 1, y: promptY, width: mainW - 2, height: promptH },
    promptTop: top,
    promptRule: rule ? bottom - 1 : undefined,
    status: full ? { x: 1, y: height - 1, width: width - 2 } : { x: mainX + 1, y: height - 1, width: mainW - 2 },
    statusRule: full ? height - 2 : undefined,
    panel: panelH ? { x: mainX + 1, y: height - panelH, width: mainW - 2, height: panelH } : undefined,
    ...(noBar ? { noBar } : {}),
  };
}

/** The transcript keeps this many rows before the prompt's padding, then its rule below, give way. */
export const MIN_PANE = 6;

/** Blank rows around the prompt's text and a rule under it, as `[layout]` asks, less on a short terminal. */
function promptRoom(state: State, pane: number, ruleFits: boolean): { pad: number; rule: number } {
  const want = { pad: state.settings.layout.promptPadding, rule: ruleFits && state.settings.layout.promptRule ? 1 : 0 };
  if (pane - 2 * want.pad - want.rule >= MIN_PANE) return want;
  if (pane - want.rule >= MIN_PANE) return { pad: 0, rule: want.rule };
  return { pad: 0, rule: 0 };
}

/** A screen's pane: the whole width and height, less a picker or the footer at the bottom. */
export const helpPane = (state: State, g: Geometry) => ({
  x: 1,
  y: 0,
  width: state.size.width - 2,
  height: Math.max(1, g.panel ? g.panel.y : state.size.height - footerRows(state)),
});

/** Each turn's account label: the profile that finished it, or for a running turn the agent's now. */
function accountOf(state: State, t: Transcript): ((turn: Turn) => string | undefined) | undefined {
  const name = responseNamer(state.profiles, state.settings.layout.accountLabel);
  return name && ((turn) => name(turn.ended ? turn.profile : t.agents[turn.agent]?.profile));
}

/** The transcript rows and the first one shown, following the end unless scrolled away. */
export function transcriptWindow(state: State, g: Geometry): { rows: Row[]; top: number; newBelow: boolean } {
  const view = openView(state);
  if (!view) return { rows: [], top: 0, newBelow: false };
  const rows = transcriptRows(view.transcript, viewCtx(state, view), g.pane.width);
  const bottom = Math.max(0, rows.length - g.pane.height);
  const top = view.scroll.follow ? bottom : Math.min(view.scroll.top, bottom);
  return { rows, top, newBelow: !view.scroll.follow && rows.length > view.scroll.seen && top < bottom };
}

/** The side pane's body below its heading and summary row, and above its hints, with the rows it shows. */
export function sideWindow(state: State, g: Geometry) {
  const view = openView(state);
  const side = sideOf(view);
  if (!side || !g.side || !view?.side) return undefined;
  const hints = g.side.height >= 6 ? 1 : 0;
  const ctx = viewCtx(state, view);
  // Its summary row, when the pane has room for it and something to say about it.
  const summary = g.side.height >= 5 ? subagentSummary(side.sub, ctx, g.side.width) : [];
  const taken = summary.length ? 1 : 0;
  const body = {
    x: g.side.x,
    y: g.side.y + 1 + taken,
    width: g.side.width,
    height: Math.max(0, g.side.height - 1 - taken - hints),
  };
  const rows = sideRows(ctx, side, body.width);
  const scroll = view.side.scroll;
  const bottom = Math.max(0, rows.length - body.height);
  const top = scroll.follow ? bottom : Math.min(scroll.top, bottom);
  return {
    side,
    summary,
    body,
    hints,
    rows,
    top,
    newBelow: !scroll.follow && rows.length > scroll.seen && top < bottom,
  };
}

/** What drawing a session's items needs: the settings, the clock and what is open, folded or marked. */
export function viewCtx(state: State, view: SessionView): Ctx {
  return {
    settings: state.settings,
    me: state.me,
    now: state.now,
    expanded: view.expanded,
    folded: view.folded,
    full: view.full,
    subagentsOpen: view.subagentsOpen ?? state.settings.layout.subagentsOpen,
    graphics: state.graphics,
    marks: view.marks,
    account: accountOf(state, view.transcript),
    speaker: (turn) => view.transcript.speaker(turn),
    side: view.side?.sub,
    ...(view.staging ? { loadingEarlier: true } : {}),
  };
}

/** The whole screen for this state: what the terminal will show, and the images it uses. */
export function frame(state: State): { grid: Grid; images: Box[] } {
  const { width, height } = state.size;
  const grid = new Grid(width, height);
  const images = new Map<number, Box>();
  if (width < MIN_WIDTH || height < MIN_HEIGHT) {
    const { glyphs } = state.settings;
    const text = truncate(`wisp needs ${MIN_WIDTH}${glyphs.times}${MIN_HEIGHT}`, width, glyphs.ellipsis);
    grid.put(0, 0, text, { fg: "textDim" });
    return { grid, images: [] };
  }
  const { glyphs } = state.settings;
  const g = geometry(state);
  const rules = new Set<number>();
  const rule: Rule = (x, y, n, glyph) => {
    grid.put(x, y, glyph.repeat(n), { fg: "border" });
    for (let k = 0; k < n; k++) rules.add(y * width + x + k * Bun.stringWidth(glyph));
  };
  if (g.sidebar && !onScreen(state)) {
    const rows = sidebarRows(state, g.sidebar.width - 3);
    const top = sidebarWindow(state, rows, g.sidebar.list);
    const left = state.settings.layout.sidebar === "left";
    const textX = left ? g.sidebar.x + 1 : g.sidebar.x + 2;
    const end = textX + g.sidebar.width - 3;
    rows.slice(top, top + g.sidebar.list).forEach((r, y) => {
      grid.line(textX, y, r.line, end);
      if (r.cursor !== undefined) grid.cursor = { x: textX + r.cursor, y };
    });
    if (top > 0) grid.put(end - 1, 0, glyphs.moreAbove, { fg: "accent" });
    if (top + g.sidebar.list < rows.length) grid.put(end - 1, g.sidebar.list - 1, glyphs.newBelow, { fg: "accent" });
    sidebarFoot(state, g.sidebar.width - 3, g.sidebar.height).forEach((r, i) => {
      grid.line(textX, g.sidebar!.list + i, r.line, end);
    });
    const ruleX = left ? g.sidebar.x + g.sidebar.width - 1 : g.sidebar.x;
    for (let y = 0; y < g.sidebar.height; y++) rule(ruleX, y, 1, glyphs.ruleVertical);
  }
  if (onScreen(state)) {
    const pane = helpPane(state, g);
    if (state.offers?.length) {
      drawRows(state, grid, pane, offerRows(state), 0, undefined);
    } else if (state.settingsView) {
      drawSettings(state, grid, pane);
    } else if (state.devicesView) {
      drawDevices(state, grid, pane);
    } else if (state.joinView) {
      const notice = state.notice && state.notice.until > state.now ? state.notice : undefined;
      drawJoin(state.joinView, grid, { ...pane, height: pane.height + 1 }, notice);
    } else {
      help(state, grid, pane);
    }
    const joining = !!state.joinView && !state.offers?.length && !state.settingsView && !state.devicesView;
    if (g.panel && !joining) {
      rule(g.panel.x - 1, g.panel.y, g.panel.width + 2, glyphs.rule);
      drawPanel(state, grid, { ...g.panel, y: g.panel.y + 1, height: g.panel.height - 1 });
    } else if (!joining) {
      drawFooter(state, grid, pane);
    }
    joinRules(grid, glyphs, rules);
    drawMenu(state, grid);
    if (state.menu) grid.cursor = null;
    return { grid, images: [] };
  }
  if (!openView(state) || shut(state)) {
    empty(state, grid, g, images);
  } else {
    if (!g.side?.full && !g.notes?.full) {
      const { rows, top } = transcriptWindow(state, g);
      paintRows(grid, rows, top, g.pane, images);
      if (state.selection) lightSelection(state.selection, grid, top, g.pane);
    }
    if (g.side) drawSide(state, grid, g, images, rule);
  }
  const queue = g.queue;
  if (queue) {
    queueRows(state, queue.width).forEach((row, y) => {
      grid.line(queue.x, queue.y + y, row.line, queue.x + queue.width);
    });
  }
  const typing = g.drafts;
  if (typing) {
    draftRows(state, typing.width).forEach((line, y) => {
      grid.line(typing.x, typing.y + y, line, typing.x + typing.width);
    });
  }
  const mainX = g.prompt.x - 1;
  const mainW = g.prompt.width + 2;
  rule(mainX, g.promptTop - 1, mainW, glyphs.rule);
  const below = newBelowAt(state, g);
  if (below) grid.put(below.x, below.y, below.text, { fg: "accent", bold: true });
  if (g.promptRule !== undefined) rule(mainX, g.promptRule, mainW, glyphs.rule);
  const box = promptBox(state, g.prompt.width);
  box.lines.forEach((line, y) => {
    grid.line(g.prompt.x, g.prompt.y + y, line, g.prompt.x + g.prompt.width);
  });
  const inNotes = !!g.notes && !!state.notesPane?.focus;
  if (box.cursor && !onScreen(state) && !state.renaming && !state.newFolder && !state.barFocus && !inNotes) {
    grid.cursor = { x: g.prompt.x + box.cursor.x, y: g.prompt.y + box.cursor.y };
  }
  if (inNotes) grid.cursor = null;
  if (g.notes && openView(state) && !shut(state)) drawNotes(state, grid, g, rule);
  if (g.statusRule !== undefined) rule(0, g.statusRule, width, glyphs.rule);
  if (g.panel) {
    rule(g.panel.x - 1, g.panel.y, g.panel.width + 2, glyphs.rule);
    drawPanel(state, grid, { ...g.panel, y: g.panel.y + 1, height: g.panel.height - 1 });
  } else if (!g.noBar) {
    grid.line(g.status.x, g.status.y, statusLine(state, g.status.width), g.status.x + g.status.width);
  }
  joinRules(grid, glyphs, rules);
  if (state.drag) lightDivider(state, grid, g);
  drawMenu(state, grid);
  if (state.menu) grid.cursor = null;
  return { grid, images: [...images.values()] };
}

/** The divider being dragged, drawn in the accent so it shows it is held. */
function lightDivider(state: State, grid: Grid, g: Geometry) {
  const d = dividers(state, g).find((each) => each.divider === state.drag);
  if (!d) return;
  for (let y = d.y; y < d.y + d.height; y++) grid.fg[y * grid.width + d.x] = "accent";
}

type Rect = { x: number; y: number; width: number; height: number };

/** The picked transcript cells, on the `selection` role. */
function lightSelection(sel: Selection, grid: Grid, top: number, pane: Rect) {
  for (let y = 0; y < pane.height; y++) {
    const cols = selectedCols(sel, top + y, pane.width);
    if (!cols) continue;
    const to = Math.min(cols.to, pane.width);
    for (let x = cols.from; x < to; x++) grid.bg[(pane.y + y) * grid.width + pane.x + x] = "selection";
  }
}

/**
 * Where the transcript says text arrived below while it is scrolled up: in the middle of the rule
 * over the prompt box, where the eye goes to type. A click on it goes to the end (mouse.ts).
 */
export function newBelowAt(state: State, g: Geometry): { x: number; y: number; text: string } | undefined {
  if (!openView(state) || shut(state) || g.side?.full || g.notes?.full) return undefined;
  if (!transcriptWindow(state, g).newBelow) return undefined;
  const text = ` ${state.settings.glyphs.newBelow} new below `;
  const x = g.prompt.x - 1 + Math.max(0, Math.floor((g.prompt.width + 2 - Bun.stringWidth(text)) / 2));
  return { x, y: g.promptTop - 1, text };
}

function newBelowMark(grid: Grid, box: Rect, glyph: string) {
  const text = `${glyph} new below`;
  grid.put(box.x + box.width - Bun.stringWidth(text), box.y + box.height - 1, text, { fg: "accent", bold: true });
}

/** The side pane: its divider, its heading with the focus mark, its stream, then its hints. */
function drawSide(state: State, grid: Grid, g: Geometry, images: Map<number, Box>, rule: Rule) {
  const view = openView(state)!;
  const win = sideWindow(state, g);
  const side = g.side!;
  if (!win || !side.height) return;
  const { glyphs } = state.settings;
  if (!side.full) for (let y = side.y; y < side.y + side.height; y++) rule(side.rule, y, 1, glyphs.ruleVertical);
  const focused = side.full || !!view.side?.focus;
  const ctx = viewCtx(state, view);
  grid.line(side.x, side.y, sideHead(ctx, win.side, side.width, focused), side.x + side.width);
  if (win.summary.length) grid.line(side.x, side.y + 1, win.summary, side.x + side.width);
  paintRows(grid, win.rows, win.top, win.body, images);
  if (win.newBelow) newBelowMark(grid, win.body, glyphs.newBelow);
  if (win.hints) {
    grid.put(side.x, side.y + side.height - 1, sideHints(state, win.side, side.full, side.width), { fg: "textMute" });
  }
}

function empty(state: State, grid: Grid, g: Geometry, images: Map<number, Box>) {
  const { keys, glyphs } = state.settings;
  const name = nameOf(state, state.at);
  const forget = `${keys.forgetCore[0] ?? ""} - forget`;
  const how =
    state.cores.size === 1 ? `${forget} and join another` : `${forget}   ${keys.nextCore[0] ?? ""} - another computer`;
  const mine = !!state.newWorker && ownWorker(state)?.name === state.newWorker;
  let where = home(state.newCwd, mine ? homedir() : state.home);
  if (state.newWorker && !isOwn(state)) where = `${where} on ${state.newWorker}`;
  const lines: Line[] = [];
  let typedAt: number | undefined;
  if (shut(state)) {
    const said = state.connection.state === "removed" ? `${name} removed this device` : `${name} refused this device`;
    lines.push([{ text: said, style: { fg: "error", bold: true } }]);
    // A computer that refused for another reason, such as another key, keeps its warning in full.
    if (state.connection.state === "refused") {
      lines.push([{ text: state.connection.reason ?? "", style: { fg: "textDim" } }]);
    }
    lines.push([{ text: how, style: { fg: "textMute" } }]);
  } else if (state.lending?.broad) {
    lines.push([{ text: "Not shared: open wisp in a project folder.", style: { fg: "warn", bold: true } }]);
    const folder = folderLine(state, g.pane.width);
    lines.push(folder.line);
    typedAt = folder.cursor;
  } else {
    lines.push([{ text: "No session open.", style: { fg: "text", bold: true } }]);
    const pool =
      state.newPool && [...(state.pools ?? []), ...(state.myPools ?? [])].find((p) => p.id === state.newPool);
    const shared = pool ? `, shared with ${pool.name}` : "";
    lines.push([{ text: `${keys.send[0] ?? "enter"} - start one in ${where}${shared}`, style: { fg: "textMute" } }]);
    if (state.placeFocus) {
      const hints = [`${keys.newFolder[0] ?? ""} - new folder`];
      if (!state.onComputer && state.newPool === undefined) {
        const place = { ...(state.newWorker ? { worker: state.newWorker } : {}), cwd: state.newCwd };
        hints.push(`${keys.foldFolder[0] ?? ""} - ${state.folded.has(foldKey(state, place)) ? "open" : "fold"}`);
      }
      if (lendsPicked(state)) hints.push(`${keys.addFolder[0] ?? ""} - add folder`);
      if (lendsPicked(state) && state.newCwd !== state.lending?.root) {
        hints.push(`${keys.removeFolder[0] ?? ""} - remove folder`);
      }
      lines.push([{ text: hints.join("   "), style: { fg: "textMute" } }]);
    }
  }
  // The note at the top, then a blank row, and the lines above centred below it, never overlapped.
  const most = Math.min(6, g.pane.height - lines.length - 1);
  const note = shut(state) ? [] : noteHead(state, g.pane.width - 2, most);
  for (const [i, line] of note.entries()) grid.line(g.pane.x + 1, g.pane.y + i, line, g.pane.x + g.pane.width);
  const below = note.length ? note.length + 1 : 0;
  const rows: LaunchRow[] = shut(state)
    ? lines.map((line) => ({ line }))
    : launchRows(state, g.pane.width, g.pane.height - below, lines);
  const y0 = g.pane.y + Math.max(below, Math.floor((g.pane.height - rows.length) / 2));
  const imageCols = Math.max(0, ...rows.map((r) => r.image?.cols ?? 0));
  rows.forEach(({ line, image }, i) => {
    if (y0 + i >= g.pane.y + g.pane.height) return;
    if (image) {
      images.set(image.id, { id: image.id, path: image.path, cols: image.cols, rows: image.rows, data: image.data });
      const x = g.pane.x + Math.max(0, Math.floor((g.pane.width - imageCols) / 2));
      for (let col = 0; col < image.cols && x + col < g.pane.x + g.pane.width; col++)
        grid.set(x + col, y0 + i, placeholder(image.row, col), 1, idColor(image.id), "none", 0);
      return;
    }
    const text = line.map((s) => s.text).join("");
    const x = g.pane.x + Math.max(0, Math.floor((g.pane.width - Bun.stringWidth(text)) / 2));
    const cut = line.map((s) => ({ ...s, text: truncate(s.text, g.pane.width, glyphs.ellipsis) }));
    grid.line(x, y0 + i, cut, g.pane.x + g.pane.width);
    if (typedAt !== undefined && i === rows.length - 1) grid.cursor = { x: x + typedAt, y: y0 + i };
  });
}

/** The keys overlay in as many columns as fit at 40 cells or more, scrolled by `helpTop`. */
export function helpLayout(state: State, pane: Geometry["pane"]) {
  const entries = Object.entries(state.settings.keys) as [Action, string[]][];
  const fit = Math.ceil(entries.length / Math.max(1, pane.height - 2));
  const columns = Math.max(1, Math.min(Math.floor(pane.width / 40), fit));
  const perColumn = Math.ceil(entries.length / columns);
  const visible = Math.max(1, pane.height - 2);
  const top = Math.max(0, Math.min(state.helpTop, perColumn - visible));
  return { entries, columns, perColumn, visible, top, more: top + visible < perColumn };
}

function help(state: State, grid: Grid, pane: Geometry["pane"]) {
  const { glyphs } = state.settings;
  const { entries, columns, perColumn, visible, top, more } = helpLayout(state, pane);
  grid.put(pane.x, 0, "Keys", { fg: "text", bold: true });
  const colWidth = Math.floor(pane.width / columns);
  const widest = Math.max(...entries.map(([, c]) => Bun.stringWidth(c.join("  "))));
  const chordWidth = Math.min(widest + 3, Math.floor(colWidth * 0.5));
  entries.forEach(([action, chords], i) => {
    const row = (i % perColumn) - top;
    if (row < 0 || row >= visible) return;
    const x = pane.x + Math.floor(i / perColumn) * colWidth;
    grid.put(x, 2 + row, truncate(chords.join("  "), chordWidth - 2, glyphs.ellipsis), { fg: "accent2" });
    const description = truncate(DESCRIPTIONS[action], colWidth - chordWidth - 2, glyphs.ellipsis);
    grid.put(x + chordWidth, 2 + row, description, { fg: "textDim" });
  });
  if (more) {
    const text = `${glyphs.newBelow} more`;
    grid.put(pane.x + pane.width - Bun.stringWidth(text), 0, text, { fg: "accent" });
  }
}

/** The way out of a refused home folder: the key, or the new folder's name as it is typed. */
function folderLine(state: State, width: number): { line: Line; cursor?: number } {
  const typing = state.newFolder?.here ? state.newFolder.editor : undefined;
  if (!typing)
    return {
      line: [{ text: `${state.settings.keys.newFolder[0] ?? ""} - new folder here`, style: { fg: "textMute" } }],
    };
  const lead = `new folder in ${home(state.lending!.root, homedir())}: `;
  const room = Math.max(8, width - Bun.stringWidth(lead) - 1);
  const field = fieldView(typing, room, state.settings.glyphs.ellipsis, { fg: "text", underline: true });
  return {
    line: [{ text: lead, style: { fg: "textMute" } }, ...field.spans],
    cursor: Bun.stringWidth(lead) + field.cursor,
  };
}
