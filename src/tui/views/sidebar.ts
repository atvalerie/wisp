import { homedir } from "node:os";
import { type Computer, computers, type Place, samePlace, shortPath, withinRoot } from "../../client/places.ts";
import type { SessionId, SessionInfo } from "../../protocol.ts";
import { coreKeys, isCurrent, nameOf, scoped } from "../cores.ts";
import type { Editor } from "../editor.ts";
import { fieldView } from "../field.ts";
import { lastActive, shownSessions } from "../folds.ts";
import type { Line, Span } from "../grid.ts";
import { wrap } from "../inline.ts";
import { shut } from "../pairings.ts";
import { isOwn } from "../reach.ts";
import { markOf, ordered, type State, titleOf } from "../state.ts";
import { width as textWidth, truncate } from "../text.ts";
import { spinner } from "./parts.ts";

/**
 * `cursor` is on the row whose title is being edited. A `heading` row starts a new session on its core.
 * `computer`: a computer's row, whose `place` is its base folder.
 */
export type SidebarRow = {
  line: Line;
  session?: SessionId;
  place?: Place;
  computer?: boolean;
  core?: string;
  heading?: boolean;
  cursor?: number;
  /** A pool's `new session` row: its `place` is where the session starts. */
  pool?: string;
  /** A folder's `more` row, which lists the rest of its sessions: the folder. */
  more?: Place;
};

/** The row of the open session, or of where the next one starts. */
export function isPicked(state: State, r: SidebarRow): boolean {
  if (state.open !== undefined) return r.session === state.open;
  if (r.pool !== undefined || state.newPool !== undefined) return !!r.place && r.pool === state.newPool;
  const chosen = { ...(state.newWorker ? { worker: state.newWorker } : {}), cwd: state.newCwd };
  return samePlace(r.place, chosen) && !!r.computer === !!state.onComputer;
}

/** The computers, their folders and the sessions in them, under a heading per core when there are several. */
export function sidebarRows(state: State, width: number): SidebarRow[] {
  const keys = coreKeys(state);
  if (keys.length === 1) {
    const rows = shut(state) ? coreHeading(state, state.at, width) : coreRows(state, width, true);
    return rows.map((r) => ({ ...r, core: state.at }));
  }
  const rows: SidebarRow[] = [];
  for (const key of keys) {
    const each = scoped(state, key);
    if (rows.length) rows.push({ line: [] });
    rows.push(...coreHeading(each, key, width));
    if (!shut(each)) rows.push(...coreRows(each, width, key === state.at).map((r) => ({ ...r, core: key })));
  }
  return rows;
}

/** The core's name, and what is wrong when it is not connected. A refusal says why under it. */
function coreHeading(state: State, key: string, width: number): SidebarRow[] {
  const { glyphs } = state.settings;
  const c = state.connection;
  const how = connectionWords(state);
  const name = truncate(
    nameOf(state, key),
    how ? Math.max(4, width - textWidth(how.text) - 1) : width,
    glyphs.ellipsis,
  );
  const line: Line = [{ text: name, style: { fg: "text", bold: true } }];
  if (how) {
    line.push({ text: ` ${truncate(how.text, width - textWidth(name) - 1, glyphs.ellipsis)}`, style: { fg: how.fg } });
  }
  const used = textWidth(line.map((s) => s.text).join(""));
  if (used + 2 <= width) line.push({ text: ` ${glyphs.rule.repeat(width - used - 1)}`, style: { fg: "border" } });
  const rows: SidebarRow[] = [{ line, core: key, heading: true }];
  const reason = (c.state === "refused" || c.state === "lost") && c.reason ? c.reason : "";
  const lines = reason ? wrap([{ text: reason, style: { fg: "textMute" } }], width) : [];
  if (lines.length > 4) {
    const last = lines[3]!.map((s) => s.text).join("");
    const text = textWidth(last) < width ? last + glyphs.ellipsis : truncate(`${last} `, width, glyphs.ellipsis);
    lines.splice(3, Infinity, [{ text, style: { fg: "textMute" } }]);
  }
  for (const line of lines) rows.push({ line, core: key, heading: true });
  return rows;
}

function connectionWords(state: State): { text: string; fg: string } | undefined {
  const c = state.connection;
  if (c.state === "connecting") return { text: "connecting", fg: "textMute" };
  if (c.state === "lost") {
    const wait = Math.max(0, Math.ceil(((c.retryAt ?? state.now) - state.now) / 1000));
    return { text: `lost, again ${wait ? `in ${wait}s` : "now"}`, fg: "warn" };
  }
  if (c.state === "refused") return { text: "refused", fg: "error" };
  if (c.state === "removed") return { text: "removed", fg: "error" };
  if (c.state === "waiting") return { text: "waiting for approval", fg: "warn" };
  return undefined;
}

/** The places of one core, as the sidebar and the session keys list them. */
export function placesOf(state: State, here = isCurrent(state)): Computer[] {
  const list = computers({
    core: state.machine || nameOf(state, state.at),
    coreHome: state.home,
    // A shared session is listed under its pool (poolRows), not on the computer that runs it.
    sessions: ordered(state)
      .flatMap((g) => g.sessions)
      .filter((s) => !s.pool),
    workers: state.workers ?? [],
    ...(state.gone ? { gone: state.gone } : {}),
    ...(state.device ? { device: state.device.id } : {}),
    local: state.local,
    ...(state.local ? { openCwd: state.cwd } : {}),
    guest: isOwn(state),
    ...(state.guests ? { guests: state.guests } : {}),
    myHome: homedir(),
    ...(state.myFolders?.length ? { shared: state.myFolders } : {}),
  });
  // The next new session's folder is listed even before it is anyone's.
  const next: Place = { ...(state.newWorker ? { worker: state.newWorker } : {}), cwd: state.newCwd };
  const on = list.find((c) => (c.worker ?? "") === (next.worker ?? ""));
  if (state.settings.layout.foldersByActivity) {
    for (const c of list) {
      const at = new Map(c.folders.map((f) => [f, lastActive(f.sessions, state.now)]));
      c.folders.sort((a, b) => at.get(b)! - at.get(a)!);
    }
  }
  if (here && state.newCwd && on && !state.onComputer && !on.folders.some((f) => f.cwd === next.cwd)) {
    on.folders.unshift({ cwd: next.cwd, sessions: [] });
  }
  return list;
}

/** One core's computers, folders and sessions. `here`: the core of the open session, whose open one is marked. */
function coreRows(state: State, width: number, here: boolean): SidebarRow[] {
  const { glyphs } = state.settings;
  const rows: SidebarRow[] = [];
  const list = placesOf(state, here);
  const shared = poolRows(state, width, here);
  rows.push(...shared);
  const many = list.length > 1 || !isOwn(state) || shared.length > 0;
  let chosen: Place | undefined;
  if (here && state.open === undefined)
    chosen = { ...(state.newWorker ? { worker: state.newWorker } : {}), cwd: state.newCwd };
  const typing = here && state.newFolder?.core === state.at && !state.newFolder.here ? state.newFolder : undefined;
  for (const c of list) {
    const lends = c.worker && !c.away ? state.workers?.find((w) => w.name === c.worker) : undefined;
    const root = lends?.root;
    const lent = lends ? [lends.root, ...(lends.folders ?? [])] : [];
    const base = baseOf(c, root);
    if (many) {
      if (rows.length) rows.push({ line: [] });
      const picked = !!state.onComputer && !state.newPool && samePlace(base, chosen);
      const tags = [c.here && "here", c.guest && "guest", c.away && "away"].filter(Boolean).join(", ");
      const name = truncate(c.name, Math.max(4, width - (tags ? tags.length + 4 : 0)), glyphs.ellipsis);
      const line: Line = [{ text: name, style: { fg: picked ? "accent" : c.away ? "textMute" : "text", bold: true } }];
      if (tags) line.push({ text: `  (${tags})`, style: { fg: c.away ? "warn" : "textMute" } });
      rows.push({ line, ...(base ? { place: base, computer: true } : {}) });
    }
    // Under the computer's row, or above its folders when it has no row.
    if (typing?.computer && samePlace(typing.place, base))
      rows.push(typingRow(typing.editor, width, state.settings.glyphs.ellipsis));
    for (const f of c.folders) {
      const place: Place = { ...(c.worker ? { worker: c.worker } : {}), cwd: f.cwd };
      const picked = !state.onComputer && !state.newPool && samePlace(place, chosen);
      const unshared = lends !== undefined && !lent.some((r) => withinRoot(r, f.cwd, c.os));
      const { shown, hidden, folded } = shownSessions(state, place, f.sessions);
      const count = folded && f.sessions.length ? `  ${f.sessions.length}` : "";
      const tag = unshared ? "  not shared" : "";
      const path = shortPath(f.cwd, c.home, Math.max(5, width - 2 - tag.length - count.length));
      const line: Line = [
        {
          text: picked ? glyphs.active : folded ? glyphs.collapsed : " ",
          style: { fg: picked ? "accent" : "textMute" },
        },
        { text: ` ${path}`, style: { fg: picked ? "accent" : "textMute", bold: picked } },
      ];
      if (count) line.push({ text: count, style: { fg: "textMute" } });
      if (tag) line.push({ text: tag, style: { fg: "warn" } });
      rows.push({ line, place });
      if (typing && !typing.computer && samePlace(typing.place, place)) {
        rows.push(typingRow(typing.editor, width, state.settings.glyphs.ellipsis));
      }
      for (const info of shown) rows.push(sessionRow(state, info, width - 4, here, "    "));
      if (hidden && !folded) {
        rows.push({
          line: [{ text: `    ${glyphs.ellipsis} ${hidden} more`, style: { fg: "textMute" } }],
          more: place,
        });
      }
    }
  }
  return rows;
}

/**
 * A section per pool this person is in or sees a session of: its shared sessions, newest first,
 * then a row that starts a new one there. Above the computers.
 */
function poolRows(state: State, width: number, here: boolean): SidebarRow[] {
  const { glyphs } = state.settings;
  const names = new Map([...(state.pools ?? []), ...(state.myPools ?? [])].map((p) => [p.id, p.name]));
  const byPool = new Map<string, SessionInfo[]>([...names.keys()].map((id) => [id, []]));
  for (const s of ordered(state).flatMap((g) => g.sessions)) {
    if (s.pool) byPool.set(s.pool, [...(byPool.get(s.pool) ?? []), s]);
  }
  const chosen = { ...(state.newWorker ? { worker: state.newWorker } : {}), cwd: state.newCwd };
  const rows: SidebarRow[] = [];
  for (const [pool, sessions] of byPool) {
    if (rows.length) rows.push({ line: [] });
    const name = truncate(names.get(pool) ?? state.settings.strings.sharedPool, width - 2, glyphs.ellipsis);
    rows.push({
      line: [
        { text: `${glyphs.shared} `, style: { fg: "accent2" } },
        { text: name, style: { fg: "text", bold: true } },
      ],
    });
    for (const info of sessions) rows.push(sessionRow(state, info, width - 2, here, "  "));
    if (!names.has(pool)) continue;
    const picked = here && state.open === undefined && state.newPool === pool;
    rows.push({
      line: [
        { text: `  ${picked ? glyphs.active : " "}`, style: { fg: "accent" } },
        { text: ` ${glyphs.plus} new session`, style: { fg: picked ? "accent" : "textMute", bold: picked } },
      ],
      place: chosen,
      pool,
    });
  }
  return rows;
}

/** Where a new folder goes when a computer's row is picked: the folder it shares, or the home folder. */
function baseOf(c: Computer, root: string | undefined): Place | undefined {
  if (c.away) return undefined;
  if (c.worker) return root === undefined ? undefined : { worker: c.worker, cwd: root };
  return c.home ? { cwd: c.home } : undefined;
}

/** The name of a new folder being typed, under the row it goes in. */
function typingRow(editor: Editor, width: number, ellipsis: string): SidebarRow {
  const r = renameRow(editor, { text: "+", style: { fg: "accent" } }, width - 2, ellipsis);
  return { line: [{ text: "  " }, ...r.line], cursor: 2 + (r.cursor ?? 0) };
}

function sessionRow(state: State, info: SessionInfo, width: number, here: boolean, pad: string): SidebarRow {
  const { glyphs, strings } = state.settings;
  const active = here && info.id === state.open;
  const mark = markOf(state, info);
  const title = titleOf(state, info);
  let marker: Span = { text: " " };
  if (active) marker = { text: glyphs.active, style: { fg: "accent" } };
  else if (mark === "working") marker = { text: spinner(glyphs, state.now), style: { fg: "accent" } };
  else if (mark === "waiting") marker = { text: glyphs.waiting, style: { fg: "warn", bold: true } };
  else if (mark === "failed") marker = { text: glyphs.failed, style: { fg: "error", bold: true } };
  let fg = "textDim";
  if (!title) fg = "textMute";
  else if (active) fg = "accent";
  else if (mark === "waiting") fg = "warn";
  else if (mark === "failed") fg = "error";
  const lead = { text: pad };
  if (here && state.renaming?.session === info.id) {
    const r = renameRow(state.renaming.editor, marker, width, state.settings.glyphs.ellipsis);
    return { line: [lead, ...r.line], cursor: pad.length + (r.cursor ?? 0), session: info.id };
  }
  if (here && state.deleting === info.id) {
    const ask = { text: ` ${truncate("delete? y/n", width - 2, glyphs.ellipsis)}`, style: { fg: "warn", bold: true } };
    return { line: [lead, marker, ask], session: info.id };
  }
  let tail = "";
  let tailFg = "error";
  if (active && mark === "working") {
    tail = spinner(glyphs, state.now);
    tailFg = "accent";
  } else if (active && mark === "waiting") {
    tail = glyphs.waiting;
    tailFg = "warn";
  } else if (active && mark !== "idle") {
    tail = glyphs.failed;
  }
  const room = width - 2 - (tail ? 2 : 0);
  const text = ` ${truncate((title || strings.untitled).replace(/\s+/g, " "), room, glyphs.ellipsis)}`;
  const line: Line = [lead, marker, { text, style: { fg: info.archived && !active ? "textMute" : fg } }];
  if (tail) line.push({ text: ` ${tail}`, style: { fg: tailFg } });
  return { line, session: info.id };
}

/** The title being edited: the part around the cursor that fits, underlined, with the cursor in it. */
function renameRow(editor: Editor, marker: Span, width: number, ellipsis: string): Omit<SidebarRow, "session"> {
  const field = fieldView(editor, Math.max(1, width - 3), ellipsis, { fg: "text", underline: true });
  return {
    line: [marker, { text: " " }, ...field.spans],
    cursor: textWidth(marker.text) + 1 + field.cursor,
  };
}

/** The first row shown, so that the open session stays in view. */
export function sidebarTop(rows: SidebarRow[], state: State, height: number): number {
  const open = state.open;
  const chosen = { ...(state.newWorker ? { worker: state.newWorker } : {}), cwd: state.newCwd };
  const here = (r: SidebarRow) => (open === undefined ? samePlace(r.place, chosen) : r.session === open);
  const at = rows.findIndex((r) => r.core === state.at && here(r));
  if (at < height || rows.length <= height) return 0;
  return Math.min(at - Math.floor(height / 2), rows.length - height);
}

/** A row's identity across updates: its session, place or core heading. */
function rowKey(r: SidebarRow | undefined): string | undefined {
  if (!r) return undefined;
  if (r.session) return `s|${r.core}|${r.session}`;
  if (r.pool) return `n|${r.core}|${r.pool}`;
  if (r.place) return `p|${r.core}|${r.place.worker ?? ""}|${r.place.cwd}|${r.computer ? 1 : 0}`;
  if (r.heading) return `h|${r.core}`;
  return undefined;
}

/** The first list row shown: where the wheel or the keys left it, kept on its row, else the open session in view. */
export function sidebarWindow(state: State, rows: SidebarRow[], height: number): number {
  const most = Math.max(0, rows.length - height);
  if (state.sidebarTop === undefined) return Math.max(0, Math.min(most, sidebarTop(rows, state, height)));
  let top = state.sidebarTop;
  const anchor = state.sidebarAnchor;
  const at = anchor ? rows.findIndex((r) => rowKey(r) === anchor.key) : -1;
  if (at !== -1) top = at - anchor!.offset;
  return Math.max(0, Math.min(most, top));
}

/** Pins the list at `top`, on the first row there that has an identity. */
export function pinSidebar(state: State, rows: SidebarRow[], top: number) {
  state.sidebarTop = top;
  let at = top;
  while (at < rows.length && !rowKey(rows[at])) at++;
  const key = rowKey(rows[at]);
  state.sidebarAnchor = key ? { key, offset: at - top } : undefined;
}

/** Scrolls the list the least so that the open session, or the picked folder, is in view. */
export function revealSidebar(state: State, rows: SidebarRow[], height: number, top: number) {
  const at = rows.findIndex((r) => r.core === state.at && isPicked(state, r));
  let next = top;
  if (at !== -1 && at < top) next = at;
  else if (at !== -1 && at >= top + height) next = at - height + 1;
  pinSidebar(state, rows, Math.max(0, Math.min(Math.max(0, rows.length - height), next)));
}
