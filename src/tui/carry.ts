// `/import` and `/export`: a session from Claude Code or a `.wisp` file, and one out to either (kb/session-bundle.md).
import { exportPath, type ImportChoices, importRows, NOTHING_TO_IMPORT, since } from "../client/carry.ts";
import { openPanel } from "./panel.ts";
import { type Effect, notice, openView, type State } from "./state.ts";
import type { PanelRow } from "./types.ts";

/** The folder to import into: the open session's, or where a new one would start. Undefined on another computer. */
function here(state: State): string | undefined {
  const view = openView(state);
  if (view?.transcript.worker || state.newWorker) return undefined;
  return view?.transcript.cwd || state.newCwd || undefined;
}

export function openImport(state: State, effects: Effect[]) {
  const cwd = here(state);
  if (!cwd) return notice(state, "import works in this computer's folders", "warn", 6000);
  openPanel(state, "import", effects);
  effects.push({ kind: "importChoices", cwd });
}

/** The panel's rows once the core answers. Nothing to list closes it and says so. */
export function fillImport(state: State, choices: ImportChoices) {
  if (state.panel?.kind !== "import") return;
  const rows: PanelRow[] = importRows(choices, (at) => since(at, state.now)).map((r) => ({
    id: r.id,
    label: r.label,
    ...(r.detail ? { description: r.detail } : {}),
    ...(r.heading ? { heading: true } : {}),
  }));
  if (!rows.length) {
    state.panel = undefined;
    notice(state, NOTHING_TO_IMPORT, "textDim", 6000);
    return;
  }
  state.panel.rows = rows;
}

export function openExport(state: State, effects: Effect[]) {
  const view = openView(state);
  if (!state.open || !view) return notice(state, "open a session to export it", "warn", 6000);
  if (view.transcript.worker) return notice(state, "a session on another computer can't be exported yet", "warn", 6000);
  const info = state.sessions.find((s) => s.id === state.open);
  const path = exportPath(view.transcript.cwd, info?.title ?? "", state.open);
  openPanel(state, "export", effects);
  state.panel!.rows = [
    { id: path, label: "Save to a file", description: path.split("/").at(-1)! },
    { id: "claude", label: "Go on in claude", description: "copies the command" },
  ];
}

/** Enter on a row of either panel. */
export function chooseCarry(state: State, kind: "import" | "export", row: PanelRow, effects: Effect[]) {
  if (kind === "import") return void effects.push({ kind: "import", path: row.id });
  if (!state.open) return;
  effects.push(
    row.id === "claude"
      ? { kind: "export", session: state.open, claude: true }
      : { kind: "export", session: state.open, path: row.id },
  );
}
