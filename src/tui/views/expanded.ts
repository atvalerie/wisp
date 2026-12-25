import type { Item } from "../../client/transcript.ts";
import { decor, joined } from "../copy-marks.ts";
import type { Glyphs } from "../defaults.ts";
import { type Hunk, hunkFrom } from "../diff.ts";
import type { Line, Span } from "../grid.ts";
import { highlight } from "../highlight.ts";
import { chop, wrap } from "../inline.ts";
import { chopSpans, codeBlock, markdown } from "../markdown.ts";
import { clean, width as textWidth } from "../text.ts";
import type { Ctx } from "./transcript.ts";

type Tool = Item & { kind: "tool" };
type Out = { line: Line; target?: string }[];
type Input = Record<string, unknown>;
type Show = (input: Input, tool: Tool, b: Builder) => void;

/** What an expanded tool call shows, by tool name. A tool not listed shows its fields and result. */
const FORMS: Record<string, Show> = {
  Write: (input, tool, b) => {
    b.dim(str(input.file_path));
    const real = coreHunks(tool);
    if (real) b.diff(real, lang(input.file_path));
    else b.code(str(input.content), lang(input.file_path));
    if (tool.result && !tool.result.ok) b.text(tool.result.text, "error");
  },
  Edit: (input, tool, b) => {
    b.dim(str(input.file_path));
    b.diff(coreHunks(tool) ?? [hunkFrom(str(input.old_string), str(input.new_string))], lang(input.file_path));
    if (tool.result && !tool.result.ok) b.text(tool.result.text, "error");
  },
  MultiEdit: (input, tool, b) => {
    b.dim(str(input.file_path));
    const list = Array.isArray(input.edits) ? (input.edits as Input[]) : [];
    const hunks = list.map((edit) => hunkFrom(str(edit.old_string), str(edit.new_string)));
    b.diff(hunks, lang(input.file_path));
    if (tool.result && !tool.result.ok) b.text(tool.result.text, "error");
  },
  Bash: (input, tool, b) => {
    b.code(str(input.command), "sh");
    if (tool.result) b.text(tool.result.text, tool.result.ok ? "text" : "error");
  },
  Read: (input, tool, b) => {
    const from = Number(input.offset) || 0;
    let range = "";
    if (input.limit) range = `  lines ${from || 1}–${from + Number(input.limit)}`;
    else if (from) range = `  from line ${from}`;
    b.dim(str(input.file_path) + range);
    if (tool.result?.ok) b.code(unnumbered(tool.result.text), lang(input.file_path));
    else if (tool.result) b.text(tool.result.text, "error");
  },
  Grep: (input, tool, b) => search(input, tool, b),
  Glob: (input, tool, b) => search(input, tool, b),
  Agent: (input, _, b) => b.markdown(str(input.prompt ?? input.description)),
  Task: (input, _, b) => b.markdown(str(input.prompt ?? input.description)),
  ExitPlanMode: (input, _, b) => b.markdown(str(input.plan)),
};

/** The hunks the core recorded for the call's change, with their line numbers, if it gave any. */
function coreHunks(tool: Tool): Hunk[] | undefined {
  const hunks = tool.result?.change?.hunks;
  if (!hunks?.length) return undefined;
  return hunks.map((h) => ({
    oldStart: h.oldStart,
    newStart: h.newStart,
    lines: h.lines.map((l) => ({ kind: l[0] === "-" || l[0] === "+" ? l[0] : " ", text: l.slice(1) })),
  }));
}

function search(input: Input, tool: Tool, b: Builder) {
  b.dim([str(input.pattern), str(input.path)].filter(Boolean).join("  "));
  if (tool.result) b.text(tool.result.text, tool.result.ok ? "textDim" : "error");
}

/** The rows under an expanded call. Long parts stop after `[layout].expandLines` unless shown in full. */
export function expandedRows(tool: Tool, ctx: Ctx, width: number): Out {
  const b = builder(tool, ctx, width);
  const input = typeof tool.input === "object" && tool.input !== null ? (tool.input as Input) : {};
  const form = FORMS[tool.name];
  if (form) {
    form(input, tool, b);
  } else {
    b.fields(input);
    if (tool.result) b.text(tool.result.text, tool.result.ok ? "textDim" : "error");
  }
  return b.out;
}

type Builder = ReturnType<typeof builder>;

function builder(tool: Tool, ctx: Ctx, width: number) {
  const { glyphs, layout } = ctx.settings;
  const out: Out = [];
  const full = ctx.full?.has(tool.call);
  const max = full ? Infinity : layout.expandLines;
  const more = (n: number) => {
    if (n <= 0) return;
    out.push({
      line: [{ text: `${glyphs.ellipsis} ${n} more lines`, style: { fg: "textMute" } }],
      target: `full:${tool.call}`,
    });
  };
  const capped = (lines: Line[]) => {
    out.push(...lines.slice(0, max).map((line) => ({ line })));
    more(lines.length - max);
  };
  /** The first lines of a text before anything is formatted, and how many lines it has. */
  const head = (text: string) => {
    const lines: string[] = [];
    let total = 0;
    let at = 0;
    while (at <= text.length) {
      const end = text.indexOf("\n", at);
      const stop = end === -1 ? text.length : end;
      if (total < max) lines.push(text.slice(at, stop));
      total++;
      if (end === -1) break;
      at = end + 1;
    }
    while (lines.length && total === lines.length && !lines.at(-1)!.trim()) {
      lines.pop();
      total--;
    }
    return { lines: lines.map(clean), hidden: total - lines.length };
  };
  return {
    out,
    dim(text: string) {
      if (text) out.push(...wrap([{ text: clean(text), style: { fg: "textMute" } }], width).map((line) => ({ line })));
    },
    code(text: string, language: string) {
      const { lines, hidden } = head(text);
      out.push(...codeBlock(lines, language, width, glyphs).map((line) => ({ line })));
      more(hidden);
    },
    text(text: string, fg: string) {
      const { lines, hidden } = head(text);
      if (!lines.some((l) => l.trim())) return;
      for (const raw of lines) {
        for (const piece of chop(raw, width)) out.push({ line: [{ text: piece, style: { fg } }] });
      }
      more(hidden);
    },
    markdown(text: string) {
      if (text) capped(markdown(text, width, glyphs, { fg: "textDim" }));
    },
    diff(hunks: Hunk[], language: string) {
      const cleaned = hunks.map((h) => ({ ...h, lines: h.lines.map((l) => ({ ...l, text: clean(l.text) })) }));
      capped(diffRows(cleaned, language, width, glyphs));
    },
    fields(input: Input) {
      capped(fieldLines(input, width, 0));
    },
  };
}

/** Hunks as rows: line numbers when the hunk has them, a sign column, then the text behind a code rule. */
export function diffRows(hunks: Hunk[], language: string, width: number, glyphs: Glyphs): Line[] {
  const numbered = hunks.some((h) => h.oldStart !== undefined && h.newStart !== undefined);
  const last = Math.max(0, ...hunks.map((h) => Math.max(h.oldStart ?? 0, h.newStart ?? 0) + h.lines.length));
  const digits = numbered ? String(last).length : 0;
  const out: Line[] = [];
  hunks.forEach((hunk, n) => {
    if (n) out.push([{ text: glyphs.ellipsis, style: { fg: "textMute" } }]);
    const fresh = hunk.lines.filter((l) => l.kind !== "-");
    const coloured = highlight(
      fresh.map((l) => l.text),
      language,
    );
    let old = hunk.oldStart ?? 0;
    let now = hunk.newStart ?? 0;
    let k = 0;
    for (const line of hunk.lines) {
      const num = !numbered ? "" : `${String(line.kind === "-" ? old : now).padStart(digits)} `;
      if (line.kind !== "+") old++;
      if (line.kind !== "-") now++;
      let role = "textDim";
      if (line.kind === "-") role = "diffRemoved";
      else if (line.kind === "+") role = "diffAdded";
      let text: Span[];
      if (line.kind === "-") text = [{ text: line.text, style: { fg: role } }];
      else if (line.kind === "+" && coloured) text = coloured[k]!;
      else text = [{ text: line.text, style: { fg: line.kind === "+" ? "text" : role } }];
      if (line.kind !== "-") k++;
      const lead = textWidth(num) + 4;
      chopSpans(text, Math.max(1, width - lead)).forEach((piece, i) => {
        const head: Span[] = [];
        // Numbers, signs and the indent are drawing: a copy takes the code alone.
        if (i) {
          head.push(decor({ text: " ".repeat(lead - 2) }));
          joined(piece[0], "none");
        } else {
          if (num) head.push(decor({ text: num, style: { fg: "textMute" } }));
          head.push(decor({ text: `${line.kind} `, style: { fg: role } }));
        }
        out.push([...head, { text: `${glyphs.codeRule} `, style: { fg: "border" } }, ...piece]);
      });
    }
  });
  return out;
}

/** Input fields as `name  value`, strings as they are, nested values indented. */
function fieldLines(value: Input, width: number, depth: number): Line[] {
  const out: Line[] = [];
  const indent = "  ".repeat(depth);
  for (const [name, v] of Object.entries(value)) {
    const label: Span = { text: `${indent}${name}  `, style: { fg: "textMute" } };
    if (typeof v === "string" && !v.includes("\n")) {
      const hang = [{ text: " ".repeat(textWidth(label.text)) }];
      out.push(...wrap([{ text: clean(v), style: { fg: "text" } }], width, [label], hang));
    } else if (typeof v === "string") {
      out.push([label]);
      for (const raw of clean(v).trimEnd().split("\n")) {
        for (const piece of chop(raw, width - indent.length - 2)) {
          out.push([{ text: `${indent}  ${piece}`, style: { fg: "text" } }]);
        }
      }
    } else if (v && typeof v === "object") {
      out.push([label]);
      const nested = Array.isArray(v) ? Object.fromEntries(v.map((x, i) => [String(i + 1), x])) : (v as Input);
      out.push(...fieldLines(nested, width, depth + 1));
    } else {
      out.push([label, { text: String(v), style: { fg: "text" } }]);
    }
  }
  return out;
}

function str(v: unknown): string {
  if (typeof v === "string") return v;
  if (v === undefined || v === null) return "";
  return String(v);
}

function lang(path: unknown): string {
  const m = /\.([A-Za-z0-9]+)$/.exec(str(path));
  return m ? m[1]!.toLowerCase() : "";
}

/** Strips `cat -n` style numbers (`   12\t` or `12→`) when every line has one. */
export function unnumbered(text: string): string {
  const lines = text.replace(/\n$/, "").split("\n");
  const numbered = /^\s*\d+(\t|→)/;
  if (!lines.every((l) => numbered.test(l) || !l.trim())) return text;
  return lines.map((l) => l.replace(numbered, "")).join("\n");
}
