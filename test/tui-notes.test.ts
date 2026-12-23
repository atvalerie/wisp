import { expect, test } from "bun:test";
import type { SessionNote } from "../src/protocol.ts";
import { handle } from "../src/tui/input.ts";
import { key } from "../src/tui/keys.ts";
import { notesArrived } from "../src/tui/notes.ts";
import { openView, type State } from "../src/tui/state.ts";
import type { Effect } from "../src/tui/types.ts";
import { geometry } from "../src/tui/views/frame.ts";
import { NOW, opened, session, shot, testState } from "./support/tui.ts";

const k = (state: State, name: string, mods: Record<string, boolean | string> = {}) =>
  handle(state, { type: "key", key: key(name, mods) });
const type = (state: State, text: string) => [...text].flatMap((c) => k(state, c, { text: c }));
const ann = { kind: "user" as const, name: "ann", device: { id: "d1", name: "ann-laptop" } };

function withNotes(notes: SessionNote[]): State {
  const state = testState(120, 24);
  opened(state, session("s1", "/home/ada/Projects/wisp", "Plan", NOW));
  notesArrived(state, "s1", { type: "session_notes", session: "s1", notes });
  return state;
}

const note = (id: string, text: string, forAgent = false): SessionNote => ({
  id,
  text,
  version: 0,
  forAgent,
  updatedAt: NOW,
  by: ann,
});

/** The rows of the pane, cut from each line of the frame. */
const paneText = (state: State) => {
  const g = geometry(state).notes!;
  return shot(state)
    .grid.rows()
    .slice(g.y, g.y + g.height)
    .map((r) => r.slice(g.x, g.x + g.width).trimEnd());
};

test("the notes key and /notes show the session's notes beside the transcript, the agent's marked", () => {
  const state = withNotes([note("n1", "Use tabs\nnot spaces", true), note("n2", "")]);
  k(state, "t", { alt: true });
  const g = geometry(state);
  expect(g.notes).toBeDefined();
  expect(g.pane.width).toBeLessThan(118);
  const rows = paneText(state);
  expect(rows[0]).toMatch(/Notes\s+2$/);
  expect(rows[1]).toMatch(/^ Use tabs\s+agent$/);
  expect(rows[2]).toBe(" empty");
  expect(rows.at(-1)).toBe("n - new   enter - open   a - agent");
  k(state, "escape");
  expect(state.notesPane).toBeUndefined();
  state.editor = { text: "/notes", cursor: 6 };
  k(state, "enter");
  expect(state.notesPane?.focus).toBe(true);
});

test("typing in an open note changes it here at once and sends one edit, then waits for the core", () => {
  const state = withNotes([note("n1", "hello")]);
  k(state, "t", { alt: true });
  k(state, "enter");
  expect(state.notesPane?.editing).toBe("n1");
  const first = type(state, "!");
  expect(first).toEqual([
    {
      kind: "sessionNote",
      request: {
        type: "edit_session_note",
        session: "s1",
        note: "n1",
        version: 0,
        edit: { at: 5, remove: 0, insert: "!" },
        tag: openView(state)!.notes!.tag,
      },
    },
  ]);
  // Unconfirmed: what is typed meanwhile waits, and goes as one replace once the core confirms.
  expect(type(state, "?")).toEqual([]);
  const tag = openView(state)!.notes!.tag;
  const next = notesArrived(state, "s1", {
    type: "session_note_edit",
    session: "s1",
    note: "n1",
    version: 1,
    edit: { at: 5, remove: 0, insert: "!" },
    by: ann,
    at: NOW,
    tag,
  });
  expect(next).toMatchObject({ version: 1, edit: { at: 6, remove: 0, insert: "?" } });
  expect(paneText(state)[1]).toBe("hello!?");
});

test("someone else's edit shows as it comes, and the cursor stays on the text it was at", () => {
  const state = withNotes([note("n1", "hello world")]);
  k(state, "t", { alt: true });
  k(state, "enter");
  k(state, "left");
  k(state, "left");
  expect(state.notesPane?.cursor).toBe(9);
  notesArrived(state, "s1", {
    type: "session_note_edit",
    session: "s1",
    note: "n1",
    version: 1,
    edit: { at: 0, remove: 0, insert: "oh, " },
    by: ann,
    at: NOW,
    tag: "theirs",
  });
  expect(state.notesPane?.cursor).toBe(13);
  expect(paneText(state)[0]).toMatch(/oh, hello world\s+ann-laptop$/);
  expect(paneText(state)[1]).toBe("oh, hello world");
});

test("a note is made, turned over to the agent and deleted after a yes", () => {
  const state = withNotes([note("n1", "first")]);
  k(state, "t", { alt: true });
  expect(k(state, "n")).toEqual([{ kind: "sessionNote", request: { type: "create_session_note", session: "s1" } }]);
  expect(k(state, "a")).toEqual([
    { kind: "sessionNote", request: { type: "set_session_note_agent", session: "s1", note: "n1", forAgent: true } },
  ]);
  expect(k(state, "d")).toEqual([]);
  expect(paneText(state)[1]).toBe(" Delete this note? y/n");
  const effects: Effect[] = k(state, "y");
  expect(effects).toEqual([
    { kind: "sessionNote", request: { type: "delete_session_note", session: "s1", note: "n1" } },
  ]);
  notesArrived(state, "s1", { type: "session_note_deleted", session: "s1", note: "n1", by: ann });
  expect(paneText(state)[1]).toBe(" No notes");
});

test("the pane's focus key gives the keys back to the prompt and takes them again", () => {
  const state = withNotes([]);
  k(state, "t", { alt: true });
  k(state, "o", { alt: true });
  expect(state.notesPane?.focus).toBe(false);
  type(state, "hi");
  expect(state.editor.text).toBe("hi");
  k(state, "o", { alt: true });
  expect(state.notesPane?.focus).toBe(true);
});
