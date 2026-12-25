import { afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { carryConversation } from "../src/core/profiles.ts";
import { OWN_RULES } from "../src/core/reach.ts";
import { remoteLayer } from "../src/core/remote.ts";
import { scratchFolder } from "../src/core/session.ts";
import type { Event, Profile, RequestBody } from "../src/protocol.ts";
import { deviceId } from "../src/wire/pairing.ts";
import { type FakeCore, isEvent, startFake, tempDir, type Watched } from "./support/harness.ts";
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
    (e: { code?: string; message?: string }) => `${e.code}: ${e.message}`,
  );

/** Profiles whose name starts with `full` are at their limit in the fake driver. `gone` is signed out. */
async function setup(extra: { switchOnLimit?: boolean; order?: string[] } = {}) {
  dir = tempDir();
  const names = ["full-a", "full-b", "c", "d", "gone"];
  const specs = names.map((id) => ({ id, dir: join(dir!.path, "profiles", id) }));
  for (const spec of specs) if (spec.id !== "gone") mkdirSync(spec.dir, { recursive: true });
  fake = await startFake(join(dir.path, "core"), {
    profiles: specs,
    switchOnLimit: extra.switchOnLimit ?? false,
    switchOrder: extra.order,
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

async function guestSession(owner: Watched, ann: Device): Promise<string> {
  const { session } = await ask(ann, { type: "create_session", cwd: "/srv/ann", worker: "ann" });
  await owner.request({ type: "attach", session: session.id, from: 0 });
  return session.id;
}

const of = (c: Watched, session: string) =>
  c.seen.flatMap((u) => (u.type === "event" && u.session === session ? [u.event] : []));
const until = (c: Watched, session: string, type: Event["type"], extra: (e: any) => boolean = () => true) =>
  c.waitFor((u) => u.type === "event" && u.session === session && isEvent(type, extra)(u), 4000);

const told = (events: Event[], from = 0) =>
  events
    .filter((e) => e.seq >= from)
    .flatMap((e) =>
      e.type === "agent_profile"
        ? [`profile ${e.profile}${e.reason ? `: ${e.reason}` : ""}`]
        : e.type === "prompt"
          ? [`prompt ${e.text}`]
          : e.type === "turn_ended"
            ? [`ended ${e.reason}${e.message ? `: ${e.message}` : ""}`]
            : e.type === "message"
              ? [e.text]
              : [],
    );

test("only the computer that runs the agent sets guests' accounts, naming profiles it has", async () => {
  const { owner, ann, id } = await setup();
  expect([OWN_RULES.list_guest_accounts, OWN_RULES.set_guest_accounts]).toEqual(["closed", "closed"]);
  const { ticket } = await ask(owner, { type: "create_ticket", approver: true });
  const phone = await device({ ticket, name: "phone" });
  open.push(phone);
  await phone.next((m) => m.type === "welcome");
  for (const who of [ann, phone]) {
    expect(await code(ask(who, { type: "set_guest_accounts", profiles: ["c"] }))).toMatch(/^(forbidden|local_only):/);
    expect(await code(ask(who, { type: "list_guest_accounts" }))).toMatch(/^(forbidden|local_only):/);
  }
  expect(await code(ask(owner, { type: "set_guest_accounts", profiles: ["nope"] }))).toBe(
    "bad_request: no profile nope",
  );
  expect(await code(ask(owner, { type: "set_guest_accounts", profiles: ["c", "c"] }))).toBe(
    "bad_request: a profile is named twice",
  );
  await ask(owner, { type: "set_guest_accounts", profiles: ["c"] });
  await ask(owner, { type: "set_guest_accounts", device: id, profiles: ["d", "c"] });
  expect(await ask(owner, { type: "list_guest_accounts" })).toEqual({
    type: "guest_accounts",
    general: ["c"],
    devices: { [id]: ["d", "c"] },
  });
  expect(JSON.parse(readFileSync(join(fake!.data, "guest-accounts.json"), "utf8")).devices[id]).toEqual(["d", "c"]);
  await ask(owner, { type: "set_guest_accounts", device: id, profiles: [] });
  expect((await ask(owner, { type: "list_guest_accounts" })).devices).toEqual({});
});

test("a guest's session starts on the first usable profile of its list and falls back in order at a limit, the signed-out one skipped and said once", async () => {
  const { owner, ann, id } = await setup();
  await ask(owner, { type: "set_guest_accounts", profiles: ["d"] });
  const general = await guestSession(owner, ann);
  expect((await until(owner, general, "agent_profile")).type).toBe("event");
  expect(told(of(owner, general))).toContain("profile d");
  await ask(owner, { type: "set_guest_accounts", device: id, profiles: ["gone", "full-a", "full-b", "c"] });
  const s = await guestSession(owner, ann);
  const { seq } = await ask(owner, { type: "prompt", session: s, text: "heavy" });
  await until(owner, s, "message", (e) => e.text === "Done on c");
  expect(told(of(owner, s), seq)).toEqual([
    "prompt heavy",
    "ended failed: You've hit your limit",
    "profile full-b: full-a reached its limit",
    "prompt heavy",
    "ended failed: You've hit your limit",
    "profile c: full-b reached its limit",
    "prompt heavy",
    "Done on c",
  ]);
  expect(fake!.notes.filter((l) => l.includes("gone is skipped"))).toEqual([
    "a guest's account gone is skipped: it is signed out",
  ]);
  const second = await guestSession(owner, ann);
  const info = (await ask(owner, { type: "list_sessions" })).sessions;
  const profileOf = (sid: string) => info.find((x: { id: string }) => x.id === sid).agents[0].profile;
  // The fake's resets are already past, so full-a counts as usable again.
  expect([profileOf(general), profileOf(second)]).toEqual(["d", "full-a"]);
  expect(fake!.notes.filter((l) => l.includes("gone is skipped"))).toHaveLength(1);
});

test("the core's own switch never reaches a guest's session, and a list of one has no fallback", async () => {
  const { owner, ann, id } = await setup({ switchOnLimit: true, order: ["full-a", "full-b", "c"] });
  await ask(owner, { type: "set_guest_accounts", device: id, profiles: ["full-a", "full-b"] });
  const s = await guestSession(owner, ann);
  const { seq } = await ask(owner, { type: "prompt", session: s, text: "heavy" });
  await until(owner, s, "turn_ended", (e) => /Every profile/.test(e.message ?? ""));
  const said = told(of(owner, s), seq);
  expect(said.filter((t) => t.startsWith("profile"))).toEqual(["profile full-b: full-a reached its limit"]);
  expect(said.at(-1)).toStartWith("ended failed: Every profile is at its limit.");
  await ask(owner, { type: "set_guest_accounts", device: id, profiles: ["full-a"] });
  const one = await guestSession(owner, ann);
  const again = await ask(owner, { type: "prompt", session: one, text: "heavy" });
  await until(owner, one, "turn_ended", (e) => e.seq > again.seq);
  const after = told(of(owner, one), again.seq);
  expect(after.filter((t) => t.startsWith("profile"))).toEqual([]);
  expect(after.at(-1)).toBe("ended failed: You've hit your limit");
});

test("a changed list moves a guest's session at its next turn, and a guest still cannot choose the profile", async () => {
  const { owner, ann, id } = await setup();
  await ask(owner, { type: "set_guest_accounts", device: id, profiles: ["c"] });
  const s = await guestSession(owner, ann);
  const first = await ask(owner, { type: "prompt", session: s, text: "heavy" });
  await until(owner, s, "turn_ended", (e) => e.seq > first.seq);
  await ask(owner, { type: "set_guest_accounts", device: id, profiles: ["d"] });
  const { seq } = await ask(owner, { type: "prompt", session: s, text: "heavy" });
  await until(owner, s, "message", (e) => e.seq > seq && e.text === "Done on d");
  expect(told(of(owner, s), seq)).toEqual([
    "prompt heavy",
    "profile d: the owner's accounts for this guest changed",
    "Done on d",
  ]);
  expect(await code(ask(ann, { type: "configure_agent", session: s, profile: "c" }))).toStartWith("forbidden:");
});

test("carrying a conversation finds it under a worker session's scratch folder's project", () => {
  dir = tempDir();
  const from = join(dir.path, "from");
  const to = join(dir.path, "to");
  const project = scratchFolder("abc123").replace(/[^a-zA-Z0-9]/g, "-");
  mkdirSync(join(from, "projects", project), { recursive: true });
  mkdirSync(to);
  Bun.write(join(from, "projects", project, "conv-1.jsonl"), "{}\n");
  return Bun.sleep(10).then(() => {
    expect(carryConversation(from, to, "conv-1")).toBeUndefined();
    expect(readFileSync(join(to, "projects", project, "conv-1.jsonl"), "utf8")).toBe("{}\n");
  });
});

test("a pool's accounts move a member's turn but never the owner's", async () => {
  const { owner, ann, id } = await setup();
  const home = join(dir!.path, "home");
  mkdirSync(home);
  const mine = (await ask(owner, { type: "create_session", cwd: home })).session.id as string;
  await owner.request({ type: "attach", session: mine, from: 0 });
  const { pool } = await ask(owner, { type: "set_pool", name: "friends", members: [id], profiles: ["c"] });
  await ask(owner, { type: "share_session", session: mine, pool: pool.id });
  await ask(owner, { type: "configure_agent", session: mine, profile: "d", model: "fake-2" });
  const start = of(owner, mine).length;
  await ask(owner, { type: "prompt", session: mine, text: "hello" });
  await until(owner, mine, "turn_ended");
  expect(told(of(owner, mine).slice(start))).toEqual(["profile d", "prompt hello", "Hello", "ended completed"]);
  // Another session's message is no member's turn either.
  const other = (await ask(owner, { type: "create_session", cwd: home })).session.id as string;
  await owner.request({ type: "attach", session: other, from: 0 });
  await ask(owner, { type: "prompt", session: other, text: "hello" });
  await until(owner, other, "turn_ended");
  const messages = fake!.factory.drivers.find((d) => d.ctx.session === other)!.ctx.messages!;
  const prepared = messages.prepare(mine);
  if ("refused" in prepared) throw new Error(prepared.refused);
  const sent = of(owner, mine).length;
  prepared.send("hello", false);
  await until(owner, mine, "turn_ended", (e) => e.seq > (of(owner, mine)[sent - 1]?.seq ?? 0));
  expect(told(of(owner, mine).slice(sent)).filter((t) => t.startsWith("profile"))).toEqual([]);

  await ask(ann, { type: "attach", session: mine, from: 0 });
  await ask(owner, { type: "configure_agent", session: mine, mode: "default" });
  const before = of(owner, mine).length;
  await ask(ann, { type: "prompt", session: mine, text: "hello" });
  await until(owner, mine, "turn_ended", (e) => e.seq > (of(owner, mine)[before]?.seq ?? 0));
  expect(told(of(owner, mine).slice(before))).toContain("profile c: the owner's accounts for this guest changed");
});

test("a pool member picks among the pool's accounts in a shared session, and none outside them", async () => {
  const { owner, ann, id } = await setup();
  const home = join(dir!.path, "home");
  mkdirSync(home);
  const mine = (await ask(owner, { type: "create_session", cwd: home })).session.id as string;
  await owner.request({ type: "attach", session: mine, from: 0 });
  const { pool } = await ask(owner, { type: "set_pool", name: "friends", members: [id], profiles: ["c", "d"] });
  await ask(owner, { type: "share_session", session: mine, pool: pool.id });
  await ask(ann, { type: "attach", session: mine, from: 0 });
  // Its picker offers the pool's accounts only.
  const offered = (await ask(ann, { type: "agent_options", session: mine })).profiles as Profile[];
  expect(offered.filter((p) => p.available).map((p) => p.id)).toEqual(["c", "d"]);
  expect(offered.find((p) => p.id === "full-a")).toMatchObject({ available: false, reason: "not given to you" });
  expect(await code(ask(ann, { type: "configure_agent", session: mine, profile: "full-a" }))).toBe(
    "forbidden: the owner gives this device other accounts here: c, d",
  );
  // The account is all it changes there.
  expect(await code(ask(ann, { type: "configure_agent", session: mine, profile: "d", model: "fake-2" }))).toMatch(
    /^forbidden:/,
  );
  await ask(ann, { type: "configure_agent", session: mine, profile: "d" });
  await ask(owner, { type: "configure_agent", session: mine, mode: "default" });
  const before = of(owner, mine).length;
  await ask(ann, { type: "prompt", session: mine, text: "hello" });
  await until(owner, mine, "turn_ended", (e) => e.seq > (of(owner, mine)[before]?.seq ?? 0));
  const after = told(of(owner, mine).slice(before - 3));
  expect(after.filter((t) => t.startsWith("profile"))).toEqual(["profile d"]);
});
