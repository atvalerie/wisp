// The row under the prompt, as the terminal's status line: the same segments in the same order.
// A segment the terminal can change opens its picker here.
import { profileLabel } from "../client/accounts.ts";
import { backgroundOf } from "../client/background.ts";
import { changedFiles } from "../client/changes.ts";
import { shortPath } from "../client/places.ts";
import { points } from "../client/stats.ts";
import { runningSubagents } from "../client/transcript.ts";
import { isAway, whereRuns } from "../client/workers.ts";
import type { LimitWindow, StandingWindow } from "../protocol.ts";
import { DEFAULTS } from "../tui/defaults.ts";
import { leftPercent, meter, modelRole, readableModel, resetTime, tokens, windowLabel } from "../tui/views/parts.ts";

import { ownCore } from "./cores.ts";
import { type Child, h } from "./dom.ts";
import { progressText, sendingNow } from "./files.ts";
import { spans } from "./markdown.ts";
import { agentOf, subagentsOf } from "./sheets.ts";
import { connText, type WebState } from "./state.ts";
import { noticeEls, pickedFolder } from "./where.ts";
import { placesOn } from "./where-to.ts";

const { layout } = DEFAULTS;
const { glyphs } = DEFAULTS.theme;

export function barEls(state: WebState): Child[] {
  return [
    ...barParts(state).map((p) => p.el),
    // The notice comes last and goes when its time is up, as in the terminal's status line.
    ...noticeEls(state),
  ];
}

/** The bar's segments by name, in the terminal's order: the phone's bar sheet lists them one per row. */
export function barParts(state: WebState): { name: string; el: Child }[] {
  const parts: { name: string; el: Child }[] = [
    { name: "model", el: model(state) },
    { name: "account", el: account(state) },
    { name: "mode", el: mode(state) },
    { name: "now", el: now(state) },
    { name: "subagents", el: subagents(state) },
    { name: "background", el: background(state) },
    { name: "computer", el: worker(state) },
    { name: "changes", el: changes(state) },
    { name: "files", el: files(state) },
    { name: "folder", el: folder(state) },
    { name: "context", el: context(state) },
    ...limits(state),
    { name: "computer", el: connection(state) },
  ];
  return parts.filter((p) => p.el);
}

/** What the bar shows, to redraw it only when that changes. */
export function barKey(state: WebState): string {
  const a = agentOf(state);
  const view = state.open ? state.views.get(state.open) : undefined;
  return JSON.stringify([
    a && [a.model, a.resolved, a.effort, a.mode, a.profile, a.context, a.state, a.backend],
    state.profiles.map((p) => [p.id, p.label]),
    state.limits,
    state.standing,
    state.conn,
    state.core,
    state.open,
    view?.lastSeq,
    state.sessions.map((s) => [s.id, s.changed, s.agents.map((x) => [x.waiting, x.background?.length])]),
    state.workers,
    state.where,
    state.notice ?? null,
    state.transfers.map((t) => [t.transfer, t.state, t.sent]),
    Math.floor(state.now / 60_000),
  ]);
}

function pill(text: string, role: string, attrs: Record<string, string>): HTMLElement {
  return h("button", { class: `seg pill bg-${role}`, ...attrs, text });
}

/** The model's name as the bar says it, and its colour's role. */
export function modelText(state: WebState): { name: string; role: string } | undefined {
  const a = agentOf(state);
  if (!a?.model) return undefined;
  const listed = state.options?.models.find((m) => m.id === a.model)?.name;
  let name = listed ?? a.modelName ?? readableModel(a.model);
  if (a.model === "default" && a.resolved) name = readableModel(a.resolved);
  return {
    name: [name, a.effort, a.ultracode && "ultracode"].filter(Boolean).join(" "),
    role: modelRole(a.resolved ?? a.model),
  };
}

function model(state: WebState): Child {
  const m = modelText(state);
  if (!m) return undefined;
  return pill(m.name, m.role, { "data-sheet": "model", "aria-label": "model" });
}

/** A guest sees the account, and picks it only when the owner gave it more than one. */
function account(state: WebState): Child {
  if (state.profiles.length <= 1) return undefined;
  const a = agentOf(state);
  return pill(profileLabel(state.profiles, a?.profile ?? "default"), "accent2", {
    "data-sheet": "account",
    "aria-label": "account",
  });
}

function mode(state: WebState): Child {
  const a = agentOf(state);
  if (!a?.mode) return undefined;
  const listed = [...(state.options?.modes ?? []), ...Object.values(state.welcome?.modes ?? {}).flat()];
  const name = listed.find((m) => m.id === a.mode)?.name ?? a.mode;
  if (a.mode === "default")
    return h("button", { class: "seg c-textMute", "data-sheet": "mode", "aria-label": "mode", text: name });
  return pill(name, layout.modeRoles[a.mode] ?? "warn", { "data-sheet": "mode", "aria-label": "mode" });
}

/** Whether the open session waits for an answer. */
export function asking(state: WebState): boolean {
  const view = state.open ? state.views.get(state.open) : undefined;
  return (view?.transcript.turns ?? []).some((t) =>
    t.items.some(function open(i): boolean {
      if (i.kind === "question") return i.answer === undefined;
      if (i.kind === "tool") return i.children.some(open);
      if (i.kind === "subagent") return i.items.some(open);
      return false;
    }),
  );
}

/** What the open session's agent is doing, when that is worth a word. */
export function stateNow(state: WebState): { text: string; cls: string; spin?: boolean } | undefined {
  const a = agentOf(state);
  if (asking(state)) return { text: `${glyphs.waiting} waiting for you`, cls: "c-warn b" };
  if (a?.state === "working") return { text: "working", cls: "c-accent", spin: true };
  if (a?.state === "failed") return { text: "failed", cls: "c-error" };
  if (a?.state === "needs_login") return { text: "needs login", cls: "c-warn" };
  if (a?.state === "starting") return { text: "starting", cls: "c-textDim", spin: true };
  return undefined;
}

export const stateEl = (s: NonNullable<ReturnType<typeof stateNow>>): HTMLElement =>
  h("span", { class: s.cls }, s.spin && h("span", { class: "spin" }), s.spin ? ` ${s.text}` : s.text);

function now(state: WebState): Child {
  const others = state.sessions.filter((s) => s.id !== state.open && s.agents.some((x) => x.waiting)).length;
  const parts: Child[] = [];
  const st = stateNow(state);
  if (st) parts.push(stateEl(st));
  if (others)
    parts.push(
      h("button", {
        class: "seg c-warn b",
        "data-drawer": "1",
        text: `${glyphs.waiting} ${others} other${others > 1 ? "s" : ""} waiting`,
      }),
    );
  return parts.length ? h("span", { class: "seg" }, parts) : undefined;
}

function subagents(state: WebState): Child {
  const view = state.open ? state.views.get(state.open) : undefined;
  if (!view) return undefined;
  const running = runningSubagents(view.transcript.turns.flatMap((t) => t.items)).length;
  const all = subagentsOf(state).length;
  if (!running && !all) return undefined;
  const n = running || all;
  const text = ` ${n} subagent${n === 1 ? "" : "s"}`;
  return h(
    "button",
    { class: `seg ${running ? "c-accent" : "c-textMute"}`, "data-sheet": "subagents" },
    running ? h("span", { class: "spin" }) : false,
    running ? text : text.trim(),
  );
}

function background(state: WebState): Child {
  const n = backgroundOf(state.sessions.find((s) => s.id === state.open)).length;
  if (!n) return undefined;
  return h("button", { class: "seg c-accent2", "data-sheet": "background" }, `${n} in background`);
}

function worker(state: WebState): Child {
  const t = state.open === undefined ? undefined : state.views.get(state.open)?.transcript;
  const name = t?.worker?.name ?? state.sessions.find((s) => s.id === state.open)?.worker;
  if (!t || !name) return undefined;
  const listed = state.workers?.find((w) => w.name === name);
  if (listed && !t.worker) t.worker = { name, os: listed.os };
  const on = t.worker ?? { name, os: "" };
  const away = isAway(state.workers, on.name);
  if (ownCore(state)) return away ? h("span", { class: "seg c-warn", text: "folder not shared now" }) : undefined;
  return h("span", {
    class: `seg ${away ? "c-warn" : "c-textDim"}`,
    "data-worker": on.name,
    text: `on ${whereRuns(on.name, on.os || undefined)}${away ? ", away" : ""}`,
  });
}

function changes(state: WebState): Child {
  const info = state.sessions.find((s) => s.id === state.open);
  const view = state.open ? state.views.get(state.open) : undefined;
  let sum: { added: number; removed: number } | undefined = info?.changed;
  if (!sum && view)
    sum = changedFiles(view.transcript.turns).reduce(
      (s, f) => ({ added: s.added + f.added, removed: s.removed + f.removed }),
      { added: 0, removed: 0 },
    );
  if (!sum || (!sum.added && !sum.removed)) return undefined;
  return h(
    "button",
    { class: "seg", "data-sheet": "changes", "aria-label": "changed files" },
    h("span", { class: "c-diffAdded", text: `${glyphs.plus}${sum.added}` }),
    h("span", { class: "c-diffRemoved", text: ` ${glyphs.minus}${sum.removed}` }),
  );
}

/** Files on their way: the first, and how many more. */
function files(state: WebState): Child {
  const going = sendingNow(state);
  if (!going.length) return undefined;
  const more = going.length > 1 ? `  +${going.length - 1}` : "";
  return h("button", {
    class: "seg c-accent files-seg",
    "data-sheet": "files",
    "aria-label": "files",
    text: `${progressText(going[0]!)}${more}`,
  });
}

/** The open session's folder, or where the next one starts. */
function folder(state: WebState): Child {
  const t = state.open ? state.views.get(state.open)?.transcript : undefined;
  const info = state.sessions.find((s) => s.id === state.open);
  const workerName = t?.worker?.name ?? info?.worker;
  const cwd = t?.cwd || info?.cwd || (state.open ? "" : pickedFolder(state).cwd);
  if (!cwd) return undefined;
  const on = state.core ? placesOn(state, state.core).find((c) => (c.worker ?? "") === (workerName ?? "")) : undefined;
  return h("button", {
    class: "seg c-accent2",
    "data-drawer": "1",
    text: shortPath(cwd, on?.home ?? state.welcome?.home),
  });
}

function context(state: WebState): Child {
  const c = agentOf(state)?.context;
  if (!c || c.windowTokens <= 0) return undefined;
  const bar = meter(
    1 - c.usedTokens / c.windowTokens,
    glyphs,
    layout.meterUsedFirst,
    10,
    c.compactAt && c.compactAt / c.windowTokens,
  );
  return h(
    "span",
    { class: "seg", title: "context" },
    h("span", { class: "c-textMute", text: "ctx " }),
    spans(bar.spans),
    h("span", { class: `c-${bar.role}`, text: ` ${tokens(c.usedTokens)}/${tokens(c.windowTokens)}` }),
  );
}

/** The open agent's account's windows, or the default account's with no session open. */
export function windowsOf(state: WebState): LimitWindow[] {
  return state.limits[agentOf(state)?.profile ?? "default"]?.windows ?? [];
}

/** The windows the bar shows, in the terminal's order. */
export function shownWindows(state: WebState): LimitWindow[] {
  return windowsOf(state)
    .filter((w) => layout.limits.includes(w.name))
    .sort((a, b) => layout.limits.indexOf(a.name) - layout.limits.indexOf(b.name));
}

function limits(state: WebState): { name: string; el: Child }[] {
  const mine = state.standing[agentOf(state)?.profile ?? "default"] ?? [];
  if (mine.length) return standingParts(state, mine);
  return shownWindows(state).map((w) => {
    const left = leftPercent(w.usedPercent);
    const bar = meter(Number(left) / 100, glyphs, layout.meterUsedFirst);
    return {
      name: w.name,
      el: h(
        "button",
        { class: "seg limit", "data-go": "usage", "aria-label": `usage ${windowLabel(w.name, layout.limitLabels)}` },
        h("span", { class: "c-textMute", text: `${windowLabel(w.name, layout.limitLabels)} ` }),
        spans(bar.spans),
        h("span", { class: `c-${bar.role}`, text: ` ${left}%` }),
        w.resetsAt ? h("span", { class: "c-textMute", text: ` ${resetTime(w.resetsAt, state.now)}` }) : false,
      ),
    };
  });
}

/**
 * A limited device's own windows: what is left of its allowance and what it burnt of it, with the
 * account's own percent once that nears the owner's reserve (kb/guest-standing.md).
 */
function standingParts(state: WebState, mine: StandingWindow[]): { name: string; el: Child }[] {
  const parts: { name: string; el: Child }[] = [
    {
      name: "yours",
      el: h("button", { class: "seg c-textMute", "data-go": "usage", "aria-label": "your allowance", text: "yours" }),
    },
  ];
  for (const w of mine) {
    if (!layout.limits.includes(w.name) || w.allowance <= 0) continue;
    const left = Math.max(0, Math.min(1, 1 - w.used / w.allowance));
    const bar = meter(left, glyphs, layout.meterUsedFirst);
    const label = windowLabel(w.name, layout.limitLabels);
    const used = ` ~${points(w.used)} of ${points(w.allowance)}`;
    parts.push({
      name: w.name,
      el: h(
        "button",
        { class: "seg limit", "data-go": "usage", "aria-label": `your allowance ${label}` },
        h("span", { class: "c-textMute", text: `${label} ` }),
        spans(bar.spans),
        h("span", { class: `c-${bar.role}`, text: used }),
        w.resetsAt ? h("span", { class: "c-textMute", text: ` ${resetTime(w.resetsAt, state.now)}` }) : false,
      ),
    });
  }
  for (const part of reserveParts(state, mine)) parts.push(part);
  return parts;
}

/** The account's own percent, once it reaches the reserve: that is what stops a guest. */
function reserveParts(state: WebState, mine: StandingWindow[]): { name: string; el: Child }[] {
  return shownWindows(state).flatMap((w) => {
    const reserve = mine.find((s) => s.name === w.name)?.reserve;
    if (reserve === undefined || w.usedPercent < reserve) return [];
    return [
      { name: "account", el: h("span", { class: "seg c-warn", text: `account ${Math.round(w.usedPercent)}% used` }) },
    ];
  });
}

/** Always there, quiet when healthy: a test and a person both read "on <computer>" from it. */
function connection(state: WebState): Child {
  const c = state.conn.state;
  let cls = "c-textMute";
  if (c === "lost") cls = "c-error b";
  else if (c === "refused" || c === "removed") cls = "c-error b";
  return h("span", { class: `seg conn ${c} ${cls}`, role: "status", text: connText(state) });
}
