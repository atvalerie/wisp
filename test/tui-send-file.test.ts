import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { handle } from "../src/tui/input.ts";
import { key } from "../src/tui/keys.ts";
import { sendTargets } from "../src/tui/send-file.ts";
import type { State } from "../src/tui/state.ts";
import { workersArrived } from "../src/tui/workers.ts";
import { tempDir } from "./support/harness.ts";
import { shot, testState } from "./support/tui.ts";

const BOX = { name: "box", os: "linux", root: "/srv/box", device: "d-box" };
const DEN = { name: "den", os: "win32", root: "C:\\den", device: "d-den" };

function typed(state: State, text: string) {
  state.editor = { text, cursor: text.length };
  return handle(state, { type: "key", key: key("enter") });
}

test("/send names a computer, or picks one when several could take it", () => {
  using dir = tempDir();
  writeFileSync(join(dir.path, "a.txt"), "x");
  const state = testState(110, 24);
  state.local = true;
  state.machine = "nook";
  state.cwd = state.newCwd = dir.path;
  workersArrived(state, { profiles: [], workers: [BOX, DEN] } as never);
  expect(sendTargets(state)).toEqual(["box", "den"]);
  expect(typed(state, "/send a.txt box")).toEqual([{ kind: "sendFile", path: join(dir.path, "a.txt"), to: "box" }]);
  expect(typed(state, "/send a.txt")).toEqual([]);
  expect(state.panel?.kind).toBe("send");
  expect(shot(state).text).toContain("Send to");
  handle(state, { type: "key", key: key("down") });
  expect(handle(state, { type: "key", key: key("enter") })).toEqual([
    { kind: "sendFile", path: join(dir.path, "a.txt"), to: "den" },
  ]);
  typed(state, "/send nothing-here.txt box");
  expect(state.notice?.text).toBe(`no file or folder ${join(dir.path, "nothing-here.txt")}`);
});

test("a guest sends only to the owner's computer, from the folder it lends", () => {
  using dir = tempDir();
  writeFileSync(join(dir.path, "out.txt"), "x");
  const state = testState(110, 24);
  state.local = false;
  state.owner = false;
  state.reach = "own";
  state.machine = "nook";
  state.device = { id: "d-box", name: "box" };
  workersArrived(state, { profiles: [], workers: [{ ...BOX, root: dir.path }] } as never);
  state.lending = { root: dir.path, placed: true };
  expect(sendTargets(state)).toEqual(["nook"]);
  expect(typed(state, "/send out.txt")).toEqual([{ kind: "sendFile", path: join(dir.path, "out.txt"), to: "nook" }]);
  state.workers = [];
  typed(state, "/send out.txt");
  expect(state.notice?.text).toBe("this computer lends no folder now, so nothing here can be sent");
});

test("/send with no name goes to the computer picked in the sidebar", () => {
  using dir = tempDir();
  writeFileSync(join(dir.path, "a.txt"), "x");
  const state = testState(110, 24);
  state.local = true;
  state.machine = "nook";
  state.cwd = state.newCwd = dir.path;
  workersArrived(state, { profiles: [], workers: [BOX, DEN] } as never);
  state.newWorker = "den";
  expect(typed(state, "/send a.txt")).toEqual([{ kind: "sendFile", path: join(dir.path, "a.txt"), to: "den" }]);
  expect(state.panel).toBeUndefined();
});
