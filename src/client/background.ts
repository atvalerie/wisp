// An agent's background tasks as the session listing gives them (kb/background-tasks.md).
import type { AgentId, BackgroundTask, SessionInfo, WorkflowAgent, WorkflowProgress } from "../protocol.ts";
import { count } from "./stats.ts";

/** What a task is, in a word, by the kind its backend gives. */
export function taskKind(kind: string): string {
  if (kind === "local_bash") return "command";
  if (kind === "local_agent" || kind === "remote_agent") return "subagent";
  if (kind === "local_workflow") return "workflow";
  if (kind.includes("monitor")) return "monitor";
  return kind.replace(/^local_/, "").replace(/_/g, " ");
}

/** Every agent's background tasks in a session. */
export function backgroundOf(info: SessionInfo | undefined): { agent: AgentId; task: BackgroundTask }[] {
  return (info?.agents ?? []).flatMap((a) => (a.background ?? []).map((task) => ({ agent: a.agent, task })));
}

/** A row's id, and the agent and task back from it. */
export const taskRow = (agent: AgentId, task: string) => `${agent} ${task}`;
export function rowTask(id: string): { agent: AgentId; task: string } | undefined {
  const [agent, task] = id.split(" ");
  return agent && task ? { agent, task } : undefined;
}

export const BACKGROUND_TITLE = "Stop a background task";

/** A task's word in the list: its kind, and for a workflow how many agents are done. */
export function taskDetail(task: BackgroundTask): string {
  const kind = taskKind(task.kind);
  const agents = task.workflow?.agents;
  if (!agents?.length) return kind;
  return `${kind}  ${agents.filter((a) => a.state === "done").length}/${agents.length} done`;
}

/** A workflow's agents in order, each phase's under its title. A heading has no agent. */
export function workflowRows(w: WorkflowProgress): { label: string; agent?: WorkflowAgent }[] {
  const rows: { label: string; agent?: WorkflowAgent }[] = [];
  const phases = w.phases.length > 1 || w.agents.some((a) => !a.phase) ? w.phases : [];
  w.phases.forEach((title, i) => {
    const agents = w.agents.filter((a) => a.phase === i + 1);
    if (!agents.length) return;
    if (phases.length) rows.push({ label: title || `Phase ${i + 1}` });
    for (const agent of agents) rows.push({ label: agent.label, agent });
  });
  const loose = w.agents.filter((a) => !a.phase || a.phase > w.phases.length);
  if (loose.length && rows.length) rows.push({ label: "Other" });
  for (const agent of loose) rows.push({ label: agent.label, agent });
  return rows;
}

/** An agent's state and what it has spent: `running  12k tokens  3 tools  Bash`. */
export function agentDetail(a: WorkflowAgent): string {
  const parts = [a.state];
  if (a.tokens) parts.push(`${count(a.tokens)} tokens`);
  if (a.tools) parts.push(`${a.tools} ${a.tools === 1 ? "tool" : "tools"}`);
  if (a.lastTool && a.state === "running") parts.push(a.lastTool);
  return parts.join("  ");
}
