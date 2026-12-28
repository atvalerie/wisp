import { profileLabel } from "./accounts.ts";
import type { Action, Segment } from "./defaults.ts";
import type { Key } from "./keys.ts";
import { openPanel } from "./panel.ts";
import { type Effect, notice, openAgent, type PanelKind, type State } from "./state.ts";
import { geometry } from "./views/frame.ts";
import { statusLayout } from "./views/status.ts";

/** The status line's pills that open something, and what they open. The rest are not stops. */
export const BAR_STOPS: Partial<Record<Segment, PanelKind>> = {
  model: "model",
  profile: "profile",
  account: "profile",
  mode: "mode",
  changes: "changes",
  subagents: "subagents",
  background: "background",
};

/** The stops shown now, left to right. A pill given way or hidden is not one. */
export function barStops(state: State): Segment[] {
  return statusLayout(state, geometry(state).status.width)
    .at.map((a) => a.segment)
    .filter((s) => BAR_STOPS[s]);
}

/** Moves focus from the prompt to the first stop. False when there is none. */
export function enterBar(state: State): boolean {
  const first = barStops(state)[0];
  if (first) state.barFocus = first;
  return !!first;
}

/**
 * Keys while a pill has focus: left and right move, the send key opens it, up or the cancel key
 * goes back to the prompt. Any other key also goes back and is handled there, so typing is kept.
 */
export function barKey(state: State, _key: Key, actions: Action[], effects: Effect[]): boolean {
  const stops = barStops(state);
  const at = stops.indexOf(state.barFocus!);
  if (actions.includes("left") || actions.includes("right")) {
    const next = stops[Math.max(0, Math.min(stops.length - 1, at + (actions.includes("left") ? -1 : 1)))];
    state.barFocus = next;
    return true;
  }
  const focused = state.barFocus!;
  state.barFocus = undefined;
  if (actions.includes("send") || (focused === "subagents" && actions.includes("down"))) {
    const kind = at === -1 ? undefined : BAR_STOPS[focused];
    if (kind) openPanel(state, kind, effects);
    return true;
  }
  return actions.includes("up") || actions.includes("cancel");
}

/** Moves the open agent to the next available profile in config order, around the end. */
export function nextProfile(state: State, effects: Effect[]) {
  const now = openAgent(state)?.profile ?? "default";
  const from = state.profiles.findIndex((p) => p.id === now);
  const next = [...state.profiles.slice(from + 1), ...state.profiles.slice(0, from + 1)].find(
    (p) => p.available && p.id !== now,
  );
  if (!next) return notice(state, "no other account to switch to");
  effects.push({
    kind: "configure",
    change: { profile: next.id },
    label: `profile: ${profileLabel(state.profiles, next.id)}`,
  });
}
