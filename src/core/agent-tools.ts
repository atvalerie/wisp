import { type HookCallback, type SdkMcpToolDefinition, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { FileToolsAround } from "./claude-files.ts";
import { threadDecision } from "./claude-threads.ts";
import type { SessionAgents } from "./driver.ts";

export const ASK_AGENT = "mcp__wisp__ask_agent";

/** Another agent is asked by the main agent alone: a subagent's call is refused (kb/cross-agents.md). */
export const agentGuard: HookCallback = async (input) => {
  if (input.hook_event_name !== "PreToolUse" || input.tool_name !== ASK_AGENT || !input.agent_id) return {};
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: "A subagent cannot ask another agent: say what to ask it, and the main agent does.",
    },
  };
};

export type AgentToolsAround = Omit<FileToolsAround, "files"> & { agents: SessionAgents };

const said = (text: string, error = false) => ({
  content: [{ type: "text" as const, text }],
  ...(error ? { isError: true } : {}),
});

/** `ask_agent`: another agent as this one's subagent (kb/cross-agents.md). */
// biome-ignore lint/suspicious/noExplicitAny: each tool has its own schema, as createSdkMcpServer takes them
export function agentTools(around: AgentToolsAround): SdkMcpToolDefinition<any>[] {
  return [
    tool(
      "ask_agent",
      "Have a different coding agent do a task as your subagent, in this session's folder: Codex when you are Claude, Claude when you are Codex, or an account on another provider such as Nexus, whatever its program. Use it when the person asks for that agent, or for a second opinion from another model. It works until it is done, and the result is its final reply. agent: claude, codex, or the name of an account the person set up. prompt: everything it needs, since it sees nothing of this conversation. model: only when the person named one. continue: the id an earlier result gave, to go on with that agent where it stopped.",
      {
        agent: z.string(),
        prompt: z.string(),
        model: z.string().optional(),
        continue: z.string().optional(),
      },
      async (input) => {
        const refused = around.agents.refused();
        if (refused) return said(refused, true);
        const prompt = input.prompt.trim();
        if (!prompt) return said("The other agent needs a prompt.", true);
        const mode = around.mode();
        // It spends an account, as a thread does. Plan mode asks too: the other agent changes nothing there.
        const decided = mode === "plan" ? "ask" : threadDecision(mode);
        if (decided === "deny") return said("No other agent is asked in this permission mode.", true);
        const call = around.callOf(input);
        const signal = around.stopped();
        const first = prompt.split("\n")[0]!;
        const title = `ask ${input.agent}: ${first.length > 80 ? `${first.slice(0, 79)}…` : first}`;
        if (decided === "ask" && !(await around.ask(call, title, signal))) {
          return said("The person did not let the other agent be asked.", true);
        }
        const r = await around.agents.run({ ...input, prompt }, { call, mode, signal });
        return said(r.text, !r.ok);
      },
    ),
  ];
}
