import { afterEach, expect, test } from "bun:test";
import type { Update } from "../src/client/connection.ts";
import { type ThreadToolsAround, threadDecision, threadGuard, threadTools } from "../src/core/claude-threads.ts";
import type { SessionThreads } from "../src/core/driver.ts";
import { type FakeCore, isEvent, startFake, tempDir } from "./support/harness.ts";

let dir: ReturnType<typeof tempDir>;
let fake: FakeCore | undefined;

afterEach(async () => {
  await fake?.core.stop();
  fake = undefined;
  dir?.[Symbol.dispose]();
});

/** A session made and prompted once, so its driver holds the threads the core gave it. */
async function parent() {
  dir = tempDir();
  fake = await startFake(dir.path);
  const c = await fake.client();
  const { session } = await c.request({ type: "create_session", cwd: dir.path });
  await c.request({ type: "attach", session: session.id, from: 0 });
  await c.request({ type: "prompt", session: session.id, text: "hello" });
  await c.waitFor(isEvent("turn_ended"));
  return { c, id: session.id as string, threads: fake.factory.drivers[0]!.ctx.threads! };
}

test("a thread starts beside its session, runs its prompt by the agent, and its session reads it", async () => {
  const { c, id, threads } = await parent();
  expect(threads.read()).toBe("This session has started no threads.");
  const started = threads.start("hello", "Side job");
  expect(started.ok).toBe(true);
  const thread = /Thread (\w+) started: Side job/.exec(started.text)![1]!;
  await c.request({ type: "attach", session: thread, from: 0 });
  const of = (u: Update) => u.type === "event" && u.session === thread;
  await c.waitFor((u) => of(u) && isEvent("turn_ended")(u));
  const events = c.seen.flatMap((u) => (u.type === "event" && of(u) ? [u.event] : []));
  expect(events[0]).toMatchObject({ type: "session_created", cwd: dir.path, from: id });
  expect(events.find((e) => e.type === "prompt")).toMatchObject({ text: "hello", by: { kind: "agent", agent: "a1" } });
  expect(threads.read()).toBe(`${thread}: Side job\n  Done.\n  Latest reply: Hello`);
  expect(threads.read("nope")).toBe("This session started no thread nope.");
  expect(fake!.notes.some((n) => n.includes(`as a thread of ${id}`))).toBe(true);
});

test("a thread cannot start threads of its own", async () => {
  const { c, threads } = await parent();
  const thread = /Thread (\w+)/.exec(threads.start("hello").text)![1]!;
  await c.request({ type: "attach", session: thread, from: 0 });
  await c.waitFor(() => fake!.factory.drivers.length === 2);
  expect(fake!.factory.drivers[1]!.ctx.threads!.refused()).toBe("A thread cannot start threads of its own.");
});

type Ran = { started: string[]; asked: string[] };

function around(mode: string, answer: boolean, ran: Ran, refused?: string): ThreadToolsAround {
  const threads: SessionThreads = {
    refused: () => refused,
    start: (prompt, title) => {
      ran.started.push(`${prompt}|${title ?? ""}`);
      return { ok: true, text: "Thread t1 started" };
    },
    read: (thread) => `read ${thread ?? "all"}`,
  };
  return {
    threads,
    mode: () => mode,
    stopped: () => new AbortController().signal,
    callOf: () => "toolu_1",
    ask: async (call, title) => {
      ran.asked.push(`${call} ${title}`);
      return answer;
    },
  };
}

const call = async (a: ThreadToolsAround, name: string, input: Record<string, unknown>) => {
  const t = threadTools(a).find((t) => t.name === name)!;
  return (await t.handler(input, {})) as { content: { text: string }[]; isError?: boolean };
};

test("starting a thread asks in every mode but yolo, and plan mode starts none", async () => {
  expect(["default", "auto", "acceptEdits", "plan", "dontAsk", "bypassPermissions"].map(threadDecision)).toEqual([
    "ask",
    "ask",
    "ask",
    "deny",
    "deny",
    "allow",
  ]);
  const asked: Ran = { started: [], asked: [] };
  const r = await call(around("default", true, asked), "start_thread", { prompt: "fix the tests" });
  expect(r.isError).toBeUndefined();
  expect(asked).toEqual({ started: ["fix the tests|"], asked: ["toolu_1 start a thread: fix the tests"] });
  const no: Ran = { started: [], asked: [] };
  expect(await call(around("default", false, no), "start_thread", { prompt: "x", title: "T" })).toMatchObject({
    isError: true,
  });
  expect(no).toEqual({ started: [], asked: ["toolu_1 start a thread: T"] });
  const plan: Ran = { started: [], asked: [] };
  expect(await call(around("plan", true, plan), "start_thread", { prompt: "x" })).toMatchObject({ isError: true });
  const yolo: Ran = { started: [], asked: [] };
  await call(around("bypassPermissions", true, yolo), "start_thread", { prompt: "x" });
  expect(yolo).toEqual({ started: ["x|"], asked: [] });
  const away: Ran = { started: [], asked: [] };
  const refused = await call(around("bypassPermissions", true, away, "The computer nook is away."), "start_thread", {
    prompt: "x",
  });
  expect(refused.content[0]!.text).toBe("The computer nook is away.");
  expect(away.started).toEqual([]);
  expect((await call(around("plan", true, plan), "threads", {})).content[0]!.text).toBe("read all");
});

test("a subagent cannot start a thread", async () => {
  const input = { hook_event_name: "PreToolUse", tool_name: "mcp__wisp__start_thread", tool_input: {} };
  const signal = new AbortController().signal;
  type Input = Parameters<typeof threadGuard>[0];
  const run = (extra: object) => threadGuard({ ...input, ...extra } as unknown as Input, undefined, { signal });
  expect(await run({})).toEqual({});
  expect(await run({ agent_id: "sub1" })).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
});
