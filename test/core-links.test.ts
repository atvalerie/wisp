import { afterEach, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { knownCores } from "../src/client/cores.ts";
import { readCore } from "../src/client/kept.ts";
import { linkText, linkUrl } from "../src/client/session-link.ts";
import { remoteLayer } from "../src/core/remote.ts";
import type { RequestBody } from "../src/protocol.ts";
import { keepLink } from "../src/tui/join-link.ts";
import { toHex } from "../src/wire/bytes.ts";
import { decodeLink, encodeLink } from "../src/wire/pairing.ts";
import { type FakeCore, startFake, tempDir, type Watched } from "./support/harness.ts";
import { type Device, device } from "./support/remote.ts";

let dir: ReturnType<typeof tempDir> | undefined;
let fake: FakeCore | undefined;
const open: Device[] = [];

afterEach(async () => {
  for (const d of open.splice(0)) d.close();
  await fake?.core.stop();
  fake = undefined;
  dir?.[Symbol.dispose]();
  dir = undefined;
});

const ask = (c: Watched | Device, body: RequestBody) => c.request(body) as Promise<any>;
const code = (p: Promise<unknown>) =>
  p.then(
    () => "no error",
    (e: { code?: string }) => e.code,
  );

async function until(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await Bun.sleep(10);
  return check();
}

async function setup() {
  dir = tempDir();
  fake = await startFake(join(dir.path, "core"), {
    remote: { listen: "127.0.0.1:0", pushContact: "https://wisp.example.org" },
    remoteLayer: remoteLayer({ pushTiming: { coalesceMs: 50, timeoutMs: 10_000 } }),
  });
  const owner = await fake.client();
  const home = join(dir.path, "home");
  mkdirSync(home);
  const shared = (await ask(owner, { type: "create_session", cwd: home })).session.id as string;
  const other = (await ask(owner, { type: "create_session", cwd: home })).session.id as string;
  return { owner, shared, other };
}

/** Dials with the link the way `wisp join` does: no pairing, the link in the hello. */
async function visit(text: string, name = "ann") {
  const link = decodeLink(text)!;
  const d = await device({
    url: link.addresses[0],
    coreKey: link.coreKey,
    pair: false,
    link: { id: toHex(link.id), secret: toHex(link.secret), name },
  });
  open.push(d);
  return d;
}

test("anyone with a session's link sees only that session and prompts it while the mode asks", async () => {
  const { owner, shared, other } = await setup();
  const { link } = await ask(owner, { type: "share_link", session: shared, on: true });
  expect(link).toStartWith("wisp1s:");
  expect((await ask(owner, { type: "share_link", session: shared, on: true })).link).toBe(link);
  expect((await ask(owner, { type: "list_sessions" })).sessions.find((s: { id: string }) => s.id === shared).link).toBe(
    true,
  );

  const ann = await visit(link);
  const welcome = await ann.next((m) => m.type === "welcome");
  expect(welcome).toMatchObject({ session: shared });
  expect((await ask(ann, { type: "list_sessions" })).sessions.map((s: { id: string }) => s.id)).toEqual([shared]);
  expect(await code(ask(ann, { type: "attach", session: other, from: 0 }))).toBe("forbidden");
  expect(await code(ask(ann, { type: "share_link", session: shared, on: false }))).toBe("forbidden");
  expect(await code(ask(ann, { type: "create_ticket" }))).toBe("forbidden");

  await ask(ann, { type: "attach", session: shared, from: 0 });
  await ask(owner, { type: "configure_agent", session: shared, mode: "default" });
  await ask(ann, { type: "prompt", session: shared, text: "hello" });
  expect(await until(() => ann.events().some((e) => e.type === "message"))).toBe(true);
  expect((await ask(ann, { type: "create_session_note", session: shared, text: "hi" })).note.text).toBe("hi");

  await ask(owner, { type: "share_link", session: shared, on: false });
  await ann.closed;
  const again = await visit(link);
  expect(await again.next((m) => m.type === "error")).toMatchObject({
    message: expect.stringContaining("this link doesn't work anymore"),
  });
});

test("a made-up link is refused", async () => {
  const { owner, shared } = await setup();
  const { link } = await ask(owner, { type: "share_link", session: shared, on: true });
  const real = decodeLink(link)!;
  const d = await device({
    url: real.addresses[0],
    coreKey: real.coreKey,
    pair: false,
    link: { id: toHex(real.id), secret: "00".repeat(16), name: "eve" },
  });
  open.push(d);
  expect(await d.next((m) => m.type === "error")).toMatchObject({
    message: expect.stringContaining("this link doesn't work anymore"),
  });
});

test("wisp join keeps the core with the link and learns the session it opens", async () => {
  const { owner, shared } = await setup();
  const { link } = await ask(owner, { type: "share_link", session: shared, on: true });
  const folder = join(dir!.path, "client");
  mkdirSync(folder);
  const kept = await keepLink(link, "ann", folder);
  expect(kept).toMatchObject({ session: shared });
  const [core] = knownCores(folder);
  expect(core?.link).toMatchObject({ name: "ann" });
  expect(readCore(JSON.parse(JSON.stringify(core)))).toEqual(core!);
  expect(readCore({ ...core, link: { id: "x", secret: "y", name: "ann" } })).toMatchObject({
    problem: expect.any(String),
  });
  await ask(owner, { type: "share_link", session: shared, on: false });
  expect(await keepLink(link, "ann", folder)).toMatchObject({
    problem: expect.stringContaining("doesn't work anymore"),
  });
});

test("a link reads from its text or a page address, and goes out as the relay's page", () => {
  expect(linkText("nope")).toBeUndefined();
  const relayed = `wss://relay.example.org/c/${"ab".repeat(32)}`;
  const ticket = { id: new Uint8Array(8), secret: new Uint8Array(16), coreKey: new Uint8Array(32).fill(1) };
  const made = encodeLink({ ...ticket, addresses: ["ws://192.168.1.2:7700", relayed] });
  const url = linkUrl(made);
  expect(url).toStartWith("https://relay.example.org/#wisp1s:");
  expect(decodeLink(linkText(url)!)?.addresses).toEqual([relayed]);
  expect(linkText(` ${made} `)).toBe(made);
  expect(linkUrl(encodeLink({ ...ticket, addresses: ["ws://192.168.1.2:7700"] }))).toStartWith("wisp1s:");
});

test("a paired device holding a link that is off still comes in on its pairing", async () => {
  const { owner, shared } = await setup();
  const { link } = await ask(owner, { type: "share_link", session: shared, on: true });
  const real = decodeLink(link)!;
  const { ticket } = await ask(owner, { type: "create_ticket" });
  const paired = await device({ ticket, name: "phone" });
  open.push(paired);
  await paired.next((m) => m.type === "welcome");
  await ask(owner, { type: "share_link", session: shared, on: false });
  const back = await device(
    {
      url: real.addresses[0],
      coreKey: real.coreKey,
      pair: false,
      link: { id: toHex(real.id), secret: toHex(real.secret), name: "phone" },
    },
    paired.keyPair,
  );
  open.push(back);
  expect(await back.next((m) => m.type === "welcome" || m.type === "error")).toMatchObject({ type: "welcome" });
});
