import type { LimitWindow } from "../protocol.ts";
import type { RateLimits, RateWindow } from "./codex-types.ts";

/** Window names by their length in minutes, as Claude's are named, so one meter shows both (kb/codex-limits.md). */
const NAMES: Record<number, string> = {
  300: "five_hour",
  1440: "one_day",
  10080: "seven_day",
  43200: "thirty_day",
};

/** Codex's rate limits as plan windows. `byId`: the other limits, such as one model's own, named after it. */
export function codexWindows(
  main: RateLimits | null | undefined,
  byId: Record<string, RateLimits | undefined> = {},
): LimitWindow[] {
  const out = windowsOf(main);
  for (const [id, limits] of Object.entries(byId ?? {}).slice(0, 16)) {
    if (!limits || id === main?.limitId) continue;
    const suffix = slug(limits.limitName ?? id);
    for (const w of windowsOf(limits, suffix ? `_${suffix}` : "")) {
      if (!out.some((had) => had.name === w.name)) out.push(w);
    }
  }
  return out;
}

function windowsOf(limits: RateLimits | null | undefined, suffix = ""): LimitWindow[] {
  const out: LimitWindow[] = [];
  for (const [key, w] of [
    ["primary", limits?.primary],
    ["secondary", limits?.secondary],
  ] as const) {
    if (!w || typeof w.usedPercent !== "number" || !Number.isFinite(w.usedPercent)) continue;
    out.push({
      name: `${nameOf(w, key)}${suffix}`,
      usedPercent: Math.round(Math.min(100, Math.max(0, w.usedPercent)) * 10) / 10,
      ...(w.resetsAt ? { resetsAt: w.resetsAt * 1000 } : {}),
    });
  }
  return out;
}

function nameOf(w: RateWindow, key: string): string {
  const minutes = w.windowDurationMins;
  if (!minutes) return key;
  // Codex reports a window a minute short or long of its name at times.
  const near = Object.keys(NAMES).find((m) => Math.abs(minutes - Number(m)) <= Number(m) * 0.02);
  return near ? NAMES[Number(near)]! : `${Math.round(minutes / 60)}_hour`;
}

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 24);
