import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { backends } from "../src/core/backends.ts";
import { gatewayAccount, gatewayModels, placeGateways } from "../src/core/gateway.ts";
import { nexusStatus } from "../src/core/nexus.ts";
import { type ProfileSpec, profileList, readProfiles } from "../src/core/profiles.ts";
import type { Event } from "../src/protocol.ts";
import { type FakeCore, isEvent, startFake, tempDir } from "./support/harness.ts";

const EMAIL = "nexus-owner@example.test";
const MODELS = {
  source: "cache",
  count: 3,
  models: [
    { id: "auto", shortId: "auto", displayName: "Nexus Auto", kind: "serverless" },
    {
      id: "accounts/fireworks/models/deepseek-v4p1-flash-1017-ultrafast",
      shortId: "deepseek-v4p1-flash-1017-ultrafast",
      displayName: "DeepSeek V4.1 Flash Ultra-fast",
      maxInputTokens: 1_048_576,
      vision: false,
    },
    {
      id: "accounts/fireworks/routers/minimax-latest",
      shortId: "minimax-latest",
      displayName: "MiniMax",
      maxInputTokens: 200_000,
    },
  ],
};

let dir: ReturnType<typeof tempDir>;
let fake: FakeCore | undefined;
let path: string | undefined;
let bin: string;

/** A `nexus` that answers from files in its own folder and writes down what it was asked. */
function fakeNexus(signedIn: boolean) {
  bin = join(dir.path, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "models.json"), JSON.stringify(MODELS));
  if (signedIn) writeFileSync(join(bin, "signed"), "");
  else rmSync(join(bin, "signed"), { force: true });
  const signed = JSON.stringify({ auth: { signedIn: true, email: EMAIL, accountId: "acct-1", reason: "" } });
  const out = JSON.stringify({ auth: { signedIn: false, email: "", accountId: "", reason: "no-key" } });
  writeFileSync(
    join(bin, "nexus"),
    `#!/bin/sh
here=$(dirname "$0")
echo "$*" >> "$here/asked"
case "$*" in
  *"status --json"*) if [ -f "$here/signed" ]; then echo '${signed}'; else echo '${out}'; exit 1; fi ;;
  *"model list --json"*) cat "$here/models.json" ;;
  *"key export --stored-only"*) echo fw_not_a_real_key ;;
esac
`,
  );
  chmodSync(join(bin, "nexus"), 0o755);
  process.env.PATH = `${bin}:${path}`;
}

const asked = () => (existsSync(join(bin, "asked")) ? readFileSync(join(bin, "asked"), "utf8").trim().split("\n") : []);

beforeEach(() => {
  path = process.env.PATH;
  dir = tempDir();
});

afterEach(async () => {
  process.env.PATH = path;
  await fake?.core.stop();
  fake = undefined;
  dir[Symbol.dispose]();
});

test("[profiles.<name>] gateway = nexus takes an agent, a model and a Nexus home, and no dir", () => {
  const config = join(dir.path, "config.toml");
  writeFileSync(
    config,
    [
      '[profiles.nx]\ngateway = "nexus"',
      '[profiles.fast]\ngateway = "nexus"\nagent = "codex"\nmodel = "deepseek-v4p1-flash-1017-ultrafast"\nhome = "~/nexus-two"\nlabel = "Fast"',
      '[profiles.bad]\ngateway = "openrouter"',
      '[profiles.withdir]\ngateway = "nexus"\ndir = "/x"',
      '[profiles.mm]\ngateway = "nexus"\nagent = "codex"\nmodel = "minimax-latest"',
      '[profiles.loose]\ndir = "/y"\nmodel = "auto"',
    ].join("\n"),
  );
  const read = readProfiles(config, { HOME: "/home/a" });
  expect(read.profiles).toEqual([
    { id: "default" },
    { id: "nx", gateway: { kind: "nexus", model: "auto" } },
    {
      id: "fast",
      label: "Fast",
      agent: "codex",
      gateway: { kind: "nexus", model: "deepseek-v4p1-flash-1017-ultrafast", home: "/home/a/nexus-two" },
    },
  ]);
  expect(read.problems).toEqual([
    "profiles.bad.gateway should be one of nexus",
    "profiles.withdir takes no dir with a gateway: wisp keeps its folder",
    "profiles.mm.model minimax-latest does not work with Codex",
    "profiles.loose takes model and home only with a gateway",
  ]);
});

test("each gateway profile gets its own folder, with no key in it, and what was added there stays", () => {
  fakeNexus(true);
  const data = join(dir.path, "data");
  const specs: ProfileSpec[] = [
    { id: "nx", gateway: { kind: "nexus", model: "auto" } },
    { id: "cx", agent: "codex", gateway: { kind: "nexus", model: "auto", home: "/n/two" } },
  ];
  const { specs: placed, problems } = placeGateways(specs, data);
  expect(problems).toEqual([]);
  expect(placed.map((s) => s.dir)).toEqual([join(data, "gateways", "nx"), join(data, "gateways", "cx")]);

  const settingsPath = join(data, "gateways", "nx", "settings.json");
  const settings = JSON.parse(readFileSync(settingsPath, "utf8"));
  expect(settings.env).toEqual({
    ANTHROPIC_BASE_URL: "https://api.fireworks.ai/inference",
    ANTHROPIC_API_KEY: "",
    ANTHROPIC_AUTH_TOKEN: "",
    ENABLE_TOOL_SEARCH: "true",
    CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING: "1",
    CLAUDE_CODE_DISABLE_EXPLORE_INHERIT_CAP: "1",
  });
  expect(settings.apiKeyHelper).toBe(`${join(bin, "nexus")} key export --stored-only`);
  expect(settings.model).toBe("auto");

  const toml = readFileSync(join(data, "gateways", "cx", "config.toml"), "utf8");
  const parsed = Bun.TOML.parse(toml) as Record<string, any>;
  expect(parsed.model_provider).toBe("fireworks-ai");
  expect(parsed.model).toBe("nexus/auto");
  expect(parsed.model_catalog_json).toBe(join(data, "gateways", "cx", "nexus-catalog.json"));
  const provider = parsed.model_providers["fireworks-ai"];
  expect(provider.base_url).toBe("https://api.fireworks.ai/inference/v1");
  expect(provider.requires_openai_auth).toBe(false);
  expect(provider.gateway_oauth.credential_export).toEqual({
    command: join(bin, "nexus"),
    args: ["--home", "/n/two", "key", "export", "--stored-only"],
    timeout_ms: 20000,
  });
  expect(provider.gateway_oauth.delivery).toEqual({ kind: "header", name: "x-fireworks-api-key", scheme: "Bearer" });

  // The person's own additions survive the next write.
  writeFileSync(settingsPath, JSON.stringify({ ...settings, permissions: { allow: ["Bash(ls)"] } }));
  writeFileSync(join(data, "gateways", "cx", "config.toml"), `${toml}\n[mcp_servers.docs]\ncommand = "docs"\n`);
  placeGateways(specs, data);
  expect(JSON.parse(readFileSync(settingsPath, "utf8")).permissions).toEqual({ allow: ["Bash(ls)"] });
  const again = Bun.TOML.parse(readFileSync(join(data, "gateways", "cx", "config.toml"), "utf8")) as Record<
    string,
    any
  >;
  expect(again.mcp_servers.docs.command).toBe("docs");
  expect(again.model_providers["fireworks-ai"].wire_api).toBe("responses");

  for (const folder of ["nx", "cx"]) {
    for (const file of readdirSync(join(data, "gateways", folder))) {
      expect(readFileSync(join(data, "gateways", folder, file), "utf8")).not.toContain("fw_");
    }
  }
  // Writing the folders asked Nexus nothing.
  expect(asked()).toEqual([]);
});

test("a gateway profile is unavailable without Nexus or while it is signed out, and says how to sign in", async () => {
  const spec: ProfileSpec = { id: "nx", dir: dir.path, gateway: { kind: "nexus", model: "auto", home: "/n/two" } };
  process.env.PATH = join(dir.path, "nowhere");
  expect(profileList([spec])[0]).toMatchObject({
    available: false,
    gateway: "nexus",
    reason: "Nexus is not installed. Install it from https://nexus.fireworks.ai",
  });
  fakeNexus(false);
  expect(await gatewayAccount(spec)).toBeUndefined();
  expect(profileList([spec])[0]).toEqual({
    id: "nx",
    dir: dir.path,
    gateway: "nexus",
    signIn: ["nexus", "--home", "/n/two", "login"],
    available: false,
    reason: "Nexus is not signed in. Sign in with: nexus --home /n/two login",
  });
  fakeNexus(true);
  expect(await gatewayAccount(spec)).toEqual({ email: EMAIL, provider: "fireworks" });
  expect(profileList([spec])[0]?.available).toBe(true);
  expect(asked()).toEqual(["--home /n/two status --json", "--home /n/two status --json"]);
  await nexusStatus("/n/two");
});

test("a gateway profile's models are Nexus's in each agent's words, and it has no meters", async () => {
  fakeNexus(true);
  const data = join(dir.path, "data");
  const { specs } = placeGateways(
    [
      { id: "nx", gateway: { kind: "nexus", model: "deepseek-v4p1-flash-1017-ultrafast" } },
      { id: "cx", agent: "codex", gateway: { kind: "nexus", model: "auto" } },
    ],
    data,
  );
  const [claude, codex] = specs as [ProfileSpec, ProfileSpec];
  expect((await gatewayModels(claude)).map((m) => [m.id, m.efforts.length])).toEqual([
    ["auto", 0],
    ["deepseek-v4p1-flash-1017-ultrafast[1m]", 0],
    ["minimax-latest", 0],
  ]);
  expect((await gatewayModels(codex)).map((m) => m.id)).toEqual(["nexus/auto", "deepseek-v4p1-flash-1017-ultrafast"]);
  // Asked once for each profile, then kept.
  await gatewayModels(claude);
  expect(asked().filter((a) => a.includes("model list"))).toHaveLength(2);
  // The ones a 1M window was known for reach Claude Code's own settings too, and Codex's catalog.
  expect(JSON.parse(readFileSync(join(data, "gateways", "nx", "settings.json"), "utf8")).model).toBe(
    "deepseek-v4p1-flash-1017-ultrafast[1m]",
  );
  const catalog = JSON.parse(readFileSync(join(data, "gateways", "cx", "nexus-catalog.json"), "utf8"));
  expect(catalog.models.map((m: { slug: string; context_window: number }) => [m.slug, m.context_window])).toEqual([
    ["nexus/auto", 1_000_000],
    ["deepseek-v4p1-flash-1017-ultrafast", 1_048_576],
  ]);

  const parts = backends({ keepApiKey: false, allowBypass: false });
  expect(await parts.usage(claude)).toEqual({ nothing: true });
  expect(await parts.baseline(claude)).toMatchObject({ model: "deepseek-v4p1-flash-1017-ultrafast[1m]" });
  expect(await parts.baseline(codex)).toMatchObject({ model: "nexus/auto" });
  expect(await parts.account(claude)).toEqual({ email: EMAIL, provider: "fireworks" });
});

const kinds = (events: Event[], from: number) =>
  events
    .filter((e) => e.seq > from)
    .flatMap((e) =>
      e.type === "agent_profile"
        ? [`profile ${e.profile}`]
        : e.type === "agent_model"
          ? [`model ${e.model}`]
          : e.type === "turn_ended"
            ? [`ended ${e.reason}`]
            : [],
    );

test("switching on a limit never moves a turn onto a gateway, and a model chosen elsewhere does not follow onto one", async () => {
  fakeNexus(true);
  const own = join(dir.path, "profiles", "full-a");
  mkdirSync(own, { recursive: true });
  fake = await startFake(join(dir.path, "core"), {
    profiles: [
      { id: "full-a", dir: own },
      // The fake agent takes only its own model names.
      { id: "nx", gateway: { kind: "nexus", model: "fake-2" } },
    ],
    switchOnLimit: true,
    switchOrder: ["full-a", "nx"],
    defaults: { profile: "full-a", model: "fake-1" },
  });
  const c = await fake.client();
  const { session } = await c.request({ type: "create_session", cwd: dir.path });
  await c.request({ type: "attach", session: session.id, from: 0 });
  const { seq } = await c.request({ type: "prompt", session: session.id, text: "heavy" });
  await c.waitFor(isEvent("turn_ended", (e) => e.seq > seq));
  await Bun.sleep(50);
  expect(kinds(c.events(), seq).filter((k) => k.startsWith("profile"))).toEqual([]);

  const before = c.events().at(-1)!.seq;
  await c.request({ type: "configure_agent", session: session.id, profile: "nx" });
  await c.waitFor(isEvent("agent_profile", (e) => e.seq > before));
  expect(kinds(c.events(), before)).toEqual(["model fake-2", "profile nx"]);

  expect(fake.notes.join("\n")).not.toContain(EMAIL);
});
