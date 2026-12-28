import { afterEach, expect, test } from "bun:test";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { connect } from "../src/client/connection.ts";
import { handle } from "../src/tui/input.ts";
import { decode } from "../src/tui/keys.ts";
import { startLink } from "../src/tui/link.ts";
import { resolve } from "../src/tui/settings.ts";
import { initialState, openView } from "../src/tui/state.ts";
import { frame } from "../src/tui/views/frame.ts";
import { type FakeCore, startFake, tempDir } from "./support/harness.ts";

let dir: ReturnType<typeof tempDir>;
let fake: FakeCore | undefined;
const stops: (() => unknown)[] = [];

afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
  dir[Symbol.dispose]();
});

/** A session of `count` turns, each answered with `size` characters, written into its log. */
async function longSession(count: number, size: number) {
  const first = await startFake(dir.path);
  const owner = await first.client();
  const { session } = await owner.request({ type: "create_session", cwd: dir.path });
  await first.core.stop();
  const log = join(first.data, "sessions", `${session.id}.jsonl`);
  const lines = (await Bun.file(log).text()).trim().split("\n");
  let seq = lines.length;
  const by = { kind: "core" };
  const add = (e: object) => appendFileSync(log, `${JSON.stringify({ seq: seq++, at: 1, by, ...e })}\n`);
  for (let n = 1; n <= count; n++) {
    add({ type: "prompt", agent: "a1", by: { kind: "user", name: "val" }, text: `question ${n}` });
    add({ type: "message", agent: "a1", id: `m${n}`, text: `answer ${n} ${"x".repeat(size)}` });
    add({ type: "turn_ended", agent: "a1", reason: "completed" });
  }
  fake = await startFake(dir.path);
  stops.push(() => fake!.core.stop());
  return session.id;
}

test("a long session opens on its last turns, and scrolling up to the top loads the rest where the reader was", async () => {
  dir = tempDir();
  const session = await longSession(12, 200_000);
  const state = initialState(resolve({}).settings, { width: 100, height: 30 }, dir.path, "/nowhere");
  const link = startLink(state, { connect: () => connect(fake!.socket, "test ui"), session, changed() {} });
  stops.push(() => link.stop());
  const until = async (check: () => boolean, what: string) => {
    for (let waited = 0; waited < 5000; waited += 10) {
      if (check()) return;
      await Bun.sleep(10);
    }
    throw new Error(`timed out waiting for ${what}:\n${frame(state).grid.text()}`);
  };
  const press = async (data: string) => {
    for (const input of decode(data, true).inputs) for (const effect of handle(state, input)) await link.run(effect);
  };
  await until(() => !!openView(state)?.transcript.turns.length, "the session");
  await until(() => openView(state)!.transcript.turns.length === 12, "every prompt");
  const view = openView(state)!;
  // 512 KiB holds two of these turns.
  expect(view.transcript.whole().map((t) => t.prompt)).toEqual(["question 11", "question 12"]);
  expect(view.transcript.outlined().every((t) => t.items.length === 0)).toBe(true);
  expect(frame(state).grid.text()).not.toContain("earlier turns");
  await press("\x1b[1;5H");
  // Home went to the top, so the earlier turns load, and the turn that was at the top stays there.
  await until(() => !view.staging && view.transcript.outlined().length < 10, "the earlier turns");
  // 1 MiB more holds five.
  expect(view.transcript.whole()[0]!.prompt).toBe("question 6");
  expect(view.transcript.whole()[0]!.items).toHaveLength(1);
  const after = frame(state).grid.text();
  expect(after).toContain("question 11");
  expect(after).not.toContain("earlier turns");
  expect(after).not.toContain("working");
});
