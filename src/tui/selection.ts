import { copyOut } from "./menu.ts";
import { scroll } from "./navigate.ts";
import { shut } from "./pairings.ts";
import { type Cell, type Effect, openView, type Selection, type State } from "./state.ts";
import { cellWidth, graphemes } from "./text.ts";
import { type Geometry, geometry, transcriptWindow } from "./views/frame.ts";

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

/** The picked text, a line per row with its trailing spaces cut. */
export function selectedText(state: State): string {
  const sel = state.selection;
  if (!sel) return "";
  const g = geometry(state);
  const { rows } = transcriptWindow(state, g);
  const [a, b] = ordered(sel);
  const lines: string[] = [];
  for (let row = Math.max(0, a.row); row <= b.row && row < rows.length; row++) {
    const cols = selectedCols(sel, row, g.pane.width)!;
    const text = rows[row]!.line.map((s) => s.text).join("");
    lines.push(cells(text, cols.from, cols.to).trimEnd());
  }
  return lines.join("\n");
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
