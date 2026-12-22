import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type McpQuery, probeMcp } from "../src/core/claude-mcp.ts";
import { readConfig } from "../src/core/config.ts";
import { checkOwn } from "../src/core/reach.ts";
import type { RequestBody } from "../src/protocol.ts";
import { DEFAULT_RELAY } from "../src/wire/relay.ts";
import { type FakeCore, startFake, tempDir } from "./support/harness.ts";

let dir: ReturnType<typeof tempDir> | undefined;
let fake: FakeCore | undefined;
afterEach(async () => {
  await fake?.core.stop();
  fake = undefined;
  dir?.[Symbol.dispose]();
  process.env.WISP_RELAY = "off";
});

type Server = Awaited<ReturnType<McpQuery["mcpServerStatus"]>>[number];

/** Claude Code with these servers. `closed` says it was ended. */
function claude(servers: Server[]) {
  const at = { closed: false, toggled: [] as [string, boolean][] };
  const q = {
    mcpServerStatus: async () => servers,
    toggleMcpServer: async (name: string, on: boolean) => {
      at.toggled.push([name, on]);
      servers.find((s) => s.name === name)!.status = on ? "failed" : "disabled";
      if (on) throw new Error("it did not start");
    },
    close: () => {
      at.closed = true;
    },
  };
  return { at, start: (() => q) as never };
}
const AT = { profile: { id: "default" }, cwd: "/tmp", keepApiKey: false };

test("Claude Code's servers are listed without wisp's own, a slow one ends as failed, and the process is closed", async () => {
  const { at, start } = claude([
    {
      name: "github",
      status: "connected",
      scope: "user",
      config: { type: "stdio", command: "x" },
      tools: [{ name: "a" }],
    },
    { name: "mail", status: "needs-auth", source: "claudeai" },
    { name: "slow", status: "pending", scope: "project" },
    { name: "wisp", status: "connected", source: "sdk" },
  ] as Server[]);
  expect(await probeMcp(AT, { action: "list" }, 50, start)).toEqual([
    { name: "github", transport: "stdio", state: "on", tools: 1, scope: "user" },
    { name: "mail", transport: "stdio", state: "sign in", tools: 0, scope: "claudeai" },
    { name: "slow", transport: "stdio", state: "failed", tools: 0, scope: "project", error: "not connected after 0 s" },
  ]);
  expect(at.closed).toBe(true);
});

test("a server is turned on or off by name, one that will not start shows as failed, and an unknown name is refused", async () => {
  const { at, start } = claude([{ name: "github", status: "connected", scope: "user" }] as Server[]);
  const states = async (action: "on" | "off") =>
    (await probeMcp(AT, { action, server: "github" }, 50, start)).map((s) => s.state);
  expect(await states("off")).toEqual(["off"]);
  expect(await states("on")).toEqual(["failed"]);
  expect(at.toggled).toEqual([
    ["github", false],
    ["github", true],
  ]);
  const wrong = await probeMcp(AT, { action: "on", server: "nope" }, 50, start).catch((e: Error) => e.message);
  expect(wrong).toBe("no MCP server is named nope");
});

test("core_mcp answers a client on the core's machine for a folder, and is closed to a guest", async () => {
  dir = tempDir();
  const asked: unknown[] = [];
  fake = await startFake(join(dir.path, "core"), {
    mcp: async (profile, cwd, ask) => {
      asked.push([profile.id, cwd, ask]);
      return [{ name: "github", transport: "stdio", state: "on", tools: 1 }];
    },
  });
  const c = await fake.client();
  const cwd = dir.path;
  expect((await c.request({ type: "core_mcp", action: "list", cwd })).servers.map((s) => s.name)).toEqual(["github"]);
  expect(asked).toEqual([["default", cwd, { action: "list" }]]);
  const refused = (body: RequestBody) =>
    c.request(body).then(
      () => "answered",
      (e: Error) => e.message,
    );
  expect(await refused({ type: "core_mcp", action: "list", cwd: "not/absolute" })).toContain("absolute path");
  expect(await refused({ type: "core_mcp", action: "on", cwd })).toContain("server is the name");
  expect(() => checkOwn({ sessions: new Map() }, "d1", { type: "core_mcp", action: "list", cwd })).toThrow("not open");
});

test("a config that names no relay gets wisp's own, off turns it off, and a wrong one is not swapped for it", () => {
  dir = tempDir();
  mkdirSync(dir.path, { recursive: true });
  const path = join(dir.path, "config.toml");
  const relay = (text?: string) => {
    if (text !== undefined) writeFileSync(path, text);
    const read = readConfig(path, false);
    if (!read.ok) throw new Error(read.problem);
    return [read.config.remote.relay, read.config.problems.length];
  };
  delete process.env.WISP_RELAY;
  expect(relay()).toEqual([DEFAULT_RELAY, 0]);
  expect(relay("[agent]\n")).toEqual([DEFAULT_RELAY, 0]);
  expect(relay('[remote]\nlisten = "0.0.0.0:7420"\n')).toEqual([DEFAULT_RELAY, 0]);
  expect(relay('[remote]\nrelay = "wss://mine.example"\n')).toEqual(["wss://mine.example", 0]);
  expect(relay('[remote]\nrelay = "off"\n')).toEqual([undefined, 0]);
  expect(relay('[remote]\nrelay = "mine.example"\n')).toEqual([undefined, 1]);
});
