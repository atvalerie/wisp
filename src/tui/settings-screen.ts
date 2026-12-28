import type { CoreInfo, Profile } from "../protocol.ts";
import type { Action } from "./defaults.ts";
import { handle } from "./input.ts";
import { chord, type Input, type Key, key } from "./keys.ts";
import { openMenu } from "./menu.ts";
import { choose, inputKey, moveOrder, startNumber, stepNumber } from "./settings-edit.ts";
import { type Effect, notice, openAgent, type State } from "./state.ts";
import { geometry, helpPane } from "./views/frame.ts";
import { type SettingRow, settingsRows, settingsTop } from "./views/settings.ts";
import { AT_MACHINE } from "./views/settings-remote.ts";
import { workersArrived } from "./workers.ts";

export function openSettings(state: State, effects: Effect[]) {
  state.settingsView = { top: 0 };
  state.help = false;
  state.panel = undefined;
  effects.push({ kind: "coreInfo" });
}

const pane = (state: State) => helpPane(state, geometry(state));
const choices = (rows: SettingRow[]) => rows.flatMap((r, i) => (r.act && r.id ? [{ row: r, i }] : []));

/** The core's answer or push: shown as it is, over anything patched in after a write. */
export function infoArrived(state: State, info: CoreInfo) {
  state.profiles = info.profiles;
  workersArrived(state, info);
  const view = state.settingsView;
  if (!view) return;
  view.info = info;
  const id = info.profiles.find((p) => p.id === (openAgent(state)?.profile ?? "default"))?.id ?? info.profiles[0]?.id;
  if (id !== undefined) view.selected ??= `profile.${id}`;
}

export function profilesArrived(state: State, profiles: Profile[]) {
  state.profiles = profiles;
  const view = state.settingsView;
  if (view?.info) view.info = { ...view.info, profiles };
}

/** Keys on the screen. False lets the key through, as quit does. */
export function settingsKey(state: State, key: Key, effects: Effect[]): boolean {
  const view = state.settingsView!;
  const actions = state.settings.bindings.get(chord(key)) ?? [];
  if (actions.includes("quit") || actions.includes("quitIfEmpty") || actions.includes("suspend")) return false;
  if (!view.input && actions.includes("devices")) {
    state.settingsView = undefined;
    return false;
  }
  if (view.input) {
    inputKey(state, key, actions, effects);
    return true;
  }
  const rows = settingsRows(state);
  const row = rows.find((r) => r.id !== undefined && r.id === view.selected);
  if (view.confirm) {
    const id = view.confirm;
    view.confirm = undefined;
    if ((key.text ?? key.name) === "y") {
      effects.push({ kind: "setConfig", edits: [{ table: `profiles.${id}`, drop: true }] });
    }
    return true;
  }
  const height = pane(state).height;
  const page = Math.max(1, height - 1);
  const act = row?.act;
  const has = (a: Action, b: Action) => actions.includes(a) || actions.includes(b);
  if (key.name === "escape" && view.offer) {
    view.offer = undefined;
  } else if (key.name === "escape" || actions.includes("settings")) {
    state.settingsView = undefined;
  } else if (act?.kind === "order" && has("moveUp", "moveDown")) {
    moveOrder(state, act.id, actions.includes("moveUp") ? -1 : 1, effects);
  } else if (has("up", "down")) {
    move(state, rows, actions.includes("up") ? -1 : 1, height);
  } else if (has("scrollUp", "scrollDown")) {
    scrollBy(state, rows, actions.includes("scrollUp") ? -1 : 1, height);
  } else if (has("pageUp", "pageDown")) {
    scrollBy(state, rows, actions.includes("pageUp") ? -page : page, height);
  } else if (act?.kind === "number" && has("left", "right")) {
    stepNumber(state, act.key, act.now, actions.includes("left") ? -1 : 1, effects);
  } else if (act?.kind === "number" && key.text && /^\d$/.test(key.text)) {
    startNumber(state, act.key, key.text);
  } else if (act?.kind === "profile" && actions.includes("relabel")) {
    const label = state.profiles.find((p) => p.id === act.id)?.label ?? "";
    view.input = { id: `profile.${act.id}`, kind: "label", editor: { text: label, cursor: label.length } };
  } else if (act?.kind === "profile" && !state.local && has("removeProfile", "signIn")) {
    notice(state, AT_MACHINE);
  } else if (act?.kind === "profile" && actions.includes("removeProfile") && act.id !== "default") {
    view.confirm = act.id;
  } else if (act?.kind === "profile" && actions.includes("signIn")) {
    const profile = state.profiles.find((p) => p.id === act.id);
    if (profile && !profile.account) {
      effects.push({ kind: "signIn", profile: profile.id, ...(profile.dir ? { dir: profile.dir } : {}) });
    }
  } else if ((key.name === "enter" || key.name === "space") && row?.act) {
    choose(state, row, effects);
  }
  return true;
}

function move(state: State, rows: SettingRow[], by: number, height: number) {
  const view = state.settingsView!;
  const list = choices(rows);
  if (!list.length) return;
  const now = list.findIndex((c) => c.row.id === view.selected);
  let to = Math.max(0, Math.min(list.length - 1, now + by));
  if (now === -1) to = by > 0 ? 0 : list.length - 1;
  const next = list[to]!;
  view.selected = next.row.id;
  const top = settingsTop(state, rows, height);
  if (next.i < top) view.top = next.i === list[0]!.i ? 0 : next.i;
  else if (next.i >= top + height) view.top = next.i - height + 1;
  else view.top = top;
}

function scrollBy(state: State, rows: SettingRow[], by: number, height: number) {
  const view = state.settingsView!;
  view.top = Math.max(0, Math.min(rows.length - height, settingsTop(state, rows, height) + by));
}

/** The wheel scrolls, a click selects a row, a right-click offers to copy its value. */
export function settingsMouse(state: State, m: Extract<Input, { type: "mouse" }>): Effect[] {
  const p = pane(state);
  const rows = settingsRows(state);
  if (m.button === "wheelUp" || m.button === "wheelDown") {
    scrollBy(state, rows, (m.button === "wheelUp" ? -1 : 1) * state.settings.layout.wheelLines, p.height);
    return [];
  }
  if (m.release || m.y < p.y || m.y >= p.y + p.height) return [];
  const row = rows[settingsTop(state, rows, p.height) + m.y - p.y];
  const view = state.settingsView!;
  // A click on the picked row is enter, as on /devices.
  if (m.button === "left" && row?.act && row.id && !view.input && view.selected === row.id)
    return handle(state, { type: "key", key: key("enter") });
  if (m.button === "left" && row?.act && row.id && !view.input) view.selected = row.id;
  if (m.button === "right" && row?.copy) openMenu(state, { kind: "setting", text: row.copy }, m.x, m.y);
  return [];
}
