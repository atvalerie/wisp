import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { connect } from "../src/client/connection.ts";
import { startCore } from "../src/core/server.ts";
import { handle } from "../src/tui/input.ts";
import { decode } from "../src/tui/keys.ts";
import { idColor, imageSender, PLACEHOLDER } from "../src/tui/kitty.ts";
import { startLink } from "../src/tui/link.ts";
import { resolve } from "../src/tui/settings.ts";
import { initialState, type State } from "../src/tui/state.ts";
import { frame } from "../src/tui/views/frame.ts";
import { sidebarRows } from "../src/tui/views/sidebar.ts";
import { fakeFactory, MODES } from "./support/fake.ts";
import { type FakeCore, startFake, tempDir } from "./support/harness.ts";

let dir: ReturnType<typeof tempDir>;
let fake: FakeCore;
const stops: (() => unknown)[] = [];

afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
  dir[Symbol.dispose]();
});

function ui(state: State) {
  const frames: string[] = [];
  const link = startLink(state, {
    connect: () => connect(fake.socket, "test ui"),
    changed: () => frames.push(frame(state).grid.text()),
  });
  stops.push(() => link.stop());
  const type = async (data: string) => {
    for (const input of decode(data, true).inputs) for (const effect of handle(state, input)) await link.run(effect);
  };
  const until = async (check: (text: string) => boolean, what: string) => {
    for (let waited = 0; waited < 3000; waited += 10) {
      state.now = Date.now();
      const text = frame(state).grid.text();
      if (check(text)) return text;
      await Bun.sleep(10);
    }
    throw new Error(`timed out waiting for ${what}:\n${frame(state).grid.text()}`);
  };
  return { frames, type, until, link };
}

test("type, send, stream, answer, cancel, and open a second session, over the real socket", async () => {
  dir = tempDir();
  fake = await startFake(dir.path);
  stops.push(() => fake.core.stop());
  const state = initialState(resolve({}).settings, { width: 100, height: 30 }, dir.path, "/nowhere");
  const { frames, type, until } = ui(state);

  await until((t) => t.includes("No session open.") && state.connection.state === "connected", "the empty state");
  await type("hello");
  expect(frame(state).grid.text()).toContain("› hello");
  await type("\r");
  const done = await until((t) => t.includes("$0.0010"), "the first turn's end");
  expect(done).toContain(` ${state.me}  hello`);
  expect(done).toContain("Hello");
  const streamed = frames.find((f) => f.includes("Hel") && !f.includes("Hello") && f.includes("working"));
  expect(streamed).toBeDefined();
  expect(state.sessions).toHaveLength(1);
  expect(state.sessions[0]!.title).toBe("hello");

  await type("write\r");
  const asked = await until((t) => t.includes("y Allow   a Always allow   n Reject"), "the question");
  expect(asked).toContain("waiting for you");
  await type("y");
  await until((t) => t.includes("Done."), "the answered turn");
  expect(frame(state).grid.text()).toContain("│ ▶ Write hello.txt\n");
  expect(frame(state).grid.text()).not.toContain("? Write hello.txt");

  await type("hang\r");
  await until((t) => t.includes("thinking forever"), "the hanging turn");
  await type("hello");
  await type("\r");
  await until((t) => t.includes("↳ hello   up - take back"), "the queued prompt");
  expect(state.editor.text).toBe("");
  await type("\x1b[27u");
  await until((t) => t.includes("cancelled") && t.includes("? queue held   alt+r - run"), "the held queue");
  await type("\x1br");
  await until((t) => !t.includes("↳") && t.split("Hello").length === 3 && !t.includes("working"), "the queue run");

  const first = state.open;
  await type("\x0e");
  expect(frame(state).grid.text()).toContain("No session open.");
  await type("hello\r");
  await until((t) => t.includes("Hello") && state.sessions.length === 2, "the second session");
  expect(state.open).not.toBe(first);
  await type("\x1b[1;3B");
  expect(state.open).toBe(first);
  await until((t) => t.includes("cancelled") && t.includes("Done."), "the first session again");
});

test("when the core goes away the box keeps its text, the status says so, and it re-attaches", async () => {
  dir = tempDir();
  fake = await startFake(dir.path);
  const state = initialState(resolve({}).settings, { width: 100, height: 30 }, dir.path, "/nowhere");
  const { type, until } = ui(state);
  await until(() => state.connection.state === "connected", "the connection");
  await type("hello\r");
  await until((t) => t.includes("$0.0010"), "the first turn");
  await fake.core.stop();
  await until((t) => t.includes("computer that runs the agents lost"), "the lost connection");
  await type("kept text");
  await type("\r");
  expect(state.editor.text).toBe("kept text");
  const again = await startCore({ data: fake.data, socket: fake.socket, makeDriver: fakeFactory(), note: () => {} });
  stops.push(() => again.stop());
  await until(() => state.connection.state === "connected", "the reconnection");
  await type("\x15hello\r");
  await until((t) => t.split("Hello").length === 3, "a turn after reconnecting");
  expect(state.views.get(state.open!)!.transcript.turns).toHaveLength(2);
});

test("the sidebar follows pushes: another session's question shows as waiting without attaching it", async () => {
  dir = tempDir();
  fake = await startFake(dir.path);
  stops.push(() => fake.core.stop());
  const other = await fake.client();
  stops.push(() => other.close());
  const state = initialState(resolve({}).settings, { width: 100, height: 20 }, dir.path, "/nowhere");
  const { type, until } = ui(state);
  await until(() => state.connection.state === "connected", "the connection");
  await type("hello\r");
  await until((t) => t.includes("$0.0010"), "our turn");
  const theirs = (await other.request({ type: "create_session", cwd: fake.data, title: "their work" })).session;
  await until((t) => t.includes("their work"), "the new session in the sidebar");
  await other.request({ type: "prompt", session: theirs.id, text: "write" });
  const text = await until((t) => t.includes("? their work"), "the waiting mark");
  expect(text).toContain("? 1 other waiting");
  expect(state.views.has(theirs.id)).toBe(false);
});

test("context and limits arrive from the core and show as meters", async () => {
  dir = tempDir();
  fake = await startFake(dir.path);
  stops.push(() => fake.core.stop());
  const state = initialState(resolve({}).settings, { width: 160, height: 20 }, dir.path, "/nowhere");
  const { type, until } = ui(state);
  await until(() => state.connection.state === "connected", "the connection");
  await type("context\r");
  await until((t) => t.includes("ctx ━━━━━━━━━━ 21k/1M"), "the context meter");
  await type("limits\r");
  const side = await until((t) => /5h ━+ 72%/.test(t) && /7d ━+ 66%/.test(t), "the limit meters in the sidebar");
  expect(side).not.toContain("…");
  expect(side.split("\n").at(-1)).not.toContain("5h");
  state.sidebar = false;
  const bar = await until(
    (t) => t.includes("5h ━━━━━━━━━━ 72%") && t.includes("7d ━━━━━━━━━━ 66%"),
    "the limit meters in the bar",
  );
  expect(bar).not.toContain("…");
});

test("an image: placeholder cells at its size, sent once, kept across scrolling and resizing. One line without graphics", async () => {
  dir = tempDir();
  fake = await startFake(dir.path);
  stops.push(() => fake.core.stop());
  const state = initialState(resolve({}).settings, { width: 100, height: 20 }, dir.path, "/nowhere");
  const { type, until } = ui(state);
  await until(() => state.connection.state === "connected", "the connection");
  await type("image\r");
  const plain = await until((t) => t.includes("image 2×2  "), "the fallback line");
  expect(plain).toContain("▶ Read dot.png");

  state.graphics = { supported: true, cell: { width: 1, height: 1 }, files: new WeakMap() };
  const sender = imageSender(true);
  const sent: string[] = [];
  const look = () => {
    const f = frame(state);
    sent.push(sender.send(f.images));
    return f;
  };
  const cells = (g: ReturnType<typeof look>["grid"]) =>
    g
      .rows()
      .filter((r) => r.includes(PLACEHOLDER))
      .map((r) => r.split(PLACEHOLDER).length - 1);
  let f = look();
  expect(f.images).toHaveLength(1);
  expect(f.images[0]).toMatchObject({ cols: 2, rows: 2 });
  expect(cells(f.grid)).toEqual([2, 2]);
  expect(f.grid.fg[f.grid.chars.findIndex((c) => c.startsWith(PLACEHOLDER))]).toBe(idColor(f.images[0]!.id));

  await type("count 40\r");
  await until((t) => t.includes("39"), "a long turn");
  f = look();
  expect(f.images).toHaveLength(0);
  await type("\x1b[1;5H");
  f = look();
  expect(cells(f.grid)).toEqual([2, 2]);
  state.size = { width: 60, height: 14 };
  f = look();
  expect(cells(f.grid)).toEqual([2, 2]);
  expect(sent.join("").split("a=T").length - 1).toBe(1);
  expect(sent.join("")).not.toContain("a=p");
  expect(sender.removeAll()).toBe(`\x1b_Ga=d,d=I,q=2,i=${f.images[0]!.id}\x1b\\`);
});

test("pickers against a real core: model and effort before the first prompt, the mode, and leaving plan mode", async () => {
  dir = tempDir();
  fake = await startFake(dir.path, { modes: { claude: MODES } });
  stops.push(() => fake.core.stop());
  const state = initialState(resolve({}).settings, { width: 100, height: 30 }, dir.path, "/nowhere");
  const { type, until } = ui(state);
  await until(() => state.connection.state === "connected", "the connection");

  await type("\x1bp");
  await until((t) => t.includes("Fake 2   Takes no effort"), "the model list");
  expect(state.sessions).toHaveLength(1);
  await type("\x1b[C\x1b[C");
  expect(frame(state).grid.text()).toContain("effort default  low  high");
  await type("\r");
  await until((t) => t.includes(" Fake 1 high    ") && t.includes("model: Fake 1, effort: high"), "the model pill");
  expect(state.views.get(state.open!)!.transcript.agents.a1!.effort).toBe("high");

  await type("\x1b[Z");
  const planning = await until((t) => t.includes(" Plan "), "the mode pill");
  expect(planning).toContain("mode: Plan");
  await type("planned\r");
  await until((t) => t.includes("y approve the plan"), "the plan question");
  await type("y");
  const done = await until((t) => t.includes("Done as planned."), "the planned turn");
  expect(done).not.toContain(" Plan ");
  expect(state.sessions).toHaveLength(1);
  expect(fake.factory.drivers.at(-1)!.chosen).toMatchObject({ model: "fake-1", effort: "high" });
});

test("a picker closed without a choice leaves its session for the first prompt, and out of the sidebar once left", async () => {
  dir = tempDir();
  fake = await startFake(dir.path);
  stops.push(() => fake.core.stop());
  const state = initialState(resolve({}).settings, { width: 100, height: 30 }, dir.path, "/nowhere");
  const { type, until } = ui(state);
  await until(() => state.connection.state === "connected", "the connection");
  await type("\x1bm");
  await until((t) => t.includes("Plans"), "the mode list");
  await type("\x1b");
  expect(state.panel).toBeUndefined();
  const first = state.open;
  await type("hello\r");
  await until((t) => t.includes("Hello"), "the first turn");
  expect(state.sessions.map((s) => s.id)).toEqual([first!]);

  await type("\x0e\x1bm");
  await until((t) => t.includes("Plans"), "the mode list again");
  await type("\x1b");
  await type("\x0e");
  expect(state.sessions).toHaveLength(2);
  expect(
    sidebarRows(state, 26)
      .filter((r) => r.session !== undefined)
      .map((r) => r.session),
  ).toEqual([first!]);
});

test("/clear against a real core: a fresh session with the same model and mode, opened, the old one kept", async () => {
  dir = tempDir();
  fake = await startFake(dir.path, { modes: { claude: MODES } });
  stops.push(() => fake.core.stop());
  const state = initialState(resolve({}).settings, { width: 100, height: 30 }, dir.path, "/nowhere");
  const { type, until } = ui(state);
  await until(() => state.connection.state === "connected", "the connection");
  await type("hello\r");
  await until((t) => t.includes("Hello"), "the first turn");
  const first = state.open!;
  await type("\x1bp");
  await until((t) => t.includes("Fake 2"), "the model list");
  await type("\x1b[B\r");
  await until((t) => t.includes("model: Fake 2"), "the model change");
  await type("/clear");
  await type("\r");
  await until(() => state.open !== first && state.open !== undefined, "the fresh session");
  const fresh = await until((t) => t.includes(" Fake 2 "), "the copied model");
  expect(fresh).not.toContain("Hello");
  expect(state.sessions.map((s) => s.id)).toContain(first);
  expect(sidebarRows(state, 26).some((r) => r.session === first)).toBe(true);
  expect([...state.views.values()].flatMap((v) => v.transcript.turns.map((t) => t.prompt))).toEqual(["hello"]);
});

test("against a real core: @ lists the folder's files, an edit shows in the changes pill and list, a queued prompt comes back on up", async () => {
  dir = tempDir();
  mkdirSync(join(dir.path, "src"));
  writeFileSync(join(dir.path, "src", "app.ts"), "x");
  writeFileSync(join(dir.path, "readme.md"), "x");
  fake = await startFake(dir.path, { modes: { claude: MODES } });
  stops.push(() => fake.core.stop());
  const state = initialState(resolve({}).settings, { width: 100, height: 30 }, dir.path, "/nowhere");
  const { type, until } = ui(state);
  await until(() => state.connection.state === "connected", "the connection");
  await type("edit\r");
  await until((t) => t.includes("+5 −1") && !t.includes("working"), "the changes pill");
  await type("look at @sr");
  await until((t) => t.includes("src/app.ts"), "the file list");
  await type("\t");
  await until((t) => t.includes("› look at @src/") && t.includes("src/app.ts"), "the folder's files");
  await type("\r");
  expect(state.editor.text).toBe("look at @src/app.ts ");
  state.editor = { text: "", cursor: 0 };
  await type("/changes\r");
  const list = await until((t) => t.includes("Changes") && t.includes("a.txt"), "the changes list");
  expect(list.indexOf("b.txt")).toBeLessThan(list.indexOf("a.txt"));
  await type("\x1b");
  await type("hang\r");
  await until((t) => t.includes("thinking forever"), "the hanging turn");
  await type("hello\r");
  await until((t) => t.includes("↳ hello"), "the queued prompt");
  await type("\x1b[A");
  await until((t) => !t.includes("↳ hello"), "the prompt taken back");
  expect(state.editor.text).toBe("hello");
});

test("a context size that arrives alone during a turn redraws the status line", async () => {
  dir = tempDir();
  fake = await startFake(dir.path);
  stops.push(() => fake.core.stop());
  const state = initialState(resolve({}).settings, { width: 140, height: 30 }, dir.path, "/nowhere");
  const { frames, type, until } = ui(state);
  await until((t) => t.includes("No session open.") && state.connection.state === "connected", "the empty state");
  await type("growing\r");
  await until((t) => t.includes("Second.") && !t.includes("working"), "the turn's end");
  const grown = frames.find((f) => f.includes("24k/1M") && !f.includes("Second."));
  expect(grown).toContain("working");
});
