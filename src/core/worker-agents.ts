// A worker's own custom agents as subagents of its sessions (kb/worker-custom-agents.md).
import type { AgentDefinition } from "@anthropic-ai/claude-agent-sdk";
import { AGENT_LIMITS, type WorkerAgent, type WorkTool } from "../protocol.ts";

const NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** The agents a worker offers, checked and capped, or undefined when malformed. */
export function workerAgentList(raw: unknown): WorkerAgent[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const kept: WorkerAgent[] = [];
  for (const a of raw as Partial<WorkerAgent>[]) {
    if (typeof a !== "object" || a === null) return undefined;
    if (typeof a.name !== "string" || !NAME.test(a.name)) return undefined;
    if (typeof a.description !== "string" || typeof a.prompt !== "string") return undefined;
    if (a.tools !== undefined && (!Array.isArray(a.tools) || a.tools.some((t) => typeof t !== "string"))) {
      return undefined;
    }
    if (a.model !== undefined && typeof a.model !== "string") return undefined;
    if (kept.length >= AGENT_LIMITS.agents || kept.some((k) => k.name === a.name)) continue;
    kept.push({
      name: a.name,
      description: a.description.slice(0, AGENT_LIMITS.description),
      prompt: a.prompt.slice(0, AGENT_LIMITS.prompt),
      ...(a.tools ? { tools: a.tools.slice(0, AGENT_LIMITS.tools).map((t) => t.slice(0, 200)) } : {}),
      ...(a.model ? { model: a.model.slice(0, 100) } : {}),
    });
  }
  return kept;
}

/** Claude Code's tool names as the worker's own. Others in a definition are dropped. */
const AS_WORK: Record<string, WorkTool> = {
  Read: "read",
  Write: "write",
  Edit: "edit",
  MultiEdit: "edit",
  NotebookEdit: "edit",
  Glob: "glob",
  LS: "glob",
  Grep: "grep",
  Bash: "run",
};

/**
 * The definitions for the `agents` option. `all`: the tools of a definition without its own list.
 * `mcp`: the worker's MCP tools by full name. A guest's model is dropped: it would spend the owner's
 * account on a model the owner did not choose, past any cap set for the guest.
 */
export function customAgents(
  agents: readonly WorkerAgent[],
  o: { prefix: string; all: string[]; mcp: string[]; base: string; guest: boolean; off: string[] },
  taken: readonly string[],
): Record<string, AgentDefinition> {
  const out: Record<string, AgentDefinition> = {};
  for (const a of agents) {
    if (taken.includes(a.name)) continue;
    const tools = a.tools
      ? [...new Set(a.tools.flatMap((t) => (AS_WORK[t] ? [o.prefix + AS_WORK[t]] : o.mcp.includes(t) ? [t] : [])))]
      : o.all;
    out[a.name] = {
      description: a.description,
      prompt: `${a.prompt}\n\n${o.base}`,
      tools,
      disallowedTools: o.off,
      ...(a.model && !o.guest ? { model: a.model } : {}),
      ...(o.guest ? { omitClaudeMd: true } : {}),
    };
  }
  return out;
}
