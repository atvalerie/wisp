import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { connect } from "../src/client/connection.ts";
import { readConfig } from "../src/core/config.ts";
import { handle } from "../src/tui/input.ts";
import { startLink } from "../src/tui/link.ts";
import { resolve } from "../src/tui/settings.ts";
import { runWrite } from "../src/tui/settings-edit.ts";
import { infoArrived } from "../src/tui/settings-screen.ts";
import { applySettings, initialState } from "../src/tui/state.ts";
import { frame } from "../src/tui/views/frame.ts";
import { LIMITS } from "./support/fake.ts";
import { startFake, tempDir } from "./support/harness.ts";
import { feed, shot } from "./support/tui.ts";
import { press, send, sessionState, typeText } from "./support/tui-pickers.ts";
import { INFO, opened } from "./support/tui-settings.ts";

test("alt+comma, ctrl+comma and /settings open the screen, which asks the core and says loading until it answers", async () => {
  const { state, backend, effects } = await opened();
  expect(effects).toEqual([{ kind: "coreInfo" }]);
  expect(shot(state).text).toContain(" Settings\n loading");
  expect(shot(state).text).not.toContain("tidy");
  await send(state, backend, press("escape"));
  expect(state.settingsView).toBeUndefined();
  expect(await send(state, backend, press(",", { ctrl: true }))).toEqual([{ kind: "coreInfo" }]);
  await send(state, backend, press("escape"));
  await typeText(state, backend, "/settings");
  expect(await send(state, backend, press("enter"))).toEqual([{ kind: "coreInfo" }]);
  expect(state.settingsView).toBeDefined();
});

test("the screen: accounts by label with plan and meters, the open profile marked, no email unless asked", async () => {
  const { state } = await opened();
  state.profileLimits = { default: LIMITS };
  infoArrived(state, structuredClone(INFO));
  const s = shot(state);
  expect(s.text).toMatchSnapshot();
  expect(s.text).not.toContain("@");
  expect(s.text).toContain("✓ Ann");
  expect(s.text).toContain("not signed in   CLAUDE_CONFIG_DIR=~/.claude-spare claude");
  applySettings(state, resolve({ layout: { showEmail: true } }).settings);
  expect(shot(state).text).toContain("max   ann@example.com   Ann's Organization");
  expect(shot(state).text).toContain("team   ann@corp.example   Corp Example");
});

test("a personal account's organization is named after its email, so it shows only with the email", async () => {
  const { state } = await opened();
  const info = structuredClone(INFO);
  info.profiles[0]!.account = { email: "ann@example.com", organization: "ann@example.com's Organization", plan: "max" };
  infoArrived(state, info);
  expect(shot(state).text).not.toContain("@");
  expect(shot(state).text).toContain("acc 1");
  applySettings(state, resolve({ layout: { showEmail: true } }).settings);
  expect(shot(state).text).toContain("ann@example.com's Organization");
});

test("enter on a profile switches the open session like the picker, and an unavailable one only says why", async () => {
  const { state, backend, calls } = await opened();
  infoArrived(state, structuredClone(INFO));
  await send(state, backend, press("down"));
  await send(state, backend, press("enter"));
  expect(calls).toEqual([{ profile: "work" }]);
  expect(state.notice?.text).toBe("profile: acc 2");
  await send(state, backend, press("down"));
  await send(state, backend, press("enter"));
  expect(calls).toHaveLength(1);
  expect(state.notice).toMatchObject({ text: "acc 3 is not available", detail: INFO.profiles[2]!.reason });
});

test("enter on a switch writes the one key to the config file and applies it, or shows the line to add", async () => {
  using dir = tempDir();
  const path = join(dir.path, "config.toml");
  writeFileSync(path, "# mine\n[layout]\nwheelLines = 5 # slow\n");
  const { state, backend } = await opened(110, 50);
  infoArrived(state, structuredClone(INFO));
  state.settingsView!.selected = "layout.showEmail";
  const effects = await send(state, backend, press("enter"));
  expect(effects).toEqual([{ kind: "writeConfig", edits: [{ table: "layout", key: "showEmail", value: true }] }]);
  runWrite(state, effects[0] as Extract<(typeof effects)[0], { kind: "writeConfig" }>, path);
  expect(readFileSync(path, "utf8")).toBe("# mine\n[layout]\nwheelLines = 5 # slow\nshowEmail = true\n");
  expect(state.settings.layout.showEmail).toBe(true);
  writeFileSync(path, "layout = { wheelLines = 5 }\n");
  runWrite(state, { kind: "writeConfig", edits: [{ table: "layout", key: "showEmail", value: false }] }, path);
  expect(state.settings.layout.showEmail).toBe(true);
  expect(shot(state).text).toContain("by hand:  [layout] showEmail = false");
});

test("the wheel scrolls, a click selects, a right-click copies a value", async () => {
  const { state, backend } = await opened(110, 24);
  infoArrived(state, structuredClone(INFO));
  await send(state, backend, { type: "mouse", button: "wheelDown", release: false, x: 10, y: 5 });
  expect(state.settingsView!.top).toBe(3);
  const rows = shot(state).grid.rows();
  const socket = rows.findIndex((r) => r.includes("  socket"));
  const sidebar = rows.findIndex((r) => r.includes("  sidebar "));
  await send(state, backend, { type: "mouse", button: "left", release: false, x: 10, y: sidebar });
  expect(state.settingsView!.selected).toBe("layout.sidebar");
  if (socket === -1) {
    for (let i = 0; i < 30; i++) await send(state, backend, press("down"));
  }
  const at = shot(state)
    .grid.rows()
    .findIndex((r) => r.includes("  socket"));
  await send(state, backend, { type: "mouse", button: "right", release: false, x: 10, y: at });
  expect(state.menu?.items.map((i) => i.label)).toEqual(["copy text"]);
  const effects = await send(state, backend, press("enter"));
  expect(effects).toEqual([{ kind: "copy", text: "/run/user/1000/wisp.sock" }]);
});

test("the account pill is off by default and shows the label and plan, never the email", () => {
  const state = sessionState(140, 24);
  state.profiles = structuredClone(INFO.profiles);
  state.sidebar = false;
  expect(shot(state).line(23)).not.toContain("max");
  applySettings(state, resolve({ layout: { showEmail: true, status: ["model", "account", "folder"] } }).settings);
  expect(shot(state).line(23)).toContain(" Ann max ");
  expect(shot(state).line(23)).not.toContain("@");
  feed(state, "s1", [{ type: "agent_profile", agent: "a1", profile: "spare" }]);
  expect(shot(state).line(23)).toContain("not signed in");
});

test("the screen asks a real core and shows its answer", async () => {
  using dir = tempDir();
  const fake = await startFake(dir.path);
  const state = initialState(resolve({}).settings, { width: 100, height: 40 }, dir.path, "/nowhere");
  const link = startLink(state, { connect: () => connect(fake.socket, "test ui"), changed: () => {} });
  try {
    for (let waited = 0; waited < 3000 && state.connection.state !== "connected"; waited += 10) await Bun.sleep(10);
    const effects = handle(state, press(",", { alt: true }));
    for (const e of effects) await link.run(e);
    expect(state.settingsView?.info?.socket).toBe(fake.socket);
    expect(frame(state).grid.text()).toContain("Agent defaults");
  } finally {
    await link.stop();
    await fake.core.stop();
  }
});

test("a profile added from the screen is written by a real core, comes back in its pushes, and can be removed", async () => {
  using dir = tempDir();
  const path = join(dir.path, "config.toml");
  writeFileSync(path, "# mine\n");
  const read = readConfig(path, false);
  if (!read.ok) throw new Error(read.problem);
  const fake = await startFake(join(dir.path, "core"), {
    ...read.config,
    config: path,
    reload: () => readConfig(path, false),
    watchMs: 10,
  });
  const state = initialState(resolve({}).settings, { width: 100, height: 40 }, dir.path, "/nowhere");
  const link = startLink(state, { connect: () => connect(fake.socket, "test ui"), changed: () => {} });
  try {
    for (let waited = 0; waited < 3000 && state.connection.state !== "connected"; waited += 10) await Bun.sleep(10);
    for (const e of handle(state, press(",", { alt: true }))) await link.run(e);
    state.settingsView!.selected = "account.add";
    const effects = [
      ...handle(state, press("enter")),
      ...[..."travel"].flatMap((c) =>
        handle(state, { type: "key", key: { name: c, text: c, ctrl: false, alt: false, shift: false, super: false } }),
      ),
      ...handle(state, press("enter")),
    ];
    expect(effects.filter((e) => e.kind === "writeConfig")).toEqual([]);
    for (const e of effects) await link.run(e);
    expect(readFileSync(path, "utf8")).toBe('# mine\n\n[profiles.travel]\ndir = "~/.claude-travel"\n');
    expect(state.profiles.map((p) => p.id)).toEqual(["default", "travel"]);
    state.settingsView!.selected = "profile.travel";
    handle(state, press("d"));
    for (const e of handle(state, press("y"))) await link.run(e);
    expect(readFileSync(path, "utf8")).toBe("# mine\n");
    for (let waited = 0; waited < 3000 && state.profiles.length > 1; waited += 10) await Bun.sleep(10);
    expect(state.profiles.map((p) => p.id)).toEqual(["default"]);
    expect(state.settingsView!.info!.configExists).toBe(true);
  } finally {
    await link.stop();
    await fake.core.stop();
  }
});

test("elsewhere: the core's listener has its place, and what needs the core's machine says so", async () => {
  const { state, backend } = await opened(110, 44);
  state.local = false;
  state.owner = false;
  infoArrived(state, {
    ...structuredClone(INFO),
    remote: {
      listen: "0.0.0.0:7420",
      listening: false,
      key: "k3y-made-up",
      problem: "the port is taken",
      showEmail: false,
    },
  });
  const s = shot(state);
  expect(s.text).toMatchSnapshot();
  expect(s.text).not.toContain("add an account");
  expect(s.text).toContain("showEmail         off\n");
  expect(s.grid.roleOf("the port is taken")).toBe("warn");
  state.settingsView!.selected = "profile.work";
  const work = shot(state).text;
  expect(work).toContain("profile work\n");
  expect(work.split("\n").at(-1)).toStartWith(" enter - switch   r - rename   escape - back");
  for (const name of ["d", "s"]) {
    state.notice = undefined;
    expect(await send(state, backend, press(name))).toEqual([]);
    expect(state.settingsView!.confirm).toBeUndefined();
    expect((state as { notice?: { text: string } }).notice?.text).toBe("changed only where the agents run");
  }
  state.settingsView!.selected = "remote.showEmail";
  expect(shot(state).text.split("\n").at(-1)).toStartWith(" changed only where the agents run");
  expect(await send(state, backend, press("enter"))).toEqual([]);
});

test("on the core's machine remote access turns on at an address and off, and the devices screen opens from here", async () => {
  const { state, backend } = await opened(110, 44);
  infoArrived(state, { ...structuredClone(INFO), remote: { listening: false, key: "k3y-made-up", showEmail: false } });
  expect(shot(state).text).toContain("remote access     off\n                     a paired device runs commands here");
  state.settingsView!.selected = "remote.showEmail";
  expect(await send(state, backend, press("enter"))).toEqual([
    { kind: "setConfig", edits: [{ table: "remote", key: "showEmail", value: true }] },
  ]);
  state.settingsView!.selected = "remote.access";
  expect(await send(state, backend, press("enter"))).toEqual([]);
  const listening = shot(state).text.split("\n");
  expect(listening).toContain("   listen            0.0.0.0:7420");
  expect(listening.at(-1)).toStartWith(" enter - listen   escape - drop");
  for (let i = 0; i < 4; i++) await send(state, backend, press("backspace"));
  await typeText(state, backend, "7000");
  expect(await send(state, backend, press("enter"))).toEqual([
    { kind: "setConfig", edits: [{ table: "remote", key: "listen", value: "0.0.0.0:7000" }] },
  ]);
  infoArrived(state, {
    ...structuredClone(INFO),
    remote: { listen: "0.0.0.0:7000", listening: true, address: "0.0.0.0:7000", key: "k3y-made-up", showEmail: false },
  });
  expect(shot(state).text).toContain("remote access     on, listening on 0.0.0.0:7000");
  state.settingsView!.selected = "remote.access";
  expect(await send(state, backend, press("enter"))).toEqual([
    { kind: "setConfig", edits: [{ table: "remote", key: "listen", unset: true }] },
  ]);
  state.settingsView!.selected = "account.add";
  await send(state, backend, press("enter"));
  expect(state.settingsView!.input?.id).toBe("account.add");
  state.settingsView!.input = undefined;
  state.settingsView!.selected = "remote.devices";
  expect(await send(state, backend, press("enter"))).toEqual([{ kind: "device", request: { type: "list_devices" } }]);
  expect(state.devicesView).toBeDefined();
});

test("the relay: its link is shown, and on the core's machine its address is set, checked and removed", async () => {
  const { state, backend } = await opened(110, 44);
  infoArrived(state, { ...structuredClone(INFO), remote: { listening: false, key: "k3y-made-up", showEmail: false } });
  expect(shot(state).text).toContain("relay             off");
  state.settingsView!.selected = "remote.relay";
  expect(await send(state, backend, press("enter"))).toEqual([]);
  await typeText(state, backend, "relay.example/path");
  expect(await send(state, backend, press("enter"))).toEqual([]);
  expect((state as { notice?: { text: string } }).notice?.text).toBe("remote.relay should be only wss:// and a host");
  await send(state, backend, press("enter"));
  await typeText(state, backend, "relay.example");
  expect(await send(state, backend, press("enter"))).toEqual([
    { kind: "setConfig", edits: [{ table: "remote", key: "relay", value: "wss://relay.example" }] },
  ]);
  const relay = { url: "wss://relay.example", connected: false, problem: "the relay refused this core" };
  infoArrived(state, {
    ...structuredClone(INFO),
    remote: { listening: false, key: "k3y-made-up", showEmail: false, relay },
  });
  expect(shot(state).text).toContain(
    "relay             wss://relay.example, not connected: the relay refused this core",
  );
  state.settingsView!.selected = "remote.devices";
  expect(shot(state).grid.roleOf("wss://relay.example, not connected")).toBe("warn");
  state.settingsView!.selected = "remote.relay";
  await send(state, backend, press("enter"));
  for (let i = 0; i < 19; i++) await send(state, backend, press("backspace"));
  expect(await send(state, backend, press("enter"))).toEqual([
    { kind: "setConfig", edits: [{ table: "remote", key: "relay", unset: true }] },
  ]);
  await send(state, backend, press("enter"));
  for (let i = 0; i < 13; i++) await send(state, backend, press("backspace"));
  await typeText(state, backend, "off");
  expect(await send(state, backend, press("enter"))).toEqual([
    { kind: "setConfig", edits: [{ table: "remote", key: "relay", value: "off" }] },
  ]);
  state.local = false;
  state.owner = false;
  infoArrived(state, {
    ...structuredClone(INFO),
    remote: { listening: false, key: "k3y-made-up", showEmail: false, relay: { ...relay, connected: true } },
  });
  expect(shot(state).text).toContain("relay             wss://relay.example, connected");
  state.settingsView!.selected = "remote.relay";
  expect(await send(state, backend, press("enter"))).toEqual([]);
});
