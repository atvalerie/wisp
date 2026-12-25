import { nameOf } from "./cores.ts";
import { openDevices } from "./devices.ts";
import { closePanel, openPanel } from "./panel.ts";
import { type Effect, notice, type PanelRow, type State } from "./state.ts";
import { left } from "./views/devices.ts";
import type { SettingRow } from "./views/settings.ts";

/** Who an invite is for: someone else's machine, which reaches only its own sessions, or the owner's own. */
export const INVITE_ROWS: PanelRow[] = [
  { id: "own", label: "Someone else", description: "a guest, on their own computer only" },
  { id: "all", label: "My own computer", description: "uses everything here" },
];

/**
 * `/invite`: at the core's machine, asks who it is for, then a worker ticket on the devices screen,
 * copied as one line when it comes. Elsewhere a notice: the worker flag is granted only there.
 */
export function invite(state: State, effects: Effect[]) {
  if (!state.local) return notice(state, `invites are made on ${nameOf(state, state.at)}`, "warn", 6000);
  openPanel(state, "invite", effects);
}

export function makeInvite(state: State, reach: "all" | "own", effects: Effect[]) {
  closePanel(state);
  openDevices(state, effects);
  effects.push({
    kind: "device",
    request: { type: "create_ticket", worker: true, ...(reach === "all" ? { reach } : {}) },
  });
}

/** `text` in `room` cells, its middle left out when it would wrap: the whole is on the clipboard. */
export const middle = (text: string, room: number, ellipsis = "…") =>
  text.length <= room
    ? text
    : `${text.slice(0, Math.ceil((room - 1) / 2))}${ellipsis}${text.slice(text.length - Math.floor((room - 1) / 2))}`;

/** A ticket's panel: a title with its time left and one line to copy. Expired, it is one line. */
export function ticketPanel(
  state: State,
  title: string,
  line: string,
  expiresAt: number,
  copied: boolean,
): SettingRow[] {
  if (expiresAt <= state.now)
    return [
      {
        line: [
          { text: `${title.split(" ")[0]} expired`, style: { fg: "warn", bold: true } },
          { text: "   enter - new one", style: { fg: "textMute" } },
        ],
      },
    ];
  return [
    {
      line: [
        { text: title, style: { fg: "accent2", bold: true } },
        { text: `${copied ? "   copied" : ""}   ${left(expiresAt, state.now)}`, style: { fg: "textDim" } },
      ],
    },
    {
      line: [
        {
          text: middle(line, Math.max(20, state.size.width - 4), state.settings.glyphs.ellipsis),
          style: { fg: "text" },
        },
      ],
    },
  ];
}

export const inviteRows = (
  state: State,
  ticket: string,
  expiresAt: number,
  reach: "all" | "own" = "own",
  pool?: string,
): SettingRow[] =>
  ticketPanel(
    state,
    pool ? `Invite to ${pool}` : reach === "own" ? "Invite for a guest" : "Invite for your own computer",
    `wisp join ${ticket}`,
    expiresAt,
    true,
  );
