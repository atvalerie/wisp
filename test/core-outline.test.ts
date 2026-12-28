import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { Transcript } from "../src/client/transcript.ts";
import { outlineCut, outliner } from "../src/core/outline.ts";
import type { Event } from "../src/protocol.ts";
import { type FakeCore, startFake, tempDir } from "./support/harness.ts";

let dir: ReturnType<typeof tempDir> | undefined;
let fake: FakeCore | undefined;

afterEach(async () => {
  await fake?.core.stop();
  fake = undefined;
  dir?.[Symbol.dispose]();
  dir = undefined;
});

const by = { kind: "core" } as const;

/** A log of turns, each a prompt, a message of `size` characters and an end. */
function turns(sizes: number[]): Event[] {
  const events: Event[] = [];
  const add = (e: object) => events.push({ seq: events.length, at: 0, by, ...e } as Event);
  add({ type: "session_created", cwd: "/", title: "" });
  add({ type: "agent_added", agent: "a1", backend: "claude" });
  for (const size of sizes) {
    add({ type: "prompt", agent: "a1", text: "go" });
    add({ type: "message", agent: "a1", id: `m${events.length}`, text: "x".repeat(size) });
    add({ type: "turn_ended", agent: "a1", reason: "completed" });
  }
  return events;
}

test("whole turns are the newest that fit the budget, and at least the last", () => {
  const log = turns([1000, 1000, 1000, 1000]);
  // Turns start at seqs 2, 5, 8 and 11.
  expect(outlineCut(log, 3000)).toBe(8);
  expect(outlineCut(log, 10)).toBe(11);
  expect(outlineCut(log, 1_000_000)).toBe(0);
  // Before a cut already made: the turns before it, and everything after.
  expect(outlineCut(log, 1500, 11)).toBe(8);
});

test("a turn still running, or one whose question waits, stays whole", () => {
  // A second agent's turn, started after the first one's and not ended.
  const log = turns([1000, 1000, 1000]);
  log.splice(5, 0, { seq: 0, at: 0, by, type: "prompt", agent: "a2", text: "go" } as Event);
  const running = log.map((e, seq) => ({ ...e, seq })) as Event[];
  expect(outlineCut(running, 10)).toBe(5);
  const asking = turns([1000, 1000, 1000]);
  asking.splice(4, 0, { seq: 4, at: 0, by, type: "asked", agent: "a1", ask: "q", call: "c", title: "", choices: [] });
  expect(outlineCut(asking.map((e, seq) => ({ ...e, seq })) as Event[], 10)).toBe(2);
});

test("an outlined turn keeps its prompt, its end and the files it changed", () => {
  const log = turns([10, 10]);
  log.splice(4, 0, {
    seq: 0,
    at: 0,
    by,
    type: "tool_result",
    agent: "a1",
    call: "c",
    ok: true,
    text: "long",
    change: { path: "a.ts", added: 2, removed: 1, hunks: [] },
  });
  const events = log.map((e, seq) => ({ ...e, seq })) as Event[];
  const shape = outliner(events, 6);
  const sent = events.map(shape).filter((e) => e !== undefined);
  expect(sent.map((e) => e.type)).toEqual([
    "session_created",
    "agent_added",
    "prompt",
    "tool_result",
    "turn_ended",
    "prompt",
    "message",
    "turn_ended",
  ]);
  expect(sent[3]).toMatchObject({ text: "", change: { path: "a.ts", added: 2, removed: 1 } });
  expect((sent[3] as { change: object }).change).not.toHaveProperty("hunks");
});

test("an outlined transcript counts the files its turns changed, also once a rewind counts them again", () => {
  const log = turns([10, 10, 10]);
  log.splice(4, 0, {
    seq: 0,
    at: 0,
    by,
    type: "tool_result",
    agent: "a1",
    call: "c",
    ok: true,
    text: "",
    change: { path: "a.ts", added: 2, removed: 1 },
  });
  log.push({ seq: 0, at: 0, by, type: "rewound", to: 9, files: false } as Event);
  const events = log.map((e, seq) => ({ ...e, seq })) as Event[];
  const shape = outliner(events, 9);
  const t = new Transcript();
  t.apply({ type: "outline", session: "s", before: 9 });
  for (const e of events) {
    const sent = shape(e);
    if (sent) t.apply({ type: "event", session: "s", event: sent });
  }
  expect(t.outlined().map((turn) => turn.seq)).toEqual([2, 6]);
  expect(t.whole()).toEqual([]);
  expect(t.files).toEqual({ "a.ts": { added: 2, removed: 1 } });
});

test("an attach asking for an outline says where it ends, and sends older turns without their work", async () => {
  dir = tempDir();
  fake = await startFake(join(dir.path, "core"), {});
  const owner = await fake.client();
  const { session } = await owner.request({ type: "create_session", cwd: dir.path });
  await owner.request({ type: "attach", session: session.id, from: 0 });
  const ended = () => owner.events().filter((e) => e.type === "turn_ended").length;
  for (let i = 0; i < 3; i++) {
    await owner.request({ type: "prompt", session: session.id, text: `hello ${i}` });
    while (ended() <= i) await Bun.sleep(5);
  }
  const reader = await fake.client();
  await reader.request({ type: "attach", session: session.id, from: 0, outline: { budget: 1 } });
  const outline = await reader.waitFor((u) => u.type === "outline");
  const last = owner.events().at(-1)!.seq;
  await reader.waitFor((u) => u.type === "event" && u.event.seq === last);
  const prompts = owner.events().filter((e) => e.type === "prompt");
  expect(outline).toEqual({ type: "outline", session: session.id, before: prompts[2]!.seq });
  const got = reader.events();
  expect(got.filter((e) => e.type === "prompt")).toHaveLength(3);
  expect(got.filter((e) => e.type === "turn_ended")).toHaveLength(3);
  const before = prompts[2]!.seq;
  expect(got.filter((e) => e.seq < before && e.type === "message")).toEqual([]);
  expect(owner.events().filter((e) => e.seq >= before)).toEqual(got.filter((e) => e.seq >= before));
});

test("a prompt taken mid-turn before the cut leaves the queue, as it does in the whole log", () => {
  const log = turns([10, 10, 10]);
  log.splice(
    3,
    0,
    { seq: 0, at: 0, by, type: "prompt_queued", agent: "a1", queued: "q1", text: "also" } as Event,
    { seq: 0, at: 0, by, type: "prompt_taken", agent: "a1", queued: "q1", text: "also" } as Event,
  );
  const events = log.map((e, seq) => ({ ...e, seq })) as Event[];
  const cut = outlineCut(events, 10);
  const shape = outliner(events, cut);
  const t = new Transcript();
  t.apply({ type: "outline", session: "s", before: cut });
  for (const e of events) {
    const sent = shape(e);
    if (sent) t.apply({ type: "event", session: "s", event: sent });
  }
  expect(t.agents.a1?.queue).toEqual([]);
  expect(t.outlined()[0]?.items.map((i) => i.kind)).toContain("prompt");
});
