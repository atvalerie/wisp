import type { Grid, Line } from "../grid.ts";
import { parseChord } from "../keys.ts";
import { offerRows } from "../offer.ts";
import type { State } from "../state.ts";
import { truncate } from "../text.ts";
import { deviceRows, devicesTop } from "./devices.ts";
import { type SettingRow, settingsRows, settingsTop } from "./settings.ts";
import { screenAlert } from "./status.ts";

type Pane = { x: number; y: number; width: number; height: number };

/** A screen that takes the transcript's place: settings, devices and the ticket, or the keys. */
export const onScreen = (state: State) =>
  !!(state.offers?.length || state.settingsView || state.devicesView || state.joinView || state.help);

/** Rows the footer takes: the key hints, and a notice or an unhealthy connection above them. */
export const footerRows = (state: State) => 1 + (screenAlert(state).length ? 1 : 0);

/** The selected row's keys and how to leave, for the bottom line. */
function hints(state: State, scrolls: boolean): string {
  const { keys } = state.settings;
  const scroll = `${keys.up[0] ?? ""}/${keys.down[0] ?? ""} - scroll`;
  if (state.help) return `${scroll}   any other key - back`;
  if (state.offers?.length) {
    if (state.offers[0]!.cores.some((c) => c.standing === "new")) return "y - keep and connect   n - decline";
    return "any key - close";
  }
  const introduce = state.devicesView?.introduce;
  if (introduce) {
    const id = `intro.${introduce.rows[introduce.selected]?.key}`;
    const hint = deviceRows(state).find((r) => r.id === id)?.hint;
    return hint ?? (introduce.result ? "enter/escape - back" : "escape - back");
  }
  const accounts = state.devicesView?.accounts;
  if (accounts) return deviceRows(state).find((r) => r.id === `account.${accounts.selected}`)?.hint ?? "escape - back";
  const limits = state.devicesView?.limits;
  if (limits && !limits.editor) {
    return deviceRows(state).find((r) => r.id === `limit.${limits.selected}`)?.hint ?? "escape - back";
  }
  const leave = "escape - back";
  if (state.devicesView?.ticket) {
    const copy = state.devicesView.ticket.expiresAt > state.now && "enter - copy";
    return [copy, scrolls && scroll, leave].filter(Boolean).join("   ");
  }
  const view = state.settingsView ?? state.devicesView;
  if (!view) return leave;
  if (view.confirm) return "y - confirm   any other key - keep";
  const rows: SettingRow[] = state.settingsView ? settingsRows(state) : deviceRows(state);
  const row = rows.find((r) => r.id !== undefined && r.id === view.selected);
  if (view.input) return row?.hint ?? "enter - keep   escape - drop";
  let what = row?.hint ?? (row?.act ? "enter - choose" : "");
  if (row?.about) what = "enter - copy";
  return [what, leave].filter(Boolean).join("   ");
}

/** Whether rows are hidden above or below the pane, for a mark that says so. */
function hidden(state: State, pane: Pane): { above: boolean; below: boolean } {
  const of = (rows: number, top: number) => ({ above: top > 0, below: top + pane.height < rows });
  if (state.offers?.length) return of(offerRows(state).length, 0);
  if (state.settingsView) {
    const rows = settingsRows(state);
    return of(rows.length, settingsTop(state, rows, pane.height));
  }
  if (state.devicesView) {
    const rows = deviceRows(state);
    return of(rows.length, devicesTop(state, rows, pane.height));
  }
  return { above: false, below: false };
}

/**
 * The hints as spans, each `key - words` clickable as that key. Several keys (`up/down`) and words
 * for any key are not.
 */
export function hintLine(text: string): Line {
  const line: Line = [];
  text.split(/( {3})/).forEach((part) => {
    const named = /^(\S+) - /.exec(part)?.[1];
    const chord = named && !named.includes("/") ? parseChord(named) : undefined;
    line.push({ text: part, style: { fg: "textMute" }, ...(chord ? { click: chord } : {}) });
  });
  return line;
}

/** The row the screen's keys are on, their line, and the mark that says rows are hidden. */
export function footerKeys(state: State, pane: Pane): { y: number; line: Line; mark: string } {
  const { glyphs } = state.settings;
  const alert = screenAlert(state);
  const { above, below } = hidden(state, pane);
  let mark = "";
  if (above && below) mark = `${glyphs.moreAbove}${glyphs.newBelow} more`;
  else if (above) mark = `${glyphs.moreAbove} more`;
  else if (below) mark = `${glyphs.newBelow} more`;
  const room = pane.width - (mark ? Bun.stringWidth(mark) + 3 : 0);
  const text = truncate(hints(state, above || below), Math.max(0, room), glyphs.ellipsis);
  return { y: pane.y + pane.height + (alert.length ? 1 : 0), line: hintLine(text), mark };
}

/** The footer under a screen: one dim line of keys, a mark when rows are hidden, a notice above. */
export function drawFooter(state: State, grid: Grid, pane: Pane) {
  const alert = screenAlert(state);
  if (alert.length) grid.line(pane.x, pane.y + pane.height, alert, pane.x + pane.width);
  const { y, line, mark } = footerKeys(state, pane);
  grid.line(pane.x, y, line, pane.x + pane.width);
  if (mark) grid.put(pane.x + pane.width - Bun.stringWidth(mark), y, mark, { fg: "accent", bold: true });
}
