import { expect, test } from "bun:test";
import type { Device } from "../src/protocol.ts";
import { key } from "../src/tui/keys.ts";
import { shownRows } from "../src/tui/panel.ts";
import { opened, session, shot, testState } from "./support/tui.ts";
import { fakeBackend, press, send } from "./support/tui-pickers.ts";

const people = (now: number): Device[] => [
  { id: "a".repeat(24), key: "11".repeat(32), name: "ann", added: now, approver: false, reach: "own", connected: true },
  { id: "b".repeat(24), key: "22".repeat(32), name: "bob", added: now, approver: false, reach: "all", connected: true },
];

test("/share lists people for the session and its folder, and one in the family is told to be made a guest", async () => {
  const state = testState(100, 30);
  state.pools = [];
  const { backend } = fakeBackend(state);
  opened(state, session("s1", "/home/ada/app", "app", 1));
  state.editor = { text: "/share", cursor: 6 };
  expect(await send(state, backend, press("enter"))).toContainEqual({ kind: "shares" });
  state.people = people(state.now);
  state.shares = [{ device: "a".repeat(24), folder: "/home/ada" }];
  const rows = shownRows(state);
  expect(rows.map((r) => r.label)).toEqual([
    "Not shared",
    "People",
    "ann",
    "bob",
    "Folder ~/app",
    "ann",
    "bob",
    "Link",
    "Anyone with the link",
  ]);
  expect(rows[3]?.unavailable).toBe("bob sees everything already: make them a guest on /devices");
  expect(rows[5]?.current).toBe(true);
  await send(state, backend, press("down"));
  expect(await send(state, backend, press("enter"))).toEqual([
    { kind: "shares", request: { type: "share_with", device: "a".repeat(24), session: "s1", on: true } },
  ]);
  state.editor = { text: "/share", cursor: 6 };
  await send(state, backend, press("enter"));
  for (let i = 0; i < 3; i++) await send(state, backend, press("down"));
  expect(await send(state, backend, press("enter"))).toEqual([
    { kind: "shares", request: { type: "share_with", device: "a".repeat(24), folder: "/home/ada", on: false } },
  ]);
});

test("a guest's sidebar lists a folder shared with it on the computer that runs the agents", () => {
  const state = testState(100, 24);
  state.local = false;
  state.owner = false;
  state.reach = "own";
  state.core = "paws";
  state.machine = "paws";
  state.device = { id: "me1", name: "anns-pc" };
  state.workers = [{ name: "anns-pc", os: "linux", root: "/srv/ann", device: "me1" }];
  state.myFolders = ["/home/ada/app"];
  const s = shot(state).text;
  expect(s).toContain("paws");
  expect(s).toContain("~/app");
});

test("a guest picks a shared folder in the sidebar, and /new beside a session there stays in it", async () => {
  const state = testState(100, 24);
  const { backend } = fakeBackend(state);
  state.local = false;
  state.owner = false;
  state.reach = "own";
  state.core = "paws";
  state.machine = "paws";
  state.home = "/home/ada";
  state.device = { id: "me1", name: "anns-pc" };
  state.workers = [{ name: "anns-pc", os: "linux", root: "/srv/ann", device: "me1" }];
  state.myFolders = ["/home/ada/app"];
  for (let i = 0; i < 6 && state.newCwd !== "/home/ada/app"; i++) {
    await send(state, backend, { type: "key", key: key("down", { alt: true }) });
  }
  expect(state.newCwd).toBe("/home/ada/app");
  expect(state.newWorker).toBeUndefined();
  opened(state, session("s1", "/home/ada/app/web", "web", 1));
  state.editor = { text: "/new", cursor: 4 };
  await send(state, backend, press("enter"));
  expect([state.newWorker, state.newCwd]).toEqual([undefined, "/home/ada/app/web"]);
});
