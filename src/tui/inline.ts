import { carry, type Join, joined } from "./copy-marks.ts";
import type { Line, Span, Style } from "./grid.ts";
import { cellWidth, graphemes, width } from "./text.ts";

const word = /[\p{L}\p{N}]/u;

/** Inline Markdown to spans. An emphasis left open (as while text streams) runs to the end. */
export function inline(text: string, base: Style = {}): Span[] {
  const spans: Span[] = [];
  let bold = false;
  let italic = false;
  let strike = false;
  let buf = "";
  const links = linkFinder(text);
  const flush = () => {
    if (buf) {
      spans.push({
        text: buf,
        style: { ...base, bold: bold || base.bold, italic: italic || base.italic, strike: strike || base.strike },
      });
    }
    buf = "";
  };
  for (let i = 0; i < text.length; ) {
    const c = text[i]!;
    const prev = text[i - 1] ?? " ";
    if (c === "\\" && i + 1 < text.length && /[!-/:-@[-`{-~]/.test(text[i + 1]!)) {
      buf += text[i + 1];
      i += 2;
      continue;
    }
    if (c === "`") {
      const run = /^`+/.exec(text.slice(i))![0];
      const end = text.indexOf(run, i + run.length);
      flush();
      const code = end === -1 ? text.slice(i + run.length) : text.slice(i + run.length, end);
      spans.push({ text: run.length > 1 ? code.trim() : code, style: { ...base, fg: "accent2" } });
      i = end === -1 ? text.length : end + run.length;
      continue;
    }
    const two = text.slice(i, i + 2);
    if (two === "**" || two === "__" || two === "~~") {
      const after = text[i + 2] ?? " ";
      const opening = two === "~~" ? !strike : !bold;
      const toggles = opening ? after !== " " && !(two === "__" && word.test(prev)) : prev !== " ";
      if (toggles) {
        flush();
        if (two === "~~") strike = !strike;
        else bold = !bold;
        i += 2;
        continue;
      }
    }
    if (c === "*" || c === "_") {
      const after = text[i + 1] ?? " ";
      const closes = prev !== " " && !(c === "_" && word.test(after));
      const opens = after !== " " && !(c === "_" && word.test(prev));
      if (italic ? closes : opens) {
        flush();
        italic = !italic;
        i++;
        continue;
      }
    }
    if (c === "[") {
      const m = links.link(i);
      if (m) {
        flush();
        spans.push(...inline(m.label, { ...base, underline: true }));
        if (m.url && m.url !== m.label) spans.push({ text: ` ${m.url}`, style: { ...base, fg: "textMute" } });
        i = m.end;
        continue;
      }
    }
    if (c === "<") {
      const m = links.auto(i);
      if (m) {
        flush();
        spans.push({ text: m.url, style: { ...base, underline: true } });
        i = m.end;
        continue;
      }
    }
    buf += c;
    i++;
  }
  flush();
  return spans;
}

/**
 * `[label](url)` and `<https://…>` found by scanning forward, each stretch of text read once:
 * the next `[` and `]` are remembered, and a URL scan stops at `<`, so hostile input stays linear.
 */
function linkFinder(text: string) {
  let close = -2;
  let open = -2;
  const urls = new Map<number, number>();
  const urlEnd = (from: number, stop: string) => {
    let at = from;
    while (at < text.length && text[at] !== stop && !/\s/.test(text[at]!) && text[at] !== "<") at++;
    return at < text.length && text[at] === stop ? at : -1;
  };
  return {
    link(i: number) {
      if (close !== -1 && close < i) close = text.indexOf("]", i);
      if (open !== -1 && open <= i) open = text.indexOf("[", i + 1);
      if (close === -1 || text[close + 1] !== "(" || (open !== -1 && open < close)) return undefined;
      if (!urls.has(close)) urls.set(close, urlEnd(close + 2, ")"));
      const end = urls.get(close)!;
      if (end === -1) return undefined;
      return { label: text.slice(i + 1, close), url: text.slice(close + 2, end), end: end + 1 };
    },
    auto(i: number) {
      if (!text.startsWith("http://", i + 1) && !text.startsWith("https://", i + 1)) return undefined;
      const end = urlEnd(i + 1, ">");
      if (end === -1 || end === i + 1) return undefined;
      return { url: text.slice(i + 1, end), end: end + 1 };
    },
  };
}

/** Word-wraps spans to `max` cells. Later rows start with `rest`, the first with `first`. */
export function wrap(spans: Span[], max: number, first: Line = [], rest: Line = first): Line[] {
  const lines: Line[] = [];
  let line: Line = [...first];
  let used = width(first.map((s) => s.text).join(""));
  const indent = width(rest.map((s) => s.text).join(""));
  let blank = true;
  // How the next line goes on from this one, for a copy to join them again.
  let going: Join | undefined;
  const newline = (how: Join) => {
    lines.push(line);
    line = [...rest];
    used = indent;
    blank = true;
    going = how;
  };
  const add = (text: string, style: Style | undefined) => {
    const span = { text, style };
    if (blank && going) joined(span, going);
    going = undefined;
    line.push(span);
    used += width(text);
    blank = false;
  };
  for (const span of spans) {
    for (const piece of span.text.split(/( +)/)) {
      if (!piece) continue;
      const w = width(piece);
      if (piece.startsWith(" ")) {
        if (blank) continue;
        if (used + w > max) newline("space");
        else add(piece, span.style);
        continue;
      }
      if (used + w > max && !blank) newline(line.at(-1)?.text.endsWith(" ") ? "space" : "none");
      if (used + w <= max) {
        add(piece, span.style);
        continue;
      }
      for (const g of graphemes(piece)) {
        const gw = cellWidth(g);
        if (used + gw > max && !blank) newline("none");
        add(g, span.style);
      }
    }
  }
  if (!blank || lines.length === 0) lines.push(line);
  return lines.map(trimEnd);
}

export function trimEnd(line: Line): Line {
  const last = line.at(-1);
  if (last?.text.endsWith(" ")) return [...line.slice(0, -1), carry(last, { ...last, text: last.text.trimEnd() })];
  return line;
}

export const plain = (spans: Span[]) => spans.map((s) => s.text).join("");

/** Breaks preformatted text at `max` cells, keeping its spaces. */
export function chop(line: string, max: number): string[] {
  const out: string[] = [];
  let cur = "";
  let used = 0;
  for (const ch of graphemes(line)) {
    const w = cellWidth(ch);
    if (used + w > max && cur) {
      out.push(cur);
      cur = "";
      used = 0;
    }
    cur += ch;
    used += w;
  }
  out.push(cur);
  return out;
}
