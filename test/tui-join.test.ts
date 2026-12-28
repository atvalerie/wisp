import { afterEach, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { connect } from "../src/client/connection.ts";
import { remoteLayer } from "../src/core/remote.ts";
import { deviceRequest } from "../src/tui/device-link.ts";
import { handle } from "../src/tui/input.ts";
import { startLinks } from "../src/tui/links.ts";
import { elsewhere } from "../src/tui/refusal.ts";
import { initialState, type State } from "../src/tui/state.ts";
import { workerPushed, workersArrived } from "../src/tui/workers.ts";
import { type FakeCore, startFake, tempDir } from "./support/harness.ts";
import { type Device, device } from "./support/remote.ts";
import { NOW, shot, testSettings, testState } from "./support/tui.ts";
import { fakeBackend, press, send, typeText } from "./support/tui-pickers.ts";

const joined = (name: string, root: string, first = true, device = "d4e5f6") => ({
  type: "worker_joined" as const,
  name,
  os: "win32",
  root,
  device,
  first,
});

function owner() {
  const state = testState(110, 20);
  state.local = true;
  workersArrived(state, { profiles: [] } as never);
  return state;
}

test("a computer joining appears in the sidebar with a short notice, comes back quietly, and one that left stays as away", () => {
  const state = owner();
  workerPushed(state, joined("box", "C:\\proj"));
  expect(state.notice).toMatchObject({ text: "box joined, with C:\\proj", role: "textMute", until: NOW + 4000 });
  expect(shot(state).text).toContain(" box  ");
  handle(state, press("enter"));
  expect(state.newWorker).toBeUndefined();
  workerPushed(state, joined("box", "C:\\proj", false));
  expect(state.notice).toMatchObject({ text: "box is back", role: "textMute" });
  state.sessions.push({
    id: "s1",
    cwd: "C:\\proj",
    title: "fix",
    createdAt: NOW,
    updatedAt: NOW,
    agents: [],
    worker: "box",
  });
  state.open = "s1";
  workerPushed(state, { type: "worker_left", name: "box", device: "d4e5f6" });
  expect(state.notice?.text).toBe("box is away");
  expect(shot(state).text).toContain("on box  away");
  expect(shot(state).text).toContain("box  (away)");
  workerPushed(state, { type: "worker_replaced", message: "another link of this device took over" });
  expect(state.notice).toMatchObject({ role: "warn", text: "another link of this device took over" });
});

test("/invite at the core's machine asks for a worker ticket, copied as one line and shown with the command to run", async () => {
  const state = owner();
  const { backend } = fakeBackend(state);
  await typeText(state, backend, "/invite");
  expect(await send(state, backend, press("enter"))).toEqual([]);
  expect(state.panel?.title).toBe("Invite");
  expect(await send(state, backend, press("enter"))).toEqual([
    { kind: "device", request: { type: "list_devices" } },
    { kind: "device", request: { type: "create_ticket", worker: true } },
  ]);
  const ticket = `wisp1:${"x".repeat(60)}`;
  const conn = {
    request: async (r: { type: string }) =>
      r.type === "core_info"
        ? { profiles: [] }
        : r.type === "list_devices"
          ? { type: "devices", devices: [], pending: [] }
          : { type: "ticket", ticket, expiresAt: state.now + 300_000 },
  };
  await deviceRequest(state, conn as never, { type: "create_ticket", worker: true });
  expect(state.toCopy).toBe(ticket);
  expect(shot(state).text).toMatchSnapshot();
  const away = testState(110, 20);
  away.local = false;
  away.owner = false;
  away.core = "home";
  away.editor = { text: "/invite", cursor: 7 };
  expect(handle(away, press("enter"))).toEqual([]);
  expect(away.notice?.text).toBe("invites are made on home");
});

test("under wisp join the UI's new session goes to its own worker once the core lists it, and says so quietly", () => {
  const state = testState(110, 20);
  state.device = { id: "me1", name: "anns-laptop" };
  state.lending = { root: "C:\\proj" };
  state.open = "s0";
  workersArrived(state, {
    profiles: [],
    workers: [{ name: "other", os: "linux", root: "C:\\proj", device: "x" }],
  } as never);
  expect(state.newWorker).toBeUndefined();
  workerPushed(state, joined("anns-laptop", "C:\\proj", true, "me1"));
  expect([state.open, state.newWorker, state.newCwd]).toEqual([undefined, "anns-laptop", "C:\\proj"]);
  expect(state.notice).toMatchObject({ text: "folder shared", role: "textMute" });
  state.newWorker = undefined;
  workersArrived(state, {
    profiles: [],
    workers: [{ name: "anns-laptop", os: "win32", root: "C:\\proj", device: "me1" }],
  } as never);
  expect(state.newWorker).toBeUndefined();
});

test("the lent folder stays the new session's place when the core's welcome is handled after its worker list", () => {
  const state = testState(110, 20);
  state.local = false;
  state.owner = false;
  state.cwd = state.newCwd = "C:\\proj";
  state.device = { id: "me1", name: "anns-laptop" };
  state.lending = { root: "C:\\proj" };
  workersArrived(state, {
    profiles: [],
    workers: [{ name: "anns-laptop", os: "win32", root: "C:\\proj", device: "me1" }],
  } as never);
  elsewhere(state, { cwd: "/home/bob", home: "/home/bob" } as never);
  expect([state.newWorker, state.newCwd, state.cwd]).toEqual(["anns-laptop", "C:\\proj", "/home/bob"]);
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

async function until(check: () => boolean, ms = 6000) {
  for (const end = Date.now() + ms; !check(); await Bun.sleep(5)) if (Date.now() > end) throw new Error("timed out");
}

test("from a real core the terminal hears a worker join and leave on its status stream", async () => {
  dir = tempDir();
  fake = await startFake(join(dir.path, "core"), {
    remote: { listen: "127.0.0.1:0" },
    remoteLayer: remoteLayer({ handshakeMs: 300 }),
    workerGraceMs: 200,
  });
  mkdirSync(join(dir.path, "here"));
  const state: State = initialState(testSettings(), { width: 100, height: 30 }, join(dir.path, "here"), dir.path);
  const links = startLinks(state, { connect: () => connect(fake!.socket, "test ui"), changed: () => {} });
  stops.push(() => links.stop());
  await until(() => state.connection.state === "connected");
  const owner = await fake.client();
  const { ticket } = (await owner.request({ type: "create_ticket", worker: true })) as unknown as { ticket: string };
  const box: Device = await device({ ticket, name: "box" });
  await box.next((m) => m.type === "welcome");
  await box.request({ type: "offer_worker", name: "box", os: "linux", root: "/srv/work" });
  await until(() => state.notice?.text === "box joined, with /srv/work");
  expect(state.workers?.map((w) => w.name)).toEqual(["box"]);
  box.close();
  await until(() => state.notice?.text === "box is away");
  expect(state.workers).toEqual([]);
  expect(state.gone?.map((w) => w.name)).toEqual(["box"]);
}, 30_000);
