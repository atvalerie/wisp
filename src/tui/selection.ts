import { copyRange } from "./copy-marks.ts";
import { copyOut } from "./menu.ts";
import { scroll } from "./navigate.ts";
import { shut } from "./pairings.ts";
import { type Cell, type Effect, openView, type Selection, type State } from "./state.ts";
import { findMessage, promptText } from "./targets.ts";
import { cellWidth, graphemes } from "./text.ts";
import { type Geometry, geometry, transcriptWindow } from "./views/frame.ts";
import type { Row } from "./views/transcript.ts";

/** Whether the transcript is drawn in the pane, so there is text to pick. */
const shown = (state: State, g: Geometry) => !!openView(state) && !shut(state) && !g.side?.full;

/** The transcript cell under the pointer, the column kept inside the pane. */
function cellAt(state: State, g: Geometry, x: number, y: number): Cell {
  const { top } = transcriptWindow(state, g);
  const col = Math.max(0, Math.min(g.pane.width - 1, x - g.pane.x));
  return { row: top + y - g.pane.y, col };
}

/** A left press in the transcript starts a selection. False when the press is elsewhere. */
export function pressTranscript(state: State, x: number, y: number): boolean {
  const g = geometry(state);
  if (!shown(state, g)) return false;
  const { pane } = g;
  if (y < pane.y || y >= pane.y + pane.height || x < pane.x - 1 || x >= pane.x + pane.width) return false;
  const cell = cellAt(state, g, x, y);
  state.selection = { from: cell, to: cell, held: true, moved: false };
  return true;
}

/** The selection's end follows the pointer. Past the pane's top or bottom it scrolls a row and stays at the edge. */
export function dragSelection(state: State, x: number, y: number) {
  const sel = state.selection;
  if (!sel?.held) return;
  const pane = geometry(state).pane;
  if (y < pane.y) scroll(state, -1);
  if (y >= pane.y + pane.height) scroll(state, 1);
  const edge = Math.max(pane.y, Math.min(pane.y + pane.height - 1, y));
  sel.to = cellAt(state, geometry(state), x, edge);
  if (sel.to.row !== sel.from.row || sel.to.col !== sel.from.col) sel.moved = true;
}

/**
 * The release copies what was dragged over and keeps it lit. A press and release on one cell is a
 * click: the selection goes and its cell is returned.
 */
export function releaseSelection(state: State, effects: Effect[]): Cell | undefined {
  const sel = state.selection;
  if (!sel) return undefined;
  sel.held = false;
  if (!sel.moved) {
    state.selection = undefined;
    return sel.from;
  }
  copyOut(state, selectedText(state), effects);
  return undefined;
}

/** The columns picked on a transcript row, end excluded, like a terminal: whole rows between the ends. */
export function selectedCols(sel: Selection, row: number, width: number): { from: number; to: number } | undefined {
  const [a, b] = ordered(sel);
  if (row < a.row || row > b.row) return undefined;
  return { from: row === a.row ? a.col : 0, to: row === b.row ? b.col + 1 : width };
}

/**
 * The picked text as it was written (kb/tui-selection.md): a message or prompt picked whole is its
 * own text, markdown and all. Elsewhere the drawing is left out and wrapped lines are joined again.
 */
export function selectedText(state: State): string {
  const sel = state.selection;
  if (!sel) return "";
  const g = geometry(state);
  const { rows } = transcriptWindow(state, g);
  const [a, b] = ordered(sel);
  let out = "";
  let started = false;
  let flowing = false;
  for (let row = Math.max(0, a.row); row <= b.row && row < rows.length; row++) {
    const whole = wholeItem(state, rows, row, a, b);
    if (whole) {
      out += (started ? "\n" : "") + whole.text;
      started = true;
      flowing = false;
      row = whole.last;
      continue;
    }
    const line = rows[row]!.line;
    const range = copyRange(line);
    const cols = selectedCols(sel, row, g.pane.width)!;
    const text = cells(plainOf(line), Math.max(cols.from, range.from), Math.min(cols.to, range.to)).trimEnd();
    // A row of drawing alone, a rule or a code block's language, is left out.
    if (!text && plainOf(line).trim() && range.to <= range.from) continue;
    const goesOn = flowing && range.join !== undefined && cols.from <= range.from;
    if (goesOn) out += (range.join === "space" && text ? " " : "") + text;
    else out += (started ? "\n" : "") + text;
    started = true;
    flowing = true;
  }
  return out;
}

const plainOf = (line: Row["line"]) => line.map((s) => s.text).join("");

/** What a row belongs to that can be copied whole: a message, or a prompt. */
function itemOf(row: Row | undefined): string | undefined {
  const m = row?.menu;
  if (m?.kind === "message") return `m ${m.id}`;
  if (m?.kind === "prompt") return `p ${m.seq}`;
  return undefined;
}

/**
 * The text of the message or prompt that starts at `row`, when the selection holds all of it, and
 * its last row. Blank rows inside it carry no menu, so they are crossed to find its ends.
 */
function wholeItem(state: State, rows: Row[], row: number, a: Cell, b: Cell) {
  const id = itemOf(rows[row]);
  if (!id) return undefined;
  const blank = (r: number) => !plainOf(rows[r]!.line).trim();
  const same = (r: number) => itemOf(rows[r]) === id;
  // Its first row: back over its own rows and the blank ones inside it.
  let first = row;
  for (let r = row - 1; r >= 0 && (same(r) || blank(r)); r--) if (same(r)) first = r;
  if (first !== row) return undefined;
  let last = row;
  for (let r = row + 1; r < rows.length && (same(r) || blank(r)); r++) if (same(r)) last = r;
  const start = copyRange(rows[first]!.line);
  const end = copyRange(rows[last]!.line);
  const fromTop = a.row < first || (a.row === first && a.col <= start.from);
  const toEnd = b.row > last || (b.row === last && b.col >= end.to - 1);
  if (!fromTop || !toEnd) return undefined;
  const view = openView(state);
  const text = id.startsWith("m ") ? findMessage(view, id.slice(2))?.text : promptText(view, Number(id.slice(2)));
  return text === undefined ? undefined : { text: text.trimEnd(), last };
}

function ordered(sel: Selection): [Cell, Cell] {
  const first = sel.from.row < sel.to.row || (sel.from.row === sel.to.row && sel.from.col <= sel.to.col);
  return first ? [sel.from, sel.to] : [sel.to, sel.from];
}

/** The graphemes of `text` that start in columns `from` to `to`, counted the way the grid places them. */
function cells(text: string, from: number, to: number): string {
  let out = "";
  let col = 0;
  for (const g of graphemes(text)) {
    const w = cellWidth(g);
    if (w === 0) continue;
    if (col >= to) break;
    if (col >= from) out += g === "\t" ? " " : g;
    col += w;
  }
  return out;
}
