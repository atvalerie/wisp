import { expect, test } from "bun:test";
import { join } from "node:path";
import type { EventBody } from "../src/protocol.ts";
import { handle } from "../src/tui/input.ts";
import { decode, key } from "../src/tui/keys.ts";
import { DOUBLE_CLICK_MS, loadSizes, saveSizes } from "../src/tui/resize.ts";
import { openView, type State } from "../src/tui/state.ts";
import { geometry, sidebarWidth } from "../src/tui/views/frame.ts";
import { tempDir } from "./support/harness.ts";
import { feed, HOME, NOW, opened, session, shot, testState } from "./support/tui.ts";

const a = "a1";
const press = (state: State, x: number, y: number) =>
  handle(state, { type: "mouse", button: "left", release: false, x, y });
const release = (state: State, x: number, y: number) =>
  handle(state, { type: "mouse", button: "left", release: true, x, y });
const drag = (state: State, x: number, y: number) => handle(state, { type: "drag", x, y });
const k = (state: State, name: string, mods: Record<string, boolean> = {}) =>
  handle(state, { type: "key", key: key(name, mods) });

function plain(width = 120, height = 24): State {
  const state = testState(width, height);
  opened(state, session("s1", `${HOME}/Projects/wisp`, "Look around", NOW));
  feed(state, "s1", [{ type: "prompt", agent: a, text: "hello" } as EventBody]);
  return state;
}

/** A session with a subagent read in the side pane. */
function withPane(width = 160, height = 24): State {
  const state = plain(width, height);
  feed(state, "s1", [
    { type: "tool_call", agent: a, call: "c1", name: "Agent", title: "Look", input: { prompt: "Look around." } },
    { type: "subagent_started", agent: a, subagent: "p1", description: "Look around", kind: "Explore", call: "c1" },
  ] as EventBody[]);
  k(state, "g", { ctrl: true });
  expect(geometry(state).side?.full).toBe(false);
  return state;
}

test("a drag terminals send while a button is held reads as one", () => {
  expect(decode("\x1b[<32;40;5M", true).inputs).toEqual([{ type: "drag", x: 39, y: 4 }]);
});

test("dragging the sidebar's edge resizes it live, lights the edge while held, and the release keeps it", () => {
  const state = plain();
  const edge = 27;
  expect(shot(state).grid.rows()[3]![edge]).toBe("│");
  press(state, edge, 3);
  expect(state.drag).toBe("sidebar");
  drag(state, edge + 12, 3);
  const held = shot(state);
  expect(held.grid.rows()[3]![edge + 12]).toBe("│");
  expect(held.grid.fg[3 * 120 + edge + 12]).toBe("accent");
  expect(held.text).toMatchSnapshot();
  expect(release(state, edge + 10, 3)).toEqual([{ kind: "saveSizes" }]);
  expect(state.sizes.sidebar).toBe(38);
  expect(state.drag).toBeUndefined();
  expect(geometry(state).pane.x).toBe(39);
  expect(shot(state).grid.fg[3 * 120 + edge + 10]).toBe("border");
});

test("a double click on a divider puts its default back", () => {
  const state = plain();
  state.sizes.sidebar = 40;
  press(state, 39, 3);
  release(state, 39, 3);
  state.now += DOUBLE_CLICK_MS - 100;
  expect(press(state, 39, 3)).toEqual([{ kind: "saveSizes" }]);
  expect(state.sizes.sidebar).toBeUndefined();
  expect(sidebarWidth(state)).toBe(28);
});

test("dragging the divider beside the subagent pane gives the pane a share of the main area", () => {
  const state = withPane();
  const g = geometry(state);
  const was = g.side!.width;
  press(state, g.side!.rule, 2);
  drag(state, g.side!.rule - 20, 2);
  expect(shot(state).text).toMatchSnapshot();
  release(state, g.side!.rule - 20, 2);
  expect(geometry(state).side!.width).toBe(was + 20);
  expect(state.sizes.side).toBeCloseTo((was + 20) / (160 - 28 - 2), 2);
  expect(openView(state)!.side?.sub).toBe("p1");
});

test("a small terminal clamps the kept sizes, and never loses the transcript or the prompt", () => {
  const state = withPane();
  state.sizes = { sidebar: 200, side: 0.85 };
  let g = geometry(state);
  expect(g.sidebar!.width).toBe(120);
  state.size = { width: 110, height: 20 };
  g = geometry(state);
  expect(g.sidebar!.width).toBe(70);
  expect(g.pane.width).toBeGreaterThanOrEqual(1);
  expect(g.side?.full).toBe(true);
  expect(shot(state).text).toContain("›");
  state.size = { width: 50, height: 20 };
  expect(geometry(state).sidebar).toBeUndefined();
  expect(state.sizes).toEqual({ sidebar: 200, side: 0.85 });
  const wide = withPane(220);
  wide.sizes.side = 0.85;
  const w = geometry(wide);
  expect(w.pane.width).toBe(48);
});

test("the sizes are kept across restarts, and a broken file is no sizes", async () => {
  const dir = tempDir();
  const path = join(dir.path, "state", "sizes.json");
  expect(loadSizes(path)).toEqual({});
  saveSizes({ sidebar: 34, side: 0.4 }, path);
  expect(loadSizes(path)).toEqual({ sidebar: 34, side: 0.4 });
  await Bun.write(path, "{ not json");
  expect(loadSizes(path)).toEqual({});
});

test("keys resize both, and the keys help lists them", () => {
  const state = withPane();
  expect(k(state, "right", { alt: true, shift: true })).toEqual([{ kind: "saveSizes" }]);
  expect(state.sizes.sidebar).toBe(30);
  k(state, "left", { alt: true, shift: true });
  k(state, "left", { alt: true, shift: true });
  expect(sidebarWidth(state)).toBe(26);
  const was = geometry(state).side!.width;
  k(state, "=", { alt: true });
  expect(geometry(state).side!.width).toBeGreaterThan(was);
  k(state, "-", { alt: true });
  k(state, "-", { alt: true });
  expect(geometry(state).side!.width).toBeLessThan(was);
  expect(state.editor.text).toBe("");
  const help = testState(200, 60);
  k(help, "f1");
  const text = shot(help).text;
  expect(text).toContain("widen the sidebar");
  expect(text).toContain("narrow the subagent pane");
});

test("on a wide terminal prose wraps at proseWidth when set, and code keeps the whole width", () => {
  const state = plain(300, 30);
  state.settings = { ...state.settings, layout: { ...state.settings.layout, proseWidth: 100 } };
  const long = "word ".repeat(60).trim();
  const code = `\`\`\`\n${"x".repeat(150)}\n\`\`\``;
  feed(state, "s1", [{ type: "message", agent: a, id: "m1", text: `${long}\n\n${code}` } as EventBody]);
  const rows = shot(state)
    .grid.rows()
    .map((r) => r.slice(29).trimEnd());
  const prose = rows.filter((r) => r.startsWith("word"));
  expect(prose.length).toBeGreaterThan(2);
  for (const r of prose) expect(r.length).toBeLessThanOrEqual(100);
  expect(rows.some((r) => r.includes("x".repeat(150)))).toBe(true);
  state.settings = { ...state.settings, layout: { ...state.settings.layout, proseWidth: 0 } };
  const free = shot(state)
    .grid.rows()
    .filter((r) => r.includes("word"));
  expect(free.length).toBe(2);
});
