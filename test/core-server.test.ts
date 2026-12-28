import { afterEach, expect, test } from "bun:test";
import { existsSync, statSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname } from "node:path";
import { buildId } from "../src/build.ts";
import { CoreError, connect } from "../src/client/connection.ts";
import { type Event, MAX_LINE, PROTOCOL } from "../src/protocol.ts";
import { USAGE } from "./support/fake.ts";
import { type FakeCore, isEvent, startFake, tempDir } from "./support/harness.ts";

let dir: ReturnType<typeof tempDir>;
let fake: FakeCore;

async function setup() {
  dir = tempDir();
  fake = await startFake(dir.path);
}

afterEach(async () => {
  await fake.core.stop();
  dir[Symbol.dispose]();
});

async function session(client: Awaited<ReturnType<FakeCore["client"]>>) {
  const { session } = await client.request({ type: "create_session", cwd: dir.path });
  await client.request({ type: "attach", session: session.id, from: 0 });
  return session.id;
}

const types = (events: Event[], from: number) => events.filter((e) => e.seq >= from).map((e) => e.type);

/** Waits for the agent to settle after the turn started at `seq`. */
const settled = (c: Awaited<ReturnType<FakeCore["client"]>>, seq: number, state = "ready") =>
  c.waitFor(isEvent("agent_state", (e) => e.seq > seq && e.state === state));

test("a turn: prompt, deltas, message, usage, over the socket", async () => {
  await setup();
  const c = await fake.client();
  expect(c.welcome).toEqual({
    type: "welcome",
    protocol: PROTOCOL,
    core: buildId(),
    user: process.env.USER ?? "unknown",
    modes: {},
    profiles: [{ id: "default", available: true }],
    local: true,
    owner: true,
    name: hostname(),
    home: homedir(),
    cwd: process.cwd(),
  });
  expect(c.build).toBe(c.welcome.core);
  expect(statSync(fake.socket).mode & 0o777).toBe(0o600);
  expect(statSync(dirname(fake.socket)).mode & 0o777).toBe(0o700);
  const id = await session(c);
  const { seq } = await c.request({ type: "prompt", session: id, text: "hello" });
  await settled(c, seq);
  expect(types(c.events(), seq)).toEqual([
    "prompt",
    "session_titled",
    "agent_state",
    "agent_model",
    "agent_mode",
    "agent_state",
    "message",
    "turn_ended",
    "agent_state",
  ]);
  expect(c.seen.filter((u) => u.type === "delta").map((u) => u.type === "delta" && u.text)).toEqual(["Hel", "lo"]);
  expect(c.events().find((e) => e.type === "turn_ended")).toMatchObject({ reason: "completed", usage: USAGE });
  expect(c.events().find((e) => e.type === "prompt")?.by).toEqual({
    kind: "user",
    name: process.env.USER ?? "unknown",
  });
  const { sessions } = await c.request({ type: "list_sessions" });
  expect(sessions).toMatchObject([{ id, cwd: dir.path, agents: [{ agent: "a1", backend: "claude", state: "ready" }] }]);
});

test("a permission asked and allowed, then asked and rejected", async () => {
  await setup();
  const c = await fake.client();
  const id = await session(c);
  await c.request({ type: "prompt", session: id, text: "write" });
  const asked = await c.waitFor(isEvent("asked", (e) => e.ask === "q1"));
  await expect(c.request({ type: "answer", session: id, ask: "q1", choice: "maybe" })).rejects.toMatchObject({
    code: "bad_request",
  });
  await c.request({ type: "answer", session: id, ask: "q1", choice: "allow" });
  await c.waitFor(isEvent("turn_ended"));
  expect(c.events().find((e) => e.type === "tool_result")).toMatchObject({ ok: true, text: "wrote hello.txt" });
  expect(c.events().find((e) => e.type === "answered")).toMatchObject({
    ask: "q1",
    choice: "allow",
    by: { kind: "user" },
  });
  expect(asked.type === "event" && asked.event.by).toEqual({ kind: "agent", agent: "a1" });

  const second = await c.request({ type: "prompt", session: id, text: "write" });
  await c.waitFor(isEvent("asked", (e) => e.ask === "q2"));
  await c.request({ type: "answer", session: id, ask: "q2", choice: "reject" });
  await c.waitFor(isEvent("turn_ended", (e) => e.seq > second.seq));
  expect(c.events().find((e) => e.type === "tool_result" && e.call === "c2")).toMatchObject({ ok: false });
  await expect(c.request({ type: "answer", session: id, ask: "q2", choice: "allow" })).rejects.toMatchObject({
    code: "unknown_ask",
  });
});

test("cancel while a question waits answers it with null and ends the turn cancelled", async () => {
  await setup();
  const c = await fake.client();
  const id = await session(c);
  const { seq } = await c.request({ type: "prompt", session: id, text: "write" });
  await c.waitFor(isEvent("asked"));
  await c.request({ type: "cancel", session: id });
  await settled(c, seq);
  expect(types(c.events(), seq)).toEqual([
    "prompt",
    "session_titled",
    "agent_state",
    "agent_model",
    "agent_mode",
    "agent_state",
    "tool_call",
    "asked",
    "cancel_requested",
    "answered",
    "turn_ended",
    "agent_state",
  ]);
  expect(c.events().find((e) => e.type === "answered")).toMatchObject({ agent: "a1", choice: null });
  expect(c.events().find((e) => e.type === "turn_ended")).toMatchObject({ reason: "cancelled" });
  await expect(c.request({ type: "cancel", session: id })).rejects.toMatchObject({ code: "no_turn" });
});

test("a turn that hangs ends when cancelled", async () => {
  await setup();
  const c = await fake.client();
  const id = await session(c);
  await c.request({ type: "prompt", session: id, text: "hang" });
  await c.waitFor((u) => u.type === "delta");
  await c.request({ type: "cancel", session: id });
  expect(await c.waitFor(isEvent("turn_ended"))).toMatchObject({ event: { reason: "cancelled" } });
});

test("a driver that dies mid-turn fails the turn and the agent, and the next prompt starts it again", async () => {
  await setup();
  const c = await fake.client();
  const id = await session(c);
  await c.request({ type: "prompt", session: id, text: "die" });
  await c.waitFor(isEvent("agent_state", (e) => e.state === "failed"));
  expect(c.events().find((e) => e.type === "turn_ended")).toMatchObject({
    reason: "failed",
    message: "fake process died",
  });
  const { seq } = await c.request({ type: "prompt", session: id, text: "hello" });
  await settled(c, seq);
  expect(types(c.events(), seq)).toEqual([
    "prompt",
    "agent_state",
    "agent_state",
    "message",
    "turn_ended",
    "agent_state",
  ]);
});

test("two clients attached to one session see the same events", async () => {
  await setup();
  const a = await fake.client();
  const b = await fake.client();
  const id = await session(a);
  await b.request({ type: "attach", session: id, from: 0 });
  await a.request({ type: "prompt", session: id, text: "hello" });
  await a.waitFor(isEvent("turn_ended"));
  await b.waitFor(isEvent("agent_state", (e) => e.state === "ready"));
  await a.waitFor(isEvent("agent_state", (e) => e.state === "ready"));
  expect(b.seen).toEqual(a.seen);
  await b.request({ type: "detach", session: id });
  await a.request({ type: "prompt", session: id, text: "hello" });
  await a.waitFor(isEvent("turn_ended", (e) => e.seq > 10));
  expect(b.seen.length).toBeLessThan(a.seen.length);
});

test("requests that name nothing real are refused", async () => {
  await setup();
  const c = await fake.client();
  await expect(c.request({ type: "attach", session: "../../etc/passwd", from: 0 })).rejects.toMatchObject({
    code: "unknown_session",
  });
  await expect(c.request({ type: "create_session", cwd: "relative" })).rejects.toMatchObject({ code: "bad_request" });
  const id = await session(c);
  await expect(c.request({ type: "prompt", session: id, agent: "a9", text: "x" })).rejects.toMatchObject({
    code: "unknown_agent",
  });
  await expect(c.request({ type: "bogus" } as never)).rejects.toMatchObject({ code: "bad_request" });
});

async function raw(socket: string) {
  let text = "";
  let closed!: () => void;
  const done = new Promise<void>((r) => (closed = r));
  const s = await Bun.connect({
    unix: socket,
    socket: {
      data: (_, d) => {
        text += d.toString();
      },
      close: () => closed(),
    },
  });
  return { s, done, text: () => text };
}

test("a client speaking another protocol is refused and closed", async () => {
  await setup();
  const r = await raw(fake.socket);
  r.s.write(`${JSON.stringify({ type: "hello", protocol: PROTOCOL + 1, client: "future" })}\n`);
  await r.done;
  expect(JSON.parse(r.text())).toMatchObject({ type: "error", code: "unsupported" });
  await expect(connect(fake.socket)).resolves.toBeDefined();
});

test("a line over MAX_LINE is answered too_large and skipped, and the connection goes on", async () => {
  await setup();
  const c = await fake.client();
  const r = await raw(fake.socket);
  r.s.write(`${JSON.stringify({ type: "hello", protocol: PROTOCOL, client: "big" })}\n`);
  const chunk = Buffer.alloc(64 * 1024, "x");
  const tail = Buffer.from(`\n${JSON.stringify({ id: 1, type: "list_sessions" })}\n`);
  const all = Buffer.concat([
    ...Array.from({ length: Math.ceil((MAX_LINE + 1) / chunk.length) + 2 }, () => chunk),
    tail,
  ]);
  for (let at = 0; at < all.length; ) {
    const n = r.s.write(all.subarray(at, at + 256 * 1024));
    if (n > 0) at += n;
    else await Bun.sleep(1);
  }
  const deadline = Date.now() + 5000;
  while (!r.text().includes('"reply"') && Date.now() < deadline) await Bun.sleep(5);
  const lines = r
    .text()
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  expect(lines.find((m) => m.type === "error")).toMatchObject({ code: "too_large" });
  expect(lines.at(-1)).toMatchObject({ type: "reply", id: 1, result: { type: "sessions" } });
  await expect(c.request({ type: "list_sessions" })).resolves.toMatchObject({ type: "sessions" });
});

test("shutdown replies, stops every agent, and removes the socket", async () => {
  await setup();
  const c = await fake.client();
  const id = await session(c);
  await c.request({ type: "prompt", session: id, text: "hang" });
  await c.waitFor((u) => u.type === "delta");
  await expect(c.request({ type: "shutdown" })).resolves.toEqual({ type: "done" });
  await fake.core.stopped;
  await c.closed;
  expect(existsSync(fake.socket)).toBe(false);
  expect(fake.factory.drivers.every((d) => d.stopped)).toBe(true);
  expect(await c.waitFor(isEvent("turn_ended"))).toMatchObject({ event: { reason: "failed", by: { kind: "core" } } });
  expect(c.events().find((e) => e.type === "message")).toMatchObject({
    text: "thinking forever",
    by: { kind: "agent" },
  });
  await expect(connect(fake.socket)).rejects.toBeDefined();
});

test("errors carry their code to the client", async () => {
  await setup();
  const c = await fake.client();
  const error = await c.request({ type: "detach", session: "nope" }).catch((e) => e);
  expect(error).toBeInstanceOf(CoreError);
});
