import { userInfo } from "node:os";
import { channel } from "../client/channel.ts";
import { coreName, knownCores, rememberCore } from "../client/cores.ts";
import { clientFolder, deviceKey } from "../client/identity.ts";
import { deadline } from "../client/kept.ts";
import { connectOver } from "../client/lines.ts";
import { linkedCore, linkText } from "../client/session-link.ts";
import { cleanName } from "../wire/text.ts";
import { remoteUi } from "./main.ts";

/** Whether `wisp join` was given a session link rather than an invite. */
export const isLinkArg = (argv: string[]) => argv.some((a) => linkText(a) !== undefined);

/**
 * `wisp join <link>`: keeps the core with the link, then opens its one session. Nothing is paired,
 * so the link is presented at every connect (kb/session-links.md).
 */
export async function joinLink(argv: string[], err: (line: string) => void): Promise<number> {
  const at = argv.indexOf("--name");
  const who = cleanName(at >= 0 ? argv[at + 1] : undefined) ?? visitorName();
  const kept = await keepLink(argv.map(linkText).find((t) => t !== undefined)!, who, clientFolder());
  if ("problem" in kept) {
    err(`wisp join: ${kept.problem}`);
    return 1;
  }
  await remoteUi(kept.name, kept.session);
  return 0;
}

/** The name this person goes by in a session a link opens: their login name. */
export const visitorName = () => cleanName(userInfo().username) ?? "a visitor";

/** Connects once with the link to learn the core's name and session, then keeps the core under that name. */
export async function keepLink(
  text: string,
  who: string,
  folder: string,
): Promise<{ name: string; session?: string } | { problem: string }> {
  const draft = linkedCore(text, "core", who);
  if (!draft) return { problem: "this link has no address to reach" };
  const known = knownCores(folder);
  const same = known.find((c) => c.key === draft.key);
  let session: string | undefined;
  let own: string | undefined;
  try {
    const dial = channel(same ? { ...same, link: draft.link } : draft, deviceKey(folder), "wisp join");
    const first = await deadline(connectOver(dial, "wisp join"), 15_000);
    session = first.welcome.session;
    own = cleanName(first.welcome.name);
    first.close();
  } catch (error) {
    return { problem: (error as Error).message };
  }
  const taken = known.filter((c) => c.key !== draft.key).map((c) => c.name);
  let name = same?.name ?? own;
  if (!name || taken.includes(name)) name = coreName(draft.addresses, taken);
  rememberCore(folder, { ...(same ?? draft), name, link: draft.link }, true);
  return { name, ...(session ? { session } : {}) };
}
