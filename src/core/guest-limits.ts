import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { replaceFile } from "../durable.ts";
import type { GuestLimitsList, GuestRule, LimitValues, LimitWindow } from "../protocol.ts";
import type { AgentChoice } from "./driver.ts";
import { type TurnChoice, WispError } from "./session.ts";
import { WINDOWS } from "./usage-stats.ts";

/** Effort levels from least to most. A level not listed is above every cap. */
export const EFFORT_ORDER = ["low", "medium", "high", "xhigh", "max"];
/** A used percent older than this does not hold a guest back: it may be from before a refresh. */
export const RESERVE_FRESH_MS = 60 * 60_000;
const MODELS_MAX = 32;
const DEVICE = /^[0-9a-f]{24}$/;

const finite = (v: unknown, max: number): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= max;

function values(raw: unknown, max: number, what: string): LimitValues {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object") throw new WispError("bad_request", `${what} must be per window`);
  const out: LimitValues = {};
  for (const [name, v] of Object.entries(raw)) {
    if (!(name in WINDOWS)) throw new WispError("bad_request", `no window ${name.slice(0, 20)}`);
    if (v === undefined || v === null) continue;
    if (!finite(v, max)) throw new WispError("bad_request", `${what} must be 0 to ${max}`);
    out[name as keyof LimitValues] = v;
  }
  return out;
}

const empty = (v: object) => Object.keys(v).length === 0;

/**
 * Checks a rule as a client sent it: `pool` in the general one, `allowance` in a device's. Throws
 * `bad_request`. Keys it does not know, such as a dollar `budget` from before, are dropped.
 */
export function checkRule(raw: unknown, kind: "general" | "device"): GuestRule {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object") throw new WispError("bad_request", "rule must be an object");
  const r = raw as Record<string, unknown>;
  const rule: GuestRule = {};
  const other = kind === "general" ? "allowance" : "pool";
  if (r[other] !== undefined) {
    throw new WispError(
      "bad_request",
      kind === "general" ? "an allowance is one guest's" : "a pool is for every guest",
    );
  }
  const key = kind === "general" ? "pool" : "allowance";
  const share = values(r[key], 100, kind === "general" ? "a pool" : "an allowance");
  if (!empty(share)) rule[key] = share;
  if (r.models !== undefined) {
    const ok = Array.isArray(r.models) && r.models.every((m) => typeof m === "string" && m !== "" && m.length <= 100);
    if (!ok || (r.models as string[]).length > MODELS_MAX)
      throw new WispError("bad_request", "models must list model ids");
    if ((r.models as string[]).length) rule.models = [...new Set(r.models as string[])];
  }
  if (r.effort !== undefined) {
    if (typeof r.effort !== "string" || !EFFORT_ORDER.includes(r.effort)) {
      throw new WispError("bad_request", `effort must be one of ${EFFORT_ORDER.join(", ")}`);
    }
    rule.effort = r.effort;
  }
  if (r.sessions !== undefined) {
    if (!Number.isInteger(r.sessions) || (r.sessions as number) < 1 || (r.sessions as number) > 100) {
      throw new WispError("bad_request", "sessions must be 1 to 100");
    }
    rule.sessions = r.sessions as number;
  }
  return rule;
}

function read(path: string): GuestLimitsList {
  if (!existsSync(path)) return { devices: {} };
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    const devices: Record<string, GuestRule> = {};
    for (const [id, rule] of Object.entries((parsed.devices as object) ?? {})) {
      const kept = checkRule(rule, "device");
      if (DEVICE.test(id) && !empty(kept)) devices[id] = kept;
    }
    const reserve = values(parsed.reserve, 100, "a reserve");
    const general = checkRule(parsed.general, "general");
    return { ...(empty(reserve) ? {} : { reserve }), ...(empty(general) ? {} : { general }), devices };
  } catch {
    // A file edited by hand into nonsense limits no one rather than stop the core.
    return { devices: {} };
  }
}

/**
 * The owner's limits for guests and limited devices, in `guest-limits.json` in the data folder beside
 * `guest-accounts.json`: a reserve for every guest, and rules for every guest or one device.
 */
export class GuestLimits {
  private readonly path: string;
  private kept: GuestLimitsList;

  constructor(data: string) {
    this.path = join(data, "guest-limits.json");
    this.kept = read(this.path);
  }

  list(): GuestLimitsList {
    return structuredClone(this.kept);
  }

  get reserve(): LimitValues {
    return { ...this.kept.reserve };
  }

  /** A device's rule: each part its own, else the one for every guest. */
  ruleFor(device: string): GuestRule {
    return { ...this.kept.general, ...this.kept.devices[device] };
  }

  set(r: { reserve?: unknown; device?: unknown; rule?: unknown }): void {
    if (r.device !== undefined && (typeof r.device !== "string" || !DEVICE.test(r.device))) {
      throw new WispError("bad_request", "device must be a device id");
    }
    if (r.reserve === undefined && r.rule === undefined) {
      throw new WispError("bad_request", "set_guest_limits needs a reserve or a rule");
    }
    const next = structuredClone(this.kept);
    if (r.reserve !== undefined) {
      const reserve = values(r.reserve, 100, "a reserve");
      if (empty(reserve)) delete next.reserve;
      else next.reserve = reserve;
    }
    if (r.rule !== undefined) {
      const rule = checkRule(r.rule, r.device === undefined ? "general" : "device");
      if (r.device === undefined) {
        if (empty(rule)) delete next.general;
        else next.general = rule;
      } else if (empty(rule)) {
        delete next.devices[r.device as string];
      } else {
        next.devices[r.device as string] = rule;
      }
    }
    replaceFile(this.path, `${JSON.stringify(next, null, 1)}\n`);
    this.kept = next;
  }
}

/** "14:00" today in the core's local time, else "Mon 14:00". */
export function clock(at: number, now: number): string {
  const d = new Date(at);
  const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (d.toDateString() === new Date(now).toDateString()) return time;
  return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()]} ${time}`;
}

const WORDS: Record<string, { allowance: string; reserve: string }> = {
  five_hour: { allowance: "allowance used", reserve: "reserve reached" },
  seven_day: { allowance: "weekly allowance used", reserve: "weekly reserve reached" },
};

/** Where a guest stands in one window: its allowance and estimate in percent points (allowance.ts). */
export type Standing = { name: string; allowance: number; used: number; resetsAt?: number };

export type BlockInput = {
  reserve: LimitValues;
  /** The account's kept windows and when they were learned. */
  kept: { windows: LimitWindow[]; at?: number } | undefined;
  standing: Standing[];
  now: number;
};

const resets = (words: string, at: number | undefined, now: number) =>
  at === undefined ? words : `${words}, resets ${clock(at, now)}`;

/**
 * Why a guest may not start a turn on an account now, with when that ends, or undefined. The
 * reserve reads the account's kept percent, and only one fresh and inside its window. An
 * allowance reads the guest's estimated percent in each window.
 */
export function guestBlock(input: BlockInput): string | undefined {
  const { now, kept } = input;
  const fresh = kept?.at !== undefined && now - kept.at < RESERVE_FRESH_MS;
  for (const name of Object.keys(WINDOWS)) {
    const limit = input.reserve[name as keyof LimitValues];
    const w = kept?.windows.find((x) => x.name === name);
    if (limit === undefined || !fresh || !w || w.resetsAt === undefined || w.resetsAt <= now) continue;
    if (w.usedPercent >= limit) return resets(WORDS[name]!.reserve, w.resetsAt, now);
  }
  const over = input.standing.find((s) => s.used >= s.allowance);
  return over && resets(WORDS[over.name]!.allowance, over.resetsAt, now);
}

/** Why a running turn is to stop: its estimate past the allowance by more than `margin` of it. */
export function overrunWhy(standing: Standing[], margin: number, now: number): string | undefined {
  const over = standing.find((s) => s.used > s.allowance * (1 + margin));
  return over && resets(WORDS[over.name]!.allowance, over.resetsAt, now);
}

export const effortWithin = (effort: string | null | undefined, cap: string) => {
  const at = EFFORT_ORDER.indexOf(effort ?? "");
  return at !== -1 && at <= EFFORT_ORDER.indexOf(cap);
};

/** Why a limited device may not make this choice, or undefined. Ultracode goes with a cap on effort. */
export function capRefusal(rule: GuestRule, change: AgentChoice): string | undefined {
  if (change.model !== undefined && rule.models && !rule.models.includes(change.model)) {
    return `${change.model.slice(0, 40)} is outside your limits`;
  }
  if (change.effort !== undefined && rule.effort && !effortWithin(change.effort, rule.effort)) {
    return `effort above ${rule.effort} is outside your limits`;
  }
  if (change.ultracode === true && rule.effort) return "ultracode is outside your limits";
  if (change.subagentModel && rule.models && !rule.models.includes(change.subagentModel)) {
    return `${change.subagentModel.slice(0, 40)} is outside your limits`;
  }
  return undefined;
}

/** Why a limited device's turn may not run with what its session has now, or beside `running` others. */
export function turnRefusal(rule: GuestRule, now: TurnChoice, running: number): string | undefined {
  if (rule.models && now.model && !rule.models.includes(now.model)) {
    return `${now.model.slice(0, 40)} is outside your limits: /model`;
  }
  if (rule.effort && !effortWithin(now.effort, rule.effort))
    return `effort above ${rule.effort} is outside your limits: /effort`;
  if (rule.effort && now.ultracode) return "ultracode is outside your limits";
  if (rule.models && now.subagentModel && !rule.models.includes(now.subagentModel)) {
    return `subagents on ${now.subagentModel.slice(0, 40)} are outside your limits`;
  }
  if (rule.sessions !== undefined && running >= rule.sessions) {
    return rule.sessions === 1 ? "one session at a time" : `${rule.sessions} sessions at a time`;
  }
  return undefined;
}

/** A limited device's new session: a model and effort inside its caps when the defaults are not. */
export function cappedChoice(rule: GuestRule, like: AgentChoice, defaults: AgentChoice): AgentChoice {
  const out: AgentChoice = { ...like };
  const model = like.model || defaults.model;
  if (rule.models && !(model && rule.models.includes(model))) out.model = rule.models[0]!;
  else if (like.model && rule.models && !rule.models.includes(like.model)) delete out.model;
  const effort = like.effort ?? defaults.effort;
  if (rule.effort && !effortWithin(effort, rule.effort)) out.effort = rule.effort;
  if (rule.effort) delete out.ultracode;
  return out;
}
