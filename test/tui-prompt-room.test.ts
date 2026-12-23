import { expect, test } from "bun:test";
import { DEFAULTS } from "../src/tui/defaults.ts";
import { handle } from "../src/tui/input.ts";
import { key } from "../src/tui/keys.ts";
import { filesListed } from "../src/tui/mentions.ts";
import { geometry } from "../src/tui/views/frame.ts";
import { feed, HOME, opened, session, shot, testState } from "./support/tui.ts";

const ROOMY = { layout: { promptPadding: 1, promptRule: true } };
const usage = { input: 3, output: 5, cacheRead: 0, cacheWrite: 0, costUsd: 0.001, durationMs: 900 };
const typeText = (state: ReturnType<typeof testState>, text: string) =>
  text.split("").flatMap((c) => handle(state, { type: "key", key: key(c, { text: c }) }));

function roomy(width = 100, height = 24, layout: Record<string, unknown> = {}) {
  const state = testState(width, height, { layout: { ...ROOMY.layout, ...layout } });
  opened(state, session("s1", `${HOME}/x`, "tidy", 1));
  feed(state, "s1", [
    { type: "prompt", agent: "a1", text: "hello" },
    { type: "message", agent: "a1", id: "m1", text: "Hi." },
    { type: "turn_ended", agent: "a1", reason: "completed", usage },
  ]);
  return state;
}
const bottom = (state: ReturnType<typeof testState>, rows: number) => shot(state).grid.rows().slice(-rows).join("\n");

test("the prompt has a blank row above and below its text, and a rule sets the status line apart", () => {
  const state = roomy();
  expect(bottom(state, 6)).toMatchSnapshot();
  const g = geometry(state);
  expect(g.promptTop).toBe(19);
  expect(g.prompt.y).toBe(20);
  expect(g.promptRule).toBe(22);
  expect(shot(state).grid.cursor?.y).toBe(20);
});

test("the default is a rule with no padding, and zeros give the old compact look back", () => {
  expect(DEFAULTS.layout).toMatchObject({ promptPadding: 0, promptRule: true });
  const ruled = geometry(roomy(100, 24, { promptPadding: 0, promptRule: true }));
  expect(ruled.prompt.y).toBe(21);
  expect(ruled.promptRule).toBe(22);
  expect(geometry(roomy(100, 24)).prompt.y).toBe(20);
  const compact = roomy(100, 24, { promptPadding: 0, promptRule: false });
  expect(geometry(compact).prompt.y).toBe(22);
  expect(geometry(compact).promptRule).toBeUndefined();
  expect(bottom(compact, 3)).toMatchSnapshot();
});

test("a picker takes the status line's place under the padded prompt, with no second rule", () => {
  const state = roomy();
  typeText(state, "/mo");
  expect(state.panel).toBeDefined();
  const g = geometry(state);
  expect(g.promptRule).toBeUndefined();
  expect(bottom(state, 10)).toMatchSnapshot();
});

test("queued prompts sit above the padded box and the file list below it", () => {
  const state = roomy();
  feed(state, "s1", [
    { type: "prompt", agent: "a1", text: "again" },
    { type: "prompt_queued", agent: "a1", queued: "q1", text: "second prompt" },
  ]);
  const g = geometry(state);
  expect(g.queue!.y).toBe(g.promptTop - 2);
  expect(bottom(state, 8)).toMatchSnapshot();
  feed(state, "s1", [
    { type: "turn_ended", agent: "a1", reason: "completed", usage },
    { type: "prompt_unqueued", agent: "a1", queued: "q1" },
  ]);
  typeText(state, "@s");
  filesListed(state, "s", [
    { path: "src", dir: true },
    { path: "styles.css", dir: false },
  ]);
  expect(bottom(state, 9)).toMatchSnapshot();
});

test("a short terminal drops the padding first, then the rule, so the transcript keeps six rows", () => {
  const rows = (height: number) => {
    const g = geometry(roomy(100, height));
    return { pane: g.pane.height, pad: g.prompt.y - g.promptTop, rule: g.promptRule !== undefined };
  };
  expect(rows(12)).toEqual({ pane: 6, pad: 1, rule: true });
  expect(rows(11)).toEqual({ pane: 7, pad: 0, rule: true });
  expect(rows(10)).toEqual({ pane: 6, pad: 0, rule: true });
  expect(rows(9)).toEqual({ pane: 6, pad: 0, rule: false });
  expect(rows(8)).toEqual({ pane: 5, pad: 0, rule: false });
});

test("a prompt the agent took during its turn shows between the call before it and the answer after it", () => {
  const state = roomy();
  feed(state, "s1", [
    { type: "prompt", agent: "a1", text: "build it" },
    { type: "prompt_queued", agent: "a1", queued: "q1", text: "and test it" },
    { type: "tool_call", agent: "a1", call: "c1", name: "Bash", title: "Bash: make", input: { command: "make" } },
    { type: "tool_result", agent: "a1", call: "c1", ok: true, text: "made" },
    { type: "prompt_taken", agent: "a1", queued: "q1", text: "and test it" },
    { type: "message", agent: "a1", id: "m2", text: "Built and tested." },
  ]);
  const rows = shot(state).grid.rows();
  const at = (text: string) => rows.findIndex((r) => r.includes(text));
  expect(at("Bash: make")).toBeGreaterThan(0);
  expect(at("Bash: make")).toBeLessThan(at("and test it"));
  expect(at("and test it")).toBeLessThan(at("Built and tested."));
  expect(rows[at("and test it")]).toContain("ada");
  expect(state.views.get("s1")!.transcript.agents.a1!.queue).toEqual([]);
});
