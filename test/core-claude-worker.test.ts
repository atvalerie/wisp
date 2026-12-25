import { expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk";
import { BUILTIN_TOOL_NAMES } from "@anthropic-ai/claude-agent-sdk";
import { agentGuard } from "../src/core/agent-tools.ts";
import { claudeDriver } from "../src/core/claude.ts";
import { fetchGuard } from "../src/core/claude-files.ts";
import { threadGuard } from "../src/core/claude-threads.ts";
import {
  guard,
  KEEP,
  OFF,
  PLAN_INSTRUCTIONS,
  shownTool,
  WISP_TOOLS,
  workerDecision,
  workerTools,
} from "../src/core/claude-worker.ts";
import type { DriverContext, DriverOutput } from "../src/core/driver.ts";
import { messageGuard } from "../src/core/message-tools.ts";
import { SUBAGENT_SUMMARIES } from "../src/core/prompt-append.ts";
import { tempDir } from "./support/harness.ts";

const S = { uuid: "u", session_id: "cs" };

/** A Claude Code that keeps the options it was started with, plays `messages`, then waits to be closed. */
function recorded(messages: unknown[], seen: { options?: any; prompt?: AsyncIterable<any> }) {
  return ((params: { options: unknown; prompt: AsyncIterable<any> }) => {
    seen.options = params.options;
    seen.prompt = params.prompt;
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

function context(
  dir: string,
  calls: unknown[],
  out: DriverOutput[],
  mode?: string,
  reach: "all" | "own" = "all",
): DriverContext {
  return {
    session: "s1",
    agent: "a1",
    cwd: "/srv/work/app",
    blobs: dir,
    chosen: mode ? { mode } : {},
    remember() {},
    emit: (o) => void out.push(o),
    worker: {
      name: "box",
      os: "linux",
      shell: "a POSIX shell (sh)",
      scratch: join(dir, "scratch", "s1"),
      reach,
      call: async (tool, input) => {
        calls.push({ tool, input });
        return { ok: tool !== "run", text: `${tool} answered` };
      },
    },
  };
}

test("a worker session starts Claude Code with no local file or shell tool, for the agent and every subagent, in an empty folder, told where the project is", async () => {
  using dir = tempDir();
  const seen: { options?: any } = {};
  const out: DriverOutput[] = [];
  const driver = claudeDriver(context(dir.path, [], out), {
    keepApiKey: false,
    append: () => SUBAGENT_SUMMARIES,
    query: recorded([], seen),
  });
  driver.prompt("hi");
  const end = Date.now() + 2000;
  while (!seen.options && Date.now() < end) await Bun.sleep(5);
  const o = seen.options;
  expect(o.tools).toEqual([
    "Agent",
    "AskUserQuestion",
    "EnterPlanMode",
    "ExitPlanMode",
    "TodoWrite",
    "TaskCreate",
    "TaskGet",
    "TaskList",
    "TaskUpdate",
    "SendMessage",
    "SubagentHandback",
  ]);
  expect(o.disallowedTools).toEqual(OFF);
  // Every built-in this SDK knows is either kept on purpose or switched off by name.
  for (const name of BUILTIN_TOOL_NAMES) expect(KEEP.includes(name) !== OFF.includes(name)).toBe(true);
  for (const name of [
    "Bash",
    "PowerShell",
    "Read",
    "Write",
    "Edit",
    "NotebookEdit",
    "Glob",
    "Grep",
    "LSP",
    "Monitor",
    "WebFetch",
    "WebSearch",
    "Skill",
    "Workflow",
  ])
    expect(o.disallowedTools).toContain(name);
  // Subagents: the built-in types under their own names, each held to wisp tools, none of them local.
  expect(Object.keys(o.agents).sort()).toEqual(["Explore", "Plan", "general-purpose"]);
  expect(o.agents["general-purpose"].tools).toEqual(WISP_TOOLS);
  expect(o.agents.Explore.tools).toEqual(["mcp__wisp__read", "mcp__wisp__glob", "mcp__wisp__grep"]);
  for (const a of Object.values(o.agents) as { tools: string[]; disallowedTools: string[]; prompt: string }[]) {
    expect(a.tools.every((t) => t.startsWith("mcp__wisp__"))).toBe(true);
    expect(a.disallowedTools).toEqual(OFF);
    expect(a.prompt).toContain("Use the wisp tools for everything");
  }
  // A hook refuses any other tool in every mode, subagents included.
  expect(o.hooks.PreToolUse[0].hooks).toEqual([guard, fetchGuard, threadGuard, agentGuard, messageGuard]);
  expect(o.planModeInstructions).toBe(PLAN_INSTRUCTIONS);
  expect(o.strictMcpConfig).toBe(true);
  expect(Object.keys(o.mcpServers)).toEqual(["wisp"]);
  expect(o.mcpServers.wisp.type).toBe("sdk");
  expect(o.toolAliases).toEqual({
    Read: "mcp__wisp__read",
    Write: "mcp__wisp__write",
    Edit: "mcp__wisp__edit",
    Glob: "mcp__wisp__glob",
    Grep: "mcp__wisp__grep",
    Bash: "mcp__wisp__run",
  });
  expect(o.allowedTools).toBeUndefined();
  expect(o.cwd).toBe(join(dir.path, "scratch", "s1"));
  expect(existsSync(o.cwd) && readdirSync(o.cwd)).toEqual([]);
  // A prompt of wisp's own in place of Claude Code's, so no block about the core's machine.
  expect(o.extraArgs).toBeUndefined();
  expect(o.systemPrompt.type).toBe("custom");
  const append: string = o.systemPrompt.prompt;
  expect(append).toContain('the worker "box", running Linux, in the folder /srv/work/app');
  expect(append).toContain("run gives the command to a POSIX shell (sh)");
  expect(append).toContain("you cannot reach that machine's files or shell");
  expect(append).toContain("Use the wisp tools for everything");
  expect(append.endsWith(`\n\n${SUBAGENT_SUMMARIES}`)).toBe(true);
  // The owner's own machine: user settings (their CLAUDE.md) kept, memory off.
  expect(o.settingSources).toEqual(["user"]);
  expect(o.settings).toEqual({ autoMemoryEnabled: false });
  expect(append).not.toContain("guest");
  for (const a of Object.values(o.agents) as { omitClaudeMd?: boolean }[]) expect(a.omitClaudeMd).toBeUndefined();
  await driver.stop();
});

test("a guest's worker session loads nothing of the owner's: no settings source, no memory, no CLAUDE.md for subagents, a guard in the prompt", async () => {
  using dir = tempDir();
  const seen: { options?: any } = {};
  const driver = claudeDriver(context(dir.path, [], [], undefined, "own"), {
    keepApiKey: false,
    append: () => SUBAGENT_SUMMARIES,
    query: recorded([], seen),
  });
  driver.prompt("hi");
  const end = Date.now() + 2000;
  while (!seen.options && Date.now() < end) await Bun.sleep(5);
  const o = seen.options;
  expect(o.settingSources).toEqual([]);
  expect(o.settings).toEqual({ autoMemoryEnabled: false });
  expect(o.strictMcpConfig).toBe(true);
  expect(o.plugins).toBeUndefined();
  expect(o.extraArgs).toBeUndefined();
  expect(o.systemPrompt.type).toBe("custom");
  expect(o.systemPrompt.prompt).toContain("You are running on a guest computer");
  expect(o.systemPrompt.prompt).toContain('the worker "box", running Linux');
  for (const a of Object.values(o.agents) as { omitClaudeMd?: boolean; prompt: string }[]) {
    expect(a.omitClaudeMd).toBe(true);
    expect(a.prompt).toContain("You are running on a guest computer");
  }
  await driver.stop();
});

test("each wisp tool hands its input to the worker as it came, and gives back only its text", async () => {
  using dir = tempDir();
  const calls: unknown[] = [];
  const tools = workerTools(context(dir.path, calls, []).worker!);
  expect(tools.map((t) => t.name)).toEqual(["read", "write", "edit", "glob", "grep", "run"]);
  const edit = tools.find((t) => t.name === "edit")!;
  expect(await edit.handler({ file_path: "a.ts", old_string: "x", new_string: "y" }, {})).toEqual({
    content: [{ type: "text", text: "edit answered" }],
  });
  expect(calls).toEqual([{ tool: "edit", input: { file_path: "a.ts", old_string: "x", new_string: "y" } }]);
  const run = tools.find((t) => t.name === "run")!;
  expect(await run.handler({ command: "make" }, {})).toEqual({
    content: [{ type: "text", text: "run answered" }],
    isError: true,
  });
});

test("reads and searches go ahead, writes and commands are asked by mode, and calls read like the built-ins", async () => {
  expect(["read", "glob", "grep"].map((t) => workerDecision(`mcp__wisp__${t}`, "default"))).toEqual([
    "allow",
    "allow",
    "allow",
  ]);
  expect(["write", "edit", "run"].map((t) => workerDecision(`mcp__wisp__${t}`, "default"))).toEqual([
    "ask",
    "ask",
    "ask",
  ]);
  expect(["write", "edit", "run"].map((t) => workerDecision(`mcp__wisp__${t}`, "acceptEdits"))).toEqual([
    "allow",
    "allow",
    "ask",
  ]);
  expect(["write", "edit", "run", "read"].map((t) => workerDecision(`mcp__wisp__${t}`, "plan"))).toEqual([
    "deny",
    "deny",
    "deny",
    "allow",
  ]);
  expect(shownTool("mcp__wisp__run")).toBe("Bash");
  expect(workerDecision("ExitPlanMode", "plan")).toBe("ask");
  expect(workerDecision("Agent", "default")).toBe("ask");
  expect(["Read", "Bash", "WebFetch", "mcp__other__x"].map((t) => workerDecision(t, "bypassPermissions"))).toEqual([
    "deny",
    "deny",
    "deny",
    "deny",
  ]);
  const hook = (tool_name: string) =>
    guard(
      {
        hook_event_name: "PreToolUse",
        tool_name,
        tool_input: {},
        tool_use_id: "x",
        session_id: "s",
        transcript_path: "",
        cwd: "",
      } as never,
      "x",
      { signal: new AbortController().signal },
    );
  expect(await hook("mcp__wisp__run")).toEqual({});
  expect(await hook("Agent")).toEqual({});
  expect(await hook("Bash")).toMatchObject({
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny" },
  });
  expect(shownTool("mcp__other__run")).toBe("other: run");

  using dir = tempDir();
  const seen: { options?: any } = {};
  const out: DriverOutput[] = [];
  const messages = [
    {
      type: "assistant",
      parent_tool_use_id: null,
      message: {
        id: "m1",
        model: "claude-main",
        content: [
          {
            type: "tool_use",
            id: "T1",
            name: "mcp__wisp__edit",
            input: { file_path: "/srv/work/app/src/a.ts", old_string: "x", new_string: "y" },
          },
        ],
      },
      ...S,
    },
  ];
  const driver = claudeDriver(context(dir.path, [], out), { keepApiKey: false, query: recorded(messages, seen) });
  driver.prompt("go");
  const end = Date.now() + 2000;
  while (!out.some((o) => o.type === "tool_call") && Date.now() < end) await Bun.sleep(5);
  expect(out.find((o) => o.type === "tool_call")).toMatchObject({ name: "Edit", title: "Edit src/a.ts" });
  const signal = new AbortController().signal;
  expect(await seen.options.canUseTool("mcp__wisp__read", { file_path: "a" }, { signal, toolUseID: "R1" })).toEqual({
    behavior: "allow",
  });
  const asked = seen.options.canUseTool(
    "mcp__wisp__run",
    { command: "make test" },
    { signal, toolUseID: "B1", title: "wisp - run (MCP)" },
  );
  await Bun.sleep(5);
  const ask = out.find((o) => o.type === "asked");
  expect(ask).toMatchObject({ type: "asked", call: "B1", title: "Bash: make test" });
  driver.answer((ask as { ask: string }).ask, "allow");
  expect(await asked).toEqual({ behavior: "allow" });
  await driver.stop();
});

test("a write or edit on the worker reaches the transcript with the diff a built-in Edit gives", async () => {
  using dir = tempDir();
  const seen: { options?: any } = {};
  const out: DriverOutput[] = [];
  const ctx = context(dir.path, [], out);
  const file = "/srv/work/app/src/a.ts";
  const change = {
    file,
    created: false,
    hunks: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: [" keep", "-x", "+y"] }],
  };
  ctx.worker!.call = async () => ({ ok: true, text: "Edited src/a.ts: one place.", change });
  const input = { file_path: file, old_string: "x", new_string: "y" };
  const messages = [
    {
      type: "assistant",
      parent_tool_use_id: null,
      message: {
        id: "m1",
        model: "claude-main",
        content: [{ type: "tool_use", id: "E1", name: "mcp__wisp__edit", input }],
      },
      ...S,
    },
    // Stands in for Claude Code calling the in-process tool, through the MCP SDK server's internals.
    async () => {
      await seen.options.mcpServers.wisp.instance._registeredTools.edit.handler(input, {});
    },
    {
      type: "user",
      parent_tool_use_id: null,
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "E1", content: "Edited src/a.ts: one place." }],
      },
      ...S,
    },
  ];
  const driver = claudeDriver(ctx, { keepApiKey: false, query: recorded(messages, seen) });
  driver.prompt("go");
  const end = Date.now() + 2000;
  while (!out.some((o) => o.type === "tool_result") && Date.now() < end) await Bun.sleep(5);
  expect(out.find((o) => o.type === "tool_result")).toMatchObject({
    call: "E1",
    ok: true,
    change: { path: "src/a.ts", added: 1, removed: 1, hunks: change.hunks },
  });
  await driver.stop();
});

async function waitFor(check: () => boolean) {
  const end = Date.now() + 2000;
  while (!check() && Date.now() < end) await Bun.sleep(5);
  expect(check()).toBe(true);
}

test("the agent hears of the folders its worker lends at its start and when the person there changes them", async () => {
  using dir = tempDir();
  const seen: { options?: any; prompt?: AsyncIterable<any> } = {};
  let folders = ["/srv/docs"];
  const ctx = context(dir.path, [], []);
  ctx.worker!.folders = () => folders;
  // A choice made on the core's machine never reaches a session on another computer.
  ctx.chosen = { folders: ["/home/owner/private"] };
  const driver = claudeDriver(ctx, { keepApiKey: false, query: recorded([], seen) });
  driver.prompt("one");
  await waitFor(() => !!seen.options);
  expect(seen.options.systemPrompt.prompt).toContain(
    "The worker also lends these folders, where the tools work too: /srv/docs.",
  );
  expect(seen.options.additionalDirectories).toBeUndefined();
  const got: unknown[] = [];
  void (async () => {
    for await (const m of seen.prompt!) got.push(m.message.content);
  })();
  await waitFor(() => got.length === 1);
  driver.prompt("two");
  await waitFor(() => got.length === 2);
  expect(got).toEqual(["one", "two"]);
  folders = [];
  driver.prompt("three");
  await waitFor(() => got.length === 3);
  expect(got[2]).toEqual([
    { type: "text", text: "three" },
    {
      type: "text",
      text: expect.stringContaining("(wisp: the folders lent changed.) The worker lends only that folder."),
    },
  ]);
});

test("a session on the core's machine starts Claude Code with its added folders", async () => {
  using dir = tempDir();
  const seen: { options?: any } = {};
  const { worker: _, ...ctx } = context(dir.path, [], []);
  ctx.chosen = { folders: ["/srv/docs"] };
  const driver = claudeDriver(ctx, { keepApiKey: false, query: recorded([], seen) });
  driver.prompt("hi");
  await waitFor(() => !!seen.options);
  expect(seen.options.additionalDirectories).toEqual(["/srv/docs"]);
});

test("new MCP tools on the worker start the agent again at the next prompt, with them, resuming", async () => {
  using dir = tempDir();
  const starts: any[] = [];
  const seen: { options?: any } = {};
  const query = recorded([{ type: "system", subtype: "init", ...S, model: "m", permissionMode: "default" }], seen);
  let tools: { server: string; name: string; inputSchema: Record<string, unknown> }[] = [];
  const ctx = context(dir.path, [], []);
  ctx.worker!.tools = () => tools;
  const driver = claudeDriver(ctx, {
    keepApiKey: false,
    query: ((params: any) => {
      starts.push(params.options);
      return query(params);
    }) as typeof query,
  });
  driver.prompt("one");
  await waitFor(() => starts.length === 1);
  expect(Object.keys(starts[0].mcpServers)).toEqual(["wisp"]);
  driver.prompt("two");
  await Bun.sleep(20);
  expect(starts).toHaveLength(1);
  tools = [{ server: "db", name: "query", inputSchema: { type: "object" } }];
  driver.prompt("three");
  await waitFor(() => starts.length === 2);
  expect(Object.keys(starts[1].mcpServers)).toEqual(["db", "wisp"]);
  expect(starts[1].resume).toBe("cs");
});
