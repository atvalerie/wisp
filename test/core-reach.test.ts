import { afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DeviceStore } from "../src/core/devices.ts";
import { OWN_RULES } from "../src/core/reach.ts";
import { remoteLayer } from "../src/core/remote.ts";
import type { CoreMessage, RequestBody } from "../src/protocol.ts";
import { deviceId } from "../src/wire/pairing.ts";
import { type FakeCore, startFake, tempDir, type Watched } from "./support/harness.ts";
import { browserSubscription, fakePushService } from "./support/push.ts";
import { type Device, device } from "./support/remote.ts";

let dir: ReturnType<typeof tempDir>;
let fake: FakeCore | undefined;
let service: ReturnType<typeof fakePushService>;
const open: Device[] = [];

afterEach(async () => {
  for (const d of open.splice(0)) d.close();
  await fake?.core.stop();
  fake = undefined;
  service.stop();
  dir[Symbol.dispose]();
});

const ask = (c: Watched | Device, body: RequestBody) => c.request(body) as Promise<any>;
const code = (p: Promise<unknown>) =>
  p.then(
    () => "no error",
    (e: { code?: string }) => e.code,
  );
const ROOT = "C:\\proj";

async function until(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await Bun.sleep(10);
  return check();
}

async function paired(owner: Watched, name: string, body: Partial<Extract<RequestBody, { type: "create_ticket" }>>) {
  const { ticket } = await ask(owner, { type: "create_ticket", ...body });
  const d = await device({ ticket, name });
  open.push(d);
  await d.next((m) => m.type === "welcome");
  return d;
}

/** The owner with a session here, a friend's `own` device lending C:\proj with a session of its own there. */
async function setup() {
  dir = tempDir();
  service = fakePushService();
  fake = await startFake(join(dir.path, "core"), {
    remote: { listen: "127.0.0.1:0", pushContact: "https://wisp.example.org", showEmail: true },
    remoteLayer: remoteLayer({ pushTiming: { coalesceMs: 50, timeoutMs: 10_000 }, pushTestHosts: [service.host] }),
  });
  const owner = await fake.client();
  const home = join(dir.path, "home");
  mkdirSync(home);
  const mine = (await ask(owner, { type: "create_session", cwd: home })).session.id as string;
  const box = await paired(owner, "box", { worker: true });
  await ask(box, { type: "offer_worker", name: "box", os: "win32", root: ROOT });
  const theirs = (await ask(box, { type: "create_session", cwd: `${ROOT}\\app`, worker: "box" })).session.id as string;
  return { owner, box, mine, theirs, id: deviceId(box.keyPair.publicKey) };
}

test("a worker ticket makes an own device, told so in its welcome, and the reach rules hold both ways", async () => {
  const { owner, box, id } = await setup();
  const welcome = box.seen.find((m) => m.type === "welcome") as Extract<CoreMessage, { type: "welcome" }>;
  expect(welcome).toMatchObject({ reach: "own", user: "", home: "", cwd: "" });
  const devices = (await ask(owner, { type: "list_devices" })).devices;
  expect(devices.find((d: { id: string }) => d.id === id)).toMatchObject({
    reach: "own",
    approver: false,
    worker: true,
  });
  const second = await paired(owner, "my-laptop", { worker: true, reach: "all", approver: false });
  expect((second.seen.find((m) => m.type === "welcome") as { reach?: string }).reach).toBe("all");
  const phone = await paired(owner, "phone", { approver: true });
  expect((phone.seen.find((m) => m.type === "welcome") as { reach?: string }).reach).toBe("all");
  expect(await code(ask(owner, { type: "create_ticket", worker: true, approver: true }))).toBe("bad_request");
  // An approver invites with a reach (kb/owner-devices.md), and changes no paired device's.
  expect((await ask(phone, { type: "create_ticket", reach: "own" })).ticket).toBeString();
  expect(await code(ask(phone, { type: "set_device", device: id, reach: "all" }))).toBe("forbidden");
  expect(await code(ask(owner, { type: "set_device", device: id, approver: true }))).toBe("bad_request");
  expect(await code(ask(owner, { type: "set_device", device: deviceId(phone.keyPair.publicKey), reach: "own" }))).toBe(
    "bad_request",
  );
  await ask(owner, { type: "set_device", device: id, reach: "all" });
  expect(await ask(box, { type: "list_sessions" }).then((r) => r.sessions.length)).toBe(2);
});

test("an own device sees, opens and drives only the sessions on its own worker", async () => {
  const { owner, box, mine, theirs } = await setup();
  expect((await ask(box, { type: "list_sessions" })).sessions.map((s: { id: string }) => s.id)).toEqual([theirs]);
  const other = { session: mine };
  const refused: RequestBody[] = [
    { type: "attach", ...other, from: 0 },
    { type: "prompt", ...other, text: "touch /home/ada/1.txt" },
    { type: "answer", ...other, ask: "a", choice: "allow" },
    { type: "cancel", ...other },
    { type: "unqueue", ...other, queued: "q" },
    { type: "set_title", ...other, title: "x" },
    { type: "delete_session", ...other },
    { type: "archive_session", ...other, archived: true },
    { type: "configure_agent", ...other, model: "fake-2" },
    { type: "agent_options", ...other },
    { type: "read_image", ...other, path: "x.png" },
    { type: "create_session", cwd: join(dir.path, "home") },
    { type: "create_session", cwd: "C:\\proj", worker: "nobody" },
    { type: "create_session", cwd: "C:\\proj", worker: "box", like: mine },
    { type: "configure_agent", session: theirs, profile: "default" },
    { type: "list_devices" },
    { type: "set_config", edit: { table: "agent", key: "model", value: "x" } } as RequestBody,
    { type: "introduce", device: "x", cores: [] },
    { type: "refresh_limits" },
    { type: "create_ticket" },
  ];
  for (const r of refused) expect(`${r.type} ${await code(ask(box, r))}`).toBe(`${r.type} forbidden`);
  expect(await code(ask(box, { type: "create_session", cwd: "D:\\other", worker: "box" }))).toBe("bad_request");
  await ask(box, { type: "configure_agent", session: theirs, model: "fake-2", mode: "plan" });
  await ask(box, { type: "configure_agent", session: theirs, mode: "default" });
  await ask(box, { type: "attach", session: theirs, from: 0 });
  await ask(box, { type: "prompt", session: theirs, text: "hello" });
  expect(await until(() => box.events().some((e) => e.type === "message"))).toBe(true);
  // The owner's own session stays untouched.
  expect(
    (await ask(owner, { type: "list_sessions" })).sessions.find((s: { id: string }) => s.id === mine).agents[0].state,
  ).toBe("idle");
});

test("an own device is told only of its own sessions, its profiles' limits, and no paths, emails or other workers", async () => {
  const { owner, box, mine, theirs } = await setup();
  const info = await ask(box, { type: "core_info" });
  expect(info).toMatchObject({ data: "", socket: "" });
  // Its own computer and no other: a second guest's computer never shows.
  const other = await paired(owner, "den", { worker: true });
  await ask(other, { type: "offer_worker", name: "den", os: "linux", root: "/srv/den" });
  expect((await ask(owner, { type: "core_info" })).workers.map((w: { name: string }) => w.name).sort()).toEqual([
    "box",
    "den",
  ]);
  expect((await ask(box, { type: "core_info" })).workers).toEqual([
    expect.objectContaining({ name: "box", root: ROOT }),
  ]);
  expect((await ask(other, { type: "core_info" })).workers.map((w: { name: string }) => w.name)).toEqual(["den"]);
  expect(info.workers).toEqual([expect.objectContaining({ name: "box" })]);
  expect(info.config).toBeUndefined();
  expect(info.remote.address).toBeUndefined();
  expect(info.profiles.every((p: { dir?: string; account?: { email?: string } }) => !p.dir && !p.account?.email)).toBe(
    true,
  );
  const before = box.seen.length;
  await ask(owner, { type: "set_title", session: mine, title: "secret plans" });
  await ask(box, { type: "set_title", session: theirs, title: "lent" });
  await ask(owner, { type: "prompt", session: mine, text: "limits" });
  expect(await until(() => box.seen.slice(before).some((m) => m.type === "session" && m.session.id === theirs))).toBe(
    true,
  );
  expect(await until(() => box.seen.slice(before).some((m) => m.type === "limits"))).toBe(true);
  expect(box.seen.slice(before).some((m) => m.type === "session" && m.session.id === mine)).toBe(false);
  await ask(owner, { type: "delete_session", session: mine });
  await ask(box, { type: "delete_session", session: theirs });
  expect(await until(() => box.seen.some((m) => m.type === "session_deleted" && m.session === theirs))).toBe(true);
  expect(box.seen.some((m) => m.type === "session_deleted" && m.session === mine)).toBe(false);
  expect(JSON.stringify(box.seen)).not.toContain(dir.path);
});

test("web push tells an own device of its own sessions only", async () => {
  const { owner, box, mine, theirs } = await setup();
  const phone = await paired(owner, "phone", {});
  for (const [d, secret] of [
    [box, "box"],
    [phone, "phone"],
  ] as const)
    await ask(d, { type: "push_subscribe", subscription: (await browserSubscription(service.endpoint(secret))).json });
  await ask(owner, { type: "prompt", session: mine, text: "hello" });
  expect(await until(() => service.received.some((r) => r.path === "/push/phone"))).toBe(true);
  await Bun.sleep(200);
  expect(service.received.some((r) => r.path === "/push/box")).toBe(false);
  await ask(owner, { type: "prompt", session: theirs, text: "hello" });
  expect(await until(() => service.received.some((r) => r.path === "/push/box"))).toBe(true);
});

test("every request type has a decision for own devices, and closed is the default", () => {
  const protocol = readFileSync(join(import.meta.dir, "..", "src", "protocol.ts"), "utf8");
  const body = protocol.slice(
    protocol.indexOf("export type RequestBody ="),
    protocol.indexOf("export type PushSubscriptionInput"),
  );
  const types = [...new Set([...body.matchAll(/\| \{\s*type: "([a-z_]+)"/g)].map((m) => m[1]!))].sort();
  expect(Object.keys(OWN_RULES).sort()).toEqual(types);
});

test("devices stored before reach existed reach all, and own is kept", () => {
  using folder = tempDir();
  const key = (n: number) => "0".repeat(63) + n;
  const id = (n: number) => deviceId(Uint8Array.from(Buffer.from(key(n), "hex")));
  const devices = [1, 2].map((n) => ({
    id: id(n),
    key: key(n),
    name: `d${n}`,
    added: 1,
    approver: false,
    ...(n === 2 ? { reach: "own", worker: true } : {}),
  }));
  writeFileSync(join(folder.path, "devices.json"), JSON.stringify({ devices }));
  const store = new DeviceStore(folder.path);
  expect(store.byId(id(1))?.reach).toBeUndefined();
  expect(store.byId(id(2))?.reach).toBe("own");
});
