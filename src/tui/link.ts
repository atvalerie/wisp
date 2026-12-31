import { importedNote } from "../client/carry.ts";
import { type Connection, CoreError } from "../client/connection.ts";
import { draftPushed } from "../client/drafts.ts";
import { EARLIER_BYTES, OPEN_BYTES } from "../client/earlier.ts";
import { dialFailure, type Failure, knownFailure, retryAfter } from "../client/failures.ts";
import { isNotePush } from "../client/note-sync.ts";
import { refusedText, replyText } from "../client/reach.ts";
import type { IntroducedCore, RequestBody, SessionId } from "../protocol.ts";
import { attach as attachPicture } from "./attach.ts";
import { imageInputs } from "./attach-run.ts";
import { type Backend, connectionBackend } from "./backend.ts";
import { ownBuild } from "./build.ts";
import { fillImport } from "./carry.ts";
import { isCurrent } from "./cores.ts";
import { deviceRequest } from "./device-link.ts";
import { devicePaired, devicesArrived, listGuests, remoteKnown } from "./devices.ts";
import { stage, swapIn } from "./earlier.ts";
import { offerArrived, offerEnded, progressArrived } from "./file-offers.ts";
import { newFolderRequest } from "./folders.ts";
import { accountsRequest } from "./guest-accounts.ts";
import { limitsRequest } from "./guest-limits.ts";
import { mcpRequest } from "./mcp-panel.ts";
import { filesListed } from "./mentions.ts";
import { noteArrived, noteRequest } from "./note.ts";
import { notesArrived, sessionNoteRequest } from "./notes.ts";
import { runPicker } from "./pickers.ts";
import { pictureFetcher, picturesOf } from "./pictures.ts";
import { poolRequest, sharesRequest } from "./pools.ts";
import { homePlace } from "./reach.ts";
import { elsewhere, napper, refusedNow } from "./refusal.ts";
import { startChoice } from "./remember.ts";
import { rewindRequest } from "./rewind.ts";
import { sendFileRequest } from "./send-file.ts";
import { removeSession } from "./sessions.ts";
import { configTaken } from "./settings-edit.ts";
import { infoArrived, profilesArrived } from "./settings-screen.ts";
import { applySession, applyUpdate, type Effect, notice, type State, viewOf } from "./state.ts";
import { statsRequest } from "./stats.ts";
import { workerPushed, workersArrived } from "./workers.ts";

export type LinkOptions = {
  connect(): Promise<Connection>;
  /** The session to open first. Otherwise the newest in the current folder. */
  session?: SessionId;
  changed(): void;
  /** The name of a paired core elsewhere, shown in the bar. */
  core?: string;
  /** An introduction came through this core. */
  introduced?(by: string, cores: IntroducedCore[]): void;
  /** What the pickers ask of the core, by default whatever the connection offers. */
  backend?: (conn: Connection) => Backend;
};

/** Keeps the state in step with the core: attaches, reconnects with backoff, and runs effects. */
export function startLink(state: State, opts: LinkOptions) {
  let conn: Connection | undefined;
  let stopped = false;
  let first = true;
  const attached = new Set<SessionId>();
  let failure: State["notice"];
  let ready = Promise.withResolvers<void>();
  const pictures = pictureFetcher(state, () => opts.changed());
  const sleep = napper();

  /** Results from a connection that has since been replaced are dropped: the new one re-attaches. */
  async function attach(session: SessionId) {
    const c = conn;
    if (!c || attached.has(session)) return;
    attached.add(session);
    const view = viewOf(state, session);
    // The core sends the drafts open now as it attaches.
    view.drafts = undefined;
    // Opened for the first time: older turns come as an outline.
    const outline = view.lastSeq < 0 ? { outline: { budget: OPEN_BYTES } } : {};
    try {
      await c.request({ type: "attach", session, from: view.lastSeq + 1, ...outline });
    } catch (error) {
      if (c !== conn) return;
      attached.delete(session);
      if (error instanceof CoreError && error.code === "cancelled") return opts.changed();
      notice(state, `could not open the session: ${(error as Error).message}`, "error");
      failure = state.notice;
    }
    opts.changed();
  }

  /** The session replayed again with the earlier turns whole, into a view that takes the old one's place. */
  async function earlier(c: Connection, session: SessionId) {
    const view = viewOf(state, session);
    if (view.staging || !view.transcript.outlined().length) return;
    const end = view.transcript.outlineBefore;
    stage(state, session);
    opts.changed();
    try {
      await c.request({ type: "attach", session, from: 0, outline: { budget: EARLIER_BYTES, end } });
      if (c === conn) swapIn(state, session);
    } catch (error) {
      view.staging = undefined;
      if (c !== conn) return;
      if (!(error instanceof CoreError && error.code === "cancelled"))
        notice(state, `could not load earlier turns: ${(error as Error).message}`, "error");
      // What came while staging went to the view let go: attach again from where it stopped.
      attached.delete(session);
      await attach(session);
    }
    opts.changed();
  }

  async function connected(c: Connection) {
    conn = c;
    attached.clear();
    // A replay cut off with the old connection starts over: the session attaches again from what was there.
    for (const view of state.views.values()) view.staging = undefined;
    if (failure && state.notice === failure) state.notice = undefined;
    state.connection = { state: "connected" };
    state.me = c.welcome.user;
    state.local = c.welcome.local !== false;
    state.owner = c.welcome.owner ?? state.local;
    state.core = opts.core;
    state.device = c.welcome.device;
    state.reach = c.welcome.reach;
    state.machine = c.welcome.name;
    state.graphics.local = state.local;
    pictures.forget();
    state.modes = c.welcome.modes ?? {};
    const mine = ownBuild();
    // Only on this computer: a program installed elsewhere rarely has the same build, and nobody there can restart this side.
    state.staleCore = state.local && mine !== undefined && c.welcome.core !== mine;
    state.limits = { ...c.limits };
    state.profileLimits = { ...c.profileLimits };
    state.agentDefaults = { ...c.agentDefaults };
    state.profiles = c.welcome.profiles ?? [];
    const reader = read(c);
    const pushes = follow(c);
    void c.request({ type: "core_info" }).then(
      (info) => workersArrived(state, info),
      () => {},
    );
    listGuests(state, c, opts.changed);
    // A person is at this screen: files offered to this computer are asked about here.
    if (state.local) void c.request({ type: "watch_files" }).catch(() => {});
    const { sessions } = await c.request({ type: "list_sessions" });
    if (first) {
      first = false;
      if (!state.local) elsewhere(state, c.welcome);
      const here = sessions.filter((s) => s.cwd === state.cwd).sort((a, b) => b.updatedAt - a.updatedAt)[0];
      state.open = opts.session ?? (state.lending?.placed ? undefined : here?.id);
    }
    state.sessions = sessions;
    noteArrived(state, c.welcome.note);
    const wanted = new Set([...state.views.keys(), ...(state.open ? [state.open] : [])]);
    await Promise.all([...wanted].map(attach));
    ready.resolve();
    opts.changed();
    await Promise.all([reader, pushes]);
  }

  /** Whether `name` is this computer: the core's machine for a local link, else the folder it shares there. */
  function hereIs(c: Connection, name: string): boolean {
    if (c.welcome.local) return name === c.welcome.name;
    return (state.workers ?? []).some((w) => w.device === c.welcome.device?.id && w.name === name);
  }

  async function follow(c: Connection) {
    for await (const push of c.status) {
      if (push.type === "session") {
        applySession(state, push.session);
      } else if (push.type === "limits") {
        state.limits = { ...state.limits, [push.backend]: push.windows };
        state.profileLimits = { ...state.profileLimits, [push.profile]: push.windows };
      } else if (push.type === "standing") {
        state.standing = { ...state.standing, [push.profile]: push.windows };
      } else if (push.type === "profiles") {
        profilesArrived(state, push.profiles);
      } else if (push.type === "error") {
        notice(state, push.message, "warn", 8000);
      } else if (push.type === "devices") {
        devicesArrived(state, push.devices, push.pending);
      } else if (push.type === "device_paired") {
        devicePaired(state, push);
      } else if (push.type === "core_info") {
        infoArrived(state, push);
        remoteKnown(state, push);
      } else if (push.type === "worker_joined" || push.type === "worker_left" || push.type === "worker_replaced") {
        workerPushed(state, push);
      } else if (push.type === "note") {
        noteArrived(state, push.note);
      } else if (push.type === "pools") {
        state.pools = push.pools;
      } else if (push.type === "my_pools") {
        state.myPools = push.pools;
      } else if (push.type === "my_folders") {
        state.myFolders = push.folders;
      } else if (push.type === "guest_refused") {
        notice(state, refusedText(push.by, push.mode), "warn", 10_000);
      } else if (push.type === "file_offer" || push.type === "file_request") {
        offerArrived(
          state,
          push,
          (accept) => void c.request({ type: "file_answer", transfer: push.transfer, accept }).catch(() => {}),
          opts.changed,
        );
      } else if (push.type === "file_offer_ended") {
        offerEnded(state, push.transfer);
      } else if (push.type === "file_progress") {
        progressArrived(state, push, hereIs(c, push.to));
      } else if (push.type === "introduced") {
        opts.introduced?.(push.by, push.cores);
      } else if (push.type === "agent_defaults") {
        state.agentDefaults = { [push.backend]: push };
      } else if (push.type === "draft") {
        const view = state.views.get(push.session);
        if (view) view.drafts = draftPushed(view.drafts, push);
      } else if (isNotePush(push)) {
        const send = notesArrived(state, push.session, push);
        if (send) void sessionNoteRequest(state, c, send);
      } else if (push.type === "session_deleted") {
        removeSession(state, push.session);
        attached.delete(push.session);
        if (state.open) await attach(state.open);
      }
      opts.changed();
    }
  }

  async function read(c: Connection) {
    for await (const update of c.updates) {
      applyUpdate(state, update.session, update);
      pictures.learn(c, update.session, picturesOf(update));
      opts.changed();
    }
  }

  async function loop() {
    for (let attempt = 0; !stopped; attempt++) {
      let failed: Failure | undefined;
      try {
        const c = await opts.connect();
        attempt = 0;
        await connected(c);
        const why = await c.closed;
        failed = knownFailure(why);
      } catch (error) {
        const slow = refusedNow(state, error, opts.core);
        if (slow) {
          opts.changed();
          await sleep.nap(slow);
          continue;
        }
        failed = dialFailure((error as Error).message);
      }
      conn = undefined;
      ready = Promise.withResolvers<void>();
      if (stopped) return;
      const backoff = Math.min(5000, 250 * 2 ** Math.min(attempt, 5));
      const wait = failed ? retryAfter(failed, backoff) : backoff;
      state.connection = {
        state: "lost",
        retryAt: Date.now() + wait,
        ...(failed && opts.core ? { reason: failed.text } : {}),
      };
      opts.changed();
      await sleep.nap(wait);
    }
  }

  /** A picker opened before the first prompt creates the session too, which the first prompt then goes to. */
  let creating: Promise<SessionId> | undefined;
  function create(c: Connection, cwd: string): Promise<SessionId> {
    creating ??= make(c, cwd).finally(() => {
      creating = undefined;
    });
    return creating;
  }

  async function make(c: Connection, cwd: string, like?: SessionId): Promise<SessionId> {
    const worker = like ? state.views.get(like)?.transcript.worker?.name : state.newWorker;
    const body = { type: "create_session" as const, cwd, ...(like ? { like } : {}), ...(worker ? { worker } : {}) };
    const created = (await c.request(body)).session;
    const kept = like ? {} : startChoice(state, worker, created.agents[0]?.backend);
    // Each remembered choice goes on its own: one the core refuses now leaves the default, quietly.
    for (const [key, value] of Object.entries(kept)) {
      await c.request({ type: "configure_agent", session: created.id, [key]: value }).catch(() => {});
    }
    if (worker && !like) [state.newWorker, state.newCwd] = homePlace(state);
    // A pool's `new session` row: shared before anyone prompts it (kb/tui-pools.md).
    const pool = like ? undefined : state.newPool;
    state.newPool = undefined;
    if (pool) {
      await c.request({ type: "share_session", session: created.id, pool }).then(
        () => Object.assign(created, { pool }),
        (error: Error) => notice(state, error.message, "warn", 8000),
      );
    }
    applySession(state, created);
    if (state.open === undefined) state.open = created.id;
    await attach(created.id);
    return created.id;
  }

  /** Effects sent while the first connection is still being made wait for it. */
  async function run(effect: Effect) {
    // Typing never waits for a connection, and a draft that does not arrive says nothing.
    if (effect.kind === "draft") {
      void conn?.request({ type: "draft", session: effect.session, text: effect.text }).catch(() => {});
      return;
    }
    if (!conn && state.connection.state === "connecting") await Promise.race([ready.promise, Bun.sleep(10_000)]);
    const c = conn;
    if (!c) {
      if (effect.kind === "prompt" && !state.editor.text && isCurrent(state))
        state.editor = { text: effect.text, cursor: effect.text.length };
      return notice(state, "not connected", "warn");
    }
    try {
      switch (effect.kind) {
        case "prompt": {
          const session = effect.session ?? (await create(c, effect.cwd));
          const images = effect.images?.length ? await imageInputs(effect.text, effect.images, state.local) : undefined;
          await c.request({ type: "prompt", session, text: effect.text, ...(images ? { images } : {}) });
          return;
        }
        case "create":
          state.open = await make(c, effect.cwd, effect.like);
          return;
        case "cancel":
          await c.request({ type: "cancel", session: effect.session });
          return;
        case "answer":
          await c.request({
            type: "answer",
            session: effect.session,
            ask: effect.ask,
            choice: effect.choice,
            ...(effect.answers ? { answers: effect.answers } : {}),
          });
          return;
        case "open":
          await attach(effect.session);
          return;
        case "earlier":
          await earlier(c, effect.session);
          return;
        case "rename": {
          const info = state.sessions.find((s) => s.id === effect.session);
          if (info) applySession(state, { ...info, title: effect.title });
          await c.request({ type: "set_title", session: effect.session, title: effect.title });
          return;
        }
        case "load":
        case "configure":
        case "cycleMode":
          return await runPicker(
            state,
            effect,
            (opts.backend ?? connectionBackend)(c),
            async () => state.open ?? (await create(c, state.newCwd)),
          );
        case "refreshProfile":
          try {
            await (opts.backend ?? connectionBackend)(c).refreshProfile(effect.profile);
          } catch {}
          infoArrived(state, await c.request({ type: "core_info" }));
          opts.changed();
          return;
        case "coreInfo":
          try {
            infoArrived(state, await c.request({ type: "core_info" }));
          } catch (error) {
            if (state.settingsView) state.settingsView.error = (error as Error).message;
          }
          opts.changed();
          return;
        case "device":
          return await deviceRequest(state, c, effect.request);
        case "note":
          await noteRequest(state, c, effect);
          return opts.changed();
        case "sessionNote":
          return await sessionNoteRequest(state, c, effect.request);
        case "guestAccounts":
          await accountsRequest(state, c, effect);
          return opts.changed();
        case "guestLimits":
          await limitsRequest(state, c, effect);
          return opts.changed();
        case "pool":
          await poolRequest(state, c, effect);
          return opts.changed();
        case "shares":
          await sharesRequest(state, c, effect);
          return opts.changed();
        case "rewind":
          await rewindRequest(state, c, effect);
          return opts.changed();
        case "newFolder":
          return await newFolderRequest(state, c, effect);
        case "sendFile":
          await sendFileRequest(state, c, effect);
          return opts.changed();
        case "mcp":
          return await mcpRequest(state, c, effect, opts.changed);
        case "stats":
          return await statsRequest(state, c, opts.changed);
        case "importChoices":
          try {
            const { type: _, ...choices } = await c.request({ type: "import_choices", cwd: effect.cwd });
            fillImport(state, choices);
          } catch (error) {
            if (state.panel?.kind === "import") state.panel = undefined;
            notice(state, (error as Error).message, "warn", 8000);
          }
          return;
        case "import":
          try {
            const made = await c.request({ type: "import_session", path: effect.path });
            applySession(state, made.session);
            state.open = made.session.id;
            notice(state, importedNote(made.owner), made.owner === "unknown" ? "warn" : "textDim", 6000);
            await attach(made.session.id);
          } catch (error) {
            notice(state, (error as Error).message, "warn", 8000);
          }
          return;
        case "export":
          try {
            const done = await c.request(
              effect.claude
                ? { type: "export_session", session: effect.session, claude: true }
                : { type: "export_session", session: effect.session, path: effect.path! },
            );
            if (done.command) state.toCopy = done.command;
            notice(state, done.command ? `copied: ${done.command}` : `saved ${done.path}`, "textDim", 10_000);
          } catch (error) {
            notice(state, (error as Error).message, "warn", 8000);
          }
          return;
        case "setConfig":
          try {
            await c.request({ type: "set_config", edits: effect.edits });
            for (const edit of effect.edits) configTaken(state, edit);
          } catch (error) {
            if (state.settingsView) state.settingsView.offer = undefined;
            notice(state, (error as Error).message, "textDim", 8000);
          }
          return;
        case "unqueue":
          await c.request({ type: "unqueue", session: effect.session, queued: effect.queued });
          return;
        case "stopTask":
          await c.request({ type: "stop_task", session: effect.session, agent: effect.agent, task: effect.task });
          return;
        case "runQueue":
          await c.request({ type: "run_queue", session: effect.session });
          return;
        case "listFiles": {
          const session = state.open ?? (await create(c, state.newCwd));
          const { files } = await c.request({ type: "list_files", session, query: effect.query });
          if (isCurrent(state) && state.open === session) filesListed(state, effect.query, files);
          return;
        }
        case "archive":
          await c.request({ type: "archive_session", session: effect.session, archived: effect.archived });
          return;
        case "delete":
          await c
            .request({ type: "delete_session", session: effect.session })
            .catch((error: Error) => notice(state, "could not delete the session", "warn", 6000, error.message));
          return;
        case "listSessions":
          for (const info of (await c.request({ type: "list_sessions", archived: effect.archived })).sessions)
            applySession(state, info);
          return;
        case "copy":
        case "openFile":
        case "saveSizes":
        case "quit":
          return;
      }
    } catch (error) {
      const kept = effect.kind === "prompt" && !state.editor.text && isCurrent(state);
      if (kept) {
        state.editor = { text: effect.text, cursor: effect.text.length };
        for (const a of effect.images ?? []) attachPicture(state, a);
      }
      let lost: string | undefined;
      if (effect.kind === "prompt" && !kept) lost = `not sent: ${effect.text.replace(/\s+/g, " ").slice(0, 80)}`;
      notice(state, replyText(error), "error", 6000, lost);
    } finally {
      opts.changed();
    }
  }

  const done = loop();
  return {
    run,
    done,
    /** A request of this core's connection, for work across cores. Refused while it is not connected. */
    ask<T extends RequestBody>(body: T) {
      if (!conn) return Promise.reject(new Error("not connected"));
      return conn.request(body);
    },
    stop() {
      stopped = true;
      conn?.close();
      sleep.wake();
    },
  };
}
