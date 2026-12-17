// What `stats` answers, in the few words every client shows: the terminal panel, `wisp stats` and
// the web page. Who a row is was decided by the core (kb/usage-ledger.md).
import type { Result, StatsPerson, StatsTokens, StatsWindow } from "../protocol.ts";
import { windowName } from "./limits-cli.ts";

export type Stats = Omit<Extract<Result, { type: "stats" }>, "type">;

/** 1.2M, 340k, 87. */
export function count(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, "")}k`;
  if (n < 1_000_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  return `${(n / 1_000_000_000).toFixed(1).replace(/\.0$/, "")}B`;
}

/** 45s, 12m, 3h 12m. */
export function length(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  return m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 60)}h`;
}

/** "in 1.2M   out 40k   cache 30M": cache writes count as in, cache is what was read from it. */
export function tokensText(t: StatsTokens): string {
  return `in ${count(t.input)}   out ${count(t.output)}   cache ${count(t.cacheRead)}`;
}

/** One person's lifetime numbers, without the name. */
export function personNumbers(p: StatsPerson): string {
  return [
    tokensText(p.tokens),
    `peak ${count(p.peakDay)}/day`,
    `longest ${length(p.longestTurnMs)}`,
    `streak ${p.streak}d`,
    `best ${p.longestStreak}d`,
  ].join("   ");
}

/**
 * "5 hours   62% used", then for the owner what the estimate rests on: "7 spans", or "by share"
 * before the rate has enough of them.
 */
export function windowHead(w: StatsWindow): string {
  const parts = [windowName(w.name)];
  if (w.usedPercent !== undefined) parts.push(`${w.usedPercent}% used`);
  if (w.spans !== undefined) parts.push(w.spans ? `${w.spans} span${w.spans === 1 ? "" : "s"}` : "by share");
  return parts.join("   ");
}

/** A percent point of a window, by estimate: 12.4, 3, 0.6. */
export const points = (n: number) => `${Math.round(n * 10) / 10}%`;

/** "~12% of 20%": the `~` marks the estimate. Empty when there is neither. */
export function usedText(p: StatsWindow["people"][number]): string {
  const used = p.used === undefined ? "" : `~${points(p.used)}`;
  const of = p.allowance === undefined ? "" : `of ${points(p.allowance)}`;
  return [used, of].filter(Boolean).join(" ");
}

/** A person's row in a window: its estimate, then its tokens. */
export function spendNumbers(p: StatsWindow["people"][number]): string {
  const used = usedText(p);
  return used ? `${used}   ${tokensText(p.tokens)}` : tokensText(p.tokens);
}

/** The whole answer as text, for `wisp stats`. `label` names a profile. */
export function statsText(stats: Stats, label: (profile: string) => string): string {
  if (!stats.people.length) return "no turns yet\n";
  const width = Math.max(...stats.people.map((p) => p.who.length), 3);
  const lines = stats.people.map((p) => `${p.who.padEnd(width)}   ${personNumbers(p)}`);
  for (const account of stats.accounts) {
    for (const w of account.windows) {
      if (!w.people.length) continue;
      lines.push("", `${label(account.profile)}   ${windowHead(w)}`);
      for (const p of w.people) lines.push(`  ${p.who.padEnd(width)}   ${spendNumbers(p)}`);
    }
  }
  return `${lines.join("\n")}\n`;
}
