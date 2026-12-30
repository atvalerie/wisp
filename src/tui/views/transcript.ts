import { agentName } from "../../client/accounts.ts";
import { earlierText } from "../../client/earlier.ts";
import { compactedHow, linkedText, peerHead, peerWay, rewoundText } from "../../client/landmarks.ts";
import type { Item, Subagent, Transcript, Turn } from "../../client/transcript.ts";
import { sizeText } from "../../files/names.ts";
import type { Actor, PeerSession } from "../../protocol.ts";
import { decor } from "../copy-marks.ts";
import type { Line, Span } from "../grid.ts";
import { wrap } from "../inline.ts";
import type { Box } from "../kitty.ts";
import { codeLines, markdown, preformatted } from "../markdown.ts";
import type { Settings } from "../settings.ts";
import type { Graphics, Landmark } from "../state.ts";
import type { Target } from "../targets.ts";
import { clean, width as textWidth, truncate } from "../text.ts";
import { cost, pill, seconds, speed, spinner, tokens } from "./parts.ts";
import { promptPictures } from "./prompt-pictures.ts";
import { gap, type Kind, kindOf } from "./spacing.ts";
import { subagentRows } from "./subagent.ts";
import { answerRows, type Question, questionBlock, toolRows } from "./tool.ts";

/** `target` is what a left click toggles. `menu` is what a right click offers actions for. */
export type Row = { line: Line; target?: string; menu?: Target; image?: Box & { row: number } };

export type Ctx = {
  settings: Settings;
  me: string;
  now: number;
  expanded: Set<string>;
  folded: Set<string>;
  /** Expanded calls shown without the line cap. */
  full?: Set<string>;
  graphics: Graphics;
  /** This turn's questions by the call they ask about, shown with that call. */
  questions?: Map<string, Question>;
  marks?: Landmark[];
  /** Subagent blocks start open: `[layout] subagentsOpen`, or the toggle for all. `expanded` flips one. */
  subagentsOpen?: boolean;
  /** The subagent read in the side pane, marked open where its block is. */
  side?: string;
  /** The turn drawn has ended: a subagent still running there runs in the background. */
  turnEnded?: boolean;
  /** The outlined turns are being loaded whole. */
  loadingEarlier?: boolean;
  /** Each subagent's description by id, for saying who asks. */
  subagentNames?: Map<string, string>;
  /** The account label a turn's response is shown with, if responses are labelled. */
  account?: (turn: Turn) => string | undefined;
  /** The agent a turn is of, in a session where two have had turns. */
  speaker?: (turn: Turn) => string | undefined;
};

export type Push = (line: Line, extra?: Partial<Row>) => void;

/** The target of the row standing for outlined turns. */
export const EARLIER = "earlier";

const cache = new WeakMap<object, { key: string; settings: Settings; rows: Row[] }>();

/** An item's rows, laid out again only when `key` or the settings change. Streaming text grows in place. */
export function memo(item: object, key: string, settings: Settings, make: () => Row[]): Row[] {
  const hit = cache.get(item);
  if (hit && hit.key === key && hit.settings === settings) return hit.rows;
  const rows = make();
  cache.set(item, { key, settings, rows });
  return rows;
}

/** Every row of a session's transcript at `width` cells. The pane shows a window of them. */
export function transcriptRows(t: Transcript, ctx: Ctx, width: number): Row[] {
  const rows: Row[] = [];
  // Before the first turn: a rewind to the first prompt leaves only its own line.
  const leading = (ctx.marks ?? []).filter((c) => c.turn === -1);
  for (const c of leading) rows.push(...markRows(c, width, ctx.settings.glyphs));
  if (leading.length && t.turns.length) rows.push({ line: [] });
  // Outlined turns are one row, a click or a scroll up loads them (kb/attach-outline.md).
  const outlined = t.outlined().length;
  if (outlined) {
    const text = earlierText(outlined, !!ctx.loadingEarlier);
    rows.push({ line: [{ text, style: { fg: "textMute" } }], target: EARLIER }, { line: [] });
  }
  t.whole().forEach((turn, n) => {
    if (n > 0) rows.push({ line: [] });
    turnRows(turn, ctx, width, rows);
  });
  for (const agent of Object.values(t.agents)) {
    if ((agent.state === "failed" || agent.state === "needs_login") && agent.message) {
      const failed = agent.state === "failed";
      const text = `${agentName(agent.backend)} ${failed ? "failed" : "needs login"}: ${clean(agent.message)}`;
      rows.push({ line: [] });
      for (const line of wrap([{ text, style: { fg: failed ? "error" : "warn" } }], width)) rows.push({ line });
    }
  }
  return rows;
}

function turnRows(turn: Turn, ctx: Ctx, width: number, rows: Row[]) {
  const { glyphs } = ctx.settings;
  const to = ctx.speaker?.(turn);
  rows.push(
    ...memo(turn, `${width} ${to ?? ""}`, ctx.settings, () =>
      promptRows({ seq: turn.seq, by: turn.by, text: turn.prompt, from: turn.from }, width, glyphs, to),
    ),
    ...promptPictures(turn, ctx, width),
  );
  const questions = new Map<string, Question>();
  const calls = new Set<string>();
  const subagentNames = new Map<string, string>();
  collect(turn.items, questions, calls, subagentNames);
  const turnCtx = { ...ctx, questions, subagentNames, turnEnded: !!turn.ended };
  const shown = (items: Item[]) => items.filter((i) => !(i.kind === "question" && calls.has(i.call)));
  let from = 0;
  let previous: Kind = "prompt";
  for (const c of (ctx.marks ?? []).filter((c) => c.turn === turn.seq)) {
    previous = itemsRows(shown(turn.items.slice(from, c.at)), turnCtx, width, [], rows, previous);
    if (gap(previous, "block")) rows.push({ line: [] });
    rows.push(...markRows(c, width, glyphs));
    previous = "block";
    from = c.at;
  }
  itemsRows(shown(turn.items.slice(from)), turnCtx, width, [], rows, previous);
  if (!turn.ended) {
    const what = turn.cancelRequested ? "cancelling" : "working";
    const by = ctx.account?.(turn);
    const line: Line = [
      { text: spinner(glyphs, ctx.now), style: { fg: "accent" } },
      { text: ` ${what}`, style: { fg: "textMute" } },
    ];
    if (by) line.push({ text: `   ${by}`, style: { fg: "textMute" } });
    rows.push({ line: [] }, { line });
    return;
  }
  const end = endLine(turn, width, glyphs, ctx.account?.(turn));
  if (end.length) rows.push({ line: [] }, { line: end });
}

/** A person's prompt under their name and device, and the agent it went to when two have had turns. One the agent started itself shows why, quietly. */
function promptRows(
  prompt: { seq: number; by: Actor; text: string; from?: PeerSession | undefined },
  width: number,
  glyphs: Settings["glyphs"],
  to: string | undefined,
): Row[] {
  const { by } = prompt;
  const menu = { kind: "prompt" as const, seq: prompt.seq };
  if (prompt.from)
    return peerRows(peerHead(peerWay(prompt.from), prompt.from.title), prompt.text, width).map((line) => ({
      line,
      menu,
    }));
  if (by.kind === "agent") {
    // One row: what woke the agent is often a whole shell command. The menu copies it in full.
    const text = truncate(clean(prompt.text).replace(/\s+/g, " ").trim(), width, "…");
    return [{ line: [{ text, style: { fg: "textMute" } }], menu }];
  }
  const device = by.kind === "user" ? by.device : undefined;
  const head = [
    ...pill(by.kind === "user" ? by.name : "wisp", "accent2", glyphs),
    ...(device ? [{ text: ` from ${device.name}`, style: { fg: "textMute" } }] : []),
    ...(to ? [{ text: ` to ${to}`, style: { fg: "textMute" } }] : []),
  ];
  const indent = textWidth(head.map((s) => s.text).join("")) + 1;
  // The head and the indent under it are drawing: a copy takes the prompt as typed.
  const first = [...head, { text: " " }].map(decor);
  const lines = paragraphs(prompt.text, width, first, [decor({ text: " ".repeat(indent) })]);
  return lines.map((line) => ({ line, menu }));
}

/** A prompt keeps the line breaks it was typed with: each of its lines wraps on its own, under the same indent. */
function paragraphs(text: string, width: number, first: Line, rest: Line): Line[] {
  return clean(text)
    .split("\n")
    .flatMap((part, i) => wrap([{ text: part }], width, i ? rest : first, rest));
}

/** A message between sessions: a quiet head saying which way and which session, its text dim under it. */
function peerRows(head: string, text: string, width: number): Line[] {
  const said = clean(text)
    .split("\n")
    .flatMap((part) => wrap([{ text: part, style: { fg: "textDim" } }], width));
  return [[{ text: truncate(clean(head), width, "…"), style: { fg: "textMute" } }], ...said];
}

/** A landmark's rows: a message this session sent, or a rule with what happened. */
function markRows(c: Landmark, width: number, glyphs: Settings["glyphs"]): Row[] {
  if (c.kind === "sent") return peerRows(peerHead("to", c.title, c.held), c.text, width).map((line) => ({ line }));
  return [{ line: markLine(c, width, glyphs) }];
}

/** A rule with what happened in it: a compaction, a profile the core moved to, or lost context. */
function markLine(c: Landmark, width: number, glyphs: Settings["glyphs"]): Line {
  const said = markText(c);
  const text = truncate(` ${said} `, Math.max(1, width - 4), glyphs.ellipsis);
  return [
    { text: glyphs.rule.repeat(2), style: { fg: "border" } },
    { text, style: { fg: c.kind === "fresh" ? "warn" : "textMute" } },
    { text: glyphs.rule.repeat(Math.max(0, width - 2 - textWidth(text))), style: { fg: "border" } },
  ];
}

function markText(c: Landmark): string {
  if (c.kind === "compacted") {
    const sizes = c.tokensAfter
      ? `${tokens(c.tokensBefore)} to ${tokens(c.tokensAfter)}`
      : `from ${tokens(c.tokensBefore)}`;
    return `compacted ${compactedHow(c)}  ${sizes}`;
  }
  if (c.kind === "profile") return `profile ${c.profile}   ${clean(c.reason)}`;
  if (c.kind === "file") return `${clean(c.from)} sent ${clean(c.name)}   ${sizeText(c.bytes)}   ${clean(c.path)}`;
  if (c.kind === "rewound") return clean(rewoundText(c));
  if (c.kind === "linked") return clean(linkedText(c.title));
  if (c.kind === "sent") return clean(peerHead("to", c.title, c.held));
  return `context not carried over   ${clean(c.reason)}`;
}

/**
 * The turn's questions by call, and the calls drawn with their question. A call inside a subagent
 * is not drawn in the transcript, so its question stands at the top of the turn.
 */
export function collect(
  items: Item[],
  questions: Map<string, Question>,
  calls: Set<string>,
  names: Map<string, string>,
  shown = true,
) {
  for (const item of items) {
    if (item.kind === "question") questions.set(item.call, item);
    if (item.kind === "tool") {
      if (shown) calls.add(item.call);
      collect(item.children, questions, calls, names, shown);
    }
    if (item.kind === "subagent") {
      names.set(item.id, item.description);
      collect(item.items, questions, calls, names, false);
    }
  }
}

/** Items in order, with the blank rows `gap` asks for between neighbours. */
export function itemsRows(
  items: Item[],
  ctx: Ctx,
  width: number,
  prefix: Span[],
  rows: Row[],
  before: Kind = "step",
): Kind {
  let previous = before;
  for (const item of items) {
    let subagents: Subagent[] = [];
    if (item.kind === "subagent") subagents = [item];
    else if (item.kind === "tool") subagents = item.children.filter((c) => c.kind === "subagent");
    if (subagents.length) {
      if (gap(previous, "block")) rows.push({ line: prefix.length ? [...prefix] : [] });
      const rest = item.kind === "tool" ? item.children.filter((c) => c.kind !== "subagent") : [];
      for (const sub of subagents) subagentRows(sub, ctx, width, prefix, rows, !!ctx.turnEnded);
      if (rest.length) itemsRows(rest, ctx, width, prefix, rows, "block");
      previous = "block";
      continue;
    }
    const kind = kindOf(item, ctx.expanded);
    if (gap(previous, kind)) rows.push({ line: prefix.length ? [...prefix] : [] });
    const own = memo(item, keyOf(item, ctx, width, prefix), ctx.settings, () => {
      const out: Row[] = [];
      itemRows(item, ctx, width, prefix, out);
      if (item.kind === "tool") {
        for (const row of out) row.menu ??= { kind: "tool", call: item.call };
      }
      return out;
    });
    for (const row of own) rows.push(row);
    if (item.kind === "tool" && item.children.length) {
      const nest: Span[] = [...prefix, { text: `${ctx.settings.glyphs.nestRule} `, style: { fg: "border" } }];
      if (!ctx.folded.has(item.call)) {
        itemsRows(item.children, ctx, width, nest, rows, "start");
      } else {
        const n = item.children.length;
        const steps = `${ctx.settings.glyphs.collapsed} ${n} step${n === 1 ? "" : "s"}`;
        rows.push({ line: [...nest, { text: steps, style: { fg: "textMute" } }], target: `fold:${item.call}` });
      }
    }
    previous = kind;
  }
  return previous;
}

/** What a finished turn ended with and spent, then the account that answered. */
function endLine(turn: Turn, width: number, glyphs: Settings["glyphs"], account?: string): Line {
  const end = turn.ended!;
  const parts: Span[] = [];
  if (end.reason !== "completed") {
    const text = end.reason + (end.message ? `: ${clean(end.message)}` : "");
    parts.push({ text, style: { fg: end.reason === "failed" ? "error" : "textDim" } });
  }
  const u = end.usage;
  const spent = u && (u.input || u.output || u.cacheRead || u.cacheWrite || u.costUsd);
  if (u && spent) {
    parts.push({ text: seconds(u.durationMs), style: { fg: "textMute" } });
    const text = `${tokens(u.input + u.cacheRead + u.cacheWrite)} in  ${tokens(u.output)} out`;
    parts.push({ text, style: { fg: "textMute" } });
    const rate = speed(u.streamed);
    if (rate) parts.push({ text: rate, style: { fg: "textMute" } });
    if (u.costUsd !== undefined) parts.push({ text: cost(u.costUsd), style: { fg: "textMute" } });
  }
  if (account) parts.push({ text: account, style: { fg: "textMute" } });
  const line = parts.flatMap((p, i) => (i ? [{ text: "   " }, p] : [p]));
  let used = 0;
  return line.map((s) => {
    const room = Math.max(0, width - used);
    const text = truncate(s.text, room, glyphs.ellipsis);
    used += textWidth(text);
    return { ...s, text };
  });
}

/** What an item's own rows depend on besides its identity and the settings. */
function keyOf(item: Item, ctx: Ctx, width: number, prefix: Span[]): string {
  const base = `${width}|${prefix.length}`;
  switch (item.kind) {
    case "message":
      return `${base}|${item.text.length}`;
    case "thinking":
      return `${base}|${item.text.length}|${thinkingShown(item.id, ctx)}`;
    case "question":
      return `${base}|${item.answer}|${item.subagent !== undefined && ctx.subagentNames?.get(item.subagent)}`;
    case "subagent":
      return `${base}|${ctx.now}`;
    case "prompt":
      return `${base}|${ctx.graphics.supported}`;
    case "tool": {
      const r = item.result;
      const q = ctx.questions?.get(item.call);
      const g = ctx.graphics;
      const images = r?.images?.map((i) => g.files.get(i)?.stamp).join() ?? "";
      const state = r ? `${r.ok}|${r.text.length}|${r.denied?.reason}|${images}` : `${Math.floor(ctx.now / 80)}`;
      const open = `${ctx.expanded.has(item.call)}|${ctx.full?.has(item.call)}`;
      const answer = q ? `${q.answer}` : "-";
      return `${base}|${state}|${open}|${answer}|${g.supported}|${g.cell.width}x${g.cell.height}`;
    }
  }
}

/** `expanded` flips a block from `[layout] thinkingOpen`, as it does a subagent's from `subagentsOpen`. */
const thinkingShown = (id: string, ctx: Ctx) => ctx.expanded.has(id) !== !!ctx.settings.layout.thinkingOpen;

function itemRows(item: Item, ctx: Ctx, width: number, prefix: Span[], rows: Row[]) {
  const { glyphs } = ctx.settings;
  const inner = width - textWidth(prefix.map((s) => s.text).join(""));
  const push: Push = (line, extra = {}) => rows.push({ line: [...prefix, ...line], ...extra });
  switch (item.kind) {
    case "message": {
      const cap = ctx.settings.layout.proseWidth;
      const prose = cap > 0 ? Math.min(inner, cap) : inner;
      const lines = item.plain ? preformatted(item.text, inner) : markdown(item.text, prose, glyphs, {}, inner - prose);
      for (const line of lines) {
        const code = codeLines.get(line);
        if (!line.some((s) => s.text.trim())) push(line);
        else push(line, { menu: { kind: "message", id: item.id, ...(code === undefined ? {} : { code }) } });
      }
      return;
    }
    case "thinking": {
      const open = thinkingShown(item.id, ctx);
      let count = 1;
      for (let at = item.text.indexOf("\n"); at !== -1; at = item.text.indexOf("\n", at + 1)) count++;
      push(
        [
          { text: `${glyphs.thinking} thinking`, style: { fg: "textMute", italic: true } },
          { text: `   ${count} line${count === 1 ? "" : "s"}`, style: { fg: "textMute" } },
        ],
        { target: item.id },
      );
      if (open) {
        for (const line of markdown(item.text, inner - 2, glyphs, { fg: "textMute" }))
          push([decor({ text: "  " }), ...line], { target: item.id });
      }
      return;
    }
    case "tool":
      return toolRows(item, ctx, width, prefix, rows);
    // A prompt the agent took between tool calls, where it took it.
    case "prompt": {
      for (const row of promptRows(item, inner, glyphs, undefined)) push(row.line, { menu: row.menu });
      for (const row of promptPictures(item, ctx, inner)) push(row.line, row);
      return;
    }
    case "question": {
      if (item.answer === undefined) return questionBlock(item, ctx, inner, push);
      let label = "withdrawn";
      if (item.answer !== null) label = item.choices.find((c) => c.id === item.answer)?.label ?? item.answer;
      if (item.questions && item.answer !== null) label = item.answers ? "answered" : "dismissed";
      const title = truncate(
        `${glyphs.question} ${clean(item.title)}`,
        Math.max(1, inner - textWidth(label) - 3),
        glyphs.ellipsis,
      );
      push([
        { text: title, style: { fg: "textDim" } },
        { text: `   ${label}`, style: { fg: "textMute" } },
      ]);
      if (item.questions && item.answers)
        for (const row of answerRows(item.questions, item.answers, inner - 2, glyphs.ellipsis))
          push([{ text: "  " }, ...row]);
      return;
    }
  }
}
