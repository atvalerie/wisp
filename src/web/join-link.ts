import { channel } from "../client/channel.ts";
import type { KnownCore } from "../client/cores.ts";
import { deadline } from "../client/kept.ts";
import { type Connection, connectOver } from "../client/lines.ts";
import { linkedCore } from "../client/session-link.ts";
import { cleanName } from "../wire/text.ts";
import { keepCore } from "./identity.ts";
import type { Deps } from "./pairing.ts";
import { coreNameFor, dialable, dialFailure } from "./place.ts";
import { notice } from "./state.ts";

/** The name a link's visitor gave last, so the next link joins without asking. */
export const WHO_KEY = "linkName";

/**
 * Joins the session of `state.joining.link`: connects once with the link to learn the core's name
 * and session, keeps the core with the link for every later connect, then opens the session.
 */
export async function joinLink(d: Deps) {
  const { state } = d;
  const j = state.joining;
  if (!j || j.busy) return;
  const who = cleanName(j.who) ?? "a visitor";
  const draft = linkedCore(j.link, "computer", who);
  if (!draft) return fail(d, "This link has no address to reach.");
  const allowed = dialable(draft.addresses, d.page);
  if (allowed.refusal) return fail(d, allowed.refusal);
  j.busy = true;
  j.error = undefined;
  d.changed();
  await d.store.set(WHO_KEY, who).catch(() => {});
  const same = state.cores.find((c) => c.key === draft.key);
  const trying: KnownCore = same ? { ...same, link: draft.link } : { ...draft, addresses: allowed.urls };
  let first: Connection;
  try {
    first = await deadline(connectOver(channel(trying, d.keyPair, "wisp web"), "wisp web"), 15_000);
  } catch (error) {
    return fail(d, dialFailure((error as Error)?.message ?? String(error)));
  }
  const session = first.welcome.session;
  const own = cleanName(first.welcome.name);
  first.close();
  const taken = state.cores.filter((c) => c.key !== draft.key).map((c) => c.name);
  let name = same?.name ?? own;
  if (!name || taken.includes(name)) name = coreNameFor(trying.addresses, taken);
  try {
    state.cores = await keepCore(d.store, { ...trying, name }, true);
  } catch (error) {
    return fail(d, `Joined, but not kept: ${(error as Error).message}`);
  }
  // A channel already open to it was made without the link.
  if (same) d.link.detachCore(same.name);
  state.joining = undefined;
  void d.store.set("last", name);
  d.link.attachCore(name);
  if (session) void d.link.open(session, name);
  else {
    state.screen = "sessions";
    notice(state, `${name} opened no session`, "warn");
  }
  d.changed();
}

function fail(d: Deps, error: string) {
  const j = d.state.joining;
  if (!j) return;
  j.busy = false;
  j.error = error;
  d.changed();
}
