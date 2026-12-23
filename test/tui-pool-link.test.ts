import { afterEach, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { connect } from "../src/client/connection.ts";
import { startLink } from "../src/tui/link.ts";
import { resolve } from "../src/tui/settings.ts";
import { initialState } from "../src/tui/state.ts";
import { type FakeCore, startFake, tempDir } from "./support/harness.ts";

let dir: ReturnType<typeof tempDir> | undefined;
const stops: (() => unknown)[] = [];

afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
  dir?.[Symbol.dispose]();
  dir = undefined;
});

test("a prompt from a pool's new session row makes the session and shares it before it runs", async () => {
  dir = tempDir();
  const fake: FakeCore = await startFake(join(dir.path, "core"));
  stops.push(() => fake.core.stop());
  const home = join(dir.path, "home");
  mkdirSync(home);
  const owner = await fake.client();
  const { pool } = (await owner.request({ type: "set_pool", name: "friends" })) as { pool: { id: string } };
  const state = initialState(resolve({}).settings, { width: 100, height: 20 }, home, home);
  const link = startLink(state, { connect: () => connect(fake.socket, "test ui"), changed: () => {} });
  stops.push(() => link.stop());
  state.newCwd = home;
  state.newPool = pool.id;
  await link.run({ kind: "prompt", cwd: home, text: "hello" });
  const sessions = (await owner.request({ type: "list_sessions" })) as { sessions: { pool?: string }[] };
  expect(sessions.sessions.map((s) => s.pool)).toEqual([pool.id]);
  expect(state.newPool).toBeUndefined();
  expect(state.sessions[0]?.pool).toBe(pool.id);
});
