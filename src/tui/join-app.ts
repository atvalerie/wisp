import { switchCore } from "./cores.ts";
import { joinFailed } from "./join-view.ts";
import { lendHere } from "./lend.ts";
import { type Effect, notice, type State } from "./state.ts";

/**
 * Runs /join's pairing in the client: the new computer is added beside the others and shown, and
 * this folder is made available to it as on opening wisp. A failure stays on the view.
 */
export async function runJoinEffect(
  state: State,
  effect: Extract<Effect, { kind: "pairInvite" }>,
  changed: () => void,
  add: (name: string, session?: string) => void,
) {
  const view = state.joinView;
  if (!view) return;
  const { pairInvite } = await import("./join.ts");
  const got = await pairInvite(effect.ticket, view.cwd);
  if ("problem" in got) {
    joinFailed(view, got.problem);
    changed();
    return;
  }
  state.joinView = undefined;
  if ("linked" in got) {
    add(got.linked, got.session);
    switchCore(state, got.linked);
    notice(state, `joined ${got.linked}`);
    changed();
    return;
  }
  got.first?.close();
  const name = got.core.name;
  if (!state.cores.has(name)) add(name);
  switchCore(state, name);
  notice(state, `joined ${name}`);
  changed();
  void lendHere(state, changed, name, name);
}
