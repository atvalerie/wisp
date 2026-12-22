import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { connect } from "../src/client/connection.ts";
import type { EventBody } from "../src/protocol.ts";
import { startLink } from "../src/tui/link.ts";
import { loadRemembered, saveRemembered, startChoice } from "../src/tui/remember.ts";
import { resolve } from "../src/tui/settings.ts";
import { applyUpdate, initialState, openAgent, type State } from "../src/tui/state.ts";
import { type FakeCore, startFake, tempDir } from "./support/harness.ts";
import { NOW, opened, session, testState } from "./support/tui.ts";

/** An event this person made here, live. */
function chose(state: State, body: EventBody, seq: number, device?: { id: string; name: string }) {
  const by = { kind: "user" as const, name: "ada", ...(device ? { device } : {}) };
  applyUpdate(state, "s1", { type: "event", session: "s1", event: { seq, at: NOW, by, ...body } });
}

const DEFAULTS = {
  type: "agent_defaults" as const,
  backend: "claude",
  model: "fake-1",
  mode: "default",
  profile: "default",
};

function chosenHere(): State {
  const state = testState(100, 20);
  state.agentDefaults = { claude: DEFAULTS };
  opened(state, session("s1", "/home/ada/x", "t", 1));
  return state;
}

test("a mode, model and effort chosen in a session are what the next new session starts with, after a restart", () => {
  const dir = tempDir();
  const path = join(dir.path, "choices.json");
  const state = chosenHere();
  let saves = 0;
  state.onRemember = () => {
    saves++;
    saveRemembered(state.remembered, path);
  };
  chose(state, { type: "agent_mode", agent: "a1", mode: "plan" }, 10);
  chose(state, { type: "agent_model", agent: "a1", model: "fake-2" }, 11);
  chose(state, { type: "agent_effort", agent: "a1", effort: "low" }, 12);
  expect(saves).toBe(3);
  const restarted = testState(100, 20);
  restarted.agentDefaults = { claude: DEFAULTS };
  restarted.remembered = loadRemembered(path);
  expect(restarted.remembered).toEqual({ "": { "": { mode: "plan", model: "fake-2", effort: "low" } } });
  const agent = openAgent(restarted)!;
  expect([agent.mode, agent.model, agent.effort]).toEqual(["plan", "fake-2", "low"]);
});

test("yolo is never remembered: the mode before it stays, and the default forgets", () => {
  const state = chosenHere();
  chose(state, { type: "agent_mode", agent: "a1", mode: "plan" }, 10);
  chose(state, { type: "agent_mode", agent: "a1", mode: "bypassPermissions" }, 11);
  expect(startChoice(state, undefined)).toEqual({ mode: "plan" });
  chose(state, { type: "agent_mode", agent: "a1", mode: "default" }, 12);
  expect(startChoice(state, undefined)).toEqual({});
  expect(loadRemembered(join(tempDir().path, "none.json"))).toEqual({});
});

test("each agent keeps its own model and effort: a new Codex session never starts on Claude's", () => {
  const state = chosenHere();
  chose(state, { type: "agent_model", agent: "a1", model: "fake-2" }, 10);
  chose(state, { type: "agent_added", agent: "a1", backend: "codex" }, 11);
  chose(state, { type: "agent_model", agent: "a1", model: "gpt-big" }, 12);
  expect(startChoice(state, undefined, "claude")).toEqual({ model: "fake-2" });
  expect(startChoice(state, undefined, "codex")).toEqual({ model: "gpt-big" });
  expect(startChoice(state, "lab", "codex")).toEqual({});
  state.open = undefined;
  state.agentDefaults = { codex: { ...DEFAULTS, backend: "codex", model: "gpt-small", profile: "gpt" } };
  expect(openAgent(state)).toMatchObject({ backend: "codex", model: "gpt-big" });
});

test("old events, other people's and other devices' choices are history, not choices", () => {
  const state = chosenHere();
  state.startedAt = NOW + 1;
  chose(state, { type: "agent_mode", agent: "a1", mode: "plan" }, 10);
  state.startedAt = 0;
  chose(state, { type: "agent_mode", agent: "a1", mode: "plan" }, 11, { id: "phone", name: "phone" });
  applyUpdate(state, "s1", {
    type: "event",
    session: "s1",
    event: { seq: 12, at: NOW, by: { kind: "user", name: "bob" }, type: "agent_mode", agent: "a1", mode: "plan" },
  });
  expect(state.remembered).toEqual({});
});

test("a remembered model or mode the core no longer offers falls back to the default", () => {
  const state = chosenHere();
  state.remembered = { "": { "": { mode: "gone", model: "gone-model" }, lab: { mode: "plan" } } };
  state.modes = { claude: [{ id: "default", name: "Ask", description: "" }] };
  state.choices.set("s1", {
    models: [{ id: "fake-1", name: "Fake 1", description: "", efforts: [] }],
    modes: [],
    commands: [],
  });
  expect(startChoice(state, undefined)).toEqual({});
  expect(startChoice(state, "lab")).toEqual({});
  state.modes = { claude: [{ id: "plan", name: "Plan", description: "" }] };
  expect(startChoice(state, "lab")).toEqual({ mode: "plan" });
});

let fake: FakeCore | undefined;
const stops: (() => void)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) stop();
  await fake?.core.stop();
  fake = undefined;
});

test("a new session is created with the remembered choices, and one the core refuses quietly leaves the default", async () => {
  const dir = tempDir();
  fake = await startFake(dir.path);
  const state = initialState(resolve({}).settings, { width: 100, height: 20 }, dir.path, "/nowhere");
  const link = startLink(state, { connect: () => connect(fake!.socket, "test ui"), changed: () => {} });
  stops.push(() => link.stop());
  for (let waited = 0; waited < 3000 && state.connection.state !== "connected"; waited += 10) await Bun.sleep(10);
  state.remembered = { "": { "": { mode: "plan", model: "gone-model", effort: "low" } } };
  await link.run({ kind: "prompt", cwd: dir.path, text: "hello" });
  const agent = () => (state.open ? Object.values(state.views.get(state.open)?.transcript.agents ?? {})[0] : undefined);
  for (let waited = 0; waited < 3000 && agent()?.mode !== "plan"; waited += 10) await Bun.sleep(10);
  expect(agent()?.mode).toBe("plan");
  expect(agent()?.effort).toBe("low");
  expect(agent()?.model).not.toBe("gone-model");
  expect(state.notice?.text ?? "").not.toContain("gone-model");
});
