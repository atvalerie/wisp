const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function graphemes(text: string): string[] {
  return Array.from(segmenter.segment(text), (s) => s.segment);
}

/** Cells a grapheme takes: 0, 1 or 2. */
export function cellWidth(grapheme: string): number {
  const code = grapheme.codePointAt(0)!;
  if (code === 0x10eeee || code === 9) return 1;
  return Math.min(Bun.stringWidth(grapheme), 2);
}

export function width(text: string): number {
  return Bun.stringWidth(text);
}

/** Text from an agent or a tool, made safe to print: tabs to spaces, other control characters dropped. */
export function clean(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, "    ")
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
}

/** Cuts `text` to at most `max` cells, ending with `ellipsis` when it was cut. */
export function truncate(text: string, max: number, ellipsis: string): string {
  if (width(text) <= max) return text;
  const room = max - width(ellipsis);
  let out = "";
  let used = 0;
  for (const g of graphemes(text)) {
    const w = cellWidth(g);
    if (used + w > room) break;
    out += g;
    used += w;
  }
  return room < 0 ? "" : out + ellipsis;
}

export function pad(text: string, cells: number): string {
  return text + " ".repeat(Math.max(0, cells - width(text)));
}

/** Keeps the end of `text` in at most `max` cells, starting with `ellipsis` when it was cut. */
export function truncateStart(text: string, max: number, ellipsis: string): string {
  if (width(text) <= max) return text;
  const room = max - width(ellipsis);
  let out = "";
  let used = 0;
  for (const g of graphemes(text).reverse()) {
    const w = cellWidth(g);
    if (used + w > room) break;
    out = g + out;
    used += w;
  }
  return room < 0 ? "" : ellipsis + out;
}
