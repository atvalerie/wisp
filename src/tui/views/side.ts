import type { Item, Subagent, Turn } from "../../client/transcript.ts";
import type { Grid, Line } from "../grid.ts";
import { type Box, idColor, placeholder } from "../kitty.ts";
import { openView, type SessionView, type State } from "../state.ts";
import { width as textWidth } from "../text.ts";
import { allSubagents, subagentHead } from "./subagent.ts";
import type { Question } from "./tool.ts";
import { type Ctx, collect, itemsRows, type Row } from "./transcript.ts";

/** Neither the side pane nor the transcript beside it gets narrower than these. */
export const SIDE_MIN = 36;
export const MAIN_MIN = 48;

/** The side pane's width at `share` of a transcript area `inner` cells wide, kept within both minimums, or 0 when both do not fit. */
export function sideSplit(inner: number, share: number): number {
  const most = inner - 3 - MAIN_MIN;
  if (most < SIDE_MIN) return 0;
  return Math.max(SIDE_MIN, Math.min(most, Math.round(inner * share)));
}

export type Side = { sub: Subagent; turn: Turn; all: Subagent[] };

/** The subagent the open session's side pane shows, the turn it ran in, and every subagent to step through. */
export function sideOf(view: SessionView | undefined): Side | undefined {
  if (!view?.side) return undefined;
  const all = view.transcript.turns.flatMap((t) => allSubagents(t.items));
  const sub = all.find((s) => s.id === view.side!.sub);
  const turn = sub && view.transcript.turns.find((t) => allSubagents(t.items).includes(sub));
  return sub && turn ? { sub, turn, all } : undefined;
}

/** Its stream at `width`: what it was asked, then its items drawn as the top level is. */
export function sideRows(ctx: Ctx, side: Side, width: number): Row[] {
  const { sub, turn } = side;
  const questions = new Map<string, Question>();
  const names = new Map<string, string>();
  collect(turn.items, questions, new Set(), names);
  const inner = { ...ctx, questions, subagentNames: names, turnEnded: !!turn.ended };
  const rows: Row[] = [];
  if (sub.prompt) {
    rows.push({ line: [{ text: "asked to", style: { fg: "textMute", italic: true } }] });
    const asked: Item = { kind: "message", id: `side:${sub.id}:prompt`, text: sub.prompt, done: true };
    itemsRows([asked], inner, width, [{ text: "  " }], rows, "start");
  }
  if (rows.length && sub.items.length) rows.push({ line: [] });
  itemsRows(sub.items, inner, width, [], rows, "start");
  return rows;
}

/** Its heading, with the focus mark and where it stands among the session's subagents. */
export function sideHead(ctx: Ctx, side: Side, width: number, focused: boolean): Line {
  const { glyphs } = ctx.settings;
  const at = side.all.length > 1 ? `${side.all.indexOf(side.sub) + 1}/${side.all.length}` : "";
  const mark = { text: focused ? glyphs.active : " ", style: { fg: "accent" } };
  const room = width - 2 - (at ? textWidth(at) + 2 : 0);
  const head = subagentHead(side.sub, { ...ctx, side: side.sub.id }, room, !!side.turn.ended);
  const used = textWidth(head.map((s) => s.text).join(""));
  const gap = Math.max(2, room - used + 2);
  return [
    mark,
    { text: " " },
    ...head,
    ...(at ? [{ text: " ".repeat(gap) }, { text: at, style: { fg: "textMute" } }] : []),
  ];
}

/** Its key hints that apply, as many whole ones as fit in `width`. */
export function sideHints(state: State, side: Side, full: boolean, width: number): string {
  const { keys } = state.settings;
  const hints = [`${keys.cancel[0] ?? ""} - close`];
  if (!full && keys.paneFocus[0]) hints.push(`${keys.paneFocus[0]} - switch`);
  if (side.all.length > 1 && keys.nextSubagent[0]) hints.push(`${keys.nextSubagent[0]} - next`);
  if (side.all.length > 1 && keys.previousSubagent[0]) hints.push(`${keys.previousSubagent[0]} - previous`);
  let text = "";
  for (const hint of hints) {
    const next = text ? `${text}   ${hint}` : hint;
    if (textWidth(next) > width) break;
    text = next;
  }
  return text;
}

/** Rows from `top` in a box, pictures as kitty placeholders. The transcript and the side pane share it. */
export function paintRows(
  grid: Grid,
  rows: Row[],
  top: number,
  box: { x: number; y: number; width: number; height: number },
  images: Map<number, Box>,
) {
  rows.slice(top, top + box.height).forEach((row, i) => {
    const y = box.y + i;
    const x = grid.line(box.x, y, row.line, box.x + box.width);
    if (!row.image) return;
    const { row: _, ...image } = row.image;
    images.set(row.image.id, image);
    for (let col = 0; col < row.image.cols && x + col < box.x + box.width; col++) {
      grid.set(x + col, y, placeholder(row.image.row, col), 1, idColor(row.image.id), "none", 0);
    }
  });
}

/** Whether the side pane is the open session's. */
export const sideOpen = (state: State) => !!sideOf(openView(state));
