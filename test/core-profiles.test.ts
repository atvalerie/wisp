import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Transcript } from "../src/client/transcript.ts";
import { accountOf } from "../src/core/claude.ts";
import { carryConversation, profileList, readProfiles } from "../src/core/profiles.ts";
import type { Event } from "../src/protocol.ts";
import { type FakeCore, isEvent, startFake, tempDir, type Watched } from "./support/harness.ts";

let dir: ReturnType<typeof tempDir>;
let fake: FakeCore | undefined;

afterEach(async () => {
  await fake?.core.stop();
  fake = undefined;
  dir[Symbol.dispose]();
});

/** Profiles whose name starts with `full` are at their limit in the FakeDriver. */
async function setup(
  names: string[],
  extra: { switchOnLimit?: boolean; missing?: string[]; defaultProfile?: string; order?: string[] } = {},
) {
  const specs = names.map((id) => ({ id, dir: join(dir.path, "profiles", id) }));
  for (const spec of specs) if (!extra.missing?.includes(spec.id)) mkdirSync(spec.dir, { recursive: true });
  fake = await startFake(join(dir.path, "core"), {
    profiles: specs,
    switchOnLimit: extra.switchOnLimit ?? false,
    switchOrder: extra.order,
    defaults: extra.defaultProfile ? { profile: extra.defaultProfile } : {},
  });
  return fake.client();
}

async function created(c: Watched): Promise<string> {
  const { session } = await c.request({ type: "create_session", cwd: dir.path });
  await c.request({ type: "attach", session: session.id, from: 0 });
  return session.id;
}

const idle = (c: Watched, seq: number) =>
  c.waitFor(isEvent("agent_state", (e) => e.seq > seq && (e.state === "ready" || e.state === "needs_login")));
const kinds = (events: Event[], from: number) =>
  events
    .filter((e) => e.seq > from)
    .flatMap((e) =>
      e.type === "agent_profile"
        ? [`profile ${e.profile} by ${e.by.kind}${e.reason ? `: ${e.reason}` : ""}`]
        : e.type === "prompt"
          ? [`prompt ${e.text}`]
          : e.type === "turn_ended"
            ? [`ended ${e.reason}${e.message ? `: ${e.message}` : ""}`]
            : e.type === "message"
              ? [e.text]
              : [],
    );

test("[profiles.<name>] gives a folder each, with ~ expanded. default is built in and reserved", () => {
  dir = tempDir();
  const path = join(dir.path, "config.toml");
  writeFileSync(
    path,
    '[profiles.work]\ndir = "~/.claude-work"\nlabel = "Work"\n[profiles.home]\ndir = "/abs/home"\nlabel = 3\n[profiles.default]\ndir = "/x"\nlabel = "Personal"\n[profiles.bad]\nfolder = 1\n[agent]\nprofile = "work"\nswitchOnLimit = true\nswitchOrder = ["home", "work"]\n',
  );
  const read = readProfiles(path, { HOME: "/home/a" });
  expect(read.profiles).toEqual([
    { id: "default", label: "Personal" },
    { id: "work", dir: "/home/a/.claude-work", label: "Work" },
    { id: "home", dir: "/abs/home" },
  ]);
  expect(read.switchOnLimit).toBe(true);
  expect(read.switchOrder).toEqual(["home", "work"]);
  expect(read.problems).toEqual([
    "profiles.home.label should be text",
    "profiles.default takes only a label: it is Claude Code with its own folder",
    "profiles.bad needs dir, a path",
  ]);
  expect(readProfiles(join(dir.path, "none.toml"), {}).profiles).toEqual([{ id: "default" }]);
});

test("a profile whose folder is missing is listed as unavailable, with the command to sign in", () => {
  dir = tempDir();
  mkdirSync(join(dir.path, "here"));
  const list = profileList([
    { id: "default", label: "Personal" },
    { id: "here", dir: join(dir.path, "here"), label: "Here" },
    { id: "gone", dir: join(dir.path, "gone") },
  ]);
  expect(list).toEqual([
    { id: "default", label: "Personal", available: true },
    { id: "here", dir: join(dir.path, "here"), label: "Here", available: true },
    {
      id: "gone",
      dir: join(dir.path, "gone"),
      available: false,
      reason: `${join(dir.path, "gone")} does not exist. Sign in with: CLAUDE_CONFIG_DIR=${join(dir.path, "gone")} claude`,
    },
  ]);
});

test("carrying a conversation copies its transcript and its folder of the same id, and nothing else", () => {
  dir = tempDir();
  const from = join(dir.path, "a");
  const to = join(dir.path, "b");
  const project = join(from, "projects", "-tmp-work");
  mkdirSync(join(project, "s1", "subagents"), { recursive: true });
  writeFileSync(join(project, "s1.jsonl"), "{}\n");
  writeFileSync(join(project, "s1", "subagents", "x.jsonl"), "{}\n");
  writeFileSync(join(project, "s2.jsonl"), "other\n");
  writeFileSync(join(from, ".credentials.json"), "secret");
  writeFileSync(join(from, "settings.json"), "{}");
  mkdirSync(to);
  expect(carryConversation(from, to, "s1")).toBeUndefined();
  expect(readFileSync(join(to, "projects", "-tmp-work", "s1.jsonl"), "utf8")).toBe("{}\n");
  expect(existsSync(join(to, "projects", "-tmp-work", "s1", "subagents", "x.jsonl"))).toBe(true);
  for (const never of [".credentials.json", "settings.json", "projects/-tmp-work/s2.jsonl"])
    expect(existsSync(join(to, never))).toBe(false);
  expect(carryConversation(from, to, "nope")).toContain("not found");
  expect(carryConversation(from, join(dir.path, "missing"), "s1")).toContain("does not exist");
  expect(carryConversation(from, to, "../s1")).toContain("not found");
});

test("the profile is a choice like the model: listed, recorded, shown, and used when the agent starts", async () => {
  dir = tempDir();
  const c = await setup(["work", "home"], { missing: ["home"], defaultProfile: "work" });
  expect(c.welcome.profiles.map((p) => [p.id, p.available])).toEqual([
    ["default", true],
    ["work", true],
    ["home", false],
  ]);
  const id = await created(c);
  expect((await c.request({ type: "agent_options", session: id })).profiles.map((p) => p.id)).toEqual([
    "default",
    "work",
    "home",
  ]);
  await c.waitFor(isEvent("agent_profile"));
  expect(c.events().find((e) => e.type === "agent_profile")).toMatchObject({ profile: "work", by: { kind: "core" } });
  await expect(c.request({ type: "configure_agent", session: id, profile: "nope" })).rejects.toMatchObject({
    code: "bad_request",
  });
  await c.request({ type: "configure_agent", session: id, profile: "default" });
  const { seq } = await c.request({ type: "prompt", session: id, text: "heavy" });
  await idle(c, seq);
  expect(kinds(c.events(), seq)).toContain("Done on default");
  expect((await c.request({ type: "list_sessions" })).sessions[0]!.agents[0]!.profile).toBe("default");
  const view = new Transcript();
  for (const e of c.events()) view.apply({ type: "event", session: id, event: e });
  expect(view.agents.a1!.profile).toBe("default");
});

test("limits say which profile they are for", async () => {
  dir = tempDir();
  const c = await setup(["work"], { defaultProfile: "work" });
  const id = await created(c);
  const { seq } = await c.request({ type: "prompt", session: id, text: "limits" });
  await idle(c, seq);
  await Bun.sleep(10);
  expect(c.statuses.find((s) => s.type === "limits")).toMatchObject({ backend: "claude", profile: "work" });
  expect(c.profileLimits.work).toBeDefined();
});

test("moving to a profile the conversation cannot be carried to says so in the log", async () => {
  dir = tempDir();
  const c = await setup(["empty"]);
  const id = await created(c);
  const { seq } = await c.request({ type: "prompt", session: id, text: "hello" });
  await idle(c, seq);
  await c.request({ type: "configure_agent", session: id, profile: "empty" });
  await c.waitFor(isEvent("agent_fresh"));
  expect(c.events().find((e) => e.type === "agent_fresh")).toMatchObject({
    by: { kind: "agent" },
    reason: "nothing to carry in the fake",
  });
});

test("switch on limit off: the turn fails as before", async () => {
  dir = tempDir();
  const c = await setup(["full-a", "b"], { defaultProfile: "full-a" });
  const id = await created(c);
  const { seq } = await c.request({ type: "prompt", session: id, text: "heavy" });
  await idle(c, seq);
  expect(kinds(c.events(), seq - 1)).toEqual(["prompt heavy", "ended failed: You've hit your limit"]);
});

test("switch on limit: the core moves the agent to the next profile not at its limit and runs the prompt again once", async () => {
  dir = tempDir();
  const c = await setup(["full-a", "full-b", "c"], {
    defaultProfile: "full-a",
    switchOnLimit: true,
    order: ["full-a", "full-b", "c"],
  });
  const id = await created(c);
  const { seq } = await c.request({ type: "prompt", session: id, text: "heavy" });
  await c.waitFor(isEvent("message", (e) => e.text === "Done on c"));
  await c.waitFor(isEvent("turn_ended", (e) => e.reason === "completed"));
  expect(kinds(c.events(), seq - 1)).toEqual([
    "prompt heavy",
    "ended failed: You've hit your limit",
    "profile full-b by core: full-a reached its limit",
    "prompt heavy",
    "ended failed: You've hit your limit",
    "profile c by core: full-b reached its limit",
    "prompt heavy",
    "Done on c",
    "ended completed",
  ]);
});

test("switch on limit with every profile out: the turn fails once each was tried, naming the earliest reset", async () => {
  dir = tempDir();
  const c = await setup(["full-a", "full-b"], {
    defaultProfile: "full-a",
    switchOnLimit: true,
    order: ["full-a", "full-b"],
  });
  const id = await created(c);
  await c.request({ type: "configure_agent", session: id, profile: "full-a" });
  const { seq } = await c.request({ type: "prompt", session: id, text: "heavy" });
  await c.waitFor(isEvent("turn_ended", (e) => /Every profile/.test(e.message ?? "")));
  const told = kinds(c.events(), seq - 1);
  expect(told.filter((k) => k.startsWith("prompt"))).toHaveLength(2);
  expect(told.at(-1)).toBe(
    `ended failed: Every profile is at its limit. The earliest resets at ${new Date(1796985600000).toISOString()}.`,
  );
});

const EMAIL = "owner@example.test";

test("each signed-in profile shows the account Claude Code reports, and the email never reaches a log", async () => {
  dir = tempDir();
  const asked: string[] = [];
  mkdirSync(join(dir.path, "profiles", "work"), { recursive: true });
  fake = await startFake(join(dir.path, "core"), {
    profiles: [
      { id: "work", dir: join(dir.path, "profiles", "work") },
      { id: "gone", dir: join(dir.path, "profiles", "gone") },
    ],
    async account(profile) {
      asked.push(profile.id);
      if (profile.id === "work") return { email: EMAIL, organization: "Org", plan: "max", provider: "firstParty" };
      throw new Error(`probe failed for ${EMAIL}`);
    },
  });
  const c = await fake.client();
  const id = await created(c);
  const { profiles } = await c.request({ type: "agent_options", session: id });
  expect(profiles).toEqual([
    { id: "default", available: true },
    {
      id: "work",
      dir: join(dir.path, "profiles", "work"),
      available: true,
      account: { email: EMAIL, organization: "Org", plan: "max", provider: "firstParty" },
    },
    expect.objectContaining({ id: "gone", available: false }),
  ]);
  expect(asked).not.toContain("gone");
  const { seq } = await c.request({ type: "prompt", session: id, text: "hello" });
  await idle(c, seq);
  expect((await fake.client()).welcome.profiles.find((p) => p.id === "work")?.account?.email).toBe(EMAIL);
  const logs = new Bun.Glob("**/*").scanSync({ cwd: fake.data, onlyFiles: true });
  for (const file of logs) expect(readFileSync(join(fake.data, file), "utf8")).not.toContain(EMAIL);
  expect(fake.notes.join("\n")).not.toContain(EMAIL);
  expect(fake.notes.some((n) => n.includes("account of default"))).toBe(true);
});

test("core_info gives what a settings screen shows, read only", async () => {
  dir = tempDir();
  mkdirSync(join(dir.path, "profiles", "work"), { recursive: true });
  fake = await startFake(join(dir.path, "core"), {
    profiles: [{ id: "work", dir: join(dir.path, "profiles", "work") }],
    defaults: { model: "fake-2", profile: "work" },
    switchOnLimit: true,
    config: join(dir.path, "config.toml"),
    flags: { allowBypass: true, keepApiKey: false },
    account: async (p) => (p.id === "work" ? { plan: "pro" } : undefined),
  });
  const c = await fake.client();
  expect(await c.request({ type: "core_info" })).toEqual({
    type: "core_info",
    core: c.welcome.core,
    data: fake.data,
    socket: fake.socket,
    config: join(dir.path, "config.toml"),
    configExists: false,
    allowBypass: true,
    keepApiKey: false,
    defaults: {
      model: "fake-2",
      profile: "work",
      switchOnLimit: true,
      switchOrder: ["default", "work"],
      messageCap: 6,
    },
    profiles: [
      { id: "default", available: true },
      { id: "work", dir: join(dir.path, "profiles", "work"), available: true, account: { plan: "pro" } },
    ],
  });
});

test("an account is what Claude Code reports, without where its token came from, and none when not signed in", () => {
  dir = tempDir();
  expect(
    accountOf({
      email: EMAIL,
      organization: "Org",
      subscriptionType: "max",
      apiProvider: "firstParty",
      tokenSource: "t",
      apiKeySource: "k",
    }),
  ).toEqual({
    email: EMAIL,
    organization: "Org",
    plan: "max",
    provider: "firstParty",
  });
  expect(accountOf({ apiProvider: "bedrock" })).toEqual({ provider: "bedrock" });
  expect(accountOf({ apiProvider: "firstParty" })).toBeUndefined();
  expect(accountOf({ tokenSource: "none" })).toBeUndefined();
});

test("each turn names the profile whose account answered it, by id only", async () => {
  dir = tempDir();
  const c = await setup(["work"]);
  const id = await created(c);
  let { seq } = await c.request({ type: "prompt", session: id, text: "hello" });
  await idle(c, seq);
  await c.request({ type: "configure_agent", session: id, profile: "work" });
  ({ seq } = await c.request({ type: "prompt", session: id, text: "heavy" }));
  await idle(c, seq);
  const ended = c.events().flatMap((e) => (e.type === "turn_ended" ? [e.profile] : []));
  expect(ended).toEqual(["default", "work"]);
});

test("a turn run again after a switch on limit names the profile that finished it", async () => {
  dir = tempDir();
  const c = await setup(["full-a", "b"], { defaultProfile: "full-a", switchOnLimit: true, order: ["full-a", "b"] });
  const id = await created(c);
  await c.request({ type: "prompt", session: id, text: "heavy" });
  await c.waitFor(isEvent("turn_ended", (e) => e.reason === "completed"));
  const ended = c.events().flatMap((e) => (e.type === "turn_ended" ? [`${e.reason} ${e.profile}`] : []));
  expect(ended).toEqual(["failed full-a", "completed b"]);
});

test("agent = codex makes a profile Codex's, on its own folder when none is named", () => {
  dir = tempDir();
  const path = join(dir.path, "config.toml");
  writeFileSync(
    path,
    '[profiles.gpt]\nagent = "codex"\n[profiles.two]\nagent = "codex"\ndir = "~/.codex-two"\n[profiles.old]\nagent = "claude"\ndir = "/c"\n[profiles.odd]\nagent = "gemini"\ndir = "/x"\n[profiles.default]\nagent = "codex"\n',
  );
  const { profiles, problems } = readProfiles(path, { HOME: "/home/a" });
  expect(profiles).toEqual([
    { id: "default" },
    { id: "gpt", agent: "codex" },
    { id: "two", agent: "codex", dir: "/home/a/.codex-two" },
    { id: "old", dir: "/c" },
  ]);
  expect(problems).toEqual([
    "profiles.odd.agent should be one of claude codex",
    "profiles.default takes only a label: it is Claude Code with its own folder",
  ]);
  const [, gpt, two] = profileList(profiles);
  expect(gpt).toEqual({ id: "gpt", backend: "codex", available: true });
  expect(two).toMatchObject({ backend: "codex", available: false });
  expect(two!.reason).toContain("CODEX_HOME=/home/a/.codex-two codex login");
});
