import { readFileSync } from "node:fs";
import { join } from "node:path";
import { replaceFile } from "../durable.ts";
import type { LimitWindow } from "../protocol.ts";

/** `at`: when the windows were learned, in ms. Absent in a file from before it was kept. */
export type KeptLimits = { backend: string; profile: string; windows: LimitWindow[]; at?: number };
/** A list equal to the kept one is written and sent again only when it is this much newer. */
const RESTAMP_MS = 60_000;

const key = (backend: string, profile: string) => JSON.stringify([backend, profile]);

/**
 * The latest plan limits per backend and profile, kept in `<data>/limits.json` so a restarted
 * core shows them before the first turn. A window whose reset time has passed is left out.
 */
export function limitsStore(data: string, now: () => number = Date.now) {
  const path = join(data, "limits.json");
  const kept = new Map<string, KeptLimits>();
  try {
    for (const entry of JSON.parse(readFileSync(path, "utf8")) as unknown[]) {
      const e = entry as Partial<KeptLimits>;
      if (typeof e?.backend !== "string" || typeof e.profile !== "string" || !Array.isArray(e.windows)) continue;
      const windows = e.windows.filter((w) => {
        if (!w || typeof w.name !== "string" || typeof w.usedPercent !== "number") return false;
        return w.resetsAt === undefined || (typeof w.resetsAt === "number" && w.resetsAt > now());
      });
      const at = typeof e.at === "number" && Number.isFinite(e.at) ? { at: e.at } : {};
      if (windows.length) {
        kept.set(key(e.backend, e.profile), { backend: e.backend, profile: e.profile, windows, ...at });
      }
    }
  } catch {
    // No file yet, or one that cannot be read: nothing is known.
  }
  return {
    all: () => [...kept.values()],
    get: (backend: string, profile: string) => kept.get(key(backend, profile)),
    /** Takes a new list learned `at`. False when nothing is to be written or broadcast. */
    set(backend: string, profile: string, windows: LimitWindow[], at = now()): boolean {
      const k = key(backend, profile);
      const before = kept.get(k);
      const same = JSON.stringify(before?.windows) === JSON.stringify(windows);
      if (same && before?.at !== undefined && at - before.at < RESTAMP_MS) return false;
      // A profile the config gave to another agent: the old one's limits are not its own.
      for (const [other, e] of kept) if (e.profile === profile && e.backend !== backend) kept.delete(other);
      kept.set(k, { backend, profile, windows, at });
      try {
        replaceFile(path, JSON.stringify([...kept.values()]));
      } catch {
        // The limits are still shown from memory. Losing them at a restart is not worth a failed turn.
      }
      return true;
    },
  };
}
