import { afterEach, expect, test } from "bun:test";
import { Transcript } from "../src/client/transcript.ts";
import type { Event } from "../src/protocol.ts";
import { type FakeCore, isEvent, startFake, tempDir, type Watched } from "./support/harness.ts";

let dir: ReturnType<typeof tempDir>;
let fake: FakeCore | undefined;

afterEach(async () => {
  await fake?.core.stop();
  fake = undefined;
  dir[Symbol.dispose]();
});

async function setup() {
  dir = tempDir();
  fake = await startFake(dir.path);
  const c = await fake.client();
  const { session } = await c.request({ type: "create_session", cwd: dir.path });
  await c.request({ type: "attach", session: session.id, from: 0 });
  return { c, id: session.id };
}

const ended = (c: Watched, n: number) => c.waitFor(() => c.events().filter((e) => e.type === "turn_ended").length >= n);
const prompts = (events: Event[]) => events.flatMap((e) => (e.type === "prompt" ? [e.text] : []));

function fold(events: Event[]): Transcript {
  const view = new Transcript();
  for (const event of events) view.apply({ type: "event", session: "s", event });
  return view;
}

test("a prompt sent while a tool call runs goes into the running turn and shows where the agent took it", async () => {
  const { c, id } = await setup();
  await c.request({ type: "prompt", session: id, text: "run" });
  await c.waitFor(isEvent("tool_call"));
  const reply = await c.request({ type: "prompt", session: id, text: "also tests" });
  expect(reply.type).toBe("queued");
  const queued = reply.type === "queued" ? reply.queued : "";
  await ended(c, 1);

  expect(fake!.factory.drivers[0]!.steered).toEqual(["also tests"]);
  expect(prompts(c.events())).toEqual(["run"]);
  const taken = c.events().find((e) => e.type === "prompt_taken");
  expect(taken).toMatchObject({ queued, text: "also tests", by: { kind: "user" } });
  const order = c.events().map((e) => e.type);
  expect(order.indexOf("tool_result")).toBeLessThan(order.indexOf("prompt_taken"));
  expect(order.indexOf("prompt_taken")).toBeLessThan(order.lastIndexOf("message"));

  const view = fold(c.events());
  expect(view.turns).toHaveLength(1);
  expect(view.turns[0]!.items.map((i) => i.kind)).toEqual(["tool", "prompt", "message"]);
  expect(view.turns[0]!.items[1]).toMatchObject({ kind: "prompt", text: "also tests" });
  expect(view.agents.a1!.queue).toEqual([]);
  expect((await c.request({ type: "list_sessions" })).sessions[0]!.agents[0]!.queued).toBeUndefined();
  await Bun.sleep(20);
  expect(prompts(c.events())).toEqual(["run"]);
});

test("a prompt sent while no tool call runs still waits for the turn to end", async () => {
  const { c, id } = await setup();
  await c.request({ type: "prompt", session: id, text: "hang" });
  await c.waitFor((u) => u.type === "delta");
  await c.request({ type: "prompt", session: id, text: "hello" });
  expect(fake!.factory.drivers[0]!.steered).toEqual([]);
  expect(c.events().some((e) => e.type === "prompt_taken")).toBe(false);
});

test("a prompt given to the turn can be taken back until the agent takes it", async () => {
  const { c, id } = await setup();
  await c.request({ type: "prompt", session: id, text: "run hold" });
  await c.waitFor(isEvent("tool_call"));
  const reply = await c.request({ type: "prompt", session: id, text: "never mind" });
  expect(fake!.factory.drivers[0]!.steered).toEqual(["never mind"]);
  await c.request({ type: "unqueue", session: id, queued: reply.type === "queued" ? reply.queued : "" });
  expect(await c.waitFor(isEvent("prompt_unqueued"))).toMatchObject({ event: { by: { kind: "user" } } });
  await c.request({ type: "cancel", session: id });
  await ended(c, 1);
  await Bun.sleep(20);
  expect(prompts(c.events())).toEqual(["run hold"]);
  expect(fold(c.events()).agents.a1!.queue).toEqual([]);
});

test("a cancel gives back what the turn was given and did not take: the queue holds it as before", async () => {
  const { c, id } = await setup();
  await c.request({ type: "prompt", session: id, text: "run hold" });
  await c.waitFor(isEvent("tool_call"));
  await c.request({ type: "prompt", session: id, text: "hello" });
  await c.request({ type: "cancel", session: id });
  await ended(c, 1);
  await Bun.sleep(20);
  expect(prompts(c.events())).toEqual(["run hold"]);
  expect(fold(c.events()).agents.a1!.queue.map((p) => p.text)).toEqual(["hello"]);
  await c.request({ type: "run_queue", session: id });
  await ended(c, 2);
  expect(prompts(c.events())).toEqual(["run hold", "hello"]);
});

test("a command sent during a turn is not given to it, and holds back what came after it", async () => {
  const { c, id } = await setup();
  await c.request({ type: "prompt", session: id, text: "run hold" });
  await c.waitFor(isEvent("tool_call"));
  await c.request({ type: "prompt", session: id, text: "/compact" });
  await c.request({ type: "prompt", session: id, text: "hello" });
  expect(fake!.factory.drivers[0]!.steered).toEqual([]);
});
