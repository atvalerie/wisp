// /share: the open session's pool, picked from the pools this person may share with (kb/tui-pools.md),
// and its link for anyone (kb/session-links.md).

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
  // A link is made only by a device that reaches everything: a guest's own sessions stay among friends.
  if (state.reach === "own") return rows;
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

export function openShare(state: State, effects: Effect[]) {
  if (!state.open) {
    notice(state, "open a session to share it", "textDim");
    return;
  }
  openPanel(state, "share", effects);
  if (state.local && !state.pools) effects.push({ kind: "pool", request: { type: "list_pools" } });
}

export function chooseShare(state: State, row: PanelRow, effects: Effect[]) {
  if (!state.open) return;
  if (row.id === LINK || row.id === UNLINK) {
    effects.push({ kind: "pool", request: { type: "share_link", session: state.open, on: row.id === LINK } });
    return;
  }
  if (row.current) return;
  effects.push({ kind: "pool", request: { type: "share_session", session: state.open, pool: row.id || null } });
}
