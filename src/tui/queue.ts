import { chipRow } from "./attach.ts";
import * as ed from "./editor.ts";
import type { Line } from "./grid.ts";
import { type Effect, openView, running, type State } from "./state.ts";
import { clean, width as textWidth, truncate } from "./text.ts";

export type Queued = { queued: string; text: string; images?: unknown[]; from?: { title: string }; held?: true };

/** What a queue row does when clicked: run the held queue, or take that prompt back. */
export type QueueTarget = { kind: "run" } | { kind: "chips" } | ({ kind: "queued" } & Queued);

export function queueOf(state: State): Queued[] {
  const agents = Object.values(openView(state)?.transcript.agents ?? {});
  return agents.flatMap((a) => a.queue).sort((a, b) => a.seq - b.seq);
}

/** The queue waits for a person: no turn runs, so a cancel or a failure stopped it, or a message is held. */
export function held(state: State): boolean {
  const queue = queueOf(state);
  return queue.some((q) => q.held) || (queue.length > 0 && !running(openView(state)));
}

/** The rows over the prompt box: a held row, then the queued prompts oldest first, then the picture chips. */
export function queueRows(state: State, width: number): { line: Line; target?: QueueTarget }[] {
  const queue = queueOf(state);
  const chips = chipRow(state, width);
  const rows: { line: Line; target?: QueueTarget }[] = [];
  if (!queue.length) return chips ? [{ line: chips.line, target: { kind: "chips" } }] : [];
  const { glyphs, keys, layout } = state.settings;
  if (held(state)) {
    rows.push({
      line: [
        { text: `${glyphs.waiting} queue held`, style: { fg: "warn" } },
        { text: `   ${keys.runQueue[0] ?? ""} - run`, style: { fg: "textMute" } },
      ],
      target: { kind: "run" },
    });
  }
  const room = Math.max(1, layout.queueMaxRows - rows.length);
  const shown = queue.length > room ? queue.slice(0, room - 1) : queue;
  for (const item of shown) {
    const n = item.images?.length ?? 0;
    const pictures = n ? `[${n} picture${n === 1 ? "" : "s"}] ` : "";
    const peer = item.from ? `${item.held ? "held " : ""}from "${clean(item.from.title)}"   ` : "";
    const lead = `${glyphs.queued} ${peer}${pictures}`;
    const hint = item === queue.at(-1) ? `   ${keys.up[0] ?? ""} - take back` : "";
    const space = Math.max(1, width - textWidth(lead) - textWidth(hint));
    const text = truncate(clean(item.text).replace(/\s*\n\s*/g, " "), space, glyphs.ellipsis);
    rows.push({
      line: [
        { text: lead + text, style: { fg: "textMute" } },
        ...(hint ? [{ text: hint, style: { fg: "textMute" } }] : []),
      ],
      target: { kind: "queued", ...item },
    });
  }
  if (shown.length < queue.length) {
    const more = `${glyphs.ellipsis} ${queue.length - shown.length} more queued`;
    rows.push({ line: [{ text: more, style: { fg: "textMute" } }] });
  }
  if (chips) rows.push({ line: chips.line, target: { kind: "chips" } });
  return rows;
}

/** Takes a queued prompt back into the box: sent back to the core, its text kept. */
export function takeBack(state: State, item: Queued, effects: Effect[]) {
  if (state.open === undefined) return;
  effects.push({ kind: "unqueue", session: state.open, queued: item.queued });
  const text = state.editor.text ? `${state.editor.text}\n${item.text}` : item.text;
  state.editor = { ...ed.emptyEditor(), text, cursor: text.length };
}

export function removeQueued(state: State, item: Queued, effects: Effect[]) {
  if (state.open !== undefined) effects.push({ kind: "unqueue", session: state.open, queued: item.queued });
}

export function runQueue(state: State, effects: Effect[]) {
  if (state.open !== undefined && queueOf(state).length) effects.push({ kind: "runQueue", session: state.open });
}
