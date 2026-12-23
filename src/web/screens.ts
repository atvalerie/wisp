import { groupCode } from "../client/channel.ts";
import { shortPath } from "../client/places.ts";
import { LEND_ELSEWHERE } from "../client/reach.ts";
import type { SessionInfo } from "../protocol.ts";
import { stateNow } from "./bar.ts";
import { coreState, ownCore, slotOf } from "./cores.ts";
import { type Child, h } from "./dom.ts";
import { noteEl } from "./note.ts";
import { pushSection } from "./push-view.ts";
import { connText, type WebState } from "./state.ts";
import { pickedFolder, placeList } from "./where.ts";

/** Screens with no heading of their own are named in the header. */
const SCREEN_TITLES: Record<string, string> = { usage: "usage", keys: "keys" };

/**
 * The drawer's button on a phone, the mark, and what the page shows: the session's title, which a tap
 * renames, or the screen's name. A phone adds the session's state as a dot.
 */
export function header(state: WebState, title: string | undefined): Child[] {
  const inSession = state.screen === "session";
  const shown = inSession ? title || "untitled" : SCREEN_TITLES[state.screen];
  const dot = dotOf(state);
  return [
    state.cores.length > 0 &&
      h("button", { class: "quiet drawer-button", "data-drawer": "1", "aria-label": "sessions", text: "≡" }),
    h(
      "button",
      { class: "brand wide-only", "data-go": "cores", "aria-label": "computers" },
      h("img", { class: "mark", src: "mark.svg", alt: "" }),
      "wisp",
    ),
    shown &&
      (inSession
        ? h("button", { class: "title", "data-retitle-start": "1", "aria-label": "rename", text: shown })
        : h("span", { class: "title", text: shown })),
    !shown && h("span", { class: "title phone-only", text: "wisp" }),
    inSession &&
      h("span", { class: `state-dot phone-only ${dot.cls}`, role: "img", "aria-label": dot.text, text: "●" }),
    state.conn.state === "refused" && h("span", { class: "conn-why", text: state.conn.reason }),
  ];
}

/** The header's dot: what the agent does, or a connection in trouble. */
export function dotOf(state: WebState): { cls: string; text: string } {
  if (state.conn.state !== "connected")
    return { cls: state.conn.state === "connecting" ? "c-textMute" : "c-error", text: connText(state) };
  const st = stateNow(state);
  if (!st) return { cls: "c-textMute", text: "idle" };
  return { cls: st.cls.split(" ")[0]!, text: st.text };
}

const coreStatus = (state: WebState, name: string) =>
  coreState(slotOf(state, name).conn, state.now)?.text ?? "connected";

export function coresScreen(state: WebState): Child[] {
  return [
    h("h1", { text: "Computers" }),
    state.cores.length === 0 && h("p", { class: "c-textDim", text: "No computer yet." }),
    h(
      "ul",
      { class: "rows" },
      state.cores.map((c) =>
        h(
          "li",
          { class: "row" },
          h(
            "button",
            { class: "row-main", "data-attach": c.name },
            h("span", { class: "row-title", text: c.name }),
            h("span", {
              class: "row-sub",
              text: `${coreStatus(state, c.name)}   key ${c.key.slice(0, 12)}`,
            }),
          ),
          !ownCore(slotOf(state, c.name)) && h("button", { class: "quiet", "data-devices": c.name, text: "devices" }),
          h("button", { class: "quiet", "data-rename": c.name, text: "rename" }),
          h("button", { class: "quiet", "data-forget": c.name, text: "forget" }),
        ),
      ),
    ),
    h("button", { class: "wide", "data-go": "pair", text: "Pair a computer" }),
    state.cores.length > 0 &&
      h(
        "section",
        { class: "push" },
        pushSection(
          state.push,
          state.cores.map((c) => c.name),
        ),
      ),
  ];
}

/** Ticket first, the camera where the browser can read QR codes, the code as the fallback. */
export function pairScreen(state: WebState, opts: { local: boolean; host: string; scan: boolean }): Child[] {
  const p = state.pairing;
  if (p.confirm)
    return [
      h("h1", { text: "Check the code" }),
      h("p", { class: "big-code", text: groupCode(p.confirm) }),
      h("p", { text: `Did ${p.coreLabel ?? "the computer"} show this code, and did you approve it?` }),
      h(
        "div",
        { class: "choices" },
        h("button", { class: "choice allow", "data-confirm": "yes", text: "Yes" }),
        h("button", { class: "choice reject", "data-confirm": "no", text: "No" }),
      ),
    ];
  return [
    h("h1", { text: "Pair this browser" }),
    !opts.local && h("p", { class: "warning", text: `Loaded from ${opts.host}, which could change this page.` }),
    h("label", { for: "pair-name", text: "This device's name" }),
    h("input", { id: "pair-name", "data-field": "name", value: p.name, autocomplete: "off", autocapitalize: "off" }),
    h("label", { for: "pair-core", text: "Name for the computer" }),
    h("input", {
      id: "pair-core",
      "data-field": "coreName",
      value: p.coreName,
      placeholder: "from its address",
      autocomplete: "off",
    }),
    h("label", { for: "pair-ticket", text: "Ticket" }),
    h(
      "textarea",
      {
        id: "pair-ticket",
        "data-field": "ticket",
        rows: "3",
        placeholder: "wisp1:...",
        autocomplete: "off",
        autocapitalize: "off",
        spellcheck: "false",
      },
      p.ticket ?? "",
    ),
    h(
      "div",
      { class: "actions" },
      h("button", { class: "primary", "data-pair": "ticket", disabled: p.busy, text: "Pair" }),
      opts.scan && h("button", { "data-scan": "1", disabled: p.busy, text: "Scan the QR code" }),
    ),
    h("video", { class: "scan", muted: true, playsinline: true, hidden: !p.scanning }),
    h(
      "details",
      { class: "fallback" },
      h("summary", { text: "No ticket? Pair by code" }),
      h("label", { for: "pair-address", text: opts.local ? "Address" : "Key" }),
      h("input", {
        id: "pair-address",
        "data-field": "address",
        value: p.address,
        placeholder: opts.local ? "192.168.1.20:7420" : "64 characters",
        autocomplete: "off",
        autocapitalize: "off",
        spellcheck: "false",
      }),
      h("button", { "data-pair": "code", disabled: p.busy, text: "Ask to pair" }),
    ),
    p.code && h("p", { class: "big-code", text: groupCode(p.code) }),
    p.busy && !p.code && h("p", { class: "c-textMute", text: "pairing" }),
    p.error && h("p", { class: "c-error", role: "alert", text: p.error }),
  ];
}

/** A session link: who the visitor is, then join. */
export function joinScreen(state: WebState): Child[] {
  const j = state.joining;
  if (!j) return [];
  return [
    h("h1", { text: "Join a session" }),
    h(
      "form",
      { "data-join": "1" },
      h("label", { for: "join-who", text: "Your name" }),
      h("input", {
        id: "join-who",
        name: "who",
        value: j.who,
        autocomplete: "name",
        autocapitalize: "words",
        required: true,
      }),
      h("div", { class: "actions" }, h("button", { class: "primary", type: "submit", disabled: j.busy, text: "Join" })),
    ),
    j.busy && h("p", { class: "c-textMute", text: "joining" }),
    j.error && h("p", { class: "c-error", role: "alert", text: j.error }),
  ];
}

const ago = (ms: number, now: number) => {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  return s < 60
    ? "now"
    : s < 3600
      ? `${Math.floor(s / 60)} min`
      : s < 86400
        ? `${Math.floor(s / 3600)} h`
        : `${Math.floor(s / 86400)} d`;
};

/** A session's mark in the sidebar, as the terminal's: a spinner, `?` or `!`. */
export function stateOf(s: SessionInfo): { text: string; cls: string; mark: Child } {
  if (s.agents.some((a) => a.waiting)) return { text: "needs you", cls: "c-warn b", mark: "?" };
  if (s.agents.some((a) => a.state === "working"))
    return { text: "working", cls: "c-accent", mark: h("span", { class: "spin" }) };
  if (s.agents.some((a) => a.state === "failed")) return { text: "failed", cls: "c-error b", mark: "!" };
  return { text: "", cls: "", mark: "" };
}

/** The sidebar: each computer's folders and sessions, the new session's form, and the other screens. */
export function sessionsScreen(state: WebState): Child[] {
  const order = [...state.cores].sort((a, b) => Number(b.name === state.core) - Number(a.name === state.core));
  const live = state.cores.filter((c) => slotOf(state, c.name).conn.state === "connected");
  const picked = pickedFolder(state);
  const guest = ownCore(slotOf(state, state.core));
  return [
    h(
      "div",
      { class: "drawer-head phone-only" },
      h("span", { text: "Sessions" }),
      h("button", { class: "quiet", "data-drawer": "0", text: "close" }),
    ),
    ...order.map((core) => [noteEl(state, core.name), coreSessions(state, core.name)]),
    guest && !picked.cwd && h("p", { class: "c-textDim", text: LEND_ELSEWHERE }),
    live.length > 0 &&
      !!picked.cwd &&
      h(
        "form",
        { class: "new wide-only", "data-create": "1" },
        live.length > 1 && h("label", { for: "new-core", text: "New session on" }),
        live.length > 1 &&
          h(
            "select",
            { id: "new-core", name: "core" },
            live.map((c) => h("option", { value: c.name, selected: c.name === state.core, text: c.name })),
          ),
        live.length === 1 && h("input", { type: "hidden", name: "core", value: live[0]!.name }),
        h("input", { type: "hidden", name: "worker", value: picked.worker }),
        h("label", { for: "new-cwd", text: `New session on ${picked.on}, in` }),
        h("input", {
          id: "new-cwd",
          name: "cwd",
          value: picked.cwd,
          placeholder: "pick a folder above",
          autocomplete: "off",
          autocapitalize: "off",
          spellcheck: "false",
        }),
        h("div", { class: "actions" }, h("button", { class: "primary", type: "submit", text: "Create" })),
      ),
    h(
      "nav",
      { class: "side-nav", "aria-label": "screens" },
      h("button", { class: "quiet", "data-go": "cores", text: "computers" }),
      h("button", { class: "quiet", "data-go": "usage", text: "usage" }),
      h("button", { class: "quiet", "data-go": "keys", text: "keys" }),
    ),
  ];
}

/** A wide screen with no session open: the middle of the page, as the terminal's empty pane. */
export function emptyPane(state: WebState): Child[] {
  const picked = pickedFolder(state);
  return [
    h(
      "div",
      { class: "empty" },
      h("p", { class: "b", text: "No session open." }),
      picked.cwd
        ? h("p", { class: "c-textMute", text: `Create - new session in ${shortPath(picked.cwd, state.welcome?.home)}` })
        : h("p", { class: "c-textMute", text: "pick a folder" }),
    ),
  ];
}

function coreSessions(state: WebState, name: string): Child {
  const slot = slotOf(state, name);
  const how = coreState(slot.conn, state.now);
  const row = (s: SessionInfo) => {
    const st = stateOf(s);
    const open = state.core === name && state.open === s.id && state.screen === "session";
    return h(
      "li",
      { class: `row session${open ? " open" : ""}${s.archived ? " archived" : ""}` },
      h(
        "button",
        { class: "row-main", "data-open": s.id, "data-core": name, title: ago(s.updatedAt, state.now) },
        h("span", { class: `state-mark ${st.cls}`, "aria-label": st.text }, st.mark),
        h("span", { class: "row-title", text: s.title || "untitled" }),
      ),
    );
  };
  return h(
    "section",
    { class: "core-group", "data-core-group": name },
    // One computer needs no heading unless something is wrong with it, as in the terminal.
    (state.cores.length > 1 || how) &&
      h(
        "h2",
        { class: "core-head" },
        h("span", { text: name }),
        how && h("span", { class: `core-state ${how.cls}`, text: how.text }),
      ),
    slot.conn.state === "connected" &&
      slot.sessions.length === 0 &&
      h("p", { class: "c-textDim", text: "No sessions yet." }),
    slot.conn.state === "removed" && h("button", { "data-forget": name, text: `Forget ${name}` }),
    ...(slot.conn.state === "removed" ? [] : placeList(state, name, row)),
  );
}

/** What the sessions screen shows, to redraw it only when that changes. */
export function sessionsKey(state: WebState): string {
  const slots = state.cores.map((c) => slotOf(state, c.name));
  const tick = slots.some((s) => s.conn.state === "lost") ? 1000 : 60_000;
  return JSON.stringify([
    state.core,
    Math.floor(state.now / tick),
    state.cores.map((c, i) => [
      c.name,
      slots[i]!.conn,
      slots[i]!.sessions,
      slots[i]!.welcome?.cwd,
      slots[i]!.workers,
      slots[i]!.note?.version,
    ]),
    state.notesHidden,
    state.newFolder,
    state.where,
    state.screen === "session" && state.open,
    state.offers,
    state.archived,
  ]);
}
