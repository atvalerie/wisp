import { afterEach, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { remoteLayer } from "../src/core/remote.ts";
import type { RequestBody } from "../src/protocol.ts";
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
});

const ask = (c: Watched | Device, body: RequestBody) => c.request(body) as Promise<any>;
const code = (p: Promise<unknown>) =>
  p.then(
    () => "no error",
    (e: { code?: string }) => e.code,
  );

async function until(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await Bun.sleep(5);
  return check();
}

const drafts = (c: Watched) => c.statuses.filter((s) => s.type === "draft") as any[];

async function setup(remote = false) {
  dir = tempDir();
  fake = await startFake(
    join(dir.path, "core"),
    remote ? { remote: { listen: "127.0.0.1:0" }, remoteLayer: remoteLayer() } : {},
  );
  const home = join(dir.path, "home");
  mkdirSync(home);
  const ann = await fake.client();
  const session = (await ask(ann, { type: "create_session", cwd: home })).session.id as string;
  return { ann, session };
}

test("a draft goes to the others attached, never back, and ends on a prompt and on a disconnect", async () => {
  const { ann, session } = await setup();
  const bob = await fake!.client();
  await ask(ann, { type: "attach", session, from: 0 });
  await ask(bob, { type: "attach", session, from: 0 });

  await ask(ann, { type: "draft", session, text: "fix the lo" });
  expect(await until(() => drafts(bob).length === 1)).toBe(true);
  const first = drafts(bob)[0];
  expect(first).toMatchObject({ type: "draft", session, text: "fix the lo" });
  expect(typeof first.key).toBe("string");
  expect(typeof first.name).toBe("string");

  await ask(bob, { type: "draft", session, text: "and the" });
  expect(await until(() => drafts(ann).length === 1)).toBe(true);
  expect(drafts(ann)[0].text).toBe("and the");
  expect(drafts(ann)[0].key).not.toBe(first.key);
  // The same text again says nothing new.
  await ask(ann, { type: "draft", session, text: "fix the lo" });

  // A third person attaching now gets both drafts open.
  const cy = await fake!.client();
  await ask(cy, { type: "attach", session, from: 0 });
  expect(await until(() => drafts(cy).length === 2)).toBe(true);
  expect(
    drafts(cy)
      .map((d) => d.text)
      .sort(),
  ).toEqual(["and the", "fix the lo"]);

  await ask(ann, { type: "prompt", session, text: "fix the login" });
  expect(await until(() => drafts(bob).length === 2)).toBe(true);
  expect(drafts(bob)[1]).toMatchObject({ key: first.key, text: "" });
  expect(drafts(ann).every((d) => d.key !== first.key)).toBe(true);

  const bobKey = drafts(ann)[0].key;
  bob.close();
  expect(await until(() => drafts(ann).length === 2)).toBe(true);
  expect(drafts(ann)[1]).toMatchObject({ key: bobKey, text: "" });
  expect(await until(() => drafts(cy).some((d) => d.key === bobKey && d.text === ""))).toBe(true);
});

test("a detach ends the draft, and a draft needs an attach and a short text", async () => {
  const { ann, session } = await setup();
  const bob = await fake!.client();
  expect(await code(ask(ann, { type: "draft", session, text: "hi" }))).toBe("bad_request");
  await ask(ann, { type: "attach", session, from: 0 });
  await ask(bob, { type: "attach", session, from: 0 });
  expect(await code(ask(ann, { type: "draft", session, text: "x".repeat(2001) }))).toBe("too_large");
  await ask(ann, { type: "draft", session, text: "hi" });
  expect(await until(() => drafts(bob).length === 1)).toBe(true);
  await ask(ann, { type: "detach", session });
  expect(await until(() => drafts(bob).length === 2)).toBe(true);
  expect(drafts(bob)[1].text).toBe("");
  // A detached client hears no more drafts.
  await ask(bob, { type: "detach", session });
  await ask(ann, { type: "attach", session, from: 0 });
  await ask(ann, { type: "draft", session, text: "again" });
  await Bun.sleep(30);
  expect(drafts(bob).length).toBe(2);
});

test("a guest drafts only where it may prompt, and hears no draft of a session it cannot see", async () => {
  const { ann, session } = await setup(true);
  await ask(ann, { type: "attach", session, from: 0 });
  const { ticket } = await ask(ann, { type: "create_ticket", worker: true });
  const box = await device({ ticket, name: "box" });
  open.push(box);
  await box.next((m) => m.type === "welcome");
  expect(await code(ask(box, { type: "draft", session, text: "hi" }))).toBe("forbidden");
  await ask(ann, { type: "draft", session, text: "private" });
  await Bun.sleep(30);
  expect(box.seen.some((m) => m.type === "draft")).toBe(false);

  await ask(box, { type: "offer_worker", name: "box", os: "linux", root: "/srv/box" });
  const theirs = (await ask(box, { type: "create_session", cwd: "/srv/box/app", worker: "box" })).session.id;
  await ask(box, { type: "attach", session: theirs, from: 0 });
  await ask(ann, { type: "attach", session: theirs, from: 0 });
  await ask(box, { type: "draft", session: theirs, text: "mine" });
  expect(await until(() => drafts(ann).some((d) => d.session === theirs && d.text === "mine"))).toBe(true);
  expect(drafts(ann).find((d) => d.session === theirs).name).toBe("box");
});
