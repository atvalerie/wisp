import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type CodexOptions, codexDriver } from "../src/core/codex.ts";
import type { DriverContext } from "../src/core/driver.ts";
import { fakeCodex, heard, opened, until } from "./support/codex.ts";
import { tempDir } from "./support/harness.ts";

process.env.WISP_SYSTEMD = "off";

function setup(dir: string, answers = {}, more: Partial<DriverContext> = {}, options: Partial<CodexOptions> = {}) {
  const codex = fakeCodex(answers);
  const h = heard(dir, more);
  const driver = codexDriver(h.ctx, { keepApiKey: false, start: codex.start, ...options });
  /** Prompts, and waits until Codex has the turn. */
  const begin = async (text = "hi") => {
    const n = codex.count("turn/start");
    driver.prompt(text);
    await until(() => codex.count("turn/start") > n);
    codex.started();
  };
  const ended = (n = 1) => until(() => h.all("turn_ended")[n - 1]);
  return { codex, driver, begin, ended, ...h };
}

test("a turn: the thread opens, text streams and ends as a message, tokens count once and cached ones apart", async () => {
  using dir = tempDir();
  const s = setup(dir.path, {}, {}, { append: () => "Be brief." });
  await s.begin();
  expect(s.kept).toEqual(["t1"]);
  expect(s.codex.last("thread/start")).toMatchObject({ cwd: dir.path, developerInstructions: "Be brief." });
  // Nobody chose a mode or a model: the person's own Codex config stands.
  expect(s.codex.last("thread/start").sandbox).toBeUndefined();
  expect(s.codex.last("turn/start").sandboxPolicy).toBeUndefined();
  expect(s.codex.last("turn/start").input).toEqual([{ type: "text", text: "hi", text_elements: [] }]);
  s.codex.notify("item/agentMessage/delta", { itemId: "m1", delta: "he" });
  s.codex.item({ id: "m1", type: "agentMessage", text: "hello" });
  const last = { totalTokens: 110, inputTokens: 100, cachedInputTokens: 40, outputTokens: 10 };
  const usage = { turnId: "turn1", tokenUsage: { total: { totalTokens: 110 }, last, modelContextWindow: 1000 } };
  s.codex.notify("thread/tokenUsage/updated", usage);
  s.codex.notify("thread/tokenUsage/updated", usage);
  s.codex.done();
  expect((await s.ended()).usage).toEqual({ input: 60, output: 10, cacheRead: 40, cacheWrite: 0, durationMs: 5 });
  expect(s.all("turn_tokens")).toHaveLength(1);
  expect(s.all("agent_context").at(-1)).toMatchObject({ usedTokens: 110, windowTokens: 1000 });
  expect(s.all("delta")).toMatchObject([{ id: "m1", kind: "message", text: "he" }]);
  expect(s.all("message")).toMatchObject([{ id: "m1", text: "hello" }]);
  expect(s.all("agent_mode")).toEqual([{ type: "agent_mode", mode: "default" }]);
  expect(s.out.at(-1)).toMatchObject({ type: "agent_state", state: "ready" });
  await s.driver.stop();
});

test("Codex's speed is its streamed tokens over their time, hidden reasoning and tool calls left out", async () => {
  using dir = tempDir();
  const s = setup(dir.path);
  await s.begin();
  const usage = (total: number, outputTokens: number, reasoningOutputTokens = 0) => ({
    turnId: "turn1",
    tokenUsage: {
      total: { totalTokens: total },
      last: { totalTokens: total, inputTokens: 10, cachedInputTokens: 0, outputTokens, reasoningOutputTokens },
    },
  });
  // Hidden reasoning first, then text over 300 ms or more: the reasoning's 200 tokens are not timed.
  s.codex.notify("item/agentMessage/delta", { itemId: "m1", delta: "a" });
  await Bun.sleep(320);
  s.codex.notify("item/agentMessage/delta", { itemId: "m1", delta: "b" });
  s.codex.notify("thread/tokenUsage/updated", usage(300, 301, 200));
  // A response with a tool call: its arguments never streamed, so it is not counted.
  s.codex.notify("item/agentMessage/delta", { itemId: "m2", delta: "c" });
  s.codex.item({ id: "c1", type: "commandExecution", command: "ls", cwd: dir.path, status: "inProgress" });
  await Bun.sleep(300);
  s.codex.notify("item/agentMessage/delta", { itemId: "m2", delta: "d" });
  s.codex.notify("thread/tokenUsage/updated", usage(900, 500));
  s.codex.done();
  const ended = await s.ended();
  const streamed = ended!.usage!.streamed!;
  expect(streamed.tokens).toBe(100);
  expect(streamed.ms).toBeGreaterThanOrEqual(300);
  expect(streamed.ms).toBeLessThan(600);
  await s.driver.stop();
});

test("each mode is a sandbox and a rule for asking, and a plan ends in a question that goes on with the work", async () => {
  using dir = tempDir();
  const s = setup(dir.path, {}, { chosen: { mode: "acceptEdits", folders: ["/more"] } });
  await s.begin();
  expect(s.codex.last("turn/start")).toMatchObject({
    approvalPolicy: "on-request",
    approvalsReviewer: "user",
    sandboxPolicy: { type: "workspaceWrite", writableRoots: ["/more"] },
  });
  s.codex.done();
  await s.ended();
  await s.driver.configure({ mode: "auto" });
  await s.begin();
  expect(s.codex.last("turn/start").approvalsReviewer).toBe("auto_review");
  s.codex.done();
  await s.ended(2);
  await s.driver.configure({ mode: "plan" });
  await s.begin("plan it");
  expect(s.codex.last("turn/start")).toMatchObject({
    sandboxPolicy: { type: "readOnly" },
    collaborationMode: { mode: "plan", settings: { model: "gpt-big" } },
  });
  s.codex.item({ id: "p1", type: "plan", text: "# Plan" });
  s.codex.done();
  const ask = await until(() => s.all("asked")[0]);
  expect(s.all("tool_call").at(-1)).toMatchObject({ name: "ExitPlanMode", input: { plan: "# Plan" } });
  expect(s.all("turn_ended")).toHaveLength(2);
  s.driver.answer(ask.ask, "allow");
  // Back in the mode before plan, and Codex is told so by name: it keeps plan mode otherwise.
  await until(() => s.codex.count("turn/start") === 4);
  expect(s.codex.last("turn/start")).toMatchObject({
    approvalsReviewer: "auto_review",
    collaborationMode: { mode: "default" },
  });
  expect(s.all("agent_mode").at(-1)?.mode).toBe("auto");
  s.codex.done();
  await s.ended(3);
  await s.driver.stop();
});

test("yolo is the core's to allow: a Codex config with full access runs as Accept edits without it", async () => {
  using dir = tempDir();
  const full = {
    "thread/start": () => opened("t1", { approvalPolicy: "never", sandbox: { type: "dangerFullAccess" } }),
  };
  const s = setup(dir.path, full);
  await s.begin();
  expect(s.codex.last("turn/start").sandboxPolicy.type).toBe("workspaceWrite");
  expect(s.all("agent_mode").at(-1)?.mode).toBe("acceptEdits");
  await expect(s.driver.configure({ mode: "bypassPermissions" })).rejects.toThrow("yolo is off");
  await s.driver.stop();
  const allowed = setup(dir.path, full, {}, { allowBypass: true });
  await allowed.begin();
  expect(allowed.codex.last("turn/start").sandboxPolicy).toBeUndefined();
  expect(allowed.all("agent_mode").at(-1)?.mode).toBe("bypassPermissions");
  await allowed.driver.stop();
});

test("a command, a patch and more access are asked about, and each answer reaches Codex in its words", async () => {
  using dir = tempDir();
  const s = setup(dir.path);
  await s.begin();
  const next = async (method: string, params: object, choice: string) => {
    const n = s.all("asked").length;
    const answer = s.codex.ask(method, params);
    const ask = await until(() => s.all("asked")[n]);
    s.driver.answer(ask.ask, choice);
    return { ask, answer: await answer };
  };
  const command = { itemId: "c1", command: "/bin/bash -lc 'echo hi'", reason: "to say hi" };
  const rule = { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["echo"] } };
  const first = await next(
    "item/commandExecution/requestApproval",
    { ...command, availableDecisions: ["accept", rule, "cancel"] },
    "allow_always",
  );
  expect(first.ask).toMatchObject({ call: "c1", title: "Bash: echo hi   to say hi" });
  expect(first.answer).toEqual({ decision: rule });
  const once = await next(
    "item/commandExecution/requestApproval",
    { ...command, availableDecisions: ["accept"] },
    "reject",
  );
  expect(once.ask.choices.map((c) => c.id)).toEqual(["allow", "reject"]);
  expect(once.answer).toEqual({ decision: "decline" });
  expect((await next("item/fileChange/requestApproval", { itemId: "f1" }, "allow")).answer).toEqual({
    decision: "accept",
  });
  const permissions = { network: { enabled: true }, fileSystem: null };
  expect((await next("item/permissions/requestApproval", { itemId: "x", permissions }, "allow_always")).answer).toEqual(
    {
      permissions: { network: { enabled: true } },
      scope: "session",
    },
  );
  // What wisp has no way to show is declined, and an unknown request is an error.
  expect(await s.codex.ask("mcpServer/elicitation/request", { mode: "form", _meta: {} })).toMatchObject({
    action: "decline",
  });
  expect((await s.codex.ask("attestation/generate", {})).error).toBeDefined();
  // A cancel withdraws the question.
  const open = s.codex.ask("item/fileChange/requestApproval", { itemId: "f2" });
  await until(() => s.all("asked")[4]);
  s.driver.cancel();
  expect(await open).toEqual({ decision: "cancel" });
  expect(s.codex.last("turn/interrupt")).toEqual({ threadId: "t1", turnId: "turn1" });
  s.codex.done({ status: "interrupted" });
  expect((await s.ended()).reason).toBe("cancelled");
  await s.driver.stop();
});

test("a cancel stops the commands of its turn, and one left running by an earlier turn stays", async () => {
  using dir = tempDir();
  const running = ["old", "new"].map((itemId) => ({ itemId, processId: `p-${itemId}` }));
  const s = setup(dir.path, {
    "thread/backgroundTerminals/list": () => ({ data: running, nextCursor: null }),
    "thread/backgroundTerminals/terminate": () => ({ terminated: true }),
  });
  const command = (id: string) => ({
    item: { id, type: "commandExecution", command: "sleep 97", status: "inProgress" },
  });
  await s.begin();
  s.codex.notify("item/started", command("old"));
  s.codex.done();
  await s.ended();
  await s.begin();
  s.codex.notify("item/started", command("new"));
  s.driver.cancel();
  s.codex.done({ status: "interrupted" });
  await until(() => s.codex.count("thread/backgroundTerminals/terminate"));
  await Bun.sleep(5);
  const ended = s.codex.requests.filter((r) => r.method === "thread/backgroundTerminals/terminate");
  expect(ended.map((r) => r.params)).toEqual([{ threadId: "t1", processId: "p-new" }]);
  // Its own end, when it comes after all, adds nothing.
  s.codex.notify("item/completed", { item: { ...command("new").item, status: "failed", exitCode: 137 } });
  expect(s.all("tool_result")).toMatchObject([{ call: "new", ok: false, text: "Stopped" }]);
  expect(s.all("tool_call")).toHaveLength(2);
  await s.driver.stop();
});

test("Codex's own questions are the agent's questions, answered by label", async () => {
  using dir = tempDir();
  const s = setup(dir.path);
  await s.begin();
  const options = [{ label: "Red", description: "r" }];
  const answer = s.codex.ask("item/tool/requestUserInput", {
    questions: [{ id: "q", header: "H", question: "Which?", options }],
  });
  const ask = await until(() => s.all("asked")[0]);
  expect(ask.questions).toMatchObject([{ question: "Which?", options }]);
  s.driver.answer(ask.ask, "answer", [{ picked: ["Red"] }]);
  expect(await answer).toEqual({ answers: { q: { answers: ["Red"] } } });
  expect(s.all("tool_result").at(-1)).toMatchObject({ ok: true, text: "Which?: Red" });
  await s.driver.stop();
});

test("a subagent is a thread of its own: its turn starts and ends it, and its later turn is another", async () => {
  using dir = tempDir();
  const s = setup(dir.path);
  await s.begin();
  const child = { threadId: "kid" };
  const spawn = {
    id: "s1",
    type: "collabAgentToolCall",
    tool: "spawnAgent",
    prompt: "Look around",
    receiverThreadIds: [],
    status: "inProgress",
  };
  s.codex.notify("item/started", { item: spawn });
  // It speaks before the call that made it has ended.
  s.codex.notify("turn/started", { ...child, turn: { id: "k1" } });
  s.codex.notify("item/completed", {
    item: { ...spawn, status: "completed", receiverThreadIds: ["kid"], model: "gpt-small" },
  });
  s.codex.item({ id: "k-m", type: "agentMessage", text: "found it" }, child);
  s.codex.notify("turn/completed", { ...child, turn: { id: "k1", status: "completed" } });
  s.codex.notify("turn/started", { ...child, turn: { id: "k2" } });
  expect(s.all("tool_call")[0]).toMatchObject({ call: "s1", name: "Agent", input: { prompt: "Look around" } });
  expect(s.all("subagent_started")).toMatchObject([
    { subagent: "kid", call: "s1", description: "Look around" },
    { subagent: "kid:2" },
  ]);
  expect(s.all("message")[0]).toMatchObject({ text: "found it", subagent: "kid" });
  expect(s.all("subagent_ended")).toMatchObject([
    { subagent: "kid", outcome: "completed", summary: "found it", model: "gpt-small" },
  ]);
  s.codex.die("");
  await until(() => s.all("subagent_ended").find((e) => e.subagent === "kid:2" && e.outcome === "lost"));
});

test("a conversation resumes, one Codex lost starts fresh, and a process that dies says why", async () => {
  using dir = tempDir();
  const s = setup(dir.path, {}, { resume: "old" });
  await s.begin();
  expect(s.codex.last("thread/resume")).toMatchObject({ threadId: "old", excludeTurns: true });
  expect(s.codex.last("thread/resume").dynamicTools).toBeUndefined();
  s.codex.die("boom");
  expect(await s.ended()).toMatchObject({ reason: "failed", message: "the Codex process ended: boom" });
  expect(s.out.at(-1)).toMatchObject({ type: "agent_state", state: "failed" });
  const lost = setup(
    dir.path,
    {
      "thread/resume": () => {
        throw new Error("no rollout found for thread id old");
      },
    },
    { resume: "old" },
  );
  await lost.begin();
  expect(lost.all("fresh")).toHaveLength(1);
  expect(lost.kept).toEqual(["t1"]);
  await lost.driver.stop();
});

test("signed out names the command, and a used up plan says when it resets", async () => {
  using dir = tempDir();
  const out = setup(
    dir.path,
    { "account/read": () => ({ account: null, requiresOpenaiAuth: true }) },
    { chosen: { profile: "work" } },
  );
  out.driver.prompt("hi");
  expect((await out.ended()).message).toContain(`CODEX_HOME=${dir.path}/work codex login`);
  expect(out.all("agent_state").at(-1)?.state).toBe("needs_login");
  const s = setup(dir.path);
  await s.begin();
  const primary = { usedPercent: 100, windowDurationMins: 300, resetsAt: 2_000_000_000 };
  s.codex.notify("account/rateLimits/updated", { rateLimits: { limitId: "codex", primary, secondary: null } });
  expect(s.all("limits")).toEqual([
    { type: "limits", windows: [{ name: "five_hour", usedPercent: 100, resetsAt: 2_000_000_000_000 }] },
  ]);
  s.codex.done({ status: "failed", error: { message: "used up", codexErrorInfo: "usageLimitExceeded" } });
  expect(await s.ended()).toMatchObject({ reason: "failed", message: "used up" });
  expect(s.all("limit_status").at(-1)).toEqual({ type: "limit_status", rejected: true, resetsAt: 2_000_000_000_000 });
  await s.driver.stop();
});

test("model, effort, skills and compaction", async () => {
  using dir = tempDir();
  const s = setup(dir.path);
  const options = await s.driver.options();
  expect(options.models.map((m) => [m.id, m.efforts])).toEqual([
    ["gpt-big", ["medium", "high"]],
    ["gpt-small", ["low"]],
  ]);
  expect(options.commands.map((c) => c.name)).toEqual(["compact", "tidy"]);
  await expect(s.driver.configure({ model: "nope" })).rejects.toThrow("does not offer");
  await expect(s.driver.configure({ effort: "wild" })).rejects.toThrow("effort must be one of");
  await expect(s.driver.configure({ ultracode: true })).rejects.toThrow("Claude Code's own");
  await s.driver.configure({ effort: "high" });
  await s.begin("/tidy up");
  expect(s.codex.last("turn/start")).toMatchObject({
    effort: "high",
    input: [{ text: "$tidy up" }, { type: "skill", path: "/s/SKILL.md" }],
  });
  s.codex.done();
  await s.ended();
  // Codex keeps the level of a turn, so the default is sent by name, and one the model lacks is not.
  await s.driver.configure({ effort: null });
  await s.begin();
  expect(s.codex.last("turn/start").effort).toBe("medium");
  s.codex.done();
  await s.ended(2);
  await s.driver.configure({ effort: "high", model: "gpt-small" });
  await s.begin();
  expect(s.codex.last("turn/start")).toMatchObject({ model: "gpt-small", effort: "low" });
  s.codex.done();
  await s.ended(3);
  s.driver.prompt("/compact");
  await until(() => s.codex.count("thread/compact/start"));
  s.codex.started();
  s.codex.item({ id: "z", type: "contextCompaction" });
  s.codex.done();
  await s.ended(4);
  expect(s.all("compacted")).toMatchObject([{ auto: false }]);
  await s.driver.stop();
});

test("a change of account carries the conversation's file and nothing else, else starts fresh", async () => {
  using dir = tempDir();
  const day = join("sessions", "2026", "12", "22");
  mkdirSync(join(dir.path, "default", day), { recursive: true });
  mkdirSync(join(dir.path, "work"));
  writeFileSync(join(dir.path, "default", day, "rollout-2026-12-22T10-00-00-t1.jsonl"), "{}\n");
  writeFileSync(join(dir.path, "default", "auth.json"), "secret");
  const s = setup(dir.path);
  await s.begin();
  s.codex.done();
  await s.ended();
  await s.driver.configure({ profile: "work" });
  await s.begin();
  expect(s.codex.last("thread/resume").threadId).toBe("t1");
  expect(s.codex.env().CODEX_HOME).toBe(join(dir.path, "work"));
  expect([...new Bun.Glob("**/*").scanSync({ cwd: join(dir.path, "work"), dot: true })]).toEqual([
    join(day, "rollout-2026-12-22T10-00-00-t1.jsonl"),
  ]);
  s.codex.done();
  await s.ended(2);
  await s.driver.configure({ profile: "gone" });
  expect(s.all("fresh")).toHaveLength(1);
  await s.driver.stop();
});

test("an API key in the core's environment and another agent's marks stay out of Codex's", async () => {
  using dir = tempDir();
  process.env.OPENAI_API_KEY = "k";
  process.env.CODEX_THREAD_ID = "outer";
  process.env.CLAUDECODE = "1";
  try {
    const s = setup(dir.path);
    await s.begin();
    const env = s.codex.env();
    expect([env.OPENAI_API_KEY, env.CODEX_THREAD_ID, env.CLAUDECODE]).toEqual([undefined, undefined, undefined]);
    await s.driver.stop();
    const kept = setup(dir.path, {}, {}, { keepApiKey: true });
    await kept.begin();
    expect(kept.codex.env().OPENAI_API_KEY).toBe("k");
    await kept.driver.stop();
  } finally {
    delete process.env.OPENAI_API_KEY;
    delete process.env.CODEX_THREAD_ID;
    delete process.env.CLAUDECODE;
  }
});
