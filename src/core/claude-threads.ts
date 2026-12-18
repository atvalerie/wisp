import { type HookCallback, type SdkMcpToolDefinition, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { FileToolsAround } from "./claude-files.ts";
import type { SessionThreads } from "./driver.ts";
import { titleFrom } from "./session.ts";

export const START_THREAD = "mcp__wisp__start_thread";
export const THREADS = "mcp__wisp__threads";
export const THREAD_TOOLS = [START_THREAD, THREADS];

export type ThreadToolsAround = Omit<FileToolsAround, "files"> & { threads: SessionThreads };

/** A thread is started by the main agent alone: a subagent's call is refused (kb/agent-threads.md). */
export const threadGuard: HookCallback = async (input) => {
  if (input.hook_event_name !== "PreToolUse" || input.tool_name !== START_THREAD || !input.agent_id) return {};
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason:
        "A subagent cannot start a thread: say what the thread should do, and the main agent starts it.",
    },
  };
};

/** What starting a thread does in a permission mode: it spends the account, so only yolo skips the question. */
export function threadDecision(mode: string | undefined): "allow" | "deny" | "ask" {
  if (mode === "plan" || mode === "dontAsk") return "deny";
  if (mode === "bypassPermissions") return "allow";
  return "ask";
}

const said = (text: string, error = false) => ({
  content: [{ type: "text" as const, text }],
  ...(error ? { isError: true } : {}),
});

// biome-ignore lint/suspicious/noExplicitAny: each tool has its own schema, as createSdkMcpServer takes them
export function threadTools(around: ThreadToolsAround): SdkMcpToolDefinition<any>[] {
  return [
    tool(
      "start_thread",
      "Start a new thread: a separate session in this session's folder on the same computer, whose agent works on prompt on its own while you go on. Use it when the person asks for work to run beside this conversation. prompt: everything that agent needs, since it sees nothing of this conversation. title: a few words for the person's list of sessions. The result gives the thread's id. You are not told when it finishes: read it with threads when the person asks.",
      { prompt: z.string(), title: z.string().optional() },
      async (input) => {
        const refused = around.threads.refused();
        if (refused) return said(refused, true);
        const prompt = input.prompt.trim();
        if (!prompt) return said("A thread needs a prompt.", true);
        const decided = threadDecision(around.mode());
        if (decided === "deny") return said("No thread is started in this permission mode.", true);
        const name = titleFrom(input.title ?? "") || titleFrom(prompt);
        if (
          decided === "ask" &&
          !(await around.ask(around.callOf(input), `start a thread: ${name}`, around.stopped()))
        ) {
          return said("The person did not let the thread start.", true);
        }
        const r = around.threads.start(prompt, input.title);
        return said(r.text, !r.ok);
      },
    ),
    tool(
      "threads",
      "Read the threads this session started with start_thread: whether each is working, waiting for the person or done, and its agent's latest reply. thread: one thread's id, for its whole latest reply. Without it, every thread with the start of its reply.",
      { thread: z.string().optional() },
      async (input) => said(around.threads.read(input.thread)),
      { annotations: { readOnlyHint: true } },
    ),
  ];
}
