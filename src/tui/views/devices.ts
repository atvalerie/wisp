import { groupCode } from "../../client/channel.ts";
import type { Device, PendingDevice } from "../../protocol.ts";
import { decodeTicket, encodeTicket } from "../../wire/pairing.ts";
import { whose } from "../cores.ts";
import type { Editor } from "../editor.ts";
import type { Grid, Line } from "../grid.ts";
import { accountsLine, accountsRows } from "../guest-accounts.ts";
import { limitsRows, limitsSummary } from "../guest-limits.ts";
import { introduceRows } from "../introduce.ts";
import { inviteRows, ticketPanel } from "../invite.ts";
import { pairingRows } from "../pairings.ts";
import { poolPageRows, poolRows, poolSelected } from "../pools.ts";
import type { State } from "../state.ts";
import { width } from "../text.ts";
import { qrLines } from "./qr.ts";
import { drawRows, LABEL, type SettingRow } from "./settings.ts";

const heading = (text: string): SettingRow => ({ line: [{ text, style: { fg: "accent2", bold: true } }] });
const blank = (): SettingRow => ({ line: [] });

/** "3 min ago", "2 h ago", or the date for anything older than a day. */
export function ago(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(at).toISOString().slice(0, 10);
}

/** Minutes and seconds left, as `4:07`. */
export function left(until: number, now: number): string {
  const s = Math.max(0, Math.ceil((until - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** The devices screen: this device's computers, then the devices that can reach this one when it may manage them. */
export function deviceRows(state: State): SettingRow[] {
  const view = state.devicesView!;
  if (view.ticket) return ticketRows(state);
  if (view.introduce) return introduceRows(state, view.introduce);
  if (view.accounts) return accountsRows(state, view.accounts);
  if (view.limits) return limitsRows(state, view.limits);
  if (view.pool) return poolPageRows(state, view.pool);
  const mine = pairingRows(state);
  if (view.unmanaged || (!view.devices && !view.error && !state.local && mine.length)) {
    if (mine.length) return mine;
    return [heading("Devices"), { line: [{ text: "  nothing to show here", style: { fg: "textMute" } }] }];
  }
  if (!mine.length) return reachRows(state, true);
  return [...mine, blank(), ...reachRows(state, false)];
}

/** The devices that can reach this computer, as the computer lists them to a client that may manage them. */
function reachRows(state: State, withJoin: boolean): SettingRow[] {
  const view = state.devicesView!;
  const rows: SettingRow[] = [heading(whose(state, "Devices", "Devices of"))];
  if (view.error) return [...rows, { line: [{ text: `  ${view.error}`, style: { fg: "warn" } }] }];
  if (!view.devices) return [...rows, { line: [{ text: "  loading", style: { fg: "textMute" } }] }];
  if (view.off) {
    rows.push({ line: [{ text: "  remote access is off   /settings - turn it on", style: { fg: "textDim" } }] });
    for (const d of view.devices) rows.push({ line: [{ text: `  ${d.name}`, style: { fg: "textMute" } }] });
    return rows;
  }
  if (!view.devices.length) rows.push({ line: [{ text: "  none yet", style: { fg: "textMute" } }] });
  for (const d of view.devices) rows.push(deviceRow(state, d));
  rows.push({
    id: "ticket",
    act: { kind: "keys" },
    line: [{ text: `  ${state.settings.glyphs.plus} pairing ticket`, style: { fg: "text" } }],
    hint: "enter - new ticket",
  });
  if (state.owner) {
    rows.push({
      id: "workerTicket",
      act: { kind: "keys" },
      line: [{ text: `  ${state.settings.glyphs.plus} invite`, style: { fg: "text" } }],
      hint: "enter - new invite",
    });
    rows.push({
      id: "guestAccounts",
      act: { kind: "keys" },
      line: [
        { text: "  accounts for guests   ", style: { fg: "text" } },
        ...accountsLine(state, state.guestAccounts?.general),
      ],
      hint: "enter - choose",
    });
    rows.push({
      id: "guestLimits",
      act: { kind: "keys" },
      line: [{ text: "  default limits   ", style: { fg: "text" } }, ...limitsSummary(state.guestLimits)],
      hint: "enter - set",
    });
    const general = state.notes?.general;
    rows.push({
      id: "guestNote",
      act: { kind: "keys" },
      line: [
        { text: "  note for guests   ", style: { fg: "text" } },
        {
          text: general ? general.split("\n")[0]!.slice(0, 40) : "not set",
          style: { fg: general ? "textDim" : "textMute" },
        },
      ],
      hint: "enter - write",
    });
    rows.push(...poolRows(state));
  }
  if (withJoin) {
    rows.push({
      id: "join",
      act: { kind: "keys" },
      line: [{ text: `  ${state.settings.glyphs.plus} join with an invite`, style: { fg: "text" } }],
      hint: "enter - paste an invite",
    });
  }
  const pending = view.pending ?? [];
  if (pending.length) {
    const line = [
      { text: "Waiting", style: { fg: "accent2", bold: true } },
      { text: "   approve only a matching code", style: { fg: "textMute" } },
    ];
    rows.push(blank(), { line });
  }
  for (const p of pending) rows.push(pendingRow(state, p));
  return rows;
}

/** A device's name, or the field it is renamed in: the row then draws the field (settings.ts). */
function named(state: State, id: string, name: string, fg: string): { spans: Line; editor?: Editor } {
  const input = state.devicesView!.input?.id === id ? state.devicesView!.input : undefined;
  if (input) return { spans: [{ text: "  " }], editor: input.editor };
  const gap = " ".repeat(Math.max(1, LABEL - 2 - width(name)));
  return { spans: [{ text: `  ${name}${gap}`, style: { fg } }] };
}

function deviceRow(state: State, d: Device): SettingRow {
  const { keys } = state.settings;
  const view = state.devicesView!;
  const id = `device.${d.id}`;
  const head = named(state, id, d.name, "text");
  if (view.confirm === d.id) {
    return {
      id,
      act: { kind: "keys" },
      line: [...head.spans, { text: `revoke ${d.name}?   y/n`, style: { fg: "warn" } }],
    };
  }
  if (head.editor) {
    const after = [{ text: "enter - keep   escape - drop", style: { fg: "textMute" } }];
    return { id, act: { kind: "keys" }, field: { editor: head.editor, after, column: LABEL - 2 }, line: head.spans };
  }
  let seen = "never seen";
  if (d.connected) seen = "connected";
  else if (d.lastSeen) seen = `seen ${ago(d.lastSeen, state.now)}`;
  const hints = [`${keys.relabel[0] ?? ""} - rename`];
  if (state.local) {
    hints.push(`${keys.toggleApprover[0] ?? ""} - ${d.approver ? "stop approving" : "let approve"}`);
    hints.push(`${keys.toggleWorker[0] ?? ""} - ${d.worker ? "stop sharing" : "let share folders"}`);
    hints.push(`${keys.toggleReach[0] ?? ""} - ${d.reach === "own" ? "make mine" : "make a guest"}`);
  }
  if (state.owner) {
    if (d.reach === "own") hints.push(`${keys.note[0] ?? ""} - note`);
    if (d.reach === "own") hints.push(`${keys.guestAccounts[0] ?? ""} - accounts`);
    hints.push(`${keys.guestLimits[0] ?? ""} - limits`);
  }
  if (state.cores.size > 1) hints.push(`${keys.introduce[0] ?? ""} - introduce`);
  hints.push(`${keys.removeProfile[0] ?? ""} - revoke`);
  const line: Line = [...head.spans, { text: seen, style: { fg: "textDim" } }];
  if (d.reach === "own") line.push({ text: "   guest", style: { fg: "accent2" } });
  if (d.reach === "own" && state.notes?.devices[d.id]) line.push({ text: "   note", style: { fg: "accent2" } });
  const own = d.reach === "own" ? state.guestAccounts?.devices[d.id] : undefined;
  if (own) line.push({ text: "   " }, ...accountsLine(state, own));
  if (d.limited) line.push({ text: "   limited", style: { fg: "accent2" } });
  if ((d.reach === "own" || d.limited) && state.guestLimits?.devices[d.id]) {
    line.push({ text: "   " }, ...limitsSummary(state.guestLimits, d.id));
  }
  if (d.approver) line.push({ text: "   approver", style: { fg: "accent2" } });
  if (d.worker) line.push({ text: "   shares folders", style: { fg: "textDim" } });
  return { id, act: { kind: "keys" }, copy: d.key, hint: hints.join("   "), line };
}

function pendingRow(state: State, p: PendingDevice): SettingRow {
  const { keys } = state.settings;
  const id = `pending.${p.pending}`;
  const head = named(state, id, p.name ?? "unnamed", "text");
  if (head.editor) {
    const ask = { text: `code ${groupCode(p.code)}   enter - approve   escape - drop`, style: { fg: "textMute" } };
    const field = { editor: head.editor, after: [ask], column: LABEL - 2 };
    return { id, act: { kind: "keys" }, field, line: head.spans };
  }
  return {
    id,
    act: { kind: "keys" },
    hint: `enter - approve   ${keys.rejectDevice[0] ?? ""} - turn away`,
    line: [
      ...head.spans,
      { text: `code ${groupCode(p.code)}`, style: { fg: "warn", bold: true } },
      { text: `   ${p.address}   ${left(p.expiresAt, state.now)}`, style: { fg: "textDim" } },
    ],
  };
}

const RELAYED = /^wss?:\/\/[^/]+\/c\/[0-9a-f]{64}$/;

/** What the QR code holds: with a relay, a link to the web client it serves. Without one, the ticket as it is. */
export function qrContent(ticket: string): { text: string; host?: string } {
  const t = decodeTicket(ticket);
  const relayed = t?.addresses.find((a) => RELAYED.test(a));
  if (!t || !relayed) return { text: ticket };
  const url = new URL(relayed);
  const scheme = url.protocol === "wss:" ? "https" : "http";
  return { text: `${scheme}://${url.host}/#${encodeTicket({ ...t, addresses: [relayed] })}`, host: url.host };
}

function ticketRows(state: State): SettingRow[] {
  const { text, expiresAt, worker, reach, pool } = state.devicesView!.ticket!;
  const into = pool ? (state.pools?.find((p) => p.id === pool)?.name ?? "a pool") : undefined;
  if (worker) return inviteRows(state, text, expiresAt, reach, into);
  const rows = ticketPanel(state, "Ticket for a device", text, expiresAt, false);
  if (rows.length > 1) rows.splice(1, 0, ...qrLines(qrContent(text).text).map((line) => ({ line })));
  return rows;
}

export function devicesTop(state: State, rows: SettingRow[], height: number): number {
  return Math.max(0, Math.min(state.devicesView!.top, rows.length - height));
}

/** Selects the row `id` names, on the page shown: what a click on a row does. */
export function selectRow(state: State, id: string) {
  const view = state.devicesView!;
  const n = Number(id.slice(id.lastIndexOf(".") + 1));
  if (view.introduce) {
    const at = view.introduce.rows.findIndex((r) => `intro.${r.key}` === id);
    if (at !== -1) view.introduce.selected = at;
  } else if (view.accounts && id.startsWith("account.")) view.accounts.selected = n;
  else if (view.limits && id.startsWith("limit.")) view.limits.selected = n;
  else if (view.pool && id.startsWith("pool.item.")) view.pool.selected = n;
  else if (!view.introduce && !view.accounts && !view.limits && !view.pool) view.selected = id;
}

export function selectedRow(state: State): string | undefined {
  const view = state.devicesView!;
  if (view.introduce) return `intro.${view.introduce.rows[view.introduce.selected]?.key}`;
  if (view.accounts) return `account.${view.accounts.selected}`;
  if (view.limits) return `limit.${view.limits.selected}`;
  if (view.pool) return poolSelected(view.pool);
  return view.ticket ? undefined : view.selected;
}

export function drawDevices(state: State, grid: Grid, pane: { x: number; y: number; width: number; height: number }) {
  const rows = deviceRows(state);
  drawRows(state, grid, pane, rows, devicesTop(state, rows, pane.height), selectedRow(state));
}
