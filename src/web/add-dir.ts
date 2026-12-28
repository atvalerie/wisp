// `/add-dir PATH` and `/remove-dir PATH` on the page: another folder of the computer that runs the
// agents for the open session (kb/add-dir.md). Only the owner's own devices add one.
import { corePath } from "../client/places.ts";
import type { Deps } from "./actions.ts";
import { agentOf } from "./sheets.ts";
import { notice } from "./state.ts";

const TYPED = /^\/(add|remove)-dir(?:\s+(.*))?$/s;

/** True when the prompt was one of these, run here and not sent to the agent. */
export async function typedDir(d: Deps, text: string): Promise<boolean> {
  const m = TYPED.exec(text.trim());
  const { state } = d;
  const session = state.sessions.find((s) => s.id === state.open);
  if (!m || !session) return false;
  const arg = (m[2] ?? "").trim();
  const view = state.views.get(session.id)?.transcript;
  if (view?.worker ?? session.worker) {
    notice(state, `only the person at ${view?.worker?.name ?? session.worker} adds its folders`, "warn");
  } else if (!arg) {
    const folders = agentOf(state)?.folders ?? [];
    notice(state, folders.length ? folders.join("   ") : "no folders added", "info", 10_000);
  } else if (!state.welcome?.owner) {
    notice(state, "folders are added from your own devices", "warn");
  } else {
    const path = corePath(arg, state.welcome.home, view?.cwd || session.cwd);
    const remove = m[1] === "remove";
    const done = await d.link.request({
      type: "configure_agent",
      session: session.id,
      ...(remove ? { removeFolder: path } : { addFolder: path }),
    });
    if (done) notice(state, remove ? `folder taken back: ${path}` : `folder added: ${path}`, "info");
  }
  d.changed();
  return true;
}
