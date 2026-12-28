import { earlierText } from "../client/earlier.ts";
import { type Child, h } from "./dom.ts";
import { shownDrafts } from "./drafts.ts";
import { agentOf, sheetFor } from "./sheets.ts";

export { agentOf, sheetFor };

import type { SessionView, Sheet, WebState } from "./state.ts";
import { leadingMarks, type TurnContext, turnEl } from "./turns.ts";

/** A picker's rows, or `body` for a sheet that draws its own. */
export function sheetEl(sheet: Sheet, body?: Child[]): HTMLElement {
  return h(
    "div",
    { class: `sheet sheet-${sheet.kind}`, role: "dialog", "aria-label": sheet.title },
    h("div", { class: "grab", "aria-hidden": "true" }),
    h(
      "div",
      { class: "sheet-head" },
      h("span", { text: sheet.title }),
      h("button", { class: "quiet", "data-close": "1", text: "close" }),
    ),
    body ??
      h(
        "ul",
        { class: "rows" },
        sheet.options.map((o) =>
          o.heading
            ? h("li", { class: "rows-heading", text: o.label })
            : h(
                "li",
                {},
                h(
                  "button",
                  { class: `row-main${o.current ? " current" : ""}`, "data-pick": o.id, disabled: o.disabled },
                  h("span", { class: "row-title", text: o.label }),
                  o.detail && h("span", { class: "row-sub", text: o.detail }),
                ),
              ),
        ),
      ),
  );
}

type Cached = { el: HTMLElement; sig: string; seq: number };
const caches = new WeakMap<Element, Map<number, Cached>>();

/** Rebuilds only the turns that changed: a finished one after a new event, a running one on every delta. */
export function drawTurns(box: HTMLElement, view: SessionView, ctx: TurnContext) {
  let cache = caches.get(box);
  if (!cache) {
    cache = new Map();
    caches.set(box, cache);
  }
  const folds = [...ctx.unfolded].join(",");
  const lead = leadingMarks(ctx);
  const wanted: HTMLElement[] = [...lead];
  const outlined = view.transcript.outlined().length;
  if (outlined) wanted.push(earlierEl(box, earlierText(outlined, !!view.staging)));
  const firstTurn = wanted.length;
  for (const turn of view.transcript.whole()) {
    const had = cache.get(turn.seq);
    const marks = ctx.marks.filter((m) => m.turn === turn.seq).length;
    if (had && turn.ended && had.seq === view.lastSeq && had.sig.startsWith(`${folds}|${marks}|`)) {
      wanted.push(had.el);
      continue;
    }
    const sig = `${folds}|${marks}|${ctx.speaker?.(turn) ?? ""}|${JSON.stringify(turn)}`;
    const el = had && had.sig === sig ? had.el : turnEl(turn, ctx);
    cache.set(turn.seq, { el, sig, seq: view.lastSeq });
    wanted.push(el);
  }
  // Turns put in above the first one already shown push nothing it shows down.
  const kept = wanted.slice(firstTurn).find((el) => el.parentElement === box);
  const was = kept?.getBoundingClientRect().top;
  // Only what changed moves: a turn taken out and put back forgets the height it was drawn at.
  wanted.forEach((el, i) => {
    const at = box.children[i];
    if (at !== el) box.insertBefore(el, at ?? null);
  });
  while (box.children.length > wanted.length) box.lastElementChild!.remove();
  if (kept && was !== undefined) box.scrollTop += kept.getBoundingClientRect().top - was;
}

const earlierEls = new WeakMap<Element, HTMLElement>();

/** The row standing for the outlined turns, one per box so a redraw does not move it. */
function earlierEl(box: HTMLElement, text: string): HTMLElement {
  let el = earlierEls.get(box);
  if (!el) {
    el = h("button", { class: "earlier quiet", "data-earlier": "1" });
    earlierEls.set(box, el);
  }
  if (el.textContent !== text) el.textContent = text;
  return el;
}

/** What the others attached are typing, a line each (kb/drafts.md). */
export function draftsEls(state: WebState): Child[] {
  return shownDrafts(state).map((d) =>
    h("div", { class: "draft" }, h("span", { class: "draft-name", text: d.name }), h("span", { text: d.text })),
  );
}

export function queueEls(state: WebState): Child[] {
  const view = state.open ? state.views.get(state.open) : undefined;
  const agents = Object.values(view?.transcript.agents ?? {});
  const queue = agents.flatMap((a) => a.queue).sort((a, b) => a.seq - b.seq);
  return queue.map((q) =>
    h(
      "div",
      { class: "queued" },
      q.from && h("span", { class: "c-textMute", text: `${q.held ? "held " : ""}from "${q.from.title}"` }),
      h("span", { class: "queued-text", text: q.text }),
      q.held && h("button", { class: "quiet", "data-let-through": "", text: "let through" }),
      h("button", { class: "quiet", "data-unqueue": q.queued, text: "remove" }),
    ),
  );
}
