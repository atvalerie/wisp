import { cellWidth, graphemes } from "./text.ts";

/** Colours are role names from the theme. `bg` "none" leaves the terminal's background. */
export type Style = {
  fg?: string;
  bg?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
};
/** `click`: what a click on it does, as a key's chord, or `row:N` and `tab:N` in the agent's questions. */
export type Span = { text: string; style?: Style; click?: string };
export type Line = Span[];

export const BOLD = 1;
export const ITALIC = 2;
export const UNDERLINE = 4;
export const STRIKE = 8;

export function attrsOf(style: Style | undefined): number {
  if (!style) return 0;
  return (
    (style.bold ? BOLD : 0) |
    (style.italic ? ITALIC : 0) |
    (style.underline ? UNDERLINE : 0) |
    (style.strike ? STRIKE : 0)
  );
}

/** A screen's worth of cells. A wide grapheme's second cell holds "". */
export class Grid {
  readonly chars: string[];
  readonly fg: string[];
  readonly bg: string[];
  readonly attrs: Uint8Array;
  cursor: { x: number; y: number } | null = null;

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    const n = width * height;
    this.chars = new Array(n).fill(" ");
    this.fg = new Array(n).fill("text");
    this.bg = new Array(n).fill("none");
    this.attrs = new Uint8Array(n);
  }

  set(x: number, y: number, char: string, w: number, fg: string, bg: string, attrs: number) {
    if (y < 0 || y >= this.height || x < 0 || x + w > this.width) return;
    const i = y * this.width + x;
    if (this.chars[i] === "" && x > 0) this.#blank(i - 1);
    const next = i + w;
    if (x + w < this.width && this.chars[next] === "") this.#blank(next);
    this.chars[i] = char;
    this.fg[i] = fg;
    this.bg[i] = bg;
    this.attrs[i] = attrs;
    if (w === 2) {
      this.chars[i + 1] = "";
      this.fg[i + 1] = fg;
      this.bg[i + 1] = bg;
      this.attrs[i + 1] = attrs;
    }
  }

  #blank(i: number) {
    this.chars[i] = " ";
  }

  /** Writes text from x, clipped at `end`. Returns the column after it. */
  put(x: number, y: number, text: string, style?: Style, end = this.width): number {
    const fg = style?.fg ?? "text";
    const bg = style?.bg ?? "none";
    const attrs = attrsOf(style);
    for (const g of graphemes(text)) {
      const w = cellWidth(g);
      if (w === 0) continue;
      if (x + w > end) {
        if (x < end) this.set(x, y, " ", 1, fg, bg, attrs);
        return end;
      }
      this.set(x, y, g === "\t" ? " " : g, w, fg, bg, attrs);
      x += w;
    }
    return x;
  }

  line(x: number, y: number, line: Line, end = this.width): number {
    for (const span of line) x = this.put(x, y, span.text, span.style, end);
    return x;
  }

  fill(x: number, y: number, w: number, h: number, style?: Style, char = " ") {
    for (let row = y; row < y + h; row++) {
      for (let col = x; col < x + w; col++) {
        this.set(col, row, char, 1, style?.fg ?? "text", style?.bg ?? "none", attrsOf(style));
      }
    }
  }

  /** The frame as plain text, one string per row, trailing spaces kept. */
  rows(): string[] {
    const out: string[] = [];
    for (let y = 0; y < this.height; y++) out.push(this.chars.slice(y * this.width, (y + 1) * this.width).join(""));
    return out;
  }

  text(): string {
    return this.rows()
      .map((r) => r.trimEnd())
      .join("\n");
  }

  /** Each row as runs of `fg/bg@column`, skipping blank cells: what a test asserts styles on. */
  roles(): string[] {
    const out: string[] = [];
    for (let y = 0; y < this.height; y++) {
      const runs: string[] = [];
      let last = "";
      for (let x = 0; x < this.width; x++) {
        const i = y * this.width + x;
        if (this.chars[i] === "" || (this.chars[i] === " " && this.bg[i] === "none" && !this.attrs[i])) continue;
        const role = this.bg[i] === "none" ? this.fg[i]! : `${this.fg[i]}/${this.bg[i]}`;
        if (role !== last) runs.push(`${role}@${x}`);
        last = role;
      }
      out.push(runs.join(" "));
    }
    return out;
  }

  /** The roles of the cells holding `needle` on the first row that contains it. */
  roleOf(needle: string): string | undefined {
    const rows = this.rows();
    for (let y = 0; y < rows.length; y++) {
      const at = rows[y]!.indexOf(needle);
      if (at === -1) continue;
      let i = y * this.width;
      for (let length = 0; length < at; i++) length += this.chars[i]!.length;
      while (this.chars[i] === "") i++;
      return this.bg[i] === "none" ? this.fg[i] : `${this.fg[i]}/${this.bg[i]}`;
    }
    return undefined;
  }
}
