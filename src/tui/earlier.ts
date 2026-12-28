// Earlier turns of an outlined session, loaded whole when the person scrolls up to them (kb/attach-outline.md).
import { Transcript } from "../client/transcript.ts";
import type { SessionId } from "../protocol.ts";
import { type Effect, openView, type State } from "./state.ts";
import { geometry, transcriptWindow } from "./views/frame.ts";

/** Asks for the earlier turns of the open session, unless they are all there or on their way. */
export function wantEarlier(state: State, effects: Effect[]) {
  const view = openView(state);
  if (!state.open || !view || view.staging || !view.transcript.outlined().length) return;
  effects.push({ kind: "earlier", session: state.open });
}

/** A fresh view for the replay, until `swapIn`. */
export function stage(state: State, session: SessionId) {
  const view = state.views.get(session);
  if (view) view.staging = { transcript: new Transcript(), lastSeq: -1, marks: [] };
}

/** The replayed view takes the old one's place, and the turn that was first whole stays where it was on screen. */
export function swapIn(state: State, session: SessionId) {
  const view = state.views.get(session);
  const staged = view?.staging;
  if (!view || !staged) return;
  const first = view.transcript.outlineBefore;
  const change = () => {
    view.transcript = staged.transcript;
    view.lastSeq = staged.lastSeq;
    view.marks = staged.marks;
    view.staging = undefined;
  };
  if (state.open !== session || view.scroll.follow) return change();
  const at = (rows: ReturnType<typeof transcriptWindow>["rows"]) =>
    rows.findIndex((r) => r.menu?.kind === "prompt" && r.menu.seq === first);
  const before = transcriptWindow(state, geometry(state));
  change();
  const after = transcriptWindow(state, geometry(state));
  const was = at(before.rows);
  const now = at(after.rows);
  if (was === -1 || now === -1) return;
  const moved = now - was;
  view.scroll = { follow: false, top: Math.max(0, before.top + moved), seen: view.scroll.seen + moved };
}
