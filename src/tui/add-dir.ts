// `/add-dir PATH` and `/remove-dir PATH`: another folder for the open session (kb/add-dir.md).
// On the core's machine it is the session's own list, set from the owner's own devices. On another
// computer it is what that computer lends, set by the person there, at its own screen.
import { homedir } from "node:os";
import { resolve } from "node:path";
import { corePath } from "../client/places.ts";
import { ownWorker } from "./reach.ts";
import { type Effect, notice, openAgent, openView, type State } from "./state.ts";

const LIST_MS = 10_000;

/** `/add-dir` alone lists the folders, with a path adds one. `remove`: `/remove-dir PATH`. */
export function addDirCommand(state: State, arg: string, effects: Effect[], remove = false) {
  if (state.open === undefined) return notice(state, "open a session first", "warn", 4000);
  const worker = openView(state)?.transcript.worker?.name;
  if (worker) return lent(state, worker, arg, remove);
  const folders = openAgent(state)?.folders ?? [];
  if (!arg) return listed(state, folders);
  if (!state.owner) return notice(state, "folders are added from your own devices", "warn", 6000);
  const path = state.local
    ? resolve(state.cwd, arg.replace(/^~(?=$|[\\/])/, homedir()))
    : corePath(arg, state.home, state.cwd);
  effects.push({
    kind: "configure",
    change: remove ? { removeFolder: path } : { addFolder: path },
    label: remove ? `folder taken back: ${path}` : `folder added: ${path}`,
  });
}

/** A session on another computer: only this screen's own lent worker takes a change. */
function lent(state: State, worker: string, arg: string, remove: boolean) {
  const mine = ownWorker(state)?.name === worker ? state.lending?.lent : undefined;
  if (!mine) {
    if (!arg) return notice(state, `${worker} lends its folders`, "textDim", 6000, "/add-dir - at that computer");
    return notice(state, `only the person at ${worker} adds its folders`, "warn", 6000, "/add-dir - there");
  }
  if (!arg) return listed(state, mine.added);
  try {
    if (remove) {
      const gone = mine.remove(arg);
      return notice(state, gone ? `no longer lent: ${arg}` : `not lent: ${arg}`, gone ? "textDim" : "warn", 6000);
    }
    notice(state, `lent too: ${mine.add(arg)}`, "success", 6000);
  } catch (error) {
    notice(state, (error as Error).message, "warn", 6000);
  }
}

function listed(state: State, folders: string[]) {
  if (!folders.length) return notice(state, "no folders added", "textDim", LIST_MS, "/add-dir PATH - add");
  notice(state, folders.join("   "), "textDim", LIST_MS, "/remove-dir PATH - take back");
}
