import { expect, test } from "bun:test";
import type { EventBody, FileChange } from "../src/protocol.ts";
import { handle } from "../src/tui/input.ts";
import { key } from "../src/tui/keys.ts";
import { filesListed } from "../src/tui/mentions.ts";
import { removeSession } from "../src/tui/sessions.ts";
import type { State } from "../src/tui/state.ts";
import { geometry } from "../src/tui/views/frame.ts";
import { sidebarRows } from "../src/tui/views/sidebar.ts";
import { feed, HOME, opened, session, shot, testState } from "./support/tui.ts";

const usage = { input: 3, output: 5, cacheRead: 0, cacheWrite: 0, costUsd: 0.001, durationMs: 900 };
const k = (state: State, name: string, mods: Record<string, boolean> = {}) =>
  handle(state, { type: "key", key: key(name, mods) });
const typeText = (state: State, text: string) =>
  text.split("").flatMap((c) => handle(state, { type: "key", key: key(c === " " ? "space" : c, { text: c }) }));
const click = (state: State, x: number, y: number, button: "left" | "right" = "left") =>
  handle(state, { type: "mouse", button, release: false, x, y });

function busy(width = 90, height = 20) {
  const state = testState(width, height, { layout: { sidebarShown: false } });
  opened(state, session("s1", `${HOME}/x`, "x", 1));
  feed(state, "s1", [
    { type: "prompt", agent: "a1", text: "first" },
    { type: "message", agent: "a1", id: "m1", text: "Working." },
    { type: "prompt_queued", agent: "a1", queued: "q1", text: "second prompt" },
    { type: "prompt_queued", agent: "a1", queued: "q2", text: "third prompt\nwith a second line" },
  ]);
  return state;
}

test("queued prompts sit as quiet rows over the prompt box, and up in an empty box takes the newest back", () => {
  const state = busy();
  const s = shot(state);
  expect(s.text).toMatchSnapshot();
  const g = geometry(state);
  expect(s.line(g.queue!.y)).toBe(" ↳ second prompt");
  expect(s.line(g.queue!.y + 1)).toBe(" ↳ third prompt with a second line   up - take back");
  expect(s.grid.roleOf("second prompt")).toBe("textMute");
  expect(k(state, "up")).toEqual([{ kind: "unqueue", session: "s1", queued: "q2" }]);
  expect(state.editor.text).toBe("third prompt\nwith a second line");
  expect(click(state, 5, geometry(state).queue!.y)).toEqual([{ kind: "unqueue", session: "s1", queued: "q1" }]);
});

test("enter during a turn sends the prompt for the core to queue", () => {
  const state = busy();
  typeText(state, "later");
  expect(k(state, "enter")).toEqual([{ kind: "prompt", session: "s1", cwd: state.newCwd, text: "later" }]);
  expect(state.editor.text).toBe("");
});

test("a held queue says so and runs by a key or a click, and a queued row's menu edits or removes it", () => {
  const state = busy();
  feed(state, "s1", [{ type: "turn_ended", agent: "a1", reason: "cancelled", usage }]);
  const g = geometry(state);
  expect(shot(state).line(g.queue!.y)).toBe(" ? queue held   alt+r - run");
  expect(shot(state).grid.roleOf("queue held")).toBe("warn");
  expect(k(state, "r", { alt: true })).toEqual([{ kind: "runQueue", session: "s1" }]);
  expect(click(state, 4, g.queue!.y)).toEqual([{ kind: "runQueue", session: "s1" }]);
  click(state, 6, g.queue!.y + 1, "right");
  expect(state.menu!.items.map((i) => i.label)).toEqual(["edit", "remove"]);
  expect(handle(state, { type: "key", key: key("down") }) && handle(state, { type: "key", key: key("enter") })).toEqual(
    [{ kind: "unqueue", session: "s1", queued: "q1" }],
  );
  expect(state.editor.text).toBe("");
  click(state, 6, g.queue!.y + 1, "right");
  expect(k(state, "enter")).toEqual([{ kind: "unqueue", session: "s1", queued: "q1" }]);
  expect(state.editor.text).toBe("second prompt");
});

test("@ opens the file list at any word start, drops stale replies, and tab goes into folders", () => {
  const state = busy(90, 24);
  feed(state, "s1", [
    { type: "turn_ended", agent: "a1", reason: "completed", usage },
    { type: "prompt_unqueued", agent: "a1", queued: "q1" },
    { type: "prompt_unqueued", agent: "a1", queued: "q2" },
  ]);
  expect(typeText(state, "mail me@x")).toEqual([]);
  expect(state.panel).toBeUndefined();
  state.editor = { text: "look at\n", cursor: 8 };
  const effects = typeText(state, "@sr");
  expect(state.panel?.kind).toBe("files");
  expect(effects.at(-1)).toEqual({ kind: "listFiles", query: "sr" });
  filesListed(state, "s", [{ path: "stale.ts", dir: false }]);
  expect(state.panel!.rows).toBeUndefined();
  filesListed(state, "sr", [
    { path: "src", dir: true },
    { path: "src/a.ts", dir: false },
    { path: "scripts/run.sh", dir: false },
  ]);
  const s = shot(state);
  expect(s.text).toMatchSnapshot();
  expect(s.text).toContain("src/");
  expect(k(state, "tab")).toEqual([{ kind: "listFiles", query: "src/" }]);
  expect(state.editor.text).toBe("look at\n@src/");
  expect(state.panel?.kind).toBe("files");
  filesListed(state, "src/", [{ path: "src/a.ts", dir: false }]);
  k(state, "enter");
  expect(state.editor.text).toBe("look at\n@src/a.ts ");
  expect(state.panel).toBeUndefined();
  state.editor = { text: "x @no y", cursor: 5 };
  typeText(state, "p");
  expect(state.panel?.kind).toBe("files");
  k(state, "escape");
  expect(state.panel).toBeUndefined();
  expect(state.editor.text).toBe("x @nop y");
});

const sidebarState = () => {
  const state = testState(100, 20);
  state.sessions.push(session("s0", `${HOME}/x`, "older one", 0));
  opened(state, session("s1", `${HOME}/x`, "tidy", 1));
  state.sessions.push({ ...session("s2", `${HOME}/x`, "put away", 2), archived: true });
  return state;
};
const rowOf = (state: State, id: string) => sidebarRows(state, 25).findIndex((r) => r.session === id);

test("delete asks in its sidebar row, y deletes and any other key keeps the session", () => {
  const state = sidebarState();
  expect(rowOf(state, "s2")).toBe(-1);
  click(state, 3, rowOf(state, "s0"), "right");
  expect(state.menu!.items.map((i) => i.label)).toEqual(["open", "rename", "copy id", "archive", "delete"]);
  state.menu!.selected = 4;
  k(state, "enter");
  expect(shot(state).line(rowOf(state, "s0"))).toContain("delete? y/n");
  expect(shot(state).grid.roleOf("delete? y/n")).toBe("warn");
  expect(k(state, "n")).toEqual([]);
  expect(shot(state).text).not.toContain("delete?");
  typeText(state, "/delete");
  k(state, "enter");
  expect(shot(state).line(rowOf(state, "s1"))).toContain("delete? y/n");
  expect(k(state, "y")).toEqual([{ kind: "delete", session: "s1" }]);
  expect(typeText(state, "/archive").length >= 0 && k(state, "enter")).toEqual([
    { kind: "archive", session: "s1", archived: true },
  ]);
});

test("archived sessions show dimmed on request with unarchive, and a deleted open session gives way to the next", () => {
  const state = sidebarState();
  typeText(state, "/archived");
  expect(k(state, "enter")).toEqual([{ kind: "listSessions", archived: true }]);
  expect(rowOf(state, "s2")).toBeGreaterThan(-1);
  expect(shot(state).grid.roleOf("put away")).toBe("textMute");
  click(state, 3, rowOf(state, "s2"), "right");
  expect(state.menu!.items.map((i) => i.label)).toEqual(["open", "rename", "copy id", "unarchive", "delete"]);
  k(state, "escape");
  removeSession(state, "s1");
  expect(state.open).toBe("s0");
  expect(state.views.has("s1")).toBe(false);
  removeSession(state, "s0");
  removeSession(state, "s2");
  expect(state.open).toBeUndefined();
  expect(shot(state).text).toContain("No session open.");
});

const change = (path: string, added: number, removed: number): FileChange => ({ path, added, removed });

function changed(width = 100) {
  const state = testState(width, 22);
  opened(state, session("s1", `${HOME}/Projects/wisp/src/tui`, "x", 1));
  feed(state, "s1", [
    { type: "prompt", agent: "a1", text: "fix" },
    { type: "tool_call", agent: "a1", call: "c1", name: "Edit", title: "Edit a.ts", input: { file_path: "a.ts" } },
    { type: "tool_result", agent: "a1", call: "c1", ok: true, text: "ok", change: change("a.ts", 3, 1) },
    { type: "tool_call", agent: "a1", call: "c2", name: "Write", title: "Write b.ts", input: { file_path: "b.ts" } },
    { type: "tool_result", agent: "a1", call: "c2", ok: true, text: "ok", change: change("b.ts", 2, 0) },
    { type: "message", agent: "a1", id: "m1", text: Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n\n") },
    { type: "turn_ended", agent: "a1", reason: "completed", usage },
  ] as EventBody[]);
  state.sessions[0] = { ...state.sessions[0]!, changed: { files: 2, added: 5, removed: 1 } };
  return state;
}

test("the changes pill reads +added -removed in the diff roles, and is gone when nothing changed", () => {
  const state = changed();
  const { glyphs } = state.settings;
  const s = shot(state);
  expect(s.line(21)).toContain(`${glyphs.plus}5 ${glyphs.minus}1`);
  expect(s.grid.roleOf(`${glyphs.plus}5`)).toBe("diffAdded");
  expect(s.grid.roleOf(`${glyphs.minus}1`)).toBe("diffRemoved");
  state.sessions[0] = { ...state.sessions[0]!, changed: undefined };
  expect(shot(state).line(21)).not.toContain(`${glyphs.plus}5`);
});

test("a click on the changes pill lists files, newest change first, and enter shows that call", () => {
  const state = changed();
  const { glyphs } = state.settings;
  const x = shot(state).line(21).indexOf(`${glyphs.plus}5`);
  click(state, x + 1, 21);
  expect(state.panel?.kind).toBe("changes");
  expect(state.panel!.rows!.map((r) => [r.label, r.detail])).toEqual([
    ["b.ts", `${glyphs.plus}2 ${glyphs.minus}0`],
    ["a.ts", `${glyphs.plus}3 ${glyphs.minus}1`],
  ]);
  expect(shot(state).text).toMatchSnapshot();
  k(state, "down");
  k(state, "enter");
  const view = state.views.get("s1")!;
  expect(view.expanded.has("c1")).toBe(true);
  expect(view.scroll.follow).toBe(false);
  expect(shot(state).text).toContain("Edit a.ts");
  typeText(state, "/changes");
  k(state, "enter");
  expect(state.panel?.kind).toBe("changes");
});

test("on a narrow bar the folder shortens to its name before the changes pill goes", () => {
  const state = changed(70);
  const line = shot(state).line(21);
  expect(line).toContain(`${state.settings.glyphs.plus}5`);
  expect(line).toContain("tui");
  expect(line).not.toContain("~/Projects/wisp/src/tui");
});

test("Edit and Write use the core's hunks with real line numbers, a new file all added and capped", () => {
  const state = testState(90, 30, { layout: { sidebarShown: false, expandLines: 4 } });
  opened(state, session("s1", `${HOME}/x`, "x", 1));
  const lines = Array.from({ length: 8 }, (_, i) => `+line ${i + 1}`);
  feed(state, "s1", [
    { type: "prompt", agent: "a1", text: "go" },
    {
      type: "tool_call",
      agent: "a1",
      call: "c1",
      name: "Edit",
      title: "Edit b.txt",
      input: { file_path: "b.txt", old_string: "three", new_string: "THREE\n3" },
    },
    {
      type: "tool_result",
      agent: "a1",
      call: "c1",
      ok: true,
      text: "edited",
      change: {
        path: "b.txt",
        added: 2,
        removed: 1,
        hunks: [{ oldStart: 41, oldLines: 3, newStart: 41, newLines: 4, lines: [" two", "-three", "+THREE", "+3"] }],
      },
    },
    {
      type: "tool_call",
      agent: "a1",
      call: "c2",
      name: "Write",
      title: "Write n.txt",
      input: { file_path: "n.txt", content: "x" },
    },
    {
      type: "tool_result",
      agent: "a1",
      call: "c2",
      ok: true,
      text: "written",
      change: {
        path: "n.txt",
        added: 8,
        removed: 0,
        hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 8, lines }],
      },
    },
    { type: "turn_ended", agent: "a1", reason: "completed", usage },
  ] as EventBody[]);
  const view = state.views.get("s1")!;
  view.expanded.add("c1");
  view.expanded.add("c2");
  const text = shot(state).text;
  expect(text).toContain("41   │ two\n");
  expect(text).toContain("42 - │ three");
  expect(text).toContain("42 + │ THREE");
  expect(text).toContain("43 + │ 3");
  expect(text).toContain("1 + │ line 1");
  expect(text).not.toContain("line 5");
  expect(text).toContain("more lines");
});
