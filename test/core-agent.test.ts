import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Transcript } from "../src/client/transcript.ts";
import { claudeDriver } from "../src/core/claude.ts";
import { agentDefaults } from "../src/core/config.ts";
import { MODES as CLAUDE_MODES } from "../src/core/permission-modes.ts";
import type { Event } from "../src/protocol.ts";
import { COMMANDS, MODELS, MODES } from "./support/fake.ts";
import { type FakeCore, isEvent, startFake, tempDir, type Watched } from "./support/harness.ts";

let dir: ReturnType<typeof tempDir>;
let fake: FakeCore | undefined;

afterEach(async () => {
  await fake?.core.stop();
  fake = undefined;
  dir[Symbol.dispose]();
});

async function setup(extra: Parameters<typeof startFake>[1] = {}) {
  fake = await startFake(dir.path, extra);
  const c = await fake.client();
  return c;
}

async function created(c: Watched): Promise<string> {
  const { session } = await c.request({ type: "create_session", cwd: dir.path });
  await c.request({ type: "attach", session: session.id, from: 0 });
  return session.id;
}

async function turn(c: Watched, session: string, text: string) {
  const { seq } = await c.request({ type: "prompt", session, text });
  await c.waitFor(isEvent("agent_state", (e) => e.seq > seq && e.state === "ready"));
}

const settings = (events: Event[]) =>
  events.flatMap((e) =>
    e.type === "agent_model"
      ? [`${e.by.kind} model ${e.model}`]
      : e.type === "agent_effort"
        ? [`${e.by.kind} effort ${e.effort}`]
        : e.type === "agent_mode"
          ? [`${e.by.kind} mode ${e.mode}`]
          : [],
  );

test("agent_options lists the backend's models, modes and commands without starting a turn", async () => {
  dir = tempDir();
  const c = await setup();
  const id = await created(c);
  expect(await c.request({ type: "agent_options", session: id })).toEqual({
    type: "agent_options",
    models: MODELS,
    modes: MODES,
    commands: COMMANDS,
    profiles: [{ id: "default", available: true }],
  });
  expect(c.events().map((e) => e.type)).toEqual(["session_created", "agent_added"]);
});

test("a choice made before the first prompt is recorded, shown, and used when the agent starts", async () => {
  dir = tempDir();
  const c = await setup();
  const id = await created(c);
  await c.request({ type: "configure_agent", session: id, model: "fake-1", effort: "high", mode: "plan" });
  await turn(c, id, "hello");
  expect(fake!.factory.drivers[0]!.chosen).toEqual({ model: "fake-1", effort: "high", mode: "plan" });
  expect(settings(c.events())).toEqual(["user model fake-1", "user effort high", "user mode plan"]);
  const [info] = (await c.request({ type: "list_sessions" })).sessions;
  expect(info!.agents[0]).toMatchObject({ model: "fake-1", effort: "high", mode: "plan" });
  const view = new Transcript();
  for (const e of c.events()) view.apply({ type: "event", session: id, event: e });
  expect(view.agents.a1).toMatchObject({ model: "fake-1", effort: "high", mode: "plan" });
});

test("what the backend refuses is a bad_request, and nothing is recorded", async () => {
  dir = tempDir();
  const c = await setup();
  const id = await created(c);
  await expect(c.request({ type: "configure_agent", session: id, model: "nope" })).rejects.toMatchObject({
    code: "bad_request",
  });
  await expect(
    c.request({ type: "configure_agent", session: id, model: "fake-2", effort: "high" }),
  ).rejects.toMatchObject({ code: "bad_request" });
  await expect(c.request({ type: "configure_agent", session: id, mode: "yolo" })).rejects.toMatchObject({
    code: "bad_request",
  });
  await expect(c.request({ type: "configure_agent", session: id })).rejects.toMatchObject({ code: "bad_request" });
  expect(settings(c.events())).toEqual([]);
});

test("during a turn the mode can change but the model and effort cannot", async () => {
  dir = tempDir();
  const c = await setup();
  const id = await created(c);
  const { seq } = await c.request({ type: "prompt", session: id, text: "write" });
  await c.waitFor(isEvent("asked"));
  await expect(c.request({ type: "configure_agent", session: id, model: "fake-2" })).rejects.toMatchObject({
    code: "turn_running",
  });
  await expect(c.request({ type: "configure_agent", session: id, effort: "low" })).rejects.toMatchObject({
    code: "turn_running",
  });
  await c.request({ type: "configure_agent", session: id, mode: "plan" });
  await c.waitFor(isEvent("agent_mode", (e) => e.by.kind === "user"));
  expect(fake!.factory.drivers[0]!.configured).toEqual([{ mode: "plan" }]);
  expect(settings(c.events().filter((e) => e.seq > seq))).toEqual([
    "agent model fake-1",
    "agent mode default",
    "user mode plan",
  ]);
  await c.request({ type: "cancel", session: id });
});

test("a choice survives a core restart, and the backend leaving plan mode is kept too", async () => {
  dir = tempDir();
  let c = await setup();
  const id = await created(c);
  await c.request({ type: "configure_agent", session: id, model: "fake-2", mode: "plan" });
  const { seq } = await c.request({ type: "prompt", session: id, text: "planned" });
  const asked = await c.waitFor(isEvent("asked"));
  await c.request({
    type: "answer",
    session: id,
    ask: asked.type === "event" && asked.event.type === "asked" ? asked.event.ask : "",
    choice: "allow",
  });
  await c.waitFor(isEvent("agent_state", (e) => e.seq > seq && e.state === "ready"));
  expect(settings(c.events()).slice(-1)).toEqual(["agent mode default"]);
  c.close();
  await fake!.core.stop();
  c = await setup();
  await c.request({ type: "attach", session: id, from: 0 });
  await turn(c, id, "hello");
  expect(fake!.factory.drivers[0]!.chosen).toEqual({ model: "fake-2", mode: "default" });
  await c.request({ type: "configure_agent", session: id, effort: null });
  await c.waitFor(isEvent("agent_effort"));
  expect(settings(c.events()).at(-1)).toBe("user effort null");
});

test("the backend's own mode is shown but not kept as a choice until someone chooses", async () => {
  dir = tempDir();
  let c = await setup();
  const id = await created(c);
  await turn(c, id, "hello");
  c.close();
  await fake!.core.stop();
  c = await setup();
  await c.request({ type: "attach", session: id, from: 0 });
  await turn(c, id, "hello");
  expect(fake!.factory.drivers[0]!.ctx.chosen).toEqual({});
  expect((await c.request({ type: "list_sessions" })).sessions[0]!.agents[0]).toMatchObject({
    model: "fake-1",
    mode: "default",
  });
});

test("defaults from the config are recorded by the core for new sessions", async () => {
  dir = tempDir();
  const c = await setup({ defaults: { model: "fake-2", mode: "plan" } });
  const id = await created(c);
  await c.waitFor(isEvent("agent_mode"));
  expect(settings(c.events())).toEqual(["core model fake-2", "core mode plan"]);
  await turn(c, id, "hello");
  expect(fake!.factory.drivers[0]!.chosen).toEqual({ model: "fake-2", mode: "plan" });
});

test("[agent] in the config gives the defaults, and the bypass mode needs the flag", () => {
  dir = tempDir();
  const path = join(dir.path, "config.toml");
  expect(agentDefaults(path, false)).toEqual({ defaults: {}, problems: [] });
  writeFileSync(
    path,
    '[theme]\nx = 1\n[agent]\nmodel = "opus"\neffort = "high"\nmode = "bypassPermissions"\ncolor = "red"\n',
  );
  expect(agentDefaults(path, false)).toEqual({
    defaults: { model: "opus", effort: "high" },
    problems: ["agent.mode bypassPermissions needs [core] yolo = true", "unknown key agent.color"],
  });
  expect(agentDefaults(path, true).defaults).toEqual({ model: "opus", effort: "high", mode: "bypassPermissions" });
  writeFileSync(path, "[agent\n");
  expect(agentDefaults(path, false).problems).toHaveLength(1);
});

test("the Claude driver refuses an unknown effort, and yolo on a core without it, before starting anything", async () => {
  dir = tempDir();
  const ctx = { session: "s", agent: "a1", cwd: dir.path, blobs: dir.path, chosen: {}, remember() {}, emit() {} };
  const driver = claudeDriver(ctx, { keepApiKey: false });
  await expect(driver.configure({ effort: "extreme" })).rejects.toThrow("effort must be one of");
  await expect(driver.configure({ mode: "bypassPermissions" })).rejects.toThrow("yolo is off on this core");
  expect(await driver.configure({ mode: "plan", effort: null })).toEqual({ mode: "plan", effort: null });
  const allowed = claudeDriver(ctx, { keepApiKey: false, allowBypass: true });
  expect(await allowed.configure({ mode: "bypassPermissions" })).toEqual({ mode: "bypassPermissions" });
  expect(CLAUDE_MODES.map((m) => m.id)).toEqual([
    "default",
    "acceptEdits",
    "plan",
    "auto",
    "dontAsk",
    "bypassPermissions",
  ]);
});

test("a session created like another copies its choices, recorded by the person who asked", async () => {
  dir = tempDir();
  const c = await setup({ defaults: { model: "fake-2", mode: "plan" } });
  const first = await created(c);
  await c.request({ type: "configure_agent", session: first, model: "fake-1", effort: "high" });
  const { session } = await c.request({ type: "create_session", cwd: dir.path, like: first });
  await c.request({ type: "attach", session: session.id, from: 0 });
  await c.waitFor((u) => u.type === "event" && u.session === session.id && u.event.type === "agent_mode");
  const own = c.seen.flatMap((u) => (u.type === "event" && u.session === session.id ? [u.event] : []));
  // The first session's mode came from the defaults, but it is that session's choice now.
  expect(settings(own)).toEqual(["user model fake-1", "user effort high", "user mode plan"]);
  const [info] = (await c.request({ type: "list_sessions" })).sessions.filter((s) => s.id === session.id);
  expect(info!.agents[0]).toMatchObject({ model: "fake-1", effort: "high", mode: "plan" });
  await turn(c, session.id, "hello");
  expect(fake!.factory.drivers.at(-1)!.chosen).toEqual({ model: "fake-1", effort: "high", mode: "plan" });
});

test("a session created like one that is gone starts with the defaults and no error", async () => {
  dir = tempDir();
  const c = await setup({ defaults: { mode: "plan" } });
  const { session } = await c.request({ type: "create_session", cwd: dir.path, like: "nosuchsession" });
  expect(session.agents[0]).toMatchObject({ mode: "plan" });
  expect(session.agents[0]!.model).toBeUndefined();
});
