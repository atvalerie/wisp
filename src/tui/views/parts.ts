import type { Glyphs } from "../defaults.ts";
import type { Line, Span } from "../grid.ts";

/** Text on a filled role colour, with the theme's optional end caps. */
export function pill(text: string, role: string, glyphs: Glyphs, fg = "onAccent"): Span[] {
  const spans: Span[] = [];
  if (glyphs.pillLeft) spans.push({ text: glyphs.pillLeft, style: { fg: role } });
  spans.push({ text: ` ${text} `, style: { fg, bg: role, bold: true } });
  if (glyphs.pillRight) spans.push({ text: glyphs.pillRight, style: { fg: role } });
  return spans;
}

/**
 * Ten cells, what is left coloured by how much is left. `role` is that colour. `mark` is a share
 * drawn as `meterMark`, and the cells past it that are not used yet are `meterBeyond` in grey.
 */
export function meter(
  left: number,
  glyphs: Glyphs,
  usedFirst = true,
  size = 10,
  mark?: number,
): { spans: Span[]; role: string } {
  const fraction = Math.max(0, Math.min(1, left));
  const kept = Math.round(fraction * size);
  let role = "error";
  if (fraction >= 0.5) role = "success";
  else if (fraction >= 0.2) role = "warn";
  const cells: { char: string; role: string }[] = [
    ...Array.from({ length: size - kept }, () => ({ char: glyphs.meterUsed, role: "meterSpent" })),
    ...Array.from({ length: kept }, () => ({ char: glyphs.meterLeft, role })),
  ];
  if (mark !== undefined && mark > 0 && mark < 1) {
    const at = Math.min(size - 1, Math.floor(mark * size));
    for (let i = Math.max(at + 1, size - kept); i < size; i++) {
      cells[i] = { char: glyphs.meterBeyond, role: "meterSpent" };
    }
    cells[at] = { char: glyphs.meterMark, role: "text" };
  }
  if (!usedFirst) cells.reverse();
  const spans: Span[] = [];
  for (const cell of cells) {
    const last = spans.at(-1);
    if (last?.style?.fg === cell.role) last.text += cell.char;
    else spans.push({ text: cell.char, style: { fg: cell.role } });
  }
  return { spans, role };
}

export function home(path: string, homeDir: string): string {
  const inside = path.startsWith(`${homeDir}/`) || path.startsWith(`${homeDir}\\`);
  if (homeDir && (path === homeDir || inside)) return `~${path.slice(homeDir.length)}`;
  return path;
}

export function folderName(path: string, homeDir: string): string {
  if (path === homeDir) return "~";
  return (
    path
      .split(/^[a-zA-Z]:[\\/]|^\\\\/.test(path) ? /[\\/]/ : "/")
      .filter(Boolean)
      .at(-1) ?? "/"
  );
}

export function tokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, "")}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

/** A limit window's label: the configured one, else its name without underscores, capped. */
/** What is left of a window in percent, to two places with none shown when whole: "99.97", "62". */
export function leftPercent(usedPercent: number): string {
  const left = Math.max(0, Math.min(100, 100 - usedPercent));
  return String(Number(left.toFixed(2)));
}

export function windowLabel(name: string, labels: Record<string, string>): string {
  return labels[name] ?? name.replace(/_/g, "").slice(0, 8);
}

/** When a limit resets, in local time: the clock time today, else the weekday too. */
export function resetTime(at: number, now: number): string {
  const d = new Date(at);
  const clock = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (d.toDateString() === new Date(now).toDateString()) return clock;
  return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()]} ${clock}`;
}

export function cost(usd: number): string {
  return `$${usd < 1 ? usd.toFixed(4) : usd.toFixed(2)}`;
}

export function seconds(ms: number): string {
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m${Math.round((ms % 60_000) / 1000)}s`;
}

export function spinner(glyphs: Glyphs, now: number): string {
  return glyphs.spinner[Math.floor(now / 80) % glyphs.spinner.length]!;
}

/** Joins groups of spans with plain space, the separator the look uses. */
export function joined(groups: Span[][], gap = "   "): Line {
  return groups.filter((g) => g.length).flatMap((g, i) => (i ? [{ text: gap }, ...g] : g));
}

export function modelRole(model: string): string {
  if (/opus/i.test(model)) return "modelOpus";
  if (/sonnet/i.test(model)) return "modelSonnet";
  if (/haiku/i.test(model)) return "modelHaiku";
  return "modelOther";
}

/** `claude-opus-5-5` as "Opus 5.5", a date suffix dropped, and `gpt-5.4` as "GPT 5.4". */
export function readableModel(id: string): string {
  const parts = id
    .replace(/^.*\//, "")
    .replace(/^claude-/, "")
    .replace(/\[.*\]$/, "")
    .split("-")
    .filter((p) => p && !/^\d{8}$/.test(p));
  const words = parts
    .filter((p) => !/^\d+$/.test(p))
    .map((p) => BRANDS[p.toLowerCase()] ?? p[0]!.toUpperCase() + p.slice(1));
  const version = parts.filter((p) => /^\d+$/.test(p)).join(".");
  return [...words, version].filter(Boolean).join(" ");
}

/** Model makers whose names aren't a capital and the rest. */
const BRANDS: Record<string, string> = { gpt: "GPT", glm: "GLM", deepseek: "DeepSeek", minimax: "MiniMax" };

/** Measured generation speed as `142 tok/s`, or undefined when the turn had none (kb/tokens-per-second.md). */
export function speed(streamed: { tokens: number; ms: number } | undefined): string | undefined {
  if (!streamed || streamed.ms <= 0) return undefined;
  return `${Math.round((streamed.tokens * 1000) / streamed.ms)} tok/s`;
}
