import { afterEach, expect, test } from "bun:test";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { remoteLayer } from "../src/core/remote.ts";
import type { RequestBody } from "../src/protocol.ts";
import { deviceId } from "../src/wire/pairing.ts";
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

async function guest(owner: Watched, name: string, root: string) {
  const { ticket } = await ask(owner, { type: "create_ticket", worker: true });
  const d = await device({ ticket, name });
  open.push(d);
  await d.next((m) => m.type === "welcome");
  await ask(d, { type: "offer_worker", name, os: "linux", root });
  return { d, id: deviceId(d.keyPair.publicKey) };
}

async function setup(guestModes?: "ask" | "auto" | "any") {
  dir = tempDir();
  fake = await startFake(join(dir.path, "core"), {
    remote: { listen: "127.0.0.1:0", pushContact: "https://wisp.example.org", ...(guestModes ? { guestModes } : {}) },
    remoteLayer: remoteLayer({ pushTiming: { coalesceMs: 50, timeoutMs: 10_000 } }),
  });
  const owner = await fake.client();
  const project = realpathSync(dir.path);
  const app = join(project, "app");
  const other = join(project, "other");
  mkdirSync(join(app, "web"), { recursive: true });
  mkdirSync(other);
  const inApp = (await ask(owner, { type: "create_session", cwd: app })).session.id as string;
  const elsewhere = (await ask(owner, { type: "create_session", cwd: other })).session.id as string;
  const ann = await guest(owner, "ann", "/srv/ann");
  const bob = await guest(owner, "bob", "/srv/bob");
  return { owner, app, other, inApp, elsewhere, ann, bob };
}

const listed = async (d: Device) =>
  (await ask(d, { type: "list_sessions" })).sessions.map((s: { id: string }) => s.id).sort();

test("a session shared with one guest is that guest's to see and prompt, and no one else's", async () => {
  const { owner, elsewhere, ann, bob } = await setup();
  expect(await code(ask(ann.d, { type: "share_with", device: bob.id, session: elsewhere, on: true }))).toBe(
    "forbidden",
  );
  const { shares } = await ask(owner, { type: "share_with", device: ann.id, session: elsewhere, on: true });
  expect(shares).toEqual([{ device: ann.id, session: elsewhere }]);
  expect(await until(() => ann.d.seen.some((m) => m.type === "session" && m.session.id === elsewhere))).toBe(true);
  expect(await listed(ann.d)).toEqual([elsewhere]);
  expect(await listed(bob.d)).toEqual([]);
  await ask(ann.d, { type: "attach", session: elsewhere, from: 0 });
  await ask(owner, { type: "configure_agent", session: elsewhere, mode: "auto" });
  expect(await code(ask(ann.d, { type: "prompt", session: elsewhere, text: "hello" }))).toBe("forbidden");
  await ask(owner, { type: "configure_agent", session: elsewhere, mode: "default" });
  await ask(ann.d, { type: "prompt", session: elsewhere, text: "hello" });
  expect(await until(() => ann.d.events().some((e) => e.type === "message"))).toBe(true);
  expect(await code(ask(ann.d, { type: "delete_session", session: elsewhere }))).toBe("forbidden");

  await ask(owner, { type: "share_with", device: ann.id, session: elsewhere, on: false });
  expect(await until(() => ann.d.seen.some((m) => m.type === "session_deleted" && m.session === elsewhere))).toBe(true);
  expect(await listed(ann.d)).toEqual([]);
});

test("a folder shared with one guest shows its sessions, and the guest starts its own there in a mode that asks", async () => {
  const { owner, app, other, inApp, ann, bob } = await setup();
  await ask(owner, { type: "configure_agent", session: inApp, mode: "plan" });
  await ask(owner, { type: "share_with", device: ann.id, folder: `${app}/web/..`, on: true });
  expect(await until(() => ann.d.seen.some((m) => m.type === "my_folders" && m.folders[0] === app))).toBe(true);
  expect(await listed(ann.d)).toEqual([inApp]);
  expect((await ask(owner, { type: "list_shares" })).shares).toEqual([{ device: ann.id, folder: app }]);

  const made = (await ask(ann.d, { type: "create_session", cwd: join(app, "web") })).session;
  expect(made.cwd).toBe(join(app, "web"));
  await ask(ann.d, { type: "attach", session: made.id, from: 0 });
  await ask(ann.d, { type: "prompt", session: made.id, text: "hello" });
  expect(
    await until(() =>
      ann.d.seen.some((m) => m.type === "event" && m.session === made.id && m.event.type === "message"),
    ),
  ).toBe(true);
  expect(await code(ask(ann.d, { type: "create_session", cwd: other }))).toBe("forbidden");
  expect(await code(ask(bob.d, { type: "create_session", cwd: app }))).toBe("forbidden");
  expect(await listed(bob.d)).toEqual([]);

  await ask(owner, { type: "share_with", device: ann.id, folder: app, on: false });
  expect(await until(() => ann.d.seen.some((m) => m.type === "my_folders" && m.folders.length === 0))).toBe(true);
  expect(await listed(ann.d)).toEqual([]);
});

test("a guest's prompt in Auto is refused in words, the owner is told, and allowing Auto lets it through", async () => {
  const first = await setup();
  await ask(first.owner, { type: "share_with", device: first.ann.id, session: first.elsewhere, on: true });
  await ask(first.owner, { type: "attach", session: first.elsewhere, from: 0 });
  await ask(first.ann.d, { type: "attach", session: first.elsewhere, from: 0 });
  await ask(first.owner, { type: "configure_agent", session: first.elsewhere, mode: "auto" });
  const refused = ask(first.ann.d, { type: "prompt", session: first.elsewhere, text: "hello" });
  expect(await refused.catch((e: Error) => e.message)).toBe(
    "guests can't prompt in Auto here: the owner can allow it in /settings",
  );
  expect(
    await until(() =>
      first.owner.statuses.some((m) => m.type === "guest_refused" && m.mode === "Auto" && m.by.includes("ann")),
    ),
  ).toBe(true);
  await fake!.core.stop();
  fake = undefined;
  for (const d of open.splice(0)) d.close();
  dir?.[Symbol.dispose]();

  const again = await setup("auto");
  await ask(again.owner, { type: "share_with", device: again.ann.id, session: again.elsewhere, on: true });
  await ask(again.ann.d, { type: "attach", session: again.elsewhere, from: 0 });
  await ask(again.owner, { type: "configure_agent", session: again.elsewhere, mode: "auto" });
  await ask(again.ann.d, { type: "prompt", session: again.elsewhere, text: "hello" });
  expect(await until(() => again.ann.d.events().some((e) => e.type === "message"))).toBe(true);
});
