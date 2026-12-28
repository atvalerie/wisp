import { expect, test } from "bun:test";
import type { WorkerInfo } from "../src/protocol.ts";
import { handle } from "../src/tui/input.ts";
import type { State } from "../src/tui/state.ts";
import { sidebarRows } from "../src/tui/views/sidebar.ts";
import { workerPushed, workersArrived } from "../src/tui/workers.ts";
import { feed, NOW, session, shot, testState } from "./support/tui.ts";
import { fakeBackend, press, send, typeText } from "./support/tui-pickers.ts";

const DONS: WorkerInfo = {
  name: "den-tower",
  os: "win32",
  root: "C:\\Users\\Dana\\proj",
  device: "d4e5f6",
  shell: "pwsh",
};
const LAPTOP: WorkerInfo = { name: "laptop", os: "linux", root: "/home/ada/code", device: "a1b2c3" };

const sidebar = (state: State, width = 30) =>
  sidebarRows(state, width)
    .map((r) =>
      r.line
        .map((s) => s.text)
        .join("")
        .trimEnd(),
    )
    .join("\n");

/** The owner at the computer that runs the agents: its folders, a guest's computer, and a computer that left. */
function owner() {
  const state = testState(110, 24);
  state.local = true;
  state.machine = "nook";
  state.home = "/home/ada";
  state.cwd = state.newCwd = "/home/ada/Projects/wisp";
  state.guests = new Set([DONS.device]);
  state.sessions.push(
    session("s1", "/home/ada/Projects/wisp", "Fix the relay reconnect", NOW - 1000),
    session("s2", "/home/ada/Projects/wisp", "Tray icon", NOW - 2000),
    session("s3", "/home/ada/dotfiles", "Usage widget", NOW - 3000),
    { ...session("s4", DONS.root, "Create 1.txt", NOW - 4000), worker: DONS.name },
  );
  workersArrived(state, { profiles: [], workers: [DONS, LAPTOP] } as never);
  workerPushed(state, { type: "worker_left", name: "laptop", device: LAPTOP.device });
  return state;
}

test("the owner's sidebar lists each computer, the one here first, its folders and the sessions in them", () => {
  const state = owner();
  state.open = "s1";
  expect(sidebar(state)).toMatchSnapshot();
});

test("a folder row picked starts the next session there, on that computer, and the session keys step through folders too", async () => {
  const state = owner();
  const { backend } = fakeBackend(state);
  const step = () => handle(state, press("down", { alt: true }));
  step();
  expect(state.open).toBe("s1");
  step();
  step();
  expect([state.open, state.newWorker, state.newCwd]).toEqual([undefined, undefined, "/home/ada/dotfiles"]);
  step();
  step();
  expect([state.open, state.newWorker, state.newCwd]).toEqual([undefined, "den-tower", DONS.root]);
  await typeText(state, backend, "hello");
  expect(await send(state, backend, press("enter"))).toEqual([
    { kind: "prompt", session: undefined, cwd: DONS.root, text: "hello", worker: "den-tower" },
  ]);
});

test("a guest's sidebar has only its own computer, with no heading", () => {
  const state = testState(110, 24);
  state.local = false;
  state.owner = false;
  state.reach = "own";
  state.cwd = state.home = "";
  state.device = { id: DONS.device, name: "den-tower" };
  state.sessions.push({ ...session("s4", DONS.root, "Create 1.txt", NOW - 4000), worker: DONS.name });
  workersArrived(state, { profiles: [], workers: [DONS] } as never);
  expect(sidebar(state)).toMatchSnapshot();
  expect(state.newWorker).toBe("den-tower");
});

test("a computer that is away keeps its sessions listed, and a new session meant for it waits with the reason", async () => {
  const state = owner();
  state.sessions.push({ ...session("s5", "/home/ada/code/app", "Laptop work", NOW - 5000), worker: "laptop" });
  expect(sidebar(state).split("\n\n").at(-1)).toMatchSnapshot();
  state.newWorker = "laptop";
  state.newCwd = "/home/ada/code/app";
  const { backend } = fakeBackend(state);
  await typeText(state, backend, "hello");
  expect(await send(state, backend, press("enter"))).toEqual([]);
  expect(state.notice?.text).toBe("laptop is away: pick a folder on a computer that is here");
  expect(state.editor.text).toBe("hello");
});

test("a session on another computer names it in the bar, and says when it is away", () => {
  const state = testState(110, 20);
  state.local = true;
  workersArrived(state, { profiles: [], workers: [DONS] } as never);
  const info = { ...session("s1", DONS.root, "fix the build", NOW), worker: "den-tower" };
  state.sessions.push(info);
  state.open = "s1";
  feed(state, "s1", [
    {
      type: "session_created",
      cwd: info.cwd,
      title: info.title,
      worker: { name: "den-tower", os: "win32", device: DONS.device },
    },
    { type: "agent_added", agent: "a1", backend: "claude" },
  ]);
  expect(shot(state).text).toContain("on den-tower  Windows");
  workersArrived(state, { profiles: [] } as never);
  const away = shot(state);
  expect(away.text).toContain("on den-tower  Windows  away");
  expect(away.grid.roleOf("away")).toContain("warn");
});

test("the worker segment can be left out of the bar like any other", () => {
  const state = testState(110, 20, { layout: { status: ["model", "folder"] } });
  state.newWorker = "pi";
  workersArrived(state, {
    profiles: [],
    workers: [{ name: "pi", os: "linux", root: "/srv/work", device: "x" }],
  } as never);
  expect(shot(state).text.split("\n").at(-1)).not.toContain("on pi");
});
