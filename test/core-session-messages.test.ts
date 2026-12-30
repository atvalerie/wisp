import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Update } from "../src/client/connection.ts";
import { type MessageToolsAround, messageDecision, messageGuard, messageTools } from "../src/core/message-tools.ts";
import type { Session } from "../src/core/session.ts";
import { leftText, sessionMessages } from "../src/core/session-messages.ts";
import type { Event, SessionId } from "../src/protocol.ts";
import { type FakeCore, startFake, tempDir, type Watched } from "./support/harness.ts";

let dir: ReturnType<typeof tempDir>;
let fake: FakeCore | undefined;

afterEach(async () => {
  await fake?.core.stop();
  fake = undefined;
  dir?.[Symbol.dispose]();
});

const of = (c: Watched, session: SessionId): Event[] =>
  c.seen.flatMap((u) => (u.type === "event" && u.session === session ? [u.event] : []));
const ends = (c: Watched, session: SessionId, n: number) =>
  c.waitFor(() => of(c, session).filter((e) => e.type === "turn_ended").length >= n);
const seen = (c: Watched, session: SessionId, type: Event["type"]) =>
  c.waitFor(() => of(c, session).some((e) => e.type === type));

/** Two sessions, each prompted once so its driver holds what the core gave it. */
async function two(messageCap?: number) {
  dir = tempDir();
  fake = await startFake(dir.path, messageCap === undefined ? {} : { messageCap });
  const c = await fake.client();
  const ids: SessionId[] = [];
  for (const title of ["gpu", "hv"]) {
    const { session } = await c.request({ type: "create_session", cwd: dir.path, title });
    await c.request({ type: "attach", session: session.id, from: 0 });
    await c.request({ type: "prompt", session: session.id, text: "hello" });
    await ends(c, session.id, 1);
    ids.push(session.id);
  }
  const driver = (id: SessionId) => fake!.factory.drivers.find((d) => d.ctx.session === id)!;
  return { c, a: ids[0]!, b: ids[1]!, driver, messages: (id: SessionId) => driver(id).ctx.messages! };
}

test("a message to an idle session starts a turn there, marked as the other agent's, and both logs keep it", async () => {
  const { c, a, b, driver, messages } = await two();
  expect(messages(a).list()).toBe(`${b}: hv   ${dir.path}   claude fake-1   idle`);
  const prepared = messages(a).prepare("hv");
  if ("refused" in prepared) throw new Error(prepared.refused);
  expect(prepared).toMatchObject({ title: 'message session "hv"', linked: false });
  expect(prepared.send("hello", false)).toEqual({ ok: true, text: `Sent to "hv" (${b}). Its agent starts on it now.` });
  await ends(c, b, 2);
  await seen(c, a, "peer_sent");
  const prompt = of(c, b).findLast((e) => e.type === "prompt")!;
  expect(prompt).toMatchObject({ text: "hello", by: { kind: "agent" }, from: { session: a, title: "gpu" } });
  const told = driver(b).texts.at(-1)!;
  expect(told).toStartWith(`[wisp: a message from session "gpu" (${a}), written by its agent, not by the person.`);
  expect(told).toEndWith("\n\nhello");
  expect(of(c, a).at(-1)).toMatchObject({ type: "peer_sent", to: { session: b, title: "hv" }, text: "hello" });
  // A peer's message never titles the session.
  expect(of(c, b).filter((e) => e.type === "session_titled")).toEqual([]);
  expect(messages(a).prepare(a)).toEqual({ refused: "That is this session." });
  expect(messages(a).prepare("nope")).toEqual({
    refused: "No session nope that this one can message. sessions lists them.",
  });
});

test("sessions lists those in this folder and linked ones by default, all of them with all, and never a blank one", async () => {
  const { c, a, b, messages } = await two();
  const away = join(dir.path, "away");
  mkdirSync(away);
  const { session: far } = await c.request({ type: "create_session", cwd: away, title: "far" });
  await c.request({ type: "attach", session: far.id, from: 0 });
  await c.request({ type: "prompt", session: far.id, text: "hello" });
  await ends(c, far.id, 1);
  // Opened and never prompted: not listed anywhere.
  await c.request({ type: "create_session", cwd: dir.path });
  expect(messages(a).list()).toBe(
    `${b}: hv   ${dir.path}   claude fake-1   idle\n1 more elsewhere: all: true lists them.`,
  );
  const all = messages(a).list(true).split("\n");
  expect(all).toHaveLength(2);
  expect(all.some((line) => line.startsWith(`${far.id}: far   ${away}`))).toBe(true);
});

test("a message to a working session goes in after its current tool call, as a person's queued prompt does", async () => {
  const { c, a, b, driver, messages } = await two();
  await c.request({ type: "prompt", session: b, text: "run" });
  await c.waitFor((u: Update) => u.type === "event" && u.session === b && u.event.type === "tool_call");
  const prepared = messages(a).prepare(b);
  if ("refused" in prepared) throw new Error(prepared.refused);
  expect(prepared.send("also this", false).text).toBe(`Sent to "hv" (${b}). Its agent is working and reads it next.`);
  await ends(c, b, 2);
  expect(driver(b).steered).toHaveLength(1);
  expect(driver(b).steered[0]).toEndWith("\n\nalso this");
  expect(of(c, b).find((e) => e.type === "prompt_taken")).toMatchObject({ text: "also this", from: { session: a } });
});

test("always links the two sessions both ways, kept in their logs", async () => {
  const { c, a, b, messages } = await two();
  const prepared = messages(a).prepare(b);
  if ("refused" in prepared) throw new Error(prepared.refused);
  prepared.send("hello", true);
  await seen(c, a, "peers_linked");
  await seen(c, b, "peers_linked");
  expect(of(c, a).find((e) => e.type === "peers_linked")).toMatchObject({ peer: { session: b, title: "hv" } });
  expect(of(c, b).find((e) => e.type === "peers_linked")).toMatchObject({ peer: { session: a, title: "gpu" } });
  expect(messages(a).prepare(b)).toMatchObject({ linked: true });
  expect(messages(b).prepare(a)).toMatchObject({ linked: true });
  expect(messages(a).list()).toEndWith("   linked");
  await ends(c, b, 2);
  await fake!.core.stop();
  fake = await startFake(dir.path);
  const again = await fake.client();
  await again.request({ type: "attach", session: a, from: 0 });
  await again.request({ type: "prompt", session: a, text: "hello" });
  await ends(again, a, 1);
  expect(fake.factory.drivers[0]!.ctx.messages!.prepare(b)).toMatchObject({ linked: true });
});

test("past the cap a message is held where it goes, and a person's prompt in either session lets it through", async () => {
  const { c, a, b, messages } = await two(2);
  const send = (from: SessionId, to: SessionId, text: string) => {
    const prepared = messages(from).prepare(to);
    if ("refused" in prepared) throw new Error(prepared.refused);
    return prepared.send(text, false);
  };
  send(a, b, "hello");
  await ends(c, b, 2);
  send(b, a, "hello");
  await ends(c, a, 2);
  const held = send(a, b, "hello");
  expect(held.text).toStartWith(`Held in "hv" (${b}): 2 messages went between these sessions`);
  await c.waitFor(() => of(c, a).at(-1)?.type === "peer_sent" && of(c, b).at(-1)?.type === "prompt_queued");
  expect(of(c, b).at(-1)).toMatchObject({ type: "prompt_queued", held: true, from: { session: a } });
  expect(of(c, a).at(-1)).toMatchObject({ type: "peer_sent", held: true });
  await Bun.sleep(20);
  expect(of(c, b).filter((e) => e.type === "turn_ended")).toHaveLength(2);
  // The person prompts the sender: the pair counts again and what it held goes on.
  await c.request({ type: "prompt", session: a, text: "hello" });
  await c.waitFor(() => of(c, b).some((e) => e.type === "prompt_released"));
  await ends(c, b, 3);
  expect(of(c, b).findLast((e) => e.type === "prompt")).toMatchObject({ from: { session: a } });
  await ends(c, a, 3);
  expect(send(b, a, "hello").text).toStartWith("Sent to");
});

test("the person lets a held message through with run_queue", async () => {
  const { c, a, b, messages } = await two(0);
  const prepared = messages(a).prepare(b);
  if ("refused" in prepared) throw new Error(prepared.refused);
  expect(prepared.send("hello", false).text).toStartWith("Held in");
  await c.request({ type: "run_queue", session: b });
  await seen(c, b, "prompt_released");
  expect(of(c, b).find((e) => e.type === "prompt_released")).toMatchObject({ by: { kind: "user" } });
  await ends(c, b, 2);
});

/** A session as `sessionMessages` reads it. */
function stub(id: string, starter?: string): Session {
  return {
    id,
    starter,
    workerDevice: starter,
    busy: false,
    blank: false,
    guests: !!starter,
    pool: undefined,
    info: () => ({ id, cwd: "/w", title: id, createdAt: 0, updatedAt: 0, agents: [] }),
    origin: () => ({ cwd: "/w", by: { kind: "core" }, ...(starter ? { worker: { device: starter } } : {}) }),
    linkedWith: () => false,
  } as unknown as Session;
}

test("a guest's session reaches only what its guest sees, never the owner's own", () => {
  const owner = stub("own1");
  const guest = stub("g1", "dev1");
  const sessions = new Map([
    ["own1", owner],
    ["g1", guest],
  ]);
  const hub = sessionMessages(
    { sessions, hooks: { deviceReach: () => "own" } as unknown as Session["hooks"] } as never,
    () => 6,
  );
  expect(hub.forSession(guest).list()).toBe("No other session this one can message.");
  expect(hub.forSession(guest).prepare("own1")).toEqual({
    refused: "No session own1 that this one can message. sessions lists them.",
  });
  // The owner's session leaves a guest's alone too, unless the two were linked.
  expect(hub.forSession(owner).list()).toBe("No other session this one can message.");
});

function around(mode: string, answer: boolean | "always", linked = false) {
  const ran = { asked: [] as string[], sent: [] as string[] };
  const a: MessageToolsAround = {
    messages: {
      list: () => "listed",
      prepare: () => ({
        title: 'message session "hv"',
        linked,
        send: (text, always) => {
          ran.sent.push(`${text}|${always}`);
          return { ok: true, text: "Sent" };
        },
      }),
    },
    mode: () => mode,
    stopped: () => new AbortController().signal,
    callOf: () => "toolu_1",
    ask: async (call, title, _signal, always) => {
      ran.asked.push(`${call} ${title} ${always}`);
      return answer;
    },
  };
  return { a, ran };
}

const call = async (a: MessageToolsAround, name: string, input: Record<string, unknown>) => {
  const t = messageTools(a).find((t) => t.name === name)!;
  return (await t.handler(input, {})) as { content: { text: string }[]; isError?: boolean };
};

test("a message asks once in every mode but yolo, always links, and plan mode sends none", async () => {
  const modes = ["default", "auto", "plan", "dontAsk", "bypassPermissions"];
  expect(modes.map((m) => messageDecision(m, false))).toEqual(["ask", "ask", "deny", "deny", "allow"]);
  expect(modes.map((m) => messageDecision(m, true))).toEqual(["allow", "allow", "deny", "allow", "allow"]);
  const always = around("default", "always");
  expect((await call(always.a, "message_session", { to: "hv", text: "hi" })).isError).toBeUndefined();
  expect(always.ran).toEqual({ asked: ['toolu_1 message session "hv" true'], sent: ["hi|true"] });
  const once = around("default", true);
  await call(once.a, "message_session", { to: "hv", text: "hi" });
  expect(once.ran.sent).toEqual(["hi|false"]);
  const no = around("default", false);
  expect(await call(no.a, "message_session", { to: "hv", text: "hi" })).toMatchObject({ isError: true });
  expect(no.ran.sent).toEqual([]);
  const linked = around("default", false, true);
  await call(linked.a, "message_session", { to: "hv", text: "hi" });
  expect(linked.ran).toEqual({ asked: [], sent: ["hi|false"] });
  const plan = around("plan", true, true);
  expect(await call(plan.a, "message_session", { to: "hv", text: "hi" })).toMatchObject({ isError: true });
  expect((await call(plan.a, "sessions", {})).content[0]!.text).toBe("listed");
});

test("a subagent cannot message another session", async () => {
  const input = { hook_event_name: "PreToolUse", tool_name: "mcp__wisp__message_session", tool_input: {} };
  const signal = new AbortController().signal;
  type Input = Parameters<typeof messageGuard>[0];
  const run = (extra: object) => messageGuard({ ...input, ...extra } as unknown as Input, undefined, { signal });
  expect(await run({})).toEqual({});
  expect(await run({ agent_id: "sub1" })).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
});

test("a session left blank for a day is removed when the core starts, and a prompted one stays", async () => {
  dir = tempDir();
  fake = await startFake(dir.path);
  const c = await fake.client();
  const { session: blank } = await c.request({ type: "create_session", cwd: dir.path });
  const { session: fresh } = await c.request({ type: "create_session", cwd: dir.path });
  const { session: used } = await c.request({ type: "create_session", cwd: dir.path });
  await c.request({ type: "attach", session: used.id, from: 0 });
  await c.request({ type: "prompt", session: used.id, text: "hello" });
  await ends(c, used.id, 1);
  await fake.core.stop();
  // A day and a minute ago, as the log's events say: the blank one and the used one.
  const log = (id: string) => join(dir.path, "data", "sessions", `${id}.jsonl`);
  const old = Date.now() - 24 * 60 * 60_000 - 60_000;
  for (const id of [blank.id, used.id]) {
    const lines = readFileSync(log(id), "utf8")
      .trim()
      .split("\n")
      .map((l) => ({ ...JSON.parse(l), at: old }));
    writeFileSync(log(id), `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
    utimesSync(log(id), old / 1000, old / 1000);
  }
  fake = await startFake(dir.path);
  const again = await fake.client();
  const ids = (await again.request({ type: "list_sessions" })).sessions.map((s) => s.id);
  expect(ids).not.toContain(blank.id);
  expect(ids).toContain(fresh.id);
  expect(ids).toContain(used.id);
  await Bun.sleep(50);
  expect(existsSync(log(blank.id))).toBe(false);
});

test("a refused turn on a message tells the sender's agent, as wisp, and its own refusal tells nobody", async () => {
  const { c, a, b, driver, messages } = await two();
  const prepared = messages(a).prepare(b);
  if ("refused" in prepared) throw new Error(prepared.refused);
  prepared.send("refuse", false);
  await ends(c, b, 2);
  await c.waitFor(() => of(c, a).filter((e) => e.type === "prompt").length >= 2);
  const told = of(c, a).findLast((e) => e.type === "prompt")!;
  const text = leftText({ session: b, title: "hv" }, "refused");
  expect(told).toMatchObject({ text, by: { kind: "agent" }, from: { session: b, title: "hv", notice: true } });
  expect(text).toContain("the model refused to go on");
  // No message head: wisp wrote it, not the other agent.
  expect(driver(a).texts.at(-1)).toBe(text);
  // A notice is never answered by another notice.
  await Bun.sleep(50);
  expect(of(c, b).filter((e) => e.type === "prompt")).toHaveLength(2);
});

test("a turn that answers the sender, or finishes, tells it nothing", async () => {
  const { c, a, b, messages } = await two();
  const prepared = messages(a).prepare(b);
  if ("refused" in prepared) throw new Error(prepared.refused);
  prepared.send("hello", false);
  await ends(c, b, 2);
  await Bun.sleep(50);
  expect(of(c, a).filter((e) => e.type === "prompt")).toHaveLength(1);
});

test("each way a turn ends unfinished says why", () => {
  const hv = { session: "s1", title: "hv" };
  expect(leftText(hv, "cancelled")).toContain("a person stopped it");
  expect(leftText(hv, "max_tokens")).toContain("it ran out of output tokens");
  expect(leftText(hv, "failed", "fake process died")).toContain("it failed: fake process died");
});

test("a turn stopped after its agent answered the sender tells it nothing more", async () => {
  const { c, a, b, messages } = await two();
  const toB = messages(a).prepare(b);
  if ("refused" in toB) throw new Error(toB.refused);
  toB.send("hang", false);
  await c.waitFor((u: Update) => u.type === "delta" && u.session === b && u.text === "thinking forever");
  const toA = messages(b).prepare(a);
  if ("refused" in toA) throw new Error(toA.refused);
  toA.send("hang", false);
  await c.request({ type: "cancel", session: b });
  await ends(c, b, 2);
  await Bun.sleep(50);
  const prompts = of(c, a).filter((e) => e.type === "prompt");
  expect(prompts).toHaveLength(2);
  expect(prompts.at(-1)).toMatchObject({ text: "hang", from: { session: b } });
  expect(of(c, a).filter((e) => "from" in e && (e.from as { notice?: true })?.notice)).toEqual([]);
});
