import { expect, test } from "bun:test";
import type { Connection } from "../src/client/connection.ts";
import type { Device } from "../src/protocol.ts";
import { openOn } from "../src/tui/cores.ts";
import { devicesArrived } from "../src/tui/devices.ts";
import { key } from "../src/tui/keys.ts";
import { poolRequest } from "../src/tui/pools.ts";
import type { Effect } from "../src/tui/types.ts";
import { encodeLink } from "../src/wire/pairing.ts";
import { opened, session, shot, testState } from "./support/tui.ts";
import { fakeBackend, press, send, typeText } from "./support/tui-pickers.ts";

const devices = (now: number): Device[] => [
  { id: "a".repeat(24), key: "11".repeat(32), name: "ann", added: now, approver: false, reach: "own", connected: true },
  {
    id: "b".repeat(24),
    key: "22".repeat(32),
    name: "bob",
    added: now,
    approver: false,
    reach: "own",
    connected: false,
  },
];

test("a pool is made on /devices: a name, members, accounts and a share, saved in one request", async () => {
  const state = testState(110, 30);
  const { backend } = fakeBackend(state);
  state.profiles = [
    { id: "default", available: true },
    { id: "work", available: true },
  ];
  state.devicesView = { top: 0 };
  state.pools = [];
  devicesArrived(state, devices(state.now), []);
  expect(shot(state).text).toContain("Pools");
  state.devicesView!.selected = "newPool";
  await send(state, backend, press("enter"));
  await typeText(state, backend, "duo");
  await send(state, backend, press("enter"));
  expect(shot(state).text).toContain("Pool duo");
  // ann, then bob, then default, then work, then the two shares.
  await send(state, backend, press("space"));
  await send(state, backend, press("down"));
  await send(state, backend, press("down"));
  await send(state, backend, press("down"));
  await send(state, backend, press("space"));
  await send(state, backend, press("down"));
  await send(state, backend, press("right"));
  await send(state, backend, press("right"));
  expect(shot(state).text).toContain("share 5 hours   10%");
  expect(await send(state, backend, press("enter"))).toEqual([
    {
      kind: "pool",
      request: {
        type: "set_pool",
        name: "duo",
        members: ["a".repeat(24)],
        profiles: ["work"],
        share: { five_hour: 10 },
      },
    },
  ]);
  expect(state.devicesView!.pool).toBeUndefined();
});

test("a pool's row opens its page, where it can be deleted after y", async () => {
  const state = testState(110, 30);
  const { backend } = fakeBackend(state);
  state.devicesView = { top: 0 };
  state.pools = [{ id: "p1", name: "friends", members: ["a".repeat(24)] }];
  devicesArrived(state, devices(state.now), []);
  expect(shot(state).text).toContain("friends   ann");
  state.devicesView!.selected = "pool.p1";
  await send(state, backend, press("enter"));
  const page = state.devicesView!.pool!;
  expect(page.members[0]).toEqual({ id: "a".repeat(24), on: true });
  page.selected = page.members.length + page.accounts.length + 3;
  await send(state, backend, press("enter"));
  expect(shot(state).text).toContain("delete friends?   y/n");
  expect(await send(state, backend, { type: "key", key: key("y", { text: "y" }) })).toEqual([
    { kind: "pool", request: { type: "delete_pool", pool: "p1" } },
  ]);
});

test("a pool's page makes an invite that joins the pool, shown with the pool's name", async () => {
  const state = testState(110, 30);
  const { backend } = fakeBackend(state);
  state.devicesView = { top: 0 };
  state.pools = [{ id: "p1", name: "friends", members: ["a".repeat(24)] }];
  devicesArrived(state, devices(state.now), []);
  state.devicesView!.selected = "pool.p1";
  await send(state, backend, press("enter"));
  const page = state.devicesView!.pool!;
  page.selected = page.members.length + page.accounts.length + 2;
  expect(shot(state).text).toContain("invite");
  const effects = await send(state, backend, press("enter"));
  expect(effects[1]).toEqual({ kind: "device", request: { type: "create_ticket", worker: true, pool: "p1" } });
  expect(state.devicesView!.pool).toBeUndefined();
  state.devicesView!.ticket = { text: "T", expiresAt: state.now + 60_000, worker: true, reach: "own", pool: "p1" };
  expect(shot(state).text).toContain("Invite to friends");
});

test("/share lists a guest's pools and shares the open session", async () => {
  const state = testState(100, 20);
  state.local = false;
  state.owner = false;
  state.reach = "own";
  const { backend } = fakeBackend(state);
  opened(state, session("s1", "/srv/ann/app", "app", 1));
  state.myPools = [{ id: "p1", name: "friends", people: ["bob"] }];
  state.editor = { text: "/share", cursor: 6 };
  await send(state, backend, press("enter"));
  expect(state.panel?.rows?.map((r) => r.label)).toEqual(["Not shared", "friends"]);
  expect(await send(state, backend, press("down"))).toEqual([]);
  expect(await send(state, backend, press("enter"))).toEqual([
    { kind: "pool", request: { type: "share_session", session: "s1", pool: "p1" } },
  ]);
});

test("/share makes the session's link and copies the relay's page, and turns it off", async () => {
  const state = testState(100, 20);
  state.pools = [];
  const { backend } = fakeBackend(state);
  opened(state, session("s1", "/home/ada/app", "app", 1));
  state.editor = { text: "/share", cursor: 6 };
  await send(state, backend, press("enter"));
  expect(state.panel?.rows?.map((r) => r.label)).toEqual(["Not shared", "Link", "Anyone with the link"]);
  await send(state, backend, press("down"));
  const [made] = await send(state, backend, press("enter"));
  expect(made).toEqual({ kind: "pool", request: { type: "share_link", session: "s1", on: true } });
  const relayed = `wss://relay.example.org/c/${"ab".repeat(32)}`;
  const link = encodeLink({
    id: new Uint8Array(8),
    secret: new Uint8Array(16),
    coreKey: new Uint8Array(32),
    addresses: [relayed],
  });
  const c = { request: async () => ({ type: "link", link }) } as unknown as Connection;
  await poolRequest(state, c, made as Extract<Effect, { kind: "pool" }>);
  expect(state.toCopy).toBe(`https://relay.example.org/#${link}`);
  expect(state.notice?.text).toBe("link copied");

  state.sessions[0]!.link = true;
  Object.assign(state, { panel: undefined });
  state.editor = { text: "/share", cursor: 6 };
  await send(state, backend, press("enter"));
  expect(state.panel?.rows?.map((r) => r.label)).toEqual([
    "Not shared",
    "Link",
    "Anyone with the link",
    "Turn the link off",
  ]);
  await send(state, backend, press("down"));
  await send(state, backend, press("down"));
  expect(await send(state, backend, press("enter"))).toEqual([
    { kind: "pool", request: { type: "share_link", session: "s1", on: false } },
  ]);
});

test("shared sessions are listed under their pool above the computers, not in their folder", () => {
  const state = testState(100, 20);
  state.pools = [{ id: "p1", name: "friends", members: [] }];
  opened(state, session("s1", "/home/ada/app", "app", 1));
  state.sessions.push({ ...session("s2", "/home/ada/app", "shared one", 2), pool: "p1" });
  const lines = shot(state).text.split("\n");
  const pool = lines.findIndex((l) => l.includes(`${state.settings.glyphs.shared} friends`));
  const shared = lines.findIndex((l) => l.includes("shared one"));
  const folder = lines.findIndex((l) => l.includes("~/app") || l.includes("/home/ada/app"));
  expect(pool).toBeGreaterThan(-1);
  expect(shared).toBe(pool + 1);
  expect(folder).toBeGreaterThan(shared);
  expect(lines.filter((l) => l.includes("shared one")).length).toBe(1);
});

test("a guest's sidebar lists sessions shared from the owner's computer and another guest's under the pool", () => {
  const state = testState(100, 24);
  state.local = false;
  state.owner = false;
  state.reach = "own";
  state.core = "paws";
  state.device = { id: "me1", name: "anns-pc" };
  state.workers = [{ name: "anns-pc", os: "linux", root: "/srv/ann", device: "me1" }];
  state.sessions.push(
    { ...session("s1", "/srv/ann/app", "my own", 3), worker: "anns-pc" },
    { ...session("s2", "/home/ada/site", "owner shared", 2), pool: "p1" },
    { ...session("s3", "/srv/bob/game", "bob shared", 1), worker: "bobs-pc", pool: "p1" },
  );
  const s = shot(state).text;
  expect(s).toContain("my own");
  expect(s).toContain("owner shared");
  expect(s).toContain("bob shared");
  expect(s).toContain(`${state.settings.glyphs.shared} shared`);
  expect(s).not.toContain("away");
});

test("a pool's new session row picks the pool, and the empty screen says the session will be shared", async () => {
  const state = testState(100, 20);
  const { backend } = fakeBackend(state);
  state.pools = [{ id: "p1", name: "friends", members: [] }];
  state.newCwd = "/home/ada/app";
  const lines = () => shot(state).text.split("\n");
  expect(lines()[0]).toContain(`${state.settings.glyphs.shared} friends`);
  expect(lines()[1]).toContain(`${state.settings.glyphs.plus} new session`);
  // The session keys reach the row like a folder, and it keeps the folder picked before it.
  let before = state.newCwd;
  for (let i = 0; i < 6 && state.newPool !== "p1"; i++) {
    before = state.newCwd;
    await send(state, backend, { type: "key", key: key("down", { alt: true }) });
  }
  expect(state.newPool).toBe("p1");
  expect(state.newCwd).toBe(before);
  expect(shot(state).text).toContain(", shared with friends");
  // Opening a session forgets it, and /new beside a shared session takes its pool.
  opened(state, { ...session("s1", "/home/ada/app", "app", 1), pool: "p1" });
  openOn(state, state.at, "s1", []);
  expect(state.newPool as string | undefined).toBeUndefined();
  state.editor = { text: "/new", cursor: 4 };
  await send(state, backend, press("enter"));
  expect(state.open).toBeUndefined();
  expect(state.newPool as string | undefined).toBe("p1");
});
