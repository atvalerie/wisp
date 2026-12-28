import { expect, test } from "bun:test";
import type { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk";
import { claudeDriver } from "../src/core/claude.ts";
import { ClaudeSubagents } from "../src/core/claude-subagents.ts";
import type { DriverOutput } from "../src/core/driver.ts";
import { tempDir } from "./support/harness.ts";

// Messages shaped as sdk.d.ts types them, cut to the fields read.
const S = { uuid: "u", session_id: "cs" };
const started = (task: string, call: string, extra: Record<string, unknown> = {}) => ({
  type: "system",
  subtype: "task_started",
  task_id: task,
  tool_use_id: call,
  description: `do ${task}`,
  task_type: "local_agent",
  subagent_type: "general-purpose",
  ...S,
  ...extra,
});
const notified = (task: string, status: string, extra: Record<string, unknown> = {}) => ({
  type: "system",
  subtype: "task_notification",
  task_id: task,
  status,
  output_file: "",
  summary: `${task} ${status}`,
  usage: { total_tokens: 900, tool_uses: 2, duration_ms: 30 },
  ...S,
  ...extra,
});
const assistant = (id: string, parent: string | null, content: unknown[], extra: Record<string, unknown> = {}) => ({
  type: "assistant",
  parent_tool_use_id: parent,
  message: { id, model: parent ? "claude-haiku" : "claude-main", content, usage: undefined },
  ...S,
  ...extra,
});
const toolUse = (id: string, name: string, input: unknown = {}) => ({ type: "tool_use", id, name, input });
const toolResult = (call: string, parent: string | null, text: string, extra: Record<string, unknown> = {}) => ({
  type: "user",
  parent_tool_use_id: parent,
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: call, content: text }] },
  ...S,
  ...extra,
});

function mapper() {
  const out: DriverOutput[] = [];
  return { out, subs: new ClaudeSubagents((o) => out.push(o)) };
}

test("a local_agent task is a subagent, other tasks are not, and nesting names the parent", () => {
  const { out, subs } = mapper();
  expect(subs.started(started("t1", "c1", { description: "x".repeat(300) }) as never)).toBe(true);
  expect(subs.started(started("sh", "c2", { task_type: "local_bash", subagent_type: undefined }) as never)).toBe(false);
  expect(subs.started(started("amb", "c3", { skip_transcript: true }) as never)).toBe(true);
  expect(subs.started(started("t2", "c4", { parent_task_id: "t1", is_backgrounded: true }) as never)).toBe(true);
  expect(subs.started(started("t3", "c5", { parent_task_id: "unknown" }) as never)).toBe(true);
  expect(out).toEqual([
    {
      type: "subagent_started",
      subagent: "t1",
      call: "c1",
      description: `${"x".repeat(199)}…`,
      kind: "general-purpose",
    },
    {
      type: "subagent_started",
      subagent: "t2",
      call: "c4",
      parent: "t1",
      description: "do t2",
      kind: "general-purpose",
      background: true,
    },
    { type: "subagent_started", subagent: "t3", call: "c5", description: "do t3", kind: "general-purpose" },
  ]);
  expect(subs.of({ agent_id: "t2", parent_tool_use_id: "c1" })).toBe("t2");
  expect(subs.of({ parent_tool_use_id: "c4" })).toBe("t2");
  expect(subs.of({ agent_id: "nobody", parent_tool_use_id: null })).toBeUndefined();
});

test("each subagent ends once: by its notification, by the turn's end, or with its process", () => {
  const { out, subs } = mapper();
  for (const [t, c] of [
    ["fg", "c1"],
    ["done", "c2"],
    ["quiet", "c3"],
  ])
    subs.started(started(t!, c!) as never);
  subs.started(started("bg", "c4", { is_backgrounded: true }) as never);
  subs.model("done", "claude-haiku");
  expect(subs.notified(notified("done", "completed") as never)).toEqual({ background: false });
  expect(subs.notified(notified("done", "completed") as never)).toBeUndefined();
  expect(subs.notified(notified("shell", "completed") as never)).toBeUndefined();
  subs.result("c1", false);
  subs.turnEnded(false);
  subs.processEnded("the agent's process ended");
  expect(out.filter((o) => o.type === "subagent_ended")).toEqual([
    {
      type: "subagent_ended",
      subagent: "done",
      outcome: "completed",
      summary: "done completed",
      usage: { tokens: 900, toolUses: 2, durationMs: 30 },
      model: "claude-haiku",
    },
    { type: "subagent_ended", subagent: "fg", outcome: "failed" },
    { type: "subagent_ended", subagent: "quiet", outcome: "lost", message: "the turn ended without word of it" },
    { type: "subagent_ended", subagent: "bg", outcome: "lost", message: "the agent's process ended" },
  ]);
  const cancelled = mapper();
  cancelled.subs.started(started("fg", "c1") as never);
  cancelled.subs.started(started("bg", "c2", { is_backgrounded: true }) as never);
  cancelled.subs.turnEnded(true);
  expect(cancelled.out.at(-1)).toEqual({
    type: "subagent_ended",
    subagent: "fg",
    outcome: "stopped",
    message: "the turn was cancelled",
  });
});

type CanUseTool = (...args: any[]) => any;

/** A Claude Code that plays `messages` after the first prompt, then waits to be closed. */
function recorded(messages: unknown[], seen: { canUseTool?: CanUseTool }) {
  return ((params: { options: { canUseTool?: CanUseTool } }) => {
    seen.canUseTool = params.options.canUseTool;
    let closed = false;
    const gen = (async function* () {
      for (const m of messages) {
        if (typeof m === "function") await m();
        else yield m;
      }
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

test("the Claude driver gives each subagent's text, calls, results and questions to it, and ends it once", async () => {
  using dir = tempDir();
  const out: DriverOutput[] = [];
  const seen: { canUseTool?: CanUseTool } = {};
  let asked: Promise<unknown> | undefined;
  const messages = [
    assistant("m1", null, [
      toolUse("A1", "Agent", { description: "look" }),
      toolUse("A2", "Agent", { description: "fix" }),
    ]),
    started("t1", "A1"),
    started("t2", "A2"),
    assistant("m2", "A1", [{ type: "text", text: "looking" }], { agent_id: "t1" }),
    assistant("m3", "A2", [
      { type: "thinking", thinking: "hmm" },
      toolUse("W1", "Write", { file_path: `${dir.path}/x.txt` }),
    ]),
    async () => {
      asked = seen.canUseTool!(
        "Write",
        { file_path: "x.txt" },
        { signal: new AbortController().signal, toolUseID: "W1", agentID: "t2" },
      );
      await Bun.sleep(5);
    },
    toolResult("W1", "A2", "written", { agent_id: "t2" }),
    started("t3", "N1", { parent_task_id: "t1" }),
    toolResult("A2", null, "fixed"),
    notified("t2", "completed"),
    {
      type: "system",
      subtype: "task_notification",
      task_id: "t1",
      status: "stopped",
      output_file: "",
      summary: "",
      ...S,
    },
    {
      type: "result",
      subtype: "success",
      is_error: false,
      result: "",
      stop_reason: "end_turn",
      total_cost_usd: 0,
      duration_ms: 5,
      usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      modelUsage: {},
      ...S,
    },
  ];
  const ctx = {
    session: "s",
    agent: "a1",
    cwd: dir.path,
    blobs: dir.path,
    chosen: {},
    remember() {},
    emit: (o: DriverOutput) => void out.push(o),
  };
  const driver = claudeDriver(ctx, { keepApiKey: false, query: recorded(messages, seen) });
  driver.prompt("go");
  const end = Date.now() + 3000;
  while (!out.some((o) => o.type === "turn_ended") && Date.now() < end) await Bun.sleep(5);
  const pick = (o: DriverOutput) => {
    const { type } = o;
    const r = o as Record<string, unknown>;
    return [type, r.call ?? r.id ?? r.subagent, r.subagent, r.parent, r.outcome]
      .filter((x) => x !== undefined)
      .join(" ");
  };
  expect(out.filter((o) => o.type !== "agent_state" && o.type !== "delta").map(pick)).toEqual([
    "tool_call A1",
    "tool_call A2",
    "subagent_started A1 t1",
    "subagent_started A2 t2",
    "subagent_model t1 t1",
    "message m2:0 t1 A1",
    "subagent_model t2 t2",
    "thinking m3:0 t2 A2",
    "tool_call W1 t2 A2",
    "asked W1 t2",
    "tool_result W1 t2",
    "subagent_started N1 t3 t1",
    "tool_result A2",
    "subagent_ended t2 t2 completed",
    "subagent_ended t1 t1 stopped",
    "subagent_ended t3 t3 lost",
    "turn_ended",
  ]);
  expect(out.find((o) => o.type === "subagent_started" && o.subagent === "t3")).toMatchObject({
    parent: "t1",
    call: "N1",
  });
  expect(out.find((o) => o.type === "subagent_ended" && o.subagent === "t2")).toMatchObject({
    model: "claude-haiku",
    usage: { tokens: 900 },
  });
  expect(asked).toBeDefined();
  await driver.stop();
});

test("the Claude driver passes on the background work Claude Code lists, without its own watchers", async () => {
  using dir = tempDir();
  const out: DriverOutput[] = [];
  const changed = (tasks: unknown[]) => ({ type: "system", subtype: "background_tasks_changed", tasks, ...S });
  const messages = [
    changed([
      { task_id: "b1", task_type: "local_bash", description: "bun run dev" },
      { task_id: "w1", task_type: "monitor", description: "watch", ambient: true },
      { task_id: "t1", task_type: "local_agent", description: "review", subagent_type: "general-purpose" },
    ]),
    changed([{ task_id: "t1", task_type: "local_agent", description: "review" }]),
  ];
  const ctx = {
    session: "s",
    agent: "a1",
    cwd: dir.path,
    blobs: dir.path,
    chosen: {},
    remember() {},
    emit: (o: DriverOutput) => void out.push(o),
  };
  const driver = claudeDriver(ctx, { keepApiKey: false, query: recorded(messages, {}) });
  driver.prompt("go");
  const lists = () => out.filter((o) => o.type === "background");
  const end = Date.now() + 3000;
  while (lists().length < 2 && Date.now() < end) await Bun.sleep(5);
  expect(lists()).toEqual([
    {
      type: "background",
      tasks: [
        { id: "b1", kind: "local_bash", description: "bun run dev" },
        { id: "t1", kind: "local_agent", description: "review" },
      ],
    },
    { type: "background", tasks: [{ id: "t1", kind: "local_agent", description: "review" }] },
  ]);
  await driver.stop();
});

test("a subagent model reaches Claude Code at its start, and a new one starts it again on the next prompt", async () => {
  using dir = tempDir();
  const out: DriverOutput[] = [];
  const envs: (string | undefined)[] = [];
  const query = ((params: { options: { env?: Record<string, string | undefined> } }) => {
    envs.push(params.options.env?.CLAUDE_CODE_SUBAGENT_MODEL);
    let closed = false;
    // biome-ignore lint/correctness/useYield: a stream that stays open and says nothing
    const gen = (async function* () {
      while (!closed) await Bun.sleep(5);
    })();
    return Object.assign(gen, {
      close: () => {
        closed = true;
      },
      interrupt: async () => {},
      supportedModels: async () => [{ value: "claude-opus-5-5", displayName: "Opus 5.5", description: "" }],
      supportedCommands: async () => [],
      getContextUsage: async () => Promise.reject(new Error("not in tests")),
    });
  }) as unknown as typeof sdkQuery;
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
  while (envs.length < 1) await Bun.sleep(5);
  await expect(driver.configure({ subagentModel: "claude-nope" })).rejects.toThrow("does not offer the model");
  expect(await driver.configure({ subagentModel: "claude-opus-5-5" })).toEqual({ subagentModel: "claude-opus-5-5" });
  driver.prompt("again");
  while (envs.length < 2) await Bun.sleep(5);
  expect(envs).toEqual([undefined, "claude-opus-5-5"]);
  await driver.stop();
});
