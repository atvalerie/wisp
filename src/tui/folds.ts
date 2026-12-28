// The sidebar's folders: which are folded, kept across runs, and how many sessions an open one lists
// before a `more` row (kb/tui-folds.md).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Place } from "../client/places.ts";
import type { SessionInfo } from "../protocol.ts";
import type { Effect, State } from "./state.ts";

export const foldsPath = () =>
  join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "wisp", "folds.json");

/** A folder on one core and one computer. */
export const foldKey = (state: State, place: Place) => `${state.core ?? ""}|${place.worker ?? ""}|${place.cwd}`;

export function loadFolds(path = foldsPath()): Set<string> {
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as { folded?: unknown };
    return new Set(Array.isArray(raw.folded) ? raw.folded.filter((k): k is string => typeof k === "string") : []);
  } catch {
    return new Set();
  }
}

export function saveFolds(folded: Set<string>, path = foldsPath()) {
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, `${JSON.stringify({ folded: [...folded] })}\n`, { mode: 0o600 });
  } catch {
    // Folds are a convenience: a read-only home keeps them for this run only.
  }
}

/** Folds an open folder or opens a folded one, and forgets that it was opened past its cap. */
export function toggleFold(state: State, place: Place, effects: Effect[]) {
  const key = foldKey(state, place);
  if (state.folded.has(key)) state.folded.delete(key);
  else state.folded.add(key);
  state.unfoldedAll.delete(key);
  effects.push({ kind: "saveFolds" });
}

/**
 * The sessions a folder lists: none folded, else the newest up to `[layout] folderSessions` unless
 * opened in full. The open session always shows. `hidden`: how many a `more` row stands for.
 */
export function shownSessions(
  state: State,
  place: Place,
  sessions: SessionInfo[],
): { shown: SessionInfo[]; hidden: number; folded: boolean } {
  const key = foldKey(state, place);
  const cap = state.settings.layout.folderSessions;
  const folded = state.folded.has(key);
  const limit = folded ? 0 : cap > 0 && !state.unfoldedAll.has(key) ? cap : Number.POSITIVE_INFINITY;
  const shown = sessions.filter((s, i) => i < limit || s.id === state.open);
  return { shown, hidden: sessions.length - shown.length, folded };
}

/** When a folder was last worked in: its newest update, or now while an agent there works or waits. */
export function lastActive(sessions: SessionInfo[], now: number): number {
  let at = Number.NEGATIVE_INFINITY;
  for (const s of sessions) {
    const busy = s.agents.some((a) => a.state === "working" || a.waiting);
    at = Math.max(at, busy ? now : s.updatedAt);
  }
  return at;
}
