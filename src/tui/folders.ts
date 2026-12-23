// A new folder, typed in place in the sidebar, and which folder this computer shares.
import { mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import type { Connection } from "../client/connection.ts";
import { type Place, withinRoot } from "../client/places.ts";
import { confine, folderNameProblem, realRoot, WorkFailure } from "../worker/paths.ts";
import { switchCore } from "./cores.ts";
import * as ed from "./editor.ts";
import { chord, type Key } from "./keys.ts";
import { addLentFolder } from "./lend-folders.ts";
import { pickPlace } from "./places.ts";
import { isOwn, ownWorker } from "./reach.ts";
import { EDITS } from "./rename.ts";
import { type Effect, notice, type State } from "./state.ts";
import { geometry } from "./views/frame.ts";

type NewFolder = Extract<Effect, { kind: "newFolder" }>;

/**
 * Whether a typed `n` makes a folder: only on an empty prompt with no session open, right after a
 * pick in the sidebar or while a home folder is refused. Otherwise it is the first letter of a prompt.
 */
export function folderKeyFree(state: State): boolean {
  if (state.editor.text || state.panel || state.open !== undefined) return false;
  return !!state.placeFocus || !!state.lending?.broad;
}

/** Asks for a name under the picked folder or computer, or under the refused home folder. */
export function startNewFolder(state: State) {
  const editor = ed.emptyEditor();
  if (state.lending?.broad) {
    state.newFolder = { core: state.at, place: { cwd: state.lending.root }, editor, here: true };
    return;
  }
  const place: Place = { ...(state.newWorker ? { worker: state.newWorker } : {}), cwd: state.newCwd };
  if (!place.cwd) return notice(state, "pick a folder first", "warn", 4000);
  if (isOwn(state) && (place.worker === undefined || place.worker !== ownWorker(state)?.name)) {
    return notice(state, "a guest makes folders on its own computer only", "warn", 6000);
  }
  state.sidebar = true;
  if (!geometry(state).sidebar) return notice(state, "too narrow for a new folder here", "warn");
  state.newFolder = { core: state.at, place, editor, ...(state.onComputer ? { computer: true } : {}) };
}

/** Keys while a name is typed: the send key makes it, the cancel key drops it. */
export function newFolderKey(state: State, key: Key): Effect[] {
  const typing = state.newFolder!;
  const actions = state.settings.bindings.get(chord(key)) ?? [];
  if (actions.includes("send")) {
    state.newFolder = undefined;
    const name = typing.editor.text.trim();
    if (!name) return [];
    if (typing.lend) {
      addLentFolder(state, name);
      return [];
    }
    const { core, place, here } = typing;
    return [{ kind: "newFolder", core, place, name, ...(here ? { here } : {}) }];
  }
  if (actions.includes("cancel")) {
    state.newFolder = undefined;
    return [];
  }
  const edit = actions.map((a) => EDITS[a]).find(Boolean);
  if (edit) typing.editor = edit(typing.editor);
  else if (key.text && !key.ctrl && !key.alt && !key.super) typing.editor = ed.insert(typing.editor, key.text);
  return [];
}

/** Makes the folder where it was asked, then picks it: on this computer it is shared in place of the old one. */
export async function newFolderRequest(state: State, c: Connection, effect: NewFolder) {
  if (effect.here) return newFolderHere(state, effect);
  const { worker } = effect.place;
  const made = await c.request({
    type: "make_folder",
    parent: effect.place.cwd,
    name: effect.name,
    ...(worker ? { worker } : {}),
  });
  pickPlace(state, effect.core, { ...(worker ? { worker } : {}), cwd: made.cwd });
}

function newFolderHere(state: State, effect: NewFolder) {
  switchCore(state, effect.core);
  const problem = folderNameProblem(effect.name);
  if (problem) return notice(state, problem, "warn", 6000);
  try {
    const root = realRoot(effect.place.cwd);
    const path = confine(root, root, effect.name);
    mkdirSync(path, { recursive: true });
    shareHere(state, confine(root, root, effect.name));
  } catch (error) {
    const why = error instanceof WorkFailure ? error.message : `could not make it: ${(error as Error).message}`;
    notice(state, why, "warn", 6000);
  }
}

/** This computer shares `path` from now on, or, at the computer that runs the agent, starts there. */
export function shareHere(state: State, path: string) {
  if (state.local) {
    state.cwd = path;
    pickPlace(state, state.at, { cwd: path });
    return;
  }
  const move = state.lending?.move;
  if (!move) return notice(state, "this computer shares no folder here", "warn", 6000);
  state.open = undefined;
  state.newPool = undefined;
  move(path);
}

/** `/folder PATH`: the folder this computer shares, a path from the shared one or with `~`. */
export function folderCommand(state: State, arg: string) {
  if (!arg) return notice(state, "/folder PATH", "textDim", 6000, "the folder this computer shares");
  const from = state.local ? state.cwd : (state.lending?.root ?? process.cwd());
  const path = resolve(from, arg.replace(/^~(?=$|[\\/])/, homedir()));
  try {
    if (!statSync(path).isDirectory()) throw new Error();
  } catch {
    return notice(state, `no folder ${path}`, "warn", 6000);
  }
  shareHere(state, realRoot(path));
}

/** A folder row of this computer outside what it shares: picking it shares it. */
export function pickedOwnFolder(state: State, place: Place) {
  const lent = state.lending;
  const mine = ownWorker(state);
  if (!lent?.move || !mine || place.worker !== mine.name || lent.broad) return;
  const all = lent.lent?.all ?? [lent.root];
  if (all.some((root) => withinRoot(root, place.cwd, process.platform))) return;
  shareHere(state, place.cwd);
}
