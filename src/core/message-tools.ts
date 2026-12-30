import { type HookCallback, type SdkMcpToolDefinition, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { FileToolsAround } from "./claude-files.ts";
import type { SessionMessages } from "./driver.ts";

export const MESSAGE_SESSION = "mcp__wisp__message_session";
export const MESSAGE_TOOLS = [MESSAGE_SESSION, "mcp__wisp__sessions"];

export type MessageToolsAround = Omit<FileToolsAround, "files"> & { messages: SessionMessages };

/** Another session is messaged by the main agent alone: a subagent's call is refused (kb/session-messages.md). */
export const messageGuard: HookCallback = async (input) => {
  if (input.hook_event_name !== "PreToolUse" || input.tool_name !== MESSAGE_SESSION || !input.agent_id) return {};
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: "A subagent cannot message another session: say what to send, and the main agent does.",
    },
  };
};

/**
 * What a message does in a permission mode. Plan mode sends none. Two linked sessions, or yolo,
 * need no question, and dontAsk refuses what would need one.
 */
export function messageDecision(mode: string | undefined, linked: boolean): "allow" | "deny" | "ask" {
  if (mode === "plan") return "deny";
  if (linked || mode === "bypassPermissions") return "allow";
  if (mode === "dontAsk") return "deny";
  return "ask";
}

const said = (text: string, error = false) => ({
  content: [{ type: "text" as const, text }],
  ...(error ? { isError: true } : {}),
});

/** `sessions` and `message_session`: the agent talks to other sessions' agents (kb/session-messages.md). */
// biome-ignore lint/suspicious/noExplicitAny: each tool has its own schema, as createSdkMcpServer takes them
export function messageTools(around: MessageToolsAround): SdkMcpToolDefinition<any>[] {
  return [
    tool(
      "sessions",
      "List the other wisp sessions this one can message with message_session: id, title, folder, agent with its model and account, and whether it is working. By default those in this session's folder and those linked to it. all: every one it can reach.",
      { all: z.boolean().optional() },
      async (input) => said(around.messages.list(input.all === true)),
      { annotations: { readOnlyHint: true } },
    ),
    tool(
      "message_session",
      "Send a message to another wisp session's agent. to: its id or exact title, as sessions lists them. text: everything it needs, since it sees nothing of this conversation. It reads the message after its current tool call, or at once when idle. Nobody waits: its reply, if any, comes later as a message to this session. Send only what the person wants passed on.",
      { to: z.string(), text: z.string() },
      async (input) => {
        const text = input.text.trim();
        if (!text) return said("A message needs text.", true);
        const prepared = around.messages.prepare(input.to.trim());
        if ("refused" in prepared) return said(prepared.refused, true);
        const decided = messageDecision(around.mode(), prepared.linked);
        if (decided === "deny") return said("No message is sent in this permission mode.", true);
        let always = false;
        if (decided === "ask") {
          const answer = await around.ask(around.callOf(input), prepared.title, around.stopped(), true);
          if (!answer) return said("The person did not let the message go.", true);
          always = answer === "always";
        }
        const r = prepared.send(text, always);
        return said(r.text, !r.ok);
      },
    ),
  ];
}
