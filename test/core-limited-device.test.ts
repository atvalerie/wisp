import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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

const HOUR = 3_600_000;
const ask = (c: Watched | Device, body: RequestBody) => c.request(body) as Promise<any>;
const refusal = (p: Promise<unknown>) =>
  p.then(
    () => "no error",
    (e: { code?: string; message?: string }) => `${e.code}: ${e.message}`,
  );

/**
 * Profiles `a` and `b` with half of a's five hours used, a guest `ann`, and `bo`: a device of full
 * access and an approver, whose sessions run on the core's machine.
 */
async function setup() {
  dir = tempDir();
  const specs = ["a", "b"].map((id) => ({ id, dir: join(dir!.path, "profiles", id) }));
  for (const spec of specs) mkdirSync(spec.dir, { recursive: true });
  const data = join(dir.path, "core", "data");
  mkdirSync(data, { recursive: true });
  const windows = [{ name: "five_hour", usedPercent: 50, resetsAt: Date.now() + 2 * HOUR }];
  writeFileSync(
    join(data, "limits.json"),
    JSON.stringify([{ backend: "claude", profile: "a", windows, at: Date.now() }]),
  );
  fake = await startFake(join(dir.path, "core"), {
    profiles: specs,
    remote: { listen: "127.0.0.1:0" },
    remoteLayer: remoteLayer({ handshakeMs: 2000 }),
  });
  const owner = await fake.client();
  const pair = async (name: string, body: RequestBody) => {
    const { ticket } = await ask(owner, body);
    const d = await device({ ticket, name });
    open.push(d);
    await d.next((m) => m.type === "welcome");
    return d;
  };
  const ann = await pair("ann", { type: "create_ticket", worker: true });
  await ask(ann, { type: "offer_worker", name: "ann", os: "linux", root: "/srv/ann" });
  const bo = await pair("bo", { type: "create_ticket", approver: true });
  return { owner, ann, bo, annId: deviceId(ann.keyPair.publicKey), boId: deviceId(bo.keyPair.publicKey) };
}

/** A session of `c` on the core's machine, on account a. */
async function session(c: Device): Promise<string> {
  const { session } = await ask(c, { type: "create_session", cwd: dir!.path });
  await ask(c, { type: "configure_agent", session: session.id, profile: "a" });
  await ask(c, { type: "attach", session: session.id, from: 0 });
  return session.id;
}

async function turn(c: Device, s: string, text = "hello") {
  const { seq } = await ask(c, { type: "prompt", session: s, text });
  return (await c.next(
    (m: any) => m.type === "event" && m.session === s && m.event.type === "turn_ended" && m.event.seq > seq,
    4000,
  )) as any;
}

test("only the core's machine switches a device to limited", async () => {
  const { owner, bo, annId, boId } = await setup();
  for (const target of [boId, annId]) {
    expect(await refusal(ask(bo, { type: "set_device", device: target, limited: true }))).toBe(
      "forbidden: only the core's machine may limit a device: do it there",
    );
  }
  await ask(owner, { type: "set_device", device: boId, limited: true });
  const listed = (await ask(owner, { type: "list_devices" })).devices.find((d: any) => d.id === boId);
  expect(listed).toMatchObject({ reach: "all", limited: true });
  expect(await refusal(ask(bo, { type: "set_device", device: boId, limited: false }))).toMatch(/^forbidden/);
  await ask(owner, { type: "set_device", device: boId, limited: false });
  const after = (await ask(owner, { type: "list_devices" })).devices.find((d: any) => d.id === boId);
  expect(after.limited).toBeUndefined();
});

test("a full-access device switched to limited is held to its allowance in a session on the core's machine", async () => {
  const { owner, bo, boId } = await setup();
  await ask(owner, { type: "set_guest_limits", device: boId, rule: { allowance: { five_hour: 10 } } });
  const s = await session(bo);
  // Unlimited, its allowance is never asked: alone on a, it has used all 50 points.
  expect((await turn(bo, s)).event.reason).toBe("completed");
  expect((await turn(bo, s)).event.reason).toBe("completed");
  await ask(owner, { type: "set_device", device: boId, limited: true });
  expect(await refusal(ask(bo, { type: "prompt", session: s, text: "hello" }))).toMatch(
    /^over_limit: allowance used, /,
  );
  // The person at the core's machine is never held, in bo's session or its own.
  await owner.request({ type: "attach", session: s, from: 0 });
  const { seq } = await ask(owner, { type: "prompt", session: s, text: "hello" });
  const done = await owner.waitFor(
    (u: any) => u.type === "event" && u.session === s && u.event.type === "turn_ended" && u.event.seq > seq,
    4000,
  );
  expect((done as any).event.reason).toBe("completed");
});

test("a limited full-access device's turn is stopped mid-turn, and so is one its agent starts", async () => {
  const { owner, bo, boId } = await setup();
  await ask(owner, { type: "set_guest_limits", device: boId, rule: { allowance: { five_hour: 10 } } });
  await ask(owner, { type: "set_device", device: boId, limited: true });
  const s = await session(bo);
  const ended = await turn(bo, s, "spend 3");
  expect(ended.event.reason).toBe("cancelled");
  expect(ended.event.message).toMatch(/^allowance used, /);
});

test("a turn the agent starts in a limited full-access device's session is held to its allowance", async () => {
  const { owner, bo, boId } = await setup();
  await ask(owner, { type: "set_guest_limits", device: boId, rule: { allowance: { five_hour: 10 } } });
  await ask(owner, { type: "set_device", device: boId, limited: true });
  const s = await session(bo);
  await ask(bo, { type: "prompt", session: s, text: "background" });
  const woken = await bo.next(
    (m: any) => m.type === "event" && m.session === s && m.event.type === "turn_ended" && !!m.event.message,
    4000,
  );
  expect((woken as any).event.message).toMatch(/^allowance used, /);
});

test("a limited full-access device shares the pool, gets the caps, and is a guest number to a guest", async () => {
  const { owner, ann, bo, annId, boId } = await setup();
  await ask(owner, { type: "set_guest_accounts", device: annId, profiles: ["a"] });
  await ask(owner, { type: "set_guest_limits", rule: { pool: { five_hour: 20 }, models: ["fake-1"], effort: "low" } });
  const s = await session(bo);
  expect((await ask(bo, { type: "agent_options", session: s })).models.length).toBe(3);
  expect((await turn(bo, s)).event.reason).toBe("completed");
  const { session: annS } = await ask(ann, { type: "create_session", cwd: "/srv/ann", worker: "ann" });
  await ask(ann, { type: "attach", session: annS.id, from: 0 });
  expect((await turn(ann, annS.id)).event.reason).toBe("completed");
  const rowsOf = (stats: any) => stats.accounts.find((a: any) => a.profile === "a").windows[0].people;
  let rows = rowsOf(await ask(owner, { type: "stats" }));
  expect(rows.find((p: any) => p.who === "ann").allowance).toBe(20);
  expect(rows.find((p: any) => p.who === "bo").allowance).toBeUndefined();
  expect((await ask(ann, { type: "stats" })).people.map((p: any) => p.who).sort()).toEqual(["owner", "you"]);

  await ask(owner, { type: "set_device", device: boId, limited: true });
  rows = rowsOf(await ask(owner, { type: "stats" }));
  expect(rows.find((p: any) => p.who === "ann").allowance).toBe(10);
  expect(rows.find((p: any) => p.who === "bo").allowance).toBe(10);
  const people = (await ask(owner, { type: "stats" })).people;
  expect(people.find((p: any) => p.who === "bo").device).toBe(boId);
  expect(people.find((p: any) => p.who === "ann").device).toBe(annId);
  const seen = await ask(ann, { type: "stats" });
  expect(seen.people.map((p: any) => p.who).sort()).toEqual(["guest 1", "you"]);
  expect(JSON.stringify(seen)).not.toContain(boId);
  // bo still sees names, and no device ids.
  const own = await ask(bo, { type: "stats" });
  expect(own.people.map((p: any) => p.who).sort()).toEqual(["ann", "bo"]);
  expect(JSON.stringify(own)).not.toContain(annId);
  const options = await ask(bo, { type: "agent_options", session: s });
  expect(options.models.map((m: any) => [m.id, m.efforts])).toEqual([["fake-1", ["low"]]]);
  expect(await refusal(ask(bo, { type: "configure_agent", session: s, model: "fake-2" }))).toBe(
    "over_limit: fake-2 is outside your limits",
  );
  expect(await refusal(ask(bo, { type: "prompt", session: s, text: "hello" }))).toMatch(/^over_limit: /);
  // A new session starts inside the caps.
  const { session: capped } = await ask(bo, { type: "create_session", cwd: dir!.path });
  expect(capped.agents[0]).toMatchObject({ model: "fake-1", effort: "low" });
});

test("a limited device is told its own allowance, its estimate and the reserve, and nobody else is", async () => {
  const { owner, ann, bo, boId } = await setup();
  await ask(owner, { type: "set_guest_limits", reserve: { five_hour: 60 } });
  await ask(owner, { type: "set_guest_limits", device: boId, rule: { allowance: { five_hour: 20 } } });
  await ask(owner, { type: "set_device", device: boId, limited: true });
  const s = await session(bo);
  await turn(bo, s);
  const told = (await bo.next((m: any) => m.type === "standing", 3000)) as any;
  expect(told).toMatchObject({
    profile: "a",
    windows: [{ name: "five_hour", allowance: 20, reserve: 60 }],
  });
  // Half of the account's five hours was spent by this device alone, so it burnt all 50 points.
  expect(told.windows[0].used).toBeGreaterThan(0);
  // The other limited device was never told anything about bo's turn.
  expect(ann.seen.some((m: any) => m.type === "standing")).toBe(false);
});
