import { afterEach, expect, test } from "bun:test";
import { mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { channel } from "../src/client/channel.ts";
import { connect } from "../src/client/connection.ts";
import { shortPath, tooBroad } from "../src/client/places.ts";
import { replyText } from "../src/client/reach.ts";
import { remoteLayer } from "../src/core/remote.ts";
import { pairInvite } from "../src/tui/join.ts";
import { lendHere } from "../src/tui/lend.ts";
import { startLinks } from "../src/tui/links.ts";
import { pickPlace } from "../src/tui/places.ts";
import { initialState, type State } from "../src/tui/state.ts";
import { settingsRows } from "../src/tui/views/settings.ts";
import { workerPushed, workersArrived } from "../src/tui/workers.ts";
import type { JoinTarget } from "../src/worker/join.ts";
import { type FakeCore, startFake, tempDir } from "./support/harness.ts";
import { shot, testSettings, testState } from "./support/tui.ts";
import { fakeBackend, press, send, typeText } from "./support/tui-pickers.ts";

const own = (w = { name: "anns-pc", os: "win32", root: "C:\\proj", device: "me1" }) => {
  const state = testState(110, 24);
  state.local = false;
  state.owner = false;
  state.reach = "own";
  state.cwd = state.newCwd = "";
  state.device = { id: "me1", name: "anns-pc" };
  workerPushed(state, { type: "worker_joined", ...w, first: false } as never);
  return state;
};

test("a guest starts every new session in its folder, sees /devices with its own computers only, and is offered nothing it may not do", async () => {
  const state = own();
  expect([state.newWorker, state.newCwd]).toEqual(["anns-pc", "C:\\proj"]);
  const { backend } = fakeBackend(state);
  await typeText(state, backend, "/");
  const offered = state.panel!.rows!.map((r) => r.label);
  for (const hidden of ["/invite", "/profile", "/worker"]) expect(offered).not.toContain(hidden);
  expect(offered).toContain("/devices");
  state.panel = undefined;
  state.editor = { text: "/invite", cursor: 7 };
  await send(state, backend, press("enter"));
  expect(state.notice?.text).toBe("a guest cannot invite");
  state.editor = { text: "/devices", cursor: 8 };
  expect(await send(state, backend, press("enter"))).toEqual([]);
  expect(state.devicesView).toMatchObject({ unmanaged: true });
  state.devicesView!.pairings = [{ name: "nook", addresses: ["wss://relay.example/c/abc"] }];
  const shown = shot(state).text;
  expect(shown).toStartWith(" Computers\n");
  expect(shown).not.toContain("Devices");
  state.devicesView = undefined;
  state.settingsView = {
    selected: undefined,
    top: 0,
    info: {
      core: "abc",
      data: "",
      socket: "",
      profiles: [],
      defaults: { switchOnLimit: false, switchOrder: ["default"] },
      allowBypass: false,
      keepApiKey: false,
    },
  } as never;
  const text = settingsRows(state)
    .map((r) => r.line.map((s) => s.text).join(""))
    .join("\n");
  expect(text).not.toContain("Account");
  expect(text).not.toContain("Agent defaults");
  expect(text).toContain("Interface");
  expect(replyText({ code: "forbidden", message: "raw" })).toBe("raw");
});

test("a guest's bar shows its folder, not its own computer's name", () => {
  const state = own({ name: "anns-pc", os: "linux", root: "/home/ann/proj", device: "me1" });
  state.sessions = [
    {
      id: "s1",
      cwd: "/home/ann/proj",
      title: "fix the build",
      createdAt: 1,
      updatedAt: 1,
      state: "idle",
      worker: "anns-pc",
      agents: [],
    } as never,
  ];
  state.sidebar = true;
  const s = shot(state).text;
  expect(s).not.toContain("on anns-pc");
});

test("a device of all reach that shares a folder starts new sessions there by default, and may still pick another", () => {
  const state = testState(110, 24);
  state.local = false;
  state.owner = false;
  state.device = { id: "me1", name: "laptop" };
  workersArrived(state, {
    profiles: [],
    workers: [
      { name: "box", os: "linux", root: "/srv", device: "x" },
      { name: "laptop", os: "linux", root: "/home/me/code", device: "me1" },
    ],
  } as never);
  expect([state.newWorker, state.newCwd]).toEqual(["laptop", "/home/me/code"]);
  pickPlace(state, state.at, { worker: "box", cwd: "/srv" });
  expect(state.newWorker).toBe("box");
  workersArrived(state, {
    profiles: [],
    workers: [{ name: "laptop", os: "linux", root: "/home/me/code", device: "me1" }],
  } as never);
  expect(state.newWorker).toBe("box");
});

test("a folder plainly too broad is not shared, and the notice says how to pick one", async () => {
  const state = testState(110, 24);
  await lendHere(state, () => {}, state.at, "nook", undefined, { root: homedir() } as JoinTarget);
  expect(state.notice?.text).toBe("not shared: open wisp in a project folder, not your whole home folder");
  expect(tooBroad("C:\\", "C:\\Users\\ann")).toBe("it is a whole drive");
  expect(tooBroad("/", "/home/ann")).toBe("it is a whole drive");
  expect(tooBroad("/home/ann/code", "/home/ann")).toBeUndefined();
});

test("a long path is cut from the left, keeping its last folders and its separators", () => {
  expect(shortPath("C:\\Users\\Admin\\Downloads", undefined, 18)).toBe("…\\Admin\\Downloads");
  expect(shortPath("/home/ann/Projects/wisp", "/home/ann", 13)).toBe("…/wisp");
  expect(shortPath("/home/ann/Projects/wisp", "/home/ann", 20)).toBe("~/Projects/wisp");
  expect(shortPath("/srv/a-very-long-folder-name", undefined, 10)).toBe("…lder-name");
});

let dir: ReturnType<typeof tempDir> | undefined;
let fake: FakeCore | undefined;
const stops: (() => void)[] = [];
afterEach(async () => {
  for (const s of stops.splice(0)) s();
  await fake?.core.stop();
  dir?.[Symbol.dispose]();
  dir = undefined;
});

async function until(check: () => boolean, ms = 8000) {
  for (const end = Date.now() + ms; !check(); await Bun.sleep(5)) if (Date.now() > end) throw new Error("timed out");
}

test("against a real core a guest shares its folder with no question, works only there, and is refused the owner's sessions in words", async () => {
  dir = tempDir();
  fake = await startFake(join(dir.path, "core"), {
    remote: { listen: "127.0.0.1:0" },
    remoteLayer: remoteLayer({ handshakeMs: 4000 }),
  });
  const owner = await fake.client();
  const mine = (await owner.request({ type: "create_session", cwd: dir.path })) as unknown as {
    session: { id: string };
  };
  const { ticket } = (await owner.request({ type: "create_ticket", worker: true })) as unknown as { ticket: string };
  const here = join(dir.path, "here");
  mkdirSync(here);
  const target = (await pairInvite(ticket, here)) as JoinTarget;
  expect(target.first?.welcome.reach).toBe("own");
  target.first?.close();
  delete target.first;
  const state: State = initialState(testSettings(), { width: 100, height: 30 }, here, dir.path);
  const links = startLinks(state, {
    connect: () => connect(channel(target.core, target.keyPair, "test"), "test"),
    changed: () => {},
    core: target.core.name,
  });
  stops.push(() => links.stop());
  // "connected" comes before the session list, and the core's folder is taken in after it.
  await until(() => state.connection.state === "connected" && state.cwd !== here);
  expect([state.reach, state.cwd]).toEqual(["own", ""]);
  const stop = new AbortController();
  stops.push(() => stop.abort());
  void lendHere(state, () => {}, state.at, target.core.name, stop.signal, target);
  await until(() => state.newWorker !== undefined);
  expect(state.newCwd).toBe(realpathSync(here));
  expect(state.notice?.text).toBe(`folder shared with ${target.core.name}`);
  links.run({ kind: "prompt", cwd: state.newCwd, text: "hello" });
  await until(() => state.sessions.length === 1);
  expect(state.sessions[0]).toMatchObject({ cwd: realpathSync(here), worker: state.newWorker });
  links.run({ kind: "open", session: mine.session.id });
  await until(() => !!state.notice?.text.includes("this device is a guest here"));
  expect(state.notice?.text).toContain("this device is a guest here");
}, 30_000);
