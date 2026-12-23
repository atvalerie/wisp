// Free of Node and Bun: the web client runs it in a browser.
import type { CoreMessage, NoteEdit, NoteId, SessionNote } from "../protocol.ts";
import { applyEdit, diffEdit, transformEdit } from "../wire/note-edit.ts";

/**
 * A note as this client holds it (kb/note-transform.md). `text` has every local edit. `sent` is
 * the edit the core has not confirmed yet, and `base` the text with it and nothing typed since.
 */
export type HeldNote = SessionNote & { sent?: NoteEdit; base: string };

/** A session's notes here, in the order they were made, and the tag this client's edits carry. */
export type NoteBook = { tag: string; notes: HeldNote[] };

/** An edit for the core: `version` is the last one this client applied. */
export type Outgoing = { note: NoteId; version: number; edit: NoteEdit };

export type NotePush = Extract<
  CoreMessage,
  {
    type: "session_notes" | "session_note" | "session_note_edit" | "session_note_agent" | "session_note_deleted";
  }
>;

const PUSHES = new Set<string>([
  "session_notes",
  "session_note",
  "session_note_edit",
  "session_note_agent",
  "session_note_deleted",
]);

export const isNotePush = (push: { type: string }): push is NotePush => PUSHES.has(push.type);

/** A session's book, with a tag of its own for this client's edits. */
export function newBook(tag = crypto.randomUUID().slice(0, 8)): NoteBook {
  return { tag, notes: [] };
}

const held = (note: SessionNote): HeldNote => ({ ...note, base: note.text });

/**
 * Takes in a push about the session's notes. Returns an edit to send now, when the core confirmed
 * this client's last one and more was typed meanwhile, and `applied`, the edit as it changed the
 * text here, so an editor can move its cursor.
 */
export function notePushed(
  book: NoteBook,
  push: NotePush,
): { send?: Outgoing; applied?: { note: NoteId; edit: NoteEdit } } {
  switch (push.type) {
    case "session_notes":
      book.notes = push.notes.map(held);
      return {};
    case "session_note": {
      // One this client holds already: the core's note in place of ours, which fell behind.
      const at = book.notes.findIndex((n) => n.id === push.note.id);
      if (at === -1) book.notes.push(held(push.note));
      else book.notes[at] = held(push.note);
      return {};
    }
    case "session_note_deleted":
      book.notes = book.notes.filter((n) => n.id !== push.note);
      return {};
    case "session_note_agent": {
      const note = book.notes.find((n) => n.id === push.note);
      if (note) Object.assign(note, { forAgent: push.forAgent, by: push.by, updatedAt: push.at });
      return {};
    }
    case "session_note_edit": {
      const note = book.notes.find((n) => n.id === push.note);
      if (!note || push.version <= note.version) return {};
      note.version = push.version;
      note.by = push.by;
      note.updatedAt = push.at;
      if (push.tag === book.tag && note.sent) {
        // Ours, as the core applied it: what was typed since goes next, as one replace.
        note.sent = diffEdit(note.base, note.text);
        note.base = note.text;
        return note.sent ? { send: { note: note.id, version: note.version, edit: note.sent } } : {};
      }
      // The core applied it first, so at the same place its insert goes before ours.
      let theirs = push.edit;
      if (note.sent) {
        const sent = note.sent;
        note.sent = transformEdit(sent, theirs, false);
        theirs = transformEdit(theirs, sent, true);
      }
      const typed = diffEdit(note.base, note.text);
      note.base = applyEdit(note.base, theirs);
      if (typed) theirs = transformEdit(theirs, typed, true);
      note.text = applyEdit(note.text, theirs);
      return { applied: { note: note.id, edit: theirs } };
    }
  }
}

/** An edit typed here, applied at once. Returns what to send now: nothing while an earlier one is unconfirmed. */
export function editHere(note: HeldNote, edit: NoteEdit): Outgoing | undefined {
  note.text = applyEdit(note.text, edit);
  if (note.sent) return undefined;
  note.sent = edit;
  note.base = note.text;
  return { note: note.id, version: note.version, edit };
}

/** The core refused an edit: the note waits for nothing. The next push or reset puts it right. */
export function editRefused(note: HeldNote): void {
  note.sent = undefined;
  note.base = note.text;
}
