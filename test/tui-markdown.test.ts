import { expect, test } from "bun:test";
import type { Line } from "../src/tui/grid.ts";
import { markdown, preformatted } from "../src/tui/markdown.ts";

const glyphs = { codeRule: "│", quoteRule: "│", bullet: "-", rule: "─" };
const text = (lines: Line[]) => lines.map((l) => l.map((s) => s.text).join(""));
const span = (lines: Line[], needle: string) => lines.flat().find((s) => s.text.includes(needle));

test("headings are bold, the first level in accent", () => {
  const lines = markdown("# Big\n\n## Less\n\n### Least", 40, glyphs);
  expect(text(lines)).toEqual(["Big", "", "Less", "", "Least"]);
  expect(span(lines, "Big")!.style).toMatchObject({ bold: true, fg: "accent" });
  expect(span(lines, "Least")!.style).toMatchObject({ bold: true, fg: "textDim" });
});

test("bold, italic, strike and inline code", () => {
  const lines = markdown("a **b** _c_ *d* ~~e~~ `f*g`", 40, glyphs);
  expect(text(lines)).toEqual(["a b c d e f*g"]);
  expect(span(lines, "b")!.style?.bold).toBe(true);
  expect(span(lines, "c")!.style?.italic).toBe(true);
  expect(span(lines, "d")!.style?.italic).toBe(true);
  expect(span(lines, "e")!.style?.strike).toBe(true);
  expect(span(lines, "f*g")!.style?.fg).toBe("accent2");
});

test("snake_case and lone stars stay literal", () => {
  expect(text(markdown("use snake_case_name and 2 * 3", 40, glyphs))).toEqual(["use snake_case_name and 2 * 3"]);
});

test("links show their text, then the URL dim", () => {
  const lines = markdown("see [the docs](https://x.dev/a) and <https://y.dev>", 60, glyphs);
  expect(text(lines)).toEqual(["see the docs https://x.dev/a and https://y.dev"]);
  expect(span(lines, "https://x.dev/a")!.style?.fg).toBe("textMute");
  expect(span(lines, "docs")!.style?.underline).toBe(true);
});

test("paragraphs wrap to the given width at spaces, long words break", () => {
  expect(text(markdown("the quick brown fox jumps over the lazy dog", 12, glyphs))).toEqual([
    "the quick",
    "brown fox",
    "jumps over",
    "the lazy dog",
  ]);
  expect(text(markdown("abcdefghijkl", 5, glyphs))).toEqual(["abcde", "fghij", "kl"]);
});

test("fenced code keeps its spaces, has a language label and a thin rule, and breaks at the width", () => {
  const lines = markdown("```ts\nif (x) {\n  return 1234567890;\n}\n```", 16, glyphs);
  expect(text(lines)).toEqual(["│ ts", "│ if (x) {", "│   return 12345", "│ 67890;", "│ }"]);
  expect(lines[0]![0]!.style?.fg).toBe("border");
  expect(lines[0]![1]!.style?.fg).toBe("textMute");
});

test("lists, nested and numbered, hang their continuation lines", () => {
  const md = "- one\n- two words that wrap\n  - inner\n\n1. first\n2. second";
  expect(text(markdown(md, 14, glyphs))).toEqual([
    "- one",
    "- two words",
    "  that wrap",
    "  - inner",
    "",
    "1. first",
    "2. second",
  ]);
  expect(text(markdown("3. c\n4. d", 20, glyphs))).toEqual(["3. c", "4. d"]);
});

test("block quotes get a rule and dim text", () => {
  const lines = markdown("> quoted **words**\n> more", 30, glyphs);
  expect(text(lines)).toEqual(["│ quoted words more"]);
  expect(span(lines, "quoted")!.style?.fg).toBe("textDim");
});

test("a table is a grid whose cells wrap in their columns, the widest giving way first", () => {
  const md = "| name | n |\n|---|--:|\n| a | 10 |\n| bbb | 2 |";
  expect(text(markdown(md, 40, glyphs))).toEqual([
    "┌──────┬────┐",
    "│ name │ n  │",
    "├──────┼────┤",
    "│ a    │ 10 │",
    "│ bbb  │ 2  │",
    "└──────┴────┘",
  ]);
  const wide = "| key | what |\n|---|---|\n| path | one two three four |";
  expect(text(markdown(wide, 22, glyphs))).toEqual([
    "┌──────┬─────────────┐",
    "│ key  │ what        │",
    "├──────┼─────────────┤",
    "│ path │ one two     │",
    "│      │ three four  │",
    "└──────┴─────────────┘",
  ]);
});

test("a table right under a paragraph's line is a table, as GitHub takes it", () => {
  const md = "**Layout** of it\n| a | b |\n|---|---|\n| 1 | 2 |";
  expect(text(markdown(md, 40, glyphs)).slice(0, 3)).toEqual(["Layout of it", "", "┌───┬───┐"]);
});

test("a horizontal rule spans the width", () => {
  expect(text(markdown("a\n\n---\n\nb", 5, glyphs))).toEqual(["a", "", "─────", "", "b"]);
});

test("streamed partials render sanely: an open fence is code, open bold runs to the end", () => {
  expect(text(markdown("Look:\n```py\nprint(1)", 30, glyphs))).toEqual(["Look:", "", "│ py", "│ print(1)"]);
  const lines = markdown("this is **very imp", 30, glyphs);
  expect(text(lines)).toEqual(["this is very imp"]);
  expect(span(lines, "imp")!.style?.bold).toBe(true);
  expect(text(markdown("half `code", 30, glyphs))).toEqual(["half code"]);
  expect(text(markdown("| a | b |", 30, glyphs))).toEqual(["| a | b |"]);
});

test("control characters from the agent never reach the terminal", () => {
  expect(text(markdown("a\x1b[31mb\x07c\td", 30, glyphs))).toEqual(["a[31mbc    d"]);
});

test("text that is not markdown keeps its line breaks and indents", () => {
  const said =
    "The wizard has been removed.\n\nor edit the files directly:\n  • .claude/agents/       (this project)\n  • ~/.claude/agents/     (all projects)";
  const rows = preformatted(said, 30).map((line) => line.map((s) => s.text).join(""));
  expect(rows).toEqual([
    "The wizard has been removed.",
    "",
    "or edit the files directly:",
    "  • .claude/agents/",
    "  (this project)",
    "  • ~/.claude/agents/     (all",
    "  projects)",
  ]);
});
