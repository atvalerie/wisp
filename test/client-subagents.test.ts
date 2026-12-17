import { expect, test } from "bun:test";
import { type Item, inner, runningSubagents, type Subagent, Transcript } from "../src/client/transcript.ts";
import type { Event, EventBody } from "../src/protocol.ts";

/** A transcript fed numbered events, all from agent a1. */
function fed(bodies: EventBody[]): Transcript {
  const t = new Transcript();
  let seq = 0;
  const at = 1_800_000_000_000;
  for (const body of [
    { type: "agent_added", agent: "a1", backend: "claude" } as EventBody,
    { type: "prompt", agent: "a1", text: "go" } as EventBody,
    ...bodies,
  ]) {
    const by =
      (body as { type: string }).type === "prompt"
        ? { kind: "user" as const, name: "ada" }
        : { kind: "agent" as const, agent: "a1" };
    t.apply({ type: "event", session: "s", event: { seq: ++seq, at, by, ...body } as Event });
  }
  return t;
}

const a = "a1";
const call = (id: string, extra: object = {}): EventBody =>
  ({ type: "tool_call", agent: a, call: id, name: "Agent", title: id, input: {}, ...extra }) as EventBody;
const started = (subagent: string, extra: object = {}): EventBody =>
  ({ type: "subagent_started", agent: a, subagent, description: `do ${subagent}`, ...extra }) as EventBody;
const ended = (subagent: string, outcome: string, extra: object = {}): EventBody =>
  ({ type: "subagent_ended", agent: a, subagent, outcome, ...extra }) as EventBody;
const said = (id: string, text: string, subagent?: string): EventBody =>
  ({ type: "message", agent: a, id, text, ...(subagent ? { subagent } : {}) }) as EventBody;
const tool = (id: string, subagent: string): EventBody =>
  ({ type: "tool_call", agent: a, call: id, name: "Read", title: id, input: {}, subagent }) as EventBody;

/** The tree as text: kind and id or text, nested by two spaces. */
function shape(items: Item[], depth = 0): string[] {
  return items.flatMap((i) => [`${"  ".repeat(depth)}${line(i)}`, ...shape(inner(i), depth + 1)]);
}

function line(i: Item): string {
  if (i.kind === "subagent") {
    const unknown = i.known ? "" : " (unknown)";
    const outcome = i.ended ? ` ${i.ended.outcome}` : "";
    return `subagent ${i.id}${unknown}${outcome}`;
  }
  if (i.kind === "tool") return `tool ${i.call}`;
  if (i.kind === "question") return `question ${i.ask}`;
  return `${i.kind} ${i.text}`;
}

test("parallel subagents interleaved each fill their own block under their own Agent call", () => {
  const t = fed([
    call("c1"),
    call("c2"),
    started("s1", { call: "c1" }),
    started("s2", { call: "c2" }),
    tool("r1", "s1"),
    tool("r2", "s2"),
    said("m2", "two done", "s2"),
    said("m1", "one done", "s1"),
    ended("s2", "completed"),
    said("top", "both are back"),
  ]);
  expect(shape(t.turns[0]!.items)).toEqual([
    "tool c1",
    "  subagent s1",
    "    tool r1",
    "    message one done",
    "tool c2",
    "  subagent s2 completed",
    "    tool r2",
    "    message two done",
    "message both are back",
  ]);
  expect(runningSubagents(t.turns[0]!.items).map((s) => s.id)).toEqual(["s1"]);
});

test("a nested subagent hangs under the call inside its parent, or under the parent when there is no call", () => {
  const t = fed([
    call("c1"),
    started("s1", { call: "c1" }),
    call("c2", { subagent: "s1" }),
    started("s2", { call: "c2", parent: "s1" }),
    said("m", "deep", "s2"),
    started("s3", { parent: "s1" }),
  ]);
  expect(shape(t.turns[0]!.items)).toEqual([
    "tool c1",
    "  subagent s1",
    "    tool c2",
    "      subagent s2",
    "        message deep",
    "    subagent s3",
  ]);
});

test("events for a subagent not started yet make a block in place, which its start then fills and moves", () => {
  const t = fed([
    call("c1"),
    said("early", "first words", "s1"),
    started("s1", { call: "c1", kind: "Explore", background: true }),
  ]);
  expect(shape(t.turns[0]!.items)).toEqual(["tool c1", "  subagent s1", "    message first words"]);
  const sub = inner(t.turns[0]!.items[0]!)[0] as Subagent;
  expect(sub).toMatchObject({ known: true, description: "do s1", type: "Explore", background: true, call: "c1" });
});

test("an end without a start is a block of its own, with its outcome", () => {
  const t = fed([ended("ghost", "lost", { message: "the agent's process ended" })]);
  expect(shape(t.turns[0]!.items)).toEqual(["subagent ghost (unknown) lost"]);
});

test("each outcome is kept with what it reports", () => {
  for (const outcome of ["completed", "failed", "stopped", "lost"]) {
    const t = fed([
      started("s"),
      ended("s", outcome, {
        message: "why",
        summary: "what it found",
        model: "claude-haiku-4-5",
        usage: { tokens: 1200, toolUses: 3, durationMs: 4000 },
      }),
    ]);
    expect((t.turns[0]!.items[0] as Subagent).ended).toEqual({
      outcome,
      message: "why",
      summary: "what it found",
      model: "claude-haiku-4-5",
      usage: { tokens: 1200, toolUses: 3, durationMs: 4000 },
    } as never);
  }
});

test("a background subagent speaking after its turn ended lands in its block, and its deltas are kept until it ends", () => {
  const t = fed([
    call("c1"),
    started("s1", { call: "c1", background: true }),
    { type: "turn_ended", agent: a, reason: "completed" } as EventBody,
    { type: "prompt", agent: a, text: "next" } as EventBody,
    { type: "turn_ended", agent: a, reason: "completed" } as EventBody,
  ]);
  t.apply({ type: "delta", session: "s", agent: a, id: "late", kind: "message", text: "still ", subagent: "s1" });
  t.apply({ type: "delta", session: "s", agent: a, id: "late", kind: "message", text: "going" });
  expect(shape(t.turns[0]!.items)).toEqual(["tool c1", "  subagent s1", "    message still going"]);
  t.apply({
    type: "event",
    session: "s",
    event: { seq: 99, at: 0, by: { kind: "agent", agent: a }, ...said("late", "still going, done", "s1") } as Event,
  });
  t.apply({
    type: "event",
    session: "s",
    event: { seq: 100, at: 0, by: { kind: "agent", agent: a }, ...ended("s1", "completed") } as Event,
  });
  expect(shape(t.turns[0]!.items)).toEqual(["tool c1", "  subagent s1 completed", "    message still going, done"]);
  expect(t.turns[1]!.items).toEqual([]);
});

test("a subagent's question waits at the top of the turn and names the subagent", () => {
  const t = fed([
    call("c1"),
    started("s1", { call: "c1" }),
    tool("w", "s1"),
    { type: "asked", agent: a, ask: "q1", call: "w", title: "Write a.txt", choices: [], subagent: "s1" } as EventBody,
  ]);
  expect(shape(t.turns[0]!.items)).toEqual(["tool c1", "  subagent s1", "    tool w", "question q1"]);
  expect(t.turns[0]!.items[1]).toMatchObject({ kind: "question", subagent: "s1" });
});

test("a log with no subagent events stays as it was: a subagent's messages under their Agent call", () => {
  const t = fed([
    call("c1"),
    { type: "message", agent: a, id: "m", text: "inside", parent: "c1" } as EventBody,
    said("top", "after"),
  ]);
  expect(shape(t.turns[0]!.items)).toEqual(["tool c1", "  message inside", "message after"]);
});

test("a subagent carries the prompt of the Agent call that started it", () => {
  const t = new Transcript();
  const base = { session: "s", at: 0, by: { kind: "agent" as const, agent: "a1" }, agent: "a1" };
  const events = [
    { ...base, seq: 1, type: "prompt", text: "go", by: { kind: "user" as const, name: "ada" } },
    {
      ...base,
      seq: 2,
      type: "tool_call",
      call: "A1",
      name: "Agent",
      title: "Agent: look",
      input: { description: "look", prompt: "Find the pairing code.\nReport the files." },
    },
    { ...base, seq: 3, type: "subagent_started", subagent: "t1", call: "A1", description: "look" },
    {
      ...base,
      seq: 4,
      type: "tool_call",
      call: "A2",
      name: "Agent",
      title: "Agent: other",
      input: { description: "other" },
    },
    { ...base, seq: 5, type: "subagent_started", subagent: "t2", call: "A2", description: "other" },
  ];
  for (const { session, ...event } of events) t.apply({ type: "event", session, event: event as never });
  const subs: Record<string, string | undefined> = {};
  const walk = (items: any[]) => {
    for (const i of items) {
      if (i.kind === "subagent") subs[i.id] = i.prompt;
      else walk(i.children ?? []);
    }
  };
  walk(t.turns[0]!.items);
  expect(subs).toEqual({ t1: "Find the pairing code.\nReport the files.", t2: undefined });
});

test("a running subagent's spend and its own context are kept on it, and the log keeps neither", () => {
  const t = fed([call("c1"), started("s1", { call: "c1" })]);
  const sub = inner(t.turns[0]!.items[0]!)[0] as Subagent;
  t.apply({
    type: "subagent_context",
    session: "s",
    agent: a,
    subagent: "s1",
    usedTokens: 62_000,
    windowTokens: 200_000,
    model: "claude-haiku-4-5",
  });
  t.apply({
    type: "subagent_progress",
    session: "s",
    agent: a,
    subagent: "s1",
    usage: { tokens: 61_000, toolUses: 8, durationMs: 134_000 },
  });
  expect(sub).toMatchObject({
    model: "claude-haiku-4-5",
    context: { usedTokens: 62_000, windowTokens: 200_000 },
    progress: { tokens: 61_000, toolUses: 8, durationMs: 134_000 },
  });
  expect(sub.ended).toBeUndefined();
  // One for a subagent this transcript never saw says nothing.
  t.apply({
    type: "subagent_progress",
    session: "s",
    agent: a,
    subagent: "ghost",
    usage: { tokens: 1, toolUses: 1, durationMs: 1 },
  });
  expect(shape(t.turns[0]!.items)).toEqual(["tool c1", "  subagent s1"]);
});
