import { afterEach, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk";
import { ASK_AGENT, agentGuard } from "../src/core/agent-tools.ts";
import { claudeDriver } from "../src/core/claude.ts";
import { codexDriver } from "../src/core/codex.ts";
import { CrossAgents } from "../src/core/cross-agents.ts";
import type { Driver, DriverContext } from "../src/core/driver.ts";
import { fakeCodex, until } from "./support/codex.ts";
import { fakeDriver } from "./support/fake.ts";
import { type FakeCore, isEvent, startFake, tempDir, type Watched } from "./support/harness.ts";

process.env.WISP_SYSTEMD = "off";

let dir: ReturnType<typeof tempDir>;
let fake: FakeCore | undefined;
afterEach(async () => {
  await fake?.core.stop();
  fake = undefined;
  dir[Symbol.dispose]();
});

/** The scripted driver, with the modes it has no script for let through and kept. */
function scripted(ctx: DriverContext, modes: (string | null | undefined)[]): Driver {
  const driver = fakeDriver(ctx);
  const { configure } = driver;
  driver.configure = ({ mode, ...rest }) => {
    modes.push(mode);
    return configure(rest);
  };
  return driver;
}

type Made = { backend: string; ctx: DriverContext; driver: Driver };

/** A core with an account of each agent. Every driver is scripted unless `make` gives one. */
async function setup(
  first: "claude" | "codex",
  make: (backend: string, ctx: DriverContext) => Driver | undefined = () => undefined,
) {
  dir = tempDir();
  const codexDir = join(dir.path, "codex");
  mkdirSync(codexDir);
  const made: Made[] = [];
  const modes: (string | null | undefined)[] = [];
  fake = await startFake(join(dir.path, "core"), {
    profiles: [
      { id: "gpt", agent: "codex", dir: codexDir },
      { id: "full-gpt", agent: "codex", dir: codexDir },
    ],
    switchOnLimit: true,
    switchOrder: ["full-gpt", "default", "gpt"],
    defaults: { profile: first === "codex" ? "gpt" : "default", model: "fake-1", mode: "acceptEdits" },
    makeDriver: (backend, ctx) => {
      const driver = make(backend, ctx) ?? scripted(ctx, modes);
      made.push({ backend, ctx, driver });
      return driver;
    },
  });
  const c = await fake.client();
  const { session } = await c.request({ type: "create_session", cwd: dir.path });
  await c.request({ type: "attach", session: session.id, from: 0 });
  await c.waitFor(isEvent("agent_profile"));
  return { c, session: session.id, made, modes };
}

const of = (c: Watched, type: string) => c.events().filter((e) => e.type === type) as any[];
const signal = () => new AbortController().signal;

/** Runs a prompt that stays open, so the agent can be asked for another while it works. */
async function working(c: Watched, session: string) {
  await c.request({ type: "prompt", session, text: "hang" });
  await c.waitFor(isEvent("agent_state", (e) => e.state === "working"));
}

test("switch on limit stays with the same agent", async () => {
  const { c, session } = await setup("codex");
  await c.request({ type: "configure_agent", session, profile: "full-gpt" });
  await c.request({ type: "prompt", session, text: "heavy" });
  await c.waitFor(isEvent("message", (e) => e.text === "Done on gpt"));
  expect(of(c, "agent_profile").at(-1)).toMatchObject({ profile: "gpt", by: { kind: "core" } });
});

test("another agent's task is a subagent of the session: its work, its question and its reply", async () => {
  const { c, session, made, modes } = await setup("claude");
  await working(c, session);
  const { agents } = made[0]!.ctx;
  const run = agents!.run({ agent: "codex", prompt: "write\nmore" }, { call: "c1", mode: "default", signal: signal() });
  const asked = (await c.waitFor(isEvent("asked"))) as any;
  const started = of(c, "subagent_started")[0];
  expect(started).toMatchObject({ kind: "Codex", description: "write", call: "c1" });
  expect(asked.event.subagent).toBe(started.subagent);
  await c.request({ type: "answer", session, ask: asked.event.ask, choice: "allow" });
  const reply = await run;
  expect(reply.ok).toBe(true);
  expect(reply.text).toMatch(/^Done\.\n\n\(Codex, continue: codex-\w+\)$/);
  // The full account goes last, and the other agent has none of wisp's tools for files, threads or agents.
  expect(made[1]).toMatchObject({
    backend: "codex",
    ctx: { child: true, chosen: { profile: "gpt", mode: "default" } },
  });
  expect([made[1]!.ctx.agents, made[1]!.ctx.files, made[1]!.ctx.threads]).toEqual([undefined, undefined, undefined]);
  await until(() => of(c, "subagent_ended")[0]);
  expect(of(c, "subagent_ended")[0]).toMatchObject({ outcome: "completed", summary: "Done.", usage: { toolUses: 1 } });
  // The session's own state and turn are untouched by the child's.
  expect(of(c, "turn_ended")).toHaveLength(0);
  expect((await c.request({ type: "list_sessions" })).sessions[0]!.agents).toHaveLength(1);
  const id = reply.text.match(/continue: (\S+)\)/)![1]!;
  const again = await agents!.run(
    { agent: "codex", prompt: "hello", continue: id },
    { call: "c2", mode: "plan", signal: signal() },
  );
  expect(again.text).toStartWith("Hello");
  expect(made).toHaveLength(2);
  // Under plan mode it only reads.
  expect(modes).toEqual(["default", "dontAsk"]);
  await c.request({ type: "cancel", session });
});

test("a cancel stops the other agent, and what cannot be asked says why", async () => {
  const { c, session, made } = await setup("claude");
  await working(c, session);
  const { agents } = made[0]!.ctx;
  const o = { call: undefined, mode: "default", signal: signal() };
  expect((await agents!.run({ agent: "claude", prompt: "x" }, o)).text).toContain("You are Claude yourself");
  expect((await agents!.run({ agent: "gemini", prompt: "x" }, o)).text).toContain("No other agent is named gemini");
  expect((await agents!.run({ agent: "codex", prompt: "x", continue: "no" }, o)).text).toContain(
    "There is no agent no",
  );
  expect((await agents!.run({ agent: "codex", prompt: "x", model: "nope" }, o)).ok).toBe(false);
  const stop = new AbortController();
  const run = agents!.run({ agent: "gpt", prompt: "hang" }, { ...o, signal: stop.signal });
  await until(() => of(c, "subagent_started").length === 2);
  await Bun.sleep(20);
  stop.abort();
  expect(await run).toEqual({ ok: false, text: "Codex was stopped." });
  await until(() => of(c, "subagent_ended").at(-1)?.outcome === "stopped");
  await c.request({ type: "cancel", session });
});

test("Codex asks Claude through its tool, and Claude's question reaches the person", async () => {
  const codex = fakeCodex();
  const { c, session, made } = await setup("codex", (backend, ctx) =>
    backend === "codex" ? codexDriver(ctx, { keepApiKey: false, start: codex.start }) : undefined,
  );
  await c.request({ type: "prompt", session, text: "ask claude" });
  await until(() => codex.count("turn/start"));
  codex.started();
  expect(codex.last("thread/start").dynamicTools.map((t: any) => t.name)).toContain("ask_agent");
  const args = { agent: "claude", prompt: "write" };
  codex.notify("item/started", {
    item: { id: "k", type: "dynamicToolCall", tool: "ask_agent", arguments: args, status: "inProgress" },
  });
  const reply = codex.ask("item/tool/call", { callId: "k", tool: "ask_agent", arguments: args });
  // It spends another account, so the person is asked first.
  const first = (await c.waitFor(isEvent("asked"))) as any;
  expect(first.event.title).toBe("ask claude: write");
  await c.request({ type: "answer", session, ask: first.event.ask, choice: "allow" });
  const second = (await c.waitFor(isEvent("asked", (e) => e.ask !== first.event.ask))) as any;
  await c.request({ type: "answer", session, ask: second.event.ask, choice: "allow" });
  expect((await reply).contentItems[0].text).toStartWith("Done.");
  expect(made.map((m) => m.backend)).toEqual(["codex", "claude"]);
  await until(() => of(c, "subagent_ended")[0]);
  expect(of(c, "subagent_started")[0]).toMatchObject({ kind: "Claude", call: "k" });
  // One of Codex's own subagents cannot ask.
  const theirs = await codex.ask("item/tool/call", {
    threadId: "kid",
    callId: "z",
    tool: "ask_agent",
    arguments: args,
  });
  expect(theirs.success).toBe(false);
  codex.done();
  await c.waitFor(isEvent("turn_ended"));
});

test("Claude asks Codex through its tool, and its own subagents cannot", async () => {
  const codex = fakeCodex();
  let options: any;
  const query = ((params: { options: unknown }) => {
    options = params.options;
    let closed = false;
    // biome-ignore lint/correctness/useYield: a Claude Code that says nothing until it is closed
    const gen = (async function* () {
      while (!closed) await Bun.sleep(5);
    })();
    return Object.assign(gen, {
      close: () => {
        closed = true;
      },
      interrupt: async () => {},
      getContextUsage: () => Promise.reject(new Error("not in tests")),
    });
  }) as unknown as typeof sdkQuery;
  const { c, session, made } = await setup("claude", (backend, ctx) =>
    backend === "codex"
      ? codexDriver(ctx, { keepApiKey: false, start: codex.start })
      : claudeDriver(ctx, { keepApiKey: false, query }),
  );
  await c.request({ type: "prompt", session, text: "ask codex" });
  await until(() => options);
  const tool = options.mcpServers.wisp.instance._registeredTools.ask_agent;
  const reply = tool.handler({ agent: "codex", prompt: "look" }, {});
  const asked = (await c.waitFor(isEvent("asked"))) as any;
  await c.request({ type: "answer", session, ask: asked.event.ask, choice: "allow" });
  await until(() => codex.count("turn/start"));
  codex.started();
  codex.item({ id: "m", type: "agentMessage", text: "looked" });
  codex.done();
  expect((await reply).content[0].text).toStartWith("looked\n\n(Codex, continue: ");
  await until(() => of(c, "subagent_ended")[0]);
  expect(of(c, "message")[0]).toMatchObject({ text: "looked", subagent: of(c, "subagent_started")[0].subagent });
  expect(codex.last("thread/start").dynamicTools ?? []).toEqual([]);
  expect(made).toHaveLength(2);
  const input = { hook_event_name: "PreToolUse", tool_name: ASK_AGENT, tool_input: {} };
  const guard = (more: object) => agentGuard({ ...input, ...more } as never, undefined, { signal: signal() });
  expect(await guard({})).toEqual({});
  expect(await guard({ agent_id: "x" })).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
});

test("a gateway account of the same program can be asked, the agent's own accounts cannot", async () => {
  const profiles = [
    { id: "default", backend: "claude", available: true },
    { id: "work", backend: "claude", available: true },
    { id: "fw", backend: "claude", gateway: "nexus", available: true },
  ];
  const cross = new CrossAgents({
    backend: "claude",
    profile: () => "default",
    emit() {},
    refused: () => undefined,
    profiles: () => profiles,
    backendAt: () => "claude",
    atLimit: () => false,
    folders: () => undefined,
    makeDriver: () => {
      throw new Error("not started here");
    },
    limits() {},
    limited() {},
  });
  expect(cross.refused()).toBeUndefined();
  const o = { call: undefined, mode: "default", signal: signal() };
  expect((await cross.run({ agent: "work", prompt: "x" }, o)).text).toBe(
    "No other agent is named work. These can be asked: fw.",
  );
});

test("a gateway account's subagent is named for the account, and its model shown while it works", async () => {
  const profiles = [
    { id: "default", backend: "claude", available: true },
    { id: "nexus", backend: "claude", gateway: "nexus", available: true },
  ];
  const seen: any[] = [];
  const cross = new CrossAgents({
    backend: "claude",
    profile: () => "default",
    emit: (out) => seen.push(out),
    refused: () => undefined,
    profiles: () => profiles,
    backendAt: () => "claude",
    atLimit: () => false,
    folders: () => undefined,
    makeDriver: (_backend, own) =>
      ({
        configure: async () => {},
        prompt() {
          own.emit({ type: "agent_model", model: "deepseek-fast" });
          own.emit({ type: "message", id: "m1", text: "done" } as never);
          own.emit({ type: "turn_ended", reason: "completed" } as never);
        },
        cancel() {},
        stop: async () => {},
      }) as unknown as Driver,
    limits() {},
    limited() {},
  });
  const o = { call: undefined, mode: "default", signal: signal() };
  const first = await cross.run({ agent: "nexus", prompt: "look" }, o);
  expect(seen.find((e) => e.type === "subagent_started")).toMatchObject({ kind: "nexus" });
  expect(seen.filter((e) => e.type === "subagent_model")).toMatchObject([{ model: "deepseek-fast" }]);
  // Going on with it, the model is known from the start.
  const id = first.text.match(/continue: (\S+)\)/)![1]!;
  seen.length = 0;
  await cross.run({ agent: "nexus", prompt: "more", continue: id }, o);
  expect(seen.find((e) => e.type === "subagent_started")).toMatchObject({ kind: "nexus", model: "deepseek-fast" });
  expect(seen.filter((e) => e.type === "subagent_model")).toEqual([]);
});

test("a session on a gateway account can ask the program's own account by its name", async () => {
  const profiles = [
    { id: "default", backend: "claude", available: true },
    { id: "nexus", backend: "claude", gateway: "nexus", available: true },
    { id: "fw", backend: "claude", gateway: "nexus", available: true },
  ];
  const started: string[] = [];
  const cross = new CrossAgents({
    backend: "claude",
    profile: () => "nexus",
    emit() {},
    refused: () => undefined,
    profiles: () => profiles,
    backendAt: () => "claude",
    atLimit: () => false,
    folders: () => undefined,
    makeDriver: (_backend, own) => {
      started.push(own.chosen.profile!);
      return {
        configure: async () => {},
        prompt() {
          own.emit({ type: "turn_ended", reason: "completed" } as never);
        },
        cancel() {},
        stop: async () => {},
      } as unknown as Driver;
    },
    limits() {},
    limited() {},
  });
  const o = { call: undefined, mode: "default", signal: signal() };
  expect((await cross.run({ agent: "claude", prompt: "look" }, o)).ok).toBe(true);
  expect(started).toEqual(["default"]);
  expect((await cross.run({ agent: "nexus", prompt: "x" }, o)).text).toBe(
    "No other agent is named nexus. These can be asked: default, fw.",
  );
});
