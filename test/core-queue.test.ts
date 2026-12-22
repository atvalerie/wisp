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
  fake = await startFake(dir.path);
  return fake.client();
}

async function created(c: Watched): Promise<string> {
  const { session } = await c.request({ type: "create_session", cwd: dir.path });
  await c.request({ type: "attach", session: session.id, from: 0 });
  return session.id;
}

const prompts = (events: Event[]) => events.flatMap((e) => (e.type === "prompt" ? [e.text] : []));
const ended = (c: Watched, n: number) => c.waitFor(() => c.events().filter((e) => e.type === "turn_ended").length >= n);
const askOf = (u: Awaited<ReturnType<Watched["waitFor"]>>) =>
  u.type === "event" && u.event.type === "asked" ? u.event.ask : "";

function fold(events: Event[]): Transcript {
  const view = new Transcript();
  for (const event of events) view.apply({ type: "event", session: "s", event });
  return view;
}

test("a prompt during a turn is queued, even while a question waits, and starts by itself when the turn completes", async () => {
  dir = tempDir();
  const c = await setup();
  const id = await created(c);
  await c.request({ type: "prompt", session: id, text: "write" });
  const asked = await c.waitFor(isEvent("asked"));
  const reply = await c.request({ type: "prompt", session: id, text: "hello" });
  expect(reply).toMatchObject({ type: "queued", queued: expect.any(String) });
  const queued = reply.type === "queued" ? reply.queued : "";
  expect(await c.waitFor(isEvent("prompt_queued"))).toMatchObject({
    event: { by: { kind: "user" }, queued, text: "hello" },
  });
  expect((await c.request({ type: "list_sessions" })).sessions[0]!.agents[0]!.queued).toBe(1);
  expect(fold(c.events()).agents.a1!.queue).toEqual([{ queued, seq: expect.any(Number), text: "hello" }]);

  await c.request({ type: "answer", session: id, ask: askOf(asked), choice: "allow" });
  await ended(c, 2);
  expect(
    c
      .events()
      .filter((e) => e.type === "prompt")
      .at(-1),
  ).toMatchObject({ text: "hello", queued, by: { kind: "user" } });
  expect(prompts(c.events())).toEqual(["write", "hello"]);
  const view = fold(c.events());
  expect(view.agents.a1!.queue).toEqual([]);
  expect(view.turns.map((t) => t.ended?.reason)).toEqual(["completed", "completed"]);
  expect((await c.request({ type: "list_sessions" })).sessions[0]!.agents[0]!.queued).toBeUndefined();
});

test("a queued prompt can be taken back before it runs, and only the rest run, in order", async () => {
  dir = tempDir();
  const c = await setup();
  const id = await created(c);
  await c.request({ type: "prompt", session: id, text: "write" });
  const asked = await c.waitFor(isEvent("asked"));
  const first = await c.request({ type: "prompt", session: id, text: "count 1" });
  await c.request({ type: "prompt", session: id, text: "count 2" });
  await c.request({ type: "prompt", session: id, text: "hello" });
  await c.request({ type: "unqueue", session: id, queued: first.type === "queued" ? first.queued : "" });
  expect(await c.waitFor(isEvent("prompt_unqueued"))).toMatchObject({ event: { by: { kind: "user" } } });
  await expect(c.request({ type: "unqueue", session: id, queued: "nope" })).rejects.toMatchObject({
    code: "bad_request",
  });
  await c.request({ type: "answer", session: id, ask: askOf(asked), choice: "allow" });
  await ended(c, 3);
  expect(prompts(c.events())).toEqual(["write", "count 2", "hello"]);
});

test("cancelling holds the queue. run_queue releases it, and so does the next prompt once it completes", async () => {
  dir = tempDir();
  const c = await setup();
  const id = await created(c);
  await c.request({ type: "prompt", session: id, text: "hang" });
  await c.waitFor((u) => u.type === "delta");
  await c.request({ type: "prompt", session: id, text: "count 1" });
  await c.request({ type: "cancel", session: id });
  await ended(c, 1);
  await Bun.sleep(20);
  expect(prompts(c.events())).toEqual(["hang"]);

  const now = await c.request({ type: "prompt", session: id, text: "hello" });
  expect(now.type).toBe("prompted");
  await ended(c, 3);
  expect(prompts(c.events())).toEqual(["hang", "hello", "count 1"]);

  const deltas = c.seen.filter((u) => u.type === "delta").length;
  await c.request({ type: "prompt", session: id, text: "hang" });
  await c.waitFor(() => c.seen.filter((u) => u.type === "delta").length > deltas);
  await c.request({ type: "prompt", session: id, text: "count 2" });
  await c.request({ type: "cancel", session: id });
  await ended(c, 4);
  await Bun.sleep(20);
  expect(prompts(c.events())).toEqual(["hang", "hello", "count 1", "hang"]);
  await c.request({ type: "run_queue", session: id });
  await ended(c, 5);
  expect(prompts(c.events())).toEqual(["hang", "hello", "count 1", "hang", "count 2"]);
});

test("the queue is in the log: it survives a core restart and waits there to be released", async () => {
  dir = tempDir();
  let c = await setup();
  const id = await created(c);
  await c.request({ type: "prompt", session: id, text: "hang" });
  await c.waitFor((u) => u.type === "delta");
  await c.request({ type: "prompt", session: id, text: "hello" });
  c.close();
  await fake!.core.stop();
  c = await setup();
  expect((await c.request({ type: "list_sessions" })).sessions[0]!.agents[0]).toMatchObject({
    state: "idle",
    queued: 1,
  });
  await c.request({ type: "attach", session: id, from: 0 });
  await c.request({ type: "run_queue", session: id });
  await c.waitFor(isEvent("turn_ended", (e) => e.reason === "completed"));
  expect(prompts(c.events())).toEqual(["hang", "hello"]);
});
