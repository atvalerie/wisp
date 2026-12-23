import { PROTOCOL } from "../protocol.ts";
import { fromHex, toHex } from "../wire/bytes.ts";
import { DialError, type Dialled, dial } from "../wire/dial.ts";
import type { KeyPair } from "../wire/noise.ts";
import { decodeTicket } from "../wire/pairing.ts";
import type { KnownCore } from "./cores.ts";
import { type Connection, connectOver, type Dial } from "./lines.ts";

/** A core answered with another key than the one pinned. Never retried and never bypassed. */
export class KeyMismatch extends Error {}

export function mismatchText(
  core: KnownCore,
  url: string,
  got: string,
  forget = `run wisp cores forget ${core.name}`,
): string {
  return [
    `The core "${core.name}" at ${url} answered with a different key than the one this device pinned when it paired.`,
    `pinned   ${core.key}`,
    `answered ${got}`,
    "Either the core was reinstalled and made a new key, or someone between here and there is posing as it.",
    `wisp will not connect. If you reinstalled the core yourself, ${forget}, then pair again.`,
  ].join("\n");
}

/** A code as dial worked it out, in groups for reading aloud: fours when it splits evenly, else threes. */
export function groupCode(code: string): string {
  const size = code.length % 4 === 0 ? 4 : 3;
  return code.replace(new RegExp(`(\\d{${size}})(?=\\d)`, "g"), "$1 ");
}

export function wsUrl(address: string): string {
  if (/^wss?:\/\//.test(address)) return address;
  return `ws://${address}/`;
}

export const STAGGER_MS = 250;

/**
 * Opens the first address that answers. Each starts `stagger` after the one before, or as soon as all
 * before it failed. Later winners are closed. An error `fatal` says is final ends it all.
 */
export function firstOpen<T>(
  urls: string[],
  open: (url: string) => Promise<T>,
  close: (t: T) => void,
  fatal: (error: unknown) => boolean,
  stagger = STAGGER_MS,
): Promise<{ url: string; opened: T }> {
  return new Promise((resolve, reject) => {
    let done = false;
    let started = 0;
    let failed = 0;
    let last: unknown = new Error("there is no address to dial");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const next = () => {
      clearTimeout(timer);
      if (done || started >= urls.length) return;
      const url = urls[started++]!;
      Promise.resolve(url)
        .then(open)
        .then(
          (opened) => {
            if (done) return close(opened);
            done = true;
            clearTimeout(timer);
            resolve({ url, opened });
          },
          (error) => {
            last = error;
            if (done) return;
            if (fatal(error) || ++failed === urls.length) {
              done = true;
              clearTimeout(timer);
              return reject(error);
            }
            if (failed === started) next();
          },
        );
      timer = setTimeout(next, stagger);
    };
    if (urls.length === 0) return reject(last);
    next();
  });
}

/** Dials a stored core with its key pinned. The channel sends the hello itself, so the connection does not. */
export function channel(
  core: KnownCore,
  keyPair: KeyPair,
  client: string,
  stagger = STAGGER_MS,
  forget?: string,
): Dial {
  const coreKey = fromHex(core.key);
  if (coreKey?.length !== 32) throw new Error(`the stored key of ${core.name} is not a key`);
  const mismatch = (error: unknown) =>
    error instanceof DialError && /^the core's key is not the one pinned: ([0-9a-f]+)/.exec(error.message);
  return async (on) => {
    if (core.addresses.length === 0) throw new Error(`${core.name} has no address`);
    const open = (url: string) =>
      dial({ url, keyPair, coreKey, client, protocol: PROTOCOL, pair: false, link: core.link }).catch((error) => {
        const pinned = mismatch(error);
        throw pinned ? new KeyMismatch(mismatchText(core, url, pinned[1]!, forget)) : error;
      });
    const { opened } = await firstOpen(
      core.addresses,
      open,
      (d) => d.close(),
      (e) => e instanceof KeyMismatch,
      stagger,
    );
    void (async () => {
      for await (const line of opened.lines) on.line(line);
      on.closed(await opened.closed);
    })();
    return { send: (line) => opened.send(line), close: () => opened.close(), greeted: true };
  };
}

/** Asks the core to forget this device, so an approval the person did not stand behind is not left behind. */
async function leave(opened: Dialled, ms = 3000) {
  opened.send(JSON.stringify({ type: "unpair", id: 1 }));
  const answered = (async () => {
    for await (const line of opened.lines) if (/"id":1[,}]/.test(line)) return;
  })();
  await Promise.race([answered, new Promise((r) => setTimeout(r, ms))]);
}

/** False when the core could not be reached or refused within `ms`. Forgetting it here still goes ahead. */
export async function unpairFrom(core: KnownCore, keyPair: KeyPair, client: string, ms = 5000): Promise<boolean> {
  return withCore(core, keyPair, client, (c) => c.request({ type: "unpair" }).then(() => true), ms).catch(() => false);
}

export async function withCore<T>(
  core: KnownCore,
  keyPair: KeyPair,
  client: string,
  use: (c: Connection) => Promise<T>,
  ms = 8000,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${core.name} did not answer in time`)), ms);
  });
  const done = (async () => {
    const c = await connectOver(channel(core, keyPair, client), client);
    try {
      return await use(c);
    } finally {
      c.close();
    }
  })();
  try {
    return await Promise.race([done, late]);
  } finally {
    clearTimeout(timer);
  }
}

export type Paired =
  | { ok: true; coreKey: string; addresses: string[]; device: { id: string; name: string } }
  | { ok: false; reason: string };

export const NO_CODE =
  "the core at that address let this device in without showing a code, so there was nothing to check. Nothing was stored. Pair with a ticket instead";
export const DIFFERED =
  "nothing was stored. Something answered at that address that was not your core, or the codes differed";

export const IMPOSTOR = "what answered there is not the core with that key, so it was refused. Nothing was stored";
export const STRANGE = "what answered at that address did not talk like a wisp core while pairing. Nothing was stored";

type PairingLine =
  | { type: "pending"; expiresAt: number }
  | { type: "error"; message: string }
  | { type: "welcome"; device?: { id: string; name: string } }
  | { type: "other" };

/** A line a core sends before its welcome. Undefined when malformed, `other` when of a type not known here. */
function pairingLine(line: string): PairingLine | undefined {
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof m !== "object" || m === null) return undefined;
  if (m.type === "pending" && typeof m.expiresAt === "number") return { type: "pending", expiresAt: m.expiresAt };
  if (m.type === "error")
    return { type: "error", message: typeof m.message === "string" && m.message ? m.message : "the core refused" };
  if (m.type === "pong") return { type: "other" };
  if (m.type !== "pending" && m.type !== "welcome" && typeof m.type === "string") return { type: "other" };
  if (m.type !== "welcome") return undefined;
  const d = m.device as { id?: unknown; name?: unknown } | undefined;
  if (
    d !== undefined &&
    (typeof d !== "object" || d === null || typeof d.id !== "string" || typeof d.name !== "string")
  )
    return undefined;
  return { type: "welcome", ...(d ? { device: { id: d.id as string, name: d.name as string } } : {}) };
}

function pinned(given: Uint8Array | undefined, url: string): { coreKey?: Uint8Array } {
  const named = /\/c\/([0-9a-f]{64})\/?$/i.exec(url)?.[1];
  const key = given ?? (named ? fromHex(named.toLowerCase()) : undefined);
  return key ? { coreKey: key } : {};
}

async function refused(opened: Dialled, reason: string): Promise<Paired> {
  opened.close();
  return { ok: false, reason };
}

/**
 * Pairs with a ticket at once, else by a code the owner approves and `confirm` hears yes to.
 * `addresses` narrows the ticket's to those the caller may dial.
 */
export async function pair(opts: PairOptions): Promise<Paired> {
  try {
    return await pairing(opts);
  } catch (error) {
    return { ok: false, reason: `pairing stopped: ${(error as Error)?.message ?? String(error)}. Nothing was stored` };
  }
}

export type PairOptions = {
  keyPair: KeyPair;
  name: string;
  ticket?: string;
  address?: string;
  client: string;
  stagger?: number;
  addresses?: string[];
  coreKey?: Uint8Array;
  waiting?(code: string, expiresAt: number): void;
  confirm?(code: string): Promise<boolean>;
};

async function pairing(opts: PairOptions): Promise<Paired> {
  const ticket = opts.ticket === undefined ? undefined : decodeTicket(opts.ticket.trim());
  if (opts.ticket !== undefined && !ticket)
    return { ok: false, reason: "this is not a wisp ticket: it should start with wisp1:" };
  const urls = opts.addresses ?? (ticket ? ticket.addresses : [wsUrl(opts.address ?? "")]);
  if (urls.length === 0) return { ok: false, reason: "the ticket names no address" };
  let won: { url: string; opened: Dialled };
  try {
    won = await firstOpen(
      urls,
      (url) =>
        dial({
          keyPair: opts.keyPair,
          client: opts.client,
          protocol: PROTOCOL,
          name: opts.name,
          url,
          ...(ticket ? { ticket: opts.ticket!.trim() } : {}),
          ...pinned(opts.coreKey, url),
        }).catch((error: Error) => Promise.reject(new Error(`${url}: ${error.message}`))),
      (d) => d.close(),
      () => false,
      opts.stagger,
    );
  } catch (error) {
    const message = (error as Error).message;
    return { ok: false, reason: message.includes("not the one pinned") ? IMPOSTOR : message };
  }
  const opened = won.opened;
  const addresses = [won.url, ...urls.filter((u) => u !== won.url)];
  try {
    for await (const line of opened.lines) {
      const m = pairingLine(line);
      if (!m) return await refused(opened, STRANGE);
      if (m.type === "other") continue;
      if (m.type === "pending") opts.waiting?.(opened.code, m.expiresAt);
      else if (m.type === "error") return await refused(opened, m.message);
      else {
        if (!ticket) {
          if (!opened.code) return await refused(opened, NO_CODE);
          if (!(await opts.confirm?.(opened.code))) {
            await leave(opened);
            return await refused(opened, DIFFERED);
          }
        }
        opened.close();
        return { ok: true, coreKey: toHex(opened.coreKey), addresses, device: m.device ?? { id: "", name: opts.name } };
      }
    }
  } catch (error) {
    return await refused(opened, `pairing stopped: ${(error as Error)?.message ?? String(error)}. Nothing was stored`);
  }
  return { ok: false, reason: `the core closed the connection: ${await opened.closed}` };
}
