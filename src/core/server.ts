import { chmodSync, existsSync, readdirSync, unlinkSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import type { UnixSocketListener } from "bun";
import { buildId } from "../build.ts";
import { isPipe } from "../local-socket.ts";
import {
  type CoreMessage,
  type GuestNote,
  type Hello,
  type LimitValues,
  PROTOCOL,
  type Request,
  type SessionId,
} from "../protocol.ts";
import { printable } from "../wire/text.ts";
import { Drafts } from "./drafts.ts";
import type { Baseline } from "./driver.ts";
import { GuestAccounts } from "./guest-accounts.ts";
import { GuestLimits, turnRefusal } from "./guest-limits.ts";
import { guestPlan } from "./guest-plan.ts";
import { coreInfoFor, type HandlerContext, handle, profilesFor } from "./handler.ts";
import { IdleCompaction } from "./idle-compact.ts";
import { coreLimits } from "./limits.ts";
import { Links } from "./links.ts";
import { lockFile } from "./lock.ts";
import { ensureDir } from "./log.ts";
import { Notes } from "./notes.ts";
import { type Peer, type StreamPeer, stopFeeds, streamPeer } from "./peer.ts";
import { poolsSeen, reshaped, type SightDeps } from "./pool-sight.ts";
import { guestList, Pools } from "./pools.ts";
import type { PushSession } from "./push.ts";
import { forOwn, ownProfiles } from "./reach.ts";
import type { RemoteLayer } from "./remote-layer.ts";
import { removeSessionFiles, Session, type SessionHooks, WispError } from "./session.ts";
import { sessionMessages } from "./session-messages.ts";
import { coreSettings } from "./settings.ts";
import { Shares } from "./shares.ts";
import { answers, claimSocket } from "./socket.ts";
import { threadsFor } from "./threads.ts";
import { Transfers } from "./transfers.ts";
import { UsageLedger } from "./usage-ledger.ts";
import { usageStats } from "./usage-stats.ts";
import { Workers } from "./workers.ts";

export type { CoreOptions } from "./core-options.ts";
export { MAX_BUFFERED } from "./peer.ts";
export type { Baseline };

import type { CoreOptions } from "./core-options.ts";
import { Snapshots } from "./snapshots.ts";

export type { CoreInside, RemoteLayer } from "./remote-layer.ts";

export type Core = { stop(): Promise<void>; stopped: Promise<void> };

export class AlreadyRunning extends Error {}

/** How long a session nobody prompted is kept (kb/blank-sessions.md). */
const BLANK_KEPT_MS = 24 * 60 * 60_000;

export async function startCore(options: CoreOptions): Promise<Core> {
  const { data, socket: path, note } = options;
  const user = process.env.USER ?? process.env.USERNAME ?? "unknown";
  const build = buildId();
  const peers = new Set<Peer>();
  /** Every open Unix socket peer, welcomed or not, to close on stop. */
  const opened = new Set<StreamPeer>();
  const sessions = new Map<SessionId, Session>();
  const notes = new Notes(data);
  const drafts = new Drafts(
    () => peers,
    (session) => idle.typing(session),
  );
  const guestAccounts = new GuestAccounts(data);
  const guestLimits = new GuestLimits(data);
  const pools = new Pools(data);
  const links = new Links(data);
  const shares = new Shares(data);
  /** A device a link let in, with no stored entry: the owner's limits hold it as a guest. */
  const visitor = (device: string) => links.isVisitor(device) && visitorOnly(device);
  const skipped = new Set<string>();
  /** The note version each guest connection was given last. */
  const noteShown = new WeakMap<Peer, string>();
  let remote: RemoteLayer | undefined;
  const settings = coreSettings(options, {
    build,
    data,
    socket: path,
    note,
    broadcast,
    sessions: () => sessions.values(),
    remoteChanged: () => remote?.reconfigure(),
    remoteInfo: () => remote?.info(),
    limits: () => limits.all(),
    workers: () => workers.list(),
  });
  const idle = new IdleCompaction({
    threshold: () => settings.idleCompact(),
    sessions,
    drafting: (session) => drafts.has(session),
    present: (device) => workers.peerOf(device) !== undefined,
    note,
  });
  const workers = new Workers({
    mayWork: (peer) => remote?.mayWork(peer) ?? false,
    changed: () => settings.pushInfo(),
    note,
    tell(message, device) {
      for (const peer of peers) if (peer.local || manages(peer) || peer.device?.id === device) peer.send(message);
    },
    firstOffer: (peer) => remote?.firstOffer(peer) ?? false,
    ...(options.workMs ? { workMs: options.workMs } : {}),
    ...(options.workerGraceMs !== undefined ? { graceMs: options.workerGraceMs } : {}),
  });
  const transfers = new Transfers({
    machine: hostname(),
    workers,
    reachOf: (device) => reachOf({ local: false, device: { id: device, name: "" } } as Peer),
    files: () => settings.files,
    broadcast,
    sessions,
    note,
    ...(options.fileOfferMs ? { offerMs: options.fileOfferMs } : {}),
  });
  const limits = coreLimits({
    data,
    note,
    broadcast,
    profiles: () => settings.specs,
    needsLogin: settings.needsLogin,
    everyMinutes: settings.limitsEvery,
    ...(options.usage ? { usage: options.usage } : {}),
    ...(options.limitsClock ? { clock: options.limitsClock } : {}),
  });
  /** Made once the sessions are open, so a first start can fill it from their logs. */
  let ledger: UsageLedger | undefined;
  const plan = guestPlan({
    ledger: () => ledger,
    limits: () => limits.all(),
    readings: limits.readings,
    guestLimits,
    guestAccounts,
    pools,
    guestProfiles: (device) => hooks.guestProfiles?.(device),
    limitedDevices: () => [
      ...(remote?.limited() ?? []),
      ...links
        .visitorIds()
        .filter(visitor)
        .map((id) => ({ id, reach: "own" as const })),
    ],
    defaultProfile: () => settings.defaultProfile(),
  });
  /**
   * What each account's windows hold for a limited device: its allowance, its estimate and the
   * owner's reserve, sent to that device alone (kb/guest-standing.md).
   */
  function standingMessages(device: string): CoreMessage[] {
    // A guest may run on the accounts of its list; a limited device of full access on any.
    const wanted =
      hooks.deviceReach?.(device) === "own"
        ? (hooks.guestProfiles?.(device) ?? [settings.defaultProfile()])
        : settings.specs.map((spec) => spec.id);
    const out: CoreMessage[] = [];
    for (const profile of new Set(wanted)) {
      const windows = plan.standing(device, profile).map((w) => {
        const reserve = guestLimits.reserve[w.name as keyof LimitValues];
        return {
          name: w.name,
          allowance: w.allowance,
          used: w.used,
          ...(w.resetsAt !== undefined ? { resetsAt: w.resetsAt } : {}),
          ...(reserve !== undefined ? { reserve } : {}),
        };
      });
      if (windows.length) out.push({ type: "standing", profile, windows, at: Date.now() });
    }
    return out;
  }

  /** Tells each connected limited device where it stands now, after a turn or a change of its limits. */
  function standingPushed() {
    for (const peer of peers) {
      if (peer.local || !peer.device || !hooks.deviceLimited?.(peer.device.id)) continue;
      for (const message of standingMessages(peer.device.id)) peer.send(message);
    }
  }

  const hooks: SessionHooks = {
    data,
    makeDriver: options.makeDriver,
    note,
    snapshots: new Snapshots(data, options.git === undefined ? Bun.which("git") : options.git),
    get defaults() {
      return settings.hooks.defaults;
    },
    changed: (session) => broadcast({ type: "session", session: session.info() }),
    recorded(session, event) {
      ledger?.recorded(session, event);
      idle.recorded(session, event);
      messages.recorded(session, event);
      // Only what may become a push: the rest costs one comparison.
      const pushable =
        event.type === "asked" ||
        event.type === "answered" ||
        event.type === "turn_ended" ||
        event.type === "agent_profile";
      if (remote && pushable) remote.sessionEvent(pushSession(session), event);
      // A finished turn is what moves a guest's estimate, so it learns where it stands before long.
      if (event.type === "turn_ended") standingPushed();
    },
    limited: (session) => remote?.limit(pushSession(session)),
    askerLeft: (asker, session, reason, message) => messages.askerLeft(asker, session, reason, message),
    limits: limits.reported,
    profiles: settings.hooks.profiles,
    work: (device, cwd, tool, input) => workers.call(device, cwd, tool, input),
    workerFolders: (device) => workers.foldersOf(device),
    workerTools: (device) => workers.toolsOf(device),
    workerAgents: (device) => workers.agentsOf(device),
    files: (from) => transfers.forSession(from),
    // `context` is made below, before any session's driver starts.
    threads: (parent) => threadsFor(context, parent),
    messages: (session) => messages.forSession(session),
    // The reach of a device by id: the pairing looks only at the id.
    deviceReach: (device) => reachOf({ local: false, device: { id: device, name: "" } } as Peer),
    deviceLimited: (device) => (remote?.limited().some((d) => d.id === device) ?? false) || visitor(device),
    yolo: options.flags?.allowBypass ?? false,
    guests: {
      blocked: (device, profile) => plan.blocked(device, profile),
      overrun: (device, profile, model, tokens) => plan.overrun(device, profile, model, tokens),
      refused(device, now, session) {
        let running = 0;
        for (const s of sessions.values()) if (s.id !== session && s.starter === device && s.busy) running++;
        return turnRefusal(guestLimits.ruleFor(device), now, running);
      },
    },
    guestProfiles: (device) =>
      hooks.deviceReach!(device) === "own"
        ? guestList(guestAccounts.ownList(device), guestAccounts.general, pools.of(device))
        : undefined,
    poolProfiles: (pool) => pools.get(pool)?.profiles,
    skippedProfile(profile, why) {
      if (skipped.has(profile)) return;
      skipped.add(profile);
      note(`a guest's account ${profile} is skipped: ${why}`);
    },
  };
  const askMcp = options.mcp;
  const context: HandlerContext = {
    ...(askMcp
      ? {
          mcp: (cwd, ask) =>
            askMcp(settings.hooks.profiles.spec(settings.defaultProfile()) ?? { id: "default" }, cwd, ask),
        }
      : {}),
    data,
    note,
    sessions,
    peers: () => peers,
    settings,
    hooks,
    broadcast,
    config: options.config,
    allowBypass: options.flags?.allowBypass ?? false,
    devices: (peer, r) => remote?.devices(peer, r),
    manages,
    stats(peer) {
      const own = reachOf(peer) === "own" && peer.device;
      return {
        type: "stats",
        ...usageStats({
          entries: ledger?.entries ?? [],
          viewer: own
            ? { kind: "guest", device: own.id }
            : { kind: "full", ...(peer.device ? { device: peer.device.id } : {}) },
          isLimited: (device) => hooks.deviceLimited!(device),
          limits: limits.all(),
          now: Date.now(),
          plan: plan.plan,
          allowance: plan.allowance,
        }),
      };
    },
    refreshLimits: limits.request,
    workers,
    transfers,
    reachOf,
    notes,
    drafts,
    notesChanged,
    guestAccounts,
    guestLimits,
    guestsChanged: standingPushed,
    pools,
    reshaped: (change) => reshaped(sight, change),
    links,
    shares,
    linkText: (id, secret) => remote?.linkText(id, secret),
    unlinked(session) {
      for (const peer of peers) {
        if (peer.link === session && peer.device && visitorOnly(peer.device.id)) peer.drop("the session's link is off");
      }
    },
  };
  const messages = sessionMessages(context, settings.messageCap);
  /** A device with no stored entry: it came in only by a link. */
  const visitorOnly = (device: string) => remote?.deviceName(device) === undefined;
  const sight: SightDeps = {
    sessions,
    pools,
    links,
    shares,
    peers: () => peers,
    isOwn: (peer) => !peer.local && reachOf(peer) === "own",
    manages,
    deviceName: (id) => remote?.deviceName(id),
    left: (peer, session) => drafts.left(peer, session),
  };

  claimSocket(path);
  if (await answers(path)) throw new AlreadyRunning(`a wisp core is already running on ${path}`);
  ensureDir(join(data, "sessions"));
  const lock = lockFile(join(data, "core.lock"));
  if ("heldBy" in lock) throw new AlreadyRunning(`a wisp core (${lock.heldBy}) is already using ${data}`);
  const unlock = lock.release;
  if (!isPipe(path) && existsSync(path)) unlinkSync(path);
  for (const file of readdirSync(join(data, "sessions"))) {
    if (!file.endsWith(".jsonl")) continue;
    const id = file.slice(0, -".jsonl".length);
    sessions.set(id, Session.open(id, hooks));
  }
  forgetBlanks();
  ledger = new UsageLedger(data, () => sessions.values(), note);
  // Warmed now, so a first frame need not wait for it.
  settings.baselineOf(settings.defaultProfile());
  const stopWatching = settings.watch();

  let stopping: Promise<void> | undefined;
  let finished!: () => void;
  const stopped = new Promise<void>((resolve) => {
    finished = resolve;
  });

  const events = { line: onLine, gone };
  const umask = process.umask(0o077);
  let listener: UnixSocketListener<StreamPeer>;
  try {
    listener = Bun.listen<StreamPeer>({
      unix: path,
      socket: {
        open(socket) {
          socket.data = streamPeer(
            { write: (b) => socket.write(b), end: () => socket.end(), terminate: () => socket.terminate() },
            { local: true, by: { kind: "user", name: user } },
            events,
            options.stallMs,
          );
          opened.add(socket.data);
        },
        data: (socket, chunk) => socket.data.receive(chunk),
        drain: (socket) => socket.data.drain(),
        close: (socket) => gone(socket.data),
        error: (socket) => gone(socket.data),
      },
    });
  } finally {
    process.umask(umask);
  }
  if (!isPipe(path)) chmodSync(path, 0o600);
  remote = options.remoteLayer?.({
    data,
    note,
    user,
    line: onLine,
    gone,
    welcome,
    local: (message) => {
      for (const peer of peers) if (peer.local && peer.greeted) peer.send(message);
    },
    remote: () => settings.remote,
    changed: () => settings.pushInfo(),
    linked(presented, device) {
      const session = links.check(presented);
      if (!session || !sessions.has(session)) return undefined;
      links.grant(device, session);
      return session;
    },
    hasPool: (pool) => pools.get(pool) !== undefined,
    joined(id, device) {
      const pool = pools.get(id);
      if (!pool) return note(`a pool invite's pool ${id} is gone: the device paired without it`);
      try {
        // Its own profiles count as known, so one since dropped from the config does not refuse the join.
        reshaped(sight, () => pools.set({ pool: id, members: [...pool.members, device] }, pool.profiles ?? []));
      } catch (error) {
        return note(`device ${device} could not join pool ${id}: ${(error as Error).message}`);
      }
      note(`device ${device} joined pool ${id} by its invite`);
      standingPushed();
    },
    forgotten(id) {
      if (!pools.of(id).length && !shares.list().some((s) => s.device === id)) return;
      reshaped(sight, () => {
        pools.forget(id);
        shares.forget(id);
      });
      standingPushed();
    },
  });
  /** Sessions opened and left without a prompt for a day go at start (kb/blank-sessions.md). */
  function forgetBlanks() {
    const before = Date.now() - BLANK_KEPT_MS;
    let gone = 0;
    for (const [id, session] of sessions) {
      if (!session.blank || session.info().updatedAt > before) continue;
      if (shares.list().some((s) => s.session === id)) continue;
      sessions.delete(id);
      void session.close().then(() => removeSessionFiles(data, id));
      gone++;
    }
    if (gone) note(`${gone} blank sessions removed`);
  }
  note(`core ${build} listening on ${path}, data in ${data}, ${sessions.size} sessions`);

  function onLine(peer: StreamPeer, line: string) {
    // biome-ignore lint/suspicious/noExplicitAny: a parsed line of any shape, checked field by field
    let message: any;
    try {
      message = JSON.parse(line);
    } catch {
      if (!peer.greeted) return refuse(peer, "bad_request", "say hello first");
      return peer.send({ type: "error", code: "bad_request", message: "not JSON" });
    }
    if (!peer.greeted) return greet(peer, message);
    if (message?.type === "ping") return peer.send({ type: "pong" });
    if (!peer.local && remote?.early(peer, message)) return;
    const id = typeof message?.id === "number" ? message.id : undefined;
    if (id === undefined) {
      return peer.send({ type: "error", code: "bad_request", message: "a request needs a numeric id" });
    }
    if (!peers.has(peer)) {
      const waits = "this device waits for the owner's approval";
      return peer.send({ type: "error", id, code: "forbidden", message: waits });
    }
    Promise.resolve()
      .then(() => {
        if (stopping) throw new WispError("shutting_down", "the core is shutting down");
        return handle(context, peer, message as Request);
      })
      .then(
        (result) => peer.send({ type: "reply", id, result }),
        (error) => {
          if (error instanceof WispError) {
            return peer.send({ type: "error", id, code: error.code, message: error.message });
          }
          note(`internal error: ${error?.stack ?? error}`);
          peer.send({ type: "error", id, code: "internal", message: String(error?.message ?? error) });
        },
      )
      .then(() => {
        if (message.type === "shutdown" && peer.local) stop();
      });
  }

  /** A hello, or the connection is closed. A device elsewhere is the remote layer's to admit. */
  // biome-ignore lint/suspicious/noExplicitAny: a parsed line of any shape, checked field by field
  function greet(peer: StreamPeer, message: any) {
    if (message?.type !== "hello" || typeof message.client !== "string") {
      return refuse(peer, "bad_request", "say hello first");
    }
    if (message.protocol !== PROTOCOL) {
      const speaks = `this core speaks protocol ${PROTOCOL}, not ${printable(message.protocol, 16)}`;
      return refuse(peer, "unsupported", speaks);
    }
    peer.greeted = true;
    if (peer.local) note(`client ${printable(message.client)} connected`);
    if (remote?.holds(peer, message as Hello)) return;
    welcome(peer);
  }

  /** The remote layer calls it once a device is approved. */
  function welcome(peer: Peer) {
    peers.add(peer);
    if (peer.device) note(`device ${printable(peer.device.name)} connected`);
    const reach = peer.local ? undefined : reachOf(peer);
    const own = reach === "own";
    const known = settings.withKnown(settings.hooks.profiles.list());
    const given = own ? hooks.guestProfiles?.(peer.device!.id) : undefined;
    const profiles = own ? ownProfiles(known, given) : profilesFor(peer, known, settings.remote.showEmail === true);
    peer.send({
      type: "welcome",
      protocol: PROTOCOL,
      core: build,
      // The owner's user name and folders are not for a device that only lends a folder.
      user: own ? "" : user,
      modes: options.modes ?? {},
      profiles,
      local: peer.local,
      ...(manages(peer) ? { owner: true } : {}),
      ...(peer.device ? { device: peer.device } : {}),
      ...(reach ? { reach } : {}),
      name: hostname(),
      home: own ? "" : homedir(),
      cwd: own ? "" : process.cwd(),
      ...(own ? noteFor(peer) : {}),
      ...(peer.link ? { session: peer.link } : {}),
    });
    if (own && pools.of(peer.device!.id).length) {
      peer.send({ type: "my_pools", pools: poolsSeen(sight, peer.device!.id) });
    }
    if (own && shares.folders(peer.device!.id).length) {
      peer.send({ type: "my_folders", folders: shares.folders(peer.device!.id) });
    }
    for (const message of limits.messages()) {
      const shown = own
        ? forOwn(
            { sessions, workers, pools, links, shares, guestProfiles: hooks.guestProfiles },
            peer.device!.id,
            message,
          )
        : message;
      if (shown) peer.send(shown);
    }
    if (peer.device && hooks.deviceLimited?.(peer.device.id)) {
      for (const message of standingMessages(peer.device.id)) peer.send(message);
    }
    const defaults = settings.agentDefaults();
    // Asked again if the warm-up failed: pushed when it answers.
    if (defaults) peer.send(defaults);
    else settings.baselineOf(settings.defaultProfile());
  }

  /** A guest's note for its welcome, kept as the one it has seen. */
  function noteFor(peer: Peer): { note?: GuestNote } {
    const note = notes.forDevice(peer.device!.id);
    noteShown.set(peer, note?.version ?? "");
    return note ? { note } : {};
  }

  /** Each guest whose note is not the one it was given gets the new one, and no other guest hears of it. */
  function notesChanged() {
    for (const peer of peers) {
      if (peer.local || !peer.device || reachOf(peer) !== "own") continue;
      const before = noteShown.get(peer);
      const note = noteFor(peer);
      if ((note.note?.version ?? "") !== before) peer.send({ type: "note", ...note });
    }
  }

  function pushSession(session: Session): PushSession {
    return {
      id: session.id,
      describe: () => session.pushable,
      ...(session.workerDevice ? { owner: session.workerDevice } : {}),
    };
  }

  function manages(peer: Peer): boolean {
    return peer.local || (remote?.manages(peer) ?? false);
  }

  function reachOf(peer: Peer): "all" | "own" {
    return peer.local ? "all" : (remote?.reachOf(peer) ?? "own");
  }

  /**
   * To every client, as each may see it. `owner`: for `session_deleted`, the device of the session's
   * worker, and for `file_progress`, the guest's device a transfer involves.
   */
  function broadcast(message: CoreMessage, owner?: string | string[]) {
    const showEmail = settings.remote.showEmail === true;
    for (const peer of peers) {
      if (!peer.local && peer.device && reachOf(peer) === "own") {
        const shown = forOwn(
          { sessions, workers, pools, links, shares, guestProfiles: hooks.guestProfiles },
          peer.device.id,
          message,
          owner,
        );
        if (shown) peer.send(shown);
      } else if (!peer.local && message.type === "core_info") {
        peer.send(coreInfoFor(peer, message, showEmail, manages(peer)));
      } else if (!peer.local && message.type === "profiles") {
        peer.send({ ...message, profiles: profilesFor(peer, message.profiles, showEmail) });
      } else {
        peer.send(message);
      }
    }
  }

  function refuse(peer: StreamPeer, code: "bad_request" | "unsupported", message: string) {
    if (peer.local || !remote) note(`client refused: ${message}`);
    else remote.refused(peer, `remote: refused a channel: ${message}`);
    peer.send({ type: "error", code, message });
    peer.close();
  }

  function gone(peer: StreamPeer, why?: string) {
    // A stranger's drop goes through the remote layer's per-address log limit.
    if (why && (peer.local || peer.device || !remote)) {
      note(`client dropped: it ${why}`);
    } else if (why) {
      remote!.refused(peer, `client dropped: it ${why}`);
    }
    peer.dead = true;
    peers.delete(peer);
    opened.delete(peer);
    drafts.gone(peer);
    for (const [id, subscriber] of peer.attached) sessions.get(id)?.detach(subscriber);
    peer.attached.clear();
    stopFeeds(peer);
    workers.gone(peer);
    transfers.gone(peer);
  }

  function stop(): Promise<void> {
    stopping ??= (async () => {
      note("core shutting down");
      limits.stop();
      workers.stop();
      idle.stop();
      await remote?.stop();
      await Promise.all([...sessions.values()].map((s) => s.close()));
      for (const peer of new Set<Peer>([...peers, ...opened])) peer.close();
      listener.stop();
      if (!isPipe(path) && existsSync(path)) unlinkSync(path);
      stopWatching();
      unlock();
      note("core stopped");
      finished();
    })();
    return stopping;
  }

  return { stop, stopped };
}
