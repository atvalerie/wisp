import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { replaceFile } from "../durable.ts";
import {
  type Actor,
  type AgentId,
  type CoreMessage,
  type NoteEdit,
  type NoteId,
  type Result,
  SESSION_NOTE_MAX,
  type SessionId,
  type SessionNote,
} from "../protocol.ts";
import { applyEdit, cleanNoteText, editFits, transformEdit } from "../wire/note-edit.ts";
import { WispError } from "./session.ts";

/** Edits kept per note, so an edit made against an older version can still be moved past the newer ones. */
export const EDITS_KEPT = 200;
/** Most notes a session holds. */
export const NOTES_MAX = 100;
/** How long a change waits before the file is written, so typing does not write on every key. */
const SAVE_MS = 1000;

type Live = SessionNote & { history: NoteEdit[] };
type Kept = { notes: SessionNote[]; given: Record<AgentId, Record<NoteId, number>> };

export function notesPath(data: string, id: SessionId): string {
  return join(data, "sessions", `${id}.notes.json`);
}

function read(path: string): Kept {
  if (!existsSync(path)) return { notes: [], given: {} };
  try {
    const kept = JSON.parse(readFileSync(path, "utf8")) as Partial<Kept>;
    return { notes: Array.isArray(kept.notes) ? kept.notes : [], given: kept.given ?? {} };
  } catch {
    return { notes: [], given: {} };
  }
}

/**
 * A session's shared notes, kept beside its log (kb/session-notes.md). Every change is pushed to
 * whoever is attached, and an edit is a replace moved past those made since its version.
 */
export class SessionNotes {
  private readonly notes = new Map<NoteId, Live>();
  /** The version of each note each agent was last given (kb/notes-to-agent.md). */
  private readonly given: Record<AgentId, Record<NoteId, number>>;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;

  constructor(
    private readonly path: string,
    private readonly session: SessionId,
    private readonly push: (message: CoreMessage) => void,
  ) {
    const kept = read(path);
    for (const note of kept.notes) this.notes.set(note.id, { ...note, history: [] });
    this.given = kept.given;
  }

  list(): SessionNote[] {
    return [...this.notes.values()].map(shown);
  }

  create(by: Actor, text: unknown, forAgent: unknown): SessionNote {
    need(text === undefined || typeof text === "string", "text must be a string");
    need(forAgent === undefined || typeof forAgent === "boolean", "forAgent is on or off");
    if (this.notes.size >= NOTES_MAX) throw new WispError("too_large", `a session holds at most ${NOTES_MAX} notes`);
    let id = crypto.randomUUID().slice(0, 8);
    while (this.notes.has(id)) id = crypto.randomUUID().slice(0, 8);
    const note: Live = {
      id,
      text: cleanNoteText(text ?? "").slice(0, SESSION_NOTE_MAX),
      version: 0,
      forAgent: forAgent === true,
      updatedAt: Date.now(),
      by,
      history: [],
    };
    this.notes.set(id, note);
    this.changed();
    this.push({ type: "session_note", session: this.session, note: shown(note) });
    return shown(note);
  }

  /** Applies one replace made against `version`, moved past the edits applied since (kb/note-transform.md). */
  edit(by: Actor, id: unknown, version: unknown, edit: unknown, tag: unknown): Result {
    const note = this.find(id);
    need(typeof tag === "string" && tag.length <= 64, "tag must be a short string");
    need(typeof version === "number" && Number.isInteger(version), "version must be a whole number");
    need(version >= 0 && version <= note.version, `version must be 0..${note.version}`);
    const e = edit as NoteEdit;
    need(!!e && typeof e === "object" && editFits(e, Number.MAX_SAFE_INTEGER), "edit is at, remove and insert");
    const since = note.version - version;
    if (since > note.history.length) return { type: "session_note_behind", note: shown(note) };
    let moved: NoteEdit = { at: e.at, remove: e.remove, insert: cleanNoteText(e.insert) };
    for (const applied of note.history.slice(note.history.length - since)) {
      moved = transformEdit(moved, applied, false);
    }
    need(editFits(moved, note.text.length), "edit is outside the note");
    const text = applyEdit(note.text, moved);
    // Too long: the sender gets the note as it is, and drops its own edits.
    if (text.length > SESSION_NOTE_MAX && text.length > note.text.length) {
      return { type: "session_note_behind", note: shown(note) };
    }
    note.text = text;
    note.version++;
    note.updatedAt = Date.now();
    note.by = by;
    note.history.push(moved);
    if (note.history.length > EDITS_KEPT) note.history.shift();
    this.changed();
    this.push({
      type: "session_note_edit",
      session: this.session,
      note: note.id,
      version: note.version,
      edit: moved,
      by,
      at: note.updatedAt,
      tag,
    });
    return { type: "session_note_edited", version: note.version };
  }

  remove(by: Actor, id: unknown): void {
    const note = this.find(id);
    this.notes.delete(note.id);
    for (const given of Object.values(this.given)) delete given[note.id];
    this.changed();
    this.push({ type: "session_note_deleted", session: this.session, note: note.id, by });
  }

  setForAgent(by: Actor, id: unknown, forAgent: unknown): void {
    const note = this.find(id);
    need(typeof forAgent === "boolean", "forAgent is on or off");
    if (note.forAgent === forAgent) return;
    note.forAgent = forAgent;
    note.updatedAt = Date.now();
    note.by = by;
    this.changed();
    this.push({ type: "session_note_agent", session: this.session, note: note.id, forAgent, by, at: note.updatedAt });
  }

  /** The notes for the agents that `agent` has not been given as they are now, marked given. */
  takeForAgent(agent: AgentId): SessionNote[] {
    this.given[agent] ??= {};
    const given = this.given[agent];
    const fresh = [...this.notes.values()].filter((n) => n.forAgent && given[n.id] !== n.version);
    for (const note of fresh) given[note.id] = note.version;
    if (fresh.length) this.changed();
    return fresh.filter((n) => n.text.trim()).map(shown);
  }

  /** Writes what changed now and stops writing: the session is closing. */
  close(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
      this.save();
    }
    this.closed = true;
  }

  private find(id: unknown): Live {
    const note = typeof id === "string" ? this.notes.get(id) : undefined;
    if (!note) throw new WispError("bad_request", `no note ${String(id).slice(0, 40)}`);
    return note;
  }

  private changed(): void {
    if (this.closed || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.save();
    }, SAVE_MS);
    this.timer.unref?.();
  }

  private save(): void {
    const kept: Kept = { notes: this.list(), given: this.given };
    replaceFile(this.path, JSON.stringify(kept));
  }
}

function shown(note: Live): SessionNote {
  const { history: _, ...rest } = note;
  return rest;
}

function need(condition: boolean, message: string): asserts condition {
  if (!condition) throw new WispError("bad_request", message);
}

/** The notes as the agent reads them before a prompt: one block, each note whole. */
export function notesBlock(notes: SessionNote[]): string {
  const each = notes.map((n) => `<note id="${n.id}">\n${n.text}\n</note>`);
  const head = "Notes the people in this session keep for you, new or changed since you last read them.";
  return `<session-notes>\n${head}\n${each.join("\n")}\n</session-notes>\n\n`;
}
