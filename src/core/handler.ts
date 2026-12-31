import { existsSync, statSync } from "node:fs";
import { isAbsolute, join, posix, win32 } from "node:path";
import { writeEdits } from "../config-edit.ts";
import type {
  Actor,
  ConfigEdit,
  CoreInfo,
  CoreMessage,
  McpServerInfo,
  Profile,
  Request,
  Result,
  SessionId,
} from "../protocol.ts";
import { printable } from "../wire/text.ts";
import { readStoredImage, savePromptImages } from "./attachments.ts";
import { editsProblem } from "./config-check.ts";
import type { Drafts } from "./drafts.ts";
import type { AgentChoice, McpAsk } from "./driver.ts";
import { feed } from "./feed.ts";
import { listFiles } from "./files.ts";
import { makeFolder } from "./folders.ts";
import type { GuestAccounts } from "./guest-accounts.ts";
import { cappedChoice, capRefusal, effortWithin, type GuestLimits } from "./guest-limits.ts";
import type { Links } from "./links.ts";
import type { Notes } from "./notes.ts";
import { outlineCut, outliner } from "./outline.ts";
import { type Peer, stopFeed } from "./peer.ts";
import { MODES } from "./permission-modes.ts";
import type { Pools } from "./pools.ts";
import { checkOwn, givenAccounts, ownCoreInfo, ownProfiles, ownsSession, seesSession } from "./reach.ts";
import { logPath, removeSessionFiles, Session, type SessionHooks, titleFrom, WispError } from "./session.ts";
import { exportBundle, exportToClaude } from "./session-bundle.ts";
import { importChoices, importSession } from "./session-import.ts";
import type { Settings } from "./settings.ts";
import { realFolder, type Shares } from "./shares.ts";
import type { Transfers } from "./transfers.ts";
import type { Workers } from "./workers.ts";

export type HandlerContext = {
  data: string;
  note(line: string): void;
  sessions: Map<SessionId, Session>;
  peers(): Iterable<Peer>;
  settings: Settings;
  hooks: SessionHooks;
  /** `owner`: for `session_deleted`, the guests that saw the session. */
  broadcast(message: CoreMessage, owner?: string | string[]): void;
  config?: string;
  allowBypass: boolean;
  /** Requests the device layer answers, for a local peer. Undefined when the request is not one of them. */
  devices?(peer: Peer, r: Request): Result | Promise<Result> | undefined;
  /** Asks for fresh plan limits. False for a profile the config does not name. */
  refreshLimits?(profile?: string): boolean;
  manages?(peer: Peer): boolean;
  /** The usage ledger's stats as this peer may see them (usage-stats.ts). */
  stats?(peer: Peer): Result;
  /** The backend's own MCP servers in a folder, under the default profile. */
  mcp?(cwd: string, ask: McpAsk): Promise<McpServerInfo[]>;
  workers?: Workers;
  transfers?: Transfers;
  notes: Notes;
  /** What each person attached is typing (kb/drafts.md). */
  drafts?: Drafts;
  guestAccounts: GuestAccounts;
  guestLimits?: GuestLimits;
  /** Tells each guest whose note changed. */
  notesChanged(): void;
  /** Tells each limited device where its allowance stands, after the owner changed the rules. */
  guestsChanged?(): void;
  /** What a peer may touch (reach.ts). `all` when left out. */
  reachOf?(peer: Peer): "all" | "own";
  pools?: Pools;
  links?: Links;
  shares?: Shares;
  /** A session link's text, or undefined while remote access is off. */
  linkText?(id: Uint8Array, secret: Uint8Array): string | undefined;
  /** Closes the connections only the session's link let in, once it is off. */
  unlinked?(session: SessionId): void;
  /** Runs a change to pools or a session's pool, then tells each guest what it now sees (pool-sight.ts). */
  reshaped?(change: () => void): void;
};

/**
 * What a remote device may see of a profile: the account's email only when the owner allowed it.
 * A personal account's organization is named after its email ("ann@example.org's Organization"),
 * so an organization holding an address goes with it.
 */
export function profilesFor(peer: Peer, profiles: Profile[], showEmail: boolean): Profile[] {
  if (peer.local || showEmail) return profiles;
  const hidden = (k: string, v: unknown) =>
    k === "email" || (k === "organization" && typeof v === "string" && v.includes("@"));
  return profiles.map((p) => {
    if (!p.account) return p;
    return { ...p, account: Object.fromEntries(Object.entries(p.account).filter(([k, v]) => !hidden(k, v))) };
  });
}

/**
 * What a remote device may see of `core_info`. Addresses only for an approver, the one kind of device
 * that introduces the core elsewhere. Workers only for an approver, except the device's own.
 */
export function coreInfoFor(
  peer: Peer,
  info: { type: "core_info" } & CoreInfo,
  showEmail: boolean,
  manages: boolean,
): { type: "core_info" } & CoreInfo {
  if (peer.local) return info;
  const profiles = profilesFor(peer, info.profiles, showEmail);
  if (manages) return { ...info, profiles };
  const { workers, ...all } = info;
  const own = workers?.filter((w) => w.device === peer.device?.id);
  const rest = own?.length ? { ...all, workers: own } : all;
  if (!info.remote) return { ...rest, profiles };
  const { address: __, addresses: ___, ...remote } = info.remote;
  return { ...rest, profiles, remote };
}

export function handle(ctx: HandlerContext, peer: Peer, r: Request): Result | Promise<Result> {
  const { sessions, settings } = ctx;
  const by = peer.by;
  const done: Result = { type: "done" };
  const showEmail = settings.remote.showEmail === true;
  const localOnly = (what: string) => {
    if (!peer.local) throw new WispError("local_only", `${what} only from the core's own machine`);
  };
  // The owner's own devices: the core's machine, and a device that may approve others (kb/owner-devices.md).
  const owner = peer.local || (ctx.manages?.(peer) ?? false);
  const ownerOnly = (what: string) => {
    if (!owner) throw new WispError("local_only", `${what} only from your own devices`);
  };
  // A device lending a folder: deny by default, before anything else answers (reach.ts).
  const own = !peer.local && peer.device && ctx.reachOf?.(peer) === "own" ? peer.device.id : undefined;
  const around = {
    sessions,
    ...(ctx.workers ? { workers: ctx.workers } : {}),
    ...(ctx.pools ? { pools: ctx.pools } : {}),
    ...(ctx.links ? { links: ctx.links } : {}),
    ...(ctx.shares ? { shares: ctx.shares } : {}),
    guestProfiles: (device: string) => ctx.hooks.guestProfiles?.(device),
  };
  if (own) checkOwn(around, own, r);
  // The owner's caps hold for any limited device, of either reach (kb/guest-limits.md).
  const limited = !peer.local && peer.device && ctx.hooks.deviceLimited?.(peer.device.id) ? peer.device.id : undefined;
  const device = ctx.devices?.(peer, r);
  if (device) return device;
  const work = ctx.workers?.request(peer, r);
  if (work) return work;
  const files = ctx.transfers?.request(peer, r);
  if (files) return files;
  switch (r.type) {
    case "list_sessions": {
      const all = [...sessions.values()]
        .filter((s) => !own || seesSession(around, s.id, own))
        .map((s) => s.info())
        .filter((s) => r.archived === true || !s.archived);
      return { type: "sessions", sessions: all.sort((a, b) => b.updatedAt - a.updatedAt) };
    }
    case "create_session": {
      const worker = r.worker === undefined ? undefined : workerFor(ctx, r.worker, r.cwd);
      if (!worker) {
        need(typeof r.cwd === "string" && isAbsolute(r.cwd), "cwd must be an absolute path to a folder");
        need(isDir(r.cwd), `the folder ${printable(r.cwd)} does not exist`);
      }
      need(r.title === undefined || typeof r.title === "string", "title must be a string");
      need(optionalString(r.like), "like must be a session id");
      const like = r.like === undefined ? undefined : sessions.get(r.like)?.choices();
      // A guest's session in a folder shared with it starts in the mode that asks before tools.
      const asks = own && !worker ? { ...like, mode: "default" } : like;
      const session = newSession(ctx, { cwd: r.cwd, title: r.title ?? "", by, like: asks, worker, limited });
      return { type: "session", session: session.info() };
    }
    case "make_folder": {
      need(typeof r.parent === "string" && typeof r.name === "string", "make_folder needs parent and name");
      if (r.worker === undefined) return { type: "folder", cwd: makeFolder(r.parent, r.name, peer.local) };
      const w = workerFor(ctx, r.worker, r.parent);
      return ctx.workers!.call(w.device, r.parent, "folder", { name: r.name }).then((made) => {
        if (!made.ok) throw new WispError("bad_request", made.text);
        return { type: "folder", cwd: made.text };
      });
    }
    case "attach": {
      const session = find(ctx, r.session);
      const previous = peer.attached.get(r.session);
      if (previous) session.detach(previous);
      stopFeed(peer, r.session);
      session.checkFrom(r.from);
      const outline = outlineOf(r.outline, session.events.length);
      const cut = outline && outlineCut(session.events, outline.budget, outline.end);
      if (cut !== undefined) peer.send({ type: "outline", session: r.session, before: cut });
      const shape = cut ? outliner(session.events, cut) : undefined;
      const { subscriber, replayed } = feed(peer, session, r.from, shape);
      session.subscribe(subscriber);
      peer.attached.set(r.session, subscriber);
      // Before any change to them, which the subscriber now carries.
      peer.send({ type: "session_notes", session: r.session, notes: session.notes.list() });
      ctx.drafts?.give(peer, r.session);
      return replayed.then(() => done);
    }
    case "detach": {
      const session = find(ctx, r.session);
      const subscriber = peer.attached.get(r.session);
      if (subscriber) session.detach(subscriber);
      ctx.drafts?.left(peer, r.session);
      peer.attached.delete(r.session);
      stopFeed(peer, r.session);
      return done;
    }
    case "draft":
      find(ctx, r.session);
      ctx.drafts?.set(peer, r.session, r.text);
      return done;
    case "set_title":
      need(typeof r.title === "string", "set_title needs a title");
      find(ctx, r.session).setTitle(by, r.title);
      return done;
    case "prompt": {
      need(typeof r.text === "string" && optionalString(r.agent), "prompt needs text");
      const session = find(ctx, r.session);
      unshared(ctx, session);
      // A pool member prompts only where a person of the session approves each tool (kb/pools.md).
      const allowed = settings.remote.guestModes ?? "ask";
      const refused = own && !ownsSession(sessions, r.session, own) ? session.memberRefusal(allowed) : undefined;
      if (refused) {
        const mode = MODES.find((m) => m.id === refused.mode)?.name ?? refused.mode;
        // The session's own people hear of it, since only they can change the mode or the setting.
        for (const p of ctx.peers()) {
          if (p !== peer && p.attached.has(r.session) && ctx.reachOf?.(p) !== "own") {
            p.send({ type: "guest_refused", session: r.session, by: actorName(by), mode });
          }
        }
        throw new WispError("forbidden", `guests can't prompt in ${mode} here: the owner can allow it in /settings`);
      }
      const images = savePromptImages(r.images, blobsOf(ctx, r.session), peer.local);
      need(r.text.trim() !== "" || (images?.length ?? 0) > 0, "prompt needs text or an image");
      ctx.drafts?.left(peer, r.session);
      return session.send(by, r.agent, r.text, images);
    }
    case "read_image":
      find(ctx, r.session);
      return readStoredImage(blobsOf(ctx, r.session), r.path);
    case "unqueue":
      need(typeof r.queued === "string", "unqueue needs queued");
      return find(ctx, r.session)
        .unqueue(by, r.queued)
        .then(() => done);
    case "run_queue":
      need(optionalString(r.agent), "agent must be a string");
      find(ctx, r.session).runQueue(r.agent, by);
      return done;
    case "list_files": {
      need(typeof r.query === "string", "list_files needs a query");
      need(
        r.limit === undefined || (Number.isInteger(r.limit) && r.limit > 0),
        "limit must be a positive whole number",
      );
      const session = find(ctx, r.session);
      // A worker session's folder is on the worker: the same path here is another folder.
      if (session.info().worker) {
        throw new WispError("unsupported", "the files of a worker session are on the worker");
      }
      const listed = listFiles(session.info().cwd, r.query, Math.min(r.limit ?? 50, 1000));
      return listed.then((files) => ({ type: "files", files }));
    }
    case "archive_session":
      need(typeof r.archived === "boolean", "archive_session needs archived");
      find(ctx, r.session).archive(by, r.archived);
      return done;
    case "delete_session": {
      const session = find(ctx, r.session);
      if (session.busy) throw new WispError("turn_running", "a turn is running in this session");
      const owner = [...ctx.peers()].flatMap((p) =>
        p.device && seesSession(around, r.session, p.device.id) ? [p.device.id] : [],
      );
      if (ctx.links?.has(r.session)) {
        ctx.links.remove(r.session);
        ctx.unlinked?.(r.session);
      }
      ctx.shares?.dropSession(r.session);
      ctx.drafts?.dropSession(r.session);
      sessions.delete(r.session);
      for (const p of ctx.peers()) {
        p.attached.delete(r.session);
        stopFeed(p, r.session);
      }
      return session.close().then(() => {
        removeSessionFiles(ctx.data, r.session);
        const { cwd, worker } = session.origin();
        if (!worker) ctx.hooks.snapshots?.drop(cwd, r.session).catch(() => {});
        ctx.note(`session ${r.session} deleted`);
        ctx.broadcast({ type: "session_deleted", session: r.session }, owner);
        return done;
      });
    }
    case "rewind_points":
      return find(ctx, r.session).rewindPoints();
    case "rewind":
      need(Number.isInteger(r.to), "rewind needs to, the seq of a prompt");
      return find(ctx, r.session)
        .rewind(by, r.to)
        .then(() => done);
    case "import_session": {
      ownerOnly("importing a session");
      need(typeof r.path === "string" && isAbsolute(r.path), "import_session needs an absolute path");
      need(optionalString(r.cwd) && optionalString(r.profile), "cwd and profile must be strings");
      const made = importSession(ctx, newId(ctx), by, { path: r.path, cwd: r.cwd, profile: r.profile });
      return { type: "imported", session: made.session.info(), owner: made.owner };
    }
    case "export_session": {
      ownerOnly("exporting a session");
      const session = find(ctx, r.session);
      if (r.claude === true) return { type: "exported", command: exportToClaude(ctx, session) };
      need(typeof r.path === "string" && isAbsolute(r.path), "export_session needs an absolute path");
      exportBundle(ctx, session, r.path);
      return { type: "exported", path: r.path };
    }
    case "import_choices": {
      ownerOnly("importing a session");
      need(typeof r.cwd === "string" && isAbsolute(r.cwd), "import_choices needs an absolute cwd");
      return { type: "import_choices", ...importChoices(ctx, r.cwd) };
    }
    case "undo_rewind":
      return find(ctx, r.session)
        .undoRewind(by)
        .then(() => done);
    case "answer":
      need(typeof r.ask === "string" && typeof r.choice === "string", "answer needs ask and choice");
      find(ctx, r.session).answer(by, r.ask, r.choice, r.answers);
      return done;
    case "cancel":
      need(optionalString(r.agent), "agent must be a string");
      find(ctx, r.session).cancel(by, r.agent);
      return done;
    case "stop_task":
      need(typeof r.agent === "string" && typeof r.task === "string", "stop_task needs agent and task");
      return find(ctx, r.session)
        .stopTask(r.agent, r.task)
        .then(() => done);
    case "agent_options":
      need(optionalString(r.agent), "agent must be a string");
      return find(ctx, r.session)
        .options(r.agent)
        .then(async (o): Promise<Result> => {
          const profiles = await settings.profilesNow();
          const rule = limited && ctx.guestLimits?.ruleFor(limited);
          // A limited device is offered only what its caps allow.
          const models = !rule
            ? o.models
            : o.models
                .filter((m) => !rule.models || rule.models.includes(m.id))
                .map((m) =>
                  rule.effort ? { ...m, efforts: m.efforts.filter((e) => effortWithin(e, rule.effort!)) } : m,
                );
          return {
            type: "agent_options",
            ...o,
            models,
            profiles: own
              ? ownProfiles(profiles, givenAccounts(around, own, r.session))
              : profilesFor(peer, profiles, showEmail),
          };
        });
    case "core_mcp":
      ownerOnly("MCP servers are shown");
      return coreMcp(ctx, r);
    case "configure_agent": {
      need(optionalString(r.agent), "agent must be a string");
      if (r.addFolder !== undefined || r.removeFolder !== undefined) {
        need(optionalString(r.addFolder) && optionalString(r.removeFolder), "a folder is a path");
        need((r.addFolder === undefined) !== (r.removeFolder === undefined), "add or remove one folder at a time");
        // Only the person at a computer widens what it lends (kb/add-dir.md).
        ownerOnly("folders are added");
        const change = r.addFolder !== undefined ? { add: r.addFolder } : { remove: r.removeFolder! };
        return find(ctx, r.session)
          .changeFolders(by, r.agent, change)
          .then(() => done);
      }
      need(r.model === undefined || (typeof r.model === "string" && r.model !== ""), "model must be a name");
      need(
        r.effort === undefined || r.effort === null || (typeof r.effort === "string" && r.effort !== ""),
        "effort must be a level or null",
      );
      need(r.mode === undefined || (typeof r.mode === "string" && r.mode !== ""), "mode must be a name");
      need(r.profile === undefined || (typeof r.profile === "string" && r.profile !== ""), "profile must be a name");
      need(r.ultracode === undefined || typeof r.ultracode === "boolean", "ultracode is on or off");
      need(
        r.subagentModel === undefined ||
          r.subagentModel === null ||
          (typeof r.subagentModel === "string" && r.subagentModel !== ""),
        "subagentModel must be a model or null",
      );
      need(
        r.model !== undefined ||
          r.effort !== undefined ||
          r.mode !== undefined ||
          r.profile !== undefined ||
          r.ultracode !== undefined ||
          r.subagentModel !== undefined,
        "configure_agent needs a model, an effort, a mode, a profile, ultracode or a subagent model",
      );
      const change: AgentChoice = {};
      if (r.model !== undefined) change.model = r.model;
      if (r.effort !== undefined) change.effort = r.effort;
      if (r.mode !== undefined) change.mode = r.mode;
      if (r.profile !== undefined) change.profile = r.profile;
      if (r.ultracode !== undefined) change.ultracode = r.ultracode;
      if (r.subagentModel !== undefined) change.subagentModel = r.subagentModel;
      const session = find(ctx, r.session);
      const refused = limited && ctx.guestLimits ? capRefusal(ctx.guestLimits.ruleFor(limited), change) : undefined;
      if (refused) throw new WispError("over_limit", refused);
      // yolo runs commands unasked on the session's computer: the person there decides (kb/yolo.md).
      if (r.mode === "bypassPermissions" && !session.mayYolo(peer.local ? undefined : peer.device?.id)) {
        const why = session.workerDevice ? "only that computer can turn on yolo there" : "yolo is off on this core";
        throw new WispError("forbidden", why);
      }
      return session.configure(by, r.agent, change).then(() => {
        const baseline = r.profile === undefined ? undefined : settings.baselineOf(session.profileOf());
        if (baseline) session.fill(baseline);
        return done;
      });
    }
    case "refresh_limits":
      need(r.profile === undefined || typeof r.profile === "string", "profile must be a name");
      if (ctx.refreshLimits && !ctx.refreshLimits(r.profile)) {
        throw new WispError("bad_request", `no profile ${r.profile}`);
      }
      return { type: "refreshing" };
    case "stats":
      if (!ctx.stats) throw new WispError("unsupported", "this core keeps no usage ledger");
      return ctx.stats(peer);
    case "core_info":
      return settings.profilesNow().then((profiles): Result => {
        const info = settings.coreInfo(profiles);
        return own ? ownCoreInfo(around, own, info) : coreInfoFor(peer, info, showEmail, ctx.manages?.(peer) ?? false);
      });
    case "refresh_profile": {
      need(typeof r.profile === "string" && r.profile !== "", "profile must be a name");
      const spec = settings.specs.find((s) => s.id === r.profile);
      if (!spec) throw new WispError("bad_request", `no profile ${r.profile}`);
      settings.refresh(spec);
      return done;
    }
    case "set_config": {
      need("edit" in r !== "edits" in r, "set_config takes either edit or edits");
      const edits = "edit" in r ? [r.edit] : r.edits;
      const problem = editsProblem(edits, {
        local: peer.local,
        owner,
        allowBypass: ctx.allowBypass,
        profiles: settings.specs.map((s) => s.id),
      });
      if (problem) throw new WispError(problem.code, problem.message);
      if (!ctx.config) throw new WispError("unsupported", "this core has no config file");
      const written = writeEdits(ctx.config, edits);
      if (!written.ok) {
        const byHand = written.byHand.join(", ");
        throw new WispError("bad_request", `the config file could not be changed safely. By hand: ${byHand}`);
      }
      const read = settings.reloadNow();
      if (!read.ok) throw new WispError("bad_request", read.problem);
      ctx.note(`config: ${edits.map(describe).join(", ")} by ${actorName(by)}`);
      return done;
    }
    case "shutdown":
      localOnly("the core stops");
      return done;
    case "create_session_note":
      if (r.forAgent === true) memberMay(ctx, own, r.session);
      return { type: "session_note", note: find(ctx, r.session).notes.create(by, r.text, r.forAgent) };
    case "edit_session_note": {
      const notes = find(ctx, r.session).notes;
      if (notes.list().some((n) => n.id === r.note && n.forAgent)) memberMay(ctx, own, r.session);
      const edited = notes.edit(by, r.note, r.version, r.edit, r.tag);
      // Also in order with the pushes, which the client applies one by one (kb/note-transform.md).
      if (edited.type === "session_note_behind")
        peer.send({ type: "session_note", session: r.session, note: edited.note });
      return edited;
    }
    case "delete_session_note": {
      const notes = find(ctx, r.session).notes;
      if (notes.list().some((n) => n.id === r.note && n.forAgent)) memberMay(ctx, own, r.session);
      notes.remove(by, r.note);
      return done;
    }
    case "set_session_note_agent":
      memberMay(ctx, own, r.session);
      find(ctx, r.session).notes.setForAgent(by, r.note, r.forAgent);
      return done;
    case "list_notes":
      ownerOnly("notes are read");
      return { type: "notes", ...ctx.notes.list() };
    case "set_note":
      ownerOnly("notes are written");
      ctx.notes.set(r.device, r.text);
      ctx.notesChanged();
      return done;
    case "list_guest_accounts":
      ownerOnly("guests' accounts are read");
      return { type: "guest_accounts", ...ctx.guestAccounts.list() };
    case "set_guest_accounts":
      ownerOnly("guests' accounts are set");
      ctx.guestAccounts.set(
        r.device,
        r.profiles,
        (ctx.hooks.profiles?.list() ?? []).map((p) => p.id),
      );
      return done;
    case "list_pools":
      ownerOnly("pools are read");
      return { type: "pools", pools: ctx.pools?.list() ?? [] };
    case "set_pool": {
      ownerOnly("pools are set");
      const pools = needPools(ctx);
      const known = (ctx.hooks.profiles?.list() ?? []).map((p) => p.id);
      let pool: ReturnType<Pools["set"]> | undefined;
      ctx.reshaped!(() => {
        pool = pools.set(r, known);
      });
      ctx.guestsChanged?.();
      return { type: "pool", pool: pool! };
    }
    case "delete_pool": {
      ownerOnly("pools are deleted");
      const pools = needPools(ctx);
      ctx.reshaped!(() => {
        const gone = pools.remove(r.pool);
        for (const s of sessions.values()) if (s.pool === gone.id) s.share(by, undefined);
      });
      ctx.guestsChanged?.();
      return done;
    }
    case "share_session": {
      const pools = needPools(ctx);
      const session = find(ctx, r.session);
      need(r.pool === null || typeof r.pool === "string", "pool is a pool's id or null");
      if (r.pool !== null && !pools.get(r.pool)) throw new WispError("bad_request", "no such pool");
      if (own && r.pool !== null && !pools.isMember(r.pool, own)) {
        throw new WispError("forbidden", "share it only with a pool you're in");
      }
      ctx.reshaped!(() => session.share(by, r.pool ?? undefined));
      return done;
    }
    case "share_link": {
      need(typeof r.on === "boolean", "share_link needs on");
      const session = find(ctx, r.session);
      const links = ctx.links;
      if (!links || !ctx.reshaped) throw new WispError("unsupported", "this core makes no links");
      if (!r.on) {
        ctx.reshaped(() => links.remove(r.session));
        ctx.unlinked?.(r.session);
        session.setLinked(by, false);
        return { type: "link" };
      }
      const made = links.linkOf(r.session);
      const link = ctx.linkText?.(made.id, made.secret);
      if (!link) {
        links.remove(r.session);
        throw new WispError("unsupported", "turn on remote access in /settings to share a link");
      }
      session.setLinked(by, true);
      return { type: "link", link };
    }
    case "share_with": {
      need(typeof r.on === "boolean" && typeof r.device === "string", "share_with needs device and on");
      need((r.session === undefined) !== (r.folder === undefined), "share_with needs a session or a folder");
      const shares = ctx.shares;
      if (!shares || !ctx.reshaped) throw new WispError("unsupported", "this core shares nothing with one person");
      let what: { session: SessionId } | { folder: string };
      if (r.session !== undefined) what = { session: find(ctx, r.session).id };
      else {
        const folder = realFolder(r.folder);
        need(folder !== undefined, "folder must be an absolute path to a folder of this computer");
        what = { folder: folder! };
      }
      ctx.reshaped(() => shares.set(r.device, what, r.on));
      return { type: "shares", shares: shares.list() };
    }
    case "list_shares":
      return { type: "shares", shares: ctx.shares?.list() ?? [] };
    case "list_guest_limits":
      ownerOnly("guests' limits are read");
      return { type: "guest_limits", ...(ctx.guestLimits?.list() ?? { devices: {} }) };
    case "set_guest_limits":
      ownerOnly("guests' limits are set");
      if (!ctx.guestLimits) throw new WispError("unsupported", "this core keeps no guest limits");
      ctx.guestLimits.set(r);
      ctx.guestsChanged?.();
      return done;
    default:
      throw new WispError("bad_request", `unknown request ${(r as { type?: unknown }).type}`);
  }
}

function describe(edit: ConfigEdit): string {
  if ("drop" in edit) return `removed [${edit.table}]`;
  if ("unset" in edit) return `removed ${edit.table}.${edit.key}`;
  return `set ${edit.table}.${edit.key}`;
}

function actorName(by: Peer["by"]): string {
  if (by.kind !== "user") return by.kind;
  return by.name + (by.device ? ` from ${by.device.name}` : "");
}

function blobsOf(ctx: HandlerContext, session: SessionId): string {
  return join(ctx.data, "blobs", session);
}

/**
 * A note for the agent reaches it with the next prompt, whatever the mode, so only the session's
 * own people write one. A pool member keeps to the rest (kb/pools.md).
 */
function memberMay(ctx: HandlerContext, own: string | undefined, session: unknown) {
  if (own && !ownsSession(ctx.sessions, session, own)) {
    throw new WispError("forbidden", "only the session's own people change a note for the agent");
  }
}

function needPools(ctx: HandlerContext): Pools {
  if (!ctx.pools || !ctx.reshaped) throw new WispError("unsupported", "this core keeps no pools");
  return ctx.pools;
}

function find(ctx: HandlerContext, id: unknown): Session {
  const session = typeof id === "string" ? ctx.sessions.get(id) : undefined;
  if (!session) throw new WispError("unknown_session", `no session ${String(id)}`);
  return session;
}

/**
 * A session made, kept and filled with what a prompt would run with. `limited`: the device whose
 * caps hold, so a session of a limited device starts inside them whatever it was made like.
 */
export function newSession(
  ctx: HandlerContext,
  made: {
    cwd: string;
    title: string;
    by: Actor;
    like?: AgentChoice;
    worker?: Parameters<typeof Session.create>[6];
    limited?: string;
    from?: SessionId;
  },
): Session {
  const id = newId(ctx);
  let like = made.like;
  if (made.limited && ctx.guestLimits)
    like = cappedChoice(ctx.guestLimits.ruleFor(made.limited), like ?? {}, ctx.hooks.defaults ?? {});
  const worker = made.worker;
  const session = Session.create(id, made.cwd, titleFrom(made.title), made.by, ctx.hooks, like, worker, made.from);
  ctx.sessions.set(id, session);
  const baseline = ctx.settings.baselineOf(session.profileOf());
  if (baseline) session.fill(baseline);
  const thread = made.from ? ` as a thread of ${made.from}` : "";
  ctx.note(`session ${id} created in ${made.cwd}${worker ? ` on worker ${worker.name}` : ""}${thread}`);
  return session;
}

export function newId(ctx: HandlerContext): SessionId {
  while (true) {
    const id = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
    if (!ctx.sessions.has(id) && !existsSync(logPath(ctx.data, id))) return id;
  }
}

export function need(condition: boolean, message: string): asserts condition {
  if (!condition) throw new WispError("bad_request", message);
}

function optionalString(value: unknown): boolean {
  return value === undefined || typeof value === "string";
}

/**
 * The worker a new session runs its tools on, checked: connected now, and `cwd` an absolute path
 * inside its root by the worker's own path rules. The worker checks again, links resolved.
 */
function workerFor(
  ctx: HandlerContext,
  name: unknown,
  cwd: unknown,
): { name: string; os: string; device: string; shell?: string; reach?: "own" } {
  need(typeof name === "string", "worker must be a name");
  const w = ctx.workers?.byName(name);
  if (!w) throw new WispError("bad_request", `no worker named ${printable(name)} is connected`);
  need(withinLent(w, cwd), `cwd must be an absolute path inside a folder the worker lends, such as ${w.root}`);
  return {
    name: w.name,
    os: w.os,
    device: w.device,
    ...(w.shell ? { shell: w.shell } : {}),
    ...(ctx.hooks.deviceReach?.(w.device) === "own" ? { reach: "own" as const } : {}),
  };
}

/** The agent's own servers, listed or switched only from the owner's own devices (kb/host-mcp.md). */
async function coreMcp(ctx: HandlerContext, r: Extract<Request, { type: "core_mcp" }>): Promise<Result> {
  need(["list", "on", "off"].includes(r.action), "action is list, on or off");
  need(r.action === "list" || (typeof r.server === "string" && r.server !== ""), "server is the name of one of them");
  const ask = { action: r.action, ...(r.server ? { server: r.server } : {}) };
  if (r.session !== undefined) {
    const session = find(ctx, r.session);
    need(session.workerDevice === undefined, "that session runs on another computer: ask there");
    return { type: "mcp_servers", servers: await session.mcp(ask) };
  }
  need(typeof r.cwd === "string" && isAbsolute(r.cwd) && isDir(r.cwd), "cwd must be an absolute path to a folder");
  if (!ctx.mcp) throw new WispError("unsupported", "this core does not tell MCP servers");
  const servers = await ctx.mcp(r.cwd, ask).catch((error: Error) => {
    throw new WispError("unsupported", error.message);
  });
  return { type: "mcp_servers", servers };
}

function isDir(path: string): boolean {
  return existsSync(path) && statSync(path).isDirectory();
}

/** Inside the worker's first folder or one it added (kb/lent-folders.md). */
function withinLent(w: { os: string; root: string; folders?: string[] }, cwd: unknown): boolean {
  return [w.root, ...(w.folders ?? [])].some((root) => withinRoot({ os: w.os, root }, cwd));
}

function withinRoot(w: { os: string; root: string }, cwd: unknown): boolean {
  const path = w.os === "win32" ? win32 : posix;
  if (typeof cwd !== "string" || !path.isAbsolute(cwd)) return false;
  const rel = path.relative(w.root, cwd);
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/** A worker that now shares another folder takes no prompt for this one, until it shares it again. */
export function unshared(ctx: HandlerContext, session: Session) {
  const info = session.info();
  const w = info.worker === undefined ? undefined : ctx.workers?.byName(info.worker);
  if (w && w.device === session.workerDevice && !withinLent(w, info.cwd)) {
    throw new WispError("bad_request", `folder not shared: ${w.name} shares ${w.root} now`);
  }
}

/** An attach's `outline`, checked. */
function outlineOf(raw: unknown, length: number): { budget: number; end?: number } | undefined {
  if (raw === undefined) return undefined;
  const o = raw as { budget?: unknown; end?: unknown };
  need(typeof o === "object" && o !== null, "outline needs a budget");
  need(typeof o.budget === "number" && o.budget > 0, "outline needs a budget");
  if (o.end === undefined) return { budget: o.budget as number };
  need(
    Number.isInteger(o.end) && (o.end as number) >= 0 && (o.end as number) <= length,
    "outline end is not in the log",
  );
  return { budget: o.budget as number, end: o.end as number };
}
