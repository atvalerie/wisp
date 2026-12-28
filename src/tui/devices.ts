import type { CoreInfo, CoreMessage, Device, PendingDevice } from "../protocol.ts";
import { nameOf } from "./cores.ts";
import { accountsKey, startAccounts } from "./guest-accounts.ts";
import { limitsKey, startLimits } from "./guest-limits.ts";
import { handle } from "./input.ts";
import { introduceKey, startIntroducing } from "./introduce.ts";
import { invite } from "./invite.ts";
import { openJoin } from "./join-effects.ts";
import { chord, type Input, type Key, key } from "./keys.ts";
import { copy } from "./menu.ts";
import { startNoteEdit } from "./note.ts";
import { pairingKey } from "./pairings.ts";
import { poolKey, startPool } from "./pools.ts";
import { isOwn } from "./reach.ts";
import { editLine } from "./rename.ts";
import { type Effect, notice, type State } from "./state.ts";
import { deviceRows, devicesTop, selectedRow, selectRow } from "./views/devices.ts";
import { geometry, helpPane } from "./views/frame.ts";
import type { SettingRow } from "./views/settings.ts";

export function openDevices(state: State, effects: Effect[]) {
  const pairings = state.pairings?.() ?? [];
  state.devicesView = { top: 0, pairings, ...(pairings[0] ? { selected: `pairing.${pairings[0].name}` } : {}) };
  state.settingsView = undefined;
  state.help = false;
  state.panel = undefined;
  // A guest never manages the devices of the computer it is a guest on, so it is not asked.
  if (isOwn(state)) {
    state.devicesView.unmanaged = true;
  } else {
    effects.push({ kind: "device", request: { type: "list_devices" } });
  }
}

/** At the computer that runs the agents, which computers are guests, for the sidebar to say so. */
export function listGuests(
  state: State,
  c: { request(r: { type: "list_devices" }): Promise<unknown> },
  changed: () => void,
) {
  if (!state.owner) return;
  void c.request({ type: "list_devices" }).then(
    (r) => {
      const got = r as { devices?: Device[]; pending?: PendingDevice[] };
      if (!got.devices) return;
      devicesArrived(state, got.devices, got.pending ?? []);
      changed();
    },
    () => {},
  );
}

/** The core's list, from an answer or a push. The selection stays on its row while that row exists. */
export function devicesArrived(state: State, devices: Device[], pending: PendingDevice[]) {
  state.guests = new Set(devices.filter((d) => d.reach === "own").map((d) => d.id));
  const view = state.devicesView;
  if (!view) return;
  view.devices = devices;
  view.pending = pending;
  view.error = undefined;
  const ids = new Set(deviceRows(state).flatMap((r) => (r.id ? [r.id] : [])));
  if (view.selected && ids.has(view.selected)) return;
  if (view.selected === "guestNote") return;
  if (pending[0]) view.selected = `pending.${pending[0].pending}`;
  else if (devices[0]) view.selected = `device.${devices[0].id}`;
  else view.selected = "ticket";
}

export function remoteKnown(state: State, info: CoreInfo) {
  if (state.devicesView) state.devicesView.off = !info.remote?.listen;
}

/** A pairing anywhere is said on every screen. A ticket on show that was just used is put away. */
export function devicePaired(state: State, push: Extract<CoreMessage, { type: "device_paired" }>) {
  let how = "by its key";
  if (push.how === "ticket") how = "with a ticket";
  else if (push.how === "code") how = "by its code";
  notice(state, `${push.device.name} is paired ${how}`, "success", 8000);
  if (push.device.reach === "own") state.guests = new Set([...(state.guests ?? []), push.device.id]);
  if (push.how === "ticket" && state.devicesView?.ticket) {
    state.devicesView = state.devicesView.ticket.worker ? undefined : { ...state.devicesView, ticket: undefined };
  }
}

const pane = (state: State) => helpPane(state, geometry(state));

/** Keys on the screen. False lets the key through, as quit does. */
export function devicesKey(state: State, key: Key, effects: Effect[]): boolean {
  const view = state.devicesView!;
  const actions = state.settings.bindings.get(chord(key)) ?? [];
  if (actions.includes("quit") || actions.includes("quitIfEmpty") || actions.includes("suspend")) return false;
  if (!view.input && actions.includes("settings")) {
    state.devicesView = undefined;
    return false;
  }
  const send = (request: Extract<Effect, { kind: "device" }>["request"]) => effects.push({ kind: "device", request });
  if (view.introduce) return introduceKey(state, key, actions, effects);
  if (view.accounts) return accountsKey(state, key, actions, effects);
  if (view.limits) return limitsKey(state, key, actions, effects);
  if (view.pool) return poolKey(state, key, actions, effects);
  if (!view.input && !view.ticket && pairingKey(state, key, actions, effects)) return true;
  if (view.input) {
    const input = view.input;
    if (actions.includes("cancel") || key.name === "escape") {
      view.input = undefined;
    } else if (actions.includes("send")) {
      view.input = undefined;
      const name = input.editor.text.trim();
      if (!name) {
        notice(state, "a device needs a name", "warn");
        return true;
      }
      const kind = input.id.slice(0, input.id.indexOf("."));
      const id = input.id.slice(input.id.indexOf(".") + 1);
      if (kind === "pending") send({ type: "approve_device", pending: id, name });
      else send({ type: "set_device", device: id, name });
    } else {
      const next = editLine(input.editor, key, actions);
      if (next) input.editor = next;
    }
    return true;
  }
  if (view.confirm) {
    const id = view.confirm;
    view.confirm = undefined;
    if ((key.text ?? key.name) === "y") send({ type: "revoke_device", device: id });
    return true;
  }
  const rows = deviceRows(state);
  const height = pane(state).height;
  if (key.name === "escape" && view.ticket) {
    view.ticket = undefined;
    view.top = 0;
    return true;
  }
  if (key.name === "escape" || actions.includes("devices")) {
    state.devicesView = undefined;
    return true;
  }
  if (actions.includes("up") || actions.includes("down")) {
    const by = actions.includes("up") ? -1 : 1;
    if (view.ticket) view.top = Math.max(0, Math.min(rows.length - height, devicesTop(state, rows, height) + by));
    else move(state, rows, by, height);
    return true;
  }
  if (
    actions.includes("pageUp") ||
    actions.includes("pageDown") ||
    actions.includes("scrollUp") ||
    actions.includes("scrollDown")
  ) {
    let by = 1;
    if (actions.includes("pageUp")) by = -height;
    else if (actions.includes("pageDown")) by = height;
    else if (actions.includes("scrollUp")) by = -1;
    view.top = Math.max(0, Math.min(rows.length - height, devicesTop(state, rows, height) + by));
    return true;
  }
  if (view.ticket) {
    const { worker, reach, expiresAt, pool } = view.ticket;
    if (key.name === "enter" && expiresAt <= state.now) {
      send({
        type: "create_ticket",
        ...(worker ? { worker, ...(reach === "all" ? { reach } : {}) } : {}),
        ...(pool ? { pool } : {}),
      });
    } else if (key.name === "enter" || actions.includes("copyText")) {
      copy(state, "copyText", { kind: "setting", text: view.ticket.text }, effects);
    }
    return true;
  }
  if (view.selected === "join" && key.name === "enter") {
    openJoin(state);
    return true;
  }
  if (view.error || !view.devices || view.off) return true;
  const selected = view.selected ?? "";
  const device = view.devices.find((d) => `device.${d.id}` === selected);
  const waiting = view.pending?.find((p) => `pending.${p.pending}` === selected);
  const toggles =
    actions.includes("toggleApprover") || actions.includes("toggleWorker") || actions.includes("toggleReach");
  if (actions.includes("newTicket") || (selected === "ticket" && key.name === "enter")) {
    send({ type: "create_ticket" });
  } else if (selected === "guestAccounts" && key.name === "enter") {
    startAccounts(state);
  } else if (selected === "guestLimits" && key.name === "enter") {
    startLimits(state);
  } else if (selected === "guestNote" && key.name === "enter") {
    startNoteEdit(state, effects);
  } else if (selected === "newPool" && key.name === "enter") {
    startPool(state);
  } else if (selected.startsWith("pool.") && key.name === "enter") {
    const pool = state.pools?.find((p) => `pool.${p.id}` === selected);
    if (pool) startPool(state, pool);
  } else if (device && actions.includes("guestLimits") && state.owner) {
    startLimits(state, device);
  } else if (device && actions.includes("guestAccounts") && state.owner && device.reach === "own") {
    startAccounts(state, device);
  } else if (selected === "workerTicket" && key.name === "enter") {
    invite(state, effects);
  } else if (waiting && key.name === "enter") {
    view.input = { id: selected, editor: { text: waiting.name ?? "", cursor: (waiting.name ?? "").length } };
  } else if (waiting && actions.includes("rejectDevice")) {
    send({ type: "reject_device", pending: waiting.pending });
  } else if (device && actions.includes("relabel")) {
    view.input = { id: selected, editor: { text: device.name, cursor: device.name.length } };
  } else if (device && actions.includes("note") && state.owner && device.reach === "own") {
    startNoteEdit(state, effects, device);
  } else if (device && toggles && !state.local) {
    notice(state, `changed only on ${nameOf(state, state.at)}`, "warn", 6000);
  } else if (device && actions.includes("introduce") && state.cores.size > 1) {
    startIntroducing(state, device, effects);
  } else if (device && actions.includes("toggleApprover") && !device.approver && device.reach === "own") {
    notice(state, `a guest cannot approve: make ${device.name} yours first`, "warn", 6000);
  } else if (device && actions.includes("toggleApprover")) {
    send({ type: "set_device", device: device.id, approver: !device.approver });
  } else if (device && actions.includes("toggleWorker")) {
    send({ type: "set_device", device: device.id, worker: !device.worker });
  } else if (device && actions.includes("toggleReach") && device.approver && device.reach !== "own") {
    notice(state, `an approver cannot be a guest: stop ${device.name} approving first`, "warn", 6000);
  } else if (device && actions.includes("toggleReach")) {
    send({ type: "set_device", device: device.id, reach: device.reach === "own" ? "all" : "own" });
  } else if (device && actions.includes("removeProfile")) {
    view.confirm = device.id;
  }
  return true;
}

function move(state: State, rows: SettingRow[], by: number, height: number) {
  const view = state.devicesView!;
  const list = rows.flatMap((r, i) => (r.id ? [{ id: r.id, i }] : []));
  if (!list.length) return;
  const now = list.findIndex((c) => c.id === view.selected);
  const next = list[now === -1 ? 0 : Math.max(0, Math.min(list.length - 1, now + by))]!;
  view.selected = next.id;
  const top = devicesTop(state, rows, height);
  if (next.i < top) view.top = next.i;
  else if (next.i >= top + height) view.top = next.i - height + 1;
}

export function devicesMouse(state: State, m: Extract<Input, { type: "mouse" }>): Effect[] {
  const view = state.devicesView!;
  const p = pane(state);
  const rows = deviceRows(state);
  if (m.button === "wheelUp" || m.button === "wheelDown") {
    const by = (m.button === "wheelUp" ? -1 : 1) * state.settings.layout.wheelLines;
    view.top = Math.max(0, Math.min(rows.length - p.height, devicesTop(state, rows, p.height) + by));
    return [];
  }
  if (m.release || m.button !== "left" || m.y < p.y || m.y >= p.y + p.height) return [];
  const row = rows[devicesTop(state, rows, p.height) + m.y - p.y];
  // The ticket's line copies, as enter does.
  if (view.ticket) return handle(state, { type: "key", key: key("enter") });
  if (!row?.id || view.input) return [];
  // A click on the picked row is enter, so a row is chosen with two clicks and never by accident.
  if (selectedRow(state) === row.id) return handle(state, { type: "key", key: key("enter") });
  selectRow(state, row.id);
  return [];
}
