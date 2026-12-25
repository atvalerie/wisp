import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Transcript } from "../src/client/transcript.ts";
import type { DriverContext } from "../src/core/driver.ts";
import { checkOwn } from "../src/core/reach.ts";
import type { Session } from "../src/core/session.ts";
import { SNAPSHOT_LIMITS, Snapshots } from "../src/core/snapshots.ts";
import type { Event, SessionId } from "../src/protocol.ts";
import { fakeDriver } from "./support/fake.ts";
import { type FakeCore, isEvent, startFake, tempDir, type Watched } from "./support/harness.ts";

const git = Bun.which("git");
let dir: ReturnType<typeof tempDir>;
let fake: FakeCore | undefined;

afterEach(async () => {
  await fake?.core.stop();
  fake = undefined;
  dir[Symbol.dispose]();
});

function fold(events: Event[]): Transcript {
  const view = new Transcript();
  for (const event of events) view.apply({ type: "event", session: "s", event });
  return view;
}

const ended = (c: Watched, n: number) => c.waitFor(() => c.events().filter((e) => e.type === "turn_ended").length >= n);

/** A core whose sessions save their files, and a session in `work` with its client attached. */
async function setup() {
  dir = tempDir();
  const work = join(dir.path, "work");
  mkdirSync(work);
  fake = await startFake(dir.path, { git });
  const c = await fake.client();
  const { session } = await c.request({ type: "create_session", cwd: work });
  await c.request({ type: "attach", session: session.id, from: 0 });
  let turns = 0;
  const say = async (text: string) => {
    const reply = await c.request({ type: "prompt", session: session.id, text });
    await ended(c, ++turns);
    // The folder as the agent left it is saved after the turn: wait for it as a rewind would.
    await c.request({ type: "rewind_points", session: session.id });
    return reply.seq;
  };
  return { c, id: session.id, work, say, read: (name: string) => readFileSync(join(work, name), "utf8") };
}

test.skipIf(!git)(
  "a rewind puts the files back as they were before the prompt, hides the turns after it, and its undo brings both back",
  async () => {
    const { c, id, work, say, read } = await setup();
    await say("put a.txt one");
    const second = await say("put a.txt two");
    await say("put b.txt more");
    expect(read("a.txt")).toBe("two");

    const listed = await c.request({ type: "rewind_points", session: id });
    expect(listed).toMatchObject({ files: true, changed: 0, undo: false });
    expect(listed.points.map((p) => p.text)).toEqual(["put b.txt more", "put a.txt two", "put a.txt one"]);
    expect(listed.points.every((p) => p.saved && p.by === (c.events()[2]!.by as { name: string }).name)).toBe(true);

    await c.request({ type: "rewind", session: id, to: second });
    const rewound = await c.waitFor(isEvent("rewound"));
    expect(rewound).toMatchObject({ event: { to: second, files: true, by: { kind: "user" } } });
    expect(read("a.txt")).toBe("one");
    expect(existsSync(join(work, "b.txt"))).toBe(false);
    const view = fold(c.events());
    expect(view.turns.map((t) => t.prompt)).toEqual(["put a.txt one"]);
    const after = await c.request({ type: "rewind_points", session: id });
    expect(after.points.map((p) => p.text)).toEqual(["put a.txt one"]);
    expect(after.undo).toBe(true);

    // The agent goes on from its first turn, in a copy of its conversation.
    const drivers = fake!.factory.drivers;
    expect(drivers[0]!.stopped).toBe(true);
    await say("hello");
    expect(drivers[1]!.ctx).toMatchObject({ resume: `fake-${id}`, fork: "t1" });

    // A prompt that is hidden now is no point to go back to.
    await expect(c.request({ type: "rewind", session: id, to: second })).rejects.toMatchObject({ code: "bad_request" });
    // A prompt ran since: the rewind can no longer be taken back.
    const none = await c.request({ type: "rewind_points", session: id });
    expect(none.undo).toBe(false);
    await expect(c.request({ type: "undo_rewind", session: id })).rejects.toMatchObject({ code: "bad_request" });
  },
);

test.skipIf(!git)("undo gives back the files and the conversation the rewind replaced", async () => {
  const { c, id, work, say, read } = await setup();
  const first = await say("put a.txt one");
  await say("put a.txt two");
  await c.request({ type: "rewind", session: id, to: first });
  await c.waitFor(isEvent("rewound"));
  expect(existsSync(join(work, "a.txt"))).toBe(false);
  expect(fold(c.events()).turns).toEqual([]);

  await c.request({ type: "undo_rewind", session: id });
  await c.waitFor(isEvent("rewind_undone"));
  const rewound = c.events().find((e) => e.type === "rewound")!;
  const undone = c.events().find((e) => e.type === "rewind_undone");
  expect(undone?.type === "rewind_undone" && undone.rewound).toBe(rewound.seq);
  expect(read("a.txt")).toBe("two");
  const view = fold(c.events());
  expect(view.turns.map((t) => t.prompt)).toEqual(["put a.txt one", "put a.txt two"]);
  // A fork never asked for: the agent goes on in its own conversation.
  await say("hello");
  const last = fake!.factory.drivers.at(-1)!;
  expect(last.ctx.resume).toBe(`fake-${id}`);
  expect(last.ctx.fork).toBeUndefined();
});

test.skipIf(!git)("files changed outside the agents since their last turn are counted for the picker", async () => {
  const { c, id, work, say } = await setup();
  const first = await say("put a.txt one");
  writeFileSync(join(work, "a.txt"), "by hand");
  writeFileSync(join(work, "notes.txt"), "mine");
  const listed = await c.request({ type: "rewind_points", session: id });
  expect(listed.changed).toBe(2);
  // The rewind still goes, and its undo has the hand-made changes.
  await c.request({ type: "rewind", session: id, to: first });
  await c.waitFor(isEvent("rewound"));
  expect(existsSync(join(work, "notes.txt"))).toBe(false);
  await c.request({ type: "undo_rewind", session: id });
  await c.waitFor(isEvent("rewind_undone"));
  expect(readFileSync(join(work, "notes.txt"), "utf8")).toBe("mine");
  expect(readFileSync(join(work, "a.txt"), "utf8")).toBe("by hand");
});

test.skipIf(!git)("a rewind is refused while a turn runs, and for a prompt that is not one", async () => {
  const { c, id, say } = await setup();
  const first = await say("put a.txt one");
  await c.request({ type: "prompt", session: id, text: "hang" });
  await c.waitFor(isEvent("agent_state", (e) => e.state === "working"));
  await expect(c.request({ type: "rewind", session: id, to: first })).rejects.toMatchObject({ code: "turn_running" });
  await c.request({ type: "cancel", session: id });
  await ended(c, 2);
  await expect(c.request({ type: "rewind", session: id, to: 0 })).rejects.toMatchObject({ code: "bad_request" });
});

test("each agent goes back to its last turn before the point, and one with none there starts fresh", async () => {
  dir = tempDir();
  const codex = join(dir.path, "codex");
  mkdirSync(codex);
  const drivers: { ctx: DriverContext; told: string[]; stopped: () => boolean }[] = [];
  fake = await startFake(join(dir.path, "core"), {
    profiles: [{ id: "gpt", agent: "codex", dir: codex }],
    // Each plays the last line it is told: what it missed comes before.
    makeDriver: (_backend, ctx) => {
      const driver = fakeDriver(ctx);
      const told: string[] = [];
      const { prompt } = driver;
      driver.prompt = (text, images) => {
        told.push(text);
        prompt(text.split("\n").at(-1)!, images);
      };
      drivers.push({ ctx, told, stopped: () => driver.stopped });
      return driver;
    },
  });
  const c = await fake.client();
  const { session } = await c.request({ type: "create_session", cwd: dir.path });
  const id = session.id;
  await c.request({ type: "attach", session: id, from: 0 });
  let turns = 0;
  const say = async (text: string) => {
    const reply = await c.request({ type: "prompt", session: id, text });
    await ended(c, ++turns);
    return reply.seq;
  };
  await say("hello");
  const second = await say("@codex hello");
  await say("@claude count 1");
  await c.request({ type: "rewind", session: id, to: second });
  await c.waitFor(isEvent("rewound"));
  const of = (agent: string) => drivers.filter((d) => d.ctx.agent === agent);
  expect(drivers.every((d) => d.stopped())).toBe(true);

  await say("@codex hello");
  const codexNow = of("a2").at(-1)!;
  expect(codexNow.ctx.resume).toBeUndefined();
  expect(codexNow.ctx.fork).toBeUndefined();
  // What is left of the other agent's turns, and nothing of what the rewind hid.
  expect(codexNow.told[0]).toContain("The person, to Claude: hello");
  expect(codexNow.told[0]).not.toContain("count 1");

  await say("@claude hello");
  const claudeNow = of("a1").at(-1)!;
  expect(claudeNow.ctx).toMatchObject({ resume: `fake-${id}`, fork: "t1" });
  expect(claudeNow.told[0]).toContain("The person, to Codex: hello");
  expect(claudeNow.told[0]).not.toContain("count 1");
});

test("a guest may list and rewind only a session of its own computer", () => {
  const sessions = new Map([
    ["mine", { workerDevice: "d1" }],
    ["owners", { workerDevice: undefined, pool: "p" }],
  ]) as unknown as Map<SessionId, Session>;
  const pools = { isMember: () => true } as never;
  for (const type of ["rewind_points", "undo_rewind"] as const) {
    expect(() => checkOwn({ sessions, pools }, "d1", { type, session: "mine" })).not.toThrow();
    expect(() => checkOwn({ sessions, pools }, "d1", { type, session: "owners" })).toThrow("guest");
  }
  expect(() => checkOwn({ sessions, pools }, "d1", { type: "rewind", session: "owners", to: 1 })).toThrow("guest");
});

test.skipIf(!git)(
  "snapshots leave out what .gitignore ignores and large files, a folder over the limits whole, and keep the newest prompts",
  async () => {
    dir = tempDir();
    const work = join(dir.path, "work");
    mkdirSync(join(work, "build"), { recursive: true });
    const limits = { ...SNAPSHOT_LIMITS, fileBytes: 100, files: 6, keep: 3 };
    const snapshots = new Snapshots(join(dir.path, "data"), git, limits);
    writeFileSync(join(work, ".gitignore"), "build/\n");
    writeFileSync(join(work, "a.txt"), "one");
    writeFileSync(join(work, "big.bin"), "x".repeat(200));
    writeFileSync(join(work, "build", "out.js"), "built");
    expect(await snapshots.take(work, "s1", "p1")).toBe(true);
    writeFileSync(join(work, "a.txt"), "two");
    writeFileSync(join(work, "big.bin"), "y".repeat(200));
    writeFileSync(join(work, "build", "out.js"), "built again");
    await snapshots.restore(work, "s1", "p1");
    expect(readFileSync(join(work, "a.txt"), "utf8")).toBe("one");
    // Never saved, so never put back.
    expect(readFileSync(join(work, "big.bin"), "utf8")).toBe("y".repeat(200));
    expect(readFileSync(join(work, "build", "out.js"), "utf8")).toBe("built again");

    for (const n of [2, 3, 4, 5]) expect(await snapshots.take(work, "s1", `p${n}`)).toBe(true);
    expect([...(await snapshots.names(work, "s1"))].sort()).toEqual(["p3", "p4", "p5"]);

    for (const n of [1, 2, 3, 4, 5, 6]) writeFileSync(join(work, `more${n}.txt`), "m");
    expect(await snapshots.take(work, "s1", "p6")).toBe(false);
    expect((await snapshots.names(work, "s1")).has("p6")).toBe(false);

    await snapshots.drop(work, "s1");
    expect(existsSync(join(dir.path, "data", "snapshots"))).toBe(true);
    expect(await snapshots.names(work, "s1")).toEqual(new Set());
  },
);

test.skipIf(!git)("a session in a folder holding wisp's data saves its files but never the data", async () => {
  dir = tempDir();
  const data = join(dir.path, "data");
  const snapshots = new Snapshots(data, git);
  writeFileSync(join(dir.path, "a.txt"), "one");
  expect(await snapshots.take(dir.path, "s1", "p1")).toBe(true);
  mkdirSync(join(data, "sessions"), { recursive: true });
  writeFileSync(join(data, "sessions", "x.jsonl"), "log");
  expect(await snapshots.changed(dir.path, "s1", "p1")).toBe(0);
  await snapshots.restore(dir.path, "s1", "p1");
  expect(readFileSync(join(data, "sessions", "x.jsonl"), "utf8")).toBe("log");
});

test("without git a rewind goes back in the conversation only", async () => {
  dir = tempDir();
  fake = await startFake(dir.path, { git: null });
  const c = await fake.client();
  const { session } = await c.request({ type: "create_session", cwd: dir.path });
  await c.request({ type: "attach", session: session.id, from: 0 });
  const first = await c.request({ type: "prompt", session: session.id, text: "hello" });
  await ended(c, 1);
  const listed = await c.request({ type: "rewind_points", session: session.id });
  expect(listed).toMatchObject({ files: false, points: [{ seq: first.seq, saved: false }] });
  await c.request({ type: "rewind", session: session.id, to: first.seq });
  expect(await c.waitFor(isEvent("rewound"))).toMatchObject({ event: { files: false } });
});
