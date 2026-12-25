// /rewind: back to before one of the session's prompts, its files and the conversation (kb/tui-rewind.md).
import type { Connection } from "../client/connection.ts";
import type { Result } from "../protocol.ts";
import { openPanel } from "./panel.ts";
import { isOwn, ownWorker } from "./reach.ts";
import { notice, type State } from "./state.ts";
import type { Effect, PanelRow } from "./types.ts";
import { resetTime } from "./views/parts.ts";

const UNDO = "\u0000undo";
const GO = "\u0000go";
const STAY = "\u0000stay";

type Points = Extract<Result, { type: "rewind_points" }>;

export function openRewind(state: State, effects: Effect[]) {
  const session = state.sessions.find((s) => s.id === state.open);
  if (!session) return notice(state, "open a session to rewind it", "textDim");
  // A guest rewinds only its own sessions: the core says so too.
  if (isOwn(state) && session.worker !== ownWorker(state)?.name) {
    return notice(state, "only the session's own people can rewind it", "warn", 6000);
  }
  openPanel(state, "rewind", effects);
  effects.push({ kind: "rewind" });
}

/** "Undo the last rewind" first while there is one, then each prompt, newest first. */
export function rewindRows(points: Points, now: number): PanelRow[] {
  const rows: PanelRow[] = points.undo ? [{ id: UNDO, label: "Undo the last rewind" }] : [];
  for (const p of points.points) {
    const line = p.text.split("\n").find((l) => l.trim()) ?? "";
    rows.push({
      id: String(p.seq),
      label: line.trim() || "(picture)",
      description: `${p.by}   ${resetTime(p.at, now)}`,
      ...(points.files && !p.saved ? { tags: ["files not saved"] } : {}),
    });
  }
  return rows;
}

/** Enter on a row: the undo, a rewind, or the question first when files changed outside the agents. */
export function chooseRewind(state: State, row: PanelRow, effects: Effect[]) {
  const panel = state.panel;
  const session = state.open;
  if (!panel?.rewind || !session) return;
  const { changed, confirm, saved } = panel.rewind;
  if (row.id === STAY) return closeRewind(state);
  if (row.id === GO && confirm !== undefined) {
    closeRewind(state);
    return void effects.push({ kind: "rewind", request: { type: "rewind", session, to: confirm } });
  }
  if (row.id === UNDO) {
    closeRewind(state);
    return void effects.push({ kind: "rewind", request: { type: "undo_rewind", session } });
  }
  const to = Number(row.id);
  if (!Number.isInteger(to)) return;
  // Files go back only from a prompt whose files were saved: only then are the changes overwritten.
  if (!changed || !saved.includes(to)) {
    closeRewind(state);
    return void effects.push({ kind: "rewind", request: { type: "rewind", session, to } });
  }
  panel.rewind.confirm = to;
  panel.title = `${changed === 1 ? "1 file" : `${changed} files`} changed since the agents' last turn`;
  panel.rows = [
    { id: GO, label: "Rewind anyway", description: "the undo brings them back" },
    { id: STAY, label: "Cancel" },
  ];
  panel.selected = 0;
  panel.top = 0;
}

function closeRewind(state: State) {
  const saved = state.panel?.saved;
  state.panel = undefined;
  if (saved) state.editor = saved;
}

/** Runs a rewind or its undo when asked, else lists the points into the open picker. */
export async function rewindRequest(state: State, c: Connection, effect: Extract<Effect, { kind: "rewind" }>) {
  const session = state.open;
  if (!session) return;
  try {
    if (effect.request) {
      await c.request(effect.request);
      notice(state, effect.request.type === "undo_rewind" ? "rewind taken back" : "rewound", "textDim", 3000);
      return;
    }
    const points = await c.request({ type: "rewind_points", session });
    if (state.panel?.kind !== "rewind" || state.open !== session) return;
    state.panel.rows = rewindRows(points, state.now);
    const saved = points.files ? points.points.filter((p) => p.saved).map((p) => p.seq) : [];
    state.panel.rewind = { changed: points.changed, saved };
    if (!points.files) state.panel.title = "Rewind   conversation only";
  } catch (error) {
    if (state.panel?.kind === "rewind") state.panel.rows = [];
    notice(state, (error as Error).message, "warn", 8000);
  }
}
