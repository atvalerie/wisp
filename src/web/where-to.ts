import { type Computer, computers } from "../client/places.ts";
import { folderProblem } from "../client/workers.ts";
import type { WorkerInfo } from "../protocol.ts";
import { ownCore, slotOf } from "./cores.ts";
import { notice, type WebState } from "./state.ts";

export const workersOf = (state: WebState, core: string | undefined): WorkerInfo[] => slotOf(state, core).workers ?? [];

export function placesOn(state: WebState, core: string): Computer[] {
  const slot = slotOf(state, core);
  const list = computers({
    core: slot.welcome?.name || core,
    coreHome: slot.welcome?.home ?? "",
    // As in the terminal, a session is listed once it has a title, or while it is open.
    sessions: slot.sessions
      .filter((s) => !s.archived && (s.title || (state.core === core && state.open === s.id)))
      .sort((a, b) => b.updatedAt - a.updatedAt),
    workers: slot.workers ?? [],
    ...(slot.welcome?.device ? { device: slot.welcome.device.id } : {}),
    local: false,
    guest: ownCore(slot),
  });
  // A folder just picked or made is listed before any session is in it.
  const at = state.where?.core === core ? state.where : undefined;
  const on = at && list.find((c) => (c.worker ?? "") === at.worker);
  if (at && on && !on.folders.some((f) => f.cwd === at.cwd)) on.folders.unshift({ cwd: at.cwd, sessions: [] });
  return list;
}

/** The computer a new session goes to, checked before sending: a problem to say, or what to send. */
export function whereTo(
  state: WebState,
  core: string | undefined,
  name: string,
  cwd: string,
): { problem: string } | { worker?: string } {
  if (!name) return {};
  const worker = workersOf(state, core).find((w) => w.name === name);
  if (!worker) return { problem: `${name} is away now: pick a folder on a computer that is here` };
  const problem = folderProblem(worker, cwd);
  return problem ? { problem } : { worker: worker.name };
}

type Pushed =
  | { type: "worker_joined"; name: string; os: string; root: string; device: string; first: boolean }
  | { type: "worker_left"; name: string; device: string }
  | { type: "worker_replaced"; message: string };

export function workerPushed(state: WebState, push: Pushed) {
  if (push.type === "worker_replaced") return notice(state, push.message, "warn", 8000);
  const others = (state.workers ?? []).filter((w) => w.name !== push.name);
  if (push.type === "worker_left") {
    state.workers = others;
    notice(state, `${push.name} is away`, "info", 4000);
    return;
  }
  const { type: _, first, ...worker } = push;
  state.workers = [...others, worker];
  notice(state, first ? `${push.name} joined, with ${push.root}` : `${push.name} is back`, "info", 4000);
}

/** A folder picked in the list: the form below starts the next session there, on that computer. */
export function pickWhere(state: WebState, core: string, worker: string, cwd: string) {
  state.where = { core, worker, cwd };
  state.core = core;
}

/** The new-session form's folder: the one picked in the list on the shown core, else the core's own folder. */
export function pickedFolder(state: WebState): { worker: string; cwd: string; on: string } {
  const slot = slotOf(state, state.core);
  // A guest has no folder on the computer that runs the agents: its own computer's folder comes first.
  const mine = slot.welcome?.reach === "own" ? placesOn(state, state.core ?? "")[0] : undefined;
  let w: { worker: string; cwd: string } | undefined;
  if (state.where?.core === state.core) w = state.where;
  else if (mine?.folders[0]) w = { worker: mine.worker ?? "", cwd: mine.folders[0].cwd };
  return {
    worker: w?.worker ?? "",
    cwd: w?.cwd ?? slot.welcome?.cwd ?? "",
    on: w?.worker || slot.welcome?.name || state.core || "",
  };
}
