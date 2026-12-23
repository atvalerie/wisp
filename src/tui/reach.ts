import { withinRoot } from "../client/places.ts";
// A guest (a device of `own` reach) works only on its own computer, and the client offers it
// nothing else. A device of any reach that shares a folder starts its new sessions there by default.

import { replyText } from "../client/reach.ts";
import type { WorkerInfo } from "../protocol.ts";
import { nameOf } from "./cores.ts";
import type { Action } from "./defaults.ts";
import { notice, type State } from "./state.ts";

export const isOwn = (state: State) => state.reach === "own";

/** This device's own worker on the open core, when it offers one now. */
export const ownWorker = (state: State): WorkerInfo | undefined =>
  state.device ? state.workers?.find((w) => w.device === state.device!.id) : undefined;

/** Where a new session goes when nothing else is picked: this device's own worker, else the core's folder. */
export function homePlace(state: State): [string | undefined, string] {
  const own = ownWorker(state);
  return own ? [own.name, own.root] : [undefined, state.cwd];
}

/** Whether a place is in a folder of the core's machine shared with this guest (kb/shares.md). */
export function inMyFolder(state: State, worker: string | undefined, cwd: string): boolean {
  return worker === undefined && (state.myFolders ?? []).some((f) => withinRoot(f, cwd));
}

/** The first time a core lists this device's own worker, new sessions start there. An `own` device has nowhere else. */
export function placeOwn(state: State) {
  const own = ownWorker(state);
  if (!own) return;
  const move = isOwn(state) ? state.newWorker !== own.name : !state.ownPlaced && state.newWorker === undefined;
  if (move) {
    state.newWorker = own.name;
    state.newCwd = own.root;
  }
  state.ownPlaced = true;
}

const OWN_CLOSED: Partial<Record<Action, string>> = {
  invite: "a guest cannot invite",
  profilePicker: "a guest cannot pick the account",
};

/** Why this device may not do `action` here: a guest, or a client away from the computer that runs the agents. */
function closedWhy(state: State, action: Action): string | undefined {
  if (isOwn(state) && OWN_CLOSED[action]) return OWN_CLOSED[action];
  if (!state.local && action === "invite") return `invites are made on ${nameOf(state, state.at)}`;
  if (!state.local && action === "note" && !state.note) return "no note";
  return undefined;
}

/** What this device may not do says why in one sentence instead. True when it was refused. */
export function ownRefuses(state: State, action: Action): boolean {
  const why = closedWhy(state, action);
  if (why) notice(state, why, "warn", 6000);
  return !!why;
}

/** Whether a command is offered at all: what this device may not do is not listed. */
export const offered = (state: State, action: Action) => !closedWhy(state, action);

/** A `forbidden` reply in words: the core refused because of what this device may reach. */
export const forbiddenText = (state: State, code: string | undefined, message: string): string =>
  replyText(isOwn(state), { code, message });
