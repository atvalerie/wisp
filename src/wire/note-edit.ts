// How a session note's edits apply and pass each other (kb/note-transform.md). Core and clients
// run the same code, so both ends of an edit agree on the text.
import type { NoteEdit } from "../protocol.ts";

/** Control characters out of typed or pasted note text, line breaks and tabs kept. */
export function cleanNoteText(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/[^\P{Cc}\n\t]|[\u2028\u2029]/gu, "");
}

/** Whether `edit` is a replace that fits a text `length` long. */
export function editFits(edit: NoteEdit, length: number): boolean {
  const whole = (n: unknown) => typeof n === "number" && Number.isInteger(n) && n >= 0;
  return whole(edit.at) && whole(edit.remove) && typeof edit.insert === "string" && edit.at + edit.remove <= length;
}

export function applyEdit(text: string, edit: NoteEdit): string {
  return text.slice(0, edit.at) + edit.insert + text.slice(edit.at + edit.remove);
}

/**
 * `a` moved past `b`, both made against the same text: what `a` becomes once `b` is applied.
 * Edits whose ranges overlap, or start at the same place, merge into one replace of both ranges
 * that keeps both inserts, in the order of where they start. At the same start, `a` goes first
 * when `aFirst`. Then `transformEdit(b, a, !aFirst)` leads to the same text.
 */
export function transformEdit(a: NoteEdit, b: NoteEdit, aFirst: boolean): NoteEdit {
  const aEnd = a.at + a.remove;
  const bEnd = b.at + b.remove;
  const shift = b.insert.length - b.remove;
  if (a.at < b.at && aEnd <= b.at) return a;
  if (b.at < a.at && bEnd <= a.at) return { ...a, at: a.at + shift };
  const from = Math.min(a.at, b.at);
  const to = Math.max(aEnd, bEnd);
  const aLeads = a.at < b.at || (a.at === b.at && aFirst);
  const insert = aLeads ? a.insert + b.insert : b.insert + a.insert;
  // Inside or on b's range, what is left to replace is b's insert alone: keep only what differs.
  if (from === b.at && to === bEnd) return smallest(from, b.insert, insert);
  return { at: from, remove: to + shift - from, insert };
}

/** The replace that turns `old`, at `at`, into `next`, without their common start and end. */
function smallest(at: number, old: string, next: string): NoteEdit {
  let head = 0;
  while (head < old.length && head < next.length && old[head] === next[head]) head++;
  let tail = 0;
  while (
    tail < old.length - head &&
    tail < next.length - head &&
    old[old.length - 1 - tail] === next[next.length - 1 - tail]
  )
    tail++;
  return { at: at + head, remove: old.length - head - tail, insert: next.slice(head, next.length - tail) };
}

/** The one replace that turns `before` into `after`, for an editor that changed its whole text. */
export function diffEdit(before: string, after: string): NoteEdit | undefined {
  if (before === after) return undefined;
  return smallest(0, before, after);
}

/** Where a position in the text moves to once `edit` is applied: past an insert made at it when `after`. */
export function movePosition(at: number, edit: NoteEdit, after = false): number {
  if (at < edit.at || (at === edit.at && !after)) return at;
  if (at <= edit.at + edit.remove) return edit.at + edit.insert.length;
  return at + edit.insert.length - edit.remove;
}
