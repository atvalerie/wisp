import { expect, test } from "bun:test";
import { handle } from "../src/tui/input.ts";
import { key } from "../src/tui/keys.ts";
import type { State } from "../src/tui/state.ts";
import { geometry } from "../src/tui/views/frame.ts";
import { feed, HOME, opened, session, shot, testState } from "./support/tui.ts";

const press = (state: State, x: number, y: number) =>
  handle(state, { type: "mouse", button: "left", release: false, x, y });
const release = (state: State, x: number, y: number) =>
  handle(state, { type: "mouse", button: "left", release: true, x, y });
const drag = (state: State, x: number, y: number) => handle(state, { type: "drag", x, y });

function talk() {
  const state = testState();
  opened(state, session("s1", `${HOME}/Projects/wisp`, "tidy up", 1));
  feed(state, "s1", [
    { type: "prompt", agent: "a1", text: "tidy up" },
    { type: "tool_call", agent: "a1", call: "c1", name: "Read", title: "Read src/main.ts", input: {} },
    { type: "tool_result", agent: "a1", call: "c1", ok: true, text: "line 1\nline 2" },
    { type: "message", agent: "a1", id: "m1", text: "First line here.\n\nSecond line there." },
    { type: "turn_ended", agent: "a1", reason: "completed" },
  ]);
  return state;
}

const rowOf = (state: State, text: string) =>
  shot(state)
    .grid.rows()
    .findIndex((r) => r.includes(text));
const colOf = (state: State, text: string) => shot(state).grid.rows()[rowOf(state, text)]!.indexOf(text);

test("a drag picks transcript text only, and the release copies it through OSC 52", () => {
  const state = talk();
  const g = geometry(state);
  const y0 = rowOf(state, "First line");
  const y1 = rowOf(state, "Second line");
  press(state, colOf(state, "line here"), y0);
  // Far left, over the sidebar: the end stays at the transcript's first column.
  drag(state, 0, y1);
  drag(state, colOf(state, "Second line") + 5, y1);
  const effects = release(state, colOf(state, "Second line") + 5, y1);
  expect(effects).toEqual([{ kind: "copy", text: "line here.\n\nSecond" }]);
  expect(state.notice?.text).toBe("copied 3 lines");
  const s = shot(state);
  expect(s.grid.roleOf("line here")).toBe("text/selection");
  expect(s.grid.roleOf("First")).not.toContain("selection");
  const sidebar = g.sidebar!;
  for (let x = sidebar.x; x < sidebar.x + sidebar.width; x++)
    expect(s.grid.bg[y1 * s.grid.width + x]).not.toBe("selection");
  // Kept until the next key.
  handle(state, { type: "key", key: key("x", { text: "x" }) });
  expect(state.selection).toBeUndefined();
  expect(shot(state).grid.roleOf("line here")).not.toContain("selection");
});

test("a drag past the bottom stops at the transcript's last row", () => {
  const state = talk();
  const g = geometry(state);
  press(state, colOf(state, "Second line"), rowOf(state, "Second line"));
  drag(state, g.pane.x + 3, state.size.height - 1);
  expect(state.selection!.to.col).toBe(3);
  release(state, g.pane.x + 3, state.size.height - 1);
  expect(state.selection).toBeDefined();
  // The next click clears it.
  press(state, g.pane.x, 0);
  expect(state.selection?.moved).toBe(false);
});

test("a click without a drag still expands the tool call and copies nothing", () => {
  const state = talk();
  const y = rowOf(state, "Read src/main.ts");
  const x = colOf(state, "Read src/main.ts");
  press(state, x, y);
  expect(shot(state).text).toContain("▶ Read src/main.ts");
  const effects = release(state, x, y);
  expect(effects).toEqual([]);
  expect(state.selection).toBeUndefined();
  expect(shot(state).text).toContain("▼ Read src/main.ts");
  // A click anywhere inside the open block closes it again.
  const inside = rowOf(state, "line 2");
  expect(inside).toBeGreaterThan(y);
  press(state, colOf(state, "line 2"), inside);
  release(state, colOf(state, "line 2"), inside);
  expect(shot(state).text).toContain("▶ Read src/main.ts");
  expect(shot(state).text).not.toContain("line 2");
});

function wrapped() {
  const state = testState(70, 30);
  opened(state, session("s1", `${HOME}/Projects/wisp`, "tidy up", 1));
  const long = "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen";
  feed(state, "s1", [
    { type: "prompt", agent: "a1", text: `please ${long}` },
    {
      type: "message",
      agent: "a1",
      id: "m1",
      text: `A **bold** start. ${long}\n\n\`\`\`ts\nconst a = 1;\nconst b = 2;\n\`\`\`\n\nThe end.`,
    },
    { type: "turn_ended", agent: "a1", reason: "completed" },
  ]);
  return state;
}

const pick = (state: State, from: [number, number], to: [number, number]) => {
  press(state, from[0], from[1]);
  drag(state, to[0], to[1]);
  const effects = release(state, to[0], to[1]);
  return (effects[0] as { text: string } | undefined)?.text;
};

test("a wrapped paragraph copies as one line, and a code block without its rule", () => {
  const state = wrapped();
  const rows = shot(state).grid.rows();
  const start = rowOf(state, "A bold start");
  const ends = rows.findIndex((r, i) => i > start && r.includes("sixteen"));
  expect(ends).toBeGreaterThan(start);
  const text = pick(state, [colOf(state, "bold start"), start], [rows[ends]!.indexOf("sixteen") + 6, ends]);
  expect(text).toBe(
    "bold start. one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen",
  );
  const a = rowOf(state, "const a");
  const b = rowOf(state, "const b");
  expect(pick(state, [geometry(state).pane.x, a], [colOf(state, "const b") + 11, b])).toBe(
    "const a = 1;\nconst b = 2;",
  );
});

test("a message picked whole copies its markdown, and a prompt copies without its head", () => {
  const state = wrapped();
  const g = geometry(state);
  const first = rowOf(state, "A bold start");
  const last = rowOf(state, "The end.");
  const text = pick(state, [g.pane.x, first], [g.pane.x + g.pane.width - 1, last]);
  expect(text).toStartWith("A **bold** start. one two");
  expect(text).toContain("```ts\nconst a = 1;\nconst b = 2;\n```");
  expect(text).toEndWith("The end.");
  const p = rowOf(state, "please one");
  expect(pick(state, [colOf(state, "please"), p], [colOf(state, "please") + 10, p])).toBe("please one");
});
