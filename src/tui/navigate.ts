import type { Item } from "../client/transcript.ts";
import { wantEarlier } from "./earlier.ts";
import * as ed from "./editor.ts";
import { type Effect, openView, type State } from "./state.ts";
import { geometry, helpLayout, helpPane, transcriptWindow } from "./views/frame.ts";

export function edit(state: State, op: (e: ed.Editor) => ed.Editor): boolean {
  state.editor = op(state.editor);
  return true;
}

const promptWidth = (state: State) =>
  Math.max(1, geometry(state).prompt.width - Bun.stringWidth(state.settings.glyphs.prompt) - 1);

/** The prompt's cursor cannot go down a line. */
export function onLastLine(state: State): boolean {
  return !ed.vertical(state.editor, promptWidth(state), 1);
}

export function vertical(state: State, dir: -1 | 1): boolean {
  const moved = ed.vertical(state.editor, promptWidth(state), dir);
  if (moved) return edit(state, () => moved);
  const view = openView(state);
  if (!view) return true;
  const prompts = view.transcript.turns
    .filter((t) => t.by.kind === "user" && t.by.name === state.me)
    .map((t) => t.prompt);
  const history = view.history ?? { at: prompts.length, draft: state.editor };
  const at = history.at + dir;
  if (at < 0 || at > prompts.length) return true;
  if (at === prompts.length) {
    state.editor = history.draft;
    view.history = undefined;
    return true;
  }
  view.history = { at, draft: history.draft };
  const text = prompts[at]!;
  state.editor = { text, cursor: dir < 0 ? 0 : text.length };
  return true;
}

/** Scrolls the transcript. Up at its top, with `effects`, asks for the earlier turns. */
export function scroll(state: State, by: number, effects?: Effect[]) {
  const view = openView(state);
  if (!view) return;
  const { rows, top } = transcriptWindow(state, geometry(state));
  const bottom = Math.max(0, rows.length - geometry(state).pane.height);
  const next = Math.max(0, Math.min(bottom, top + by));
  view.scroll = { follow: next >= bottom, top: next, seen: rows.length };
  if (effects && by < 0 && next === 0) wantEarlier(state, effects);
}

export function open(state: State, session: string, effects: Effect[]): boolean {
  state.open = session;
  state.sidebarTop = undefined;
  state.sidebarAnchor = undefined;
  effects.push({ kind: "open", session });
  return true;
}

export function lastParent(items: Item[]): string | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (item.kind === "tool" && item.children.length) return item.call;
  }
  return undefined;
}

export function scrollHelp(state: State, by: number) {
  const { perColumn, visible } = helpLayout(state, helpPane(state, geometry(state)));
  state.helpTop = Math.max(0, Math.min(perColumn - visible, state.helpTop + by));
}

export function lastTool(items: Item[]): string | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (item.kind !== "tool" || item.children.some((c) => c.kind === "subagent")) continue;
    return lastTool(item.children) ?? item.call;
  }
  return undefined;
}

export function toggle(set: Set<string>, id: string) {
  if (set.has(id)) set.delete(id);
  else set.add(id);
}
