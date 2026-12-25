import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cacheTtl } from "../src/core/claude.ts";
import { IDLE_COMPACT_AT, readConfig } from "../src/core/config.ts";
import { idleLead } from "../src/core/idle-compact.ts";
import type { CoreOptions } from "../src/core/server.ts";
import type { RequestBody } from "../src/protocol.ts";
import { type FakeCore, isEvent, startFake, tempDir, type Watched } from "./support/harness.ts";

let dir: ReturnType<typeof tempDir> | undefined;
let fake: FakeCore | undefined;

afterEach(async () => {
  await fake?.core.stop();
  fake = undefined;
  dir?.[Symbol.dispose]();
});

const ask = (c: Watched, body: RequestBody) => c.request(body) as Promise<any>;

async function setup(extra: Partial<CoreOptions> = { idleCompact: 100_000 }) {
  dir = tempDir();
  fake = await startFake(join(dir.path, "core"), extra);
  const home = join(dir.path, "home");
  mkdirSync(home);
  const ann = await fake.client();
  const session = (await ask(ann, { type: "create_session", cwd: home })).session.id as string;
  await ask(ann, { type: "attach", session, from: 0 });
  return { ann, session };
}

/** Runs a turn whose cache lives `ttl` ms, and waits for its end. */
async function cachedTurn(ann: Watched, session: string, ttl: number, size?: number) {
  const ended = ann.events().filter((e) => e.type === "turn_ended").length;
  await ask(ann, { type: "prompt", session, text: `cached ${ttl}${size ? ` ${size}` : ""}` });
  await ann.waitFor(() => ann.events().filter((e) => e.type === "turn_ended").length > ended);
}

const compactions = (ann: Watched) => ann.events().filter((e) => e.type === "compacted");

test("an idle session past the threshold compacts once, before its cache expires", async () => {
  const { ann, session } = await setup();
  const done = Date.now();
  await cachedTurn(ann, session, 300);
  const prompt = await ann.waitFor(
    isEvent("prompt", (e) => e.text === "/compact"),
    3000,
  );
  // 300 ms of cache, a fifth of it as the lead.
  expect(Date.now() - done).toBeGreaterThanOrEqual(200);
  expect(prompt).toMatchObject({ event: { by: { kind: "core" } } });
  await ann.waitFor(isEvent("compacted"));
  expect(compactions(ann)).toEqual([expect.objectContaining({ idle: true, tokensBefore: 25652 })]);
  await ann.waitFor(isEvent("turn_ended", (e) => e.seq > (prompt as any).event.seq));
  // The compaction's own turn does not start another stretch.
  await Bun.sleep(500);
  expect(compactions(ann)).toHaveLength(1);
});

test("off, below the threshold, or with a draft open, nothing compacts", async () => {
  const off = await setup({});
  await cachedTurn(off.ann, off.session, 100);
  await Bun.sleep(300);
  expect(compactions(off.ann)).toHaveLength(0);
  await fake!.core.stop();
  dir![Symbol.dispose]();

  const small = await setup();
  await cachedTurn(small.ann, small.session, 100, 50_000);
  await Bun.sleep(300);
  expect(compactions(small.ann)).toHaveLength(0);

  await cachedTurn(small.ann, small.session, 200);
  await ask(small.ann, { type: "draft", session: small.session, text: "next I wa" });
  await Bun.sleep(400);
  expect(compactions(small.ann)).toHaveLength(0);
});

test("archiving or prompting again cancels it", async () => {
  const { ann, session } = await setup();
  await cachedTurn(ann, session, 200);
  await ask(ann, { type: "archive_session", session, archived: true });
  await Bun.sleep(400);
  expect(compactions(ann)).toHaveLength(0);

  await ask(ann, { type: "archive_session", session, archived: false });
  await cachedTurn(ann, session, 400);
  await Bun.sleep(100);
  // A prompt before it fires cancels it. The new turn's end starts the wait again.
  await cachedTurn(ann, session, 1000);
  await Bun.sleep(500);
  expect(compactions(ann)).toHaveLength(0);
  await ann.waitFor(isEvent("compacted"), 2000);
});

test("the lead is a twelfth of the cache's life, at least a minute, at most a fifth", () => {
  expect(idleLead(60 * 60_000)).toBe(5 * 60_000);
  expect(idleLead(5 * 60_000)).toBe(60_000);
  expect(idleLead(300)).toBe(60);
});

test("the cache's life comes from which of its two lives a request wrote", () => {
  expect(cacheTtl({ ephemeral_1h_input_tokens: 31000, ephemeral_5m_input_tokens: 0 })).toBe(60 * 60_000);
  expect(cacheTtl({ ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 900 })).toBe(5 * 60_000);
  expect(cacheTtl({ ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 })).toBeUndefined();
  expect(cacheTtl(null)).toBeUndefined();
});

test("[agent] idleCompact is true for the default size, a size, or off, and anything else is named", () => {
  using tmp = tempDir();
  const path = join(tmp.path, "config.toml");
  const read = (text: string) => {
    writeFileSync(path, text);
    const r = readConfig(path, false);
    if (!r.ok) throw new Error(r.problem);
    return r.config;
  };
  expect(read("[agent]\nidleCompact = true\n").idleCompact).toBe(IDLE_COMPACT_AT);
  expect(read("[agent]\nidleCompact = 60000\n").idleCompact).toBe(60_000);
  expect(read("[agent]\nidleCompact = false\n").idleCompact).toBeUndefined();
  const bad = read("[agent]\nidleCompact = 5\n");
  expect(bad.idleCompact).toBeUndefined();
  expect(bad.problems).toEqual([expect.stringContaining("agent.idleCompact")]);
});
