// A workflow's live progress, from the fields Claude Code puts on task_progress (kb/workflow-progress.md).
import type { WorkflowAgent, WorkflowProgress } from "../protocol.ts";

type Item = {
  type?: string;
  index?: number;
  title?: string;
  label?: string;
  phaseIndex?: number;
  model?: string;
  state?: string;
  tokens?: number;
  toolCalls?: number;
  lastToolName?: string;
};

/** The fields the SDK's types leave out. */
export type WorkflowFields = {
  workflow_progress?: Item[];
  workflow_agent_tool_calls?: { index: number; toolCalls: number }[];
};

/**
 * Folds one task_progress into the run's progress. A frame with `workflow_progress` carries the
 * whole list. One without carries only tool call counts, by agent index. Undefined when it says nothing.
 */
export function foldWorkflow(
  last: WorkflowProgress | undefined,
  indexes: number[],
  m: WorkflowFields,
): { progress: WorkflowProgress; indexes: number[] } | undefined {
  if (m.workflow_progress) {
    const phases = m.workflow_progress.filter((i) => i.type === "workflow_phase").map((i) => i.title ?? "");
    const items = m.workflow_progress.filter((i) => i.type === "workflow_agent");
    return { progress: { phases, agents: items.map(agentOf) }, indexes: items.map((i) => i.index ?? 0) };
  }
  if (!last || !m.workflow_agent_tool_calls?.length) return undefined;
  const agents = last.agents.slice();
  for (const { index, toolCalls } of m.workflow_agent_tool_calls) {
    const at = indexes.indexOf(index);
    if (at >= 0) agents[at] = { ...agents[at]!, tools: toolCalls };
  }
  return { progress: { phases: last.phases, agents }, indexes };
}

function agentOf(i: Item): WorkflowAgent {
  return {
    label: i.label ?? `agent ${i.index ?? ""}`.trim(),
    state: i.state ?? "",
    ...(i.phaseIndex ? { phase: i.phaseIndex } : {}),
    ...(i.model ? { model: i.model } : {}),
    ...(i.tokens ? { tokens: i.tokens } : {}),
    ...(i.toolCalls ? { tools: i.toolCalls } : {}),
    ...(i.lastToolName ? { lastTool: i.lastToolName } : {}),
  };
}
