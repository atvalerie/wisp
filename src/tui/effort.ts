// `/effort`: the levels the model offers and ultracode, in a picker of their own (kb/ultracode.md).
import type { ModelOption } from "../protocol.ts";
import { DEFAULT_EFFORT } from "./panel.ts";
import { modelRows } from "./pickers.ts";
import { type Effect, notice, openAgent, openView, type PanelRow, pickerAgent, type State } from "./state.ts";

/** A few words for each level, as Claude Code's own picker describes them. */
export const EFFORT_WORDS: Record<string, string> = {
  // DEFAULT_EFFORT, spelled out: panel.ts imports this file, so its constant may not be set yet.
  default: "the model's own",
  low: "quick, fewer tool calls",
  medium: "balanced",
  high: "thinks longer",
  xhigh: "thinks much longer",
  max: "the most thinking, slowest",
  // Codex's own two.
  none: "no thinking",
  minimal: "hardly any thinking",
};

export const ULTRACODE = "ultracode";

/** Ultracode is Claude Code's, and needs its own tools: a session on another computer runs wisp's instead. */
export function ultracodeHere(state: State): boolean {
  if (state.panel?.defaults) return false;
  if ((openAgent(state)?.backend ?? "claude") !== "claude") return false;
  const view = openView(state);
  return view ? !view.transcript.worker : !state.newWorker;
}

/** The levels the agent's model offers, `default` first, the current one marked, then ultracode apart. */
export function effortRows(state: State, models: ModelOption[]): PanelRow[] {
  const agent = pickerAgent(state);
  const model = modelRows(models, agent).find((r) => r.current);
  const levels = model?.efforts?.length ? [DEFAULT_EFFORT, ...model.efforts] : [];
  const now = agent?.effort ?? DEFAULT_EFFORT;
  const rows: PanelRow[] = levels.map((level) => ({
    id: level,
    label: level,
    description: EFFORT_WORDS[level] ?? "",
    current: level === now,
  }));
  if (!ultracodeHere(state)) return rows;
  const on = !!agent?.ultracode;
  return [
    ...rows,
    { id: "apart", label: "", heading: true },
    {
      id: ULTRACODE,
      label: ULTRACODE,
      description: "agent workflows, uses much more of the plan",
      tags: [on ? "on" : "off"],
    },
  ];
}

/** Enter on a row: a level is chosen, ultracode turns over. */
export function chooseEffort(state: State, row: PanelRow, effects: Effect[]) {
  if (row.id === ULTRACODE) {
    const on = !pickerAgent(state)?.ultracode;
    effects.push({ kind: "configure", change: { ultracode: on }, label: `ultracode: ${on ? "on" : "off"}` });
    return;
  }
  if (row.current) return notice(state, `effort ${row.label} is already in use`);
  const effort = row.id === DEFAULT_EFFORT ? null : row.id;
  effects.push({ kind: "configure", change: { effort }, label: `effort: ${row.id}` });
}

/** The levels of the agent's model once its list has arrived, else every one there is. */
function effortsKnown(state: State): string[] {
  const models = state.choices.get(state.open ?? "")?.models;
  const efforts = models && modelRows(models, openAgent(state)).find((r) => r.current)?.efforts;
  return efforts?.length ? [DEFAULT_EFFORT, ...efforts] : Object.keys(EFFORT_WORDS);
}

/** `/effort LEVEL`: a level by name, as Claude Code's own command takes it. */
export function effortCommand(state: State, level: string, effects: Effect[]) {
  const known = effortsKnown(state);
  if (!known.includes(level)) return notice(state, `no effort ${level}`, "warn", 6000, known.join(" "));
  effects.push({
    kind: "configure",
    change: { effort: level === DEFAULT_EFFORT ? null : level },
    label: `effort: ${level}`,
  });
}
