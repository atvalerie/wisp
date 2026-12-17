// The bar on a phone: one row with the model, what the agent does, and the tightest limit. A tap
// opens the bar sheet, every segment in full on a row of its own, each opening what it opens on a
// wide screen.
import { windowName } from "../client/limits-cli.ts";
import { DEFAULTS } from "../tui/defaults.ts";
import { meter } from "../tui/views/parts.ts";
import { barParts, modelText, shownWindows, stateEl, stateNow } from "./bar.ts";
import { type Child, h } from "./dom.ts";
import { progressText, sendingNow } from "./files.ts";
import { spans } from "./markdown.ts";
import { agentOf } from "./sheets.ts";
import { connText, type WebState } from "./state.ts";

const { glyphs } = DEFAULTS.theme;
const { layout } = DEFAULTS;

/** The bar sheet's names for the segments. */
const NAMES: Record<string, string> = { now: "state" };

export function barRowEls(state: WebState): Child[] {
  const m = modelText(state);
  const st = stateNow(state);
  const trouble = state.conn.state !== "connected";
  const going = sendingNow(state)[0];
  // A limited device reads its own allowance: that is the number that stops it.
  const mine = state.standing[agentOf(state)?.profile ?? "default"] ?? [];
  const tightMine = mine.filter((w) => w.allowance > 0).sort((a, b) => b.used / b.allowance - a.used / a.allowance)[0];
  const tight = shownWindows(state).sort((a, b) => b.usedPercent - a.usedPercent)[0];
  let usage: Child = false;
  if (tightMine || tight) {
    const left = tightMine
      ? Math.max(0, Math.min(1, 1 - tightMine.used / tightMine.allowance))
      : Math.max(0, Math.min(100, Math.round(100 - tight!.usedPercent))) / 100;
    const bar = meter(left, glyphs, layout.meterUsedFirst, 5);
    usage = h(
      "span",
      { class: "row-usage" },
      spans(bar.spans),
      h("span", { class: `c-${bar.role}`, text: ` ${Math.round(left * 100)}%` }),
    );
  }
  return [
    h(
      "span",
      { class: "row-left" },
      m && h("span", { class: `c-${m.role} b`, text: m.name }),
      trouble
        ? h("span", { class: `c-${state.conn.state === "connecting" ? "textMute" : "error"}`, text: connText(state) })
        : st
          ? stateEl(st)
          : !m && h("span", { class: "c-textMute", text: connText(state) }),
    ),
    going && h("span", { class: "c-accent row-files", text: progressText(going) }),
    usage,
  ];
}

/** Every segment of the bar, one per row with its name. */
export function barSheetEls(state: WebState): Child[] {
  const parts = barParts(state);
  // The files list is one tap away here even with nothing on its way.
  if (!parts.some((p) => p.name === "files"))
    parts.push({
      name: "files",
      el: h("button", {
        class: "seg c-textDim",
        "data-sheet": "files",
        text: state.transfers.length ? `${state.transfers.length} sent or received` : "none yet",
      }),
    });
  return [
    h(
      "ul",
      { class: "rows bar-lines" },
      parts.map((p) =>
        h(
          "li",
          { class: "bar-line" },
          h("span", { class: "bar-name c-textMute", text: NAMES[p.name] ?? windowName(p.name) ?? p.name }),
          p.el,
        ),
      ),
    ),
  ];
}
