// How a drawn line copies (kb/tui-selection.md): which of its spans are drawing, and whether it
// goes on from the line before where a wrap cut it.

import type { Line, Span } from "./grid.ts";
import { width } from "./text.ts";

/** Spans that are drawing, not text: an indent a wrap or list made, a prompt's head. */
const drawn = new WeakSet<Span>();
/** The first span of a line a wrap went on to: cut at a space, or inside a word. */
const joins = new WeakMap<Span, Join>();

export type Join = "space" | "none";

/** Marks `span` as drawing, so a copy leaves it out when it leads a line. */
export function decor<T extends Span>(span: T): T {
  drawn.add(span);
  return span;
}

/** Marks `span` as the start of a line a wrap went on to. */
export function joined(span: Span | undefined, how: Join) {
  if (span) joins.set(span, how);
}

/** A span copied with new text keeps what it was marked with. */
export function carry<T extends Span>(from: Span, to: T): T {
  if (drawn.has(from)) drawn.add(to);
  const how = joins.get(from);
  if (how) joins.set(to, how);
  return to;
}

const isDrawing = (s: Span) => drawn.has(s) || s.style?.fg === "border";

/**
 * The cells of `line` to copy, `from` to `to`, leaving out the drawing that leads it (rules in
 * the border role, marked spans) and the rules that end it. `join`: how it goes on from the line before.
 */
export function copyRange(line: Line): { from: number; to: number; join?: Join } {
  let lead = 0;
  while (lead < line.length && isDrawing(line[lead]!)) lead++;
  let tail = line.length;
  while (tail > lead && line[tail - 1]!.style?.fg === "border") tail--;
  const cellsOf = (spans: Span[]) => width(spans.map((s) => s.text).join(""));
  const from = cellsOf(line.slice(0, lead));
  const to = from + cellsOf(line.slice(lead, tail));
  const first = line.slice(lead).find((s) => s.text);
  const join = first ? joins.get(first) : undefined;
  return join ? { from, to, join } : { from, to };
}
