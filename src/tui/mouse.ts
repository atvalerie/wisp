import { formClick } from "./ask-form.ts";
import { chipClicked } from "./attach.ts";
import { openOn, scoped, switchCore } from "./cores.ts";
import type { Action } from "./defaults.ts";
import { devicesMouse } from "./devices.ts";
import { wantEarlier } from "./earlier.ts";
import { pickedOwnFolder } from "./folders.ts";
import { foldKey, toggleFold } from "./folds.ts";
import type { Line } from "./grid.ts";
import { act, handle } from "./input.ts";
import { chordKey, type Input } from "./keys.ts";
import { menuMouse, openMenu } from "./menu.ts";
import { scroll, scrollHelp, toggle } from "./navigate.ts";
import { notesClick } from "./notes.ts";
import { openPanel, panelMouse } from "./panel.ts";
import { keepSidebar, pickPlace } from "./places.ts";
import { queueRows, runQueue, takeBack } from "./queue.ts";
import { dividerAt, pressDivider, releaseDivider } from "./resize.ts";
import { dragSelection, pressTranscript, releaseSelection } from "./selection.ts";
import { openSettings, settingsMouse } from "./settings-screen.ts";
import { sideScroll, toggleSide } from "./side.ts";
import { type Effect, openView, type State } from "./state.ts";
import type { Target } from "./targets.ts";
import { current } from "./targets.ts";
import { width } from "./text.ts";
import { geometry, helpPane, newBelowAt, sideWindow, transcriptWindow } from "./views/frame.ts";
import { promptBox } from "./views/prompt.ts";
import { footerKeys, onScreen } from "./views/screen.ts";
import { isPicked, pinSidebar, sidebarRows, sidebarWindow } from "./views/sidebar.ts";
import { sidebarFoot } from "./views/sidebar-foot.ts";
import { statusLayout } from "./views/status.ts";
import { EARLIER } from "./views/transcript.ts";

type Mouse = Extract<Input, { type: "mouse" }>;

/** An open menu or the keys overlay takes every mouse event, so nothing under it is clicked through. */
export function onMouse(state: State, m: Mouse): Effect[] {
  if (!m.release && m.button !== "wheelUp" && m.button !== "wheelDown") state.barFocus = undefined;
  if (state.drag && m.release) {
    const effects: Effect[] = [];
    releaseDivider(state, m.x, effects);
    return effects;
  }
  if (state.selection?.held && m.release) {
    const effects: Effect[] = [];
    dragSelection(state, m.x, m.y);
    const click = releaseSelection(state, effects);
    if (click) clickRow(state, transcriptWindow(state, geometry(state)).rows[click.row]?.target, effects);
    return effects;
  }
  if (!m.release) state.selection = undefined;
  if (state.menu) return menuMouse(state, m, act);
  const divider = m.button === "left" && !m.release && !onScreen(state) ? dividerAt(state, m.x, m.y) : undefined;
  if (divider) {
    const effects: Effect[] = [];
    pressDivider(state, divider, effects);
    return effects;
  }
  if (state.panel) {
    const run = (action: Action, out: Effect[]) => act(state, action, current(state, action), out);
    return panelMouse(state, m, geometry(state).panel!, run);
  }
  const wheel = m.button === "wheelUp" || m.button === "wheelDown";
  const by = (m.button === "wheelUp" ? -1 : 1) * state.settings.layout.wheelLines;
  if (onScreen(state) && m.button === "left" && !m.release && !state.joinView) {
    const pane = helpPane(state, geometry(state));
    const keys = footerKeys(state, pane);
    if (m.y === keys.y) {
      const click = clickAt(keys.line, m.x - pane.x);
      return click ? handle(state, { type: "key", key: chordKey(click) }) : [];
    }
  }
  if (state.offers?.length) return [];
  if (state.settingsView) return settingsMouse(state, m);
  if (state.devicesView) return devicesMouse(state, m);
  if (state.help) {
    if (wheel) scrollHelp(state, by);
    else if (!m.release) state.help = false;
    return [];
  }
  const below = m.button === "left" && !m.release ? newBelowAt(state, geometry(state)) : undefined;
  if (below && m.y === below.y && m.x >= below.x && m.x < below.x + width(below.text)) {
    scroll(state, Number.MAX_SAFE_INTEGER);
    return [];
  }
  const p = geometry(state).prompt;
  if (m.button === "left" && !m.release && m.y >= p.y && m.y < p.y + p.height && m.x >= p.x) {
    const click = clickAt(promptBox(state, p.width).lines[m.y - p.y], m.x - p.x);
    if (click) return clicked(state, click);
  }
  if (state.renaming && !wheel && !m.release) state.renaming = undefined;
  if (state.newFolder && !wheel && !m.release) state.newFolder = undefined;
  const g = geometry(state);
  const inSidebar = g.sidebar && m.x >= g.sidebar.x && m.x < g.sidebar.x + g.sidebar.width && m.y < g.sidebar.height;
  const inList = inSidebar && m.y < g.sidebar!.list;
  const sidebarRow = () => {
    if (!inList) return undefined;
    const rows = sidebarRows(state, g.sidebar!.width - 3);
    return rows[sidebarWindow(state, rows, g.sidebar!.list) + m.y];
  };
  const footRow = () =>
    inSidebar && !inList
      ? sidebarFoot(state, g.sidebar!.width - 3, g.sidebar!.height)[m.y - g.sidebar!.list]
      : undefined;
  const notes = g.notes;
  const inNotes = !!notes && !inSidebar && m.y >= notes.y && m.y < notes.y + notes.height && m.x >= notes.x - 1;
  if (inNotes) {
    if (m.button === "left" && !m.release) notesClick(state, m.y);
    return [];
  }
  const side = g.side;
  const inSide = !!side && !inSidebar && m.y >= side.y && m.y < side.y + side.height && m.x >= side.x - 1;
  const paneRow = () => {
    if (inSide) {
      const win = sideWindow(state, g);
      if (!win || m.y < win.body.y || m.y >= win.body.y + win.body.height) return undefined;
      return win.rows[win.top + m.y - win.body.y];
    }
    if (!openView(state) || m.y < g.pane.y || m.y >= g.pane.y + g.pane.height || m.x < g.pane.x - 1) return undefined;
    const { rows, top } = transcriptWindow(state, g);
    return rows[top + m.y - g.pane.y];
  };
  /** Text items answer only over their text (and two cells after it). List rows answer across the pane. */
  const paneTarget = () => {
    const row = paneRow();
    if (!row?.menu) return undefined;
    if (row.menu.kind !== "message" && row.menu.kind !== "prompt") return row.menu;
    const extent = width(
      row.line
        .map((s) => s.text)
        .join("")
        .trimEnd(),
    );
    return m.x - (inSide ? side!.x : g.pane.x) < extent + 2 ? row.menu : undefined;
  };
  if (wheel) {
    if (inSidebar) {
      const rows = sidebarRows(state, g.sidebar!.width - 3);
      const top = sidebarWindow(state, rows, g.sidebar!.list);
      pinSidebar(state, rows, Math.max(0, Math.min(rows.length - g.sidebar!.list, top + by)));
    } else if (inSide) {
      sideScroll(state, by);
    } else {
      const effects: Effect[] = [];
      scroll(state, by, effects);
      return effects;
    }
    return [];
  }
  if (m.release) return [];
  const effects: Effect[] = [];
  if (g.queue && m.y >= g.queue.y && m.y < g.queue.y + g.queue.height && m.x >= g.queue.x - 1 && !inSidebar) {
    const target = queueRows(state, g.queue.width)[m.y - g.queue.y]?.target;
    if (m.button === "right" && target?.kind === "queued")
      openMenu(state, { kind: "queued", queued: target.queued, text: target.text }, m.x, m.y);
    else if (m.button === "left" && target?.kind === "queued") takeBack(state, target, effects);
    else if (m.button === "left" && target?.kind === "run") runQueue(state, effects);
    else if (m.button === "left" && target?.kind === "chips") chipClicked(state, m.x - g.queue.x, g.queue.width);
    return effects;
  }
  if (m.button === "right") {
    const row = inSidebar ? sidebarRow() : undefined;
    if (row?.session && row.core !== undefined && row.core !== state.at) openOn(state, row.core, row.session, effects);
    const session = row?.session;
    let target: Target;
    if (session) target = { kind: "session", session };
    else if (inSidebar) target = { kind: "elsewhere" };
    else target = paneTarget() ?? { kind: "elsewhere" };
    openMenu(state, target, m.x, m.y);
    return effects;
  }
  if (m.button !== "left") return effects;
  if (m.y === g.status.y && !inSidebar && !g.noBar) {
    const x = m.x - g.status.x;
    const hit = statusLayout(state, g.status.width).at.find((a) => x >= a.from && x < a.to);
    if (hit?.segment === "model" || hit?.segment === "mode" || hit?.segment === "profile")
      openPanel(state, hit.segment, effects);
    if (hit?.segment === "changes") openPanel(state, "changes", effects);
    if (hit?.segment === "background") openPanel(state, "background", effects);
    return effects;
  }
  if (inSidebar) {
    const foot = footRow();
    if (foot?.target === "settings") openSettings(state, effects);
    else if (foot?.target === "usage") openPanel(state, "profile", effects);
    const row = sidebarRow();
    keepSidebar(state, () => {
      const scope = row?.core !== undefined ? scoped(state, row.core) : state;
      if (row?.more) {
        scope.unfoldedAll.add(foldKey(scope, row.more));
      } else if (
        row?.core !== undefined &&
        row.place &&
        !row.computer &&
        row.pool === undefined &&
        row.core === state.at &&
        isPicked(state, row)
      ) {
        // A second click on the picked folder folds it, or opens it again.
        toggleFold(scope, row.place, effects);
        state.placeFocus = true;
      } else if (row?.core !== undefined && row.place) {
        pickPlace(state, row.core, row.place, row.computer, row.pool);
        state.placeFocus = true;
        pickedOwnFolder(state, row.place);
      } else if (row?.core !== undefined && row.heading) {
        switchCore(state, row.core);
        state.open = undefined;
        state.newPool = undefined;
      } else if (row?.session) openOn(state, row.core ?? state.at, row.session, effects);
      return true;
    });
    return effects;
  }
  const view = openView(state);
  if (view?.side && m.y < g.pane.y + g.pane.height) view.side.focus = inSide;
  if (state.notesPane && m.y < g.pane.y + g.pane.height) state.notesPane.focus = false;
  // A press in the transcript waits for the release: a drag selects, a click on one cell acts.
  if (!inSide && pressTranscript(state, m.x, m.y)) return effects;
  clickRow(state, paneRow()?.target, effects);
  return effects;
}

/** The `click` of the span under column `x` of a drawn line. */
export function clickAt(line: Line | undefined, x: number): string | undefined {
  let at = 0;
  for (const span of line ?? []) {
    const w = width(span.text);
    if (x >= at && x < at + w) return span.click;
    at += w;
  }
  return undefined;
}

/** A click on a hint is its key, pressed. The agent's questions also take their rows and tabs. */
function clicked(state: State, click: string): Effect[] {
  const effects: Effect[] = [];
  if (formClick(state, click, effects)) return effects;
  return handle(state, { type: "key", key: chordKey(click) });
}

/** A click on a transcript row: opens a subagent, folds steps, shows all of an output or expands an item. */
function clickRow(state: State, target: string | undefined, effects: Effect[]) {
  if (target === EARLIER) return wantEarlier(state, effects);
  if (target?.startsWith("sub:")) return toggleSide(state, target.slice(4));
  const view = openView(state);
  if (!view || !target) return;
  if (target.startsWith("fold:")) toggle(view.folded, target.slice(5));
  else if (target.startsWith("full:")) view.full.add(target.slice(5));
  else toggle(view.expanded, target);
}
