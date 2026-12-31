import type { CoreInfo, CoreMessage, Profile, RequestBody, SessionId } from "../protocol.ts";
import type { Links } from "./links.ts";
import type { Pools } from "./pools.ts";
import type { Session } from "./session.ts";
import { WispError } from "./session.ts";
import { realFolder, type Shares } from "./shares.ts";
import type { Workers } from "./workers.ts";

type OwnRule = "open" | "session" | "shared" | "closed" | "create" | "configure";

/**
 * What a device of `own` reach may send, by request type. The Record makes a new request type a type
 * error here until someone decides it. `open`: answered for this device alone. `session`: only on a
 * session bound to this device's worker. `shared`: that, or one shared with it, its pools or by a link
 * (kb/pools.md, kb/shares.md). `create`: on its own worker or in a folder shared with it. `closed`: forbidden.
 */
export const OWN_RULES: Record<RequestBody["type"], OwnRule> = {
  core_info: "open",
  refresh_limits: "closed",
  refresh_profile: "closed",
  list_sessions: "open",
  create_session: "create",
  make_folder: "create",
  attach: "shared",
  detach: "shared",
  set_title: "shared",
  prompt: "shared",
  read_image: "shared",
  set_config: "closed",
  answer: "session",
  cancel: "shared",
  stop_task: "shared",
  unqueue: "shared",
  run_queue: "shared",
  list_files: "shared",
  archive_session: "session",
  delete_session: "session",
  agent_options: "shared",
  configure_agent: "configure",
  shutdown: "closed",
  list_notes: "closed",
  set_note: "closed",
  list_guest_accounts: "closed",
  set_guest_accounts: "closed",
  list_guest_limits: "closed",
  set_guest_limits: "closed",
  list_pools: "closed",
  set_pool: "closed",
  delete_pool: "closed",
  // Its own session, into a pool it is in: the handler checks the pool.
  share_session: "session",
  // A link lets strangers in on the owner's accounts: the owner's machine and own devices only.
  share_link: "closed",
  share_with: "closed",
  list_shares: "closed",
  list_devices: "closed",
  approve_device: "closed",
  reject_device: "closed",
  revoke_device: "closed",
  unpair: "open",
  set_device: "closed",
  create_ticket: "closed",
  introduce: "closed",
  push_info: "open",
  push_subscribe: "open",
  push_unsubscribe: "open",
  push_kinds: "open",
  push_test: "open",
  offer_worker: "open",
  work_done: "open",
  // Only the list of this device's own worker (workers.ts): what the person there lent.
  worker_folders: "open",
  // Only this device's own worker: its tools, and its servers listed or turned on (workers.ts).
  worker_tools: "open",
  worker_mcp: "open",
  core_mcp: "closed",
  // Answered only for a file offered to this device's own worker (transfers.ts).
  file_answer: "open",
  // From its own folders only, to its own computer or the owner's (Transfers.typed).
  send_file: "open",
  // Answered for this device: its own row by name, every other person by a number (usage-stats.ts).
  stats: "open",
  watch_files: "closed",
  create_session_note: "shared",
  edit_session_note: "shared",
  delete_session_note: "shared",
  set_session_note_agent: "shared",
  draft: "shared",
  // Only its own session: a rewind changes the files and the conversation for everyone in it (kb/rewind.md).
  rewind_points: "session",
  rewind: "session",
  undo_rewind: "session",
  import_session: "closed",
  export_session: "closed",
  import_choices: "closed",
};

type Around = {
  sessions: Map<SessionId, Session>;
  workers?: Workers;
  pools?: Pools;
  links?: Links;
  shares?: Shares;
  /** The owner's accounts a guest device may run on across its sessions, or undefined for none. */
  guestProfiles?(device: string): string[] | undefined;
};

/** The owner's accounts a guest may pick in a session: a shared session's pool's, else the guest's own. */
export function givenAccounts(around: Around, device: string, session: unknown): string[] {
  const s = typeof session === "string" ? around.sessions.get(session) : undefined;
  const pool = s?.pool ? around.pools?.get(s.pool) : undefined;
  return pool?.profiles ?? around.guestProfiles?.(device) ?? [];
}

const NOT_YOURS = "this device is a guest here: it may only use sessions on its own worker or shared with it";

/** A session of an away worker stays its own. */
export function ownsSession(sessions: Map<SessionId, Session>, id: unknown, device: string): boolean {
  return typeof id === "string" && sessions.get(id)?.workerDevice === device;
}

/** Its own, shared with it or a pool it is in, in a folder shared with it, or one a link let it into. */
export function seesSession(around: Around, id: unknown, device: string): boolean {
  if (ownsSession(around.sessions, id, device)) return true;
  if (typeof id === "string" && around.links?.sees(device, id)) return true;
  const session = typeof id === "string" ? around.sessions.get(id) : undefined;
  if (around.shares?.hasSession(device, id)) return true;
  if (session && !session.origin().worker && around.shares?.covers(device, session.origin().cwd)) return true;
  const pool = typeof id === "string" ? around.sessions.get(id)?.pool : undefined;
  return !!around.pools?.isMember(pool, device);
}

/** Whether `path` is really in a folder of the core's machine shared with `device`, links followed. */
export function inSharedFolder(around: Around, device: string, path: unknown): boolean {
  const real = realFolder(path);
  return !!real && !!around.shares?.covers(device, real);
}

/** Refuses what an `own` device may not ask, deny by default. Returns when the request may go on. */
export function checkOwn(around: Around, device: string, r: RequestBody): void {
  const rule = Object.hasOwn(OWN_RULES, r.type) ? OWN_RULES[r.type] : "closed";
  const body = r as Record<string, unknown>;
  if (rule === "open") return;
  if (rule === "closed") {
    throw new WispError("forbidden", `${NOT_YOURS}, so ${String(r.type).slice(0, 40)} is not open to it`);
  }
  if (rule === "create") {
    if (
      body.worker === undefined &&
      inSharedFolder(around, device, r.type === "make_folder" ? body.parent : body.cwd)
    ) {
      if (body.like !== undefined && !seesSession(around, body.like, device)) {
        throw new WispError("forbidden", `${NOT_YOURS}: like may name only one it sees`);
      }
      return;
    }
    const w = typeof body.worker === "string" ? around.workers?.byName(body.worker) : undefined;
    if (!w || w.device !== device) {
      const what = r.type === "make_folder" ? "a new folder" : "a new session";
      const needs = `${what} needs worker set to this device's own worker, connected now`;
      throw new WispError("forbidden", `${NOT_YOURS}: ${needs}`);
    }
    if (body.like !== undefined && !ownsSession(around.sessions, body.like, device)) {
      throw new WispError("forbidden", `${NOT_YOURS}: like may name only one of them`);
    }
    return;
  }
  if (rule === "shared") {
    if (!seesSession(around, body.session, device)) throw new WispError("forbidden", NOT_YOURS);
    return;
  }
  if (rule === "configure" && body.profile !== undefined) {
    // The owner's accounts pay, so a guest picks only among those the owner gave it (kb/guest-accounts.md).
    const given = givenAccounts(around, device, body.session);
    if (!given.includes(body.profile as string)) {
      const which = given.length ? `: ${given.join(", ")}` : "";
      throw new WispError("forbidden", `the owner gives this device other accounts here${which}`);
    }
    // In a session shared with it, the account is all a guest changes.
    const only = Object.keys(body).every((k) => ["type", "id", "session", "agent", "profile"].includes(k));
    if (only && seesSession(around, body.session, device)) return;
  }
  if (!ownsSession(around.sessions, body.session, device)) throw new WispError("forbidden", NOT_YOURS);
}

/**
 * Profiles as an `own` device sees them: no folder, no reason, an account's plan and provider only.
 * One the owner did not give it is unavailable, so its picker offers only its own.
 */
export function ownProfiles(profiles: Profile[], given?: string[]): Profile[] {
  return profiles.map((p) => {
    if (given && !given.includes(p.id)) {
      return { id: p.id, available: false, reason: "not given to you", ...(p.label ? { label: p.label } : {}) };
    }
    const account = p.account && {
      ...(p.account.plan ? { plan: p.account.plan } : {}),
      ...(p.account.provider ? { provider: p.account.provider } : {}),
    };
    return {
      id: p.id,
      available: p.available,
      ...(p.label ? { label: p.label } : {}),
      ...(account ? { account } : {}),
    };
  });
}

function usedProfiles(around: Around, device: string): Set<string> {
  const used = new Set<string>();
  for (const s of around.sessions.values()) {
    if (!seesSession(around, s.id, device)) continue;
    for (const a of s.info().agents) used.add(a.profile ?? "default");
  }
  return used;
}

/**
 * What an `own` device gets of a push, or undefined for nothing. `owner`: for `session_deleted`,
 * the devices that saw the session that is gone. Any message type not named here is not sent.
 */
export function forOwn(
  around: Around,
  device: string,
  message: CoreMessage,
  owner?: string | string[],
): CoreMessage | undefined {
  switch (message.type) {
    case "session":
      return message.session.id && seesSession(around, message.session.id, device) ? message : undefined;
    case "session_deleted":
      return owner === device || (Array.isArray(owner) && owner.includes(device)) ? message : undefined;
    case "limits":
      return usedProfiles(around, device).has(message.profile) ? message : undefined;
    case "profiles":
      return { ...message, profiles: ownProfiles(message.profiles, around.guestProfiles?.(device)) };
    case "core_info":
      return ownCoreInfo(around, device, message);
    case "agent_defaults":
      return message;
    // Only of a transfer from or to this guest's computer.
    case "file_progress":
      return owner === device ? message : undefined;
    default:
      return undefined;
  }
}

/** `core_info` for an `own` device: no paths or addresses, no worker but its own, its own profiles' limits. */
export function ownCoreInfo(
  around: Around,
  device: string,
  info: { type: "core_info" } & CoreInfo,
): { type: "core_info" } & CoreInfo {
  const { workers, limits, remote, config: __, configExists: ___, ...rest } = info;
  // Its own worker, so a client there knows its folder is already available.
  const mine = workers?.filter((w) => w.device === device);
  const used = usedProfiles(around, device);
  const kept = limits?.filter((l) => used.has(l.profile));
  return {
    ...rest,
    data: "",
    socket: "",
    profiles: ownProfiles(info.profiles, around.guestProfiles?.(device)),
    ...(kept?.length ? { limits: kept } : {}),
    ...(mine?.length ? { workers: mine } : {}),
    ...(remote ? { remote: ownRemote(remote) } : {}),
  };
}

function ownRemote(remote: NonNullable<CoreInfo["remote"]>): NonNullable<CoreInfo["remote"]> {
  return { listening: remote.listening, showEmail: false, ...(remote.key ? { key: remote.key } : {}) };
}
