import { decor, joined } from "./copy-marks.ts";
import type { Line, Span, Style } from "./grid.ts";
import { highlight } from "./highlight.ts";
import { chop, inline, plain, wrap } from "./inline.ts";
import { clean, pad, width } from "./text.ts";

export type MarkdownGlyphs = {
  codeRule: string;
  quoteRule: string;
  bullet: string;
  rule: string;
} & Partial<TableGlyphs>;

/** A table's grid. Missing ones fall back to the default theme's. */
type TableGlyphs = {
  ruleVertical: string;
  teeRight: string;
  teeLeft: string;
  teeDown: string;
  teeUp: string;
  cross: string;
  cornerTopLeft: string;
  cornerTopRight: string;
  cornerBottomLeft: string;
  cornerBottomRight: string;
};

const GRID: TableGlyphs = {
  ruleVertical: "│",
  teeRight: "├",
  teeLeft: "┤",
  teeDown: "┬",
  teeUp: "┴",
  cross: "┼",
  cornerTopLeft: "┌",
  cornerTopRight: "┐",
  cornerBottomLeft: "└",
  cornerBottomRight: "┘",
};

/** The narrowest a column shrinks to before the table runs past the width. */
const COLUMN_MIN = 6;

export type Block =
  | { kind: "para"; text: string }
  | { kind: "heading"; level: number; text: string }
  | { kind: "code"; lang: string; lines: string[] }
  | { kind: "quote"; blocks: Block[] }
  | { kind: "list"; items: { marker: string; blocks: Block[] }[] }
  | { kind: "table"; rows: string[][] }
  | { kind: "hr" };

const LIST = /^( {0,3})([-*+]|\d{1,9}[.)])( +|$)(.*)$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)/;

/** `|:--|--:|`, the row under a table's header. */
function tableRule(line: string): boolean {
  const cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|");
  return cells.every((c) => /^:?-+:?$/.test(c.trim()));
}

/** `## Title ##`: the level and the text, without the closing hashes. Plain loops: no backtracking. */
function heading(line: string): { level: number; text: string } | undefined {
  let i = 0;
  while (i < 3 && line[i] === " ") i++;
  let level = 0;
  while (line[i + level] === "#") level++;
  if (level < 1 || level > 6) return undefined;
  const rest = line.slice(i + level);
  if (rest && !/^\s/.test(rest)) return undefined;
  if (!rest) return undefined;
  let text = rest.trim();
  let end = text.length;
  while (end > 0 && text[end - 1] === "#") end--;
  if (end === 0 || /\s/.test(text[end - 1]!)) text = text.slice(0, end).trimEnd();
  return { level, text };
}

/** `---`, `* * *`, `___`: three or more of one mark, spaces allowed between. */
function isRule(line: string): boolean {
  const body = line.trim();
  if (line.length - line.trimStart().length > 3 || !"-*_".includes(body[0] ?? "x")) return false;
  let marks = 0;
  for (const c of body) {
    if (c === body[0]) marks++;
    else if (c !== " ") return false;
  }
  return marks >= 3;
}

export function parse(lines: string[]): Block[] {
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith(fence[1]!)) body.push(lines[i++]!);
      i++;
      blocks.push({ kind: "code", lang: fence[2]!, lines: body });
      continue;
    }
    const head = heading(line);
    if (head) {
      blocks.push({ kind: "heading", ...head });
      i++;
      continue;
    }
    if (isRule(line)) {
      blocks.push({ kind: "hr" });
      i++;
      continue;
    }
    if (/^ {0,3}>/.test(line)) {
      const inner: string[] = [];
      while (i < lines.length && /^ {0,3}>/.test(lines[i]!)) inner.push(lines[i++]!.replace(/^ {0,3}> ?/, ""));
      blocks.push({ kind: "quote", blocks: parse(inner) });
      continue;
    }
    if (tableStart(lines, i)) {
      const rows = [cells(line)];
      i += 2;
      while (i < lines.length && lines[i]!.includes("|") && lines[i]!.trim()) rows.push(cells(lines[i++]!));
      blocks.push({ kind: "table", rows });
      continue;
    }
    const item = LIST.exec(line);
    if (item) {
      const items: { marker: string; blocks: Block[] }[] = [];
      const ordered = /\d/.test(item[2]!);
      while (i < lines.length) {
        const m = LIST.exec(lines[i]!);
        if (!m || /\d/.test(m[2]!) !== ordered) break;
        const indent = m[1]!.length + m[2]!.length + Math.max(1, m[3]!.length);
        const body = [m[4]!];
        i++;
        while (i < lines.length) {
          const next = lines[i]!;
          const lead = /^ */.exec(next)![0].length;
          const blank = !next.trim();
          const following = lines[i + 1] ?? "";
          const gap = blank && following.startsWith(" ".repeat(indent)) && following.trim();
          const lazy =
            !blank &&
            lead < indent &&
            !LIST.exec(next) &&
            body.at(-1) &&
            !FENCE.test(next) &&
            !/^ {0,3}(#|>)/.test(next);
          if (!blank && lead >= indent) body.push(next.slice(indent));
          else if (gap) body.push("");
          else if (lazy) body.push(next.trim());
          else break;
          i++;
        }
        items.push({ marker: /\d/.test(m[2]!) ? m[2]! : "", blocks: parse(body) });
        if (i < lines.length && !lines[i]!.trim() && LIST.exec(lines[i + 1] ?? "")) i++;
      }
      blocks.push({ kind: "list", items });
      continue;
    }
    const para = [line.trim()];
    i++;
    while (
      i < lines.length &&
      lines[i]!.trim() &&
      !FENCE.test(lines[i]!) &&
      !/^ {0,3}(#{1,6}\s|>)/.test(lines[i]!) &&
      !LIST.exec(lines[i]!) &&
      // A table may follow a paragraph's last line without a blank one, as GitHub's markdown takes it.
      !tableStart(lines, i)
    )
      para.push(lines[i++]!.trim());
    blocks.push({ kind: "para", text: para.join(" ") });
  }
  return blocks;
}

/** A line wrapped in a quote or list keeps its code block tag. */
function tagged(from: Line, to: Line): Line {
  const n = codeLines.get(from);
  if (n !== undefined) codeLines.set(to, n);
  return to;
}

function tableStart(lines: string[], i: number): boolean {
  const next = lines[i + 1] ?? "";
  return lines[i]!.includes("|") && tableRule(next) && next.includes("-");
}

function cells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

/** Lines of code blocks, by the block's place among the code blocks of the text. */
export const codeLines = new WeakMap<Line, number>();

/** Each code block's text, in the order they render. */
export function codeBlocks(text: string): string[] {
  const out: string[] = [];
  const visit = (blocks: Block[]) => {
    for (const b of blocks) {
      if (b.kind === "code") out.push(b.lines.join("\n"));
      else if (b.kind === "quote") visit(b.blocks);
      else if (b.kind === "list") {
        for (const item of b.items) visit(item.blocks);
      }
    }
  };
  visit(parse(clean(text).split("\n")));
  return out;
}

/** Text that is not markdown, to lines of `max` cells: every line break stays, a wrapped line keeps its indent. */
export function preformatted(text: string, max: number, base: Style = {}): Line[] {
  return clean(text)
    .split("\n")
    .flatMap((line) => {
      const indent = line.slice(0, Math.min(line.length - line.trimStart().length, Math.max(0, max - 8)));
      const lead: Line = indent ? [{ text: indent, style: base }] : [];
      // The indent repeated on a wrapped line is drawing: the copy has it once.
      const again: Line = indent ? [decor({ text: indent, style: base })] : [];
      return wrap([{ text: line.trimStart(), style: base }], Math.max(max, 4), lead, again);
    });
}

/** `wider`: how many more cells code blocks and tables get than prose, which wraps at `max`. */
export function markdown(text: string, max: number, glyphs: MarkdownGlyphs, base: Style = {}, wider = 0): Line[] {
  return render(parse(clean(text).split("\n")), Math.max(max, 4), glyphs, base, false, { n: 0, wider });
}

function render(
  blocks: Block[],
  max: number,
  g: MarkdownGlyphs,
  base: Style,
  tight: boolean,
  codes: { n: number; wider?: number },
): Line[] {
  const out: Line[] = [];
  blocks.forEach((block, n) => {
    if (n > 0 && !tight) out.push([]);
    out.push(...renderBlock(block, max, g, base, codes));
  });
  return out;
}

function renderBlock(
  block: Block,
  max: number,
  g: MarkdownGlyphs,
  base: Style,
  codes: { n: number; wider?: number },
): Line[] {
  switch (block.kind) {
    case "para":
      return wrap(inline(block.text, base), max);
    case "heading": {
      let fg = "textDim";
      if (block.level === 1) fg = "accent";
      else if (block.level === 2) fg = "text";
      const style: Style = { ...base, bold: true, fg };
      return wrap(inline(block.text, style), max);
    }
    case "hr":
      return [[{ text: g.rule.repeat(max), style: { fg: "border" } }]];
    case "code": {
      const lines = codeBlock(block.lines, block.lang, max + (codes.wider ?? 0), g, base.fg ?? "text");
      for (const line of lines) codeLines.set(line, codes.n);
      codes.n++;
      return lines;
    }
    case "quote": {
      const rule: Span = { text: `${g.quoteRule} `, style: { fg: "border" } };
      return render(block.blocks, max - 2, g, { ...base, fg: "textDim" }, false, codes).map((line) =>
        tagged(line, [rule, ...line]),
      );
    }
    case "list": {
      const out: Line[] = [];
      const start = Number(block.items[0]!.marker.match(/^\d+/)?.[0] ?? 1);
      block.items.forEach((item, n) => {
        const marker = item.marker ? item.marker.replace(/^\d+/, String(start + n)) : g.bullet;
        const head: Span = { text: `${marker} `, style: { fg: "textMute" } };
        const indent: Span = decor({ text: " ".repeat(width(head.text)) });
        const body = render(item.blocks, max - width(head.text), g, base, true, codes);
        const lines: Line[] = body.length ? body : [[]];
        lines.forEach((line, k) => {
          out.push(tagged(line, [k === 0 ? head : indent, ...line]));
        });
      });
      return out;
    }
    case "table":
      return table(block.rows, max + (codes.wider ?? 0), g, base);
  }
}

/** A grid: cells wrap inside their columns, the widest column giving way first when it is too wide. */
function table(rows: string[][], max: number, glyphs: MarkdownGlyphs, base: Style): Line[] {
  const g = { ...GRID, ...glyphs };
  const cols = Math.max(...rows.map((r) => r.length));
  const spans = rows.map((r) => Array.from({ length: cols }, (_, c) => inline(r[c] ?? "", base)));
  const widths = Array.from({ length: cols }, (_, c) => Math.max(1, ...spans.map((r) => width(plain(r[c]!)))));
  const room = max - 3 * cols - 1;
  const floor = widths.map((w) => Math.min(w, COLUMN_MIN));
  let total = widths.reduce((a, b) => a + b, 0);
  while (total > room) {
    let widest = -1;
    for (let c = 0; c < cols; c++) {
      if (widths[c]! > floor[c]! && (widest === -1 || widths[c]! > widths[widest]!)) widest = c;
    }
    if (widest === -1) break;
    widths[widest]!--;
    total--;
  }
  const border = (text: string): Span => decor({ text, style: { fg: "border" } });
  const rule = (left: string, mid: string, right: string): Line => [
    border(left + widths.map((w) => g.rule.repeat(w + 2)).join(mid) + right),
  ];
  const row = (r: Span[][], bold: boolean): Line[] => {
    const wrapped = r.map((cell, c) => {
      const styled = cell.map((s) => ({ ...s, style: { ...s.style, bold: bold || s.style?.bold } }));
      const lines = wrap(styled, widths[c]!);
      return lines.length ? lines : [[]];
    });
    const height = Math.max(...wrapped.map((l) => l.length));
    return Array.from({ length: height }, (_, k) => {
      const line: Line = [border(`${g.ruleVertical} `)];
      wrapped.forEach((lines, c) => {
        const cell = lines[k] ?? [];
        line.push(...cell, { text: pad("", widths[c]! - width(plain(cell))) });
        line.push(border(c < cols - 1 ? ` ${g.ruleVertical} ` : ` ${g.ruleVertical}`));
      });
      return line.filter((s) => s.text);
    });
  };
  return [
    rule(g.cornerTopLeft, g.teeDown, g.cornerTopRight),
    ...row(spans[0]!, true),
    rule(g.teeRight, g.cross, g.teeLeft),
    ...spans.slice(1).flatMap((r) => row(r, false)),
    rule(g.cornerBottomLeft, g.teeUp, g.cornerBottomRight),
  ];
}

/** Lines behind a thin rule, a language label first if there is one, coloured when `highlight` knows the language. */
export function codeBlock(
  lines: string[],
  lang: string,
  max: number,
  g: Pick<MarkdownGlyphs, "codeRule">,
  fg = "text",
): Line[] {
  const rule: Span = { text: `${g.codeRule} `, style: { fg: "border" } };
  const out: Line[] = lang ? [[rule, decor({ text: lang, style: { fg: "textMute" } })]] : [];
  const body = lines.length ? lines : [""];
  const coloured = highlight(body, lang, fg) ?? body.map((text) => [{ text, style: { fg } }]);
  for (const line of coloured) {
    chopSpans(line, max - width(rule.text)).forEach((piece, i) => {
      if (i) joined(piece[0], "none");
      out.push([rule, ...piece]);
    });
  }
  return out;
}

/** A line of spans cut into pieces no wider than `max`, each piece keeping its spans' styles. */
export function chopSpans(line: Span[], max: number): Span[][] {
  const pieces = chop(line.map((s) => s.text).join(""), max);
  const out: Span[][] = [];
  let span = 0;
  let offset = 0;
  for (const piece of pieces) {
    const spans: Span[] = [];
    let need = piece.length;
    while (need > 0 && span < line.length) {
      const s = line[span]!;
      const take = Math.min(need, s.text.length - offset);
      spans.push({ ...s, text: s.text.slice(offset, offset + take) });
      need -= take;
      offset += take;
      if (offset >= s.text.length) {
        span++;
        offset = 0;
      }
    }
    out.push(spans.length ? spans : [{ ...line[0], text: "" }]);
  }
  return out;
}
