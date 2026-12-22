import { afterEach, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk";
import { Transcript } from "../src/client/transcript.ts";
import { claudeDriver } from "../src/core/claude.ts";
import type { AgentChoice, Driver, DriverContext } from "../src/core/driver.ts";
import { addressed, missed } from "../src/core/shared-session.ts";
import type { Event } from "../src/protocol.ts";
import { until } from "./support/codex.ts";
import { fakeDriver } from "./support/fake.ts";
import { type FakeCore, isEvent, startFake, tempDir, type Watched } from "./support/harness.ts";

process.env.WISP_SYSTEMD = "off";

let dir: ReturnType<typeof tempDir>;
let fake: FakeCore | undefined;
afterEach(async () => {
  await fake?.core.stop();
  fake = undefined;
  dir[Symbol.dispose]();
});

type Made = { backend: string; ctx: DriverContext; told: string[]; configured: AgentChoice[] };

/** The scripted driver. It keeps all it is told and plays the script of the last line. */
function scripted(ctx: DriverContext, made: Made): Driver {
  const driver = fakeDriver(ctx);
  const { configure, prompt } = driver;
  driver.configure = ({ mode, ...rest }) => {
    made.configured.push({ ...rest, ...(mode === undefined ? {} : { mode }) });
    return configure(rest).then((applied) => ({ ...applied, ...(mode === undefined ? {} : { mode }) }));
  };
  driver.prompt = (text, images) => {
    made.told.push(text);
    const script = text.split("\n").at(-1)!;
    if (script !== "signed out") return prompt(script, images);
    ctx.emit({ type: "message", id: crypto.randomUUID(), text: "Not signed in", plain: true });
    ctx.emit({ type: "turn_ended", reason: "failed", message: "not signed in" });
  };
  return driver;
}

async function start(made: Made[], codex = true) {
  const codexDir = join(dir.path, "codex");
  mkdirSync(codexDir, { recursive: true });
  fake = await startFake(join(dir.path, "core"), {
    profiles: codex ? [{ id: "gpt", agent: "codex", dir: codexDir }] : [],
    defaults: { profile: "default", model: "fake-2", mode: "acceptEdits" },
    makeDriver: (backend, ctx) => {
      const one: Made = { backend, ctx, told: [], configured: [] };
      made.push(one);
      return scripted(ctx, one);
    },
  });
  return fake.client();
}

/** A session on Claude, in a core that has an account of each agent. */
async function setup(codex = true) {
  dir = tempDir();
  const made: Made[] = [];
  const c = await start(made, codex);
  const { session } = await c.request({ type: "create_session", cwd: dir.path });
  await c.request({ type: "attach", session: session.id, from: 0 });
  await c.waitFor(isEvent("agent_added"));
  const say = async (text: string) => {
    const ended = of(c, "turn_ended").length;
    const reply = await c.request({ type: "prompt", session: session.id, text });
    await until(() => of(c, "turn_ended").length > ended);
    return reply;
  };
  return { c, session: session.id, made, say };
}

const of = (c: Watched, type: string) => c.events().filter((e) => e.type === type) as any[];

test("a session starts with one agent, and @codex brings the other in with what it missed", async () => {
  const { c, session, made, say } = await setup();
  await say("hello");
  expect(made.map((m) => m.backend)).toEqual(["claude"]);
  expect(made[0]!.told).toEqual(["hello"]);
  await say("@codex count 1");
  expect(made.map((m) => m.backend)).toEqual(["claude", "codex"]);
  const told = made[1]!.told[0]!;
  expect(told).toContain("The person, to Claude: hello\n\nClaude: Hello");
  expect(told).toEndWith("\n\ncount 1");
  // The mode goes along, and a model is Claude's own.
  expect(made[1]!.ctx.chosen).toEqual({ profile: "gpt", mode: "acceptEdits" });
  // The log keeps the prompt as it was typed.
  expect(of(c, "prompt").at(-1)).toMatchObject({ agent: "a2", text: "@codex count 1" });
  // With no name the next one goes to the same agent, which has missed nothing.
  await say("hello");
  expect(made[1]!.told[1]).toBe("hello");
  const { sessions } = await c.request({ type: "list_sessions" });
  expect(sessions[0]!.agents.map((a) => a.backend)).toEqual(["codex", "claude"]);
  // Back to Claude: the same process, with only what came since.
  await say("@claude, hello");
  expect(made).toHaveLength(2);
  const back = made[0]!.told[1]!;
  expect(back).toContain("The person, to Codex: count 1\n\nCodex: 0\n\nThe person, to Codex: hello\n\nCodex: Hello");
  expect(back).not.toContain("to Claude: hello");
  expect((await c.request({ type: "configure_agent", session, model: "fake-1" })).type).toBe("done");
  await c.waitFor(isEvent("agent_model", (e) => e.agent === "a1" && e.model === "fake-1"));
});

test("picking the other agent's account has the same effect", async () => {
  const { c, session, made, say } = await setup();
  await say("hello");
  await c.request({ type: "configure_agent", session, profile: "gpt" });
  await until(() => of(c, "agent_addressed")[0]);
  await say("hello");
  expect(made[1]!.backend).toBe("codex");
  expect(made[1]!.told[0]).toContain("Claude: Hello");
  await c.request({ type: "configure_agent", session, profile: "default" });
  await say("hello");
  expect(made[0]!.told).toHaveLength(2);
  expect(of(c, "agent_added")).toHaveLength(2);
});

test("one agent works at a time, and prompts for either wait in the order they came", async () => {
  const { c, session, made, say } = await setup();
  await c.request({ type: "prompt", session, text: "write" });
  const asked = (await c.waitFor(isEvent("asked"))) as any;
  expect((await c.request({ type: "prompt", session, text: "@codex hello" })).type).toBe("queued");
  expect((await c.request({ type: "prompt", session, text: "@claude hello" })).type).toBe("queued");
  expect(made).toHaveLength(1);
  await c.request({ type: "answer", session, ask: asked.event.ask, choice: "allow" });
  await until(() => of(c, "turn_ended").length === 3);
  expect(of(c, "prompt").map((e) => e.agent)).toEqual(["a1", "a2", "a1"]);
  // What was said while it waited is in what it gets.
  expect(made[1]!.told[0]).toContain("Claude: Done.");
  expect(made[0]!.told[1]).toContain("Codex: Hello");
  // A cancel that names nobody stops whoever works.
  await c.request({ type: "prompt", session, text: "hang" });
  await c.waitFor(isEvent("agent_state", (e) => e.state === "working" && e.seq > of(c, "prompt").at(-1).seq));
  await c.request({ type: "configure_agent", session, profile: "gpt" });
  await c.request({ type: "cancel", session });
  await until(() => of(c, "turn_ended").at(-1).reason === "cancelled");
  expect(of(c, "turn_ended").at(-1).agent).toBe("a1");
  await say("hello");
});

test("a mode changed during the other's turns reaches a process that already runs", async () => {
  const { c, session, made, say } = await setup();
  await say("hello");
  await say("@codex hello");
  await c.request({ type: "configure_agent", session, mode: "plan" });
  await say("@claude hello");
  expect(made[0]!.configured).toEqual([{ mode: "plan", folders: [] }]);
  expect(of(c, "agent_mode").at(-1)).toMatchObject({ agent: "a1", mode: "plan", by: { kind: "core" } });
});

test("a command goes as typed, and what was missed waits for the next prompt that can carry it", async () => {
  const { made, say } = await setup();
  await say("hello");
  await say("@codex signed out");
  expect(made[1]!.told[0]).toContain("Claude: Hello");
  // Never answered by the model, so it is told again.
  await say("/compact\ncompact");
  expect(made[1]!.told[1]).toBe("/compact\ncompact");
  await say("hello");
  expect(made[1]!.told[2]).toContain("Claude: Hello");
  await say("hello");
  expect(made[1]!.told[3]).toBe("hello");
  // A conversation that is lost takes what it heard with it.
  made[1]!.ctx.emit({ type: "fresh", reason: "gone" });
  await say("hello");
  expect(made[1]!.told[4]).toContain("Claude: Hello");
});

test("a core that starts again knows who prompts go to, what each heard and both conversations", async () => {
  const { c, session, made, say } = await setup();
  await say("hello");
  await say("@codex hello");
  // Claude's process names its conversation again after Codex named its own.
  made[0]!.ctx.remember("later");
  await fake!.core.stop();
  c.close();
  made.length = 0;
  const again = await start(made);
  await again.request({ type: "attach", session, from: 0 });
  await again.request({ type: "prompt", session, text: "hello" });
  await until(() => made[0]?.told.length);
  expect(made[0]).toMatchObject({ backend: "codex", told: ["hello"], ctx: { resume: `fake-${session}` } });
  await until(() => of(again, "turn_ended").length === 3);
  await again.request({ type: "prompt", session, text: "@claude hello" });
  await until(() => made[1]?.told.length);
  expect(made[1]!.ctx.resume).toBe("later");
  expect(made[1]!.told[0]).toContain("Codex: Hello");
  await until(() => of(again, "turn_ended").length === 4);
});

test("a name is only a word when no account runs that agent, and alone it asks for more", async () => {
  const { c, made, say } = await setup(false);
  await say("@codex\nhello");
  expect(made).toHaveLength(1);
  expect(made[0]!.told).toEqual(["@codex\nhello"]);
  expect(of(c, "agent_addressed")).toHaveLength(0);
  await fake!.core.stop();
  dir[Symbol.dispose]();
  const two = await setup();
  await expect(two.c.request({ type: "prompt", session: two.session, text: "@codex " })).rejects.toMatchObject({
    message: "say what Codex should do",
  });
  expect(of(two.c, "agent_added")).toHaveLength(1);
});

test("the client knows the agent prompts go to, and names a turn's agent once two have had one", async () => {
  const { c, session, say } = await setup();
  await say("hello");
  const read = () => {
    const t = new Transcript();
    for (const event of c.events()) t.apply({ type: "event", session, event });
    return t;
  };
  expect(read().speaker(read().turns[0]!)).toBeUndefined();
  await say("@codex hello");
  const t = read();
  expect(t.agent?.backend).toBe("codex");
  expect(t.turns.map((turn) => t.speaker(turn))).toEqual(["Claude", "Codex"]);
});

test("a prompt's first word names an agent, and nothing else does", () => {
  expect(addressed("@Codex: fix it")).toEqual({ backend: "codex", rest: "fix it" });
  expect(addressed("@codex\nfix it")).toEqual({ backend: "codex", rest: "fix it" });
  for (const text of ["ask @codex", "@codex/a.ts", "@codex.md", "codex fix", "@gemini hi"]) {
    expect(addressed(text)).toBeUndefined();
  }
});

test("what was missed leaves out tool output and subagents, sums the files and keeps the newest", () => {
  const list: object[] = [
    { type: "agent_added", agent: "a1", backend: "claude" },
    { type: "prompt", agent: "a1", by: { kind: "user", name: "ann" }, text: "go" },
    { type: "message", agent: "a1", id: "s", text: "inner", subagent: "x" },
    {
      type: "tool_result",
      agent: "a1",
      call: "c",
      ok: true,
      text: "OUTPUT",
      change: { path: "a.ts", added: 2, removed: 1 },
    },
    {
      type: "tool_result",
      agent: "a1",
      call: "d",
      ok: true,
      text: "OUTPUT",
      change: { path: "a.ts", added: 1, removed: 0 },
    },
    { type: "message", agent: "a1", id: "m", text: "did it" },
    { type: "turn_ended", agent: "a1", reason: "cancelled" },
  ];
  const events = list.map((e, seq) => ({ seq, at: 0, by: { kind: "core" }, ...e })) as Event[];
  const text = missed(events, "a2", -1)!;
  expect(text).toContain("Claude: did it\n\n(Claude's turn ended: cancelled)\n\n(Claude changed a.ts (+3 -1))");
  expect(text).not.toContain("OUTPUT");
  expect(text).not.toContain("inner");
  expect(missed(events, "a1", -1)).toBeUndefined();
  expect(missed(events, "a2", 6)).toBeUndefined();
  const long = Array.from({ length: 20 }, (_, i) => ({
    ...events[5]!,
    seq: 10 + i,
    text: `${i} ${"x".repeat(9000)}`,
  })) as Event[];
  const capped = missed([...events, ...long], "a2", 9)!;
  expect(capped.length).toBeLessThan(62_000);
  expect(capped).toContain("(13 earlier messages are left out.)");
  expect(capped).toContain("Claude: 19 x");
});

test("a running Claude Code takes the mode of now without a restart, unless the folders changed", async () => {
  dir = tempDir();
  const modes: string[] = [];
  let closes = 0;
  const query = (() => {
    let closed = false;
    // biome-ignore lint/correctness/useYield: a Claude Code that says nothing until it is closed
    const gen = (async function* () {
      while (!closed) await Bun.sleep(1);
    })();
    return Object.assign(gen, {
      close: () => {
        closed = true;
        closes++;
      },
      interrupt: async () => {},
      setPermissionMode: async (mode: string) => {
        modes.push(mode);
        return { mode };
      },
      getContextUsage: () => Promise.reject(new Error("not in tests")),
    });
  }) as unknown as typeof sdkQuery;
  const ctx = { session: "s1", agent: "a1", cwd: dir.path, blobs: dir.path, chosen: {}, remember() {}, emit() {} };
  const driver = claudeDriver(ctx, { keepApiKey: false, query });
  driver.prompt("hi");
  await Bun.sleep(20);
  await driver.configure({ mode: "plan", folders: [] });
  expect(modes).toEqual(["plan"]);
  expect(closes).toBe(0);
  await driver.configure({ folders: ["/srv"] });
  expect(closes).toBe(1);
  await driver.stop();
});
