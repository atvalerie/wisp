// The open session's background tasks: the status line's count and the panel that lists them.
import { agentDetail, backgroundOf, rowTask, taskDetail, taskRow, workflowRows } from "../client/background.ts";
import { type Effect, notice, type PanelRow, type State } from "./state.ts";

export const backgroundTasks = (state: State) => backgroundOf(state.sessions.find((s) => s.id === state.open));

/** Each task, and a workflow's agents under it. Only a task's own row stops anything. */
export function backgroundRows(state: State): PanelRow[] {
  return backgroundTasks(state).flatMap(({ agent, task }) => [
    { id: taskRow(agent, task.id), label: task.description || task.id, description: taskDetail(task) },
    ...(task.workflow ? workflowRows(task.workflow) : []).map((r) =>
      r.agent
        ? { id: "", label: `  ${r.label}`, description: agentDetail(r.agent) }
        : { id: "", label: r.label, heading: true },
    ),
  ]);
}

/** Enter on a row stops that task. */
export function stopTask(state: State, row: PanelRow, effects: Effect[]) {
  const picked = rowTask(row.id);
  if (state.open === undefined || !picked) return;
  effects.push({ kind: "stopTask", session: state.open, ...picked });
  notice(state, `stopping ${row.label}`);
}
