import { expect, test } from "bun:test";
import type { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk";
import { claudeDriver } from "../src/core/claude.ts";
import type { Driver, DriverOutput } from "../src/core/driver.ts";
import { tempDir } from "./support/harness.ts";

// Messages shaped as sdk.d.ts types them, cut to the fields read.
const S = { uuid: "u", session_id: "cs" };
const init = { type: "system", subtype: "init", model: "claude-main", permissionMode: "default", ...S };
const assistant = (id: string, content: unknown[]) => ({
  type: "assistant",
  parent_tool_use_id: null,
  message: { id, model: "claude-main", content, usage: undefined },
  ...S,
});
const toolResult = (call: string) => ({
  type: "user",
  parent_tool_use_id: null,
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: call, content: "ok" }] },
  ...S,
});
const requestStart = (id: string) => ({
  type: "stream_event",
  parent_tool_use_id: null,
  event: { type: "message_start", message: { id, model: "claude-main", usage: { input_tokens: 1 } } },
  ...S,
});
const result = (uuids: string[] | undefined, subtype = "success") => ({
  type: "result",
  subtype,
  is_error: false,
  result: "",
  errors: [],
  stop_reason: "end_turn",
  total_cost_usd: 0,
  duration_ms: 5,
  usage: { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  modelUsage: {},
  ...(uuids ? { user_message_uuids: uuids } : {}),
  ...S,
});

type Pushed = { priority?: string; uuid?: string; message: { content: unknown } };
type Seen = { pushed: Pushed[]; interrupts: unknown[]; withdrawn: string[] };
type Step = object | (() => Promise<void> | void) | { make: () => object };

/** A Claude Code that plays `steps` after the first prompt: a `make` builds its message when it comes. */
function recorded(steps: Step[], seen: Seen, receipt: (uuid: string) => object) {
  return ((params: { prompt: AsyncIterable<Pushed> }) => {
    let closed = false;
    void (async () => {
      for await (const m of params.prompt) seen.pushed.push(m);
    })();
    const gen = (async function* () {
      await Bun.sleep(5);
      for (const step of steps) {
        if (typeof step === "function") await step();
        else if ("make" in step) yield step.make();
        else yield step;
      }
      while (!closed) await Bun.sleep(5);
    })();
    return Object.assign(gen, {
      close: () => {
        closed = true;
      },
      interrupt: async (options?: unknown) => {
        seen.interrupts.push(options);
        await Bun.sleep(1);
        return receipt(steered(seen));
      },
      cancelAsyncMessage: async (uuid: string) => {
        seen.withdrawn.push(uuid);
        return true;
      },
      getContextUsage: async () => Promise.reject(new Error("not in tests")),
    });
  }) as unknown as typeof sdkQuery;
}

/** The uuid of the prompt given to the running turn. */
const steered = (seen: Seen) => seen.pushed.find((m) => m.priority === "next")?.uuid ?? "";

function driverWith(steps: (driver: () => Driver, seen: Seen) => Step[], receipt = (_: string) => ({})) {
  using dir = tempDir();
  const out: DriverOutput[] = [];
  const seen: Seen = { pushed: [], interrupts: [], withdrawn: [] };
  const ctx = {
    session: "s",
    agent: "a1",
    cwd: dir.path,
    blobs: dir.path,
    chosen: {},
    remember() {},
    emit: (o: DriverOutput) => void out.push(o),
  };
  let driver: Driver | undefined;
  driver = claudeDriver(ctx, {
    keepApiKey: false,
    query: recorded(
      steps(() => driver!, seen),
      seen,
      receipt,
    ),
  });
  return { driver, out, seen };
}

async function until(check: () => boolean) {
  const end = Date.now() + 3000;
  while (!check() && Date.now() < end) await Bun.sleep(5);
}

const kinds = (out: DriverOutput[]) =>
  out.flatMap((o) =>
    ["tool_call", "tool_result", "steered", "unsteered", "message", "turn_ended"].includes(o.type) ? [o.type] : [],
  );

test("Claude Code gets a prompt given mid-turn at priority next, and it shows taken after the tool round", async () => {
  const { driver, out, seen } = driverWith((driver) => [
    init,
    assistant("m1", [{ type: "tool_use", id: "T1", name: "Bash", input: { command: "make" } }]),
    () => {
      expect(driver().steer!("q1", "also tests")).toBe(true);
    },
    toolResult("T1"),
    requestStart("m2"),
    assistant("m2", [{ type: "text", text: "Done, and tested." }]),
    { make: () => result(["first", steered(seen)]) },
  ]);
  driver.prompt("go");
  await until(() => out.some((o) => o.type === "turn_ended"));
  expect(seen.pushed[1]).toMatchObject({ priority: "next", message: { content: "also tests" } });
  expect(kinds(out)).toEqual(["tool_call", "tool_result", "steered", "message", "turn_ended"]);
  expect(out.find((o) => o.type === "steered")).toEqual({ type: "steered", queued: "q1" });
  await driver.stop();
});

test("a prompt the turn did not take runs next in Claude Code, and the turn goes on through it", async () => {
  const { driver, out, seen } = driverWith((driver) => [
    init,
    assistant("m1", [{ type: "tool_use", id: "T1", name: "Read", input: {} }]),
    toolResult("T1"),
    () => {
      driver().steer!("q1", "and then this");
    },
    assistant("m2", [{ type: "text", text: "Read it." }]),
    { make: () => result(["first"]) },
    init,
    assistant("m3", [{ type: "text", text: "This too." }]),
    { make: () => result([steered(seen)]) },
  ]);
  driver.prompt("go");
  await until(() => out.some((o) => o.type === "turn_ended"));
  expect(kinds(out)).toEqual(["tool_call", "tool_result", "message", "steered", "message", "turn_ended"]);
  expect(out.filter((o) => o.type === "turn_ended")).toEqual([
    {
      type: "turn_ended",
      reason: "completed",
      message: undefined,
      usage: { input: 2, output: 4, cacheRead: 0, cacheWrite: 0, costUsd: 0, durationMs: 10 },
    },
  ]);
  await driver.stop();
});

test("a cancel drops the prompts given and not taken from Claude Code's queue, and gives them back", async () => {
  const { driver, out, seen } = driverWith(
    (driver) => [
      init,
      assistant("m1", [{ type: "tool_use", id: "T1", name: "Bash", input: { command: "sleep 9" } }]),
      () => {
        driver().steer!("q1", "wait");
        driver().cancel();
      },
      async () => {
        await Bun.sleep(10);
      },
      result([], "error_during_execution"),
    ],
    (uuid) => ({ still_queued: [], cancelled: [uuid] }),
  );
  driver.prompt("go");
  await until(() => out.some((o) => o.type === "turn_ended"));
  expect(seen.interrupts).toEqual([{ cancelQueued: true }]);
  expect(out.filter((o) => o.type === "unsteered" || o.type === "turn_ended").map((o) => o.type)).toEqual([
    "unsteered",
    "turn_ended",
  ]);
  expect(out.find((o) => o.type === "turn_ended")).toMatchObject({ reason: "cancelled" });
  await driver.stop();
});

test("a prompt given and not yet taken is taken back from Claude Code's queue by its uuid", async () => {
  let back: Promise<boolean> | undefined;
  const { driver, out, seen } = driverWith((driver) => [
    init,
    assistant("m1", [{ type: "tool_use", id: "T1", name: "Bash", input: { command: "make" } }]),
    () => {
      driver().steer!("q1", "oops");
      back = driver().withdraw!("q1");
    },
    toolResult("T1"),
    requestStart("m2"),
    result(["first"]),
  ]);
  driver.prompt("go");
  await until(() => out.some((o) => o.type === "turn_ended"));
  expect(await back).toBe(true);
  expect(seen.withdrawn).toEqual([steered(seen)]);
  expect(out.some((o) => o.type === "steered")).toBe(false);
  expect(await driver.withdraw!("q1")).toBe(false);
  await driver.stop();
});

test("Claude Code's speed is the main request's output tokens over their streaming time", async () => {
  const event = (e: object) => ({ type: "stream_event", parent_tool_use_id: null, event: e, ...S });
  const delta = (text: string) => event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
  const { driver, out } = driverWith(() => [
    init,
    requestStart("m1"),
    () => Bun.sleep(200),
    delta("Hel"),
    () => Bun.sleep(320),
    delta("lo"),
    event({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 65 } }),
    event({ type: "message_stop" }),
    assistant("m1", [{ type: "text", text: "Hello" }]),
    result(undefined),
  ]);
  driver.prompt("go");
  await until(() => out.some((o) => o.type === "turn_ended"));
  const ended = out.find((o) => o.type === "turn_ended") as { usage: { streamed?: { tokens: number; ms: number } } };
  expect(ended.usage.streamed!.tokens).toBe(64);
  // The wait before the first token is not in it.
  expect(ended.usage.streamed!.ms).toBeGreaterThanOrEqual(300);
  expect(ended.usage.streamed!.ms).toBeLessThan(500);
  await driver.stop();
});

test("the first turn shows its context: the window and compact point are asked of Claude Code at its start", async () => {
  using dir = tempDir();
  const out: DriverOutput[] = [];
  const seen: Seen = { pushed: [], interrupts: [], withdrawn: [] };
  const played = recorded([init, requestStart("m1"), () => Bun.sleep(50)], seen, () => ({}));
  const query = ((params: never) =>
    Object.assign(played(params), {
      getContextUsage: async () => ({
        rawMaxTokens: 1_000_000,
        totalTokens: 9000,
        isAutoCompactEnabled: true,
        autoCompactThreshold: 967_000,
      }),
    })) as unknown as typeof sdkQuery;
  const ctx = {
    session: "s",
    agent: "a1",
    cwd: dir.path,
    blobs: dir.path,
    chosen: {},
    remember() {},
    emit: (o: DriverOutput) => void out.push(o),
  };
  const driver = claudeDriver(ctx, { keepApiKey: false, query });
  driver.prompt("go");
  await until(() => out.some((o) => o.type === "agent_context"));
  // The request that started meanwhile is the size, not Claude Code's count.
  expect(out.filter((o) => o.type === "agent_context")).toEqual([
    { type: "agent_context", usedTokens: 1, windowTokens: 1_000_000, compactAt: 967_000 },
  ]);
  await driver.stop();
});
