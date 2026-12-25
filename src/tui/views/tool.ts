import type { Item } from "../../client/transcript.ts";
import type { AskQuestion, QuestionAnswer } from "../../protocol.ts";
import { decor } from "../copy-marks.ts";
import type { Line, Span } from "../grid.ts";
import { wrap } from "../inline.ts";
import { fit } from "../kitty.ts";
import { pendingSummary, summary } from "../summaries.ts";
import { clean, width as textWidth, truncate } from "../text.ts";
import { choiceLabel, PLAN_TOOL } from "./choice.ts";
import { expandedRows } from "./expanded.ts";
import { spinner } from "./parts.ts";
import type { Ctx, Push, Row } from "./transcript.ts";

export type { Question } from "./choice.ts";
export { choiceLabel };

import type { Question } from "./choice.ts";

/** A tool call's line, its question or answer, and when expanded its input and output. Not its children. */
export function toolRows(item: Item & { kind: "tool" }, ctx: Ctx, width: number, prefix: Span[], rows: Row[]) {
  const { glyphs, layout } = ctx.settings;
  const inner = width - textWidth(prefix.map((s) => s.text).join(""));
  const push: Push = (line, extra = {}) => rows.push({ line: [...prefix, ...line], ...extra });
  const open = ctx.expanded.has(item.call);
  const result = item.result;
  const question = ctx.questions?.get(item.call);
  const choice = question?.choices.find((c) => c.id === question.answer);
  const denied = result?.denied;
  const asks = question?.questions;
  const rejected = (choice?.kind === "reject" && !asks) || !!denied;
  const failed = result && !result.ok && !rejected;
  const markerWidth = Math.max(...[glyphs.collapsed, glyphs.expanded, ...glyphs.spinner].map(textWidth));
  const markerText = !result ? spinner(glyphs, ctx.now) : open ? glyphs.expanded : glyphs.collapsed;
  let markerFg = "textMute";
  if (!result) markerFg = question?.answer === undefined && question ? "warn" : "accent";
  else if (failed) markerFg = "error";
  else if (rejected) markerFg = "warn";
  const marker = { text: markerText + " ".repeat(markerWidth - textWidth(markerText)), style: { fg: markerFg } };
  const title = truncate(clean(item.title), Math.max(1, inner - 2), glyphs.ellipsis);
  let titleFg = "text";
  if (failed) titleFg = "error";
  else if (rejected) titleFg = "textDim";
  const head: Line = [marker, { text: " " }, { text: title, style: { fg: titleFg } }];
  const room = inner - textWidth(title) - 5;
  const tail = (text: string, fg: string, max: number) => {
    if (text && room > 4)
      head.push({ text: `   ${truncate(text, Math.min(room, max), glyphs.ellipsis)}`, style: { fg } });
  };
  if (denied) {
    tail(["denied", denied.reason && clean(denied.reason)].filter(Boolean).join(": "), "warn", layout.failureWidth);
  } else if (rejected) {
    tail("rejected by you", "warn", layout.summaryWidth);
  } else if (question && question.answer === null) {
    tail("withdrawn", "textMute", layout.summaryWidth);
  } else if (asks && question.answer !== undefined) {
    tail(question.answers ? "answered" : "dismissed", "textMute", layout.summaryWidth);
  } else if (result && !open) {
    const text = result.text;
    if (failed) {
      tail(clean(firstLine(text)), "error", layout.failureWidth);
    } else {
      let answered = "";
      if (choice?.kind === "allow_always") answered = "always allowed";
      else if (choice) answered = glyphs.allowed;
      const said = clean(summary(item.name, item.input, text, glyphs, result.images, result.change)).trim();
      tail([answered, said].filter(Boolean).join("  "), "textMute", layout.summaryWidth);
    }
  } else if (!result && !open && pendingSummary(item.name, item.input, glyphs)) {
    tail(pendingSummary(item.name, item.input, glyphs), "textMute", layout.summaryWidth);
  } else if (choice?.kind === "allow_always") {
    tail("always allowed", "textMute", layout.summaryWidth);
  }
  push(head, { target: item.call });
  const pad: Span = { text: "  " };
  if (asks && question.answers) {
    for (const row of answerRows(asks, question.answers, inner - 2, glyphs.ellipsis)) push([pad, ...row]);
  }
  const asking = question && question.answer === undefined;
  const plan = asking && item.name === PLAN_TOOL;
  if (open || plan) {
    // A click anywhere in the open block closes it, except on its own targets such as "show all".
    for (const row of expandedRows(item, ctx, inner - 2)) push([pad, ...row.line], { target: row.target ?? item.call });
  }
  if (asking) questionBlock(question, ctx, inner, push, item.name);
  for (const image of result?.images ?? []) {
    const menu = { kind: "image" as const, path: image.path };
    const box = fit(image, ctx.graphics, Math.min(inner - 2, layout.imageMaxCols), layout.imageMaxRows);
    if (!box) {
      const size = image.width && image.height ? `${image.width}${glyphs.times}${image.height}  ` : "";
      const text = truncate(`image ${size}${image.path}`, inner - 2, glyphs.ellipsis);
      push([pad, { text, style: { fg: "textMute" } }], { menu });
      continue;
    }
    for (let row = 0; row < box.rows; row++) push([pad], { image: { ...box, row }, menu });
  }
}

/** Each question's short header and what was answered. */
export function answerRows(asks: AskQuestion[], answers: QuestionAnswer[], width: number, ellipsis: string): Line[] {
  return asks.map((q, i) => {
    const a = answers[i];
    const said = a ? [...a.picked, ...(a.other ? [a.other] : [])].join(", ") : "";
    const name = truncate(clean(q.header || q.question), Math.max(1, Math.floor(width / 3)), ellipsis);
    return [
      { text: `${name}  `, style: { fg: "textDim" } },
      { text: truncate(clean(said), Math.max(1, width - textWidth(name) - 2), ellipsis), style: { fg: "text" } },
    ];
  });
}

/** An open question: a `warn` block with the title and the keys that answer it. */
export function questionBlock(item: Question, ctx: Ctx, inner: number, push: Push, tool?: string) {
  const { glyphs, keys, strings } = ctx.settings;
  const rule: Span = decor({ text: `${glyphs.ruleVertical} `, style: { fg: "warn" } });
  // The agent's own questions are answered in the panel over the prompt: no keys here.
  const titles = item.questions?.map((q) => q.question) ?? [item.title];
  for (const said of titles) {
    const title = [{ text: `${glyphs.question} ${clean(said)}`, style: { fg: "warn", bold: true } }];
    for (const line of wrap(title, inner - 2)) push([rule, ...line]);
  }
  if (item.subagent !== undefined) {
    const name = clean(ctx.subagentNames?.get(item.subagent) || "") || "a subagent";
    const text = truncate(`asked by the subagent ${name}`, inner - 2, glyphs.ellipsis);
    push([rule, { text, style: { fg: "textDim" } }]);
  }
  if (item.questions) return;
  const hints = item.choices.flatMap((c, i) => {
    let bound = keys.answerReject;
    if (c.kind === "allow") bound = keys.answerAllow;
    else if (c.kind === "allow_always") bound = keys.answerAlways;
    const chord = bound[0] ?? "";
    return [
      ...(i ? [{ text: "   " }] : []),
      { text: chord, style: { fg: "warn", bold: true } },
      { text: ` ${choiceLabel(strings, item, c, tool)}`, style: { fg: "text" } },
    ];
  });
  for (const line of wrap(hints, inner - 2)) push([rule, ...line]);
}

function firstLine(text: string): string {
  const trimmed = text.trimStart();
  const end = trimmed.indexOf("\n");
  return end === -1 ? trimmed : trimmed.slice(0, end);
}
