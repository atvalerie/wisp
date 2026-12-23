// Browser-safe: the web client imports this too.
import { toHex } from "../wire/bytes.ts";
import { decodeLink, encodeLink, LINK } from "../wire/pairing.ts";
import type { KnownCore } from "./kept.ts";

const RELAYED = /^wss?:\/\/[^/]+\/c\/[0-9a-f]{64}$/;

/** The link to hand out: a web page on the relay when there is one, which `wisp join` reads too. */
export function linkUrl(text: string): string {
  const link = decodeLink(text);
  const relayed = link?.addresses.find((a) => RELAYED.test(a));
  if (!link || !relayed) return text;
  const url = new URL(relayed);
  const scheme = url.protocol === "wss:" ? "https" : "http";
  return `${scheme}://${url.host}/#${encodeLink({ ...link, addresses: [relayed] })}`;
}

/** The `wisp1s:` text in a pasted link or page address, or undefined. */
export function linkText(input: string): string | undefined {
  let text = input.trim();
  const hash = text.indexOf("#");
  if (hash >= 0) text = text.slice(hash + 1);
  try {
    text = decodeURIComponent(text).trim();
  } catch {
    return undefined;
  }
  return text.startsWith(LINK) && decodeLink(text) ? text : undefined;
}

/** A core to keep for a link: its key and addresses, and the link given at every connect. */
export function linkedCore(text: string, name: string, who: string): KnownCore | undefined {
  const link = decodeLink(text);
  if (!link?.addresses.length) return undefined;
  return {
    name,
    key: toHex(link.coreKey),
    addresses: link.addresses,
    added: Date.now(),
    link: { id: toHex(link.id), secret: toHex(link.secret), name: who },
  };
}
