import { joinInput, joinView } from "./join-view.ts";
import type { Input } from "./keys.ts";
import type { Effect, State } from "./state.ts";

/** `/join` in the client: the first-run view over the pane, for pasting another invite. */
export function openJoin(state: State) {
  state.settingsView = undefined;
  state.devicesView = undefined;
  state.help = false;
  state.panel = undefined;
  state.joinView = joinView(false, process.cwd());
}

/** A key or paste on /join, and what it asks the app to run. */
export function joinEffects(state: State, input: Extract<Input, { type: "key" | "paste" }>): Effect[] {
  const out = joinInput(state.joinView!, input);
  if (!out) return [];
  if (out.kind === "pair") return [{ kind: "pairInvite", ticket: out.ticket }];
  state.joinView = undefined;
  return [];
}
