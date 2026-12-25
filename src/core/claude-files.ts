import { createSdkMcpServer, type HookCallback, type SdkMcpToolDefinition, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { CallId } from "../protocol.ts";
import type { SessionFiles } from "./driver.ts";

export const SEND_FILE = "mcp__wisp__send_file";
export const COMPUTERS = "mcp__wisp__computers";
export const FETCH_FILE = "mcp__wisp__fetch_file";
export const FILE_TOOLS = [SEND_FILE, COMPUTERS, FETCH_FILE];

/** A fetch is the main agent's alone: a subagent's call is refused (kb/file-fetch.md). */
export const fetchGuard: HookCallback = async (input) => {
  if (input.hook_event_name !== "PreToolUse" || input.tool_name !== FETCH_FILE || !input.agent_id) return {};
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason:
        "A subagent cannot fetch files: say which file is needed, and the main agent fetches it.",
    },
  };
};

/** What a send does in a permission mode when it stays with one person: as a file edit does. */
export function sendDecision(mode: string | undefined): "allow" | "deny" | "ask" {
  if (mode === "plan" || mode === "dontAsk") return "deny";
  if (mode === "acceptEdits" || mode === "bypassPermissions") return "allow";
  return "ask";
}

export type FileToolsAround = {
  files: SessionFiles;
  /** The permission mode in force now. */
  mode(): string | undefined;
  /**
   * Asks the person about the call, true when allowed. `always` offers "Always allow" too, and
   * resolves `"always"` when it is chosen.
   */
  ask(call: CallId | undefined, title: string, signal?: AbortSignal, always?: boolean): Promise<boolean | "always">;
  /** Aborts when the person cancels the turn. */
  stopped(): AbortSignal;
  /** The tool call these arguments came with, once the transcript has it. */
  callOf(input: Record<string, unknown>): CallId | undefined;
};

const said = (text: string, error = false) => ({
  content: [{ type: "text" as const, text }],
  ...(error ? { isError: true } : {}),
});

/**
 * `send_file` and `computers`. The send decides itself whether to ask, so a different person's
 * computer is asked about in every mode, bypass included (kb/file-transfers.md).
 */
// biome-ignore lint/suspicious/noExplicitAny: each tool has its own schema, as createSdkMcpServer takes them
export function fileTools(around: FileToolsAround): SdkMcpToolDefinition<any>[] {
  return [
    tool(
      "send_file",
      "Send a file or folder from this session's computer to another computer, such as a build result. It lands in that computer's inbox folder, never at a path you choose, and the person there may have to accept it. path: the file or folder here. to: a computer's name, as computers lists them. note: a short word on what it is, shown to the person receiving it. The result says where it landed.",
      { path: z.string(), to: z.string(), note: z.string().optional() },
      async (input, extra) => {
        const signal = signalOf(extra, around);
        const prepared = await around.files.prepare(input);
        if ("refused" in prepared) return said(prepared.refused, true);
        const call = around.callOf(input);
        const decided = prepared.asks ? "ask" : sendDecision(around.mode());
        if (decided === "deny") return said("Nothing is sent in this permission mode.", true);
        if (decided === "ask" && !(await around.ask(call, prepared.title, signal))) {
          return said("The person did not let it be sent.", true);
        }
        const r = await prepared.run(call, signal);
        return said(r.text, !r.ok);
      },
    ),
    tool(
      "fetch_file",
      "Fetch a file or folder from another computer to this session's computer. The person at that computer sees the path and allows it or not, each time: with nobody there it is refused. It lands in this computer's inbox folder, and the result says where. from: a computer's name, as computers lists them. path: the file or folder there, a whole path from / or ~ on the computer that runs the agents. note: a short word on why, shown to that person.",
      { from: z.string(), path: z.string(), note: z.string().optional() },
      async (input, extra) => {
        const fetch = around.files.prepareFetch;
        if (!fetch) return said("This session cannot fetch files.", true);
        if (around.mode() === "plan") return said("Nothing is fetched in plan mode.", true);
        const prepared = await fetch(input);
        if ("refused" in prepared) return said(prepared.refused, true);
        const r = await prepared.run(around.callOf(input), signalOf(extra, around));
        return said(r.text, !r.ok);
      },
    ),
    tool(
      "computers",
      "List the computers this session can send files to with send_file or fetch them from with fetch_file, with their system and whether they are online.",
      {},
      async () => said(around.files.computers()),
      { annotations: { readOnlyHint: true } },
    ),
  ];
}

/** The MCP request's own signal, when the SDK passes one, with the person's cancel of the turn. */
function signalOf(extra: unknown, around: FileToolsAround): AbortSignal {
  const given = (extra as { signal?: unknown } | undefined)?.signal;
  return given instanceof AbortSignal ? AbortSignal.any([given, around.stopped()]) : around.stopped();
}

/** For a session on the core's machine: the wisp tools beside Claude Code's own. */
// biome-ignore lint/suspicious/noExplicitAny: each tool has its own schema, as createSdkMcpServer takes them
export function wispServer(tools: SdkMcpToolDefinition<any>[]) {
  return createSdkMcpServer({ name: "wisp", version: "1", tools, alwaysLoad: true });
}
