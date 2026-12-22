import type { Event, PushKinds, PushPayload, PushSubscriptionInput, Result, SessionId } from "../protocol.ts";
import { fromBase64Url, toBase64Url, toHex } from "../wire/bytes.ts";
import { printable } from "../wire/text.ts";
import type { RemoteConfig } from "./config.ts";
import type { DeviceStore, PushSub } from "./devices.ts";
import { endpointProblem, failure, readCapped } from "./push-check.ts";
import { WispError } from "./session.ts";
import { encryptPush, type VapidKey, vapidAuthorization, vapidKey } from "./webpush.ts";

export { endpointProblem, PUSH_HOSTS, readCapped } from "./push-check.ts";

export const MAX_SUBSCRIPTIONS = 4;
export const DEFAULT_KINDS: PushKinds = { needs_you: true, completed: true, failed: true, limits: true };
/** `coalesceMs`: a session's events within this time make one push. `maxResponse`: bytes of an answer read. */
export type PushTiming = { coalesceMs: number; timeoutMs: number; maxResponse: number };
export const PUSH_TIMING: PushTiming = { coalesceMs: 2000, timeoutMs: 10_000, maxResponse: 4096 };
/** Every record is padded to this, so the length says nothing. An 80 code point title of 4-byte characters fits. */
export const PUSH_RECORD = 512;
/**
 * `describe` is asked when the push is sent: `title` only when it is not a prompt's first line.
 * `owner`: the device whose worker the session runs on, the only `own` device told of it.
 */
export type PushSession = { id: SessionId; describe(): { title?: string; cwd: string }; owner?: string };

/** The title a push shows. Never a prompt's words: without a title given or summarised, the folder. */
export function pushTitle(session: { title?: string; cwd: string }, titles: boolean): string {
  const cut = (text: string, max: number) => [...printable(text, 10_000)].slice(0, max).join("");
  if (!titles) return "a session";
  if (session.title) return cut(session.title, 80);
  const folder = session.cwd
    .split(/^[a-zA-Z]:[\\/]|^\\\\/.test(session.cwd) ? /[\\/]/ : "/")
    .filter(Boolean)
    .at(-1);
  return folder ? `a session in ${cut(folder, 40)}` : "a session";
}

type Kind = PushPayload["kind"];
/** When several things happened in one window, the push says the one that matters most. */
const PRIORITY: Kind[] = ["needs_you", "switched", "limit", "failed", "completed"];
const SETTING: Record<Kind, keyof PushKinds | undefined> = {
  needs_you: "needs_you",
  switched: "limits",
  limit: "limits",
  failed: "failed",
  completed: "completed",
  test: undefined,
};

/** Web Push from the core, straight to each browser's push service. */
export function pushService(o: {
  data: string;
  store: () => DeviceStore | undefined;
  coreKey: () => Uint8Array | undefined;
  config: () => RemoteConfig;
  note(line: string): void;
  attached(device: string, session: SessionId): boolean;
  timing?: Partial<PushTiming>;
  /** Tests only: host:port of a fake push service, allowed over http. */
  testHosts?: string[];
}) {
  const timing = { ...PUSH_TIMING, ...o.timing };
  let key: Promise<VapidKey> | undefined;
  const asks = new Map<SessionId, Set<string>>();
  const pending = new Map<
    SessionId,
    { kinds: Set<Kind>; session: PushSession; timer: ReturnType<typeof setTimeout> }
  >();
  let failures = { since: 0, count: 0 };
  let stopped = false;
  // With neither a listener nor a relay no device could reach the core, so none is told anything.
  const on = () => !stopped && Boolean(o.config().listen || o.config().relay);

  /** Who push services may contact, never an email: the relay's https address, or `pushContact`. */
  function contact(): string | undefined {
    const { relay, pushContact } = o.config();
    if (relay) return `https://${new URL(relay).host}`;
    return pushContact;
  }

  async function ready(): Promise<{ key: VapidKey; sub: string } | { reason: string }> {
    const sub = contact();
    if (!sub) {
      const needs = "push needs an https address the push services may contact";
      return { reason: `${needs}: set [remote] relay, or [remote] pushContact` };
    }
    try {
      key ??= vapidKey(o.data);
      return { key: await key, sub };
    } catch (error) {
      key = undefined;
      return { reason: (error as Error).message };
    }
  }

  function own(device: string) {
    const push = o.store()?.push(device);
    if (!push) throw new WispError("forbidden", "this device is no longer paired");
    return push;
  }

  async function info(device: string): Promise<Result> {
    const push = own(device);
    const r = await ready();
    return {
      type: "push_info",
      available: "key" in r,
      ...("key" in r ? { publicKey: toBase64Url(r.key.publicKey) } : { reason: r.reason }),
      kinds: { ...DEFAULT_KINDS, ...push.kinds },
      endpoints: push.subs.map((s) => s.endpoint),
    };
  }

  function subscribe(device: string, input: PushSubscriptionInput): Promise<Result> {
    const endpoint = input?.endpoint;
    const decode = (text: unknown) => (typeof text === "string" ? fromBase64Url(text.replace(/=+$/, "")) : undefined);
    const p256dh = decode(input?.keys?.p256dh);
    const auth = decode(input?.keys?.auth);
    if (typeof endpoint !== "string" || endpoint.length > 2048) {
      throw new WispError("bad_request", "a subscription needs an endpoint");
    }
    const problem = endpointProblem(endpoint, o.config().pushHosts, o.testHosts);
    if (problem) throw new WispError("bad_request", problem);
    if (p256dh?.length !== 65 || p256dh[0] !== 4 || auth?.length !== 16) {
      const needs = "a subscription needs keys.p256dh (a P-256 point) and keys.auth (16 bytes), in base64url";
      throw new WispError("bad_request", needs);
    }
    const push = own(device);
    const subs = push.subs.filter((s) => s.endpoint !== endpoint);
    subs.push({ endpoint, p256dh: toBase64Url(p256dh), auth: toBase64Url(auth), added: Date.now() });
    o.store()!.setPush(device, { ...push, subs: subs.slice(-MAX_SUBSCRIPTIONS) });
    return info(device);
  }

  function unsubscribe(device: string, endpoint?: string): Promise<Result> {
    const push = own(device);
    const subs = endpoint === undefined ? [] : push.subs.filter((s) => s.endpoint !== endpoint);
    o.store()!.setPush(device, { ...push, subs });
    return info(device);
  }

  function setKinds(device: string, kinds: Partial<PushKinds>): Promise<Result> {
    if (!kinds || typeof kinds !== "object") throw new WispError("bad_request", "push_kinds needs kinds");
    const change: Partial<PushKinds> = {};
    for (const [k, v] of Object.entries(kinds)) {
      if (!Object.hasOwn(DEFAULT_KINDS, k) || typeof v !== "boolean") {
        throw new WispError("bad_request", `${printable(k, 20)} is not a push kind to turn on or off`);
      }
      change[k as keyof PushKinds] = v;
    }
    const push = own(device);
    o.store()!.setPush(device, { ...push, kinds: { ...push.kinds, ...change } });
    return info(device);
  }

  /** At most five failure lines a minute: a push service down must not fill the log. */
  function failed(line: string) {
    const now = Date.now();
    if (now - failures.since > 60_000) failures = { since: now, count: 0 };
    failures.count++;
    if (failures.count <= 5) o.note(line);
    else if (failures.count === 6) o.note("push: more failures this minute are not logged");
  }

  /** True when the service took it. A subscription the service says is gone is removed. */
  async function deliver(device: string, sub: PushSub, payload: PushPayload, urgency: string): Promise<boolean> {
    const r = await ready();
    if (!("key" in r) || !on()) return false;
    // The endpoint's path is a secret of the subscription: only its origin goes to the log.
    let where = "a push service";
    try {
      const url = new URL(sub.endpoint);
      where = url.origin;
      if (endpointProblem(sub.endpoint, o.config().pushHosts, o.testHosts)) {
        failed(`push: ${printable(where)} is not an allowed push service now, for device ${device}`);
        return false;
      }
      const keys = { p256dh: fromBase64Url(sub.p256dh)!, auth: fromBase64Url(sub.auth)! };
      const body = await encryptPush(new TextEncoder().encode(JSON.stringify(payload)), keys, { padTo: PUSH_RECORD });
      // Keyed with the subscription's own secret, so the topic differs between subscriptions.
      const digest = await crypto.subtle.digest(
        "SHA-256",
        Buffer.concat([keys.auth, new TextEncoder().encode(payload.tag)]),
      );
      const topic = toHex(new Uint8Array(digest)).slice(0, 32);
      const response = await fetch(url, {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(timing.timeoutMs),
        headers: {
          Authorization: await vapidAuthorization(sub.endpoint, r.sub, r.key),
          "Content-Encoding": "aes128gcm",
          "Content-Type": "application/octet-stream",
          TTL: payload.kind === "test" ? "60" : String(12 * 3600),
          Urgency: urgency,
          Topic: topic,
        },
        body,
      });
      const answer = await readCapped(response, timing.maxResponse);
      if (response.status >= 200 && response.status < 300) return true;
      if (response.status === 404 || response.status === 410) {
        const push = o.store()?.push(device);
        if (push) {
          o.store()!.setPush(device, { ...push, subs: push.subs.filter((s) => s.endpoint !== sub.endpoint) });
        }
        failed(`push: ${where} says a subscription of device ${device} is gone: removed`);
        return false;
      }
      failed(`push: ${where} refused a push for device ${device}: ${response.status} ${printable(answer, 120)}`);
    } catch (error) {
      failed(`push: could not reach ${printable(where)} for device ${device}: ${failure(error)}`);
    }
    return false;
  }

  async function test(device: string): Promise<Result> {
    const push = own(device);
    const r = await ready();
    if (!("key" in r)) throw new WispError("unsupported", r.reason);
    const core = toHex(o.coreKey() ?? new Uint8Array(4)).slice(0, 8);
    const payload: PushPayload = { v: 1, kind: "test", title: "test", core, tag: `wisp-${core}-test` };
    const results = await Promise.all(push.subs.map((s) => deliver(device, s, payload, "normal")));
    return {
      type: "push_tested",
      delivered: results.filter(Boolean).length,
      failed: results.filter((ok) => !ok).length,
    };
  }

  function flush(session: SessionId) {
    const p = pending.get(session);
    pending.delete(session);
    if (!p) return;
    // A question answered within the window is no longer news.
    if (!asks.get(session)?.size) p.kinds.delete("needs_you");
    const kind = PRIORITY.find((k) => p.kinds.has(k));
    const store = o.store();
    if (!kind || !store || !on()) return;
    const core = toHex(o.coreKey() ?? new Uint8Array(4)).slice(0, 8);
    const title = pushTitle(p.session.describe(), o.config().pushTitles !== false);
    const payload: PushPayload = { v: 1, kind, session, title, core, tag: `wisp-${core}-${session}` };
    for (const { id, push } of store.pushing()) {
      if (!{ ...DEFAULT_KINDS, ...push.kinds }[SETTING[kind]!] || o.attached(id, session)) continue;
      if (store.byId(id)?.reach === "own" && p.session.owner !== id) continue;
      const urgency = kind === "needs_you" ? "high" : "normal";
      for (const sub of push.subs) void deliver(id, sub, payload, urgency);
    }
  }

  function mark(session: PushSession, kind: Kind) {
    if (!on()) return;
    const p = pending.get(session.id);
    if (p) {
      p.kinds.add(kind);
      p.session = session;
      return;
    }
    pending.set(session.id, {
      kinds: new Set([kind]),
      session,
      timer: setTimeout(() => flush(session.id), timing.coalesceMs),
    });
  }

  function event(session: PushSession, e: Event) {
    const id = session.id;
    if (e.type === "asked") {
      let open = asks.get(id);
      if (!open) {
        open = new Set();
        asks.set(id, open);
      }
      open.add(e.ask);
      return mark(session, "needs_you");
    }
    if (e.type === "answered") {
      asks.get(id)?.delete(e.ask);
      if (!asks.get(id)?.size) asks.delete(id);
      return;
    }
    if (e.type === "turn_ended" && e.reason !== "cancelled") {
      return mark(session, e.reason === "completed" ? "completed" : "failed");
    }
    if (e.type === "agent_profile" && e.reason) return mark(session, "switched");
  }

  return {
    info,
    subscribe,
    unsubscribe,
    setKinds,
    test,
    event,
    limit: (session: PushSession) => mark(session, "limit"),
    stop() {
      stopped = true;
      for (const p of pending.values()) clearTimeout(p.timer);
      pending.clear();
    },
  };
}

export type PushService = ReturnType<typeof pushService>;
