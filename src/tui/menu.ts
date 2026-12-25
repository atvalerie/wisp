import { type Action, DESCRIPTIONS } from "./defaults.ts";
import type { Input, Key } from "./keys.ts";
import { type Effect, type Menu, notice, openView, type State, titleOf } from "./state.ts";
import { copyText, current, findTool, inputText, type Target } from "./targets.ts";
import { width } from "./text.ts";

type Run = (state: State, action: Action, target: Target, effects: Effect[]) => void;

const LABELS: Partial<Record<Action, string>> = {
  showAll: "show all",
  copyOutput: "copy output",
  copyText: "copy text",
  copyCode: "copy code",
  openSession: "open",
  openFile: "open",
  copyPath: "copy path",
  copyId: "copy id",
  rename: "rename",
  newSession: "new session",
  help: "keys",
  archive: "archive",
  unarchive: "unarchive",
  deleteSession: "delete",
  editQueued: "edit",
  removeQueued: "remove",
};

/** The rows a target's menu offers: the `[menu]` list for its kind, less what does not apply. */
export function menuItems(state: State, target: Target): Menu["items"] {
  const view = openView(state);
  const tool = target.kind === "tool" ? findTool(view, target.call) : undefined;
  const items: Menu["items"] = [];
  for (const action of state.settings.menu[target.kind]) {
    let label = LABELS[action] ?? DESCRIPTIONS[action];
    if (action === "expand") {
      if (!tool) continue;
      label = view!.expanded.has(tool.call) ? "collapse" : "expand";
    } else if (action === "showAll") {
      if (!tool?.result || view!.full.has(tool.call)) continue;
    } else if (action === "copyInput") {
      if (!tool) continue;
      label = `copy ${inputText(tool).what}`;
    } else if (action === "archive" || action === "unarchive") {
      const archived = target.kind === "session" && state.sessions.find((s) => s.id === target.session)?.archived;
      if (target.kind !== "session" || !!archived !== (action === "unarchive")) continue;
    } else if (action === "toggleSidebar") {
      label = state.sidebar ? "hide sidebar" : "show sidebar";
    } else if (action.startsWith("copy") && copyText(state, action, target) === undefined) {
      continue;
    }
    items.push({ action, label });
  }
  return items;
}

export function openMenu(state: State, target: Target, x: number, y: number) {
  const items = menuItems(state, target);
  state.menu = items.length ? { x, y, target, items, selected: 0 } : undefined;
}

/** Where the menu sits: at the pointer, moved left and up to stay on screen. */
export function menuBox(state: State, menu: Menu) {
  const { keys } = state.settings;
  const labels = Math.max(...menu.items.map((i) => width(i.label)));
  const chords = Math.max(0, ...menu.items.map((i) => width(keys[i.action][0] ?? "")));
  const widest = labels + (chords ? chords + 3 : 0) + 2;
  const w = Math.min(state.size.width, Math.max(state.settings.layout.menuMinWidth, widest));
  const h = Math.min(state.size.height, menu.items.length);
  return {
    x: Math.max(0, Math.min(menu.x, state.size.width - w)),
    y: Math.max(0, Math.min(menu.y, state.size.height - h)),
    width: w,
    height: h,
  };
}

/** Keys while the menu is open: arrows move, enter runs, escape closes, a letter picks by label. */
export function menuKey(state: State, key: Key, run: Run): Effect[] {
  const menu = state.menu!;
  const effects: Effect[] = [];
  const n = menu.items.length;
  if (key.name === "escape") state.menu = undefined;
  else if (key.name === "up" || (key.name === "tab" && key.shift)) menu.selected = (menu.selected + n - 1) % n;
  else if (key.name === "down" || key.name === "tab") menu.selected = (menu.selected + 1) % n;
  else if (key.name === "enter" || key.name === "space") choose(state, menu.selected, run, effects);
  else if (key.text && !key.ctrl && !key.alt) {
    const letter = key.text.toLowerCase();
    const matches = menu.items
      .map((item, i) => (item.label.toLowerCase().startsWith(letter) ? i : -1))
      .filter((i) => i !== -1);
    if (matches.length === 1) choose(state, matches[0]!, run, effects);
    else if (matches.length) menu.selected = matches.find((i) => i > menu.selected) ?? matches[0]!;
  }
  return effects;
}

/** Clicks while the menu is open: on a row runs it, anywhere else closes the menu. */
export function menuMouse(state: State, m: Extract<Input, { type: "mouse" }>, run: Run): Effect[] {
  const menu = state.menu!;
  const box = menuBox(state, menu);
  const inside = m.x >= box.x && m.x < box.x + box.width && m.y >= box.y && m.y < box.y + box.height;
  const effects: Effect[] = [];
  if (m.release || m.button === "wheelUp" || m.button === "wheelDown" || m.button === "middle") return effects;
  if (inside && m.button === "left") choose(state, m.y - box.y, run, effects);
  else if (!inside) state.menu = undefined;
  return effects;
}

function choose(state: State, index: number, run: Run, effects: Effect[]) {
  const menu = state.menu!;
  const item = menu.items[index];
  state.menu = undefined;
  if (item) run(state, item.action, menu.target, effects);
}

/** A copy action: the text through OSC 52, or a notice when there is none or it is too large. */
export function copy(state: State, action: Action, target: Target | undefined, effects: Effect[]) {
  const text = copyText(state, action, target ?? current(state, action));
  if (text === undefined) return notice(state, "nothing to copy here");
  copyOut(state, text, effects);
}

/** Text to the clipboard with a notice of its lines, or a notice when it is over `copyMaxBytes`. */
export function copyOut(state: State, text: string, effects: Effect[]) {
  const bytes = Buffer.byteLength(text);
  const max = state.settings.layout.copyMaxBytes;
  if (bytes > max) return notice(state, `too large to copy: ${size(bytes)}, the limit is ${size(max)}`, "warn", 6000);
  effects.push({ kind: "copy", text });
  const lines = text.split("\n").length;
  notice(state, `copied ${lines} line${lines === 1 ? "" : "s"}`);
}

const size = (bytes: number) => (bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.ceil(bytes / 1e3)} kB`);

/** A session's id through OSC 52, said with its title so the person sees which. */
export function copyId(state: State, session: string, effects: Effect[]) {
  const info = state.sessions.find((s) => s.id === session);
  const title = info ? titleOf(state, info) : "";
  effects.push({ kind: "copy", text: session });
  notice(state, `${title ? `${title}   ` : ""}${session}   copied`);
}
