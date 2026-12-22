// RFC 8291 encryption and RFC 8292 VAPID tokens. Every primitive comes from crypto.subtle.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createFile } from "../durable.ts";
import { fromBase64Url, toBase64Url } from "../wire/bytes.ts";
import { StoreProblem } from "./devices.ts";

const subtle = crypto.subtle;
/** A copy on its own ArrayBuffer, which WebCrypto's types ask for. */
const own = (bytes: Uint8Array) => new Uint8Array(bytes);
/** A JWK as WebCrypto imports one. Bun's types lack the global JsonWebKey name. */
type Jwk = { kty: string; crv: string; d: string; x: string; y: string; ext: boolean };
const importJwk = (jwk: Jwk, algorithm: { name: string; namedCurve: string }, usages: ("sign" | "deriveBits")[]) =>
  subtle.importKey("jwk", jwk as never, algorithm, false, usages);
const text = (s: string) => new TextEncoder().encode(s);
const join2 = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

/** The core's VAPID key: an ECDSA P-256 private key, and its public point as 65 bytes. */
export type VapidKey = { privateKey: CryptoKey; publicKey: Uint8Array };

function jwkOf(privateKey: Uint8Array, publicKey: Uint8Array): Jwk {
  return {
    kty: "EC",
    crv: "P-256",
    d: toBase64Url(privateKey),
    x: toBase64Url(publicKey.subarray(1, 33)),
    y: toBase64Url(publicKey.subarray(33, 65)),
    ext: true,
  };
}

/**
 * The VAPID key pair in `push-key.json`, made on first use with mode 0600. Never replaced, since
 * subscriptions are bound to its public half.
 */
export async function vapidKey(data: string): Promise<VapidKey> {
  const path = join(data, "push-key.json");
  if (!existsSync(path)) {
    const algorithm = { name: "ECDSA", namedCurve: "P-256" };
    const pair = (await subtle.generateKey(algorithm, true, ["sign", "verify"])) as CryptoKeyPair;
    const publicKey = new Uint8Array(await subtle.exportKey("raw", pair.publicKey));
    const jwk = await subtle.exportKey("jwk", pair.privateKey);
    createFile(path, `${JSON.stringify({ publicKey: toBase64Url(publicKey), privateKey: jwk.d })}\n`);
    return { privateKey: pair.privateKey, publicKey };
  }
  if (process.platform !== "win32" && statSync(path).mode & 0o077)
    throw new StoreProblem(`${path} can be read by others: run chmod 600 ${path}`);
  try {
    const stored = JSON.parse(readFileSync(path, "utf8")) as { publicKey?: string; privateKey?: string };
    const publicKey = fromBase64Url(stored.publicKey ?? "")!;
    const secret = fromBase64Url(stored.privateKey ?? "")!;
    const privateKey = await importJwk(jwkOf(secret, publicKey), { name: "ECDSA", namedCurve: "P-256" }, ["sign"]);
    return { privateKey, publicKey };
  } catch {
    const what = "move it away to make a new one, and devices subscribe again";
    throw new StoreProblem(`${path} does not hold a push key: ${what}`);
  }
}

/**
 * The `Authorization` header for a push to `endpoint` (RFC 8292): an ES256 token for the push
 * service's origin, valid twelve hours, naming `sub` as the contact, and the public key.
 */
export async function vapidAuthorization(
  endpoint: string,
  sub: string,
  key: VapidKey,
  now = Date.now(),
): Promise<string> {
  const header = toBase64Url(text(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const exp = Math.floor(now / 1000) + 12 * 3600;
  const claims = toBase64Url(text(JSON.stringify({ aud: new URL(endpoint).origin, exp, sub })));
  const signed = await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key.privateKey, text(`${header}.${claims}`));
  const signature = new Uint8Array(signed);
  return `vapid t=${header}.${claims}.${toBase64Url(signature)}, k=${toBase64Url(key.publicKey)}`;
}

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, bytes: number): Promise<Uint8Array> {
  const key = await subtle.importKey("raw", own(ikm), "HKDF", false, ["deriveBits"]);
  const params = { name: "HKDF", hash: "SHA-256", salt: own(salt), info: own(info) };
  return new Uint8Array(await subtle.deriveBits(params, key, bytes * 8));
}

export type PushKeys = { p256dh: Uint8Array; auth: Uint8Array };

/** For the RFC's example only: a fixed salt and sender key instead of fresh ones. */
export type FixedForTest = { salt: Uint8Array; senderPrivate: Uint8Array; senderPublic: Uint8Array };

/** RFC 8291 aes128gcm in one record, with a fresh sender key and salt. The result is the whole body. */
export async function encryptPush(
  plaintext: Uint8Array,
  to: PushKeys,
  options: { padTo?: number; fixed?: FixedForTest } = {},
): Promise<Uint8Array> {
  const { fixed, padTo = 0 } = options;
  if (padTo && plaintext.length + 1 > padTo) {
    throw new Error(`a push of ${plaintext.length} bytes does not fit ${padTo}`);
  }
  if (to.p256dh.length !== 65 || to.auth.length !== 16) {
    throw new Error("a subscription needs a 65-byte p256dh and a 16-byte auth");
  }
  const ecdh = { name: "ECDH", namedCurve: "P-256" } as const;
  let senderPrivate: CryptoKey;
  let senderPublic: Uint8Array;
  if (fixed) {
    senderPrivate = await importJwk(jwkOf(fixed.senderPrivate, fixed.senderPublic), ecdh, ["deriveBits"]);
    senderPublic = fixed.senderPublic;
  } else {
    const pair = (await subtle.generateKey(ecdh, true, ["deriveBits"])) as CryptoKeyPair;
    senderPrivate = pair.privateKey;
    senderPublic = new Uint8Array(await subtle.exportKey("raw", pair.publicKey));
  }
  const browser = await subtle.importKey("raw", own(to.p256dh), ecdh, false, []);
  const secret = new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: browser }, senderPrivate, 256));
  const ikm = await hkdf(to.auth, secret, join2(text("WebPush: info\0"), to.p256dh, senderPublic), 32);
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, text("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, text("Content-Encoding: nonce\0"), 12);
  const aes = await subtle.importKey("raw", own(cek), "AES-GCM", false, ["encrypt"]);
  // The text, the last-record delimiter 2, then zeros up to `padTo` (RFC 8188).
  const record = new Uint8Array(Math.max(padTo, plaintext.length + 1));
  record.set(plaintext);
  record[plaintext.length] = 2;
  const sealed = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv: own(nonce) }, aes, record));
  const header = new Uint8Array(21);
  header.set(salt);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = senderPublic.length;
  return join2(header, senderPublic, sealed);
}

/** The inverse, as a browser does it, for the tests' fake push service. */
export async function decryptPush(body: Uint8Array, browserPrivate: Uint8Array, to: PushKeys): Promise<Uint8Array> {
  const ecdh = { name: "ECDH", namedCurve: "P-256" } as const;
  const salt = body.subarray(0, 16);
  const idlen = body[20]!;
  const senderPublic = body.subarray(21, 21 + idlen);
  const mine = await importJwk(jwkOf(browserPrivate, to.p256dh), ecdh, ["deriveBits"]);
  const sender = await subtle.importKey("raw", own(senderPublic), ecdh, false, []);
  const secret = new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: sender }, mine, 256));
  const ikm = await hkdf(to.auth, secret, join2(text("WebPush: info\0"), to.p256dh, senderPublic), 32);
  const cek = await hkdf(salt, ikm, text("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, text("Content-Encoding: nonce\0"), 12);
  const aes = await subtle.importKey("raw", own(cek), "AES-GCM", false, ["decrypt"]);
  const opened = await subtle.decrypt({ name: "AES-GCM", iv: own(nonce) }, aes, own(body.subarray(21 + idlen)));
  const padded = new Uint8Array(opened);
  let end = padded.length - 1;
  while (end >= 0 && padded[end] === 0) end--;
  if (padded[end] !== 2) throw new Error("a record without its delimiter");
  return padded.subarray(0, end);
}
