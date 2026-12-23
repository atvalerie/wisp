// The session's shared notes in a pane beside the transcript (kb/tui-notes.md).
import type { Connection } from "../client/connection.ts";
import { editHere, editRefused, type HeldNote, type NotePush, newBook, notePushed } from "../client/note-sync.ts";
import { SESSION_NOTE_MAX, type SessionId } from "../protocol.ts";
import { cleanNoteText, diffEdit, movePosition } from "../wire/note-edit.ts";
import type { Action } from "./defaults.ts";
import * as ed from "./editor.ts";
import { chord, type Key } from "./keys.ts";
import { type Effect, notice, openView, type State, viewOf } from "./state.ts";
import type { NoteRequest } from "./types.ts";
import { geometry } from "./views/frame.ts";
import { noteEditor, notesBody, notesList } from "./views/notes.ts";

/** The note open in the pane's editor, in the open session. */
export function editingNote(state: State): HeldNote | undefined {
  const id = state.notesPane?.editing;
  return id === undefined ? undefined : openView(state)?.notes?.notes.find((n) => n.id === id);
}

export function toggleNotes(state: State) {
  if (state.notesPane) {
    state.notesPane = undefined;
    return;
  }
  if (state.open === undefined) {
    notice(state, "no session open");
    return;
  }
  state.notesPane = { focus: true, selected: 0, cursor: 0, top: 0 };
}

/**
 * A push about a session's notes, taken in. An editor open on a note keeps its cursor where the
 * text it was at moved. Returns the edit to send now, when the core confirmed this client's last.
 */
export function notesArrived(state: State, session: SessionId, push: NotePush): NoteRequest | undefined {
  const view = viewOf(state, session);
  view.notes ??= newBook();
  const { send, applied } = notePushed(view.notes, push);
  const pane = state.notesPane;
  if (pane && state.open === session) {
    const note = editingNote(state);
    if (pane.editing !== undefined && !note) pane.editing = undefined;
    if (note && applied?.note === note.id) pane.cursor = movePosition(pane.cursor, applied.edit);
    if (note) pane.cursor = Math.min(pane.cursor, note.text.length);
    pane.selected = Math.max(0, Math.min(pane.selected, view.notes.notes.length - 1));
    if (pane.confirm && !view.notes.notes.some((n) => n.id === pane.confirm)) pane.confirm = undefined;
  }
  return send && { type: "edit_session_note", session, ...send, tag: view.notes.tag };
}

/** Sends a request of the pane. A note made here opens in the editor. */
export async function sessionNoteRequest(state: State, c: Connection, request: NoteRequest) {
  try {
    const result = await c.request(request);
    const pane = state.notesPane;
    if (result.type === "session_note" && pane && state.open === request.session) {
      const notes = openView(state)?.notes?.notes ?? [];
      pane.editing = result.note.id;
      pane.cursor = result.note.text.length;
      pane.top = 0;
      pane.focus = true;
      pane.selected = Math.max(
        0,
        notes.findIndex((n) => n.id === result.note.id),
      );
    }
  } catch (error) {
    if (request.type === "edit_session_note") {
      const note = state.views.get(request.session)?.notes?.notes.find((n) => n.id === request.note);
      if (note) editRefused(note);
    }
    notice(state, (error as Error).message, "warn", 6000);
  }
}

/** The pane's focus key while it shows without focus: it takes the keys back. */
export function notesFocusKey(state: State, key: Key): boolean {
  const pane = state.notesPane;
  if (!pane || pane.focus || !openView(state)) return false;
  const actions = state.settings.bindings.get(chord(key)) ?? [];
  if (!actions.includes("paneFocus")) return false;
  pane.focus = true;
  return true;
}

/** Keys while the pane has focus. False leaves a key to the rest of the screen. */
export function notesKey(state: State, key: Key, effects: Effect[]): boolean {
  const pane = state.notesPane;
  const view = openView(state);
  if (!pane?.focus || !view || state.open === undefined) return false;
  const actions = state.settings.bindings.get(chord(key)) ?? [];
  const has = (...names: Action[]) => names.some((a) => actions.includes(a));
  if (has("paneFocus")) {
    pane.focus = false;
    return true;
  }
  // A letter is the note's or the list's, even one bound elsewhere, such as `?`.
  if (!typedText(key) && has("notes", "quit", "quitIfEmpty", "suspend", "help")) return false;
  const note = editingNote(state);
  if (note) return editKey(state, note, key, has, effects);
  return listKey(state, state.open, key, has, effects);
}

const typedText = (key: Key) => (key.text && !key.ctrl && !key.alt && !key.super ? key.text : undefined);

function listKey(
  state: State,
  session: SessionId,
  key: Key,
  has: (...names: Action[]) => boolean,
  effects: Effect[],
): boolean {
  const pane = state.notesPane!;
  const notes = openView(state)?.notes?.notes ?? [];
  const picked = notes[pane.selected];
  if (pane.confirm) {
    const yes = (key.text ?? key.name) === "y" && !key.ctrl && !key.alt;
    if (yes)
      effects.push({ kind: "sessionNote", request: { type: "delete_session_note", session, note: pane.confirm } });
    pane.confirm = undefined;
    return true;
  }
  if (has("cancel")) {
    state.notesPane = undefined;
  } else if (has("up", "down")) {
    const by = has("up") ? -1 : 1;
    pane.selected = Math.max(0, Math.min(notes.length - 1, pane.selected + by));
    keepSelected(state);
  } else if (has("send")) {
    if (picked) openNote(state, picked);
  } else if (has("newNote")) {
    effects.push({ kind: "sessionNote", request: { type: "create_session_note", session } });
  } else if (has("deleteNote")) {
    if (picked) pane.confirm = picked.id;
  } else if (has("noteForAgent")) {
    if (picked) {
      const request = { type: "set_session_note_agent", session, note: picked.id, forAgent: !picked.forAgent } as const;
      effects.push({ kind: "sessionNote", request });
    }
  } else if (!typedText(key)) {
    return false;
  }
  return true;
}

function openNote(state: State, note: HeldNote) {
  const pane = state.notesPane!;
  pane.editing = note.id;
  pane.cursor = note.text.length;
  pane.top = 0;
  keepCursor(state);
}

const MOVES: Partial<Record<Action, (e: ed.Editor) => ed.Editor>> = {
  left: ed.left,
  right: ed.right,
  wordLeft: ed.wordLeft,
  wordRight: ed.wordRight,
  lineStart: ed.lineStart,
  lineEnd: ed.lineEnd,
  backspace: ed.backspace,
  deleteChar: ed.del,
  deleteWordBack: ed.deleteWordBack,
  deleteToStart: ed.deleteToStart,
  deleteToEnd: ed.deleteToEnd,
};

function editKey(
  state: State,
  note: HeldNote,
  key: Key,
  has: (...names: Action[]) => boolean,
  effects: Effect[],
): boolean {
  const pane = state.notesPane!;
  const now: ed.Editor = { text: note.text, cursor: pane.cursor };
  if (has("cancel")) {
    pane.editing = undefined;
    return true;
  }
  let next: ed.Editor | undefined;
  if (has("send", "newline")) {
    next = ed.insert(now, "\n");
  } else if (has("up", "down")) {
    const width = notesBody(geometry(state))?.width ?? 1;
    next = ed.vertical(now, width, has("up") ? -1 : 1) ?? (has("up") ? ed.lineStart(now) : ed.lineEnd(now));
  } else {
    const move = (Object.keys(MOVES) as Action[]).find((a) => has(a));
    const text = typedText(key);
    if (move) next = MOVES[move]!(now);
    else if (text) next = ed.insert(now, cleanNoteText(text));
    else return false;
  }
  changeNote(state, note, next, effects);
  return true;
}

/** Text pasted into the note being edited. False when no note has the keys. */
export function notesPaste(state: State, text: string, effects: Effect[]): boolean {
  const note = state.notesPane?.focus ? editingNote(state) : undefined;
  if (!note) return false;
  changeNote(
    state,
    note,
    ed.insert({ text: note.text, cursor: state.notesPane!.cursor }, cleanNoteText(text)),
    effects,
  );
  return true;
}

/** The editor's new text, as one replace applied here at once and sent to the core. */
function changeNote(state: State, note: HeldNote, next: ed.Editor, effects: Effect[]) {
  const pane = state.notesPane!;
  const edit = diffEdit(note.text, next.text);
  if (edit && next.text.length > SESSION_NOTE_MAX && next.text.length > note.text.length) {
    notice(state, "note's full", "warn");
    return;
  }
  pane.cursor = next.cursor;
  const book = openView(state)?.notes;
  const out = edit && book ? editHere(note, edit) : undefined;
  if (out && book && state.open !== undefined) {
    effects.push({
      kind: "sessionNote",
      request: { type: "edit_session_note", session: state.open, ...out, tag: book.tag },
    });
  }
  keepCursor(state);
}

/** Scrolls the editor so its cursor shows. */
function keepCursor(state: State) {
  const win = noteEditor(state, geometry(state));
  if (win && state.notesPane) state.notesPane.top = win.top;
}

function keepSelected(state: State) {
  const win = notesList(state, geometry(state));
  if (win && state.notesPane) state.notesPane.top = win.top;
}

/** A click in the pane gives it focus, and on a note opens it. */
export function notesClick(state: State, y: number) {
  const pane = state.notesPane;
  if (!pane) return;
  pane.focus = true;
  const g = geometry(state);
  const list = pane.editing === undefined ? notesList(state, g) : undefined;
  if (!list) return;
  const at = list.top + y - list.body.y;
  const note = y >= list.body.y && y < list.body.y + list.body.height ? list.notes[at] : undefined;
  if (!note) return;
  pane.selected = at;
  pane.confirm = undefined;
  openNote(state, note);
}
