// What the others attached are typing, over the prompt (kb/drafts.md).
import type { DraftPlace } from "../client/drafts.ts";
import type { WebState } from "./state.ts";

/** The most drafts shown, the newest kept. */
export const DRAFTS_SHOWN = 3;
/** The end of a draft kept, so the words being typed show. */
const TAIL = 120;

/** Where this page's prompt goes now: its open session, while one shows and its core is connected. */
export function draftPlace(state: WebState): DraftPlace | undefined {
  if (state.screen !== "session" || !state.open || state.core === undefined) return undefined;
  if (state.conn.state !== "connected") return undefined;
  return { core: state.core, session: state.open };
}

/** The open session's drafts as shown: each name with the end of its text on one line. */
export function shownDrafts(state: WebState): { name: string; text: string }[] {
  const view = state.open ? state.views.get(state.open) : undefined;
  return (view?.drafts ?? [])
    .map((d) => ({ name: d.name, text: d.text.trim().replace(/\s+/g, " ") }))
    .filter((d) => d.text)
    .slice(-DRAFTS_SHOWN)
    .map((d) => ({ name: d.name, text: d.text.length > TAIL ? `…${d.text.slice(-TAIL)}` : d.text }));
}
