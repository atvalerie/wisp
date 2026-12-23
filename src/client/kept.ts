// Browser-safe: the web client imports this too.
import type { IntroducedCore } from "../protocol.ts";
import { fromHex } from "../wire/bytes.ts";
import { checkIntroduction } from "../wire/introduction.ts";
import { relayDeviceUrl } from "../wire/relay.ts";
import { printable } from "../wire/text.ts";

/** A core this device paired with: the key it pinned then, and where to reach it. */
export type KnownCore = {
  name: string;
  key: string;
  addresses: string[];
  added: number;
  /** A session link this device came in by instead of pairing (kb/session-links.md). */
  link?: SessionLink;
};

export type SessionLink = { id: string; secret: string; name: string };

/** How many hex digits of a key links and notification scopes use to tell cores apart. */
export const SHORT_KEY = 8;

/** A stored entry as a core, or why it is not one. Only what a ticket could have given is kept. */
export function readCore(entry: unknown): KnownCore | { problem: string } {
  const e = (typeof entry === "object" && entry !== null ? entry : {}) as Partial<Record<keyof KnownCore, unknown>>;
  const name = typeof e.name === "string" ? e.name : "";
  const said = printable(name || "an entry", 40);
  if (!name.trim() || [...name].length > 200 || printable(name, 1000) !== name)
    return { problem: `${said}: its name is not printable text` };
  if (typeof e.key !== "string" || !/^[0-9a-f]{64}$/.test(e.key))
    return { problem: `${said}: its key is not 64 hex characters` };
  if (!Array.isArray(e.addresses) || e.addresses.length > 8 || !e.addresses.every(address))
    return { problem: `${said}: its addresses are not ws:// or wss:// addresses` };
  const link = e.link === undefined ? undefined : readLink(e.link);
  if (link === null) return { problem: `${said}: its link is not a session link` };
  return {
    name,
    key: e.key,
    addresses: e.addresses as string[],
    added: typeof e.added === "number" ? e.added : 0,
    ...(link ? { link } : {}),
  };
}

function readLink(entry: unknown): SessionLink | null {
  const l = (typeof entry === "object" && entry !== null ? entry : {}) as Partial<Record<keyof SessionLink, unknown>>;
  if (typeof l.id !== "string" || !/^[0-9a-f]{16}$/.test(l.id)) return null;
  if (typeof l.secret !== "string" || !/^[0-9a-f]{32}$/.test(l.secret)) return null;
  if (typeof l.name !== "string" || [...l.name].length > 64 || printable(l.name, 64) !== l.name) return null;
  return { id: l.id, secret: l.secret, name: l.name };
}

function address(a: unknown): boolean {
  if (typeof a !== "string" || a.length > 300 || printable(a, 1000) !== a) return false;
  try {
    const url = new URL(a);
    return (url.protocol === "ws:" || url.protocol === "wss:") && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function readCores(list: unknown): { cores: KnownCore[]; skipped: string[] } {
  const cores: KnownCore[] = [];
  const skipped: string[] = [];
  for (const entry of Array.isArray(list) ? list : []) {
    const read = readCore(entry);
    if ("problem" in read) skipped.push(`a stored core was skipped: ${read.problem}`);
    else cores.push(read);
  }
  if (list !== undefined && !Array.isArray(list)) skipped.push("the stored cores are not a list, so none were read");
  return { cores, skipped };
}

/** Why `core` cannot be kept beside `cores`. `replace` is a pairing the person asked for under that name. */
export function keepProblem(cores: KnownCore[], core: KnownCore, replace = false): string | undefined {
  const bad = readCore(core);
  if ("problem" in bad) return bad.problem;
  const same = cores.find((c) => c.name === core.name || c.key === core.key);
  if (same && !replace && (same.name !== core.name || same.key !== core.key))
    return same.key === core.key
      ? `this core is kept already, as ${same.name}`
      : `${core.name} is kept already with another key: forget it first to keep this one`;
  const twin = cores.find(
    (c) =>
      c.key !== core.key &&
      !(replace && c.name === core.name) &&
      c.key.slice(0, SHORT_KEY) === core.key.slice(0, SHORT_KEY),
  );
  if (twin)
    return `${core.name}'s key starts as ${twin.name}'s does (${core.key.slice(0, SHORT_KEY)}), and wisp tells cores apart by that. Forget ${twin.name} first to keep it.`;
  return undefined;
}

export function withKept(cores: KnownCore[], core: KnownCore, replace = false): KnownCore[] {
  const problem = keepProblem(cores, core, replace);
  if (problem) throw new Error(problem);
  return [...cores.filter((c) => c.name !== core.name && c.key !== core.key), core];
}

export type Standing = "new" | "known" | "conflict" | "local";

export function standing(cores: KnownCore[], core: IntroducedCore, localKey?: string): Standing {
  if (core.key === localKey) return "local";
  if (cores.some((c) => c.key === core.key && c.name === core.name)) return "known";
  return keepProblem(cores, keptFrom(core)) ? "conflict" : "new";
}

export function keptFrom(core: IntroducedCore): KnownCore {
  const relayed = core.relay ? [relayDeviceUrl(core.relay, fromHex(core.key)!)] : [];
  return { name: core.name, key: core.key, addresses: [...(core.addresses ?? []), ...relayed], added: Date.now() };
}

export function checkOffer(cores: unknown): { cores: IntroducedCore[] } | { problem: string } {
  return checkIntroduction(cores);
}

/** How long one request in work across cores (checking, approving, introducing) may take. */
export const ASK_MS = 8000;

export function deadline<T>(promise: Promise<T>, ms = ASK_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("no answer in time")), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

export const byOf = (by: unknown) => printable(typeof by === "string" && by.trim() ? by : "someone", 64);

/** A paired core's card for an introduction: its direct addresses, and its relay kept apart. */
export function cardOf(core: KnownCore): IntroducedCore {
  const relayed = core.addresses.find((a) => /\/c\/[0-9a-f]{64}$/.test(a));
  const direct = core.addresses.filter((a) => a !== relayed).slice(0, 4);
  return {
    name: [...core.name].slice(0, 40).join(""),
    key: core.key,
    ...(direct.length ? { addresses: direct } : {}),
    ...(relayed ? { relay: new URL(relayed).origin.replace(/^http/, "ws") } : {}),
  };
}
