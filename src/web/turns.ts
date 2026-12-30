import { responseNamer } from "../client/accounts.ts";
import { compactedHow, type Landmark, linkedText, peerHead, peerWay, rewoundText } from "../client/landmarks.ts";
import { plainLine } from "../client/plain.ts";
import { type Item, inner, type Subagent, type Turn } from "../client/transcript.ts";
import type { Profile } from "../protocol.ts";
import { DEFAULTS } from "../tui/defaults.ts";
import { cost, readableModel, seconds, speed, tokens } from "../tui/views/parts.ts";
import { summaryGroups } from "../tui/views/subagent.ts";
import { choiceText, consequence } from "./ask-card.ts";
import { questionsForm } from "./ask-form.ts";
import { h } from "./dom.ts";
import { sizeText } from "./files.ts";
import { linked, markdown, spans } from "./markdown.ts";
import { pictureEls } from "./pictures.ts";
import type { FileMark } from "./state.ts";
import { toolEl } from "./tool.ts";

export { diff } from "./tool.ts";

const { layout } = DEFAULTS;

/** An answer's own Markdown, for its copy button: what the terminal's copy gives too. */
export const answers = new WeakMap<Element, string>();

export type TurnContext = {
  unfolded: Set<string>;
  profiles: Profile[];
  /** The agent a turn is of, in a session where two have had turns. */
  speaker?: (turn: Turn) => string | undefined;
  marks: (Landmark | FileMark)[];
  me?: string;
  names?: Map<string, string>;
  /** The turn's tool names by call, for a question's words. */
  tools?: Map<string, string>;
  /** The turn's questions by the call they ask about. */
  asks?: Map<string, Item & { kind: "question" }>;
};

function tool(item: Item & { kind: "tool" }, ctx: TurnContext): HTMLElement {
  const ask = ctx.asks?.get(item.call);
  const choice = ask?.choices.find((c) => c.id === ask.answer)?.kind;
  // A plan waiting for a decision shows open, as the terminal shows it.
  const open = ctx.unfolded.has(item.call) || (item.name === "ExitPlanMode" && !!ask && ask.answer === undefined);
  return toolEl(item, open, choice, open ? item.children.map((c) => itemEl(c, ctx)) : []);
}

function subagentState(e: Subagent["ended"], ended: boolean): string {
  if (!e) return ended ? "working in the background" : "working";
  if (e.outcome === "completed") return "done";
  return `${e.outcome}${e.message ? `: ${e.message}` : ""}`;
}

function subagentClass(e: Subagent["ended"]): string {
  if (!e) return "running";
  if (e.outcome === "completed") return "ok";
  if (e.outcome === "failed") return "failed";
  return "denied";
}

function doingNow(last: Item | undefined): string | undefined {
  if (!last) return "";
  if (last.kind === "tool") return last.title;
  if (last.kind === "subagent") return last.description;
  if (last.kind === "message") return last.text.trim().split("\n").at(-1);
  return "thinking";
}

function subagent(sub: Subagent, ctx: TurnContext, ended: boolean): HTMLElement {
  const id = `sub-${sub.id}`;
  const e = sub.ended;
  const state = subagentState(e, ended);
  const cls = subagentClass(e);
  const u = e?.usage;
  const model = sub.model ?? e?.model;
  const spent = [u && `${tokens(u.tokens)} tokens`, u && `${u.toolUses} tool calls`, u && seconds(u.durationMs)]
    .filter(Boolean)
    .join("   ");
  const last = [...sub.items].reverse().find((i) => i.kind !== "question");
  const now = e ? "" : doingNow(last);
  const open = ctx.unfolded.has(id);
  return h(
    "details",
    { class: `subagent ${cls}`, "data-fold": id, open },
    h(
      "summary",
      {},
      h(
        "span",
        { class: "sub-head" },
        !e && h("span", { class: "spin" }),
        h("span", { class: "sub-name", text: sub.description || "a subagent" }),
        sub.type && h("span", { class: "c-textMute", text: ` ${sub.type}` }),
        model && h("span", { class: "c-textMute", text: ` ${readableModel(model)}` }),
      ),
      h("span", { class: `tool-state ${cls}`, text: state }),
      !open && spent && h("span", { class: "sub-line c-textMute", text: spent }),
      !open &&
        (e?.summary || now) &&
        h("span", { class: "sub-line c-textDim", text: e?.summary ? plainLine(e.summary) : now }),
    ),
    open && subagentRow(sub),
    open && sub.prompt
      ? h(
          "div",
          { class: "sub-prompt" },
          h("span", { class: "c-textMute", text: "asked to" }),
          h("div", { class: "sub-prompt-text c-textDim", text: sub.prompt }),
        )
      : [],
    open ? sub.items.map((c) => itemEl(c, ctx, ended)) : [],
  );
}

/**
 * Its own summary row, open: the model, the context it fills, its tool calls and its time, as the
 * bar's segments are drawn. A closed block keeps the quieter line in its summary.
 */
function subagentRow(sub: Subagent): HTMLElement {
  const groups = summaryGroups(sub, { settings: { glyphs: DEFAULTS.theme.glyphs, layout }, now: Date.now() });
  return h(
    "div",
    { class: "sub-bar" },
    groups.map((g) => h("span", { class: "seg" }, spans(g))),
  );
}

/** The agent's own questions: the form while open, then each question with what was answered. */
function agentQuestions(item: Item & { kind: "question" }, ctx: TurnContext): HTMLElement {
  const settled = item.answer !== undefined;
  const glyph = DEFAULTS.theme.glyphs.question;
  return h(
    "div",
    { class: `question${settled ? " settled" : ""}` },
    item.subagent !== undefined &&
      h("p", {
        class: "c-textDim",
        text: `asked by the subagent ${ctx.names?.get(item.subagent) || "without a name"}`,
      }),
    settled
      ? item.questions!.map((q, i) => {
          const a = item.answers?.[i];
          const said = a ? [...a.picked, ...(a.other ? [a.other] : [])].join(", ") : "";
          return h(
            "div",
            {},
            h("p", { class: "q-title", text: `${glyph} ${q.question}` }),
            h("p", { class: "c-textMute", text: item.answer === null ? "withdrawn" : said || "dismissed" }),
          );
        })
      : questionsForm(item, "inline"),
  );
}

function question(item: Item & { kind: "question" }, ctx: TurnContext): HTMLElement {
  if (item.questions) return agentQuestions(item, ctx);
  const settled = item.answer !== undefined;
  const tool = ctx.tools?.get(item.call);
  const label = (c: (typeof item.choices)[number]) => choiceText(item, c, tool);
  const picked = item.choices.find((c) => c.id === item.answer);
  const said = item.answer === null ? "withdrawn" : picked ? label(picked) : item.answer;
  const keys = DEFAULTS.keys;
  const keyOf = (kind: string) =>
    (kind === "allow" ? keys.answerAllow : kind === "allow_always" ? keys.answerAlways : keys.answerReject)[0] ?? "";
  return h(
    "div",
    { class: `question${settled ? " settled" : ""}` },
    h("p", { class: "q-title", text: `${DEFAULTS.theme.glyphs.question} ${item.title}` }),
    item.subagent !== undefined &&
      h("p", {
        class: "c-textDim",
        text: `asked by the subagent ${ctx.names?.get(item.subagent) || "without a name"}`,
      }),
    settled
      ? h("p", { class: "c-textMute", text: `answered: ${said}` })
      : h(
          "div",
          { class: "choices" },
          item.choices.map((c) =>
            h(
              "button",
              { class: `choice ${c.kind}`, "data-ask": item.ask, "data-choice": c.id },
              h("span", { class: "key", text: keyOf(c.kind) }),
              h("span", { class: "choice-label", text: label(c) }),
              consequence(item, c, tool) && h("span", { class: "c-textMute does", text: consequence(item, c, tool) }),
            ),
          ),
        ),
  );
}

function itemEl(item: Item, ctx: TurnContext, ended = false): HTMLElement {
  if (item.kind === "subagent") return subagent(item, ctx, ended);
  if (item.kind === "tool" && item.children.some((c) => c.kind === "subagent"))
    return h(
      "div",
      { class: "subagents" },
      item.children.map((c) => itemEl(c, ctx, ended)),
    );
  if (item.kind === "tool") return tool(item, ctx);
  if (item.kind === "question") return question(item, ctx);
  // A prompt the agent took between tool calls, where it took it.
  if (item.kind === "prompt") {
    if (item.from)
      return h("div", { class: "taken" }, peerEl(peerHead(peerWay(item.from), item.from.title), item.text));
    const device = item.by.kind === "user" ? item.by.device?.name : undefined;
    return h(
      "div",
      { class: "taken" },
      promptEl(item.by.kind === "user" ? item.by.name : "wisp", device, undefined, item.text, false),
      pictureEls(item),
    );
  }
  if (item.kind === "thinking") {
    const id = `t-${item.id}`;
    return h(
      "details",
      { class: "thinking", "data-fold": id, open: ctx.unfolded.has(id) },
      h("summary", { text: "thinking" }),
      ctx.unfolded.has(id) ? markdown(item.text) : [],
    );
  }
  if (item.plain) return h("div", { class: "message plain" }, linked(item.text));
  const el = h(
    "div",
    { class: "message" },
    h("button", { class: "copy", "data-copy": "answer", "aria-label": "copy the answer" }),
    markdown(item.text),
  );
  answers.set(el, item.text);
  return el;
}

/** A message between sessions: a quiet head, its text dim under it. */
function peerEl(head: string, text: string): HTMLElement {
  return h(
    "div",
    { class: "peer" },
    h("div", { class: "c-textMute", text: head }),
    h("div", { class: "c-textDim peer-text", text }),
  );
}

function mark(m: Landmark | FileMark, profiles: Profile[]): HTMLElement {
  if (m.kind === "sent") return peerEl(peerHead("to", m.title, m.held), m.text);
  if (m.kind === "file")
    return h(
      "div",
      { class: "mark file c-success" },
      h("span", { class: "mark-text", text: `${m.from} sent ${m.name}   ${sizeText(m.bytes)}   ${m.path}` }),
    );
  const label = (id: string) => responseNamer(profiles, "always")!(id) ?? id;
  let text: string;
  if (m.kind === "compacted") {
    const how = compactedHow(m);
    const size = m.tokensAfter
      ? `${tokens(m.tokensBefore)} to ${tokens(m.tokensAfter)}`
      : `from ${tokens(m.tokensBefore)}`;
    text = `compacted ${how}  ${size}`;
  } else if (m.kind === "profile") {
    text = `profile ${label(m.profile)}   ${m.reason}`;
  } else if (m.kind === "rewound") {
    text = rewoundText(m);
  } else if (m.kind === "linked") {
    text = linkedText(m.title);
  } else {
    text = `context not carried over   ${m.reason}`;
  }
  return h("div", { class: `mark${m.kind === "fresh" ? " c-warn" : ""}`, text });
}

export function turnEl(turn: Turn, ctx: TurnContext): HTMLElement {
  let by = "wisp";
  if (turn.by.kind === "user") by = turn.by.name;
  else if (turn.by.kind === "agent") by = "";
  const device = turn.by.kind === "user" ? turn.by.device?.name : undefined;
  const marks = ctx.marks.filter((m) => m.turn === turn.seq);
  const items: HTMLElement[] = [];
  const names = new Map<string, string>();
  const tools = new Map<string, string>();
  const asks = new Map<string, Item & { kind: "question" }>();
  const name = (list: Item[]): void => {
    for (const i of list) {
      if (i.kind === "subagent") names.set(i.id, i.description);
      if (i.kind === "tool") tools.set(i.call, i.name);
      if (i.kind === "question") asks.set(i.call, i);
      name(inner(i));
    }
  };
  name(turn.items);
  const here = { ...ctx, names, tools, asks };
  turn.items.forEach((item, i) => {
    for (const m of marks.filter((m) => m.at === i)) items.push(mark(m, ctx.profiles));
    items.push(itemEl(item, here, !!turn.ended));
  });
  for (const m of marks.filter((m) => m.at >= turn.items.length)) items.push(mark(m, ctx.profiles));
  const to = by && ctx.speaker?.(turn);
  const account = responseNamer(ctx.profiles, "auto")?.(turn.profile);
  const end = turn.ended;
  const u = end?.usage;
  const spent = !!u && !!(u.input || u.output || u.cacheRead || u.cacheWrite || u.costUsd);
  return h(
    "section",
    { class: "turn" },
    turn.from
      ? peerEl(peerHead(peerWay(turn.from), turn.from.title), turn.prompt)
      : promptEl(by, device, to, turn.prompt, turn.by.kind === "agent"),
    pictureEls(turn),
    items,
    end
      ? h(
          "div",
          { class: "end" },
          end.reason !== "completed" &&
            h("span", {
              class: end.reason === "cancelled" ? "c-warn" : "c-error",
              text: `${end.reason}${end.message ? `: ${end.message}` : ""}`,
            }),
          spent && h("span", { text: seconds(u!.durationMs) }),
          spent &&
            h("span", { text: `${tokens(u!.input + u!.cacheRead + u!.cacheWrite)} in  ${tokens(u!.output)} out` }),
          spent && speed(u!.streamed) && h("span", { text: speed(u!.streamed)! }),
          spent && u!.costUsd !== undefined && h("span", { text: cost(u!.costUsd) }),
          account && h("span", { text: account }),
        )
      : h(
          "div",
          { class: "end working" },
          h("span", { class: "spin" }),
          h("span", { text: turn.cancelRequested ? "cancelling" : "working" }),
          account && h("span", { text: account }),
        ),
  );
}

/** Who sent a prompt, from where and to whom, and its text. One the agent started itself is quiet. */
function promptEl(by: string, device: string | undefined, to: string | undefined, text: string, quiet: boolean) {
  return h(
    "div",
    { class: "prompt" },
    by && h("span", { class: "pill", text: by }),
    device && h("span", { class: "c-textMute", text: ` from ${device}` }),
    to && h("span", { class: "c-textMute", text: ` to ${to}` }),
    h("div", { class: quiet ? "c-textMute prompt-text" : "prompt-text", text }),
  );
}

/** Marks before the first turn, such as a compaction of an imported conversation. */
export const leadingMarks = (ctx: TurnContext) =>
  ctx.marks.filter((m) => m.turn === -1).map((m) => mark(m, ctx.profiles));
