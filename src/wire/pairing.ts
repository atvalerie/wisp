import { sha256 } from "@noble/hashes/sha2.js";
import { fromBase64Url, toBase64Url, toHex } from "./bytes.ts";

/** A device's short id: the first 12 bytes of the SHA-256 of its static public key, in hex. */
export function deviceId(publicKey: Uint8Array): string {
  return toHex(sha256(publicKey).subarray(0, 12));
}

/** Bytes of each side's pairing nonce. */
export const NONCE = 32;

/** What the device sends first in code pairing: a hash that binds it to its nonce unseen. */
export function pairingCommit(deviceNonce: Uint8Array): Uint8Array {
  return sha256(concat(label("wisp pairing commit"), deviceNonce));
}

/** Eight digits both sides show in code pairing, from the handshake hash and both nonces. */
export function pairingCode(
  handshakeHash: Uint8Array,
  deviceNonce: Uint8Array,
  coreNonce: Uint8Array,
  digits = 8,
): string {
  const bytes = sha256(concat(label("wisp pairing code"), handshakeHash, deviceNonce, coreNonce));
  let n = 0;
  for (let i = 0; i < 6; i++) n = n * 256 + bytes[i]!;
  return String(n % 10 ** digits).padStart(digits, "0");
}

function label(text: string): Uint8Array {
  return new TextEncoder().encode(`${text}\0`);
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Lets one device pair once without comparing codes. `id` names it so a wrong secret burns the right one. */
export type Ticket = { id: Uint8Array; secret: Uint8Array; coreKey: Uint8Array; addresses: string[] };

const PREFIX = "wisp1:";
/** A session link: the same fields, for one session, used again by anyone who holds it (kb/session-links.md). */
export const LINK = "wisp1s:";
const ID = 8;
const SECRET = 16;
const KEY = 32;

/** `wisp1:` then base64url of id, secret, key, then each address after its length byte. */
export function encodeTicket(ticket: Ticket, prefix = PREFIX): string {
  const addresses = ticket.addresses.map((a) => new TextEncoder().encode(a));
  if (addresses.some((a) => a.length > 255)) throw new Error("an address in a ticket is at most 255 bytes");
  const parts = [ticket.id, ticket.secret, ticket.coreKey, ...addresses.flatMap((a) => [Uint8Array.of(a.length), a])];
  const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    bytes.set(p, at);
    at += p.length;
  }
  return prefix + toBase64Url(bytes);
}

export const encodeLink = (link: Ticket) => encodeTicket(link, LINK);
export const decodeLink = (text: string) => decodeTicket(text, LINK);
export const isLink = (text: string) => text.trim().startsWith(LINK);

/** The ticket in `text`, or undefined when it is not one this version reads. */
export function decodeTicket(text: string, prefix = PREFIX): Ticket | undefined {
  if (!text.startsWith(prefix)) return undefined;
  const bytes = fromBase64Url(text.slice(prefix.length).trim());
  if (!bytes || bytes.length < ID + SECRET + KEY) return undefined;
  const addresses: string[] = [];
  let at = ID + SECRET + KEY;
  while (at < bytes.length) {
    const length = bytes[at]!;
    if (at + 1 + length > bytes.length) return undefined;
    addresses.push(new TextDecoder().decode(bytes.subarray(at + 1, at + 1 + length)));
    at += 1 + length;
  }
  return {
    id: bytes.slice(0, ID),
    secret: bytes.slice(ID, ID + SECRET),
    coreKey: bytes.slice(ID + SECRET, ID + SECRET + KEY),
    addresses,
  };
}
