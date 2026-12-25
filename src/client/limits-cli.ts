import type { CoreInfo, CoreMessage, LimitWindow, Profile, RequestBody } from "../protocol.ts";
import { hideEmails } from "../wire/text.ts";
import { profileLabel } from "./accounts.ts";

/** What `wisp limits --json` prints: stable for scripts. Times in ms, null when not known. */
export type LimitsJson = {
  profiles: {
    id: string;
    label: string;
    at: number | null;
    windows: { name: string; used: number; resetsAt: number | null }[];
  }[];
};

export type LimitsConnection = {
  request(body: RequestBody): Promise<unknown>;
  status: AsyncIterable<CoreMessage>;
};

const WINDOW_NAMES: Record<string, string> = {
  five_hour: "5 hours",
  seven_day: "7 days",
  thirty_day: "30 days",
  pass: "Nexus pass",
  seven_day_opus: "7 days Opus",
  seven_day_sonnet: "7 days Sonnet",
};
export const REFRESH_WAIT_MS = 12_000;

export function windowName(name: string): string {
  const known = WINDOW_NAMES[name];
  if (known) return known;
  if (name.startsWith("seven_day_")) return `7 days ${name.slice(10)}`;
  return name;
}

/** Labels are never an email, whatever the owner allowed elsewhere. */
export function limitsJson(info: CoreInfo): LimitsJson {
  const kept = new Map((info.limits ?? []).map((l) => [l.profile, l]));
  const profiles: Profile[] = info.profiles;
  return {
    profiles: profiles.map((p) => {
      const k = kept.get(p.id);
      return {
        id: p.id,
        label: hideEmails(profileLabel(profiles, p.id)),
        at: k?.at ?? null,
        windows: (k?.windows ?? []).map((w: LimitWindow) => ({
          name: w.name,
          used: w.usedPercent,
          resetsAt: w.resetsAt ?? null,
        })),
      };
    }),
  };
}

export function limitsText(view: LimitsJson, now: number): string {
  const lines: string[] = [];
  for (const p of view.profiles) {
    const age = p.at === null ? "" : `   as of ${span(now - p.at)} ago`;
    if (!p.windows.length) lines.push(`${p.label}   no limits known yet`);
    for (const w of p.windows) {
      const resets = w.resetsAt === null ? "" : `   resets in ${span(w.resetsAt - now)}`;
      lines.push(`${p.label}   ${windowName(w.name)}   ${w.used}% used${resets}${age}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

/** "40 s", "12 min", "3 h 5 min", "2 d 4 h". */
export function span(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
  return h % 24 ? `${Math.floor(h / 24)} d ${h % 24} h` : `${Math.floor(h / 24)} d`;
}

/** With `refresh`, waits until every available profile's limits are newer than the ask, or `waitMs`. */
export async function limitsCommand(
  conn: LimitsConnection,
  options: { json: boolean; refresh: boolean; waitMs?: number; now?: () => number },
): Promise<string> {
  const now = options.now ?? Date.now;
  if (options.refresh) {
    const asked = now();
    const before = (await conn.request({ type: "core_info" })) as CoreInfo;
    const waiting = new Set(before.profiles.filter((p) => p.available).map((p) => p.id));
    await conn.request({ type: "refresh_limits" });
    await waitFor(
      conn.status,
      (m) => {
        if (m.type === "limits" && (m.at ?? 0) >= asked) waiting.delete(m.profile);
        return waiting.size === 0;
      },
      options.waitMs ?? REFRESH_WAIT_MS,
    );
  }
  const view = limitsJson((await conn.request({ type: "core_info" })) as CoreInfo);
  return options.json ? `${JSON.stringify(view)}\n` : limitsText(view, now());
}

async function waitFor(
  status: AsyncIterable<CoreMessage>,
  done: (m: CoreMessage) => boolean,
  ms: number,
): Promise<void> {
  const it = status[Symbol.asyncIterator]();
  const end = Date.now() + ms;
  while (Date.now() < end) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((r) => {
      timer = setTimeout(() => r("late"), end - Date.now());
    });
    const next = await Promise.race([it.next(), late]);
    clearTimeout(timer);
    if (next === "late" || next.done || done(next.value)) return;
  }
}
