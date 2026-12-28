import { afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OVERRUN_MARGIN, planEstimates, standing } from "../src/core/allowance.ts";
import { clock, GuestLimits, guestBlock, overrunWhy, RESERVE_FRESH_MS, turnRefusal } from "../src/core/guest-limits.ts";
import type { Reading } from "../src/core/limit-history.ts";
import { remoteLayer } from "../src/core/remote.ts";
import type { LedgerEntry } from "../src/core/usage-ledger.ts";
import type { Event, RequestBody } from "../src/protocol.ts";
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

/** `n` + 1 readings of one five hour window from `from`, 5 points and an hour apart. */
function spanReadings(from: number, n: number): Reading[] {
  return Array.from({ length: n + 1 }, (_, i) => ({ at: from + i * HOUR, used: 5 * i, resetsAt: from + 5 * HOUR }));
}

function entry(at: number, costUsd: number): LedgerEntry {
  return {
    at,
    name: "ann",
    profile: "a",
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    costUsd,
    durationMs: 1,
    session: "s",
  };
}

test("the reserve blocks only on a fresh percent inside its window", () => {
  const now = new Date(2026, 11, 17, 12).getTime();
  const windows = [{ name: "five_hour", usedPercent: 85, resetsAt: now + 2 * HOUR }];
  const base = { reserve: { five_hour: 80 }, standing: [], now };
  expect(guestBlock({ ...base, kept: { windows, at: now - 60_000 } })).toBe("reserve reached, resets 14:00");
  expect(guestBlock({ ...base, kept: { windows, at: now - RESERVE_FRESH_MS - 1 } })).toBeUndefined();
  expect(guestBlock({ ...base, kept: { windows } })).toBeUndefined();
  expect(guestBlock({ ...base, kept: undefined })).toBeUndefined();
  const past = [{ name: "five_hour", usedPercent: 99, resetsAt: now - 1 }];
  expect(guestBlock({ ...base, kept: { windows: past, at: now } })).toBeUndefined();
  expect(guestBlock({ ...base, reserve: { five_hour: 90 }, kept: { windows, at: now } })).toBeUndefined();
  const week = [{ name: "seven_day", usedPercent: 50, resetsAt: now + 50 * HOUR }];
  expect(guestBlock({ ...base, reserve: { seven_day: 50 }, kept: { windows: week, at: now } })).toBe(
    `weekly reserve reached, resets ${clock(now + 50 * HOUR, now)}`,
  );
  expect(clock(now + 50 * HOUR, now)).toBe("Sat 14:00");
});

test("an allowance blocks at the prompt when it is used, and stops a turn past it by the margin", () => {
  const now = new Date(2026, 11, 17, 12).getTime();
  const base = { reserve: {}, kept: undefined, now };
  const at = (used: number, name = "five_hour") => [{ name, allowance: 10, used, resetsAt: now + HOUR }];
  expect(guestBlock({ ...base, standing: at(9.9) })).toBeUndefined();
  expect(guestBlock({ ...base, standing: at(10) })).toBe("allowance used, resets 13:00");
  expect(guestBlock({ ...base, standing: at(10, "seven_day") })).toBe("weekly allowance used, resets 13:00");
  expect(overrunWhy(at(12.5), OVERRUN_MARGIN, now)).toBeUndefined();
  expect(overrunWhy(at(12.6), OVERRUN_MARGIN, now)).toBe("allowance used, resets 13:00");
});

test("a rolling window frees an allowance as the guest's oldest turns leave it", () => {
  const now = new Date(2026, 11, 17, 12).getTime();
  const hundred = (at: number) => ({ ...entry(at, 0), input: 100 });
  const mine = [hundred(now - 4 * HOUR), hundred(now - HOUR)];
  const before = [0.5, 1.5, 2.5].map((h) => ({ ...hundred(now - 30 * HOUR + h * HOUR), name: "val" }));
  const plan = planEstimates({
    entries: () => [...before, ...mine],
    since: (_d, _p, since) => mine.filter((e) => e.at >= since),
    readings: () => spanReadings(now - 30 * HOUR, 3),
    kept: () => undefined,
    now: () => now,
  });
  // Three clean spans of 5 points per 100 units: 200 units are 10 points.
  const [five] = standing(plan, "ann", "a", (w) => (w === "five_hour" ? 10 : undefined));
  expect(five).toMatchObject({ name: "five_hour", allowance: 10 });
  expect(five!.used).toBeCloseTo(10);
  expect(five!.resetsAt).toBe(now + HOUR);
});

test("caps refuse a model, an effort above the cap, ultracode with a cap, and one turn too many", () => {
  const rule = { models: ["fake-2"], effort: "medium", sessions: 1 };
  expect(turnRefusal(rule, { model: "fake-1", effort: "low", ultracode: false }, 0)).toBe(
    "fake-1 is outside your limits: /model",
  );
  expect(turnRefusal(rule, { model: "fake-2", effort: "high", ultracode: false }, 0)).toBe(
    "effort above medium is outside your limits: /effort",
  );
  expect(turnRefusal(rule, { model: "fake-2", effort: null, ultracode: false }, 0)).toMatch(/^effort above/);
  expect(turnRefusal(rule, { model: "fake-2", effort: "low", ultracode: true }, 0)).toBe(
    "ultracode is outside your limits",
  );
  expect(turnRefusal(rule, { model: "fake-2", effort: "low", ultracode: false }, 1)).toBe("one session at a time");
  expect(turnRefusal(rule, { model: "fake-2", effort: "low", ultracode: false }, 0)).toBeUndefined();
  expect(turnRefusal({}, { model: "x", effort: null, ultracode: true }, 9)).toBeUndefined();
  expect(turnRefusal(rule, { model: "fake-2", effort: "low", ultracode: false, subagentModel: "fake-3" }, 0)).toBe(
    "subagents on fake-3 are outside your limits",
  );
});

test("limits are kept in their own file, a device's parts over the general rule, and bad ones refused", () => {
  dir = tempDir();
  const limits = new GuestLimits(dir.path);
  const id = "a".repeat(24);
  limits.set({ reserve: { five_hour: 80 }, rule: { pool: { five_hour: 50, seven_day: 40 }, effort: "high" } });
  limits.set({ device: id, rule: { allowance: { five_hour: 10 } } });
  expect(new GuestLimits(dir.path).ruleFor(id)).toEqual({
    pool: { five_hour: 50, seven_day: 40 },
    allowance: { five_hour: 10 },
    effort: "high",
  });
  expect(new GuestLimits(dir.path).ruleFor("b".repeat(24)).pool).toEqual({ five_hour: 50, seven_day: 40 });
  expect(limits.reserve).toEqual({ five_hour: 80 });
  const bad = [
    { reserve: { five_hour: 101 } },
    { reserve: { ten_hour: 5 } },
    { rule: { effort: "huge" } },
    { rule: { sessions: 0 } },
    { rule: { pool: { five_hour: -1 } } },
    { rule: { pool: { five_hour: 101 } } },
    { rule: { allowance: { five_hour: 5 } } },
    { device: id, rule: { pool: { five_hour: 5 } } },
    { rule: { models: [3] } },
    { device: "nope", rule: {} },
    {},
  ];
  for (const r of bad) expect(() => limits.set(r)).toThrow();
  limits.set({ device: id, rule: {} });
  limits.set({ reserve: {} });
  expect(limits.list()).toEqual({ general: { pool: { five_hour: 50, seven_day: 40 }, effort: "high" }, devices: {} });
  writeFileSync(join(dir.path, "guest-limits.json"), "{nonsense");
  expect(new GuestLimits(dir.path).list()).toEqual({ devices: {} });
  // A file from the dollar budgets before reads without them.
  const old = { general: { budget: { five_hour: 5 }, effort: "low" }, devices: { [id]: { budget: { seven_day: 9 } } } };
  writeFileSync(join(dir.path, "guest-limits.json"), JSON.stringify(old));
  expect(new GuestLimits(dir.path).list()).toEqual({ general: { effort: "low" }, devices: {} });
});

/** Profiles `a` and `b`, a guest `ann` lending /srv/ann, and `limits.json` as given. */
async function setup(kept: object[] = []) {
  dir = tempDir();
  const specs = ["a", "b"].map((id) => ({ id, dir: join(dir!.path, "profiles", id) }));
  for (const spec of specs) mkdirSync(spec.dir, { recursive: true });
  const data = join(dir.path, "core", "data");
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, "limits.json"), JSON.stringify(kept));
  fake = await startFake(join(dir.path, "core"), {
    profiles: specs,
    remote: { listen: "127.0.0.1:0" },
    remoteLayer: remoteLayer({ handshakeMs: 2000 }),
  });
  const owner = await fake.client();
  const { ticket } = await ask(owner, { type: "create_ticket", worker: true });
  const ann = await device({ ticket, name: "ann" });
  open.push(ann);
  await ann.next((m) => m.type === "welcome");
  await ask(ann, { type: "offer_worker", name: "ann", os: "linux", root: "/srv/ann" });
  return { owner, ann, id: deviceId(ann.keyPair.publicKey) };
}

async function session(ann: Device): Promise<string> {
  const { session } = await ask(ann, { type: "create_session", cwd: "/srv/ann", worker: "ann" });
  await ask(ann, { type: "attach", session: session.id, from: 0 });
  return session.id;
}

const events = (c: Device, s: string): Event[] =>
  c.seen.flatMap((m: any) => (m.type === "event" && m.session === s ? [m.event] : []));

/** Prompts, then waits for the turn that prompt started to end. */
async function turn(c: Device, s: string, text = "hello") {
  const { seq } = await ask(c, { type: "prompt", session: s, text });
  return (await c.next(
    (m: any) => m.type === "event" && m.session === s && m.event.type === "turn_ended" && m.event.seq > seq,
    4000,
  )) as any;
}

test("only the core's machine reads and sets the limits", async () => {
  const { owner, ann, id } = await setup();
  await ask(owner, { type: "set_guest_limits", device: id, rule: { sessions: 2 } });
  expect(await ask(owner, { type: "list_guest_limits" })).toEqual({
    type: "guest_limits",
    devices: { [id]: { sessions: 2 } },
  });
  expect(await refusal(ask(ann, { type: "list_guest_limits" }))).toMatch(/^forbidden/);
  expect(await refusal(ask(ann, { type: "set_guest_limits", rule: {} }))).toMatch(/^forbidden/);
});

/** Account windows a turn just reported: half of five hours used, so a lone guest's share is 50. */
function halfUsed(...profiles: string[]) {
  const now = Date.now();
  const windows = [{ name: "five_hour", usedPercent: 50, resetsAt: now + 2 * HOUR }];
  return profiles.map((profile) => ({ backend: "claude", profile, windows, at: now }));
}

const RESETS = /resets (\w{3} )?\d\d:\d\d$/;

test("a guest's allowance used refuses its prompt, its fallback account takes it, and the owner never waits", async () => {
  const { owner, ann, id } = await setup(halfUsed("a", "b"));
  await ask(owner, { type: "set_guest_accounts", device: id, profiles: ["a", "b"] });
  await ask(owner, { type: "set_guest_limits", device: id, rule: { allowance: { five_hour: 10 } } });
  const s = await session(ann);
  expect((await turn(ann, s)).event.profile).toBe("a");
  // Alone on a, its share of the 50 points used is all of them: the next prompt runs on b.
  const second = await turn(ann, s);
  expect(second.event.profile).toBe("b");
  const moved = events(ann, s).find((e) => e.type === "agent_profile" && e.profile === "b") as any;
  expect(moved.reason).toMatch(/^a: allowance used, /);
  expect(moved.reason).toMatch(RESETS);
  const refused = await refusal(ask(ann, { type: "prompt", session: s, text: "hello" }));
  expect(refused).toMatch(/^over_limit: allowance used, /);
  expect(refused).toMatch(RESETS);
  // The prompt refused was never recorded.
  expect(events(ann, s).filter((e) => e.type === "prompt").length).toBe(2);
  // The owner runs in the guest's session and in its own, over every guest limit.
  await owner.request({ type: "attach", session: s, from: 0 });
  const { seq } = await ask(owner, { type: "prompt", session: s, text: "hello" });
  await owner.waitFor((u: any) => u.type === "event" && u.event.type === "turn_ended" && u.event.seq > seq, 4000);
  const { session: mine } = await ask(owner, { type: "create_session", cwd: dir!.path });
  await ask(owner, { type: "configure_agent", session: mine.id, profile: "a" });
  expect((await ask(owner, { type: "prompt", session: mine.id, text: "hello" })).type).toBe("prompted");
  // The owner's turn in the guest's session on b halves the guest's share there.
  const stats = await ask(ann, { type: "stats" });
  const five = stats.accounts.find((a: any) => a.profile === "b").windows.find((w: any) => w.name === "five_hour");
  expect(five.people.find((p: any) => p.you)).toMatchObject({ who: "you", used: 25, allowance: 10 });
  expect(five.spans).toBeUndefined();
  const all = await ask(owner, { type: "stats" });
  const ownerFive = all.accounts.find((a: any) => a.profile === "b").windows.find((w: any) => w.name === "five_hour");
  expect(ownerFive.spans).toBe(0);
  const rows = all.accounts.flatMap((a: any) => a.windows.flatMap((w: any) => w.people));
  expect(rows.find((p: any) => p.who === "ann").allowance).toBe(10);
  expect(rows.find((p: any) => p.you).allowance).toBeUndefined();
  for (const text of [JSON.stringify(stats), JSON.stringify(all)]) expect(text).not.toContain("$");
});

test("a guest's turn that passes its allowance while it runs is stopped, and the owner's is not", async () => {
  const { owner, ann, id } = await setup(halfUsed("a"));
  await ask(owner, { type: "set_guest_accounts", device: id, profiles: ["a"] });
  await ask(owner, { type: "set_guest_limits", device: id, rule: { allowance: { five_hour: 10 } } });
  const s = await session(ann);
  const ended = await turn(ann, s, "spend 3");
  expect(ended.event.reason).toBe("cancelled");
  expect(ended.event.message).toMatch(/^allowance used, /);
  const { session: mine } = await ask(owner, { type: "create_session", cwd: dir!.path });
  await ask(owner, { type: "configure_agent", session: mine.id, profile: "a" });
  await owner.request({ type: "attach", session: mine.id, from: 0 });
  await ask(owner, { type: "prompt", session: mine.id, text: "spend 3" });
  await owner.waitFor((u: any) => u.type === "delta" && u.session === mine.id, 4000);
  const info = (await ask(owner, { type: "list_sessions" })).sessions.find((x: any) => x.id === mine.id);
  expect(info.agents[0].state).toBe("working");
  await ask(owner, { type: "cancel", session: mine.id });
});

test("the reserve holds guests back on a fresh percent only, and never the owner", async () => {
  const now = Date.now();
  const windows = [{ name: "five_hour", usedPercent: 85, resetsAt: now + 2 * HOUR }];
  const { owner, ann, id } = await setup([
    { backend: "claude", profile: "a", windows, at: now },
    { backend: "claude", profile: "b", windows, at: now - RESERVE_FRESH_MS - 60_000 },
  ]);
  await ask(owner, { type: "set_guest_limits", reserve: { five_hour: 80 } });
  await ask(owner, { type: "set_guest_accounts", device: id, profiles: ["a"] });
  const s = await session(ann);
  expect(await refusal(ask(ann, { type: "prompt", session: s, text: "hello" }))).toMatch(
    /^over_limit: reserve reached, resets (\w{3} )?\d\d:\d\d$/,
  );
  // b's percent is stale: it does not block.
  await ask(owner, { type: "set_guest_accounts", device: id, profiles: ["b"] });
  expect((await turn(ann, s)).event.profile).toBe("b");
  const { session: mine } = await ask(owner, { type: "create_session", cwd: dir!.path });
  await ask(owner, { type: "configure_agent", session: mine.id, profile: "a" });
  expect((await ask(owner, { type: "prompt", session: mine.id, text: "hello" })).type).toBe("prompted");
});

test("a guest is offered and allowed only its models and efforts, whatever its client sends", async () => {
  const { owner, ann } = await setup();
  await ask(owner, { type: "set_guest_limits", rule: { models: ["fake-1"], effort: "low" } });
  const s = await session(ann);
  const options = await ask(ann, { type: "agent_options", session: s });
  expect(options.models.map((m: any) => [m.id, m.efforts])).toEqual([["fake-1", ["low"]]]);
  const info = (await ask(ann, { type: "list_sessions" })).sessions.find((x: any) => x.id === s);
  expect(info.agents[0]).toMatchObject({ model: "fake-1", effort: "low" });
  const sent = [
    { model: "fake-2" },
    { effort: "high" },
    { effort: null },
    { ultracode: true },
    { subagentModel: "fake-2" },
  ];
  for (const change of sent) {
    expect(await refusal(ask(ann, { type: "configure_agent", session: s, ...change }))).toMatch(/^over_limit: /);
  }
  expect((await turn(ann, s)).event.reason).toBe("completed");
  // A cap set after the session was made holds its next turn.
  await ask(owner, { type: "set_guest_limits", rule: { models: ["fake-2"] } });
  expect(await refusal(ask(ann, { type: "prompt", session: s, text: "hello" }))).toBe(
    "over_limit: fake-1 is outside your limits: /model",
  );
  // The owner's own picker is whole.
  const { session: mine } = await ask(owner, { type: "create_session", cwd: dir!.path });
  expect((await ask(owner, { type: "agent_options", session: mine.id })).models.length).toBe(3);
});

test("a guest runs only so many turns at once", async () => {
  const { owner, ann } = await setup();
  await ask(owner, { type: "set_guest_limits", rule: { sessions: 1 } });
  const one = await session(ann);
  const two = await session(ann);
  await ask(ann, { type: "prompt", session: one, text: "hang" });
  await ann.next((m: any) => m.type === "delta" && m.session === one, 4000);
  expect(await refusal(ask(ann, { type: "prompt", session: two, text: "hello" }))).toBe(
    "over_limit: one session at a time",
  );
  await ask(ann, { type: "cancel", session: one });
  await ann.next((m: any) => m.type === "event" && m.session === one && m.event.type === "turn_ended", 4000);
  expect((await turn(ann, two)).event.reason).toBe("completed");
});

test("a turn the agent starts in a guest's session past its allowance is stopped, saying why", async () => {
  const { owner, ann, id } = await setup(halfUsed("a"));
  await ask(owner, { type: "set_guest_accounts", device: id, profiles: ["a"] });
  await ask(owner, { type: "set_guest_limits", device: id, rule: { allowance: { five_hour: 10 } } });
  const s = await session(ann);
  await ask(ann, { type: "prompt", session: s, text: "background" });
  const woken = await ann.next(
    (m: any) => m.type === "event" && m.session === s && m.event.type === "turn_ended" && !!m.event.message,
    4000,
  );
  expect((woken as any).event.message).toMatch(/^allowance used, /);
  expect(readFileSync(join(fake!.data, "usage.jsonl"), "utf8")).toContain(`"session":"${s}"`);
});
