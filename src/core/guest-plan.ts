// The core's guest limits read together: the ledger, the kept readings, and the owner's rules.
import type { LimitValues, LimitWindow } from "../protocol.ts";
import { OVERRUN_MARGIN, planEstimates, standing } from "./allowance.ts";
import type { GuestAccounts } from "./guest-accounts.ts";
import { type GuestLimits, guestBlock, overrunWhy } from "./guest-limits.ts";
import type { Reading } from "./limit-history.ts";
import type { TokenUse } from "./session.ts";
import { units } from "./token-weights.ts";
import type { UsageLedger } from "./usage-ledger.ts";

export type GuestPlanDeps = {
  ledger(): UsageLedger | undefined;
  limits(): { backend: string; profile: string; windows: LimitWindow[]; at?: number }[];
  readings(profile: string, window: string): Reading[];
  guestLimits: GuestLimits;
  guestAccounts: GuestAccounts;
  /** The paired devices the owner's limits apply to now. */
  limitedDevices(): { id: string; reach: "all" | "own" }[];
  /** Where a session without a list of accounts runs. */
  defaultProfile(): string;
  now?(): number;
};

export function guestPlan(d: GuestPlanDeps) {
  const now = d.now ?? Date.now;
  const kept = (profile: string) => d.limits().find((l) => l.backend === "claude" && l.profile === profile);
  const plan = planEstimates({
    entries: () => d.ledger()?.entries ?? [],
    since: (device, profile, since) => d.ledger()?.since(device, profile, since) ?? [],
    readings: d.readings,
    kept,
    now,
  });
  /**
   * How many limited devices can use `profile`, with `device`: a guest whose list names it or who
   * runs on the default, and every limited device of full access, which may pick any account.
   */
  const sharing = (profile: string, device: string) => {
    const can = new Set([device]);
    for (const g of d.limitedDevices()) {
      const list = g.reach === "all" ? [profile] : (d.guestAccounts.forDevice(g.id) ?? [d.defaultProfile()]);
      if (list.includes(profile)) can.add(g.id);
    }
    return can.size;
  };
  const allowance = (device: string, profile: string, window: string): number | undefined => {
    const rule = d.guestLimits.ruleFor(device);
    const w = window as keyof LimitValues;
    const own = rule.allowance?.[w];
    if (own !== undefined) return own;
    const pool = rule.pool?.[w];
    return pool === undefined ? undefined : pool / sharing(profile, device);
  };
  const standingOf = (device: string, profile: string, extra = 0) =>
    standing(plan, device, profile, (w) => allowance(device, profile, w), extra);
  return {
    plan,
    allowance,
    /** Its allowance and estimate in each window of `profile`, with when each resets. */
    standing: (device: string, profile: string) => standingOf(device, profile),
    blocked: (device: string, profile: string) =>
      guestBlock({
        reserve: d.guestLimits.reserve,
        kept: kept(profile),
        standing: standingOf(device, profile),
        now: now(),
      }),
    overrun(device: string, profile: string, model: string | undefined, tokens: TokenUse) {
      const extra = units(tokens, plan.weights(model));
      return overrunWhy(standingOf(device, profile, extra), OVERRUN_MARGIN, now());
    },
  };
}
