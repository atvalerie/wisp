import { type ConfigEdit, writeEdits } from "../config-edit.ts";
import { RELAY_OFF, relayUrlProblem } from "../wire/relay.ts";
import { profileLabel } from "./accounts.ts";
import { configWrites } from "./config-owner.ts";
import type { Action } from "./defaults.ts";
import { openDevices } from "./devices.ts";
import type { Key } from "./keys.ts";
import { copy } from "./menu.ts";
import { openPanel } from "./panel.ts";
import { editLine } from "./rename.ts";
import { load } from "./settings.ts";
import { applySettings, type Effect, notice, type State } from "./state.ts";
import type { SettingRow } from "./views/settings.ts";
import { ADD_CODEX, ADD_NEXUS, ADD_NEXUS_CODEX, addKind, newFolder } from "./views/settings-account.ts";
import { LISTEN_DEFAULT } from "./views/settings-remote.ts";

const NAME = /^[A-Za-z0-9-]+$/;

export function choose(state: State, row: SettingRow, effects: Effect[]) {
  const view = state.settingsView!;
  const act = row.act!;
  const write = (...edits: ConfigEdit[]) => effects.push(...configWrites(edits));
  switch (act.kind) {
    case "keys":
      state.settingsView = undefined;
      state.help = true;
      state.helpTop = 0;
      return;
    case "copy":
      return copy(state, "copyText", { kind: "setting", text: act.text }, effects);
    case "set": {
      const value = act.values[(act.values.indexOf(act.now) + 1) % act.values.length]!;
      write({ table: act.table, key: act.key, value });
      return;
    }
    case "segment": {
      const status = state.settings.layout.status;
      const after = Math.max(status.indexOf("profile"), status.indexOf("model"));
      const next = status.includes("account")
        ? status.filter((s) => s !== "account")
        : [...status.slice(0, after + 1), "account", ...status.slice(after + 1)];
      write({ table: "layout", key: "status", value: next });
      return;
    }
    case "number":
      return startNumber(state, act.key, String(act.now));
    case "order":
      return notice(state, `${state.settings.keys.moveUp[0] ?? ""}/${state.settings.keys.moveDown[0] ?? ""} - move`);
    case "picker":
      return openPanel(state, act.panel, effects, true);
    case "listen": {
      if (act.on) {
        write({ table: "remote", key: "listen", unset: true });
        return;
      }
      const text = view.info?.remote?.listen ?? LISTEN_DEFAULT;
      view.input = { id: "remote.listen", kind: "listen", editor: { text, cursor: text.length } };
      view.selected = "remote.listen";
      return;
    }
    case "relay": {
      const text = view.info?.remote?.relay?.url ?? "wss://";
      view.input = { id: "remote.relayUrl", kind: "relay", editor: { text, cursor: text.length } };
      view.selected = "remote.relayUrl";
      return;
    }
    case "devices":
      return openDevices(state, effects);
    case "add":
      view.offer = undefined;
      view.input = {
        id: act.gateway
          ? act.backend === "codex"
            ? ADD_NEXUS_CODEX
            : ADD_NEXUS
          : act.backend === "codex"
            ? ADD_CODEX
            : "account.add",
        kind: "name",
        editor: { text: "", cursor: 0 },
      };
      return;
    case "signIn":
      view.offer = undefined;
      effects.push({ kind: "signIn", profile: act.profile, ...(act.dir ? { dir: act.dir } : {}) });
      return;
    case "profile": {
      const profile = state.profiles.find((p) => p.id === act.id);
      if (!profile) return;
      const label = profileLabel(state.profiles, profile.id);
      if (!profile.available) return notice(state, `${label} is not available`, "warn", 8000, profile.reason);
      effects.push({ kind: "configure", change: { profile: profile.id }, label: `profile: ${label}` });
      return;
    }
  }
}

export function startNumber(state: State, key: string, text: string) {
  state.settingsView!.input = { id: `layout.${key}`, kind: "number", editor: { text, cursor: text.length } };
}

export function stepNumber(_state: State, key: string, now: number, by: number, effects: Effect[]) {
  effects.push({ kind: "writeConfig", edits: [{ table: "layout", key, value: Math.max(0, now + by) }] });
}

/** Moves a profile one place in the switch order and writes the whole list. */
export function moveOrder(state: State, id: string, by: number, effects: Effect[]) {
  const order = [...state.settingsView!.info!.defaults.switchOrder];
  const at = order.indexOf(id);
  const to = at + by;
  if (at === -1 || to < 0 || to >= order.length) return;
  const moved = order[at]!;
  order[at] = order[to]!;
  order[to] = moved;
  state.settingsView!.selected = `order.${id}`;
  effects.push({ kind: "setConfig", edits: [{ table: "agent", key: "switchOrder", value: order }] });
}

/** Keys while a value is typed in place: the send key keeps it, the cancel key drops it. */
export function inputKey(state: State, key: Key, actions: Action[], effects: Effect[]) {
  const view = state.settingsView!;
  const input = view.input!;
  if (actions.includes("cancel")) {
    view.input = undefined;
    return;
  }
  if (!actions.includes("send")) {
    const next = editLine(input.editor, key, actions);
    if (next) input.editor = next;
    return;
  }
  const text = input.editor.text.trim();
  if (input.kind === "number") {
    view.input = undefined;
    if (!/^\d+$/.test(text)) return notice(state, "a whole number, 0 or more", "warn");
    const key = input.id.slice("layout.".length);
    effects.push({ kind: "writeConfig", edits: [{ table: "layout", key, value: Number(text) }] });
    return;
  }
  if (input.kind === "listen") {
    view.input = undefined;
    view.selected = "remote.access";
    if (!/^(\[[0-9a-fA-F:.]+\]|[^:\s[\]]+):\d{1,5}$/.test(text)) {
      return notice(state, "an address is host:port, as 0.0.0.0:7420", "warn");
    }
    effects.push({ kind: "setConfig", edits: [{ table: "remote", key: "listen", value: text }] });
    return;
  }
  if (input.kind === "relay") {
    view.input = undefined;
    view.selected = "remote.relay";
    if (!text || text === "wss://") {
      effects.push({ kind: "setConfig", edits: [{ table: "remote", key: "relay", unset: true }] });
      return;
    }
    const off = text.replace(/^wss:\/\//, "") === RELAY_OFF;
    const problem = off ? undefined : relayUrlProblem(text);
    if (problem) return notice(state, problem, "warn");
    effects.push({ kind: "setConfig", edits: [{ table: "remote", key: "relay", value: off ? RELAY_OFF : text }] });
    return;
  }
  if (input.kind === "label") {
    view.input = undefined;
    const table = `profiles.${input.id.slice("profile.".length)}`;
    const edit: ConfigEdit = text ? { table, key: "label", value: text } : { table, key: "label", unset: true };
    effects.push({ kind: "setConfig", edits: [edit] });
    return;
  }
  if (!NAME.test(text)) return notice(state, "a name takes letters, digits and dashes", "warn");
  if (state.profiles.some((p) => p.id === text)) return notice(state, `there is a profile named ${text}`, "warn");
  view.input = undefined;
  const { codex, gateway } = addKind(input.id);
  const table = `profiles.${text}`;
  if (gateway) {
    // The core writes the folder: only the gateway's own sign-in is left to offer.
    view.offer = { profile: text, dir: "", gateway: true };
    view.selected = "account.offer";
    const edits: ConfigEdit[] = [{ table, key: "gateway", value: "nexus" }];
    if (codex) edits.push({ table, key: "agent", value: "codex" });
    effects.push({ kind: "setConfig", edits });
    return;
  }
  const dir = newFolder(state, codex, text);
  if (dir) view.offer = { profile: text, dir };
  view.selected = dir ? "account.offer" : `profile.${text}`;
  const edits: ConfigEdit[] = codex ? [{ table, key: "agent", value: "codex" }] : [];
  if (dir) edits.push({ table, key: "dir", value: dir });
  effects.push({ kind: "setConfig", edits });
}

/** Writes the UI's own edits to the config file, all or none, and reads the file again. */
export function runWrite(state: State, effect: Extract<Effect, { kind: "writeConfig" }>, path: string) {
  const result = writeEdits(path, effect.edits);
  const view = state.settingsView;
  if (view) view.hint = result.ok ? undefined : result.byHand.join("   ");
  if (!result.ok) {
    if (view) view.offer = undefined;
    return;
  }
  applySettings(state, load(path).settings);
}

/** The core took an edit to its tables: shown at once, until the pushes after its reload replace it. */
export function configTaken(state: State, edit: ConfigEdit) {
  const info = state.settingsView?.info;
  if (edit.table === "agent" && info && "key" in edit) {
    const defaults = info.defaults as Record<string, unknown>;
    if ("unset" in edit) delete defaults[edit.key];
    else defaults[edit.key] = edit.value;
  }
  if (!edit.table.startsWith("profiles.")) return;
  const id = edit.table.slice("profiles.".length);
  const at = state.profiles.findIndex((p) => p.id === id);
  if ("drop" in edit) {
    state.profiles = state.profiles.filter((p) => p.id !== id);
    if (info) info.defaults.switchOrder = info.defaults.switchOrder.filter((p) => p !== id);
  } else if ("value" in edit && edit.key === "gateway") {
    // A gateway profile is unavailable until the core finds Nexus signed in.
    const added = { id, backend: "claude", gateway: String(edit.value), available: false };
    state.profiles = at === -1 ? [...state.profiles, added] : state.profiles.map((p, i) => (i === at ? added : p));
  } else if ("value" in edit && edit.key === "agent" && at !== -1) {
    // A gateway profile added in the same change: only its agent changes.
    state.profiles = state.profiles.map((p, i) => (i === at ? { ...p, backend: String(edit.value) } : p));
  } else if ("value" in edit && edit.key === "agent") {
    // The first edit of an account being added: it runs on the agent's own folder until one is named.
    state.profiles = [...state.profiles, { id, backend: String(edit.value), available: true }];
  } else if ("value" in edit && edit.key === "dir") {
    const { id: _, ...known } = state.profiles[at] ?? { id };
    const added = { id, ...known, dir: String(edit.value), available: false };
    state.profiles = at === -1 ? [...state.profiles, added] : state.profiles.map((p, i) => (i === at ? added : p));
  } else if (at !== -1 && edit.key === "label") {
    const { label: _, ...rest } = state.profiles[at]!;
    const relabelled = "value" in edit ? { ...rest, label: String(edit.value) } : rest;
    state.profiles = state.profiles.map((p, i) => (i === at ? relabelled : p));
  }
  if (info) info.profiles = state.profiles;
}
