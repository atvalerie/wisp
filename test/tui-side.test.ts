import { expect, test } from "bun:test";
import type { EventBody } from "../src/protocol.ts";
import { handle } from "../src/tui/input.ts";
import { key } from "../src/tui/keys.ts";
import { openView, type State } from "../src/tui/state.ts";
import { geometry } from "../src/tui/views/frame.ts";
import { feed, NOW, opened, session, shot, testState } from "./support/tui.ts";

const a = "a1";
const k = (state: State, name: string, mods: Record<string, boolean> = {}) =>
  handle(state, { type: "key", key: key(name, mods) });
const click = (state: State, x: number, y: number) => {
  handle(state, { type: "mouse", button: "left", release: false, x, y });
  handle(state, { type: "mouse", button: "left", release: true, x, y });
};
const wheel = (state: State, x: number, y: number, up = true) =>
  handle(state, { type: "mouse", button: up ? "wheelUp" : "wheelDown", release: false, x, y });
const agentCall = (call: string, title: string, prompt: string): EventBody =>
  ({ type: "tool_call", agent: a, call, name: "Agent", title, input: { description: title, prompt } }) as EventBody;
const started = (subagent: string, description: string, call: string): EventBody =>
  ({ type: "subagent_started", agent: a, subagent, description, kind: "Explore", call }) as EventBody;
const read = (call: string, title: string, subagent: string): EventBody[] => [
  { type: "tool_call", agent: a, call, name: "Read", title, input: {}, subagent } as EventBody,
  { type: "tool_result", agent: a, call, ok: true, text: "12 lines", subagent } as EventBody,
];
const said = (id: string, text: string, subagent?: string): EventBody =>
  ({ type: "message", agent: a, id, text, ...(subagent ? { subagent } : {}) }) as EventBody;

/** A long earlier turn, then a turn with two subagents, the first with a long stream of its own. */
function long(width = 140, height = 36): State {
  const state = testState(width, height);
  opened(state, session("s1", "/home/ada/Projects/wisp", "Look around", NOW));
  const earlier = Array.from({ length: 30 }, (_, i) =>
    said(
      `e${i}`,
      `Paragraph ${i} of the earlier answer, long enough to wrap once the side pane narrows the transcript.`,
    ),
  );
  const steps = Array.from({ length: 30 }, (_, i) => read(`r${i}`, `Read src/wire/part${i}.ts`, "p1")).flat();
  feed(state, "s1", [
    { type: "prompt", agent: a, text: "explain the wire format" } as EventBody,
    ...earlier,
    { type: "turn_ended", agent: a, reason: "completed" } as EventBody,
    { type: "prompt", agent: a, text: "find where pairing and push are handled" } as EventBody,
    agentCall("c1", "Pairing", "Find where **pairing** is handled.\nList the files and say what each does."),
    agentCall("c2", "Push", "Find where push is handled."),
    started("p1", "Find where pairing is handled", "c1"),
    started("p2", "Find where push is handled", "c2"),
    ...steps,
    said("m1", "Pairing starts in src/wire/pairing.ts and ends in src/client/channel.ts.", "p1"),
    said("m2", "Push lives in src/web/push.ts.", "p2"),
  ]);
  return state;
}

/** The first words at the top of the transcript, leaving the sidebar and the side pane out. */
const topWords = (state: State) => {
  const { x, width } = geometry(state).pane;
  const rows = shot(state)
    .grid.rows()
    .map((r) => r.slice(x, x + width).trim());
  return rows.find(Boolean)!.slice(0, 24);
};

/** The transcript row that shows `text`, leaving the side pane out. */
const rowOf = (state: State, text: string) => {
  const { x, width } = geometry(state).pane;
  return shot(state)
    .grid.rows()
    .findIndex((r) => r.slice(x, x + width).includes(text));
};

test("a click on a subagent opens its stream beside the transcript, which keeps its place", () => {
  const state = long();
  const view = openView(state)!;
  for (let i = 0; i < 1; i++) wheel(state, geometry(state).pane.x + 2, 5);
  const before = topWords(state);
  const was = { ...view.scroll };
  const y = rowOf(state, "Find where pairing is handled");
  click(state, geometry(state).pane.x + 2, y);
  expect(view.side?.sub).toBe("p1");
  const open = shot(state);
  expect(open.text).toMatchSnapshot();
  const g = geometry(state);
  expect(g.side?.full).toBe(false);
  expect(g.side!.width).toBe(Math.round((g.pane.width + g.side!.width + 3) * 0.45));
  expect(topWords(state)).toBe(before);
  feed(state, "s1", read("r99", "Read src/wire/late.ts", "p1"));
  expect(topWords(state)).toBe(before);
  expect(shot(state).text).toContain("Read src/wire/late.ts");
  expect(open.text).toContain("Read src/wire/part29.ts");
  k(state, "escape");
  expect(view.side).toBeUndefined();
  expect(view.scroll).toEqual(was);
});

test("each pane scrolls on its own: the wheel under the pointer, keys in the focused one", () => {
  const state = long();
  const view = openView(state)!;
  k(state, "g", { ctrl: true });
  expect(view.side?.sub).toBe("p2");
  k(state, "l", { alt: true });
  expect(view.side?.sub).toBe("p1");
  expect(shot(state).text).toContain("1/2");
  const g = geometry(state);
  const transcript = { ...view.scroll };
  wheel(state, g.side!.x + 2, 5);
  expect(view.side?.scroll.follow).toBe(false);
  expect(view.scroll).toEqual(transcript);
  const pane = { ...view.side!.scroll };
  wheel(state, geometry(state).pane.x + 2, 5);
  expect(view.scroll.follow).toBe(false);
  expect(view.side!.scroll).toEqual(pane);
  k(state, "home", { ctrl: true });
  expect(view.side?.scroll.top).toBe(0);
  expect(shot(state).text).toContain("asked to");
  expect(view.scroll).toEqual({ ...view.scroll, follow: false });
  k(state, "end", { ctrl: true });
  expect(view.side?.scroll.follow).toBe(true);
  expect(shot(state).line(0)).toContain("▌");
  k(state, "o", { alt: true });
  expect(view.side?.focus).toBe(false);
  expect(shot(state).line(0)).not.toContain("▌");
  const top = view.scroll.top;
  k(state, "pageup");
  expect(view.scroll.top).toBeLessThan(top);
  expect(view.side?.scroll.follow).toBe(true);
  k(state, "escape");
  expect(view.side).toBeUndefined();
  k(state, "end", { ctrl: true });
  click(state, geometry(state).pane.x + 2, rowOf(state, "Find where push is handled"));
  expect(view.side?.sub).toBe("p2");
  click(state, geometry(state).pane.x + 2, rowOf(state, "Find where push is handled"));
  expect(view.side).toBeUndefined();
});

test("too narrow for both, the subagent covers the transcript, whose place comes back on close", () => {
  const state = long(80, 24);
  const view = openView(state)!;
  for (let i = 0; i < 1; i++) wheel(state, geometry(state).pane.x + 2, 5);
  const was = { ...view.scroll };
  const before = shot(state).text;
  k(state, "g", { ctrl: true });
  expect(geometry(state).side?.full).toBe(true);
  const covered = shot(state);
  expect(covered.text).toMatchSnapshot();
  expect(covered.text).not.toContain("switch");
  k(state, "pageup");
  expect(view.scroll).toEqual(was);
  k(state, "escape");
  expect(view.scroll).toEqual(was);
  expect(shot(state).text).toBe(before);
});

test("an open block stays a few lines, and a question from the subagent is answered with the pane open", () => {
  const state = long();
  k(state, "g", { alt: true });
  const text = shot(state).text;
  expect(text).toContain("asked to Find where pairing is handled.");
  expect(text).toContain("Read src/wire/part28.ts");
  expect(text).not.toContain("Read src/wire/part25.ts");
  feed(state, "s1", [
    { type: "tool_call", agent: a, call: "w1", name: "Write", title: "Write notes.md", input: {}, subagent: "p1" },
    {
      type: "asked",
      agent: a,
      ask: "q1",
      call: "w1",
      title: "Write notes.md",
      choices: [
        { id: "y", label: "Allow", kind: "allow" },
        { id: "n", label: "Reject", kind: "reject" },
      ],
      subagent: "p1",
    } as EventBody,
  ]);
  k(state, "g", { ctrl: true });
  expect(openView(state)!.side?.sub).toBe("p2");
  expect(k(state, "y")).toEqual([{ kind: "answer", session: "s1", ask: "q1", choice: "y" }]);
});
