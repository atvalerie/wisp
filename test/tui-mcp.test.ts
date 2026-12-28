import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Connection } from "../src/client/connection.ts";
import type { McpServerInfo } from "../src/protocol.ts";
import { handle } from "../src/tui/input.ts";
import { key } from "../src/tui/keys.ts";
import { coreMcpNone, MCP_NONE, mcpRequest, mcpRows, openMcp } from "../src/tui/mcp-panel.ts";
import type { Effect, State } from "../src/tui/state.ts";
import { workersArrived } from "../src/tui/workers.ts";
import { tempDir } from "./support/harness.ts";
import { opened, session, shot, testState } from "./support/tui.ts";

const SERVERS: McpServerInfo[] = [
  { name: "github", transport: "stdio", state: "on", tools: 3 },
  { name: "docs", folder: "/home/ada/proj", transport: "stdio", state: "off", tools: 0 },
  { name: "db", folder: "/home/ada/proj", transport: "http", state: "failed", tools: 0, error: "exited with 1" },
];

/** A guest at its own computer, box, lending a folder. */
function lending(): State {
  const state = testState(110, 24);
  state.local = false;
  state.owner = false;
  state.reach = "own";
  state.device = { id: "d1", name: "box" };
  workersArrived(state, {
    profiles: [],
    workers: [{ name: "box", os: "linux", root: "/home/ada/proj", device: "d1" }],
  } as never);
  return state;
}

/** A core that answers `worker_mcp` with `servers`, and keeps what it was asked. */
function core(servers: McpServerInfo[]) {
  const asked: unknown[] = [];
  const c = {
    request: async (body: unknown) => {
      asked.push(body);
      return { type: "mcp_servers", servers };
    },
  } as unknown as Connection;
  return { c, asked };
}

test("a client elsewhere that lends nothing gets one short line", () => {
  const away = testState(110, 24);
  away.local = false;
  away.owner = false;
  const effects: Effect[] = [];
  openMcp(away, effects);
  expect(away.notice?.text).toBe("this computer lends no folder now");
  expect(effects).toEqual([]);
});

test("where the core runs /mcp lists Claude Code's own servers for the folder, and enter turns one on or off", async () => {
  const state = testState(110, 24);
  state.local = true;
  state.open = undefined;
  state.newCwd = "/home/ada/proj";
  const effects: Effect[] = [];
  openMcp(state, effects);
  expect(effects).toEqual([{ kind: "mcp", action: "list" }]);
  const { c, asked } = core([
    { name: "github", scope: "user", transport: "stdio", state: "on", tools: 3 },
    { name: "docs", scope: "project", transport: "stdio", state: "off", tools: 0 },
    { name: "mail", scope: "claudeai", transport: "http", state: "sign in", tools: 0 },
  ]);
  await mcpRequest(state, c, { kind: "mcp", action: "list" }, () => {}, "/nowhere");
  expect(asked).toEqual([{ type: "core_mcp", cwd: "/home/ada/proj", action: "list" }]);
  const text = shot(state).text;
  expect(text).toContain("MCP servers of Claude Code");
  expect(text).toMatch(/github +yours, in every folder {3}3 tools {3}on +enter - turn off/);
  expect(text).toMatch(/docs +\.mcp\.json {3}off +enter - turn on/);
  expect(text).toMatch(/mail +claude\.ai {3}sign in/);
  expect(handle(state, { type: "key", key: key("enter") })).toEqual([{ kind: "mcp", action: "off", server: "github" }]);
  // Adding and removing are Claude Code's own.
  handle(state, { type: "key", key: key("a", { text: "a" }) });
  expect(state.panel?.mcp?.form).toBeUndefined();
});

test("where the core runs and Claude Code has no server, the panel says how to add one", async () => {
  const state = testState(110, 24);
  state.local = true;
  state.open = undefined;
  openMcp(state, []);
  await mcpRequest(state, core([]).c, { kind: "mcp", action: "list" }, () => {}, "/nowhere");
  expect(shot(state).text).toContain(coreMcpNone("claude"));
});

test("a Codex session's panel names Codex and its commands", async () => {
  const state = testState(120, 24);
  state.local = true;
  opened(state, session("s1", "/home/ada/x", "t", 1));
  Object.values(state.views.get("s1")!.transcript.agents)[0]!.backend = "codex";
  openMcp(state, []);
  const { c, asked } = core([{ name: "mail", scope: "", transport: "http", state: "sign in", tools: 0 }]);
  await mcpRequest(state, c, { kind: "mcp", action: "list" }, () => {}, "/nowhere");
  expect(asked).toEqual([{ type: "core_mcp", session: "s1", action: "list" }]);
  expect(shot(state).text).toContain("MCP servers of Codex");
  expect(state.panel!.rows![0]!.detail).toBe("sign in: codex mcp login mail");
});

/** A temp wisp config holding github, the one server of SERVERS from the config. */
function config(dir: string) {
  const path = join(dir, "config.toml");
  writeFileSync(path, '# mine\n[mcp.github]\ncommand = "gh-mcp"\n');
  return path;
}

const press = (state: State, name: string, text?: string) =>
  handle(state, { type: "key", key: key(name, text === undefined ? {} : { text }) });
const type = (state: State, text: string) => {
  for (const ch of text) press(state, ch === " " ? "space" : ch, ch);
};

test("each server says where it comes from, its state and its tools, with the key on its row", async () => {
  using dir = tempDir();
  const path = config(dir.path);
  const state = lending();
  const effects: Effect[] = [];
  openMcp(state, effects);
  expect(state.panel?.kind).toBe("mcp");
  expect(effects).toEqual([{ kind: "mcp", action: "list" }]);
  const { c, asked } = core(SERVERS);
  await mcpRequest(state, c, { kind: "mcp", action: "on", server: "docs" }, () => {}, path);
  expect(asked).toEqual([{ type: "worker_mcp", action: "on", server: "docs" }]);
  const text = shot(state).text;
  expect(text).toContain("MCP servers   a - add");
  expect(text).toMatch(/github +wisp config {3}3 tools {3}on +x - remove/);
  expect(text).toMatch(/docs +\/home\/ada\/proj\/\.mcp\.json {3}off +enter - turn on/);
  expect(text).toContain("failed: exited with 1");
  press(state, "down");
  expect(press(state, "enter")).toEqual([{ kind: "mcp", action: "on", server: "docs" }]);
  expect(state.panel?.kind).toBe("mcp");
  // A folder's server is not removed here: x does nothing on it.
  press(state, "x", "x");
  expect(state.panel?.mcp?.confirm).toBeUndefined();
  press(state, "up");
  expect(press(state, "enter")).toEqual([]);
});

test("a - add asks for a name, then a command or URL, then header lines whose values stay hidden", async () => {
  using dir = tempDir();
  const path = config(dir.path);
  const state = lending();
  openMcp(state, []);
  const { c, asked } = core(SERVERS);
  await mcpRequest(state, c, { kind: "mcp", action: "on", server: "docs" }, () => {}, path);
  press(state, "a", "a");
  type(state, "github");
  press(state, "enter");
  expect(shot(state).text).toContain("github is named already");
  state.panel!.mcp!.form!.field = { text: "", cursor: 0 };
  type(state, "web");
  press(state, "enter");
  type(state, "https://x.io/mcp");
  press(state, "enter");
  type(state, "Authorization: Bearer hush");
  press(state, "enter");
  const text = shot(state).text;
  expect(text).toContain("Add an MCP server");
  expect(text).toContain("header    Authorization  set");
  expect(text).toContain("Name: value   enter - add   empty enter - save   escape - drop");
  expect(text).not.toContain("hush");
  const effects = press(state, "enter");
  const def = { type: "http" as const, url: "https://x.io/mcp", headers: { Authorization: "Bearer hush" } };
  expect(effects).toEqual([{ kind: "mcp", action: "add", server: "web", def }]);
  await mcpRequest(state, c, effects[0] as never, () => {}, path);
  expect(readFileSync(path, "utf8")).toContain('[mcp.web]\ntype = "http"');
  expect(asked.at(-1)).toEqual({ type: "worker_mcp", action: "list" });
  expect(state.notice?.text).toBe("web added");
});

test("a pasted JSON object for one server is saved at once, and x then y removes a config server", async () => {
  using dir = tempDir();
  const path = config(dir.path);
  const state = lending();
  openMcp(state, []);
  const { c } = core(SERVERS);
  await mcpRequest(state, c, { kind: "mcp", action: "on", server: "docs" }, () => {}, path);
  press(state, "a", "a");
  type(state, "uv");
  press(state, "enter");
  handle(state, { type: "paste", text: '{\n  "command": "uvx",\n  "args": ["srv"]\n}' });
  expect(press(state, "enter")).toEqual([
    { kind: "mcp", action: "add", server: "uv", def: { command: "uvx", args: ["srv"], env: {} } },
  ]);
  expect(state.panel?.mcp?.form).toBeUndefined();
  press(state, "x", "x");
  expect(shot(state).text).toMatch(/github .*remove\? {3}y\/n/);
  const effects = press(state, "y", "y");
  expect(effects).toEqual([{ kind: "mcp", action: "remove", server: "github" }]);
  await mcpRequest(state, c, effects[0] as never, () => {}, path);
  expect(readFileSync(path, "utf8")).toBe("# mine\n");
});

test("with nothing configured the panel says where servers are read from", async () => {
  const state = lending();
  openMcp(state, []);
  using dir = tempDir();
  await mcpRequest(state, core([]).c, { kind: "mcp", action: "on", server: "x" }, () => {}, config(dir.path));
  expect(shot(state).text).toContain(MCP_NONE);
});

test("a server whose definition changed comes back off, and a starting one reads as on its way", () => {
  const rows = mcpRows([
    { name: "a", folder: "/srv/p", transport: "stdio", state: "starting", tools: 0 },
    { name: "b", folder: "/srv/p", transport: "stdio", state: "off", tools: 0 },
  ]);
  expect(rows.map((r) => [r.tags, r.detail, !!r.current])).toEqual([
    [["starting"], "enter - turn off", true],
    [["off"], "enter - turn on", false],
  ]);
});
