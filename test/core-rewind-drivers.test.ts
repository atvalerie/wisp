import { expect, test } from "bun:test";
import type { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk";
import { claudeDriver } from "../src/core/claude.ts";
import { codexDriver } from "../src/core/codex.ts";
import type { DriverContext, DriverOutput } from "../src/core/driver.ts";
import { fakeCodex, heard, opened, until } from "./support/codex.ts";
import { tempDir } from "./support/harness.ts";

process.env.WISP_SYSTEMD = "off";

// Messages shaped as sdk.d.ts types them, cut to the fields read.
const init = (session: string) => ({
  type: "system",
  subtype: "init",
  model: "claude-main",
  permissionMode: "default",
  uuid: "i",
  session_id: session,
});
const assistant = (uuid: string, parent: string | null = null) => ({
  type: "assistant",
  parent_tool_use_id: parent,
  message: { id: `m-${uuid}`, model: "claude-main", content: [{ type: "text", text: "ok" }], usage: undefined },
  uuid,
  session_id: "cs",
});
const toolResult = (uuid: string) => ({
  type: "user",
  parent_tool_use_id: null,
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: "T1", content: "ok" }] },
  uuid,
  session_id: "cs",
});
const result = {
  type: "result",
  subtype: "success",
  is_error: false,
  result: "",
  errors: [],
  stop_reason: "end_turn",
  total_cost_usd: 0,
  duration_ms: 5,
  usage: { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  modelUsage: {},
  uuid: "r",
  session_id: "cs",
};

/** A Claude Code whose every start plays the next of `runs`, and keeps the options it was started with. */
function claudeRuns(runs: object[][], started: Record<string, unknown>[]) {
  return ((params: { prompt: AsyncIterable<unknown>; options: Record<string, unknown> }) => {
    started.push(params.options);
    const steps = runs[started.length - 1] ?? [];
    let closed = false;
    void (async () => {
      for await (const _ of params.prompt) {
      }
    })();
    const gen = (async function* () {
      await Bun.sleep(5);
      yield* steps;
      while (!closed) await Bun.sleep(5);
    })();
    return Object.assign(gen, {
      close: () => {
        closed = true;
      },
      interrupt: async () => {},
      getContextUsage: async () => Promise.reject(new Error("not in tests")),
    });
  }) as unknown as typeof sdkQuery;
}

function claudeWith(runs: object[][], more: Partial<DriverContext> = {}) {
  const dir = tempDir();
  const out: DriverOutput[] = [];
  const kept: string[] = [];
  const started: Record<string, unknown>[] = [];
  const ctx: DriverContext = {
    session: "s",
    agent: "a1",
    cwd: dir.path,
    blobs: dir.path,
    chosen: {},
    remember: (id) => kept.push(id),
    emit: (o) => out.push(o),
    ...more,
  };
  const driver = claudeDriver(ctx, { keepApiKey: false, query: claudeRuns(runs, started) });
  return { driver, out, kept, started, dir };
}

test("Claude's point is the last entry of the turn's own chain, said just before the turn ends", async () => {
  const s = claudeWith([
    [init("cs"), assistant("a1"), toolResult("u1"), assistant("a2"), assistant("sub", "T1"), result],
  ]);
  s.driver.prompt("go");
  await until(() => s.out.some((o) => o.type === "turn_ended"));
  const types = s.out.map((o) => o.type);
  expect(types.indexOf("conversation_point")).toBe(types.indexOf("turn_ended") - 1);
  // A subagent's messages are in a chain of their own: the kept turn ends at the agent's own last entry.
  expect(s.out.find((o) => o.type === "conversation_point")).toEqual({
    type: "conversation_point",
    conversation: "cs",
    at: "a2",
  });
  expect(s.started[0]!.resumeSessionAt).toBeUndefined();
  await s.driver.stop();
  s.dir[Symbol.dispose]();
});

test("a rewound Claude resumes a copy cut at the point, once, then goes on in that copy", async () => {
  const s = claudeWith(
    [
      [init("cs2"), assistant("b1"), result],
      [init("cs2"), assistant("b2"), result],
    ],
    {
      resume: "cs",
      fork: "a2",
    },
  );
  s.driver.prompt("again");
  await until(() => s.out.some((o) => o.type === "turn_ended"));
  expect(s.started[0]).toMatchObject({ resume: "cs", resumeSessionAt: "a2", forkSession: true });
  expect(s.kept).toEqual(["cs2"]);
  // A new folder makes Claude Code start again: it resumes the copy, whole.
  await s.driver.configure({ folders: ["/elsewhere"] });
  s.driver.prompt("more");
  await until(() => s.out.filter((o) => o.type === "turn_ended").length === 2);
  expect(s.started[1]!.resume).toBe("cs2");
  expect(s.started[1]!.resumeSessionAt).toBeUndefined();
  expect(s.started[1]!.forkSession).toBeUndefined();
  await s.driver.stop();
  s.dir[Symbol.dispose]();
});

test("Codex says each turn's id as its point, and a rewound one forks its thread after that turn", async () => {
  using dir = tempDir();
  const codex = fakeCodex({ "thread/fork": () => opened("t1") });
  const h = heard(dir.path, { resume: "old", fork: "turn7" });
  const driver = codexDriver(h.ctx, { keepApiKey: false, start: codex.start });
  driver.prompt("hi");
  await until(() => codex.count("turn/start") > 0);
  codex.started();
  expect(codex.last("thread/fork")).toMatchObject({ threadId: "old", lastTurnId: "turn7", excludeTurns: true });
  expect(codex.last("thread/fork").dynamicTools).toBeUndefined();
  expect(codex.count("thread/resume")).toBe(0);
  expect(h.kept).toEqual(["t1"]);
  codex.done();
  await until(() => h.all("turn_ended")[0]);
  const types = h.out.map((o) => o.type);
  expect(types.indexOf("conversation_point")).toBe(types.indexOf("turn_ended") - 1);
  expect(h.all("conversation_point")).toEqual([{ type: "conversation_point", conversation: "t1", at: "turn1" }]);
  await driver.stop();
});

test("a Codex that cannot fork the thread starts a fresh one and says so", async () => {
  using dir = tempDir();
  const codex = fakeCodex({
    "thread/fork": () => {
      throw new Error("no rollout found for thread id old");
    },
  });
  const h = heard(dir.path, { resume: "old", fork: "turn7" });
  const driver = codexDriver(h.ctx, { keepApiKey: false, start: codex.start });
  driver.prompt("hi");
  await until(() => codex.count("turn/start") > 0);
  expect(h.all("fresh")).toHaveLength(1);
  expect(codex.count("thread/start")).toBe(1);
  expect(h.kept).toEqual(["t1"]);
  await driver.stop();
});
