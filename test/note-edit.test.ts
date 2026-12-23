import { expect, test } from "bun:test";
import { join } from "node:path";
import { editHere, type NoteBook, type NotePush, newBook, notePushed, type Outgoing } from "../src/client/note-sync.ts";
import { EDITS_KEPT, SessionNotes } from "../src/core/session-notes.ts";
import type { NoteEdit } from "../src/protocol.ts";
import { applyEdit, cleanNoteText, diffEdit, transformEdit } from "../src/wire/note-edit.ts";
import { tempDir } from "./support/harness.ts";

/** Both orders of applying two concurrent edits, `a` applied first by the core. */
function both(text: string, a: NoteEdit, b: NoteEdit): [string, string] {
  const aThenB = applyEdit(applyEdit(text, a), transformEdit(b, a, false));
  const bThenA = applyEdit(applyEdit(text, b), transformEdit(a, b, true));
  return [aThenB, bThenA];
}

test("inserts at the same place both stay, the one applied first before the other", () => {
  const [one, two] = both("hello", { at: 5, remove: 0, insert: " ann" }, { at: 5, remove: 0, insert: " bob" });
  expect(one).toBe("hello ann bob");
  expect(two).toBe(one);
  expect(transformEdit({ at: 5, remove: 0, insert: " bob" }, { at: 5, remove: 0, insert: " ann" }, false)).toEqual({
    at: 9,
    remove: 0,
    insert: " bob",
  });
});

test("overlapping deletes remove what either removed, once", () => {
  const [one, two] = both("abcdefgh", { at: 1, remove: 4, insert: "" }, { at: 3, remove: 4, insert: "" });
  expect(one).toBe("ah");
  expect(two).toBe(one);
  const [three, four] = both("abcdefgh", { at: 2, remove: 2, insert: "" }, { at: 1, remove: 5, insert: "" });
  expect(three).toBe("agh");
  expect(four).toBe(three);
});

test("an insert inside a range another deleted is kept where the range was", () => {
  const [one, two] = both("one two three", { at: 4, remove: 4, insert: "" }, { at: 6, remove: 0, insert: "X" });
  expect(one).toBe("one Xthree");
  expect(two).toBe(one);
});

test("edits apart move by what the other changed before them", () => {
  const [one, two] = both("abc xyz", { at: 0, remove: 3, insert: "ABCD" }, { at: 4, remove: 3, insert: "Z" });
  expect(one).toBe("ABCD Z");
  expect(two).toBe(one);
  expect(transformEdit({ at: 4, remove: 3, insert: "Z" }, { at: 0, remove: 3, insert: "ABCD" }, false)).toEqual({
    at: 5,
    remove: 3,
    insert: "Z",
  });
});

/** A random replace that fits `text`, small enough to overlap others often. */
function randomEdit(text: string, rand: () => number): NoteEdit {
  const at = Math.floor(rand() * (text.length + 1));
  const remove = Math.floor(rand() * Math.min(4, text.length - at + 1));
  const insert = ["", "x", "yz", "Q\n"][Math.floor(rand() * 4)]!;
  return { at, remove, insert };
}

function seeded(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2 ** 31;
    return s / 2 ** 31;
  };
}

test("any two edits made against the same text lead to the same text in either order", () => {
  const rand = seeded(7);
  for (let i = 0; i < 5000; i++) {
    const text = "abcdefghij".slice(0, Math.floor(rand() * 11));
    const a = randomEdit(text, rand);
    const b = randomEdit(text, rand);
    const [one, two] = both(text, a, b);
    expect(two).toBe(one);
  }
});

test("typed text loses its control characters but keeps lines and tabs", () => {
  expect(cleanNoteText("a\u0007b\r\nc\td\u001b[0m\u2028")).toBe("ab\nc\td[0m");
  expect(diffEdit("hello world", "hello there world")).toEqual({ at: 6, remove: 0, insert: "there " });
});

test("three people typing at once over a slow core end with the same note", () => {
  using dir = tempDir();
  const rand = seeded(42);
  type Client = { book: NoteBook; inbox: NotePush[]; outbox: Outgoing[] };
  const clients: Client[] = [];
  const core = new SessionNotes(join(dir.path, "n.json"), "s", (m) => {
    for (const c of clients) c.inbox.push(m as NotePush);
  });
  const by = { kind: "core" } as const;
  const id = core.create(by, "shared start", false).id;
  for (const tag of ["a", "b", "c"]) {
    const book = newBook(tag);
    notePushed(book, { type: "session_notes", session: "s", notes: core.list() });
    clients.push({ book, inbox: [], outbox: [] });
  }
  // As the handler does: an edit too late gets the note pushed, in order with the rest.
  const send = (c: Client, out: Outgoing) => {
    const result = core.edit(by, out.note, out.version, out.edit, c.book.tag);
    if (result.type !== "session_note_behind") return;
    c.inbox.push({ type: "session_note", session: "s", note: result.note });
  };
  const deliver = (c: Client) => {
    const push = c.inbox.shift();
    if (!push) return;
    const { send } = notePushed(c.book, push);
    if (send) c.outbox.push(send);
  };
  for (let step = 0; step < 4000; step++) {
    const c = clients[Math.floor(rand() * clients.length)]!;
    const what = rand();
    if (what < 0.3) {
      const note = c.book.notes.find((n) => n.id === id)!;
      const out = editHere(note, randomEdit(note.text, rand));
      if (out) c.outbox.push(out);
    } else if (what < 0.5) {
      const out = c.outbox.shift();
      if (out) send(c, out);
    } else {
      deliver(c);
    }
  }
  // Everything sent arrives, and every confirmation lets the next edit go.
  for (let busy = true; busy; ) {
    busy = false;
    for (const c of clients) {
      while (c.inbox.length) deliver(c);
      for (const out of c.outbox.splice(0)) {
        send(c, out);
        busy = true;
      }
    }
  }
  const final = core.list()[0]!.text;
  for (const c of clients) expect(c.book.notes[0]!.text).toBe(final);
  expect(final.length).toBeGreaterThan(0);
  core.close();
});

test("a client further behind than the kept edits gets the whole note", () => {
  using dir = tempDir();
  const core = new SessionNotes(join(dir.path, "n.json"), "s", () => {});
  const by = { kind: "core" } as const;
  const id = core.create(by, "", false).id;
  for (let i = 0; i <= EDITS_KEPT; i++) core.edit(by, id, i, { at: i, remove: 0, insert: "x" }, "a");
  const late = core.edit(by, id, 0, { at: 0, remove: 0, insert: "y" }, "b");
  expect(late.type).toBe("session_note_behind");
  if (late.type === "session_note_behind") expect(late.note.text).toBe("x".repeat(EDITS_KEPT + 1));
  expect(core.edit(by, id, 1, { at: 0, remove: 0, insert: "y" }, "b").type).toBe("session_note_edited");
  core.close();
});
