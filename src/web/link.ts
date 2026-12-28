import { KeyMismatch } from "../client/channel.ts";
import type { KnownCore } from "../client/cores.ts";
import { draftPushed } from "../client/drafts.ts";
import { EARLIER_BYTES, OPEN_BYTES } from "../client/earlier.ts";
import { dialFailure, knownFailure, retryAfter } from "../client/failures.ts";
import { type Connection, CoreError, connectOver, type Dial, Unpaired } from "../client/lines.ts";
import { isNotePush, newBook, notePushed } from "../client/note-sync.ts";
import { refusedText, replyText } from "../client/reach.ts";
import { Transcript } from "../client/transcript.ts";
import { workersNow } from "../client/workers.ts";
import type { CoreInfo, IntroducedCore, RequestBody, SessionId } from "../protocol.ts";
import { scoped } from "./cores.ts";
import { offerArrived, offerGone, progressArrived } from "./files.ts";
import { applySession, applyUpdate, notice, viewOf, type WebState } from "./state.ts";
import { workerPushed } from "./where-to.ts";

export type LinkDeps = {
  dial(core: KnownCore): Dial;
  changed(): void;
  /** Seconds to wait before each retry, the last repeated. */
  delays?: number[];
  /** How long a check after coming back may take before the channel counts as dead. */
  probeMs?: number;
  connected?(core: KnownCore): void;
  introduced?(via: string, by: string, cores: IntroducedCore[]): void;
};

export type Link = ReturnType<typeof startLink>;
type CoreLink = ReturnType<typeof coreLink>;

const DELAYS = [1, 2, 4, 8, 15];
/** How long a computer that removed this device is left before it is dialled again. */
export const REMOVED_MS = 60_000;

/** Every paired core stays connected on its own, so one that cannot be reached holds up no other. */
export function startLink(state: WebState, deps: LinkDeps) {
  const links = new Map<string, CoreLink>();
  const shown = () => (state.core === undefined ? undefined : links.get(state.core));

  function ensure(name: string) {
    const core = state.cores.find((c) => c.name === name);
    if (!core || links.has(name)) return;
    links.set(name, coreLink(scoped(state, name), core, deps));
  }

  return {
    attachCore(name: string) {
      if (!state.cores.some((c) => c.name === name)) return;
      state.core = name;
      ensure(name);
      deps.changed();
    },
    connectAll() {
      for (const core of state.cores) ensure(core.name);
    },
    /** Stops a core, the one shown by default, and drops what it held, as forgetting it does. */
    detachCore(name = state.core) {
      if (name === undefined) return;
      links.get(name)?.stop();
      links.delete(name);
      state.slots.delete(name);
      if (state.core === name) state.core = undefined;
    },
    stop() {
      for (const name of [...links.keys()]) this.detachCore(name);
    },
    /** The page is visible again or the network changed: retry at once, or check each channel. */
    async wake() {
      await Promise.all([...links.values()].map((l) => l.wake()));
    },
    /**
     * The page went out of sight: the open session is let go. iOS freezes a hidden page without
     * closing its socket, and the core pushes nothing to a device it thinks is watching.
     */
    hide() {
      shown()?.hide();
    },
    /** Back in sight: the session let go is attached again from the last event the page has. */
    show() {
      shown()?.show();
    },
    async open(session: SessionId, name = state.core) {
      if (name !== undefined && name !== state.core) this.attachCore(name);
      await shown()?.open(session);
    },
    /** The open session's outlined turns, loaded whole. */
    earlier: (session: SessionId) => shown()?.earlier(session),
    /** A request to the core shown, or to the core named. A refusal becomes a notice and `undefined`. */
    async request<T extends RequestBody>(body: T, name = state.core) {
      const l = name === undefined ? undefined : links.get(name);
      if (l) return l.request(body);
      notice(state, "not connected", "warn");
      deps.changed();
      return undefined;
    },
    connected: (name = state.core) => !!(name !== undefined && links.get(name)?.connected()),
    /** A request that rejects on a refusal, for callers that say it their own way. */
    ask: (body: object, name = state.core): Promise<unknown> =>
      links.get(name ?? "")?.ask(body) ?? Promise.reject(new Error("not connected")),
  };
}

function coreLink(state: WebState, core: KnownCore, deps: LinkDeps) {
  let conn: Connection | undefined;
  let stopped = false;
  let wakeUp: (() => void) | undefined;
  let abandon: (() => void) | undefined;
  /** The session let go while the page was out of sight. */
  let away: SessionId | undefined;
  const delays = deps.delays ?? DELAYS;

  async function attach(c: Connection, session: SessionId) {
    const view = viewOf(state, session);
    // The core sends the drafts open now as it attaches.
    view.drafts = undefined;
    // A load of earlier turns this attach replaces is given up.
    view.staging = undefined;
    // Opened for the first time: older turns come as an outline.
    const outline = view.lastSeq === 0 ? { outline: { budget: OPEN_BYTES } } : {};
    try {
      await c.request({ type: "attach", session, from: view.lastSeq + 1, ...outline });
    } catch (error) {
      if (c === conn && !(error instanceof CoreError && error.code === "cancelled")) {
        notice(state, `could not open the session: ${(error as Error).message}`, "error");
      }
    }
  }

  function infoArrived(info: CoreInfo) {
    state.workers = workersNow(state.workers, info.workers);
    const limits = { ...state.limits };
    for (const l of info.limits ?? []) limits[l.profile] = { windows: l.windows, at: l.at };
    state.limits = limits;
  }

  async function connected(c: Connection) {
    conn = c;
    state.conn = { state: "connected" };
    state.welcome = c.welcome;
    state.profiles = c.welcome.profiles ?? [];
    state.note = c.welcome.note;
    state.limits = Object.fromEntries(Object.entries(c.profileLimits).map(([p, windows]) => [p, { windows }]));
    const updates = (async () => {
      for await (const u of c.updates) {
        applyUpdate(state, u);
        deps.changed();
      }
    })();
    const pushes = (async () => {
      for await (const p of c.status) {
        if (p.type === "session") applySession(state, p.session);
        else if (p.type === "session_deleted") state.sessions = state.sessions.filter((s) => s.id !== p.session);
        else if (p.type === "profiles") state.profiles = p.profiles;
        else if (p.type === "note") state.note = p.note;
        else if (p.type === "my_pools") state.myPools = p.pools;
        else if (p.type === "pools") state.pools = p.pools;
        else if (p.type === "worker_joined" || p.type === "worker_left" || p.type === "worker_replaced")
          workerPushed(state, p);
        else if (p.type === "core_info") infoArrived(p);
        else if (p.type === "limits") state.limits = { ...state.limits, [p.profile]: { windows: p.windows, at: p.at } };
        else if (p.type === "standing") state.standing = { ...state.standing, [p.profile]: p.windows };
        else if (p.type === "error") notice(state, p.message, "warn");
        else if (p.type === "guest_refused") notice(state, refusedText(p.by, p.mode), "warn", 10_000);
        else if (p.type === "introduced") deps.introduced?.(core.name, p.by, p.cores);
        else if (p.type === "file_progress") progressArrived(state, p);
        else if (p.type === "file_offer") offerArrived(state, core.name, p);
        else if (p.type === "file_offer_ended") offerGone(state, p.transfer);
        else if (p.type === "draft") {
          const view = viewOf(state, p.session);
          view.drafts = draftPushed(view.drafts, p);
        } else if (isNotePush(p)) {
          const view = viewOf(state, p.session);
          view.notes ??= newBook();
          // The core took this page's last edit: what was typed since goes now.
          const { send } = notePushed(view.notes, p);
          const tag = view.notes.tag;
          if (send) void c.request({ type: "edit_session_note", session: p.session, ...send, tag }).catch(() => {});
        }
        deps.changed();
      }
    })();
    void c.request({ type: "core_info" }).then(
      (info) => {
        if (c !== conn) return;
        infoArrived(info);
        deps.changed();
      },
      () => {},
    );
    // Abandoning works from the start: a channel gone silent before the list came would hang here.
    const abandoned = new Promise<void>((r) => {
      abandon = r;
    });
    const setup = (async () => {
      const { sessions } = await c.request({ type: "list_sessions" });
      state.sessions = sessions;
      if (state.open) await attach(c, state.open);
      deps.changed();
      deps.connected?.(core);
    })();
    setup.catch(() => {});
    await Promise.race([
      setup.then(() => Promise.race([Promise.all([updates, pushes, c.closed]), abandoned])),
      abandoned,
    ]);
    abandon = undefined;
  }

  async function run() {
    for (let attempt = 0; !stopped; attempt++) {
      state.conn = { state: "connecting" };
      deps.changed();
      try {
        const c = await connectOver(deps.dial(core), "wisp web");
        if (stopped) return c.close();
        attempt = 0;
        await connected(c);
        c.close();
        const why = await Promise.race([c.closed, undefined]);
        if (stopped) return;
        conn = undefined;
        const dropped = knownFailure(why);
        const wait = dropped ? retryAfter(dropped, delays[0]! * 1000) : delays[0]! * 1000;
        state.conn = { state: "lost", reason: dropped?.text ?? "the connection dropped", retryAt: Date.now() + wait };
        deps.changed();
        await pause(wait);
      } catch (error) {
        if (stopped) return;
        // A session link turned off: only a new link gets in again.
        if (error instanceof Unpaired && core.link) {
          state.conn = { state: "refused", reason: `${core.name}: ${error.message}` };
          return deps.changed();
        }
        if (error instanceof Unpaired) {
          state.conn = {
            state: "removed",
            reason: `${core.name} removed this device`,
            retryAt: Date.now() + REMOVED_MS,
          };
          deps.changed();
          await pause(REMOVED_MS);
          continue;
        }
        if (error instanceof KeyMismatch) {
          state.conn = { state: "refused", reason: error.message };
          return deps.changed();
        }
        const failed = dialFailure((error as Error).message);
        if (failed.retry === "never") {
          state.conn = { state: "refused", reason: `${core.name}: ${failed.text}` };
          return deps.changed();
        }
        const wait = retryAfter(failed, delays[Math.min(attempt, delays.length - 1)]! * 1000);
        state.conn = { state: "lost", reason: failed.text, retryAt: Date.now() + wait };
        deps.changed();
        await pause(wait);
      }
    }
  }

  async function pause(ms: number) {
    await new Promise<void>((r) => {
      const timer = setTimeout(r, ms);
      wakeUp = () => {
        clearTimeout(timer);
        r();
      };
    });
    wakeUp = undefined;
  }

  void run();
  return {
    stop() {
      stopped = true;
      conn?.close();
      conn = undefined;
      abandon?.();
      wakeUp?.();
    },
    async wake() {
      if (wakeUp) return wakeUp();
      const c = conn;
      if (!c) return;
      const probe = c.request({ type: "core_info" }).then(
        () => true,
        () => false,
      );
      const alive = await Promise.race([
        probe,
        new Promise<boolean>((r) => setTimeout(() => r(false), deps.probeMs ?? 4000)),
      ]);
      if (!alive && c === conn) {
        conn = undefined;
        c.close();
        abandon?.();
      }
    },
    async open(session: SessionId) {
      const before = state.open;
      state.open = session;
      state.screen = "session";
      state.options = undefined;
      deps.changed();
      const c = conn;
      if (!c) return;
      if (before && before !== session) void c.request({ type: "detach", session: before }).catch(() => {});
      await attach(c, session);
      deps.changed();
    },
    async request<T extends RequestBody>(body: T) {
      const c = conn;
      if (!c) {
        notice(state, "not connected", "warn");
        deps.changed();
        return undefined;
      }
      try {
        return await c.request(body);
      } catch (error) {
        notice(state, replyText(error), "error");
        deps.changed();
        return undefined;
      }
    },
    /** The open session replayed again with its earlier turns whole, into a view that takes the old one's place. */
    async earlier(session: SessionId) {
      const c = conn;
      const view = viewOf(state, session);
      if (!c || view.staging || !view.transcript.outlined().length) return;
      const end = view.transcript.outlineBefore;
      const staged = { transcript: new Transcript(), lastSeq: 0, marks: [] };
      view.staging = staged;
      deps.changed();
      try {
        await c.request({ type: "attach", session, from: 1, outline: { budget: EARLIER_BYTES, end } });
        if (view.staging !== staged) return;
        Object.assign(view, staged);
        view.staging = undefined;
      } catch (error) {
        if (view.staging !== staged) return;
        view.staging = undefined;
        if (c === conn && !(error instanceof CoreError && error.code === "cancelled"))
          notice(state, `could not load earlier turns: ${(error as Error).message}`, "error");
        // What came while staging went to the view let go: attach again from where it stopped.
        if (c === conn && state.open === session && !away) await attach(c, session);
      }
      deps.changed();
    },
    hide() {
      const c = conn;
      const session = state.open;
      if (!c || !session || away) return;
      away = session;
      void c.request({ type: "detach", session }).catch(() => {});
    },
    show() {
      const c = conn;
      const session = away;
      away = undefined;
      if (!c || !session || state.open !== session) return;
      void attach(c, session).then(() => deps.changed());
    },
    connected: () => conn !== undefined,
    ask: (body: object): Promise<unknown> =>
      conn ? conn.request(body as RequestBody) : Promise.reject(new Error("not connected")),
  };
}
