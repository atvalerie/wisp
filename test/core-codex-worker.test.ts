import { expect, test } from "bun:test";
import { join } from "node:path";
import { codexDriver } from "../src/core/codex.ts";
import type { DriverContext } from "../src/core/driver.ts";
import { fakeCodex, heard, until } from "./support/codex.ts";
import { tempDir } from "./support/harness.ts";

process.env.WISP_SYSTEMD = "off";
type Worker = NonNullable<DriverContext["worker"]>;

function setup(dir: string, reach: "all" | "own", more: Partial<DriverContext> = {}) {
  const codex = fakeCodex({ "config/read": () => ({ config: { mcp_servers: { mine: { command: "x" } } } }) });
  const work: [string, unknown][] = [];
  const worker: Worker = {
    name: "nook",
    os: "linux",
    scratch: join(dir, "scratch"),
    reach,
    tools: () =>
      [{ server: "gh", name: "issues", inputSchema: { type: "object" } }] as ReturnType<NonNullable<Worker["tools"]>>,
    async call(tool, input) {
      work.push([tool, input]);
      return { ok: true, text: `${tool} ran` };
    },
  };
  const h = heard(dir, { cwd: "/home/nook/proj", worker, ...more });
  const driver = codexDriver(h.ctx, { keepApiKey: false, start: codex.start });
  const begin = async () => {
    const n = codex.count("turn/start");
    driver.prompt("hi");
    await until(() => codex.count("turn/start") > n);
    codex.started();
  };
  const call = (tool: string, args: object, callId = crypto.randomUUID()) =>
    codex.ask("item/tool/call", { callId, tool, arguments: args });
  return { codex, driver, work, begin, call, ...h };
}

test("a worker session gives Codex no machine here: no environment, its own tools off, and this one's servers", async () => {
  using dir = tempDir();
  const s = setup(dir.path, "all");
  await s.begin();
  const thread = s.codex.last("thread/start");
  expect(thread).toMatchObject({
    cwd: join(dir.path, "scratch"),
    environments: [],
    sandbox: "read-only",
    approvalPolicy: "never",
  });
  expect(thread.config).toMatchObject({
    "features.shell_tool": false,
    "features.multi_agent": false,
    web_search: "disabled",
    "mcp_servers.mine.enabled": false,
  });
  expect(thread.baseInstructions).toContain("nook");
  expect(thread.ephemeral).toBeUndefined();
  expect(thread.dynamicTools.map((t: { name: string }) => t.name)).toEqual([
    "read",
    "write",
    "edit",
    "glob",
    "grep",
    "run",
    "gh__issues",
  ]);
  // Said again with each turn: a resumed thread gets this machine back without it.
  expect(s.codex.last("turn/start").environments).toEqual([]);
  expect(s.codex.last("turn/start").sandboxPolicy).toBeUndefined();
  // Should a later Codex ask to act here all the same, no one is asked and the turn stops.
  expect(await s.codex.ask("item/commandExecution/requestApproval", { itemId: "c", command: "ls" })).toEqual({
    decision: "decline",
  });
  expect(s.all("asked")).toEqual([]);
  s.codex.notify("item/started", { item: { id: "c", type: "commandExecution", command: "ls", status: "inProgress" } });
  await until(() => s.codex.count("turn/interrupt"));
  s.codex.done({ status: "interrupted" });
  expect(s.all("turn_ended")[0]).toMatchObject({
    reason: "failed",
    message: "stopped: Codex tried to act on the wrong computer",
  });
  await s.driver.stop();
});

test("a worker's tools run there by the mode's own rules", async () => {
  using dir = tempDir();
  const s = setup(dir.path, "all");
  await s.begin();
  expect(await s.call("read", { file_path: "a" })).toMatchObject({
    success: true,
    contentItems: [{ text: "read ran" }],
  });
  expect(s.all("asked")).toHaveLength(0);
  const run = s.call("run", { command: "ls" });
  const ask = await until(() => s.all("asked")[0]);
  expect(ask.title).toBe("Bash: ls");
  s.driver.answer(ask.ask, "allow_always");
  expect((await run).success).toBe(true);
  expect((await s.call("run", { command: "pwd" })).success).toBe(true);
  expect(s.all("asked")).toHaveLength(1);
  const theirs = s.call("gh__issues", { n: 1 });
  s.driver.answer((await until(() => s.all("asked")[1])).ask, "reject");
  expect((await theirs).success).toBe(false);
  await s.driver.configure({ mode: "plan" });
  expect((await s.call("run", { command: "rm" })).contentItems[0].text).toStartWith("Plan mode");
  // Input that does not fit is told back and never sent.
  const n = s.work.length;
  expect((await s.call("read", { nope: 1 })).success).toBe(false);
  expect(s.work).toHaveLength(n);
  await s.driver.stop();
});

test("a guest's thread is Codex's isolated kind, kept nowhere, so a new process says it starts fresh", async () => {
  using dir = tempDir();
  const s = setup(dir.path, "own");
  await s.begin();
  expect(s.codex.last("thread/start")).toMatchObject({ ephemeral: true, isolatedDynamicTools: true, environments: [] });
  expect(s.kept).toEqual(["ephemeral"]);
  await s.driver.stop();
  const again = setup(dir.path, "own", { resume: "ephemeral" });
  await again.begin();
  expect(again.codex.count("thread/resume")).toBe(0);
  expect(again.all("fresh")).toHaveLength(1);
  await again.driver.stop();
});
