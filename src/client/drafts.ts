// Free of Node and Bun: the web client runs it in a browser.
import { type CoreMessage, DRAFT_MAX, type SessionId } from "../protocol.ts";

/** What someone else attached to the session is typing (kb/drafts.md). */
export type Draft = { key: string; name: string; text: string };

export type DraftPush = Extract<CoreMessage, { type: "draft" }>;

/** How often a draft goes to the core while it is typed. */
export const DRAFT_MS = 150;

/** The session's drafts after a push: one that changed keeps its place, a new one goes last. */
export function draftPushed(drafts: Draft[] | undefined, push: DraftPush): Draft[] {
  const now = drafts ?? [];
  const draft = { key: push.key, name: push.name, text: push.text };
  if (!push.text) return now.filter((d) => d.key !== push.key);
  if (!now.some((d) => d.key === push.key)) return [...now, draft];
  return now.map((d) => (d.key === push.key ? draft : d));
}

/** A session on a core: `core` names it among the client's cores. */
export type DraftPlace = { core: string; session: SessionId };

/**
 * Sends this client's prompt text as it changes, at most once per `ms` while typed, and at once
 * when it empties. Moving to another session ends the draft in the one left.
 */
export function draftSender(send: (place: DraftPlace, text: string) => void, ms = DRAFT_MS) {
  let sent: (DraftPlace & { text: string }) | undefined;
  let want: (DraftPlace & { text: string }) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const differs = () => !!want && (!sent || sent.text !== want.text || !same(sent, want));

  function flush() {
    if (!want || !differs()) return;
    if (want.text || sent) send(want, want.text);
    sent = want.text ? want : undefined;
  }

  function tick() {
    timer = undefined;
    if (!differs()) return;
    flush();
    timer = setTimeout(tick, ms);
  }

  return {
    /** The prompt box now: its session, undefined when none is open, and its text. */
    typed(place: DraftPlace | undefined, text: string) {
      if (sent && (!place || !same(sent, place))) {
        clearTimeout(timer);
        timer = undefined;
        send(sent, "");
        sent = undefined;
      }
      want = place && { ...place, text: text.slice(0, DRAFT_MAX) };
      if (!want?.text) {
        clearTimeout(timer);
        timer = undefined;
        return flush();
      }
      if (timer) return;
      flush();
      timer = setTimeout(tick, ms);
    },
  };
}

const same = (a: DraftPlace, b: DraftPlace) => a.core === b.core && a.session === b.session;
