import { expect, test } from "bun:test";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { keepLent, storedLent } from "../src/client/lent-store.ts";
import type { WorkerInfo } from "../src/protocol.ts";
import { handle } from "../src/tui/input.ts";
import { key } from "../src/tui/keys.ts";
import { pickPlace } from "../src/tui/places.ts";
import type { State } from "../src/tui/state.ts";
import { sidebarRows } from "../src/tui/views/sidebar.ts";
import { workersArrived } from "../src/tui/workers.ts";
import { Lent } from "../src/worker/lent.ts";
import { tempDir } from "./support/harness.ts";
import { NOW, session, shot, testState } from "./support/tui.ts";

const sidebar = (state: State) =>
  sidebarRows(state, 34)
    .map((r) =>
      r.line
        .map((s) => s.text)
        .join("")
        .trimEnd(),
    )
    .join("\n");
const type = (state: State, text: string) => {
  for (const c of text) handle(state, { type: "key", key: key(c === " " ? "space" : c, { text: c }) });
};
const press = (state: State, name: string) => handle(state, { type: "key", key: key(name) });

function folders() {
  const dir = tempDir();
  const app = join(dir.path, "app");
  const docs = join(dir.path, "docs");
  const more = join(dir.path, "more");
  for (const f of [app, docs, more]) mkdirSync(f);
  return { dir, app: realpathSync(app), docs: realpathSync(docs), more: realpathSync(more) };
}

/** A guest at its own computer, box, lending `app` and `docs`, with a session in each. */
function guest(f: ReturnType<typeof folders>) {
  const state = testState(110, 20);
  state.local = false;
  state.owner = false;
  state.reach = "own";
  state.device = { id: "d1", name: "box" };
  const lent = new Lent(f.app);
  lent.add(f.docs);
  state.lending = { root: f.app, lent, placed: true };
  const box: WorkerInfo = { name: "box", os: "linux", root: f.app, device: "d1", folders: [f.docs] };
  workersArrived(state, { profiles: [], workers: [box] } as never);
  state.sessions.push(
    { ...session("s1", f.app, "Fix the build", NOW - 1000), worker: "box" },
    { ...session("s2", f.docs, "Write the guide", NOW - 2000), worker: "box" },
  );
  pickPlace(state, state.at, { worker: "box", cwd: f.app }, true);
  state.placeFocus = true;
  return { state, lent };
}

test("every folder a computer lends is a row under it, its sessions under the folder they started in", () => {
  const f = folders();
  const { state } = guest(f);
  const text = sidebar(state);
  expect(text).toContain(`  ${f.app}`.slice(0, 10));
  expect(text.indexOf("Fix the build")).toBeLessThan(text.indexOf("Write the guide"));
  const rows = sidebarRows(state, 34).filter((r) => r.place && !r.computer);
  expect(rows.map((r) => r.place!.cwd)).toEqual([f.app, f.docs]);
  f.dir[Symbol.dispose]();
});

test("the person at the computer adds a folder from the sidebar, and takes back an added one", () => {
  const f = folders();
  const { state, lent } = guest(f);
  expect(shot(state).text).toContain("n - new folder   a - add folder");
  press(state, "a");
  expect(state.newFolder?.lend).toBe(true);
  type(state, f.more);
  expect(sidebar(state)).toContain("+ ");
  expect(shot(state).grid.cursor).toBeDefined();
  press(state, "enter");
  expect(lent.added).toEqual([f.docs, f.more]);
  expect(state.newCwd).toBe(f.more);
  expect(state.notice?.text).toBe(`lent too: ${f.more}`);
  press(state, "x");
  expect(lent.added).toEqual([f.docs]);
  expect(state.newCwd).toBe(f.app);
  // The first folder stays, and home is refused with a few words.
  press(state, "x");
  expect(state.notice?.text).toBe("the first folder stays lent");
  pickPlace(state, state.at, { worker: "box", cwd: f.app }, true);
  state.placeFocus = true;
  press(state, "a");
  type(state, "~");
  press(state, "enter");
  expect(state.notice?.text).toEndWith("is not lent: it is the whole home folder");
  expect(lent.added).toEqual([f.docs]);
  f.dir[Symbol.dispose]();
});

test("the owner sees the same rows, read only: a and x are text there", () => {
  const f = folders();
  const state = testState(110, 20);
  state.local = true;
  const box: WorkerInfo = { name: "box", os: "linux", root: f.app, device: "d1", folders: [f.docs] };
  workersArrived(state, { profiles: [], workers: [box] } as never);
  pickPlace(state, state.at, { worker: "box", cwd: f.docs });
  state.placeFocus = true;
  expect(shot(state).text).not.toContain("a - add folder");
  type(state, "a");
  expect(state.newFolder).toBeUndefined();
  expect(state.editor.text).toBe("a");
  f.dir[Symbol.dispose]();
});

test("added folders are kept per core, and one that is gone is left out", () => {
  const f = folders();
  keepLent(f.dir.path, "k1", [f.docs, f.more]);
  keepLent(f.dir.path, "k2", [f.more]);
  expect(storedLent(f.dir.path, "k1")).toEqual([f.docs, f.more]);
  keepLent(f.dir.path, "k1", []);
  expect(storedLent(f.dir.path, "k1")).toEqual([]);
  expect(storedLent(f.dir.path, "k2")).toEqual([f.more]);
  f.dir[Symbol.dispose]();
});
