// The agent's own questions over the prompt (kb/agent-questions.md): a question at a time, its
// options as rows with another answer to type under them, then a last step that sends.
import type { Item } from "../client/transcript.ts";
import { ANSWER_CHOICE, DISMISS_CHOICE, type QuestionAnswer } from "../protocol.ts";
import * as ed from "./editor.ts";
import { fieldView } from "./field.ts";
import type { Line } from "./grid.ts";
import { chord, chordKey, type Key } from "./keys.ts";
import { editLine } from "./rename.ts";
import { type Effect, openQuestion, openView, type State } from "./state.ts";
import { clean, width as textWidth, truncate } from "./text.ts";

type Question = Item & { kind: "question" };

/** Where the person is in one ask's questions. `at` past the last question is the send step. */
export type AskForm = {
  ask: string;
  at: number;
  row: number;
  picked: string[][];
  other: ed.Editor[];
  typing: boolean;
};

/** The open question when it is the agent's own, with its form, made on first sight. */
export function formOf(state: State): { question: Question; form: AskForm } | undefined {
  const question = openQuestion(openView(state));
  const qs = question?.questions;
  if (!question || !qs) return undefined;
  if (state.askForm?.ask !== question.ask) {
    state.askForm = {
      ask: question.ask,
      at: 0,
      row: 0,
      picked: qs.map(() => []),
      other: qs.map(() => ed.emptyEditor()),
      typing: false,
    };
  }
  return { question, form: state.askForm };
}

/** A send step only where there is more than one thing to say: several questions, or several picks. */
const sendStep = (q: Question) => q.questions!.length > 1 || q.questions!.some((x) => x.multiSelect);

function answers(q: Question, form: AskForm): QuestionAnswer[] {
  return q.questions!.map((_, i) => {
    const other = form.other[i]!.text.trim();
    return { picked: form.picked[i]!, ...(other ? { other } : {}) };
  });
}

const answered = (form: AskForm, i: number) => form.picked[i]!.length > 0 || form.other[i]!.text.trim() !== "";

function send(state: State, q: Question, form: AskForm, effects: Effect[]) {
  if (state.open === undefined) return;
  effects.push({ kind: "answer", session: state.open, ask: q.ask, choice: ANSWER_CHOICE, answers: answers(q, form) });
}

function step(q: Question, form: AskForm, by: number) {
  const last = q.questions!.length - (sendStep(q) ? 0 : 1);
  form.at = Math.max(0, Math.min(last, form.at + by));
  form.row = 0;
  form.typing = false;
}

/** After a pick: on to the next question, or send when this was the last and no send step follows. */
function onward(state: State, q: Question, form: AskForm, effects: Effect[]) {
  if (form.at < q.questions!.length - 1 || sendStep(q)) step(q, form, 1);
  else send(state, q, form, effects);
}

/** Keys while the agent's questions wait. False for a key the form does not take. */
export function formKey(state: State, key: Key, effects: Effect[]): boolean {
  const open = formOf(state);
  if (!open) return false;
  const { question: q, form } = open;
  const actions = state.settings.bindings.get(chord(key)) ?? [];
  const qs = q.questions!;
  if (key.name === "escape" && !key.ctrl && !key.alt) {
    if (form.typing) form.typing = false;
    else if (state.open !== undefined)
      effects.push({ kind: "answer", session: state.open, ask: q.ask, choice: DISMISS_CHOICE });
    return true;
  }
  if (key.name === "tab" && !key.ctrl && !key.alt) {
    step(q, form, key.shift ? -1 : 1);
    return true;
  }
  if (form.at >= qs.length) {
    if (key.name === "enter") {
      const missing = qs.findIndex((_, i) => !answered(form, i));
      if (missing === -1) send(state, q, form, effects);
      else step(q, form, missing - form.at);
    } else if (key.name === "left" || key.name === "up") step(q, form, -1);
    return true;
  }
  const question = qs[form.at]!;
  const otherRow = question.options.length;
  if (form.typing) {
    if (key.name === "enter") {
      form.typing = false;
      if (form.other[form.at]!.text.trim()) {
        if (!question.multiSelect) form.picked[form.at] = [];
        onward(state, q, form, effects);
      }
      return true;
    }
    if (key.name === "up" || key.name === "down") {
      form.typing = false;
    } else {
      const edited = editLine(form.other[form.at]!, key, actions);
      if (edited) form.other[form.at] = edited;
      // One answer to a single question: typed words replace the pick.
      if (!question.multiSelect && form.other[form.at]!.text.trim()) form.picked[form.at] = [];
      return true;
    }
  }
  if (key.name === "up") form.row = (form.row + otherRow) % (otherRow + 1);
  else if (key.name === "down") form.row = (form.row + 1) % (otherRow + 1);
  else if (key.name === "left") step(q, form, -1);
  else if (key.name === "right") step(q, form, 1);
  else if (form.row === otherRow && (key.name === "enter" || (key.text && !key.ctrl && !key.alt))) {
    form.typing = true;
    if (key.name !== "enter") form.other[form.at] = ed.insert(form.other[form.at]!, key.text!);
    if (!question.multiSelect && form.other[form.at]!.text.trim()) form.picked[form.at] = [];
  } else if (key.name === "space" && question.multiSelect) toggle(form, question.options[form.row]!.label);
  else if (key.name === "enter") {
    const label = question.options[form.row]!.label;
    if (question.multiSelect) {
      if (!form.picked[form.at]!.length) toggle(form, label);
      onward(state, q, form, effects);
    } else {
      form.picked[form.at] = [label];
      form.other[form.at] = ed.emptyEditor();
      onward(state, q, form, effects);
    }
  }
  return true;
}

/**
 * A click on the questions: a tab goes to that question, an option picks it as enter does (a
 * multiple choice turns it on or off), another answer starts typing. Other clicks are their key.
 */
export function formClick(state: State, click: string, effects: Effect[]): boolean {
  const open = formOf(state);
  if (!open) return false;
  const { question: q, form } = open;
  const [kind, n] = click.split(":");
  const at = Number(n);
  if (kind === "tab" && Number.isInteger(at)) {
    step(q, form, at - form.at);
    return true;
  }
  if (kind !== "row" || !Number.isInteger(at)) return formKey(state, chordKey(click), effects);
  const question = q.questions![form.at];
  if (!question) return true;
  form.row = at;
  form.typing = false;
  if (question.multiSelect && at < question.options.length) toggle(form, question.options[at]!.label);
  else formKey(state, chordKey("enter"), effects);
  return true;
}

function toggle(form: AskForm, label: string) {
  const now = form.picked[form.at]!;
  form.picked[form.at] = now.includes(label) ? now.filter((l) => l !== label) : [...now, label];
}

/**
 * The panel's lines: the questions as tabs when several, the header and question, a row per option
 * with its description, a row to type another answer, and the keys. A short terminal keeps the
 * rows around the cursor.
 */
export function formLines(state: State, width: number): { lines: Line[]; cursor?: { x: number; y: number } } {
  const open = formOf(state);
  if (!open) return { lines: [] };
  const { question: q, form } = open;
  const { glyphs } = state.settings;
  const qs = q.questions!;
  const fit = (text: string, room: number) => truncate(clean(text), Math.max(1, room), glyphs.ellipsis);
  const lines: Line[] = [];
  if (qs.length > 1 || sendStep(q)) {
    const tabs: Line = [];
    qs.forEach((x, i) => {
      const here = i === form.at;
      tabs.push({
        text: `${answered(form, i) ? glyphs.current : " "}${x.header || `${i + 1}`}`,
        style: { fg: here ? "accent" : "textDim", bold: here },
        click: `tab:${i}`,
      });
      tabs.push({ text: "  " });
    });
    tabs.push({
      text: "send",
      style: { fg: form.at >= qs.length ? "accent" : "textDim", bold: form.at >= qs.length },
      click: `tab:${qs.length}`,
    });
    lines.push(tabs);
  }
  const hint = (text: string): Line => [{ text: fit(text, width), style: { fg: "textMute" } }];
  if (form.at >= qs.length) {
    qs.forEach((x, i) => {
      const a = answers(q, form)[i]!;
      const said = [...a.picked, ...(a.other ? [a.other] : [])].join(", ") || "no answer yet";
      lines.push([
        {
          text: fit(`${x.header || x.question}  `, Math.floor(width / 3)),
          style: { fg: "textDim" },
          click: `tab:${i}`,
        },
        {
          text: fit(said, width - Math.floor(width / 3) - 2),
          style: { fg: answered(form, i) ? "text" : "warn" },
          click: `tab:${i}`,
        },
      ]);
    });
    lines.push([
      { text: fit("enter - send", width), style: { fg: "textMute" }, click: "enter" },
      { text: fit("   shift+tab - back   esc - dismiss", width - 12), style: { fg: "textMute" } },
    ]);
    return { lines };
  }
  const question = qs[form.at]!;
  const head = question.header ? `${question.header}  ` : "";
  lines.push([
    { text: `${glyphs.question} ${head}`, style: { fg: "warn", bold: true } },
    { text: fit(question.question, width - textWidth(`${glyphs.question} ${head}`)), style: { fg: "warn" } },
  ]);
  const rows: Line[] = question.options.map((o, i) => {
    const here = i === form.row;
    const mark = question.multiSelect ? (form.picked[form.at]!.includes(o.label) ? "[x] " : "[ ] ") : "";
    const lead = `${here ? glyphs.prompt : " "} ${mark}`;
    const label = fit(o.label, width - textWidth(lead));
    const room = width - textWidth(lead) - textWidth(label) - 2;
    const click = `row:${i}`;
    return [
      { text: lead, style: { fg: "accent" }, click },
      { text: label, style: { fg: here ? "accent" : "text", bold: here }, click },
      ...(room > 6 && o.description
        ? [{ text: `  ${fit(o.description, room)}`, style: { fg: "textMute" }, click }]
        : []),
    ];
  });
  const typed = form.other[form.at]!;
  const otherHere = form.row === question.options.length;
  const lead = `${otherHere ? glyphs.prompt : " "} `;
  // Scrolled, not wrapped: a taller row would push the options out of a short panel.
  const field = fieldView(typed, Math.max(4, width - textWidth(lead)), glyphs.ellipsis);
  const other = `row:${question.options.length}`;
  rows.push([
    { text: lead, style: { fg: "accent" }, click: other },
    ...(typed.text || form.typing
      ? field.spans.map((s) => ({ ...s, click: other }))
      : [{ text: "another answer", style: { fg: otherHere ? "accent" : "textMute" }, click: other }]),
  ]);
  // A short terminal shows as many rows as leave the conversation its least, around the cursor.
  const room = Math.max(2, state.size.height - 14);
  const first = Math.max(0, Math.min(form.row - Math.floor(room / 2), rows.length - room));
  const shown = rows.slice(first, first + room);
  const top = lines.length;
  lines.push(...shown);
  const keys = form.typing
    ? "enter - done   esc - stop typing"
    : `${question.multiSelect ? "space - pick   enter - next" : "enter - choose"}   ${qs.length > 1 ? "tab - next question   " : ""}esc - dismiss`;
  lines.push(hint(keys));
  const cursor =
    form.typing && otherHere
      ? {
          x: textWidth(lead) + field.cursor,
          y: top + form.row - first,
        }
      : undefined;
  return { lines, ...(cursor ? { cursor } : {}) };
}
