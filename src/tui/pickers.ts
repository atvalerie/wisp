import { CoreError } from "../client/connection.ts";
import type { AgentView } from "../client/transcript.ts";
import type { ModelOption, SessionId } from "../protocol.ts";
import { AGENT_NAMES, backendOf, profileLabel } from "./accounts.ts";
import type { Backend, Choices } from "./backend.ts";
import { isCurrent } from "./cores.ts";
import { effortRows } from "./effort.ts";
import { DEFAULT_EFFORT, shownRows, slashRows } from "./panel.ts";
import { type Effect, modesOf, notice, openAgent, type PanelRow, pickerAgent, type State, withYolo } from "./state.ts";
import { readableModel } from "./views/parts.ts";

/** Runs the pickers' effects. `session` creates the session when there is none, since choices are per session. */
export async function runPicker(
  state: State,
  effect: Extract<Effect, { kind: "load" | "configure" | "cycleMode" }>,
  backend: Backend,
  session: () => Promise<SessionId>,
) {
  try {
    const panel = state.panel;
    const id = await session();
    if (effect.kind === "load") {
      const choices = await backend.options(id);
      state.choices.set(id, choices);
      if (isCurrent(state) && state.panel === panel) fill(state, choices);
      return;
    }
    if (effect.kind === "configure") {
      await backend.configure(id, effect.change);
      return notice(state, effect.label);
    }
    const modes = modesOf(state);
    if (!modes.length) return notice(state, "no permission modes", "warn");
    const now = modes.findIndex((m) => m.id === (openAgent(state)?.mode ?? "default"));
    const next = modes[(now + 1) % modes.length]!;
    await backend.configure(id, { mode: next.id });
    notice(state, `mode: ${next.name}`);
  } catch (error) {
    const change = effect.kind === "configure" ? effect.change : { mode: "" };
    let what = "effort";
    if (change.addFolder !== undefined || change.removeFolder !== undefined) what = "folders";
    else if (change.profile !== undefined) what = "profile";
    else if (change.ultracode !== undefined) what = "ultracode";
    else if (change.subagentModel !== undefined) what = "subagent model";
    else if (change.mode !== undefined) what = "mode";
    else if (change.model !== undefined) what = "model";
    if (error instanceof CoreError && error.code === "turn_running") {
      return notice(state, `the ${what} ${what === "folders" ? "change" : "changes"} after this turn`, "warn");
    }
    if (effect.kind === "load") {
      return notice(state, "could not list the choices", "warn", 6000, (error as Error).message);
    }
    notice(state, `could not change the ${what}`, "warn", 6000, (error as Error).message);
  }
}

function fill(state: State, choices: Choices) {
  const panel = state.panel;
  if (!panel) return;
  const agent = pickerAgent(state);
  if (choices.profiles) state.profiles = choices.profiles;
  if (panel.kind === "slash") {
    panel.rows = slashRows(state);
  } else if (panel.kind === "profile") {
    panel.rows = profileRows(state);
  } else if (panel.kind === "effort") {
    panel.rows = effortRows(state, choices.models);
  } else if (panel.kind === "subagentModel") {
    panel.rows = subagentModelRows(choices.models, agent);
  } else if (panel.kind === "mode") {
    panel.rows = withYolo(state, choices.modes).map((m) => ({
      id: m.id,
      label: m.name,
      description: m.description,
      current: m.id === (agent?.mode ?? "default"),
    }));
  } else {
    panel.rows = modelRows(choices.models, agent);
    panel.effort = agent?.effort ?? DEFAULT_EFFORT;
  }
  if (panel.kind !== "slash")
    panel.selected = Math.max(
      0,
      shownRows(state).findIndex((r) => r.current),
    );
}

/** "Same as the agent" first, then the models, the one subagents run on now marked. */
export function subagentModelRows(models: ModelOption[], agent: Partial<AgentView> | undefined): PanelRow[] {
  const chosen = agent?.subagentModel;
  const rows = modelRows(models, chosen ? { model: chosen } : undefined).map(({ efforts: _, ...row }) => row);
  const own = agent?.modelName ?? (agent?.model ? readableModel(agent.model) : undefined);
  return [
    { id: SAME_MODEL, label: "Same as the agent", ...(own ? { description: own } : {}), current: !chosen },
    ...rows,
  ];
}

export const SAME_MODEL = "same";

export function chooseSubagentModel(state: State, row: PanelRow, effects: Effect[]) {
  if (row.current) return notice(state, `${row.label} is already in use`);
  const subagentModel = row.id === SAME_MODEL ? null : row.id;
  effects.push({ kind: "configure", change: { subagentModel }, label: `subagents: ${row.label}` });
}

/** The core's profiles, the agent's marked, one that cannot be used dimmed with the reason. */
export function profileRows(state: State): PanelRow[] {
  const current = pickerAgent(state)?.profile ?? "default";
  return state.profiles.map((p) => {
    let about: { description?: string; unavailable?: string } = {};
    if (!p.available) about = { description: p.reason ?? "not available", unavailable: p.reason ?? "not available" };
    else if (p.dir) about = { description: p.dir };
    const tags = [AGENT_NAMES[backendOf(p)], p.account?.plan].filter((t): t is string => !!t);
    return {
      id: p.id,
      label: profileLabel(state.profiles, p.id),
      ...(tags.length ? { tags } : {}),
      ...about,
      current: p.id === current,
    };
  });
}

/**
 * Every model the backend offers: its main ones, then those offered through a program, then the rest.
 * The current row has the agent's model as its id, or else the backend's id (`resolved`, else the model).
 */
export function modelRows(models: ModelOption[], agent: Partial<AgentView> | undefined): PanelRow[] {
  const model = agent?.model;
  const backendId = agent?.resolved ?? model;
  const exact = models.findIndex((m) => m.id === model);
  let current = -1;
  if (model) current = exact !== -1 ? exact : models.findIndex((m) => m.id === backendId || m.resolved === backendId);
  const rows = models.map((m, i): PanelRow & { group: number } => {
    const tags = [m.badge, m.note].filter((t): t is string => !!t);
    return {
      id: m.id,
      label: m.name,
      description: m.description || (tags.length ? undefined : m.id),
      current: i === current,
      efforts: m.efforts,
      ...(tags.length ? { tags } : {}),
      ...(m.overflow && !m.program ? { overflow: true } : {}),
      group: groupOf(m),
    };
  });
  return rows.sort((a, b) => a.group - b.group).map(({ group: _, ...row }) => row);
}

function groupOf(m: ModelOption): number {
  if (m.program) return 1;
  if (m.overflow) return 2;
  return 0;
}
