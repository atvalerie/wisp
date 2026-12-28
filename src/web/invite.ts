// /invite on the page: who it is for, then a one-time invite to copy, as in the terminal. Only the
// owner's own devices make them (kb/owner-devices.md).
import type { Deps } from "./actions.ts";
import { copy } from "./share.ts";
import { notice, type Sheet } from "./state.ts";

const COPY = "\u0000copy";

export const INVITE_FOR: Sheet["options"] = [
  { id: "own", label: "Someone else", detail: "a guest, on their own computer only" },
  { id: "all", label: "My own computer", detail: "uses everything here" },
];

export function openInvite(d: Deps) {
  d.state.sheet = { title: "Invite", kind: "invite", options: INVITE_FOR };
  d.changed();
}

export async function pickInvite(d: Deps, id: string) {
  const { state, link } = d;
  const sheet = state.sheet;
  if (!sheet) return;
  if (id === COPY && sheet.copy) return copy(d, sheet.copy, "invite copied");
  if (id !== "own" && id !== "all") return;
  const made = (await link
    .ask({ type: "create_ticket", worker: true, ...(id === "all" ? { reach: "all" } : {}) })
    .catch((error: Error) => {
      notice(state, error.message, "warn");
      d.changed();
    })) as { ticket: string; expiresAt: number } | undefined;
  if (!made || state.sheet !== sheet) return;
  const line = `wisp join ${made.ticket}`;
  const minutes = Math.max(1, Math.round((made.expiresAt - Date.now()) / 60_000));
  state.sheet = {
    title: id === "own" ? "Invite for a guest" : "Invite for your own computer",
    kind: "invite",
    options: [{ id: COPY, label: line, detail: `tap to copy   works once, within ${minutes} min` }],
    copy: line,
  };
  await copy(d, line, "invite copied");
  d.changed();
}
