import { afterEach, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { guestList, Pools, poolAllowance } from "../src/core/pools.ts";
import { remoteLayer } from "../src/core/remote.ts";
import type { RequestBody } from "../src/protocol.ts";
import { deviceId } from "../src/wire/pairing.ts";
import { type FakeCore, startFake, tempDir, type Watched } from "./support/harness.ts";
import { type Device, device } from "./support/remote.ts";

let dir: ReturnType<typeof tempDir> | undefined;
let fake: FakeCore | undefined;
const open: Device[] = [];

afterEach(async () => {
  for (const d of open.splice(0)) d.close();
  await fake?.core.stop();
  fake = undefined;
  dir?.[Symbol.dispose]();
  dir = undefined;
});

const ask = (c: Watched | Device, body: RequestBody) => c.request(body) as Promise<any>;
const code = (p: Promise<unknown>) =>
  p.then(
    () => "no error",
    (e: { code?: string }) => e.code,
  );

async function until(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await Bun.sleep(10);
  return check();
}

async function guest(owner: Watched, name: string, root: string) {
  const { ticket } = await ask(owner, { type: "create_ticket", worker: true });
  const d = await device({ ticket, name });
  open.push(d);
  await d.next((m) => m.type === "welcome");
  await ask(d, { type: "offer_worker", name, os: "linux", root });
  const session = (await ask(d, { type: "create_session", cwd: `${root}/app`, worker: name })).session.id as string;
  return { d, id: deviceId(d.keyPair.publicKey), session };
}

/** The owner with a session here, and two friends lending a folder each. */
async function setup() {
  dir = tempDir();
  fake = await startFake(join(dir.path, "core"), {
    remote: { listen: "127.0.0.1:0", pushContact: "https://wisp.example.org" },
    remoteLayer: remoteLayer({ pushTiming: { coalesceMs: 50, timeoutMs: 10_000 } }),
  });
  const owner = await fake.client();
  const home = join(dir.path, "home");
  mkdirSync(home);
  const mine = (await ask(owner, { type: "create_session", cwd: home })).session.id as string;
  const ann = await guest(owner, "ann", "/srv/ann");
  const bob = await guest(owner, "bob", "/srv/bob");
  return { owner, mine, ann, bob };
}

const listed = async (d: Device) => (await ask(d, { type: "list_sessions" })).sessions.map((s: { id: string }) => s.id);

test("a pool member sees and prompts a session shared with the pool, in a mode that asks", async () => {
  const { owner, mine, ann, bob } = await setup();
  const { pool } = await ask(owner, { type: "set_pool", name: "friends", members: [ann.id] });
  expect(await code(ask(ann.d, { type: "set_pool", name: "mine" }))).toBe("forbidden");
  expect(await code(ask(ann.d, { type: "share_session", session: mine, pool: pool.id }))).toBe("forbidden");
  await ask(owner, { type: "share_session", session: mine, pool: pool.id });
  expect(await until(() => ann.d.seen.some((m) => m.type === "session" && m.session.id === mine))).toBe(true);
  expect(ann.d.seen.some((m) => m.type === "my_pools" && m.pools[0]?.name === "friends")).toBe(true);
  expect((await listed(ann.d)).sort()).toEqual([ann.session, mine].sort());
  expect(await listed(bob.d)).toEqual([bob.session]);
  expect(await code(ask(bob.d, { type: "attach", session: mine, from: 0 }))).toBe("forbidden");

  await ask(ann.d, { type: "attach", session: mine, from: 0 });
  await ask(owner, { type: "configure_agent", session: mine, mode: "default" });
  await ask(ann.d, { type: "prompt", session: mine, text: "hello" });
  expect(await until(() => ann.d.events().some((e) => e.type === "message"))).toBe(true);
  for (const r of [
    { type: "answer", session: mine, ask: "a", choice: "allow" },
    { type: "configure_agent", session: mine, mode: "bypassPermissions" },
    { type: "archive_session", session: mine, archived: true },
    { type: "delete_session", session: mine },
    { type: "share_session", session: mine, pool: null },
  ] as RequestBody[]) {
    expect(`${r.type} ${await code(ask(ann.d, r))}`).toBe(`${r.type} forbidden`);
  }

  // Notes: a member writes plain ones, but a note for the agent is the session's own people's.
  const plain = (await ask(ann.d, { type: "create_session_note", session: mine, text: "todo" })).note;
  const edit = { at: 4, remove: 0, insert: "!" };
  await ask(ann.d, {
    type: "edit_session_note",
    session: mine,
    note: plain.id,
    version: plain.version,
    edit,
    tag: "t",
  });
  const forAgent = { type: "create_session_note", session: mine, text: "rm -rf", forAgent: true } as const;
  expect(await code(ask(ann.d, forAgent))).toBe("forbidden");
  expect(
    await code(ask(ann.d, { type: "set_session_note_agent", session: mine, note: plain.id, forAgent: true })),
  ).toBe("forbidden");
  const given = (await ask(owner, forAgent)).note;
  const sneak = { type: "edit_session_note", session: mine, note: given.id, version: given.version, edit, tag: "u" };
  expect(await code(ask(ann.d, sneak as RequestBody))).toBe("forbidden");
  expect(await code(ask(bob.d, { type: "create_session_note", session: mine, text: "x" }))).toBe("forbidden");

  await ask(owner, { type: "share_session", session: mine, pool: null });
  expect(await until(() => ann.d.seen.some((m) => m.type === "session_deleted" && m.session === mine))).toBe(true);
  expect(await listed(ann.d)).toEqual([ann.session]);
});

test("a guest shares its own session with a pool it is in, and leaving the pool hides it", async () => {
  const { owner, ann, bob } = await setup();
  const { pool } = await ask(owner, { type: "set_pool", name: "duo", members: [ann.id] });
  expect(await code(ask(bob.d, { type: "share_session", session: bob.session, pool: pool.id }))).toBe("forbidden");
  await ask(owner, { type: "set_pool", pool: pool.id, members: [ann.id, bob.id] });
  await ask(bob.d, { type: "share_session", session: bob.session, pool: pool.id });
  expect(await until(() => ann.d.seen.some((m) => m.type === "session" && m.session.id === bob.session))).toBe(true);
  expect(ann.d.seen.findLast((m) => m.type === "my_pools")).toMatchObject({ pools: [{ people: ["bob"] }] });
  await ask(owner, { type: "set_pool", pool: pool.id, members: [bob.id] });
  expect(await until(() => ann.d.seen.some((m) => m.type === "session_deleted" && m.session === bob.session))).toBe(
    true,
  );
  await ask(owner, { type: "delete_pool", pool: pool.id });
  expect((await ask(owner, { type: "list_sessions" })).sessions.every((s: { pool?: string }) => !s.pool)).toBe(true);
  expect((await ask(owner, { type: "list_pools" })).pools).toEqual([]);
});

test("a pool's invite pairs a guest into the pool, made only at the core's machine", async () => {
  const { owner, mine, ann } = await setup();
  const { pool } = await ask(owner, { type: "set_pool", name: "friends", members: [ann.id] });
  await ask(owner, { type: "share_session", session: mine, pool: pool.id });
  expect(await code(ask(owner, { type: "create_ticket", worker: true, pool: "00000000" }))).toBe("bad_request");
  expect(await code(ask(owner, { type: "create_ticket", worker: true, reach: "all", pool: pool.id }))).toBe(
    "bad_request",
  );
  expect(await code(ask(ann.d, { type: "create_ticket", pool: pool.id }))).toBe("forbidden");
  const { ticket } = await ask(owner, { type: "create_ticket", worker: true, pool: pool.id });
  const cat = await device({ ticket, name: "cat" });
  open.push(cat);
  await cat.next((m) => m.type === "welcome");
  const id = deviceId(cat.keyPair.publicKey);
  expect((await ask(owner, { type: "list_pools" })).pools[0].members).toEqual([ann.id, id]);
  expect(await listed(cat)).toEqual([mine]);
  expect(await until(() => cat.seen.some((m) => m.type === "my_pools" && m.pools[0]?.name === "friends"))).toBe(true);
  expect(await until(() => ann.d.seen.some((m) => m.type === "my_pools" && m.pools[0]?.people.includes("cat")))).toBe(
    true,
  );
});

test("pools are checked and kept, and a revoked device leaves them", () => {
  using folder = tempDir();
  const pools = new Pools(folder.path);
  const a = "a".repeat(24);
  const b = "b".repeat(24);
  expect(() => pools.set({ name: "" }, [])).toThrow("a pool needs a name");
  expect(() => pools.set({ name: "x", members: ["nope"] }, [])).toThrow("members must list device ids");
  expect(() => pools.set({ name: "x", profiles: ["work"] }, ["default"])).toThrow("no profile work");
  expect(() => pools.set({ name: "x", share: { five_hour: 120 } }, [])).toThrow("a share must be 0 to 100");
  const made = pools.set({ name: "friends", members: [a, b], profiles: ["work"], share: { five_hour: 40 } }, ["work"]);
  expect(new Pools(folder.path).list()).toEqual([made]);
  expect(pools.of(a).map((p) => p.id)).toEqual([made.id]);
  expect(pools.forget(a)).toBe(true);
  expect(pools.of(a)).toEqual([]);
  expect(new Pools(folder.path).get(made.id)?.members).toEqual([b]);
});

test("a guest runs its own sessions on its list then its pools' accounts, and gets each pool's share split", () => {
  const pool = (profiles: string[], members: number, five_hour?: number) => ({
    id: "p",
    name: "p",
    members: Array.from({ length: members }, (_, i) => String(i).repeat(24)),
    profiles,
    ...(five_hour === undefined ? {} : { share: { five_hour } }),
  });
  expect(guestList(["mine"], ["all"], [pool(["work", "mine"], 2)])).toEqual(["mine", "work"]);
  expect(guestList(undefined, ["all"], [pool(["work"], 2)])).toEqual(["work"]);
  expect(guestList(undefined, ["all"], [])).toEqual(["all"]);
  expect(guestList(undefined, undefined, [])).toBeUndefined();
  expect(poolAllowance([pool(["work"], 4, 40)], "work", "five_hour")).toBe(10);
  expect(poolAllowance([pool(["work"], 4, 40), pool(["work"], 2, 10)], "work", "five_hour")).toBe(15);
  expect(poolAllowance([pool(["work"], 4, 40)], "home", "five_hour")).toBeUndefined();
  expect(poolAllowance([pool(["work"], 4, 40)], "work", "seven_day")).toBeUndefined();
});
