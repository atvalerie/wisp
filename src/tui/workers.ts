import { folderProblem, isAway, whereRuns, workersNow } from "../client/workers.ts";
import type { CoreInfo, WorkerInfo } from "../protocol.ts";
import { ownWorker, placeOwn } from "./reach.ts";
import { notice, type SessionView, type State } from "./state.ts";

/** The computers the core says are connected now, from its `core_info`. */
export function workersArrived(state: State, info: CoreInfo) {
  const before = state.workers ?? [];
  state.workers = workersNow(state.workers, info.workers, state.local);
  const left = before.filter((w) => !state.workers?.some((n) => n.name === w.name));
  if (left.length) {
    const kept = (state.gone ?? []).filter((g) => !left.some((w) => w.name === g.name));
    state.gone = [...kept, ...left];
  }
  state.gone = state.gone?.filter((g) => !state.workers?.some((w) => w.name === g.name));
  placeLent(state);
  placeOwn(state);
}

const named = (state: State, name: string | undefined) =>
  name === undefined ? undefined : state.workers?.find((w) => w.name === name);

type Pushed =
  | { type: "worker_joined"; name: string; os: string; root: string; device: string; first: boolean }
  | { type: "worker_left"; name: string; device: string }
  | { type: "worker_replaced"; message: string };

/** A computer joining, leaving or replaced, as the core tells it. One that left stays listed as away. */
export function workerPushed(state: State, push: Pushed) {
  if (push.type === "worker_replaced") return notice(state, push.message, "warn", 8000);
  const others = (state.workers ?? []).filter((w) => w.name !== push.name);
  if (push.type === "worker_left") {
    const left = state.workers?.find((w) => w.name === push.name);
    state.workers = others;
    if (left) state.gone = [...(state.gone ?? []).filter((w) => w.name !== left.name), left];
    return notice(state, `${push.name} is away`, "textMute", 4000);
  }
  const { type: _, first, ...worker } = push;
  state.workers = [...others, worker];
  state.gone = state.gone?.filter((w) => w.name !== push.name);
  placeOwn(state);
  if (placeLent(state) || worker.device === state.device?.id) return;
  notice(state, first ? `${push.name} joined, with ${push.root}` : `${push.name} is back`, "textMute", 4000);
}

/** The first time this device's own computer for the shared folder is known: a new session goes there. */
function placeLent(state: State): boolean {
  const lent = state.lending;
  const mine = ownWorker(state);
  const own = lent && !lent.placed && mine?.root === lent.root ? mine : undefined;
  if (!own || !lent) return false;
  lent.placed = true;
  notice(state, `folder shared${state.core ? ` with ${state.core}` : ""}`, "textMute", 6000);
  state.open = undefined;
  state.newPool = undefined;
  state.newWorker = own.name;
  state.newCwd = own.root;
  return true;
}

/** Why the next new session cannot start where it is meant to, or undefined. */
export function workerProblem(state: State): string | undefined {
  if (state.newWorker === undefined) return undefined;
  const worker = named(state, state.newWorker);
  if (!worker) return `${state.newWorker} is away: pick a folder on a computer that is here`;
  return folderProblem(worker, state.newCwd);
}

/** Where a session runs when on another computer, and whether it is away. Undefined on the core's computer. */
export function sessionWorker(
  state: State,
  view: SessionView | undefined,
  name = view?.transcript.worker?.name,
): { text: string; away: boolean } | undefined {
  if (!name) return undefined;
  const os = view?.transcript.worker?.os ?? named(state, name)?.os;
  return { text: whereRuns(name, os), away: isAway(state.workers, name) };
}

export type { WorkerInfo };
