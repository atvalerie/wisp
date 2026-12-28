// Draws the page from the state: each region only when what it shows changed.

import { askCardEls, askKey } from "./ask-card.ts";
import { attachedEls } from "./attach.ts";
import { barEls, barKey } from "./bar.ts";
import { barRowEls, barSheetEls } from "./bar-row.ts";
import { completionEls } from "./complete.ts";
import { type Child, h, region } from "./dom.ts";
import { shownDrafts } from "./drafts.ts";
import { filesRows } from "./files-view.ts";
import { devicesScreen, offerEl } from "./introduce-view.ts";
import { gesturesList, keysScreen } from "./keys.ts";
import { noteEl } from "./note.ts";
import { notesEls, notesKey, syncNoteBoxes } from "./notes.ts";
import type { pictureStore } from "./pictures.ts";
import { isLocal, type Page } from "./place.ts";
import { canScan } from "./scan.ts";
import {
  coresScreen,
  dotOf,
  emptyPane,
  header,
  joinScreen,
  pairScreen,
  sessionsKey,
  sessionsScreen,
} from "./screens.ts";
import { draftsEls, drawTurns, queueEls, sheetEl } from "./session.ts";
import { backgroundSheet, subagentSheet } from "./sheets.ts";
import { running, type Sheet, type WebState } from "./state.ts";
import type { stickToEnd } from "./stick.ts";
import { usageScreen } from "./usage.ts";
import { noticeEls } from "./where.ts";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export type ViewDeps = { page: Page; pictures: ReturnType<typeof pictureStore>; stick: ReturnType<typeof stickToEnd> };

/** The session drawn last: one just opened starts at its end. */
let wasOpen: string | undefined;
let sheetTitle: string | undefined;

export function render(state: WebState, d: ViewDeps) {
  const turns = $("turns");
  const inSession = state.screen === "session" && !!state.open;
  const view = inSession ? state.views.get(state.open!) : undefined;
  const info = state.sessions.find((s) => s.id === state.open);
  const title = view?.transcript.title || info?.title;
  const body = document.body;
  body.dataset.screen = state.screen;
  body.classList.toggle("drawer", state.drawer);
  body.classList.toggle("side-hidden", state.sideHidden);
  body.classList.toggle("no-side", state.cores.length === 0);
  region(
    $("top"),
    JSON.stringify([state.screen, title, state.renaming === state.open, state.conn, state.cores.length, dotOf(state)]),
    () =>
      state.renaming && state.renaming === state.open && inSession
        ? [
            h(
              "form",
              { class: "retitle", "data-retitle": state.open },
              h("input", {
                id: "retitle",
                name: "title",
                value: title ?? "",
                autocomplete: "off",
                "aria-label": "title",
              }),
            ),
          ]
        : header(state, title),
  );
  region($("side"), `${sessionsKey(state)}|${JSON.stringify(state.offers)}|${state.deleting}`, () => [
    ...state.offers.slice(0, 1).map(offerEl),
    ...sessionsScreen(state),
  ]);
  const bar = barKey(state);
  region($("bar"), bar, () => barEls(state));
  region($("bar-row"), bar, () => barRowEls(state));
  region($("toast"), JSON.stringify(state.notice ?? null), () => noticeEls(state));
  $("session").hidden = !inSession;
  $("main").hidden = inSession;
  if (inSession) {
    region(
      $("session-head"),
      JSON.stringify([
        view?.transcript.turns.length === 0 && state.note?.version,
        state.notesHidden,
        state.deleting === state.open,
      ]),
      () => [
        state.deleting === state.open &&
          h(
            "div",
            { class: "confirm" },
            h("span", { class: "c-warn b", text: "delete? " }),
            h("button", { class: "quiet c-error", "data-delete": "yes", text: "y - delete" }),
            h("button", { class: "quiet", "data-delete": "no", text: "n - keep" }),
          ),
        view?.transcript.turns.length === 0 && state.core && noteEl(state, state.core),
      ],
    );
    const near = d.stick.pinned() || wasOpen !== state.open;
    if (view)
      drawTurns(turns, view, {
        unfolded: state.unfolded,
        profiles: state.profiles,
        marks: view.marks,
        speaker: (turn) => view.transcript.speaker(turn),
        me: state.welcome?.user,
      });
    d.pictures.load(turns);
    region($("attached"), state.attached.map((p) => p.url).join(), () => attachedEls(state));
    if (near) d.stick.pin();
    wasOpen = state.open;
    region($("queue"), JSON.stringify(view && Object.values(view.transcript.agents).map((a) => a.queue)), () =>
      queueEls(state),
    );
    region($("drafts"), JSON.stringify(shownDrafts(state)), () => draftsEls(state));
    region($("ask"), askKey(state), () => askCardEls(state));
    const busy = running(state);
    const typed = state.draft.trim() !== "" || state.attached.length > 0;
    $("composer").classList.toggle("blank", !typed);
    region($("prompt-actions"), JSON.stringify([busy, typed]), () => promptActions(busy, typed));
    region($("prompt-tools"), "tools", () => [
      h("button", { class: "quiet", "data-picture-add": "1", "aria-label": "attach pictures", text: "Picture" }),
      h("button", { class: "quiet", "data-slash": "1", "aria-label": "commands", text: "/" }),
    ]);
    region($("complete"), JSON.stringify(state.completion ?? null), () => completionEls(state));
    $("complete").hidden = !state.completion;
    $("complete").querySelector(".sel")?.scrollIntoView({ block: "nearest" });
  } else {
    wasOpen = undefined;
    main(state, d);
  }
  if (state.sheet?.kind === "subagents") state.sheet = subagentSheet(state);
  if (state.sheet?.kind === "background") state.sheet = backgroundSheet(state);
  const own = state.sheet && ownSheet(state, state.sheet.kind);
  const sheet = region($("sheet"), JSON.stringify([state.sheet ?? null, own?.key]), () =>
    state.sheet ? [sheetEl(state.sheet, own?.build())] : [],
  );
  // A picker just opened takes the keyboard: its current row, else its first. A live one redrawn keeps it.
  const opened = state.sheet?.title !== sheetTitle;
  sheetTitle = state.sheet?.title;
  if (state.sheet?.kind === "notes") syncNoteBoxes(state);
  if (sheet && state.sheet && opened)
    (
      $("sheet").querySelector<HTMLElement>(".current") ?? $("sheet").querySelector<HTMLElement>("[data-pick]")
    )?.focus();
}

/** Desktop: cancel, picture, send. A phone: one button, send, or stop while a turn runs, or queue once typed. */
function promptActions(busy: boolean, typed: boolean): Child[] {
  const one =
    busy && !typed ? { "data-cancel": "1", text: "Stop" } : { "data-send": "1", text: busy ? "Queue" : "Send" };
  return [
    busy && h("button", { class: "quiet c-error wide-only", "data-cancel": "1", text: "Cancel" }),
    h("button", {
      class: "quiet wide-only",
      "data-picture-add": "1",
      "aria-label": "attach pictures",
      text: "Picture",
    }),
    h("button", { class: "primary wide-only", "data-send": "1", text: busy ? "Queue" : "Send" }),
    h("button", { class: `primary phone-only send-one${busy && !typed ? " stop" : ""}`, ...one }),
  ];
}

/** A sheet that draws its rows from the state, with the key that redraws it. */
function ownSheet(state: WebState, kind: Sheet["kind"]): { key: string; build: () => Child[] } | undefined {
  if (kind === "bar") return { key: barKey(state), build: () => barSheetEls(state) };
  if (kind === "files") return { key: JSON.stringify(state.transfers), build: () => filesRows(state) };
  if (kind === "usage")
    return {
      key: JSON.stringify([state.limits, state.stats, state.profiles, state.core, Math.floor(state.now / 60_000)]),
      build: () => usageScreen(state),
    };
  if (kind === "keys") return { key: "keys", build: () => gesturesList() };
  if (kind === "notes") return { key: notesKey(state), build: () => notesEls(state) };
  return undefined;
}

function main(state: WebState, d: ViewDeps) {
  const m = $("main");
  if (state.screen === "pair") {
    const { name: _n, address: _a, ticket: _t, coreName: _c, ...shown } = state.pairing;
    region(m, `pair|${JSON.stringify(shown)}`, () =>
      pairScreen(state, { local: isLocal(d.page), host: d.page.host, scan: canScan() }),
    );
    const ticket = document.getElementById("pair-ticket") as HTMLTextAreaElement | null;
    if (ticket && ticket.value !== (state.pairing.ticket ?? "") && document.activeElement !== ticket)
      ticket.value = state.pairing.ticket ?? "";
  } else if (state.screen === "join" && state.joining) {
    const { who: _w, ...shown } = state.joining;
    region(m, `join|${JSON.stringify(shown)}`, () => joinScreen(state));
  } else if (state.screen === "devices" && state.devices)
    region(m, `devices|${JSON.stringify(state.devices)}`, () => devicesScreen(state));
  else if (state.screen === "usage")
    region(
      m,
      `usage|${JSON.stringify([state.limits, state.stats, state.profiles, state.core, Math.floor(state.now / 60_000)])}`,
      () => usageScreen(state),
    );
  else if (state.screen === "keys") region(m, "keys", () => keysScreen());
  else if (state.screen === "cores")
    region(m, `cores|${sessionsKey(state)}|${JSON.stringify(state.push)}`, () => coresScreen(state));
  else region(m, `sessions|${sessionsKey(state)}`, () => emptyPane(state));
}
