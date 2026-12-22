import { expect, test } from "bun:test";
import { handle } from "../src/tui/input.ts";
import { key } from "../src/tui/keys.ts";
import { filesListed } from "../src/tui/mentions.ts";
import type { State } from "../src/tui/state.ts";
import { feed, HOME, opened, session, shot, testState } from "./support/tui.ts";

const usage = { input: 3, output: 5, cacheRead: 0, cacheWrite: 0, durationMs: 900 };
const typeText = (state: State, text: string) =>
  [...text].flatMap((c) => handle(state, { type: "key", key: key(c, { text: c }) }) || []);

function shared() {
  const state = testState(90, 24, { layout: { sidebarShown: false } });
  opened(state, session("s1", `${HOME}/x`, "x", 1));
  state.profiles = [
    { id: "default", available: true },
    { id: "gpt", available: true, backend: "codex" },
  ];
  feed(state, "s1", [
    { type: "prompt", agent: "a1", text: "first" },
    { type: "message", agent: "a1", id: "m1", text: "Did it." },
    { type: "turn_ended", agent: "a1", reason: "completed", usage },
  ]);
  return state;
}

test("a prompt says who it went to once both agents have had a turn", () => {
  const state = shared();
  expect(shot(state).text).not.toContain("to Claude");
  state.choices.set("s1", { models: [], modes: [], commands: [] });
  feed(state, "s1", [
    { type: "agent_added", agent: "a2", backend: "codex" },
    { type: "agent_model", agent: "a2", model: "gpt-big" },
    { type: "agent_addressed", agent: "a2" },
    { type: "prompt", agent: "a2", text: "@codex check it" },
  ]);
  const s = shot(state);
  expect(s.text).toMatch(/ada +to Claude first/);
  expect(s.text).toMatch(/ada +to Codex @codex check it/);
  expect(s.grid.roleOf("to Codex")).toBe("textMute");
  // The bar shows the agent prompts go to, and the other's models are asked for again.
  expect(s.text).toContain("gpt-big");
  expect(state.choices.has("s1")).toBe(false);
  feed(state, "s1", [
    { type: "prompt_queued", agent: "a2", queued: "q1", text: "to codex" },
    { type: "prompt_queued", agent: "a1", queued: "q2", text: "to claude" },
    { type: "agent_state", agent: "a1", state: "failed", message: "gone" },
  ]);
  const { text } = shot(state);
  expect(text.indexOf("↳ to codex")).toBeLessThan(text.indexOf("↳ to claude"));
  expect(text).toContain("↳ to claude");
  expect(text).toContain("Claude failed: gone");
});

test("@ at the start of a prompt lists the agents over the files, and nowhere else", () => {
  const state = shared();
  typeText(state, "@c");
  expect(state.panel!.rows!.map((r) => r.label)).toEqual(["claude", "codex"]);
  filesListed(state, "c", [{ path: "core.ts", dir: false }]);
  expect(state.panel!.rows!.map((r) => r.label)).toEqual(["claude", "codex", "core.ts"]);
  expect(shot(state).text).toContain("ask Codex, here");
  typeText(state, "o");
  expect(state.panel!.rows!.map((r) => r.label)).toEqual(["codex"]);
  handle(state, { type: "key", key: key("tab") });
  expect(state.editor.text).toBe("@codex ");
  typeText(state, "see @c");
  expect(state.panel!.rows).toBeUndefined();
  const alone = shared();
  alone.profiles = [{ id: "default", available: true }];
  typeText(alone, "@c");
  expect(alone.panel!.rows).toBeUndefined();
});
