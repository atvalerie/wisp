import type { GuestNote, Pool, PoolSeen, Profile, SessionId, SessionInfo, WorkerInfo } from "../protocol.ts";
import type { Conn, Limits, SessionView, Standing, WebState, Welcome } from "./state.ts";

/** Whether this device lends a folder to the shown core and may use only the sessions there. */
export const ownCore = (state: { welcome?: Welcome }) => state.welcome?.reach === "own";

/** What each core has of its own. The state's fields of these names read the shown core's. */
export const PER_CORE = [
  "conn",
  "welcome",
  "sessions",
  "open",
  "views",
  "profiles",
  "workers",
  "note",
  "limits",
  "standing",
  "myPools",
  "pools",
] as const;
export type Slot = {
  conn: Conn;
  welcome?: Welcome;
  sessions: SessionInfo[];
  open?: SessionId;
  views: Map<SessionId, SessionView>;
  profiles: Profile[];
  workers?: WorkerInfo[];
  /** The owner's note, to a guest. */
  note?: GuestNote;
  limits: Limits;
  standing: Standing;
  /** The pools this device is in, pushed by the core. */
  myPools?: PoolSeen[];
  /** Every pool, for the owner's own devices (kb/owner-devices.md). */
  pools?: Pool[];
};

const per = new Set<string | symbol>(PER_CORE);
const emptySlot = (): Slot => ({
  conn: { state: "off" },
  sessions: [],
  views: new Map(),
  profiles: [],
  limits: {},
  standing: {},
});

/** The slot of the core `name`, made on first use. With no core shown, a slot that holds nothing. */
export function slotOf(state: WebState, name: string | undefined): Slot {
  const key = name ?? "";
  let slot = state.slots.get(key);
  if (!slot) {
    slot = emptySlot();
    state.slots.set(key, slot);
  }
  return slot;
}

export function holdSlots(state: WebState): WebState {
  for (const key of PER_CORE)
    Object.defineProperty(state, key, {
      get: () => (slotOf(state, state.core) as Record<string, unknown>)[key],
      set: (value) => {
        (slotOf(state, state.core) as Record<string, unknown>)[key] = value;
      },
      enumerable: true,
    });
  return state;
}

/** The state as one core's link sees it: its own fields are that core's, whichever is shown. */
export function scoped(state: WebState, name: string): WebState {
  return new Proxy(state, {
    get: (target, k) => {
      if (per.has(k)) return (slotOf(state, name) as Record<string | symbol, unknown>)[k];
      if (k === "core") return name;
      return Reflect.get(target, k);
    },
    set: (target, k, value) => {
      if (per.has(k)) (slotOf(state, name) as Record<string | symbol, unknown>)[k] = value;
      else if (k === "notice" && value && name !== state.core)
        target.notice = { ...value, text: `${name}: ${value.text}` };
      else if (k !== "core") Reflect.set(target, k, value);
      return true;
    },
  });
}

export function coreState(conn: Conn, now: number): { text: string; cls: string } | undefined {
  if (conn.state === "connecting") return { text: "connecting", cls: "c-textMute" };
  if (conn.state === "refused") return { text: `refused: ${conn.reason}`, cls: "c-error" };
  if (conn.state === "removed") return { text: "removed this device", cls: "c-error" };
  if (conn.state === "lost") {
    const s = Math.max(0, Math.ceil((conn.retryAt - now) / 1000));
    return { text: `lost: ${conn.reason}, again ${s ? `in ${s}s` : "now"}`, cls: "c-warn" };
  }
  return undefined;
}
