import type { CoreInfo, CoreMessage, Profile, RequestBody, SessionId } from "../protocol.ts";
import type { Session } from "./session.ts";
import { WispError } from "./session.ts";
import type { Workers } from "./workers.ts";

/**
 * What a device of `own` reach may send, by request type. The Record makes a new request type a type
 * error here until someone decides it. `open`: answered for this device alone. `session`: only on a
 * session bound to this device's worker. `create`: only on this device's own worker. `closed`: forbidden.
 */
export const OWN_RULES: Record<RequestBody["type"], "open" | "session" | "closed" | "create" | "configure"> = {
  core_info: "open",
  refresh_limits: "closed",
  refresh_profile: "closed",
  list_sessions: "open",
  create_session: "create",
  make_folder: "create",
  attach: "session",
  detach: "session",
  set_title: "session",
  prompt: "session",
  read_image: "session",
  set_config: "closed",
  answer: "session",
  cancel: "session",
  unqueue: "session",
  run_queue: "session",
  list_files: "session",
  archive_session: "session",
  delete_session: "session",
  agent_options: "session",
  configure_agent: "configure",
  shutdown: "closed",
  list_notes: "closed",
  set_note: "closed",
  list_guest_accounts: "closed",
  set_guest_accounts: "closed",
  list_guest_limits: "closed",
  set_guest_limits: "closed",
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
};

type Around = { sessions: Map<SessionId, Session>; workers?: Workers };

const NOT_YOURS = "this device lends a folder to this core: it may only use sessions on its own worker";

/** A session of an away worker stays its own. */
export function ownsSession(sessions: Map<SessionId, Session>, id: unknown, device: string): boolean {
  return typeof id === "string" && sessions.get(id)?.workerDevice === device;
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
  if (!ownsSession(around.sessions, body.session, device)) throw new WispError("forbidden", NOT_YOURS);
  if (rule === "configure") {
    // The owner's accounts pay, so which one is the owner's choice.
    if (body.profile !== undefined) {
      const refusal = "this device may not choose which of the owner's accounts a session runs on";
      throw new WispError("forbidden", refusal);
    }
  }
}

/** Profiles as an `own` device sees them: no folder, no reason, an account's plan and provider only. */
export function ownProfiles(profiles: Profile[]): Profile[] {
  return profiles.map((p) => {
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

function usedProfiles(sessions: Map<SessionId, Session>, device: string): Set<string> {
  const used = new Set<string>();
  for (const s of sessions.values()) {
    if (s.workerDevice !== device) continue;
    for (const a of s.info().agents) used.add(a.profile ?? "default");
  }
  return used;
}

/**
 * What an `own` device gets of a push, or undefined for nothing. `owner`: for `session_deleted`,
 * the device of the session that is gone. Any message type not named here is not sent.
 */
export function forOwn(around: Around, device: string, message: CoreMessage, owner?: string): CoreMessage | undefined {
  switch (message.type) {
    case "session":
      return message.session.id && ownsSession(around.sessions, message.session.id, device) ? message : undefined;
    case "session_deleted":
      return owner === device ? message : undefined;
    case "limits":
      return usedProfiles(around.sessions, device).has(message.profile) ? message : undefined;
    case "profiles":
      return { ...message, profiles: ownProfiles(message.profiles) };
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
  const used = usedProfiles(around.sessions, device);
  const kept = limits?.filter((l) => used.has(l.profile));
  return {
    ...rest,
    data: "",
    socket: "",
    profiles: ownProfiles(info.profiles),
    ...(kept?.length ? { limits: kept } : {}),
    ...(mine?.length ? { workers: mine } : {}),
    ...(remote ? { remote: ownRemote(remote) } : {}),
  };
}

function ownRemote(remote: NonNullable<CoreInfo["remote"]>): NonNullable<CoreInfo["remote"]> {
  return { listening: remote.listening, showEmail: false, ...(remote.key ? { key: remote.key } : {}) };
}
