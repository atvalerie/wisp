// /share: the open session's pool, picked from the pools this person may share with (kb/tui-pools.md),
// the people it and its folder are shared with (kb/shares.md), and its link for anyone (kb/session-links.md).

import { shortPath, withinRoot } from "../client/places.ts";
import { openPanel } from "./panel.ts";
import { notice, type State } from "./state.ts";
import type { Effect, PanelRow } from "./types.ts";

/** "Not shared" first, then each pool: every pool at the computer that runs the agents, a guest's own elsewhere. */
export function shareRows(state: State): PanelRow[] {
  const session = state.sessions.find((s) => s.id === state.open);
  const now = session?.pool;
  const rows: PanelRow[] = [{ id: "", label: "Not shared", current: !now }];
  if (state.local) {
    for (const p of state.pools ?? []) {
      const people = p.members.length === 1 ? "1 member" : `${p.members.length} members`;
      rows.push({ id: p.id, label: p.name, description: people, current: now === p.id });
    }
  } else {
    for (const p of state.myPools ?? []) {
      rows.push({ id: p.id, label: p.name, description: p.people.join(", "), current: now === p.id });
    }
  }
  // People and links come only from a device that reaches everything: a guest's own sessions stay among friends.
  if (state.reach === "own" || !session) return rows;
  const people = (state.people ?? []).filter((d) => d.id !== state.device?.id);
  const shares = state.shares ?? [];
  if (people.length) {
    rows.push({ id: "", label: "People", heading: true });
    for (const d of people) {
      rows.push({
        id: `${PERSON}${d.id}`,
        label: d.name,
        current: shares.some((x) => x.device === d.id && x.session === session.id),
        ...(d.reach === "own" ? {} : { unavailable: SEES_ALL(d.name) }),
      });
    }
  }
  if (people.length && !session.worker) {
    const where = shortPath(session.cwd, state.home || undefined, 40);
    rows.push({ id: "", label: `Folder ${where}`, heading: true });
    for (const d of people) {
      rows.push({
        id: `${FOLDER}${d.id}`,
        label: d.name,
        current: shares.some((x) => x.device === d.id && x.folder !== undefined && withinRoot(x.folder, session.cwd)),
        ...(d.reach === "own" ? {} : { unavailable: SEES_ALL(d.name) }),
      });
    }
  }
  rows.push({ id: "", label: "Link", heading: true });
  rows.push({
    id: LINK,
    label: "Anyone with the link",
    description: session?.link ? "copy" : "",
    current: !!session?.link,
  });
  if (session?.link) rows.push({ id: UNLINK, label: "Turn the link off" });
  return rows;
}

const LINK = "\u0000link";
const UNLINK = "\u0000unlink";
const PERSON = "\u0000person:";
const FOLDER = "\u0000folder:";
const SEES_ALL = (name: string) => `${name} sees everything already: make them a guest on /devices`;

export function openShare(state: State, effects: Effect[]) {
  if (!state.open) {
    notice(state, "open a session to share it", "textDim");
    return;
  }
  openPanel(state, "share", effects);
  if (state.local && !state.pools) effects.push({ kind: "pool", request: { type: "list_pools" } });
  if (state.reach !== "own") effects.push({ kind: "shares" });
}

export function chooseShare(state: State, row: PanelRow, effects: Effect[]) {
  if (!state.open) return;
  if (row.id === LINK || row.id === UNLINK) {
    effects.push({ kind: "pool", request: { type: "share_link", session: state.open, on: row.id === LINK } });
    return;
  }
  const session = state.sessions.find((s) => s.id === state.open);
  if (row.id.startsWith(PERSON) || row.id.startsWith(FOLDER)) {
    const device = row.id.slice(row.id.indexOf(":") + 1);
    const folder = row.id.startsWith(FOLDER) && session ? folderOf(state, device, session.cwd) : undefined;
    const what = folder === undefined ? { session: state.open } : { folder };
    effects.push({ kind: "shares", request: { type: "share_with", device, ...what, on: !row.current } });
    return;
  }
  if (row.current) return;
  effects.push({ kind: "pool", request: { type: "share_session", session: state.open, pool: row.id || null } });
}

/** The folder a folder row turns off: the shared one the session is in, else the session's own. */
function folderOf(state: State, device: string, cwd: string): string {
  const shared = (state.shares ?? []).find((x) => x.device === device && x.folder && withinRoot(x.folder, cwd));
  return shared?.folder ?? cwd;
}
