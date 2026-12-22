import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { relayLink } from "../src/core/relay-link.ts";
import { isPrivate, remoteLayer } from "../src/core/remote.ts";
import type { RequestBody } from "../src/protocol.ts";
import { fromHex, toHex } from "../src/wire/bytes.ts";
import { DialError, dial } from "../src/wire/dial.ts";
import { generateKeyPair } from "../src/wire/noise.ts";
import { decodeTicket } from "../src/wire/pairing.ts";
import { relayDeviceUrl } from "../src/wire/relay.ts";
import { type FakeCore, startFake, tempDir, type Watched } from "./support/harness.ts";
import { rawCore, relay } from "./support/relay.ts";
import { type Device, device } from "./support/remote.ts";

// No `expect(...).rejects` on a pending promise here: in one process it loses frames (kb/remote-tests.md).
let dir: ReturnType<typeof tempDir>;
let fake: FakeCore | undefined;
let r: ReturnType<typeof relay> | undefined;
const open: Device[] = [];
const stops: (() => void)[] = [];

afterEach(async () => {
  for (const d of open.splice(0)) d.close();
  for (const stop of stops.splice(0)) stop();
  await fake?.core.stop();
  fake = undefined;
  r?.stop();
  r = undefined;
  dir[Symbol.dispose]();
});

const ask = (c: Watched | Device, body: RequestBody) => c.request(body) as Promise<any>;
const failing = (p: Promise<unknown>) =>
  p.then(
    () => new Error("it was not refused"),
    (e: unknown) => e,
  );

async function until(check: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(10);
  }
}

/** A relay, and a core whose only remote path is that relay. */
async function setup(relayExtra: Parameters<typeof relay>[0] = {}) {
  dir = tempDir();
  r = relay(relayExtra);
  fake = await startFake(join(dir.path, "core"), {
    remote: { relay: r.url },
    remoteLayer: remoteLayer({ relayBackoff: { minMs: 30, maxMs: 200 } }),
  });
  const owner = await fake.client();
  await until(() => r!.cores().length === 1);
  const info = await ask(owner, { type: "core_info" });
  return { owner, coreKey: fromHex(info.remote.key)! };
}

async function byTicket(owner: Watched, name = "phone") {
  const { ticket } = await ask(owner, { type: "create_ticket" });
  const d = await device({ ticket, name });
  open.push(d);
  await d.next((m) => m.type === "welcome");
  return { d, ticket };
}

test("a device pairs by ticket through the relay and prompts, and the relay forwards only ciphertext", async () => {
  const { owner, coreKey } = await setup();
  const info = await ask(owner, { type: "core_info" });
  expect(info.remote.relay).toEqual({ url: r!.url, connected: true });
  const { d, ticket } = await byTicket(owner);
  expect(decodeTicket(ticket)!.addresses).toEqual([relayDeviceUrl(r!.url, coreKey)]);
  const marker = "plaintext-marker-7f3a";
  const { session } = await ask(d, { type: "create_session", cwd: dir.path, title: marker });
  await ask(d, { type: "attach", session: session.id, from: 0 });
  await ask(d, { type: "prompt", session: session.id, text: `hello ${marker}` });
  await d.next((m) => m.type === "event" && m.event.type === "turn_ended");
  expect(r!.frames.length).toBeGreaterThan(5);
  const all = Buffer.concat(r!.frames.map((f) => Buffer.from(f)));
  expect(all.includes(Buffer.from(marker))).toBe(false);
  expect(all.includes(Buffer.from("hello"))).toBe(false);
  expect(fake!.notes.some((n) => n.startsWith("device ") && n.includes("connected"))).toBe(true);
});

test("a guest's ticket has the relay first and no private address while the relay is up, the owner's own has both", async () => {
  dir = tempDir();
  r = relay();
  fake = await startFake(join(dir.path, "core"), {
    remote: { relay: r.url, listen: "127.0.0.1:0" },
    remoteLayer: remoteLayer({ relayBackoff: { minMs: 30, maxMs: 200 } }),
  });
  const owner = await fake.client();
  const remote = async () => (await ask(owner, { type: "core_info" })).remote;
  while (!(await remote()).relay.connected) await Bun.sleep(10);
  const info = await remote();
  const relayed = relayDeviceUrl(r.url, fromHex(info.key)!);
  const dials = async (more: object) =>
    decodeTicket((await ask(owner, { type: "create_ticket", worker: true, ...more } as RequestBody)).ticket)!.addresses;
  expect(await dials({})).toEqual([relayed]);
  expect(await dials({ reach: "all" })).toEqual([...info.addresses, relayed]);
  r.stop();
  while ((await remote()).relay.connected) await Bun.sleep(10);
  expect(await dials({})).toEqual([...info.addresses, relayed]);
});

test("private addresses are told from public ones", () => {
  const inside = [
    "192.168.3.123",
    "10.0.0.2",
    "172.16.0.1",
    "172.31.9.9",
    "100.64.0.1",
    "127.0.0.1",
    "[fd00::1]",
    "[::1]",
  ];
  const outside = ["203.0.113.5", "172.32.0.1", "100.128.0.1", "192.169.0.1", "[2001:db8::1]", "wisp.example.org"];
  expect(inside.filter((h) => !isPrivate(h))).toEqual([]);
  expect(outside.filter(isPrivate)).toEqual([]);
});

test("a key no core ever proved gets the clear refusal, through dial", async () => {
  await setup();
  for (const key of [generateKeyPair().publicKey, new Uint8Array(32)]) {
    const e = await failing(
      dial({ url: relayDeviceUrl(r!.url, key), keyPair: generateKeyPair(), client: "t", coreKey: key }),
    );
    expect(e).toBeInstanceOf(DialError);
    expect((e as Error).message).toBe("the core is not connected");
  }
});

test("a second connection proving the same key replaces the first, which comes back once the second is gone", async () => {
  dir = tempDir();
  r = relay();
  const key = generateKeyPair();
  const backoff = { minMs: 30, maxMs: 300 };
  const first = relayLink({ url: r.url, key, note: () => {}, open: () => undefined, backoff });
  stops.push(() => first.stop());
  await until(() => first.connected());
  const second = relayLink({ url: r.url, key, note: () => {}, open: () => undefined, backoff });
  await until(() => second.connected() && !first.connected());
  expect(first.problem()).toBe("another connection proved the same key");
  expect(r.cores()).toEqual([toHex(key.publicKey)]);
  second.stop();
  await until(() => first.connected());
});

test("a control handshake under another prologue fails, and the relay never takes the key", async () => {
  dir = tempDir();
  r = relay({ limits: { handshakeMs: 300 } });
  const key = generateKeyPair();
  const e = await rawCore(r.url, key, new Uint8Array(0)).then(
    () => undefined,
    (error: Error) => error,
  );
  expect(e).toBeInstanceOf(Error);
  await until(() => r!.notes.some((n) => n.includes("no handshake in time")));
  expect(r.cores()).toEqual([]);
});
