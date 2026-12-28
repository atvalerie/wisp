// /rewind on the page: back to before one of the session's prompts, as in the terminal (kb/tui-rewind.md).
import type { Result } from "../protocol.ts";
import { resetTime } from "../tui/views/parts.ts";
import { closeSheet, type Deps } from "./actions.ts";
import { notice, type Sheet } from "./state.ts";

const UNDO = "\u0000undo";
const GO = "\u0000go";
const STAY = "\u0000stay";

type Points = Extract<Result, { type: "rewind_points" }>;

/** "Undo the last rewind" first while there is one, then each prompt, newest first. */
export function rewindOptions(points: Points, now: number): Sheet["options"] {
  const rows: Sheet["options"] = points.undo ? [{ id: UNDO, label: "Undo the last rewind" }] : [];
  for (const p of points.points) {
    const line = p.text.split("\n").find((l) => l.trim()) ?? "";
    const unsaved = points.files && !p.saved ? "   files not saved" : "";
    rows.push({
      id: String(p.seq),
      label: line.trim() || "(picture)",
      detail: `${p.by}   ${resetTime(p.at, now)}${unsaved}`,
    });
  }
  return rows;
}

export async function openRewind(d: Deps) {
  const { state } = d;
  const session = state.sessions.find((s) => s.id === state.open);
  // Who may rewind is the core's to say: a refusal comes back as a notice.
  if (!session) return;
  const points = await d.link.request({ type: "rewind_points", session: session.id });
  if (!points || state.open !== session.id) return;
  const saved = points.files ? points.points.filter((p) => p.saved).map((p) => p.seq) : [];
  state.sheet = {
    title: points.files ? "Rewind" : "Rewind   conversation only",
    kind: "rewind",
    options: rewindOptions(points, state.now),
    rewind: { changed: points.changed, saved },
    session: session.id,
  };
  if (!state.sheet.options.length) state.sheet.options = [{ id: STAY, label: "No prompts yet", disabled: true }];
  d.changed();
}

/** A row picked: the undo, a rewind, or the question first when files changed outside the agents. */
export async function pickRewind(d: Deps, id: string) {
  const { state } = d;
  const sheet = state.sheet;
  const session = sheet?.session;
  if (!sheet?.rewind || !session) return;
  const { changed, confirm, saved } = sheet.rewind;
  if (id === STAY) return closeSheet(d);
  let to: number | undefined;
  if (id === GO) to = confirm;
  else if (id !== UNDO) {
    to = Number(id);
    if (!Number.isInteger(to)) return;
    // Files go back only from a prompt whose files were saved: only then are the changes overwritten.
    if (changed && saved.includes(to)) {
      sheet.rewind.confirm = to;
      sheet.title = `${changed === 1 ? "1 file" : `${changed} files`} changed since the agents' last turn`;
      sheet.options = [
        { id: GO, label: "Rewind anyway", detail: "the undo brings them back" },
        { id: STAY, label: "Cancel" },
      ];
      return d.changed();
    }
  }
  closeSheet(d);
  const done = await d.link.request(
    id === UNDO ? { type: "undo_rewind", session } : { type: "rewind", session, to: to! },
  );
  if (done) notice(state, id === UNDO ? "rewind taken back" : "rewound", "info", 3000);
  d.changed();
}
