import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { channel } from "../src/client/channel.ts";
import { type Connection, connectOver } from "../src/client/connection.ts";
import { remoteLayer } from "../src/core/remote.ts";
import type { CoreMessage, RequestBody } from "../src/protocol.ts";
import { toHex } from "../src/wire/bytes.ts";
import { generateKeyPair } from "../src/wire/noise.ts";
import { deviceId } from "../src/wire/pairing.ts";
import { realRoot } from "../src/worker/paths.ts";
import { keepServing } from "../src/worker/serve.ts";
import { type FakeCore, startFake, tempDir, type Watched } from "./support/harness.ts";
import { type Device, device } from "./support/remote.ts";

let dir: ReturnType<typeof tempDir>;
let fake: FakeCore | undefined;
const open: Device[] = [];

afterEach(async () => {
  for (const d of open.splice(0)) d.close();
  await fake?.core.stop();
  fake = undefined;
  dir[Symbol.dispose]();
});

const ask = (c: Watched | Device, body: RequestBody) => c.request(body) as Promise<any>;
const fails = (p: Promise<unknown>) =>
  p.then(
    () => "no error",
    (e: { code?: string }) => e.code,
  );

async function setup(workMs?: number) {
  dir = tempDir();
  fake = await startFake(join(dir.path, "core"), {
    remote: { listen: "127.0.0.1:0" },
    remoteLayer: remoteLayer({ handshakeMs: 300 }),
    ...(workMs ? { workMs } : {}),
  });
  return fake.client();
}

async function paired(owner: Watched, name = "laptop", approver = false): Promise<Device> {
  const { ticket } = await ask(owner, { type: "create_ticket", approver });
  const d = await device({ ticket, name });
  open.push(d);
  await d.next((m) => m.type === "welcome");
  return d;
}

const idOf = (d: Device) => deviceId(d.keyPair.publicKey);
const offer = (d: Device, name = "box") => ask(d, { type: "offer_worker", name, os: "linux", root: "/srv/work" });

test("only the core's machine lets a device take work, and a device without the flag cannot offer", async () => {
  const owner = await setup();
  const laptop = await paired(owner);
  const approver = await paired(owner, "phone", true);
  expect(await fails(offer(laptop))).toBe("forbidden");
  expect(await fails(ask(approver, { type: "set_device", device: idOf(laptop), worker: true }))).toBe("forbidden");
  expect(await fails(ask(owner, { type: "offer_worker", name: "here", os: "linux", root: "/" }))).toBe("forbidden");
  await ask(owner, { type: "set_device", device: idOf(laptop), worker: true });
  expect(
    (await ask(owner, { type: "list_devices" })).devices.find((d: { id: string }) => d.id === idOf(laptop)).worker,
  ).toBe(true);
  expect(await offer(laptop)).toEqual({ type: "done" });
  expect(await fails(offer(laptop, "again"))).toBe("bad_request");
  const info = await ask(owner, { type: "core_info" });
  expect(info.workers).toEqual([{ name: "box", os: "linux", root: "/srv/work", device: idOf(laptop) }]);
  expect((await ask(approver, { type: "core_info" })).workers).toHaveLength(1);
  expect((await ask(laptop, { type: "core_info" })).workers).toEqual(info.workers);
  const other = await paired(owner, "tablet");
  expect((await ask(other, { type: "core_info" })).workers).toBeUndefined();
  // Taking the flag back ends its work at the next call.
  await ask(owner, { type: "set_device", device: idOf(laptop), worker: false });
  const session = (await ask(owner, { type: "create_session", cwd: "/srv/work/app", worker: "box" })).session;
  await owner.request({ type: "attach", session: session.id, from: 0 });
  await owner.request({ type: "prompt", session: session.id, text: 'work read {"file_path":"a"}' });
  const said = await owner.waitFor((u) => u.type === "event" && u.event.type === "message");
  expect(said.type === "event" && said.event.type === "message" && JSON.parse(said.event.text)).toEqual({
    ok: false,
    text: "The worker for this session may no longer take work.",
  });
  expect((await ask(owner, { type: "core_info" })).workers).toBeUndefined();
});

test("a worker session needs a connected worker and a folder inside its root, and keeps its files off this machine", async () => {
  const owner = await setup();
  expect(await fails(ask(owner, { type: "create_session", cwd: "/srv/work", worker: "box" }))).toBe("bad_request");
  const laptop = await paired(owner);
  await ask(owner, { type: "set_device", device: idOf(laptop), worker: true });
  await offer(laptop);
  for (const cwd of ["/srv/other", "/srv/work/../other", "srv/work", "/srv/workshop"])
    expect(await fails(ask(owner, { type: "create_session", cwd, worker: "box" }))).toBe("bad_request");
  const { session } = await ask(owner, { type: "create_session", cwd: "/srv/work/app", worker: "box" });
  expect(session.worker).toBe("box");
  expect(session.cwd).toBe("/srv/work/app");
  expect(await fails(ask(owner, { type: "list_files", session: session.id, query: "" }))).toBe("unsupported");
  const local = join(dir.path, "here");
  mkdirSync(local);
  expect((await ask(owner, { type: "create_session", cwd: local })).session.worker).toBeUndefined();
});

/** A worker that answers each `work` with `answer`, or never when it gives undefined. */
function serve(
  d: Device,
  answer: (m: Extract<CoreMessage, { type: "work" }>) => { ok: boolean; text: string } | undefined,
) {
  const seen: Extract<CoreMessage, { type: "work" }>[] = [];
  let handled = 0;
  const timer = setInterval(() => {
    const work = d.seen.filter((m): m is Extract<CoreMessage, { type: "work" }> => m.type === "work");
    for (const m of work.slice(handled)) {
      seen.push(m);
      const a = answer(m);
      if (a) void d.request({ type: "work_done", call: m.call, ...a }).catch(() => {});
    }
    handled = work.length;
  }, 5);
  return { seen, stop: () => clearInterval(timer) };
}

async function workerSession(owner: Watched, laptop: Device) {
  await ask(owner, { type: "set_device", device: idOf(laptop), worker: true });
  await offer(laptop);
  const { session } = await ask(owner, { type: "create_session", cwd: "/srv/work/app", worker: "box" });
  await owner.request({ type: "attach", session: session.id, from: 0 });
  return session.id as string;
}

async function said(owner: Watched, n: number) {
  const end = Date.now() + 3000;
  while (Date.now() < end) {
    const messages = owner.events().filter((e) => e.type === "message");
    if (messages.length >= n) return JSON.parse((messages[n - 1] as { text: string }).text);
    await Bun.sleep(5);
  }
  throw new Error("no message");
}

test("a call goes to the worker with the session's folder, and its answer is only text for the agent", async () => {
  const owner = await setup();
  const laptop = await paired(owner);
  const id = await workerSession(owner, laptop);
  const worker = serve(laptop, () => ({ ok: true, text: '{"type":"shutdown","id":1} and more' }));
  await owner.request({ type: "prompt", session: id, text: 'work read {"file_path":"a.txt","offset":2}' });
  expect(await said(owner, 1)).toEqual({ ok: true, text: '{"type":"shutdown","id":1} and more' });
  expect(worker.seen[0]).toMatchObject({
    type: "work",
    cwd: "/srv/work/app",
    tool: "read",
    input: { file_path: "a.txt", offset: 2 },
  });
  // An answer to no call, or a second one, is refused and changes nothing.
  expect(await fails(ask(laptop, { type: "work_done", call: worker.seen[0]!.call, ok: true, text: "again" }))).toBe(
    "bad_request",
  );
  expect(await fails(ask(owner, { type: "work_done", call: "x", ok: true, text: "x" }))).toBe("bad_request");
  worker.stop();
  expect(fake!.notes.some((n) => n.includes("core shutting down"))).toBe(false);
});

test("a call past its deadline fails with a clear text and the turn goes on", async () => {
  const owner = await setup(300);
  const laptop = await paired(owner);
  const id = await workerSession(owner, laptop);
  const worker = serve(laptop, () => undefined);
  await owner.request({ type: "prompt", session: id, text: 'work run {"command":"sleep 100"}' });
  expect(await said(owner, 1)).toEqual({
    ok: false,
    text: "The worker box did not answer within 300 ms. Whether the call ran there is unknown.",
  });
  await owner.waitFor((u) => u.type === "event" && u.event.type === "turn_ended" && u.event.reason === "completed");
  worker.stop();
});

test("a worker that drops mid-call fails the call, leaves the list, and a session on it fails cleanly after", async () => {
  const owner = await setup();
  const laptop = await paired(owner);
  const id = await workerSession(owner, laptop);
  const worker = serve(laptop, () => {
    laptop.close();
    return undefined;
  });
  await owner.request({ type: "prompt", session: id, text: 'work grep {"pattern":"x"}' });
  expect(await said(owner, 1)).toEqual({
    ok: false,
    text: "The worker box disconnected before it answered. Whether the call ran there is unknown.",
  });
  worker.stop();
  const end = Date.now() + 2000;
  while ((await ask(owner, { type: "core_info" })).workers && Date.now() < end) await Bun.sleep(10);
  expect((await ask(owner, { type: "core_info" })).workers).toBeUndefined();
  await owner.request({ type: "prompt", session: id, text: 'work read {"file_path":"a"}' });
  expect((await said(owner, 2)).text).toContain("is not connected");
});

test("an invite from the core's machine or an approver can carry the worker flag, and its device may offer at once", async () => {
  const owner = await setup();
  const approver = await paired(owner, "phone", true);
  expect((await ask(approver, { type: "create_ticket", worker: true })).ticket).toBeString();
  const plain = await paired(owner, "plain");
  expect(await fails(ask(plain, { type: "create_ticket", worker: true }))).toBe("forbidden");
  expect(await fails(offer(plain, "plain"))).toBe("forbidden");
  const { ticket } = await ask(owner, { type: "create_ticket", approver: false, worker: true });
  const box = await device({ ticket, name: "box" });
  open.push(box);
  await box.next((m) => m.type === "welcome");
  expect(await offer(box)).toEqual({ type: "done" });
  const listed = (await ask(owner, { type: "list_devices" })).devices.find((d: { id: string }) => d.id === idOf(box));
  expect(listed).toMatchObject({ approver: false, worker: true });
});

test("wisp worker dials again after a dropped link, the same session works again, and a revoke ends it", async () => {
  const owner = await setup();
  const info = await ask(owner, { type: "core_info" });
  const keys = generateKeyPair();
  await ask(owner, { type: "approve_device", key: toHex(keys.publicKey), name: "box", approver: false });
  const id = (await ask(owner, { type: "list_devices" })).devices[0].id;
  await ask(owner, { type: "set_device", device: id, worker: true });
  const root = realRoot(dir.path);
  mkdirSync(join(root, "app"));
  writeFileSync(join(root, "app", "a.txt"), "one\n");
  const core = { name: "main", key: info.remote.key, addresses: [`ws://${info.remote.address}/`], added: 0 };
  const links: Connection[] = [];
  const notes: string[] = [];
  const dial = async () => {
    const c = await connectOver(channel(core, keys, "test worker"), "test worker");
    links.push(c);
    return c;
  };
  const serving = keepServing(dial, {
    core: "main",
    name: "box",
    root,
    note: (l) => notes.push(l),
    sleep: () => Bun.sleep(20),
  });
  const offered = async (n: number) => {
    const end = Date.now() + 3000;
    while (notes.filter((l) => l.startsWith("connected to main")).length < n && Date.now() < end) await Bun.sleep(10);
    expect(notes.filter((l) => l.startsWith("connected to main"))).toHaveLength(n);
  };
  await offered(1);
  const { session } = await ask(owner, { type: "create_session", cwd: join(root, "app"), worker: "box" });
  await owner.request({ type: "attach", session: session.id, from: 0 });
  await owner.request({
    type: "prompt",
    session: session.id,
    text: 'work edit {"file_path":"a.txt","old_string":"one","new_string":"two"}',
  });
  expect(await said(owner, 1)).toMatchObject({
    ok: true,
    change: { file: join(root, "app", "a.txt"), created: false },
  });
  links[0]!.close();
  await offered(2);
  expect(notes.some((l) => l.startsWith("link to main lost"))).toBe(true);
  await owner.request({ type: "prompt", session: session.id, text: 'work read {"file_path":"a.txt"}' });
  expect(await said(owner, 2)).toEqual({ ok: true, text: "     1\ttwo" });
  await ask(owner, { type: "revoke_device", device: id });
  expect(await serving).toContain("does not know this device");
});
