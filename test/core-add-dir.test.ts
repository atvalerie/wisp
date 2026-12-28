import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nextFolders } from "../src/core/add-dir.ts";
import { fromHex, toHex } from "../src/wire/bytes.ts";
import { generateKeyPair } from "../src/wire/noise.ts";
import { realRoot } from "../src/worker/paths.ts";
import { ask, Rig } from "./support/computers.ts";
import { type FakeCore, startFake, tempDir } from "./support/harness.ts";
import { device } from "./support/remote.ts";

let fake: FakeCore | undefined;
let rig: Rig | undefined;
afterEach(async () => {
  await fake?.core.stop();
  fake = undefined;
  await rig?.stop();
  rig = undefined;
});

test("a folder is added by its real path, never home, one holding home, the session's own or one twice", () => {
  using dir = tempDir();
  const home = join(dir.path, "home");
  const proj = join(home, "proj");
  const docs = join(home, "docs");
  mkdirSync(proj, { recursive: true });
  mkdirSync(join(docs, "deep"), { recursive: true });
  symlinkSync(docs, join(dir.path, "docs-link"));
  const real = realRoot(docs);
  expect(nextFolders([], proj, { add: join(dir.path, "docs-link") }, home)).toEqual([real]);
  expect(() => nextFolders([], proj, { add: home }, home)).toThrow("it is the whole home folder");
  expect(() => nextFolders([], proj, { add: dir.path }, home)).toThrow("it holds the home folder");
  expect(() => nextFolders([], proj, { add: "docs" }, home)).toThrow("a folder is an absolute path");
  expect(() => nextFolders([], proj, { add: join(proj, ".") }, home)).toThrow("is in reach already");
  expect(() => nextFolders([real], proj, { add: join(docs, "deep") }, home)).toThrow("is in reach already");
  expect(() => nextFolders([], proj, { add: join(home, "none") }, home)).toThrow("no folder");
  expect(nextFolders([realRoot(join(docs, "deep"))], proj, { add: docs }, home)).toEqual([real]);
  expect(nextFolders([real], proj, { remove: join(dir.path, "docs-link") }, home)).toEqual([]);
  expect(() => nextFolders([], proj, { remove: docs }, home)).toThrow("is not one of its folders");
});

test("/add-dir on the core's machine reaches the agent's next start and stays through a restart", async () => {
  using dir = tempDir();
  const docs = join(dir.path, "docs");
  mkdirSync(docs);
  mkdirSync(join(dir.path, "proj"));
  fake = await startFake(join(dir.path, "core"));
  const c = await fake.client();
  const { session } = await c.request({ type: "create_session", cwd: join(dir.path, "proj") });
  await expect(c.request({ type: "configure_agent", session: session.id, addFolder: "/" })).rejects.toThrow(
    "it is a whole drive",
  );
  await c.request({ type: "configure_agent", session: session.id, addFolder: docs });
  const driver = fake.factory.drivers.at(-1)!;
  expect(driver.configured.at(-1)).toEqual({ folders: [realRoot(docs)] });

  await fake.core.stop();
  fake = await startFake(join(dir.path, "core"));
  const again = await fake.client();
  await again.request({ type: "agent_options", session: session.id });
  expect(fake.factory.drivers.at(-1)!.ctx.chosen.folders).toEqual([realRoot(docs)]);
  await again.request({ type: "configure_agent", session: session.id, removeFolder: docs });
  expect(fake.factory.drivers.at(-1)!.configured.at(-1)).toEqual({ folders: [] });
});

test("the owner's own phone adds a folder on the core's machine, and a device that may not approve cannot", async () => {
  const here = new Rig();
  rig = here;
  const owner = await here.start();
  const docs = mkdtempSync(join(tmpdir(), "wisp-docs-"));
  here.ends.push(() => rmSync(docs, { recursive: true, force: true }));
  const { session } = await ask(owner, { type: "create_session", cwd: here.dir.path });
  const info = await ask(owner, { type: "core_info" });
  const join_ = async (name: string, approver: boolean) => {
    const keys = generateKeyPair();
    await ask(owner, { type: "approve_device", key: toHex(keys.publicKey), name, approver });
    const d = await device({ url: `ws://${info.remote.address}/`, coreKey: fromHex(info.remote.key)! }, keys);
    here.ends.push(() => d.close());
    return d;
  };
  const tablet = await join_("tablet", false);
  await expect(tablet.request({ type: "configure_agent", session: session.id, addFolder: docs })).rejects.toThrow(
    "folders are added only from your own devices",
  );
  const phone = await join_("phone", true);
  expect(await phone.request({ type: "configure_agent", session: session.id, addFolder: docs })).toEqual({
    type: "done",
  });
});
