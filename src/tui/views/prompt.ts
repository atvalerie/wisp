import { formLines } from "../ask-form.ts";
import { layout } from "../editor.ts";
import { offerLine } from "../file-offers.ts";
import type { Line } from "../grid.ts";
import { noteEditHead } from "../note.ts";
import { openQuestion, openView, running, type State } from "../state.ts";
import { clean, width as textWidth, truncate } from "../text.ts";
import { choiceLabel } from "./tool.ts";

export function promptBox(state: State, width: number): { lines: Line[]; cursor?: { x: number; y: number } } {
  const { glyphs, keys, strings, layout: settings } = state.settings;
  const view = openView(state);
  const question = openQuestion(view);
  if (question?.questions) return formLines(state, width);
  if (question) {
    const head: Line = [{ text: `${glyphs.question} `, style: { fg: "warn", bold: true } }];
    const hints: Line = question.choices.flatMap((c) => {
      let bound = keys.answerReject;
      if (c.kind === "allow") bound = keys.answerAllow;
      else if (c.kind === "allow_always") bound = keys.answerAlways;
      const chord = bound[0] ?? "";
      return [
        { text: chord, style: { fg: "warn", bold: true }, click: chord },
        { text: ` ${choiceLabel(strings, question, c)}`, style: { fg: "text" }, click: chord },
        { text: "   " },
      ];
    });
    const room = width - 2 - textWidth(hints.map((s) => s.text).join(""));
    const line: Line = [...head];
    if (room > 8)
      line.push({ text: `${truncate(clean(question.title), room - 3, glyphs.ellipsis)}   `, style: { fg: "warn" } });
    return { lines: [[...line, ...hints]] };
  }
  if (state.fileOffers?.length) return { lines: [offerLine(state, width)] };
  const lead = textWidth(glyphs.prompt) + 1;
  const inner = Math.max(1, width - lead);
  const head = state.noteEdit ? [noteEditHead(state)] : [];
  if (!state.editor.text && head.length) {
    return { lines: [...head, [{ text: `${glyphs.prompt} `, style: { fg: "accent" } }]], cursor: { x: lead, y: 1 } };
  }
  if (!state.editor.text) {
    let hint = "";
    if (running(view)) hint = `${keys.cancel[0] ?? ""} - cancel`;
    else if (!view && !state.sessions.length)
      hint = `${keys.send[0] ?? ""} - send   ${keys.newline[0] ?? ""} - new line`;
    const line: Line = [
      { text: `${glyphs.prompt} `, style: { fg: "accent" } },
      { text: truncate(hint, inner, glyphs.ellipsis), style: { fg: "textMute" } },
    ];
    return { lines: [line], cursor: { x: lead, y: 0 } };
  }
  const max = Math.max(1, settings.promptMaxLines);
  const { rows, row, col } = layout(state.editor, inner, max);
  const top = Math.max(0, Math.min(row - max + 1, rows.length - max));
  const shown = rows.slice(top, top + max);
  const lines = shown.map(
    (r, i): Line => [
      { text: top + i === 0 ? `${glyphs.prompt} ` : " ".repeat(lead), style: { fg: "accent" } },
      { text: r.text, style: { fg: "text" } },
    ],
  );
  return { lines: [...head, ...lines], cursor: { x: lead + col, y: row - top + head.length } };
}
