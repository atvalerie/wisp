import { mentionable } from "../client/accounts.ts";
import type { FileEntry } from "../protocol.ts";
import type { Editor } from "./editor.ts";
import type { Effect, PanelRow, State } from "./state.ts";

/** The `@` word the cursor is in: where it starts and ends, and what is typed after the `@`. */
export function mentionAt(editor: Editor): { start: number; end: number; query: string } | undefined {
  const { text, cursor } = editor;
  let start = cursor;
  while (start > 0 && !/\s/.test(text[start - 1]!)) start--;
  if (text[start] !== "@" || start >= cursor) return undefined;
  let end = cursor;
  while (end < text.length && !/\s/.test(text[end]!)) end++;
  return { start, end, query: text.slice(start + 1, cursor) };
}

const keyOf = (m: { start: number; query: string }) => `${m.start}:${m.query}`;

/** Keeps the file list open while the cursor is in an `@` word. Escape closes it until the word changes. */
export function syncMention(state: State, effects: Effect[]) {
  if (state.noteEdit) return;
  if (state.panel && state.panel.kind !== "files") return;
  const m = mentionAt(state.editor);
  if (!m || keyOf(m) === state.mentionDismissed) {
    if (!m) state.mentionDismissed = undefined;
    if (state.panel) state.panel = undefined;
    return;
  }
  if (state.panel?.query === m.query) return;
  const agents = agentsAt(state, m.query);
  // Shown before the files are, and alone where the core lists none: a session on another computer.
  const rows = agents.length ? { rows: agents } : {};
  state.panel = { kind: "files", title: "Files", selected: 0, top: 0, query: m.query, ...rows };
  effects.push({ kind: "listFiles", query: m.query });
}

/** The agents an `@` word can name: only the first word of a prompt addresses one. */
function agentsAt(state: State, query: string): PanelRow[] {
  return mentionAt(state.editor)?.start === 0 ? mentionable(state.profiles, query) : [];
}

/** The core's reply for `query`. A reply for any query but the one shown is dropped. */
export function filesListed(state: State, query: string, files: FileEntry[]) {
  const panel = state.panel;
  if (panel?.kind !== "files" || panel.query !== query) return;
  panel.rows = [
    ...agentsAt(state, query),
    ...files.map((f) => ({
      id: f.path,
      label: f.dir ? `${f.path}/` : f.path,
      ...(f.dir ? { dir: true } : {}),
    })),
  ];
  panel.selected = 0;
  panel.top = 0;
}

/** Puts `@path` in place of the `@` word. A folder keeps the list open one level down. */
export function insertMention(state: State, row: PanelRow, effects: Effect[]) {
  const m = mentionAt(state.editor);
  state.panel = undefined;
  if (!m) return;
  const text = `@${row.label}${row.dir ? "" : " "}`;
  const rest = state.editor.text.slice(m.end);
  state.editor = { text: state.editor.text.slice(0, m.start) + text + rest, cursor: m.start + text.length };
  if (row.dir) syncMention(state, effects);
}

export function dismissMention(state: State) {
  const m = mentionAt(state.editor);
  if (m) state.mentionDismissed = keyOf(m);
  state.panel = undefined;
}
