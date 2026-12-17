import { profileLabel } from "../../client/accounts.ts";
import type { Line } from "../grid.ts";
import { openAgent, type State } from "../state.ts";
import { width as textWidth, truncate } from "../text.ts";
import { limitGroups, limitWindows, reserveGroups, standingGroups } from "./status.ts";

/** A row pinned under the sidebar's list. `target`: what a click on it opens. */
export type FootRow = { line: Line; target?: "usage" | "settings" };

/** The list keeps this many rows before the pinned rows give way: usage first, then settings. */
export const LIST_MIN = 5;

/** The status segments the sidebar takes over when it shows the usage. */
export const USAGE_SEGMENTS = ["profile", "account", "limits"] as const;

/** The account the shown session uses, or the default one, and its limit windows, one per row. */
function usageRows(state: State, width: number): FootRow[] {
  const agent = openAgent(state);
  const id = agent?.profile ?? "default";
  const rows: FootRow[] = [];
  if (state.profiles.length) {
    const account = state.profiles.find((p) => p.id === id)?.account;
    const label = truncate(profileLabel(state.profiles, id), width, state.settings.glyphs.ellipsis);
    const line: Line = [{ text: label, style: { fg: "info" } }];
    const used = textWidth(line[0]!.text);
    if (account?.plan && used + 2 < width) {
      line.push({
        text: `  ${truncate(account.plan, width - used - 2, state.settings.glyphs.ellipsis)}`,
        style: { fg: "textMute" },
      });
    }
    rows.push({ line, target: "usage" });
  }
  for (const group of limitGroups(state, limitWindows(state, agent), width)) {
    rows.push({ line: group, target: "usage" });
  }
  // A limited device's own allowance, under the account's windows (kb/guest-limits.md).
  const mine = state.standing[id] ?? [];
  for (const group of [...standingGroups(state, mine, width), ...reserveGroups(limitWindows(state, agent), mine)]) {
    rows.push({ line: group, target: "usage" });
  }
  return rows;
}

function settingsRow(state: State, width: number): FootRow {
  const key = state.settings.keys.settings[0] ?? "";
  const gap = Math.max(1, width - 8 - textWidth(key));
  return {
    line: [
      { text: "settings", style: { fg: "textDim" } },
      { text: " ".repeat(gap) },
      { text: key, style: { fg: "textMute" } },
    ],
    target: "settings",
  };
}

/**
 * The rows pinned at the bottom of a sidebar `height` rows tall, a rule first. A short sidebar keeps
 * its list: the usage goes first, then the rule, then the settings row.
 */
export function sidebarFoot(state: State, width: number, height: number): FootRow[] {
  const rule: FootRow = { line: [{ text: state.settings.glyphs.rule.repeat(width), style: { fg: "border" } }] };
  const usage = usageRows(state, width);
  const settings = settingsRow(state, width);
  if (height - usage.length - 2 >= LIST_MIN) return [rule, ...usage, settings];
  if (height - 2 >= LIST_MIN) return [rule, settings];
  if (height - 1 >= LIST_MIN) return [settings];
  return [];
}

/** Whether the sidebar shows the account's usage now, so the bar under the prompt leaves it out. */
export const usageShown = (state: State, width: number, height: number) =>
  sidebarFoot(state, width, height).some((r) => r.target === "usage");
