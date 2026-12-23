// The session's shared notes in a sheet, each a text box edited live with everyone attached
// (kb/session-notes.md). Typing changes the box at once. Other people's edits land in place.
import { editHere, editRefused } from "../client/note-sync.ts";
import { type RequestBody, SESSION_NOTE_MAX } from "../protocol.ts";
import { cleanNoteText, diffEdit, movePosition } from "../wire/note-edit.ts";
import { type Child, h } from "./dom.ts";
import { notice, type WebState } from "./state.ts";

type Ask = (body: RequestBody) => Promise<unknown>;

/** What redraws the sheet: which notes there are and their switches, never their text, so a box keeps focus. */
export function notesKey(state: WebState): string {
  const notes = state.open ? (state.views.get(state.open)?.notes?.notes ?? []) : [];
  return JSON.stringify([state.open, notes.map((n) => [n.id, n.forAgent]), state.noteDeleting]);
}

export function notesEls(state: WebState): Child[] {
  const book = state.open ? state.views.get(state.open)?.notes : undefined;
  if (!book) return [h("p", { class: "c-textMute notes-empty", text: "loading" })];
  return [
    ...book.notes.map((note) =>
      h(
        "div",
        { class: "note-card" },
        h("textarea", {
          class: "note-text",
          rows: "4",
          "data-note-text": note.id,
          "aria-label": "note",
          value: note.text,
        }),
        h(
          "div",
          { class: "note-tools" },
          h("button", {
            class: "quiet",
            "data-note-agent": note.id,
            "aria-pressed": note.forAgent ? "true" : "false",
            text: note.forAgent ? "for the agent" : "just for us",
          }),
          state.noteDeleting === note.id
            ? h("button", { class: "quiet c-error", "data-note-delete": note.id, text: "delete?" })
            : h("button", { class: "quiet", "data-note-delete": note.id, text: "delete" }),
        ),
      ),
    ),
    !book.notes.length && h("p", { class: "c-textMute notes-empty", text: "No notes" }),
    h("button", { class: "quiet notes-new", "data-note-new": "1", text: "New note" }),
  ];
}

/** Brings each box to its note's text, keeping the caret on the text it was at. */
export function syncNoteBoxes(state: WebState) {
  const notes = state.open ? state.views.get(state.open)?.notes?.notes : undefined;
  for (const box of document.querySelectorAll<HTMLTextAreaElement>("textarea[data-note-text]")) {
    const note = notes?.find((n) => n.id === box.dataset.noteText);
    if (!note || box.value === note.text) continue;
    const change = diffEdit(box.value, note.text);
    const focused = document.activeElement === box;
    const [start, end] = [box.selectionStart, box.selectionEnd];
    box.value = note.text;
    if (focused && change) box.setSelectionRange(movePosition(start, change), movePosition(end, change));
  }
}

/** A box typed in: its new text as one replace, applied at once and sent. */
export function noteTyped(state: WebState, box: HTMLTextAreaElement, ask: Ask) {
  const session = state.open;
  const book = session ? state.views.get(session)?.notes : undefined;
  const note = book?.notes.find((n) => n.id === box.dataset.noteText);
  if (!session || !book || !note) return;
  const text = cleanNoteText(box.value);
  if (text.length > SESSION_NOTE_MAX && text.length > note.text.length) {
    box.value = note.text;
    notice(state, "note's full", "warn");
    return;
  }
  if (text !== box.value) box.value = text;
  const edit = diffEdit(note.text, text);
  const out = edit && editHere(note, edit);
  if (!out) return;
  ask({ type: "edit_session_note", session, ...out, tag: book.tag }).catch(() => editRefused(note));
}

/** The sheet's buttons: a new note, the agent's switch, and delete after a second tap. */
export function noteAction(state: WebState, el: HTMLElement, ask: Ask): void {
  const session = state.open;
  if (!session) return;
  if (el.dataset.noteNew) {
    void ask({ type: "create_session_note", session });
    return;
  }
  const id = el.dataset.noteAgent ?? el.dataset.noteDelete;
  const note = state.views.get(session)?.notes?.notes.find((n) => n.id === id);
  if (!note) return;
  if (el.dataset.noteAgent) {
    void ask({ type: "set_session_note_agent", session, note: note.id, forAgent: !note.forAgent });
  } else if (state.noteDeleting === note.id) {
    state.noteDeleting = undefined;
    void ask({ type: "delete_session_note", session, note: note.id });
  } else {
    state.noteDeleting = note.id;
  }
}
