import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeProject } from "../src/core/claude-fork.ts";
import { claudeHistory } from "../src/core/claude-history.ts";
import { adoptTranscript, ownerRows, profileOwner } from "../src/core/claude-owner.ts";
import { type FakeCore, startFake, tempDir } from "./support/harness.ts";

const S = "11111111-2222-4333-8444-555555555555";
const MINE = { accountUuid: "mine-account", organizationUuid: "mine-org" };
const THEIRS = { type: "session-owner", accountUuid: "their-account", organizationUuid: "their-org", via: "login" };

/** A transcript as Claude Code writes one: a tool call, an abandoned branch, a compaction, a later turn. */
function transcript(cwd: string): string {
  const at = (s: number) => new Date(Date.UTC(2026, 11, 31, 12, 0, s)).toISOString();
  const rows = [
    { type: "user", uuid: "u1", parentUuid: null, sessionId: S, cwd, timestamp: at(1), message: { content: "hello" } },
    { ...THEIRS, sessionId: S },
    {
      type: "assistant",
      uuid: "a1",
      parentUuid: "u1",
      timestamp: at(2),
      message: { id: "m1", model: "claude-opus-5-5", content: [{ type: "text", text: "hi" }] },
    },
    {
      type: "assistant",
      uuid: "a2",
      parentUuid: "a1",
      message: { id: "m1", content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }] },
    },
    {
      type: "user",
      uuid: "u2",
      parentUuid: "a2",
      message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "a.txt" }] },
    },
    { type: "user", uuid: "x1", parentUuid: "u2", isSidechain: false, message: { content: "abandoned" } },
    {
      type: "system",
      subtype: "compact_boundary",
      uuid: "c1",
      parentUuid: null,
      logicalParentUuid: "u2",
      compactMetadata: { trigger: "manual", preTokens: 1000, postTokens: 100 },
    },
    { type: "user", uuid: "s1", parentUuid: "c1", isCompactSummary: true, message: { content: "summary" } },
    { type: "user", uuid: "u3", parentUuid: "s1", timestamp: at(9), message: { content: "again" } },
    {
      type: "assistant",
      uuid: "a3",
      parentUuid: "u3",
      message: { id: "m2", content: [{ type: "text", text: "done" }] },
    },
    { type: "ai-title", aiTitle: "Listing files", sessionId: S },
    { ...THEIRS, sessionId: S },
  ];
  return rows.map((r) => JSON.stringify(r)).join("\n");
}

/** A config folder whose account has written one transcript. */
function signedIn(config: string, owner = MINE) {
  mkdirSync(join(config, "projects", "-elsewhere"), { recursive: true });
  const row = JSON.stringify({ type: "session-owner", ...owner, via: "login", sessionId: "x" });
  writeFileSync(join(config, "projects", "-elsewhere", "x.jsonl"), `${row}\n${row}\n`);
}

/** A core whose default profile is a Claude Code folder of its own. */
const account = (dir: string) => ({ profiles: [{ id: "acc", dir }], defaults: { profile: "acc" } });

/** What the core's newest driver was told to resume, once one has started: a prompt's answer can come first. */
async function resumed(fake: FakeCore): Promise<string | undefined> {
  const end = Date.now() + 2000;
  while (!fake.factory.drivers.at(-1)?.ctx.resume && Date.now() < end) await Bun.sleep(5);
  return fake.factory.drivers.at(-1)?.ctx.resume;
}

let fakes: FakeCore[] = [];
const saved = process.env.CLAUDE_CONFIG_DIR;
beforeEach(() => {
  fakes = [];
});
afterEach(async () => {
  for (const f of fakes) await f.core.stop();
  if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = saved;
});

test("the history is the thread a resume continues: across a compaction, without the abandoned branch", () => {
  const h = claudeHistory(transcript("/w"), "/w", "/blobs", { kind: "user", name: "val" });
  expect(h.session).toBe(S);
  expect(h.cwd).toBe("/w");
  expect(h.title).toBe("Listing files");
  expect(h.model).toBe("claude-opus-5-5");
  const shown = h.events.map((e) => {
    const b = e.body as { type: string; text?: string; title?: string };
    return (b.text ?? b.title) ? `${b.type} ${b.text ?? b.title}` : b.type;
  });
  expect(shown).toEqual([
    "prompt hello",
    "message hi",
    "tool_call Bash: ls",
    "tool_result a.txt",
    "compacted",
    "turn_ended",
    "prompt again",
    "message done",
    "turn_ended",
  ]);
  expect(h.events[0]!.by).toEqual({ kind: "user", name: "val" });
  expect(h.events[1]!.at).toBe(Date.UTC(2026, 11, 31, 12, 0, 2));
});

test("a profile's account is the one its newest transcripts name, and adopting rewrites every owner row", () => {
  using dir = tempDir();
  expect(profileOwner(dir.path)).toBeUndefined();
  signedIn(dir.path);
  expect(profileOwner(dir.path)).toEqual(MINE);
  const file = join(dir.path, "t.jsonl");
  writeFileSync(file, transcript("/w"));
  expect(adoptTranscript(file, MINE)).toBe(2);
  expect(ownerRows(readFileSync(file, "utf8"))).toEqual([MINE, MINE]);
  expect(adoptTranscript(file, MINE)).toBe(0);
  expect(readFileSync(file, "utf8")).toContain('"text":"hi"');
});

test("import_session copies a transcript into the profile, hands it to its account, and resumes it", async () => {
  using dir = tempDir();
  const config = join(dir.path, "claude");
  signedIn(config);
  const work = join(dir.path, "work");
  mkdirSync(join(dir.path, "in"));
  mkdirSync(work);
  writeFileSync(join(dir.path, "in", `${S}.jsonl`), transcript(work));
  const fake = await startFake(join(dir.path, "core"), account(config));
  fakes.push(fake);
  const c = await fake.client();
  const made = await c.request({ type: "import_session", path: join(dir.path, "in", `${S}.jsonl`) });
  expect(made.owner).toBe("adopted");
  expect(made.session.title).toBe("Listing files");
  expect(made.session.cwd).toBe(work);
  const placed = join(config, "projects", claudeProject(work), `${S}.jsonl`);
  expect(ownerRows(readFileSync(placed, "utf8"))).toEqual([MINE, MINE]);
  const { session } = made;
  await c.request({ type: "attach", session: session.id, from: 0 });
  await c.waitFor((u) => u.type === "event" && u.event.type === "prompt" && u.event.text === "again");
  await c.request({ type: "prompt", session: session.id, text: "hello" });
  expect(await resumed(fake)).toBe(S);
  await expect(c.request({ type: "import_session", path: join(dir.path, "in", `${S}.jsonl`) })).rejects.toThrow(
    "already has this conversation",
  );
});

test("a session exported from one wisp imports into another, in a new folder, with its conversation and pictures", async () => {
  using dir = tempDir();
  const config = join(dir.path, "claude");
  signedIn(config);
  // The other wisp's computer: its own Claude Code, signed into another account.
  const other = { accountUuid: "b-account", organizationUuid: "b-org" };
  const configB = join(dir.path, "claude-b");
  signedIn(configB, other);
  const [one, two] = [join(dir.path, "one"), join(dir.path, "two")];
  mkdirSync(one);
  mkdirSync(two);
  const a = await startFake(join(dir.path, "a"), account(config));
  const b = await startFake(join(dir.path, "b"), account(configB));
  fakes.push(a, b);
  const ca = await a.client();
  const { session } = await ca.request({ type: "create_session", cwd: one });
  await ca.request({ type: "attach", session: session.id, from: 0 });
  await ca.request({ type: "prompt", session: session.id, text: "hello" });
  await ca.waitFor((u) => u.type === "event" && u.event.type === "turn_ended");
  // What Claude Code's driver remembers, which the fake does not.
  const conversation = `fake-${session.id}`;
  writeFileSync(join(a.data, "sessions", `${session.id}.json`), JSON.stringify({ a1: conversation }));
  mkdirSync(join(config, "projects", claudeProject(one)), { recursive: true });
  writeFileSync(join(config, "projects", claudeProject(one), `${conversation}.jsonl`), transcript(one));
  mkdirSync(join(a.data, "blobs", session.id), { recursive: true });
  writeFileSync(join(a.data, "blobs", session.id, "p.png"), "png");
  const path = join(dir.path, "s.wisp");
  expect(await ca.request({ type: "export_session", session: session.id, path })).toEqual({ type: "exported", path });
  const cb = await b.client();
  const made = await cb.request({ type: "import_session", path, cwd: two });
  expect(made.session.cwd).toBe(two);
  expect(made.owner).toBe("adopted");
  const placed = join(configB, "projects", claudeProject(two), `${conversation}.jsonl`);
  expect(ownerRows(readFileSync(placed, "utf8"))).toEqual([other, other]);
  expect(existsSync(join(b.data, "blobs", made.session.id, "p.png"))).toBe(true);
  await cb.request({ type: "attach", session: made.session.id, from: 0 });
  await cb.waitFor((u) => u.type === "event" && u.event.type === "prompt" && u.event.text === "hello");
  await cb.request({ type: "prompt", session: made.session.id, text: "again" });
  expect(await resumed(b)).toBe(conversation);
  await expect(cb.request({ type: "import_session", path, cwd: two })).rejects.toThrow("already has that conversation");
  // `claude` by hand reads its own folder, not the profile's: the conversation is copied there.
  const plain = join(dir.path, "plain");
  signedIn(plain);
  process.env.CLAUDE_CONFIG_DIR = plain;
  const handed = await cb.request({ type: "export_session", session: made.session.id, claude: true });
  expect(handed.command).toBe(`cd ${two} && claude --resume ${conversation}`);
  const there = join(plain, "projects", claudeProject(two), `${conversation}.jsonl`);
  expect(ownerRows(readFileSync(there, "utf8"))).toEqual([MINE, MINE]);
});

test("import_choices lists the folder's conversations no session goes on with, and its .wisp files", async () => {
  using dir = tempDir();
  const config = join(dir.path, "claude");
  signedIn(config);
  const work = join(dir.path, "work");
  mkdirSync(join(config, "projects", claudeProject(work)), { recursive: true });
  mkdirSync(work);
  writeFileSync(join(config, "projects", claudeProject(work), `${S}.jsonl`), transcript(work));
  writeFileSync(join(config, "projects", claudeProject(work), "empty.jsonl"), "");
  writeFileSync(join(work, "old.wisp"), "x");
  const fake = await startFake(join(dir.path, "core"), account(config));
  fakes.push(fake);
  const c = await fake.client();
  const listed = await c.request({ type: "import_choices", cwd: work });
  expect(listed.claude.map((x) => [x.id, x.title])).toEqual([[S, "Listing files"]]);
  expect(listed.files.map((f) => f.path)).toEqual([join(work, "old.wisp")]);
  await c.request({ type: "import_session", path: join(config, "projects", claudeProject(work), `${S}.jsonl`) });
  expect((await c.request({ type: "import_choices", cwd: work })).claude).toEqual([]);
});
