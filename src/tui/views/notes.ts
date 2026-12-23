import type { HeldNote } from "../../client/note-sync.ts";
import type { Actor } from "../../protocol.ts";
import type { Action } from "../defaults.ts";
import { layout } from "../editor.ts";
import type { Grid, Line } from "../grid.ts";
import { openView, type State } from "../state.ts";
import { width as textWidth, truncate } from "../text.ts";
import type { Geometry } from "./frame.ts";

type Box = { x: number; y: number; width: number; height: number };

/** Whether the notes pane shows: it is open and so is a session. */
export const notesShown = (state: State) => !!state.notesPane && !!openView(state);

/** The pane's rows between its heading and its hints. */
export function notesBody(g: Geometry): Box | undefined {
  const pane = g.notes;
  if (!pane) return undefined;
  const hints = pane.height >= 4 ? 1 : 0;
  return { x: pane.x, y: pane.y + 1, width: pane.width, height: Math.max(0, pane.height - 1 - hints) };
}

const editing = (state: State): HeldNote | undefined => {
  const id = state.notesPane?.editing;
  return id === undefined ? undefined : openView(state)?.notes?.notes.find((n) => n.id === id);
};

/** The list of notes and the first row shown, keeping the selected one in view. */
export function notesList(state: State, g: Geometry) {
  const body = notesBody(g);
  const pane = state.notesPane;
  if (!body || !pane || editing(state)) return undefined;
  const notes = openView(state)?.notes?.notes ?? [];
  const top = within(pane.top, pane.selected, body.height, notes.length);
  return { body, notes, top };
}

/** The note being edited, wrapped at the pane's width, and the first row shown, keeping the cursor in view. */
export function noteEditor(state: State, g: Geometry) {
  const body = notesBody(g);
  const pane = state.notesPane;
  const note = editing(state);
  if (!body || !pane || !note) return undefined;
  const { rows, row, col } = layout({ text: note.text, cursor: Math.min(pane.cursor, note.text.length) }, body.width);
  return { body, note, rows, row, col, top: within(pane.top, row, body.height, rows.length) };
}

/** `top` moved as little as keeps row `at` among `height` rows shown of `count`. */
function within(top: number, at: number, height: number, count: number): number {
  const most = Math.max(0, count - height);
  const shown = Math.min(Math.max(top, at - height + 1), at);
  return Math.max(0, Math.min(most, shown));
}

/** Who changed a note last, in a word. */
export function actorName(state: State, by: Actor): string {
  if (by.kind !== "user") return by.kind === "agent" ? "agent" : "wisp";
  if (by.name === state.me && !by.device) return "you";
  return by.device?.name ?? by.name;
}

/** A note's first line with text, for its row and its editor's heading. */
function labelOf(note: HeldNote): string {
  return (
    note.text
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l) ?? ""
  );
}

/** As many whole hints as fit in `room`, three spaces apart. */
function hintsFit(state: State, actions: [Action, string][], room: number): string {
  const { keys } = state.settings;
  let text = "";
  for (const [action, what] of actions) {
    const chord = keys[action][0];
    if (!chord) continue;
    const next = text ? `${text}   ${chord} - ${what}` : `${chord} - ${what}`;
    if (textWidth(next) > room) break;
    text = next;
  }
  return text;
}

/** The pane: its divider, a heading with the focus mark, the list or the open note, then its hints. */
export function drawNotes(
  state: State,
  grid: Grid,
  g: Geometry,
  rule: (x: number, y: number, n: number, glyph: string) => void,
) {
  const pane = g.notes;
  const shown = state.notesPane;
  if (!pane || !shown || !pane.height) return;
  const { glyphs } = state.settings;
  if (!pane.full) for (let y = pane.y; y < pane.y + pane.height; y++) rule(pane.rule, y, 1, glyphs.ruleVertical);
  const end = pane.x + pane.width;
  const note = editing(state);
  const book = openView(state)?.notes;
  let x = grid.put(pane.x, pane.y, shown.focus ? glyphs.active : " ", { fg: "accent" }, end);
  x = grid.put(
    x + 1,
    pane.y,
    note ? truncate(labelOf(note) || "Note", pane.width - 12, glyphs.ellipsis) : "Notes",
    {
      fg: "text",
      bold: true,
    },
    end,
  );
  const right: Line = [];
  if (note?.forAgent) right.push({ text: "agent   ", style: { fg: "accent2" } });
  if (note) right.push({ text: actorName(state, note.by), style: { fg: "textMute" } });
  else if (book?.notes.length) right.push({ text: String(book.notes.length), style: { fg: "textMute" } });
  const rightWidth = textWidth(right.map((s) => s.text).join(""));
  if (rightWidth && x + 3 + rightWidth <= end) grid.line(end - rightWidth, pane.y, right, end);
  const body = notesBody(g)!;
  if (note) {
    const win = noteEditor(state, g)!;
    win.rows.slice(win.top, win.top + body.height).forEach((r, i) => {
      grid.put(body.x, body.y + i, r.text, { fg: "text" }, end);
    });
    if (shown.focus && win.row >= win.top && win.row < win.top + body.height) {
      grid.cursor = { x: body.x + win.col, y: body.y + win.row - win.top };
    }
  } else {
    drawList(state, grid, g, body);
  }
  if (pane.height < 4) return;
  const hints: [Action, string][] = !shown.focus
    ? [["paneFocus", "switch"]]
    : note
      ? [
          ["cancel", "back"],
          ["paneFocus", "switch"],
        ]
      : [
          ["newNote", "new"],
          ["send", "open"],
          ["noteForAgent", "agent"],
          ["deleteNote", "delete"],
          ["cancel", "close"],
        ];
  const text = book ? hintsFit(state, hints, pane.width) : "";
  grid.put(pane.x, pane.y + pane.height - 1, book ? text : "loading", { fg: "textMute" }, end);
}

function drawList(state: State, grid: Grid, g: Geometry, body: Box) {
  const win = notesList(state, g);
  const shown = state.notesPane!;
  const { glyphs } = state.settings;
  const end = body.x + body.width;
  if (!win) return;
  if (!win.notes.length) {
    grid.put(body.x + 1, body.y, "No notes", { fg: "textDim" }, end);
    return;
  }
  win.notes.slice(win.top, win.top + body.height).forEach((note, i) => {
    const y = body.y + i;
    const at = win.top + i;
    const selected = at === shown.selected;
    if (selected && shown.confirm === note.id) {
      grid.put(body.x + 1, y, truncate("Delete this note? y/n", body.width - 1, glyphs.ellipsis), { fg: "warn" }, end);
      return;
    }
    const filled = selected && shown.focus;
    const fg = (role: string) => (filled ? "onAccent" : selected ? "accent" : role);
    const bg = filled ? "accent" : undefined;
    const tag = note.forAgent ? "agent" : "";
    const room = body.width - 2 - (tag ? textWidth(tag) + 2 : 0);
    const label = labelOf(note);
    const line: Line = [
      { text: " ", style: { bg } },
      {
        text: truncate(label || "empty", Math.max(1, room), glyphs.ellipsis),
        style: { fg: fg(label ? "text" : "textMute"), bg },
      },
    ];
    const used = textWidth(line.map((s) => s.text).join(""));
    const gap = Math.max(1, body.width - used - textWidth(tag));
    line.push({ text: " ".repeat(gap), style: { bg } });
    if (tag) line.push({ text: tag, style: { fg: fg("accent2"), bg } });
    grid.line(body.x, y, line, end);
  });
}
