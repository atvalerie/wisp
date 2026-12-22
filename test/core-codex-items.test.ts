import { expect, test } from "bun:test";
import { callsOf, plainCommand, resultsOf } from "../src/core/codex-items.ts";
import { codexWindows } from "../src/core/codex-limits.ts";
import { modeOf, policyOf } from "../src/core/codex-modes.ts";
import { accountOf, codexBaseline, codexMcp, codexUsage } from "../src/core/codex-probe.ts";
import type { Item } from "../src/core/codex-types.ts";
import { MODES } from "../src/core/permission-modes.ts";
import { fakeCodex } from "./support/codex.ts";
import { tempDir } from "./support/harness.ts";

test("a command is shown as it was written, without the shell Codex wraps it in", () => {
  expect(plainCommand("/bin/bash -lc 'ls -la'")).toBe("ls -la");
  expect(plainCommand("/usr/bin/zsh -lc ls")).toBe("ls");
  expect(plainCommand(`bash -c "echo \\"hi\\" \\$HOME"`)).toBe('echo "hi" $HOME');
  expect(plainCommand(`/bin/bash -lc 'echo '"'"'x'"'"''`)).toBe("echo 'x'");
  expect(plainCommand("git status")).toBe("git status");
  expect(plainCommand("bash -c 'a' b")).toBe("bash -c 'a' b");
});

test("a patch is one call and one result for each file, with its diff", () => {
  const item: Item = {
    type: "fileChange",
    id: "f",
    status: "completed",
    changes: [
      {
        path: "/w/a.txt",
        kind: { type: "update" },
        diff: "@@ -1,2 +1,2 @@\n one\n-two\n+TWO\n\\ No newline at end of file",
      },
      { path: "/w/b.txt", kind: { type: "add" }, diff: "x\ny\n" },
      { path: "/w/c.txt", kind: { type: "delete" }, diff: "gone\n" },
    ],
  };
  expect(callsOf(item, "/w").map((c) => [c.call, c.name, c.title])).toEqual([
    ["f", "Edit", "Edit a.txt"],
    ["f:1", "Write", "Write b.txt"],
    ["f:2", "Edit", "Delete c.txt"],
  ]);
  expect(resultsOf(item, "/w", "/b").map((r) => [r.call, r.change?.path, r.change?.added, r.change?.removed])).toEqual([
    ["f", "a.txt", 1, 1],
    ["f:1", "b.txt", 2, 0],
    ["f:2", "c.txt", 0, 1],
  ]);
  const refused = resultsOf({ ...item, status: "declined" }, "/w", "/b");
  expect(refused.every((r) => !r.ok && !r.change)).toBe(true);
});

test("a failed command keeps its exit code", () => {
  const item: Item = {
    type: "commandExecution",
    id: "c",
    command: "x",
    status: "failed",
    exitCode: 2,
    aggregatedOutput: "bad\n",
  };
  expect(resultsOf(item, "/w", "/b")).toEqual([{ call: "c", ok: false, text: "Exit code 2\nbad" }]);
});

test("a policy reads back as its mode, and the person's own sandbox settings stay", () => {
  for (const { id } of MODES) {
    if (id === "plan") continue;
    const p = policyOf(id);
    expect(
      modeOf({ approvalPolicy: p.approvalPolicy, approvalsReviewer: p.approvalsReviewer, sandbox: p.sandboxPolicy }),
    ).toBe(id);
  }
  const own = { sandbox_workspace_write: { writable_roots: ["/x"], network_access: true } };
  expect(policyOf("acceptEdits", ["/y"], own).sandboxPolicy).toMatchObject({
    writableRoots: ["/x", "/y"],
    networkAccess: true,
  });
});

test("limits are named by their length, and another limit after its model", () => {
  const main = {
    limitId: "codex",
    primary: { usedPercent: 12.34, windowDurationMins: 299, resetsAt: 10 },
    secondary: { usedPercent: 50, windowDurationMins: 10080 },
  };
  const other = { limitId: "x", limitName: "GPT Spark", primary: { usedPercent: 1, windowDurationMins: 10080 } };
  expect(codexWindows(main, { codex: main, x: other })).toEqual([
    { name: "five_hour", usedPercent: 12.3, resetsAt: 10_000 },
    { name: "seven_day", usedPercent: 50 },
    { name: "seven_day_gpt_spark", usedPercent: 1 },
  ]);
});

test("a plan with one window of 30 days has it named", () => {
  expect(codexWindows({ primary: { usedPercent: 4, windowDurationMins: 43_200 } } as never)).toEqual([
    { name: "thirty_day", usedPercent: 4 },
  ]);
});

test("probes: the account, the model in force, limits only with a plan, and MCP servers turned off by name", async () => {
  using dir = tempDir();
  expect(accountOf({ account: null, requiresOpenaiAuth: true })).toBeUndefined();
  expect(accountOf({ account: null, requiresOpenaiAuth: false })).toEqual({ provider: "custom" });
  const profile = { id: "p", agent: "codex" as const, dir: dir.path };
  const key = fakeCodex({ "account/read": () => ({ account: { type: "apiKey" }, requiresOpenaiAuth: true }) });
  expect(await codexUsage(profile, { keepApiKey: false, start: key.start })).toEqual({ nothing: true });
  // A Codex too old for the question.
  expect(await codexUsage(profile, { keepApiKey: false, start: fakeCodex().start })).toEqual({ unsupported: true });
  const servers: Record<string, { command: string; enabled?: boolean }> = { gh: { command: "x" } };
  const codex = fakeCodex({
    "config/read": () => ({ config: { model: "gpt-small", mcp_servers: servers } }),
    "config/value/write": (p) => {
      expect(p.keyPath).toBe("mcp_servers.gh.enabled");
      servers.gh!.enabled = p.value;
      return {};
    },
    "config/mcpServer/reload": () => ({}),
    "mcpServerStatus/list": () => ({
      data:
        servers.gh!.enabled === false
          ? []
          : [{ name: "gh", runtimeStatus: null, tools: { a: {} }, toolsError: null, authStatus: "unsupported" }],
    }),
  });
  const o = { keepApiKey: false, start: codex.start };
  expect((await codexBaseline(profile, o))?.model).toBe("gpt-small");
  expect(await codexMcp(profile, dir.path, { action: "list" }, o)).toMatchObject([
    { name: "gh", state: "on", tools: 1 },
  ]);
  expect(await codexMcp(profile, dir.path, { action: "off", server: "gh" }, o)).toMatchObject([
    { name: "gh", state: "off" },
  ]);
  await expect(codexMcp(profile, dir.path, { action: "off", server: "no" }, o)).rejects.toThrow("no MCP server");
});
