// `/stats`: who used how much of the accounts, as the core lets this device see it (kb/usage-ledger.md).
import { profileLabel } from "../client/accounts.ts";
import type { Connection } from "../client/connection.ts";
import { windowName } from "../client/limits-cli.ts";
import { personNumbers, points, type Stats, tokensText, usedText, windowHead } from "../client/stats.ts";
import type { Profile, StandingWindow } from "../protocol.ts";
import { openDevices } from "./devices.ts";
import { startLimits } from "./guest-limits.ts";
import { openPanel } from "./panel.ts";
import { type Effect, notice, type State } from "./state.ts";
import type { PanelRow } from "./types.ts";
import { resetTime } from "./views/parts.ts";

export function openStats(state: State, effects: Effect[]) {
  openPanel(state, "stats", effects);
  effects.push({ kind: "stats" });
}

/** A limited device's own allowance first, then people, then each account's windows. */
export function statsRows(
  stats: Stats,
  profiles: Profile[],
  standing: Record<string, StandingWindow[]> = {},
  now = Date.now(),
): PanelRow[] {
  const held = Object.entries(standing).filter(([, windows]) => windows.length);
  const rows: PanelRow[] = [
    ...held.flatMap(([profile, windows]) => [
      {
        id: `yours ${profile}`,
        label: held.length > 1 ? `${profileLabel(profiles, profile)}   your allowance` : "your allowance",
        heading: true,
      },
      ...windows.map((w) => ({
        id: `yours ${profile} ${w.name}`,
        label: windowName(w.name),
        description: `~${points(w.used)} of ${points(w.allowance)}`,
        ...(w.resetsAt !== undefined ? { tags: [`resets ${resetTime(w.resetsAt, now)}`] } : {}),
      })),
    ]),
    ...stats.people.map((p, i) => ({
      id: `p${i}`,
      label: p.who,
      description: personNumbers(p),
      ...(p.you ? { current: true } : {}),
      ...(p.device ? { device: p.device } : {}),
    })),
  ];
  for (const account of stats.accounts) {
    for (const w of account.windows) {
      if (!w.people.length) continue;
      const head = `${profileLabel(profiles, account.profile)}   ${windowHead(w)}`;
      rows.push({ id: `${account.profile} ${w.name}`, label: head, heading: true });
      w.people.forEach((p, i) => {
        const used = usedText(p);
        rows.push({
          id: `${account.profile} ${w.name} ${i}`,
          label: p.who,
          description: tokensText(p.tokens),
          ...(used ? { tags: [used] } : {}),
          ...(p.you ? { current: true } : {}),
        });
      });
    }
  }
  return rows;
}

/** From a person's row at the core's machine, that device's limits on the devices screen. */
export function statsLimits(state: State, row: PanelRow | undefined, effects: Effect[]): boolean {
  if (!state.local || !row?.device) return false;
  openDevices(state, effects);
  state.devicesView!.selected = `device.${row.device}`;
  startLimits(state, { id: row.device, name: row.label });
  return true;
}

export async function statsRequest(state: State, c: Connection, changed: () => void) {
  try {
    const { type: _, ...stats } = await c.request({ type: "stats" });
    if (state.panel?.kind === "stats") {
      state.panel.rows = statsRows(stats, state.profiles, state.standing, state.now);
    }
  } catch (error) {
    if (state.panel?.kind === "stats") state.panel.rows = [];
    notice(state, (error as Error).message, "warn", 6000);
  }
  changed();
}
