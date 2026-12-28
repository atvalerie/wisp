import { mkdirSync, statSync } from "node:fs";
import {
  type AgentDefinition,
  BUILTIN_TOOL_NAMES,
  createSdkMcpServer,
  type HookCallback,
  type Options,
  type SdkMcpToolDefinition,
  tool,
} from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { FileChange, WorkChange, WorkTool } from "../protocol.ts";
import { agentGuard } from "./agent-tools.ts";
import { fetchGuard } from "./claude-files.ts";
import { fileChange } from "./claude-results.ts";
import { threadGuard } from "./claude-threads.ts";
import { mcpNames, workerMcpServers } from "./claude-worker-mcp.ts";
import type { DriverContext } from "./driver.ts";
import { messageGuard } from "./message-tools.ts";
import { customAgents } from "./worker-agents.ts";
import { GUEST, workerSystemPrompt } from "./worker-prompt.ts";

type Worker = NonNullable<DriverContext["worker"]>;

/** Each wisp tool as Claude Code names it, and the built-in it stands for in the transcript. */
const BUILT_IN: Record<WorkTool, string> = {
  read: "Read",
  write: "Write",
  edit: "Edit",
  glob: "Glob",
  grep: "Grep",
  run: "Bash",
};
const PREFIX = "mcp__wisp__";
export const WISP_TOOLS = Object.keys(BUILT_IN).map((t) => PREFIX + t);

/** The built-ins a worker session keeps. None reads or writes a file or runs a command here. */
export const KEEP = [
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
];

/** Every other built-in, switched off by name as well. */
// Not `Task`: it is an alias of Agent, and naming it here takes Agent away (seen with a real model).
export const OFF = [
  ...BUILTIN_TOOL_NAMES.filter((t) => !KEEP.includes(t)),
  "BashOutput",
  "KillShell",
  "MultiEdit",
  "LS",
];

/** `mcp`: the worker's own MCP tools this process was started with (claude-worker-mcp.ts). */
const allowed = (name: string, mcp: readonly string[] = []) =>
  name.startsWith(PREFIX) || KEEP.includes(name) || mcp.includes(name);

/** A tool of one of the worker's own MCP servers. */
const theirs = (name: string) => name.startsWith("mcp__") && !name.startsWith(PREFIX);

/** The built-in name a wisp tool reads as, `server: tool` for a worker's MCP tool. Other names pass. */
export function shownTool(name: string): string {
  if (theirs(name)) {
    const [server, ...rest] = name.slice("mcp__".length).split("__");
    return `${server}: ${rest.join("__")}`;
  }
  const tool = name.startsWith(PREFIX) ? (name.slice(PREFIX.length) as WorkTool) : undefined;
  return (tool && BUILT_IN[tool]) || name;
}

/** What a worker session does with a tool before anyone is asked. */
export function workerDecision(
  name: string,
  mode: string | undefined,
  mcp: readonly string[] = [],
): "allow" | "deny" | "ask" {
  if (!allowed(name, mcp)) return "deny";
  // A worker's own MCP tool runs there as `run` does: plan refuses it, yolo set there allows it.
  if (theirs(name)) return mode === "plan" ? "deny" : mode === "bypassPermissions" ? "allow" : "ask";
  if (!name.startsWith(PREFIX)) return "ask";
  const tool = shownTool(name);
  if (tool === "Read" || tool === "Glob" || tool === "Grep") return "allow";
  if (mode === "plan") return "deny";
  // yolo, set from that computer itself (kb/yolo.md).
  if (mode === "bypassPermissions") return "allow";
  if (mode === "acceptEdits" && (tool === "Write" || tool === "Edit")) return "allow";
  return "ask";
}

/**
 * Refuses, in every permission mode and for every subagent, any tool but the wisp tools, `KEEP` and
 * the worker's own MCP tools `mcp`.
 */
export const guardOf =
  (mcp: readonly string[]): HookCallback =>
  async (input) => {
    if (input.hook_event_name !== "PreToolUse" || allowed(input.tool_name, mcp)) return {};
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: `${input.tool_name} would act on the core's machine, not the project: use the wisp tools.`,
      },
    };
  };

export const guard = guardOf([]);

const OS_NAMES: Record<string, string> = { win32: "Windows", darwin: "macOS", linux: "Linux" };

/** The file changes of worker calls, kept until the call's result reaches the transcript (kb/worker-diffs.md). */
export class WorkerChanges {
  private readonly waiting = new Map<string, WorkChange[]>();

  add(tool: WorkTool, input: Record<string, unknown>, change: WorkChange) {
    const key = `${tool}\0${String(input.file_path)}`;
    this.waiting.set(key, [...(this.waiting.get(key) ?? []), change]);
  }

  /** The change for a call's result, as a built-in Edit or Write reports it, if one waits. */
  take(name: string, input: unknown, cwd: string): FileChange | undefined {
    if (!name.startsWith(PREFIX)) return undefined;
    const file = (input as { file_path?: unknown } | undefined)?.file_path;
    const key = `${name.slice(PREFIX.length)}\0${String(file)}`;
    const change = this.waiting.get(key)?.shift();
    if (!this.waiting.get(key)?.length) this.waiting.delete(key);
    if (!change) return undefined;
    return fileChange(
      change.created ? "Write" : "Edit",
      { filePath: change.file, structuredPatch: change.hunks, type: change.created ? "create" : "update" },
      cwd,
    );
  }
}

/** What wisp adds to the system prompt of a worker session, before the rest of the append. */
export function workerPrompt(worker: Worker, cwd: string): string {
  return [
    `The project of this session is on another machine: the worker "${worker.name}", running ${OS_NAMES[worker.os] ?? worker.os}, in the folder ${cwd}.`,
    "The files and the shell of the machine you run on are not the project, and you cannot reach that machine's files or shell.",
    "Use the wisp tools for everything: read, write, edit, glob, grep and run all act on the worker.",
    "Read files with read and search with glob and grep, not with commands through run: they need no approval and show the person what you looked at.",
    `run gives the command to ${worker.shell ?? "the worker's shell"}, so write commands for that shell.`,
    `Give paths on the worker, absolute under ${cwd} or relative to it.`,
    lentText(worker.folders?.() ?? []),
  ].join(" ");
}

/**
 * What the agent is told of the folders the worker lends beside the session's (kb/add-dir.md).
 * Only the person at that computer adds one, with /add-dir there.
 */
export function lentText(folders: string[]): string {
  const add =
    "A path outside them is refused: if you need one, ask the person to lend its folder with /add-dir PATH at that computer.";
  if (!folders.length) return `The worker lends only that folder. ${add}`;
  return `The worker also lends these folders, where the tools work too: ${folders.join(", ")}. ${add}`;
}

/** What plan mode asks for in a worker session, where no plan file can be written. */
export const PLAN_INSTRUCTIONS =
  "Explore the project on the worker with the read, glob and grep tools, which are the only ones that work in plan mode. You cannot write a plan file here. When the plan is ready, write the whole plan in your reply, then call ExitPlanMode so the person can approve it.";

/** The six tools, each forwarding its input to the worker as it came. `changed` gets a write's or edit's change. */
export function workerTools(
  worker: Worker,
  changed?: (tool: WorkTool, input: Record<string, unknown>, change: WorkChange) => void,
  // biome-ignore lint/suspicious/noExplicitAny: each tool has its own schema, as createSdkMcpServer takes them
): SdkMcpToolDefinition<any>[] {
  const forward = (name: WorkTool) => async (input: Record<string, unknown>) => {
    const r = await worker.call(name, input);
    if (r.ok && r.change) changed?.(name, input, r.change);
    // A picture read on the worker is one the model sees, as the built-in Read gives it (kb/worker-pictures.md).
    const picture = r.ok && r.image ? [{ type: "image" as const, data: r.image.data, mimeType: r.image.mime }] : [];
    return { content: [...picture, { type: "text" as const, text: r.text }], ...(r.ok ? {} : { isError: true }) };
  };
  const path = z.string().describe("A path on the worker: absolute, or relative to the session's folder");
  const readOnly = { annotations: { readOnlyHint: true } };
  const shell = worker.shell ?? "the worker's shell";
  return [
    tool(
      "read",
      "Read a file on the worker. Gives its lines numbered from 1. A PNG, JPEG, GIF or WebP comes back as a picture you can see. Use this whenever you need a file's contents, rather than cat, type or Get-Content through run, and read a file before you edit it. offset is the first line to give (1 based) and limit how many, 2000 by default: use them for long files.",
      { file_path: path, offset: z.number().int().optional(), limit: z.number().int().optional() },
      forward("read"),
      readOnly,
    ),
    tool(
      "write",
      "Write a whole file on the worker, making its folders, replacing it if it exists. To change part of a file that exists, use edit instead.",
      { file_path: path, content: z.string() },
      forward("write"),
    ),
    tool(
      "edit",
      "Change a file on the worker by replacing old_string with new_string. Copy old_string exactly from what read showed, indentation included and without the line numbers. It must occur once unless replace_all is true: give more surrounding lines to make it unique.",
      { file_path: path, old_string: z.string(), new_string: z.string(), replace_all: z.boolean().optional() },
      forward("edit"),
    ),
    tool(
      "glob",
      "Find files on the worker by name pattern, such as **/*.ts or src/**/test_*.py, under path or the session's folder. Use this to find files, rather than ls, dir or find through run.",
      { pattern: z.string(), path: path.optional() },
      forward("glob"),
      readOnly,
    ),
    tool(
      "grep",
      "Search file contents on the worker for a regular expression. output_mode: files_with_matches (the default) lists files, content gives matching lines with numbers, count counts them. glob limits the files searched, -i ignores case. Use this to search, rather than grep, rg, findstr or Select-String through run.",
      {
        pattern: z.string(),
        path: path.optional(),
        glob: z.string().optional(),
        output_mode: z.enum(["files_with_matches", "content", "count"]).optional(),
        "-i": z.boolean().optional(),
      },
      forward("grep"),
      readOnly,
    ),
    tool(
      "run",
      `Run a command on the worker in the session's folder, with ${shell}. For building, testing, git and the like. Not for reading or searching files: read, glob and grep do that. timeout is in ms, 120000 by default and at most 600000. Output is cut when long.`,
      { command: z.string(), timeout: z.number().int().optional() },
      forward("run"),
    ),
  ];
}

/** Subagents of a worker session: the built-in types by their own names, each with wisp tools only. */
export function workerAgents(worker: Worker, cwd: string): Record<string, AgentDefinition> {
  // Claude Code still adds its own environment lines to a subagent's prompt: the guard goes there too.
  const base = [workerPrompt(worker, cwd), worker.reach === "own" ? GUEST : undefined].filter(Boolean).join(" ");
  const looking = ["read", "glob", "grep"].map((t) => PREFIX + t);
  const agent = (description: string, role: string, tools: string[]): AgentDefinition => ({
    description,
    prompt: `${role} ${base}`,
    tools,
    disallowedTools: OFF,
    ...(worker.reach === "own" ? { omitClaudeMd: true } : {}),
  });
  const own = {
    "general-purpose": agent(
      "A general agent for research and multi-step tasks on the worker's project.",
      "You are a subagent doing one task in the project. Report what you found or did.",
      [...WISP_TOOLS, ...mcpNames(worker.tools?.() ?? [])],
    ),
    Explore: agent(
      "A fast agent for finding files and code in the worker's project. It changes nothing.",
      "You are a subagent that finds files and code. You change nothing. Report what you found, with paths.",
      looking,
    ),
    Plan: agent(
      "An agent that studies the worker's project and designs a plan. It changes nothing.",
      "You are a subagent that studies the project and writes a plan. You change nothing.",
      looking,
    ),
  };
  const mcp = mcpNames(worker.tools?.() ?? []);
  const custom = customAgents(
    worker.customAgents?.() ?? [],
    { prefix: PREFIX, all: [...WISP_TOOLS, ...mcp], mcp, base, guest: worker.reach === "own", off: OFF },
    Object.keys(own),
  );
  return { ...custom, ...own };
}

/** Makes the empty folder an agent of a worker session runs in here. One another user made first is not used. */
export function makeScratch(worker: Worker): string {
  mkdirSync(worker.scratch, { recursive: true, mode: 0o700 });
  const made = statSync(worker.scratch);
  if (!made.isDirectory() || (process.getuid && made.uid !== process.getuid())) {
    throw new Error(`${worker.scratch} is not this user's folder`);
  }
  return worker.scratch;
}

/** The query options of a worker session (kb/worker-tools-off.md, kb/worker-privacy.md). */
export function workerOptions(
  worker: Worker,
  cwd: string,
  append: string | undefined,
  changed?: Parameters<typeof workerTools>[1],
  // biome-ignore lint/suspicious/noExplicitAny: each tool has its own schema
  more: SdkMcpToolDefinition<any>[] = [],
): Partial<Options> & { append: string } {
  makeScratch(worker);
  const guest = worker.reach === "own";
  const mcp = worker.tools?.() ?? [];
  return {
    cwd: worker.scratch,
    tools: KEEP,
    disallowedTools: OFF,
    toolAliases: Object.fromEntries(Object.entries(BUILT_IN).map(([tool, builtIn]) => [builtIn, PREFIX + tool])),
    mcpServers: {
      ...workerMcpServers(worker, mcp),
      wisp: createSdkMcpServer({
        name: "wisp",
        version: "1",
        tools: [...workerTools(worker, changed), ...more],
        alwaysLoad: true,
      }),
    },
    strictMcpConfig: true,
    agents: workerAgents(worker, cwd),
    hooks: {
      PreToolUse: [
        { hooks: [mcp.length ? guardOf(mcpNames(mcp)) : guard, fetchGuard, threadGuard, agentGuard, messageGuard] },
      ],
    },
    planModeInstructions: PLAN_INSTRUCTIONS,
    systemPrompt: { type: "custom", prompt: workerSystemPrompt(workerPrompt(worker, cwd), append, guest) },
    settingSources: guest ? [] : ["user"],
    settings: { autoMemoryEnabled: false },
    append: "",
  };
}
