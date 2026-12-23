// The owner's note to guests. A guest reads it at the top of a new session and in full with /note.
// At the computer that runs the agents, /note and the devices screen write it in the prompt box.
import type { Connection } from "../client/connection.ts";
import type { GuestNote } from "../protocol.ts";
import { nameOf } from "./cores.ts";
import { openDevices } from "./devices.ts";
import * as ed from "./editor.ts";
import type { Line } from "./grid.ts";
import { wrap } from "./inline.ts";
import { chord, type Key } from "./keys.ts";
import { isOwn } from "./reach.ts";
import { type Effect, notice, type State } from "./state.ts";
import { truncate, width } from "./text.ts";
import { geometry, mainWidth } from "./views/frame.ts";

export type NoteEffect = Extract<Effect, { kind: "note" }>;

const firstLine = (text: string) => text.split("\n")[0] ?? "";
const READ = "/note - read";

/**
 * A guest's note from the welcome or a push. A note not seen before is said in one line: in a
 * notice over an open session, else at the top of the empty pane.
 */
export function noteArrived(state: State, note: GuestNote | undefined) {
  const before = state.note?.version;
  state.note = note;
  if (note && note.version !== before && state.open !== undefined) sayNote(state);
}

function sayNote(state: State) {
  const note = state.note!;
  const text = `note from ${nameOf(state, state.at)}   ${firstLine(note.text)}`;
  // The status line holds the notice and its detail: past that it is cut.
  const room = geometry(state).status.width - width(READ) - 4;
  const cut = note.text.includes("\n") || width(text) > room;
  notice(state, text, "accent2", 12_000, cut ? READ : undefined);
}

/** The note's lines, `room` cells wide: its own line breaks kept, long words broken. */
function wrapped(text: string, room: number, first: Line, rest: Line): Line[] {
  return text.split("\n").flatMap((para, i) => {
    const lead = i === 0 ? first : rest;
    if (!para) return [lead];
    return wrap([{ text: para, style: { fg: "text" } }], room, lead, rest);
  });
}

/**
 * The note for the top of a new session, word-wrapped under its `note from` head, at most `most`
 * lines. Only a note that does not fit ends in an ellipsis and `/note - read`.
 */
export function noteHead(state: State, room: number, most: number): Line[] {
  const note = state.note;
  if (!note || !isOwn(state) || most < 1) return [];
  const head = `note from ${nameOf(state, state.at)}   `;
  const indent: Line = [{ text: " ".repeat(Math.min(width(head), Math.floor(room / 2))) }];
  const lines = wrapped(note.text, room, [{ text: head, style: { fg: "accent2" } }], indent);
  if (lines.length <= most) return lines;
  const kept = lines.slice(0, most);
  // Each line starts with the head or the indent, as `wrap` was given them.
  const [lead, ...rest] = kept[most - 1]!;
  const hint = `   ${READ}`;
  const body = rest.map((s) => s.text).join("");
  const fits = Math.max(1, room - width(lead?.text ?? "") - width(hint) - 1);
  const text = `${truncate(body, fits, "").trimEnd()}${state.settings.glyphs.ellipsis}`;
  kept[most - 1] = [lead!, { text, style: { fg: "text" } }, { text: hint, style: { fg: "textMute" } }];
  return kept;
}

/** The note as the /note panel shows it, wrapped to the panel's width now. */
export function noteRows(state: State): { id: string; label: string }[] {
  const room = Math.max(10, mainWidth(state) - 2 - Math.max(width(state.settings.glyphs.current), 1) - 2);
  return wrapped(state.note?.text ?? "", room, [], []).map((line, i) => ({
    id: String(i),
    label: line.map((s) => s.text).join(""),
  }));
}

/** /note: a guest reads the note, and the computer that runs the agents opens its row on /devices. */
export function noteAction(state: State, effects: Effect[]): boolean {
  if (state.local) {
    openDevices(state, effects);
    state.devicesView!.selected = "guestNote";
  } else if (state.note) openNote(state);
  else notice(state, "no note", "textDim");
  return true;
}

function openNote(state: State) {
  state.panel = {
    kind: "note",
    title: `note from ${nameOf(state, state.at)}`,
    rows: noteRows(state),
    selected: 0,
    top: 0,
    saved: state.editor,
  };
  state.editor = ed.emptyEditor();
  if (state.notice?.text.startsWith("note from ")) state.notice = undefined;
}

/** Writes a note in the prompt box: every guest's without `device`. The prompt comes back after. */
export function startNoteEdit(state: State, effects: Effect[], device?: { id: string; name: string }) {
  state.noteEdit = { ...(device ? { device: device.id, name: device.name } : {}), saved: state.editor };
  state.devicesView = undefined;
  const text = device ? state.notes?.devices[device.id] : state.notes?.general;
  state.editor = { text: text ?? "", cursor: (text ?? "").length };
  if (!state.notes) effects.push({ kind: "note" });
}

/** Keys while a note is written. False leaves the key to the prompt's own editing. */
export function noteEditKey(state: State, key: Key, effects: Effect[]): boolean {
  const edit = state.noteEdit!;
  const actions = state.settings.bindings.get(chord(key)) ?? [];
  if (actions.includes("saveNote")) {
    effects.push({ kind: "note", text: state.editor.text, ...(edit.device ? { device: edit.device } : {}) });
  } else if (actions.includes("cancel")) {
    // escape leaves the note as it was
  } else if (actions.includes("send")) {
    state.editor = ed.insert(state.editor, "\n");
    return true;
  } else {
    return false;
  }
  state.editor = edit.saved;
  state.noteEdit = undefined;
  openDevices(state, effects);
  if (!edit.device) state.devicesView!.selected = "guestNote";
  return true;
}

/** The line over the prompt box while a note is written. */
export function noteEditHead(state: State): Line {
  const { keys } = state.settings;
  const name = state.noteEdit?.name;
  return [
    { text: name ? `Note for ${name}` : "Note for every guest", style: { fg: "accent2", bold: true } },
    { text: `   ${keys.saveNote[0] ?? ""} - save   ${keys.cancel[0] ?? ""} - cancel`, style: { fg: "textMute" } },
  ];
}

/** Saves a note, or only lists them, and keeps the list for the devices screen and the editor. */
export async function noteRequest(state: State, c: Connection, effect: NoteEffect) {
  try {
    if (effect.text !== undefined) {
      await c.request({ type: "set_note", text: effect.text, ...(effect.device ? { device: effect.device } : {}) });
      notice(state, effect.text.trim() ? "note saved" : "note removed", "textDim");
    }
    const listed = await c.request({ type: "list_notes" });
    const first = !state.notes;
    state.notes = listed;
    const edit = state.noteEdit;
    if (first && edit && !state.editor.text) {
      const text = (edit.device ? listed.devices[edit.device] : listed.general) ?? "";
      state.editor = { text, cursor: text.length };
    }
  } catch (error) {
    notice(state, (error as Error).message, "warn", 8000);
  }
}
