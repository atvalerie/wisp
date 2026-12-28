// The open session's background tasks: the status line's count and the panel that lists them.
import { backgroundOf, rowTask, taskKind, taskRow } from "../client/background.ts";
import { type Effect, notice, type PanelRow, type State } from "./state.ts";

export const backgroundTasks = (state: State) => backgroundOf(state.sessions.find((s) => s.id === state.open));

export function backgroundRows(state: State): PanelRow[] {
  return backgroundTasks(state).map(({ agent, task }) => ({
    id: taskRow(agent, task.id),
    label: task.description || task.id,
    description: taskKind(task.kind),
  }));
}

/** Enter on a row stops that task. */
export function stopTask(state: State, row: PanelRow, effects: Effect[]) {
  const picked = rowTask(row.id);
  if (state.open === undefined || !picked) return;
  effects.push({ kind: "stopTask", session: state.open, ...picked });
  notice(state, `stopping ${row.label}`);
}
