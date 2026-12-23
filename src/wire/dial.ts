import { type Hello, type PairReveal, PROTOCOL } from "../protocol.ts";
import { equalBytes, fromHex, toHex } from "./bytes.ts";
import { Handshake, type KeyPair, MAX_MESSAGE, MAX_PAYLOAD, NoiseError } from "./noise.ts";
import { decodeTicket, NONCE, pairingCode, pairingCommit } from "./pairing.ts";
import { KEEPALIVE_MS, SILENCE_MS } from "./relay.ts";

export type DialOptions = {
  /** `ws://host:port/`. Taken from the ticket when left out. */
  url?: string;
  /** This device's static key pair, kept by the client between runs. */
  keyPair: KeyPair;
  /** The core's public key pinned at pairing. A core with another key is refused. */
  coreKey?: Uint8Array;
  /** A `wisp1:` ticket: pins the core's key it holds and pairs at once. */
  ticket?: string;
  /** The hello's fields. `dial()` sends the only hello. */
  client: string;
  protocol?: number;
  name?: string;
  /** A session link to present, for a device let into that one session (kb/session-links.md). */
  link?: { id: string; secret: string; name: string };
  /** False to connect as a known device only: an unknown key is refused at once. */
  pair?: boolean;
  handshakeMs?: number;
  /** Tests only. */
  keepaliveMs?: number;
  silenceMs?: number;
};

/** An open channel: whole JSON lines each way and the core's key to pin. */
export type Dialled = {
  coreKey: Uint8Array;
  /** False when pairing by code: store the key only after the person confirms the code. */
  verified: boolean;
  /** The pairing code worked out on this device, set before `pending` is passed on. */
  code: string;
  send(line: string): void;
  lines: AsyncIterable<string>;
  close(): void;
  /** Resolves with the reason once the channel closed. */
  closed: Promise<string>;
};

export class DialError extends Error {}

const EMPTY = new Uint8Array(0);

/** Runs the handshake, checks the core's key, then sends the hello. The caller reads `welcome` or `pending`. */
export function dial(options: DialOptions): Promise<Dialled> {
  const ticket = options.ticket === undefined ? undefined : decodeTicket(options.ticket);
  if (options.ticket !== undefined && !ticket) return Promise.reject(new DialError("this is not a wisp ticket"));
  const pinned = ticket?.coreKey ?? options.coreKey;
  const url = options.url ?? ticket?.addresses.find((a) => a.startsWith("ws://") || a.startsWith("wss://"));
  if (!url) return Promise.reject(new DialError("no address to dial"));
  const hs = new Handshake("initiator", options.keyPair);
  const ws = new WebSocket(url);
  ws.binaryType = "arraybuffer";

  const queue: string[] = [];
  let wake: (() => void) | undefined;
  let ended = false;
  let reason = "closed";
  let onClosed!: (why: string) => void;
  const closed = new Promise<string>((done) => (onClosed = done));
  let input = "";
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE));
  let hash: Uint8Array | undefined;
  let welcomed = false;
  let matched = false;
  let dead = false;
  let refuse!: (why: string) => false;

  let opened: Dialled | undefined;
  let heard = Date.now();
  let alive: ReturnType<typeof setInterval> | undefined;
  const finish = () => {
    clearInterval(alive);
    ended = true;
    wake?.();
    onClosed(reason);
  };
  return new Promise<Dialled>((resolve, reject) => {
    let send: ((bytes: Uint8Array) => void) | undefined;
    let receive: ((frame: Uint8Array) => Uint8Array) | undefined;
    const fail = (why: string) => {
      if (dead) return;
      dead = true;
      reason = why;
      if (!opened) reject(new DialError(why));
      ws.close();
    };
    refuse = (why) => {
      fail(why);
      return false;
    };
    const timer = setTimeout(() => fail("the handshake took too long"), options.handshakeMs ?? 10_000);

    ws.onopen = () => ws.send(hs.write());
    ws.onmessage = (event) => {
      if (dead) return;
      if (typeof event.data === "string") return fail("the core sent text where it must send binary");
      const frame = new Uint8Array(event.data as ArrayBuffer);
      try {
        if (!opened) {
          if (hs.read(frame).length) return fail("the core sent a handshake payload");
          if (pinned && !equalBytes(pinned, hs.remoteStatic!))
            return fail(`the core's key is not the one pinned: ${toHex(hs.remoteStatic!)}`);
          ws.send(hs.write());
          clearTimeout(timer);
          const pair = hs.split();
          send = (bytes) => {
            for (let at = 0; at < bytes.length; at += MAX_PAYLOAD)
              ws.send(pair.send.encrypt(EMPTY, bytes.subarray(at, at + MAX_PAYLOAD)));
          };
          receive = (f) => pair.receive.decrypt(EMPTY, f);
          hash = hs.hash;
          opened = {
            coreKey: hs.remoteStatic!,
            verified: pinned !== undefined,
            code: "",
            send: (line) => send!(encoder.encode(line.endsWith("\n") ? line : `${line}\n`)),
            lines: lines(),
            close: () => ws.close(1000),
            closed,
          };
          const hello: Hello = { type: "hello", protocol: options.protocol ?? PROTOCOL, client: options.client };
          if (options.pair !== false)
            hello.pair = {
              name: options.name ?? "",
              ...(ticket
                ? { ticket: { id: toHex(ticket.id), secret: toHex(ticket.secret) } }
                : { commit: toHex(pairingCommit(nonce)) }),
            };
          if (options.link) hello.link = options.link;
          opened.send(JSON.stringify(hello));
          alive = setInterval(() => {
            if (Date.now() - heard <= (options.silenceMs ?? SILENCE_MS)) return opened!.send('{"type":"ping"}');
            fail("the core went silent");
            finish();
          }, options.keepaliveMs ?? KEEPALIVE_MS);
          return resolve(opened);
        }
        if (frame.length > MAX_MESSAGE) return fail("a frame over 65535 bytes");
        heard = Date.now();
        input += decoder.decode(receive!(frame), { stream: true });
        for (let nl = input.indexOf("\n"); nl !== -1 && !dead; nl = input.indexOf("\n")) {
          const line = input.slice(0, nl);
          input = input.slice(nl + 1);
          if (line === '{"type":"pong"}') continue;
          if (welcomed || pairing(line)) queue.push(line);
        }
        wake?.();
      } catch (error) {
        fail(error instanceof NoiseError ? error.message : String(error));
      }
    };
    ws.onclose = (event) => {
      clearTimeout(timer);
      if (reason === "closed" && event.reason) reason = event.reason;
      if (!opened) reject(new DialError(reason === "closed" ? "the core closed the connection" : reason));
      finish();
    };
    ws.onerror = () => fail("the connection failed");
  });

  /** Code pairing before the welcome. False for a line not to pass on. */
  function pairing(line: string): boolean {
    let m: { type?: unknown; nonce?: unknown; code?: unknown };
    try {
      m = JSON.parse(line);
    } catch {
      return true;
    }
    if (m.type === "welcome") {
      if (!pinned && !matched) return refuse("the core welcomed this device without pairing it");
      welcomed = true;
    }
    if (m.type === "pair_nonce") {
      const theirs = typeof m.nonce === "string" ? fromHex(m.nonce) : undefined;
      if (opened!.code || !theirs || theirs.length !== NONCE) return refuse("the core sent a bad pairing nonce");
      opened!.code = pairingCode(hash!, nonce, theirs);
      opened!.send(JSON.stringify({ type: "pair_reveal", nonce: toHex(nonce) } satisfies PairReveal));
      return false;
    }
    if (m.type === "pending") {
      if (!opened!.code || m.code !== opened!.code)
        return refuse("the core shows another code than this device worked out");
      matched = true;
    }
    return true;
  }

  async function* lines(): AsyncGenerator<string> {
    while (true) {
      if (queue.length) {
        yield queue.shift()!;
        continue;
      }
      if (ended) return;
      await new Promise<void>((r) => (wake = r));
      wake = undefined;
    }
  }
}
