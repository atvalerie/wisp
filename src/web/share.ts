// /share on the page: the open session's pool, the people it is shared with, and its link, as in the
// terminal (kb/tui-pools.md, kb/shares.md, kb/session-links.md).
import type { Device, Share } from "../protocol.ts";
import type { Deps } from "./actions.ts";
import { notice, type Sheet, type WebState } from "./state.ts";

const LINK = "\u0000link";
const UNLINK = "\u0000unlink";
const PERSON = "\u0000person:";
const SEES_ALL = "sees everything already";

/** "Not shared" first, then each pool, then people and the link for a device that reaches everything. */
export function shareOptions(state: WebState, people: Device[], shares: Share[]): Sheet["options"] {
  const session = state.sessions.find((s) => s.id === state.open);
  const now = session?.pool;
  const rows: Sheet["options"] = [{ id: "", label: "Not shared", current: !now }];
  if (state.welcome?.owner) {
    for (const p of state.pools ?? []) {
      const members = p.members.length === 1 ? "1 member" : `${p.members.length} members`;
      rows.push({ id: p.id, label: p.name, detail: members, current: now === p.id });
    }
  } else {
    for (const p of state.myPools ?? []) {
      rows.push({ id: p.id, label: p.name, detail: p.people.join(", "), current: now === p.id });
    }
  }
  // People and links come only from a device that reaches everything: a guest's own sessions stay among friends.
  if (state.welcome?.reach === "own" || !session) return rows;
  const others = people.filter((d) => d.id !== state.welcome?.device?.id);
  if (others.length) rows.push({ id: "", label: "People", heading: true });
  for (const d of others) {
    rows.push({
      id: `${PERSON}${d.id}`,
      label: d.name,
      current: shares.some((x) => x.device === d.id && x.session === session.id),
      ...(d.reach === "own" ? {} : { detail: SEES_ALL, disabled: true }),
    });
  }
  rows.push({ id: "", label: "Link", heading: true });
  rows.push({ id: LINK, label: "Anyone with the link", detail: session.link ? "copy" : "", current: !!session.link });
  if (session.link) rows.push({ id: UNLINK, label: "Turn the link off" });
  return rows;
}

export async function openShare(d: Deps) {
  const { state, link } = d;
  const session = state.open;
  if (!session) return;
  const core = state.core;
  if (state.welcome?.owner) {
    const listed = await link.request({ type: "list_pools" });
    if (listed) state.pools = listed.pools;
  }
  let people: Device[] = [];
  let shares: Share[] = [];
  if (state.welcome?.reach !== "own") {
    people = await link
      .ask({ type: "list_devices" })
      .then((r) => (r as { devices?: Device[] }).devices ?? [])
      .catch(() => []);
    shares = await link
      .ask({ type: "list_shares" })
      .then((r) => (r as { shares?: Share[] }).shares ?? [])
      .catch(() => []);
  }
  if (state.open !== session || state.core !== core) return;
  state.sheet = { title: "Share", kind: "share", options: shareOptions(state, people, shares), session };
  d.changed();
}

export async function pickShare(d: Deps, id: string) {
  const { state, link } = d;
  const sheet = state.sheet;
  const session = sheet?.session;
  if (!sheet || !session) return;
  const row = sheet.options.find((o) => o.id === id);
  if (id === LINK || id === UNLINK) {
    const made = await link.request({ type: "share_link", session, on: id === LINK });
    if (made?.link) await copy(d, made.link, "link copied");
    else if (made) notice(state, "link off", "info", 3000);
  } else if (id.startsWith(PERSON)) {
    const device = id.slice(PERSON.length);
    await link.request({ type: "share_with", device, session, on: !row?.current });
  } else if (!row?.current) {
    const done = await link.request({ type: "share_session", session, pool: id || null });
    const name = [...(state.pools ?? []), ...(state.myPools ?? [])].find((p) => p.id === id)?.name;
    if (done) notice(state, name ? `shared with ${name}` : "not shared", "info", 3000);
  }
  if (state.open === session) await openShare(d);
  d.changed();
}

export async function copy(d: Deps, text: string, said: string) {
  try {
    await navigator.clipboard.writeText(text);
    notice(d.state, said, "info", 3000);
  } catch {
    notice(d.state, "the browser did not allow copying", "warn");
  }
}
