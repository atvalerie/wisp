import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { channel } from "../src/client/channel.ts";
import { connectOver } from "../src/client/connection.ts";
import { makeFolder } from "../src/core/folders.ts";
import { OWN_RULES } from "../src/core/reach.ts";
import { remoteLayer } from "../src/core/remote.ts";
import type { RequestBody } from "../src/protocol.ts";
import { toHex } from "../src/wire/bytes.ts";
import { generateKeyPair } from "../src/wire/noise.ts";
import { keepServing } from "../src/worker/serve.ts";
import { runTool } from "../src/worker/tools.ts";
import { type FakeCore, startFake, tempDir, type Watched } from "./support/harness.ts";
import { type Device, device } from "./support/remote.ts";

let dir: ReturnType<typeof tempDir> | undefined;
let fake: FakeCore | undefined;
const open: Device[] = [];
const stops: AbortController[] = [];

afterEach(async () => {
  for (const s of stops.splice(0)) s.abort();
  for (const d of open.splice(0)) d.close();
  await fake?.core.stop();
  fake = undefined;
  dir?.[Symbol.dispose]();
  dir = undefined;
});

const ask = (c: Watched | Device, body: RequestBody) => c.request(body) as Promise<any>;
const why = (p: Promise<unknown>) =>
  p.then(
    () => "no error",
    (e: { code?: string; message?: string }) => `${e.code}: ${e.message}`,
  );
const refused = (f: () => unknown) => {
  try {
    f();
    return "no error";
  } catch (e) {
    return (e as Error).message;
  }
};

test("the core makes a folder inside the parent only, nested names too, and refuses going up, whole paths and links out", () => {
  dir = tempDir();
  const root = realpathSync(dir.path);
  const home = join(root, "home");
  mkdirSync(join(home, "p"), { recursive: true });
  mkdirSync(join(root, "elsewhere"));
  symlinkSync(join(root, "elsewhere"), join(home, "p", "out"));
  expect(makeFolder(home, "new/deep", false, home)).toBe(join(home, "new", "deep"));
  expect(existsSync(join(home, "new", "deep"))).toBe(true);
  expect(makeFolder(home, "new", false, home)).toBe(join(home, "new"));
  expect(refused(() => makeFolder(home, "../x", true))).toBe("a name cannot go up with ..");
  expect(refused(() => makeFolder(home, "a/../../x", true))).toBe("a name cannot go up with ..");
  expect(refused(() => makeFolder(home, "/tmp/x", true))).toBe("give a name inside the folder, not a whole path");
  expect(refused(() => makeFolder(home, "C:\\x", true))).toBe("give a name inside the folder, not a whole path");
  expect(refused(() => makeFolder(home, "", true))).toBe("a folder needs a name");
  expect(refused(() => makeFolder(join(home, "p"), "out/x", true))).toEndWith(
    `leads outside ${join(home, "p")}: refused`,
  );
  expect(existsSync(join(root, "elsewhere", "x"))).toBe(false);
  writeFileSync(join(home, "f"), "");
  expect(refused(() => makeFolder(home, "f", true))).toBe("f is a file");
  expect(refused(() => makeFolder(join(root, "elsewhere"), "y", false, home))).toBe(
    `a device elsewhere makes folders only inside ${home}`,
  );
  expect(makeFolder(join(root, "elsewhere"), "y", true, home)).toBe(join(root, "elsewhere", "y"));
});

test("a worker makes a folder inside its shared folder only, links resolved", async () => {
  dir = tempDir();
  const root = realpathSync(dir.path);
  mkdirSync(join(root, "shared", "app"), { recursive: true });
  mkdirSync(join(root, "outside"));
  symlinkSync(join(root, "outside"), join(root, "shared", "link"));
  const shared = join(root, "shared");
  expect(await runTool(shared, join(shared, "app"), "folder", { name: "a/b" })).toEqual({
    ok: true,
    text: join(shared, "app", "a", "b"),
  });
  const out = await runTool(shared, shared, "folder", { name: "link/x" });
  expect(out).toEqual({
    ok: false,
    text: `link/x is outside the shared folder ${shared}: refused. The person at this computer can lend its folder with /add-dir PATH there.`,
  });
  expect(await runTool(shared, shared, "folder", { name: "../x" })).toEqual({
    ok: false,
    text: "a name cannot go up with ..",
  });
  expect((await runTool(shared, join(root, "outside"), "folder", { name: "x" })).ok).toBe(false);
  expect(existsSync(join(root, "outside", "x"))).toBe(false);
});

test("make_folder over the wire: a guest only on its own computer, a device of full access inside the home folder, a new session in a missing folder said plainly", async () => {
  dir = tempDir();
  const root = realpathSync(dir.path);
  fake = await startFake(join(root, "core"), {
    remote: { listen: "127.0.0.1:0" },
    remoteLayer: remoteLayer({ handshakeMs: 2000 }),
  });
  const owner = await fake.client();
  expect(OWN_RULES.make_folder).toBe("create");
  const made = await ask(owner, { type: "make_folder", parent: root, name: "proj" });
  expect(made).toEqual({ type: "folder", cwd: join(root, "proj") });
  expect(await why(ask(owner, { type: "create_session", cwd: join(root, "nope") }))).toBe(
    `bad_request: the folder ${join(root, "nope")} does not exist`,
  );

  const { ticket: full } = await ask(owner, { type: "create_ticket", approver: false });
  const laptop = await device({ ticket: full, name: "laptop" });
  open.push(laptop);
  await laptop.next((m) => m.type === "welcome");
  expect(await why(ask(laptop, { type: "make_folder", parent: root, name: "x" }))).toStartWith(
    "bad_request: a device elsewhere makes folders only inside",
  );

  const info = await ask(owner, { type: "core_info" });
  const core = { name: "main", key: info.remote.key, addresses: [`ws://${info.remote.address}/`], added: 0 };
  const keys = generateKeyPair();
  await ask(owner, { type: "approve_device", key: toHex(keys.publicKey), name: "ann", approver: false });
  const id = (await ask(owner, { type: "list_devices" })).devices.find((d: { name: string }) => d.name === "ann").id;
  await ask(owner, { type: "set_device", device: id, worker: true, reach: "own" });
  mkdirSync(join(root, "ann"));
  const stop = new AbortController();
  stops.push(stop);
  const notes: string[] = [];
  void keepServing(() => connectOver(channel(core, keys, "test"), "test"), {
    core: "main",
    name: "ann",
    root: join(root, "ann"),
    note: (l) => notes.push(l),
    stop: stop.signal,
  });
  for (const end = Date.now() + 3000; !notes.some((l) => l.startsWith("connected")) && Date.now() < end; )
    await Bun.sleep(10);
  const ann = await connectOver(channel(core, keys, "test client"), "test client");
  const mine = await ann.request({ type: "make_folder", parent: join(root, "ann"), name: "site", worker: "ann" });
  expect(mine).toEqual({ type: "folder", cwd: join(root, "ann", "site") });
  expect(await why(ann.request({ type: "make_folder", parent: root, name: "x" }))).toStartWith(
    "forbidden: this device lends a folder to this core: it may only use sessions on its own worker or shared with its pools: a new folder",
  );
  expect(await why(ann.request({ type: "make_folder", parent: join(root, "ann"), name: "../x", worker: "ann" }))).toBe(
    "bad_request: a name cannot go up with ..",
  );
  expect(await why(ann.request({ type: "make_folder", parent: root, name: "x", worker: "ann" }))).toStartWith(
    "bad_request: cwd must be an absolute path inside a folder the worker lends",
  );
  expect(
    await ask(owner, { type: "make_folder", parent: join(root, "ann"), name: "from-owner", worker: "ann" }),
  ).toEqual({ type: "folder", cwd: join(root, "ann", "from-owner") });
  ann.close();
});
