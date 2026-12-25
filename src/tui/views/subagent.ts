import { plainLine } from "../../client/plain.ts";
import type { Item, Subagent } from "../../client/transcript.ts";
import { inner } from "../../client/transcript.ts";
import type { SubagentUsage } from "../../protocol.ts";
import type { Glyphs } from "../defaults.ts";
import type { Line, Span } from "../grid.ts";
import { wrap } from "../inline.ts";
import { clean, width as textWidth, truncate } from "../text.ts";
import { joined, meter, modelRole, pill, readableModel, seconds, spinner, tokens } from "./parts.ts";
import type { Ctx, Row } from "./transcript.ts";

/** A subagent's target and open id: a click opens it in the side pane, the key for all opens every block. */
export const subagentId = (sub: Subagent) => `sub:${sub.id}`;

export function subagentOpen(sub: Subagent, ctx: Pick<Ctx, "expanded" | "subagentsOpen">): boolean {
  return ctx.expanded.has(subagentId(sub)) !== !!ctx.subagentsOpen;
}

/** Whether a question still waits inside it, nested subagents included. */
const asking = (sub: Subagent, ctx: Ctx) => {
  const questions = [...(ctx.questions?.values() ?? [])];
  return questions.some((q) => q.answer === undefined && q.subagent !== undefined && within(sub, q.subagent));
};
const within = (sub: Subagent, id: string): boolean =>
  sub.id === id || sub.items.some((i) => i.kind === "subagent" && within(i, id));

/** What it is doing now, or did last: its last tool call, text or nested subagent. */
export function activity(items: Item[], ctx: Ctx): Span[] | undefined {
  return recent(items, ctx, 1)[0];
}

/** Its last `n` steps, oldest first: tool calls, text, thinking and nested subagents. */
function recent(items: Item[], ctx: Ctx, n: number): Span[][] {
  const out: Span[][] = [];
  for (let i = items.length - 1; i >= 0 && out.length < n; i--) {
    const step = stepOf(items[i]!, ctx);
    if (step) out.unshift(step);
  }
  return out;
}

function stepOf(item: Item, ctx: Ctx): Span[] | undefined {
  const { glyphs } = ctx.settings;
  const nested = item.kind === "tool" ? item.children.findLast((c) => c.kind === "subagent") : undefined;
  if (nested?.kind === "subagent") return subagentActivity(nested, glyphs);
  if (item.kind === "tool") {
    const mark = item.result ? glyphs.allowed || glyphs.bullet : spinner(glyphs, ctx.now);
    return [
      { text: mark, style: { fg: item.result ? "textMute" : "accent" } },
      { text: ` ${clean(item.title)}`, style: { fg: "textDim" } },
    ];
  }
  if (item.kind === "subagent") return subagentActivity(item, glyphs);
  if (item.kind === "message" && item.text.trim()) {
    return [{ text: "" }, { text: clean(item.text.trim().split("\n").at(-1)!), style: { fg: "textDim" } }];
  }
  if (item.kind === "thinking") {
    return [
      { text: glyphs.thinking, style: { fg: "textMute" } },
      { text: " thinking", style: { fg: "textMute", italic: true } },
    ];
  }
  return undefined;
}

function subagentActivity(sub: Subagent, glyphs: Ctx["settings"]["glyphs"]): Span[] {
  return [
    { text: glyphs.bullet, style: { fg: "textMute" } },
    { text: ` ${sub.description || "a subagent"}`, style: { fg: "textDim" } },
  ];
}

function state(sub: Subagent, ctx: Ctx, ended: boolean): Span {
  const e = sub.ended;
  if (!e) {
    if (asking(sub, ctx)) return { text: "waiting for you", style: { fg: "warn", bold: true } };
    return { text: ended ? "working in the background" : "working", style: { fg: "accent" } };
  }
  const why = e.message ? `: ${clean(e.message)}` : "";
  if (e.outcome === "completed") return { text: "done", style: { fg: "success" } };
  if (e.outcome === "failed") return { text: `failed${why}`, style: { fg: "error" } };
  return { text: `${e.outcome}${why}`, style: { fg: "warn" } };
}

/** What it spent, once it ended. Its model is in its heading. */
export function spent(sub: Subagent): string {
  const e = sub.ended;
  if (!e) return "";
  const u = e.usage;
  return [
    u && `${tokens(u.tokens)} tokens`,
    u && `${u.toolUses} tool call${u.toolUses === 1 ? "" : "s"}`,
    u && seconds(u.durationMs),
  ]
    .filter(Boolean)
    .join("   ");
}

/** One way to draw its row: a cell count for the meter, and which segments it carries. */
export type Shape = { cells: number; window: boolean; label: boolean; calls: boolean; time: boolean };

/** The shapes it is drawn with, richest first: the row keeps the first that fits (kb/subagent-bar.md). */
const SHAPES: Shape[] = [
  { cells: 10, window: true, label: true, calls: true, time: true },
  { cells: 10, window: true, label: true, calls: true, time: false },
  { cells: 8, window: true, label: true, calls: true, time: false },
  { cells: 6, window: true, label: true, calls: true, time: false },
  { cells: 5, window: true, label: true, calls: false, time: false },
  { cells: 5, window: false, label: true, calls: false, time: false },
  { cells: 0, window: false, label: false, calls: false, time: false },
];

/** What it spent so far: its own report while it runs, its end once it ended. */
function spendOf(sub: Subagent): SubagentUsage | undefined {
  return sub.ended?.usage ?? sub.progress;
}

/** What drawing its row needs of the settings, which the web has without a session's context. */
export type RowStyle = { settings: { glyphs: Glyphs; layout: { meterUsedFirst: boolean } }; now: number };

/** Its row's segments for one shape: model, context, tool calls and time, as the bar has them. */
export function summaryGroups(sub: Subagent, ctx: RowStyle, shape: Shape = SHAPES[0]!): Span[][] {
  const { glyphs, layout } = ctx.settings;
  const groups: Span[][] = [];
  const model = sub.model ?? sub.ended?.model;
  if (model) groups.push(pill(readableModel(model), modelRole(model), glyphs));
  // While it runs, its own context; once it ended, what the whole of it spent.
  const context = sub.ended ? undefined : sub.context;
  if (context && shape.window && context.windowTokens) {
    const bar = meter(1 - context.usedTokens / context.windowTokens, glyphs, layout.meterUsedFirst, shape.cells);
    const left = shape.label ? [{ text: "ctx ", style: { fg: "textMute" } }] : [];
    const used = `${tokens(context.usedTokens)}/${tokens(context.windowTokens)}`;
    groups.push([...left, ...bar.spans, { text: ` ${used}`, style: { fg: bar.role } }]);
  } else if (context) {
    const left = shape.label ? [{ text: "ctx ", style: { fg: "textMute" } }] : [];
    groups.push([...left, { text: tokens(context.usedTokens), style: { fg: "textMute" } }]);
  } else if (sub.ended?.usage) {
    groups.push([{ text: `${tokens(sub.ended.usage.tokens)} tok`, style: { fg: "textMute" } }]);
  }
  const spend = spendOf(sub);
  if (shape.calls && spend?.toolUses) {
    const n = spend.toolUses;
    groups.push([{ text: `${n} call${n === 1 ? "" : "s"}`, style: { fg: "textDim" } }]);
  }
  // The backend's own count while it runs, its ended figure once it ended, else the clock.
  const ms = spend?.durationMs ?? (sub.started === undefined ? undefined : ctx.now - sub.started);
  if (shape.time && ms && ms > 0) groups.push([{ text: seconds(ms), style: { fg: "textDim" } }]);
  return groups;
}

/**
 * Its summary row in `room` cells: the model it runs, the context it fills, its tool calls and its
 * time, keeping the first shape that fits. Empty when there is nothing to say about it yet.
 */
export function subagentSummary(sub: Subagent, ctx: RowStyle, room: number): Line {
  let line: Line = [];
  for (const shape of SHAPES) {
    line = joined(summaryGroups(sub, ctx, shape));
    if (textWidth(line.map((s) => s.text).join("")) <= room) break;
  }
  return line;
}

/** Its heading in `room` cells: a spinner or mark, its description, kind and state. */
export function subagentHead(sub: Subagent, ctx: Ctx, room: number, turnEnded: boolean): Line {
  const { glyphs } = ctx.settings;
  let marker: Span = { text: spinner(glyphs, ctx.now), style: { fg: "accent" } };
  if (sub.ended || asking(sub, ctx)) {
    const fg = sub.ended?.outcome === "failed" ? "error" : "textMute";
    marker = { text: ctx.side === sub.id ? glyphs.expanded : glyphs.collapsed, style: { fg } };
  }
  const said = state(sub, ctx, turnEnded);
  const model = sub.model ?? sub.ended?.model;
  const kind = [sub.type, model && readableModel(model)]
    .filter(Boolean)
    .map((t) => `   ${t}`)
    .join("");
  const name = truncate(
    clean(sub.description) || "a subagent",
    Math.max(8, room - 2 - textWidth(kind) - textWidth(said.text) - 3),
    glyphs.ellipsis,
  );
  const head: Line = [marker, { text: " " }, { text: name, style: { fg: "text", bold: true } }];
  if (kind) {
    const text = truncate(kind, Math.max(0, room - textWidth(name) - 2), glyphs.ellipsis);
    head.push({ text, style: { fg: "textMute" } });
  }
  const used = textWidth(head.map((s) => s.text).join(""));
  if (room - used > 4) {
    head.push({ text: "   " }, { ...said, text: truncate(said.text, room - used - 3, glyphs.ellipsis) });
  }
  return head;
}

/**
 * A subagent as one block: its heading, then a few lines. Open, a few more: what it was asked and
 * its last steps. Its whole stream is read in the side pane.
 */
export function subagentRows(sub: Subagent, ctx: Ctx, width: number, prefix: Span[], rows: Row[], turnEnded: boolean) {
  const { glyphs, layout } = ctx.settings;
  const room = width - textWidth(prefix.map((s) => s.text).join(""));
  const open = subagentOpen(sub, ctx);
  const target = subagentId(sub);
  const head = subagentHead(sub, ctx, room, turnEnded);
  const rule: Span = { text: `${glyphs.nestRule} `, style: { fg: "border" } };
  const body = [...prefix, rule];
  rows.push({ line: [...prefix, ...head], target, menu: sub.call ? { kind: "tool", call: sub.call } : undefined });
  const cost = spent(sub);
  if (cost) {
    rows.push({
      line: [...body, { text: truncate(cost, room - 2, glyphs.ellipsis), style: { fg: "textMute" } }],
      target,
    });
  }
  const asked = open ? clean(plainLine(sub.prompt?.trim().split("\n")[0] ?? "")) : "";
  if (asked) {
    const lead = "asked to ";
    const text = truncate(asked, Math.max(1, room - 2 - lead.length), glyphs.ellipsis);
    rows.push({
      line: [...body, { text: lead, style: { fg: "textMute", italic: true } }, { text, style: { fg: "textDim" } }],
      target,
    });
  }
  const want = open ? OPEN_LINES : layout.subagentLines - 1 - (cost ? 1 : 0);
  let left = Math.max(0, want);
  if (!left) return;
  const report = sub.ended?.summary?.trim();
  let lines: Line[] = [];
  if (report) {
    lines = wrap([{ text: clean(plainLine(report)), style: { fg: "textDim" } }], room - 2);
  } else {
    lines = recent(sub.items, ctx, open ? left : 1).map(([lead, text]) => {
      const cut = truncate(text!.text, Math.max(1, room - 2 - textWidth(lead!.text)), glyphs.ellipsis);
      return [lead!, { ...text!, text: cut }];
    });
  }
  for (const line of lines.slice(0, left)) {
    left--;
    const last = left === 0 && lines.length > want;
    rows.push({ line: [...body, ...(last ? endWith(line, glyphs.ellipsis, room - 2) : line)], target });
  }
}

/** The steps or summary lines an open block shows under what it was asked. */
const OPEN_LINES = 4;

/** A summary cut short ends with an ellipsis. */
function endWith(line: Line, ellipsis: string, room: number): Line {
  const text = line.map((s) => s.text).join("");
  const cut = textWidth(text) < room ? text + ellipsis : truncate(`${text} `, room, ellipsis);
  return [{ ...line[0]!, text: cut }];
}

/** Every subagent in these items, nested ones too, in the order they are drawn. */
export function allSubagents(items: Item[]): Subagent[] {
  return items.flatMap((i) => [...(i.kind === "subagent" ? [i] : []), ...allSubagents(inner(i))]);
}
