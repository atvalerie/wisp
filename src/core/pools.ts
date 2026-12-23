import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { replaceFile } from "../durable.ts";
import type { LimitValues, Pool } from "../protocol.ts";
import { cleanName } from "../wire/text.ts";
import { LIST_MAX } from "./guest-accounts.ts";
import { WispError } from "./session.ts";

/** The most pools a core keeps, and the most devices in one. */
export const POOLS_MAX = 32;
export const MEMBERS_MAX = 32;

const DEVICE = /^[0-9a-f]{24}$/;
const ID = /^[0-9a-f]{8}$/;
const WINDOW_NAMES = ["five_hour", "seven_day"];

const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((v) => typeof v === "string");

function share(raw: unknown): LimitValues | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object") throw new WispError("bad_request", "share must be per window");
  const out: LimitValues = {};
  for (const [name, v] of Object.entries(raw)) {
    if (!WINDOW_NAMES.includes(name)) throw new WispError("bad_request", `no window ${name.slice(0, 20)}`);
    if (v === undefined || v === null) continue;
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 100) {
      throw new WispError("bad_request", "a share must be 0 to 100");
    }
    out[name as keyof LimitValues] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

/** A pool as a client sent it or the file holds it, checked. Throws `bad_request`. */
function checked(raw: Record<string, unknown>, id: string, known: string[]): Pool {
  const name = cleanName(raw.name);
  if (!name) throw new WispError("bad_request", "a pool needs a name");
  const members = raw.members ?? [];
  if (!strings(members) || !members.every((m) => DEVICE.test(m))) {
    throw new WispError("bad_request", "members must list device ids");
  }
  if (members.length > MEMBERS_MAX) throw new WispError("bad_request", `a pool holds at most ${MEMBERS_MAX} devices`);
  const profiles = raw.profiles ?? [];
  if (!strings(profiles)) throw new WispError("bad_request", "profiles must list profile names");
  if (profiles.length > LIST_MAX) throw new WispError("bad_request", `a pool names at most ${LIST_MAX} profiles`);
  if (new Set(profiles).size !== profiles.length) throw new WispError("bad_request", "a profile is named twice");
  const unknown = profiles.find((p) => !known.includes(p));
  if (unknown !== undefined) throw new WispError("bad_request", `no profile ${unknown.slice(0, 40)}`);
  const split = share(raw.share);
  return {
    id,
    name,
    members: [...new Set(members)],
    ...(profiles.length ? { profiles } : {}),
    ...(split ? { share: split } : {}),
  };
}

function read(path: string): Pool[] {
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { pools?: unknown };
    const out: Pool[] = [];
    for (const raw of Array.isArray(parsed.pools) ? parsed.pools : []) {
      if (!raw || typeof raw !== "object" || typeof raw.id !== "string" || !ID.test(raw.id)) continue;
      try {
        // A profile since removed from the config stays: the session moves on at its next turn.
        out.push(checked(raw, raw.id, strings(raw.profiles) ? raw.profiles : []));
      } catch {
        // One bad pool is dropped, not the rest.
      }
    }
    return out.slice(0, POOLS_MAX);
  } catch {
    return [];
  }
}

/**
 * Groups of guest devices, in `pools.json` in the data folder. A member opens the pool's sessions,
 * and runs on the pool's accounts within its share (kb/pools.md).
 */
export class Pools {
  private readonly path: string;
  private kept: Pool[];

  constructor(data: string) {
    this.path = join(data, "pools.json");
    this.kept = read(this.path);
  }

  list(): Pool[] {
    return structuredClone(this.kept);
  }

  get(id: string | undefined): Pool | undefined {
    return id === undefined ? undefined : this.kept.find((p) => p.id === id);
  }

  /** The pools `device` is in. */
  of(device: string): Pool[] {
    return this.kept.filter((p) => p.members.includes(device));
  }

  isMember(pool: string | undefined, device: string): boolean {
    return !!this.get(pool)?.members.includes(device);
  }

  /**
   * Creates a pool without `pool`, else replaces that one's fields that are given. `known`: the
   * profiles the config names now. Returns the pool as kept.
   */
  set(r: { pool?: unknown; name?: unknown; members?: unknown; profiles?: unknown; share?: unknown }, known: string[]) {
    const before = r.pool === undefined ? undefined : this.get(String(r.pool));
    if (r.pool !== undefined && !before) throw new WispError("bad_request", "no such pool");
    if (!before && this.kept.length >= POOLS_MAX) throw new WispError("bad_request", `at most ${POOLS_MAX} pools`);
    const merged = { ...before, ...Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined)) };
    const pool = checked(merged, before?.id ?? newId(this.kept), known);
    this.kept = before ? this.kept.map((p) => (p.id === pool.id ? pool : p)) : [...this.kept, pool];
    this.write();
    return structuredClone(pool);
  }

  remove(id: unknown): Pool {
    const pool = typeof id === "string" ? this.get(id) : undefined;
    if (!pool) throw new WispError("bad_request", "no such pool");
    this.kept = this.kept.filter((p) => p.id !== pool.id);
    this.write();
    return pool;
  }

  /** A revoked device leaves every pool. True when one changed. */
  forget(device: string): boolean {
    if (!this.kept.some((p) => p.members.includes(device))) return false;
    this.kept = this.kept.map((p) => ({ ...p, members: p.members.filter((m) => m !== device) }));
    this.write();
    return true;
  }

  private write() {
    replaceFile(this.path, `${JSON.stringify({ pools: this.kept }, null, 1)}\n`);
  }
}

/**
 * The accounts a guest's own sessions run on: its own list then its pools' accounts, else the
 * pools' accounts, else the list for every guest.
 */
export function guestList(own: string[] | undefined, general: string[] | undefined, pools: Pool[]) {
  const pooled = pools.flatMap((p) => p.profiles ?? []);
  if (own) return [...new Set([...own, ...pooled])];
  if (pooled.length) return [...new Set(pooled)];
  return general && [...general];
}

/** A device's allowance from its pools in one window of `profile`: each pool's share split among its members. */
export function poolAllowance(pools: Pool[], profile: string, window: string): number | undefined {
  let sum: number | undefined;
  for (const pool of pools) {
    const share = pool.share?.[window as keyof LimitValues];
    if (share === undefined || !pool.profiles?.includes(profile) || !pool.members.length) continue;
    sum = (sum ?? 0) + share / pool.members.length;
  }
  return sum;
}

function newId(taken: Pool[]): string {
  while (true) {
    const id = crypto.randomUUID().replaceAll("-", "").slice(0, 8);
    if (!taken.some((p) => p.id === id)) return id;
  }
}
