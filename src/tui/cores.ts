import type { SessionId } from "../protocol.ts";
import type { Effect, State } from "./state.ts";

/** What each core has of its own. The state reads these from the core of the open session. */
export const PER_CORE = [
  "me",
  "local",
  "owner",
  "core",
  "device",
  "cwd",
  "home",
  "sessions",
  "views",
  "open",
  "newCwd",
  "newWorker",
  "onComputer",
  "newPool",
  "workers",
  "reach",
  "ownPlaced",
  "machine",
  "gone",
  "guests",
  "lending",
  "connection",
  "limits",
  "profileLimits",
  "standing",
  "profiles",
  "agentDefaults",
  "staleCore",
  "choices",
  "modes",
  "graphics",
  "settingsView",
  "devicesView",
  "note",
  "notes",
  "guestAccounts",
  "pools",
  "myPools",
  "myFolders",
  "shares",
  "people",
] as const;
export type PerCore = (typeof PER_CORE)[number];
export type CoreState = Pick<State, PerCore>;

const per = new Set<string | symbol>(PER_CORE);

const CURRENT = Symbol("current");

/** Whether a state seen through `scoped` is the open session's core now. The state itself always is. */
export const isCurrent = (state: State) => (state as unknown as Record<symbol, boolean | undefined>)[CURRENT] !== false;

/** The local core's key. A paired core elsewhere is keyed by the name it was stored under. */
export const LOCAL = "";

/** Makes `state`'s per-core fields read and write the core `state.at` names. */
export function holdCores(state: State, first: CoreState): State {
  state.cores = new Map([[LOCAL, first]]);
  state.at = LOCAL;
  for (const key of PER_CORE) {
    Object.defineProperty(state, key, {
      get: () => (state.cores.get(state.at) as Record<string, unknown>)[key],
      set: (value) => {
        (state.cores.get(state.at) as Record<string, unknown>)[key] = value;
      },
      enumerable: true,
    });
  }
  return state;
}

/** A core elsewhere, known before it answers. Each starts in its own start folder once it does. */
export function addCore(state: State, key: string): CoreState {
  const { supported, cell } = state.graphics;
  const core: CoreState = {
    me: "",
    local: false,
    owner: false,
    core: key,
    cwd: "",
    home: "",
    newCwd: "",
    sessions: [],
    views: new Map(),
    connection: { state: "connecting" },
    limits: {},
    profileLimits: {},
    standing: {},
    profiles: [],
    agentDefaults: {},
    choices: new Map(),
    modes: {},
    graphics: { supported, cell, files: new WeakMap(), local: false },
  };
  state.cores.set(key, core);
  return core;
}

/**
 * The state as one core's link sees it: its own fields are that core's whatever is open. A notice
 * from a core that is not the open session's says which core it is from.
 */
export function scoped(state: State, key: string): State {
  const core = () => state.cores.get(key) as Record<string | symbol, unknown>;
  return new Proxy(state, {
    get: (target, k) => {
      if (per.has(k)) return core()[k];
      if (k === "at") return key;
      if (k === CURRENT) return key === state.at;
      return Reflect.get(target, k);
    },
    set: (target, k, value) => {
      if (per.has(k)) {
        core()[k] = value;
      } else if (k === "notice" && value && key !== state.at) {
        target.notice = { ...value, text: `${nameOf(state, key)}: ${value.text}` };
      } else if (k !== "at") {
        Reflect.set(target, k, value);
      }
      return true;
    },
  });
}

export function nameOf(state: State, key: string): string {
  return state.cores.get(key)?.core ?? state.settings.strings.localCore;
}

/** The cores in the sidebar's order: the local one first, then as `wisp cores` lists them. */
export function coreKeys(state: State): string[] {
  return [...state.cores.keys()];
}

/**
 * Makes `key` the core things follow: its open session, or a new session there when it has none
 * open. What belonged to the core before is put away.
 */
export function switchCore(state: State, key: string) {
  if (key === state.at || !state.cores.has(key)) return;
  state.at = key;
  state.panel = undefined;
  state.menu = undefined;
  state.deleting = undefined;
  state.renaming = undefined;
  state.barFocus = undefined;
  state.sidebarTop = undefined;
  state.sidebarAnchor = undefined;
}

export function openOn(state: State, key: string, session: SessionId, effects: Effect[]): boolean {
  switchCore(state, key);
  state.open = session;
  state.newPool = undefined;
  state.sidebarTop = undefined;
  state.sidebarAnchor = undefined;
  effects.push({ kind: "open", session });
  return true;
}

export function forEachCore(state: State, each: (core: CoreState) => void) {
  for (const core of state.cores.values()) each(core);
}

/** A screen's heading, saying whose it is once there is more than the local core to mean. */
export function whose(state: State, plain: string, named: string): string {
  return state.cores.size > 1 || state.core ? `${named} ${nameOf(state, state.at)}` : plain;
}
