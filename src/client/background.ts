// An agent's background tasks as the session listing gives them (kb/background-tasks.md).
import type { AgentId, BackgroundTask, SessionInfo } from "../protocol.ts";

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
