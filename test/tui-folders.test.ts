import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { remoteLayer } from "../src/core/remote.ts";
import { newFolderRequest } from "../src/tui/folders.ts";
import { lendHere } from "../src/tui/lend.ts";
import type { Effect, State } from "../src/tui/state.ts";

type NewFolder = Extract<Effect, { kind: "newFolder" }>;

import { sidebarRows } from "../src/tui/views/sidebar.ts";
import { workersArrived } from "../src/tui/workers.ts";
import { toHex } from "../src/wire/bytes.ts";
import { generateKeyPair } from "../src/wire/noise.ts";
import { type FakeCore, startFake, tempDir } from "./support/harness.ts";
import { session, shot, testState } from "./support/tui.ts";
import { fakeBackend, press, send, typeText } from "./support/tui-pickers.ts";

let dir: ReturnType<typeof tempDir> | undefined;
let fake: FakeCore | undefined;
const stops: AbortController[] = [];

afterEach(async () => {
  for (const s of stops.splice(0)) s.abort();
  await fake?.core.stop();
  fake = undefined;
  dir?.[Symbol.dispose]();
  dir = undefined;
});

const text = (state: State) => sidebarRows(state, 26).map((r) => r.line.map((s) => s.text).join(""));
const n = { text: "n" };

/** At the computer that runs the agent, with ann's computer sharing /srv/work and a session left in /srv/old. */
function owner() {
  const state = testState(100, 20);
  workersArrived(state, {
    profiles: [],
    workers: [{ name: "ann", os: "linux", root: "/srv/work", device: "d1" }],
  } as never);
  state.sessions = [{ ...session("s1", "/srv/old", "old work", 1), worker: "ann" }];
  return state;
}

test("n after a pick in the sidebar asks for a name in place, under a computer or a folder, and a folder left behind reads not shared", async () => {
  const state = owner();
  const { backend } = fakeBackend(state);
  await typeText(state, backend, "n");
  expect(state.editor.text).toBe("n");
  expect(state.newFolder).toBeUndefined();
  state.editor = { text: "", cursor: 0 };
  await send(state, backend, press("down", { alt: true }));
  expect([state.newWorker, state.newCwd, state.onComputer]).toEqual(["ann", "/srv/work", true]);
  expect(shot(state).text).toContain("n - new folder");
  await typeText(state, backend, "n");
  expect(state.newFolder).toMatchObject({ place: { worker: "ann", cwd: "/srv/work" }, computer: true });
  await typeText(state, backend, "site/v2");
  expect(text(state)).toContain("  + site/v2");
  expect(text(state)).toContain("  /srv/old  not shared");
  expect(shot(state).text).toMatchSnapshot();
  expect(await send(state, backend, press("enter"))).toEqual([
    { kind: "newFolder", core: "", place: { worker: "ann", cwd: "/srv/work" }, name: "site/v2" },
  ]);
  expect(state.newFolder).toBeUndefined();
  // Folders with sessions come first (kb/tui-folds.md): the empty shared one is after /srv/old's session.
  for (let i = 0; i < 4 && !(state.newCwd === "/srv/work" && !state.onComputer); i++)
    await send(state, backend, press("down", { alt: true }));
  await typeText(state, backend, "n");
  expect(state.newFolder).toMatchObject({ place: { worker: "ann", cwd: "/srv/work" } });
  expect(state.newFolder?.computer).toBeUndefined();
  await send(state, backend, press("escape"));
  expect(state.newFolder).toBeUndefined();
  await typeText(state, backend, "now");
  expect(state.editor.text).toBe("now");
});

test("a guest makes folders only on its own computer", async () => {
  const state = testState(100, 20);
  state.local = false;
  state.owner = false;
  state.reach = "own";
  state.device = { id: "me1", name: "anns-pc" };
  state.newCwd = "/home/bob";
  state.placeFocus = true;
  const { backend } = fakeBackend(state);
  await send(state, backend, { type: "key", key: { ...press("n").key, ...n } });
  expect(state.notice?.text).toBe("a guest makes folders on its own computer only");
  expect(state.newFolder).toBeUndefined();
});

test("opened in a home folder: nothing shared, n - new folder here makes one there and shares it, a name that leaves is refused", async () => {
  dir = tempDir();
  const root = realpathSync(dir.path);
  const moved: string[] = [];
  const state = testState(100, 16);
  state.local = false;
  state.owner = false;
  state.lending = { root, refused: true, broad: true, move: (to) => moved.push(to) };
  const { backend } = fakeBackend(state);
  const s = shot(state).text;
  expect(s).toContain("Not shared: open wisp in a project folder.");
  expect(s).toContain("n - new folder here");
  await typeText(state, backend, "n");
  expect(state.newFolder).toMatchObject({ here: true, place: { cwd: root } });
  await typeText(state, backend, "app");
  expect(shot(state).text).toContain(`new folder in ${root}: app`);
  const [effect] = await send(state, backend, press("enter"));
  expect(effect).toEqual({ kind: "newFolder", core: "", place: { cwd: root }, name: "app", here: true });
  await newFolderRequest(state, undefined as never, effect as never);
  expect(existsSync(join(root, "app"))).toBe(true);
  expect(moved).toEqual([join(root, "app")]);
  await newFolderRequest(state, undefined as never, { ...(effect as NewFolder), name: "../out" });
  expect(state.notice?.text).toBe("a name cannot go up with ..");
  await newFolderRequest(state, undefined as never, { ...(effect as NewFolder), name: "/etc/x" });
  expect(state.notice?.text).toBe("give a name inside the folder, not a whole path");
  expect(moved).toHaveLength(1);
});

test("/folder PATH shares another folder of this computer, and refuses one that is not there", async () => {
  dir = tempDir();
  const root = realpathSync(dir.path);
  mkdirSync(join(root, "b"));
  const moved: string[] = [];
  const state = testState(100, 16);
  state.local = false;
  state.owner = false;
  state.lending = { root, move: (to) => moved.push(to) };
  const { backend } = fakeBackend(state);
  state.editor = { text: "/folder b", cursor: 9 };
  await send(state, backend, press("enter"));
  expect(moved).toEqual([join(root, "b")]);
  state.editor = { text: "/folder nothing", cursor: 15 };
  await send(state, backend, press("enter"));
  expect(state.notice?.text).toBe(`no folder ${join(root, "nothing")}`);
  state.editor = { text: "/folder ~", cursor: 9 };
  await send(state, backend, press("enter"));
  expect(moved).toEqual([join(root, "b"), realpathSync(homedir())]);
});

test("the folder shared moves while wisp runs: a session in the old one is refused as not shared, and works again once it is shared again", async () => {
  dir = tempDir();
  const root = realpathSync(dir.path);
  mkdirSync(join(root, "a"));
  mkdirSync(join(root, "b"));
  fake = await startFake(join(root, "core"), {
    remote: { listen: "127.0.0.1:0" },
    remoteLayer: remoteLayer({ handshakeMs: 2000 }),
  });
  const owner = await fake.client();
  const info = (await owner.request({ type: "core_info" })) as never as { remote: { key: string; address: string } };
  const core = { name: "main", key: info.remote.key, addresses: [`ws://${info.remote.address}/`], added: 0 };
  const keyPair = generateKeyPair();
  await owner.request({ type: "approve_device", key: toHex(keyPair.publicKey), name: "box", approver: false });
  const { devices } = (await owner.request({ type: "list_devices" })) as never as { devices: { id: string }[] };
  await owner.request({ type: "set_device", device: devices[0]!.id, worker: true });
  const rootNow = async (want: string) => {
    for (const end = Date.now() + 5000; Date.now() < end; await Bun.sleep(20)) {
      const { workers } = (await owner.request({ type: "core_info" })) as never as { workers?: { root: string }[] };
      if (workers?.[0]?.root === want) return;
    }
    throw new Error(`never shared ${want}`);
  };
  const state = testState(100, 16);
  state.local = false;
  state.owner = false;
  const stop = new AbortController();
  stops.push(stop);
  void lendHere(state, () => {}, state.at, "main", stop.signal, { core, keyPair, root: join(root, "a") });
  await rootNow(join(root, "a"));
  const made = await owner.request({ type: "create_session", cwd: join(root, "a"), worker: "box" });
  const id = (made as never as { session: { id: string } }).session.id;
  state.lending!.move!(join(root, "b"));
  await rootNow(join(root, "b"));
  await expect(owner.request({ type: "prompt", session: id, text: "hello" })).rejects.toThrow(
    `folder not shared: box shares ${join(root, "b")} now`,
  );
  state.lending!.move!(join(root, "a"));
  await rootNow(join(root, "a"));
  expect(await owner.request({ type: "prompt", session: id, text: "hello" })).toMatchObject({ type: "prompted" });
});
