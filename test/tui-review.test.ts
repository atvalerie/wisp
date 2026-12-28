import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Connection, CoreError } from "../src/client/connection.ts";
import type { EventBody } from "../src/protocol.ts";
import { inline } from "../src/tui/inline.ts";
import { handle } from "../src/tui/input.ts";
import { key, reader } from "../src/tui/keys.ts";
import {
  fit,
  graphicsReply,
  graphicsSupport,
  type ImageFile,
  imageFile,
  imageSender,
  QUERY,
} from "../src/tui/kitty.ts";
import { startLink } from "../src/tui/link.ts";
import { markdown } from "../src/tui/markdown.ts";
import { resolve } from "../src/tui/settings.ts";
import { applySettings } from "../src/tui/state.ts";
import { frame, geometry, transcriptWindow } from "../src/tui/views/frame.ts";
import { feed, HOME, opened, session, shot, testState } from "./support/tui.ts";

const glyphs = { codeRule: "│", quoteRule: "│", bullet: "•", rule: "─" };

const press = (name: string) => ({ type: "key" as const, key: key(name) });
const typeText = (text: string) => ({ type: "key" as const, key: key(text, { text }) });

function timed(run: () => unknown): number {
  const start = performance.now();
  run();
  return performance.now() - start;
}

test("a streaming message shows each delta as it arrives, and restyles on a config reload", () => {
  const state = testState(80, 12, { layout: { sidebarShown: false } });
  opened(state, session("s1", `${HOME}/x`, "x", 1));
  feed(state, "s1", [
    { type: "prompt", agent: "a1", text: "go" },
    { agent: "a1", id: "m1", kind: "message", text: "Hello" },
  ]);
  expect(shot(state).text).toContain("Hello");
  feed(state, "s1", [{ agent: "a1", id: "m1", kind: "message", text: " **world**" }]);
  expect(shot(state).text).toContain("Hello world");
  expect(shot(state).grid.roleOf("world")).toBe("text");
  applySettings(state, resolve({ theme: { glyphs: { prompt: ">" } } }).settings);
  feed(state, "s1", [{ agent: "a1", id: "m1", kind: "message", text: "\n\n```\ncode\n```" }]);
  expect(shot(state).text).toContain("│ code");
  applySettings(state, resolve({ theme: { glyphs: { codeRule: "┃" } } }).settings);
  expect(shot(state).text).toContain("┃ code");
});

test("hostile Markdown stays linear: long space runs in headings, unclosed brackets, rules, tables", () => {
  const cases = [
    `# a${" ".repeat(20000)}b`,
    `# a${" ".repeat(20000)}${"#".repeat(20000)}x`,
    "[".repeat(40000),
    `[a](${"[".repeat(40000)}`,
    "<http://".repeat(10000),
    "`".repeat(40000),
    `- - -${" ".repeat(20000)}x`,
    `a|b\n|-${" ".repeat(20000)}x`,
    `a|b\n${"|-".repeat(20000)}x`,
    "*_".repeat(20000),
    `1. ${" ".repeat(20000)}x`,
    `\`\`\`${" ".repeat(20000)}x`,
  ];
  for (const text of cases) expect(timed(() => markdown(text, 80, glyphs))).toBeLessThan(250);
  expect(
    markdown("## Title ##", 40, glyphs)[0]!
      .map((s) => s.text)
      .join(""),
  ).toBe("Title");
  expect(
    markdown("#   spaced   #  ", 40, glyphs)[0]!
      .map((s) => s.text)
      .join(""),
  ).toBe("spaced");
  expect(
    markdown("#nospace", 40, glyphs)[0]!
      .map((s) => s.text)
      .join(""),
  ).toBe("#nospace");
  expect(
    markdown("# C#", 40, glyphs)[0]!
      .map((s) => s.text)
      .join(""),
  ).toBe("C#");
  expect(markdown("a\n\n* * *\n\nb", 40, glyphs)[2]![0]!.text).toBe("─".repeat(40));
  expect(markdown("| a | b |\n|:--|--:|\n| 1 | 2 |", 40, glyphs)).toHaveLength(5);
  expect(inline("see [docs](http://x) and [b] (c) <https://y>").map((s) => s.text)).toEqual([
    "see ",
    "docs",
    " http://x",
    " and [b] (c) ",
    "https://y",
  ]);
  expect(inline("[[a](u)").map((s) => s.text)).toEqual(["[", "a", " u"]);
});

function big(state: ReturnType<typeof testState>) {
  const out = Array.from({ length: 100_000 }, (_, i) => `line ${i} ${"x".repeat(40)}`).join("\n");
  opened(state, session("s1", `${HOME}/x`, "x", 1));
  feed(state, "s1", [
    { type: "prompt", agent: "a1", text: "go" },
    { type: "tool_call", agent: "a1", call: "c1", name: "Bash", title: "Bash: big", input: { command: "big" } },
    { type: "tool_result", agent: "a1", call: "c1", ok: true, text: out },
    { type: "tool_call", agent: "a1", call: "c2", name: "Bash", title: "Bash: big again", input: { command: "big" } },
    { type: "tool_result", agent: "a1", call: "c2", ok: true, text: out },
    {
      type: "message",
      agent: "a1",
      id: "m1",
      text: Array.from({ length: 2000 }, (_, i) => `paragraph ${i} with some words`).join("\n\n"),
    },
  ] as EventBody[]);
}

test("a frame and a keystroke cost what is on screen, not the whole transcript or prompt", () => {
  const state = testState(120, 40);
  big(state);
  state.views.get("s1")!.expanded.add("c1");
  state.editor = {
    text: Array.from({ length: 20_000 }, (_, i) => `pasted ${i} ${"y".repeat(40)}`).join("\n"),
    cursor: 0,
  };
  state.editor.cursor = state.editor.text.length;
  expect(state.editor.text.length).toBeGreaterThan(1_000_000);
  frame(state);
  const frames = Array.from({ length: 5 }, () => timed(() => frame(state)));
  expect(Math.min(...frames)).toBeLessThan(30);
  const keys = Array.from({ length: 5 }, () =>
    timed(() => {
      handle(state, { type: "key", key: key("a", { text: "a" }) });
      frame(state);
    }),
  );
  expect(Math.min(...keys)).toBeLessThan(30);
  for (const name of ["left", "backspace", "up"])
    expect(
      timed(() => {
        handle(state, { type: "key", key: key(name) });
        return frame(state);
      }),
    ).toBeLessThan(60);
  expect(timed(() => handle(state, { type: "key", key: key("o", { ctrl: true }) }))).toBeLessThan(100);
});

test("an expanded result is capped before it is formatted", () => {
  const state = testState(120, 40);
  big(state);
  frame(state);
  state.views.get("s1")!.expanded.add("c1");
  expect(timed(() => frame(state))).toBeLessThan(60);
  const rows = transcriptWindow(state, geometry(state)).rows.map((r) => r.line.map((s) => s.text).join(""));
  expect(rows).toContain("  … 99970 more lines");
});

test("a paste split across slow reads stays one paste. Its newlines never send", () => {
  const r = reader();
  expect(r.feed("ab\x1b[200~first line\nsec")).toEqual([
    { type: "key", key: key("a", { text: "a" }) },
    { type: "key", key: key("b", { text: "b" }) },
  ]);
  expect(r.waiting()).toBe(false);
  expect(r.flush()).toEqual([]);
  expect(r.feed("ond\r\nthird\x1b[20")).toEqual([]);
  expect(r.flush()).toEqual([]);
  expect(r.feed("1~x")).toEqual([
    { type: "paste", text: "first line\nsecond\nthird" },
    { type: "key", key: key("x", { text: "x" }) },
  ]);
  expect(r.feed("\x1b")).toEqual([]);
  expect(r.waiting()).toBe(true);
  expect(r.flush()).toEqual([{ type: "key", key: key("escape") }]);
  const small = reader(10);
  expect(small.feed(`\x1b[200~${"z".repeat(20)}`)).toEqual([{ type: "paste", text: "z".repeat(15) }]);
  expect(small.feed("zz\x1b[201~")).toEqual([{ type: "paste", text: "z".repeat(7) }]);
});

test("graphics detection follows the documented replies", () => {
  expect(QUERY).toBe("\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\\x1b_Ga=q,i=32,e=T,U=1\x1b\\");
  expect(graphicsReply("i=32,e=T,U=1;OK")).toEqual({ keys: { i: "32", e: "T", U: "1" }, message: "OK" });
  expect(graphicsSupport(["i=31;OK", "i=32,U=1,e=T;OK"], "xterm-256color")).toBe(true);
  expect(graphicsSupport(["i=31;OK", "i=32,e=T;OK"], "xterm-kitty")).toBe(false);
  expect(graphicsSupport(["i=31;OK", "i=32;EINVAL:unknown key"], "xterm-kitty")).toBe(true);
  expect(graphicsSupport(["i=31;OK"], "xterm-kitty")).toBe(true);
  expect(graphicsSupport(["i=31;OK"], "xterm-256color")).toBe(false);
  expect(graphicsSupport(["i=31;ENODATA:no data"], "xterm-kitty")).toBe(false);
  expect(graphicsSupport([], "xterm-kitty")).toBe(false);
});

test("a rewritten image is a new image. Images out of view are freed and sent again on return", () => {
  const dir = mkdtempSync(join(tmpdir(), "wisp-img-"));
  const path = join(dir, "a.png");
  const png = (w: number) => {
    const b = Buffer.alloc(33);
    b.writeUInt32BE(0x89504e47, 0);
    b.write("IHDR", 12, "ascii");
    b.writeUInt32BE(w, 16);
    b.writeUInt32BE(4, 20);
    return b;
  };
  writeFileSync(path, png(8));
  const first = imageFile(path)!;
  expect(first).toMatchObject({ width: 8, height: 4 });
  writeFileSync(path, Buffer.concat([png(16), Buffer.alloc(10)]));
  const second = imageFile(path)!;
  expect(second.stamp).not.toBe(first.stamp);
  const g = { supported: true, cell: { width: 1, height: 1 }, files: new WeakMap<object, ImageFile>() };
  const a = { path, mime: "image/png" as const };
  const b = { path, mime: "image/png" as const };
  g.files.set(a, first);
  g.files.set(b, second);
  expect(fit(a, g, 80, 20)!.id).not.toBe(fit(b, g, 80, 20)!.id);
  expect(fit(b, g, 80, 20)).toMatchObject({ cols: 16, rows: 4 });

  const sender = imageSender(true);
  const box = (id: number) => ({ id, path, cols: 2, rows: 1 });
  expect(sender.send([box(1), box(2)], 0, 2, 1000)).toContain("a=T");
  expect(sender.send([box(1)], 500, 2, 1000)).toBe("");
  expect(sender.send([box(1)], 1600, 2, 1000)).toBe("\x1b_Ga=d,d=I,q=2,i=2\x1b\\");
  expect(sender.send([box(2)], 1700, 2, 1000)).toContain("a=T,U=1,q=2,f=100,i=2,");
  const out = sender.send([box(3)], 1800, 2, 1000);
  expect(out).toContain("i=3,");
  expect(out).toContain("\x1b_Ga=d,d=I,q=2,i=1\x1b\\");
  expect(out).not.toContain("a=d,d=I,q=2,i=2");
});

test("a code block's rule on the last pane row does not join the separator under it", () => {
  const state = testState(60, 10, { layout: { sidebarShown: false } });
  opened(state, session("s1", `${HOME}/x`, "x", 1));
  feed(state, "s1", [
    { type: "prompt", agent: "a1", text: "go" },
    {
      type: "message",
      agent: "a1",
      id: "m1",
      text: `\`\`\`\n${Array.from({ length: 30 }, (_, i) => `code ${i}`).join("\n")}\n\`\`\``,
    },
  ]);
  state.views.get("s1")!.scroll = { follow: false, top: 5, seen: Number.MAX_SAFE_INTEGER };
  const g = geometry(state);
  const rows = shot(state).grid.rows();
  expect(rows[g.pane.height - 1]).toContain("│ code");
  expect(rows[g.prompt.y - 1]).toBe("─".repeat(60));
});

function fakeConnection(attach: (body: { type: string; session?: string }) => Promise<unknown>) {
  let close!: () => void;
  const closed = new Promise<void>((r) => (close = r));
  const never = {
    // biome-ignore lint/correctness/useYield: an update stream that ends without yielding
    async *[Symbol.asyncIterator]() {
      await closed;
    },
  };
  const conn = {
    welcome: { type: "welcome", user: "ada" },
    limits: {},
    updates: never,
    status: never,
    closed,
    close: () => close(),
    request: (body: { type: string; session?: string }) =>
      body.type === "list_sessions"
        ? Promise.resolve({ sessions: [session("s1", `${HOME}/x`, "x", 1)] })
        : attach(body),
  };
  return { conn: conn as unknown as Connection, close };
}

test("an attach that fails on a replaced connection leaves no error behind", async () => {
  const state = testState();
  let failOld!: (e: Error) => void;
  const first = fakeConnection((body) =>
    body.session === "s1" ? Promise.resolve({}) : new Promise((_, reject) => (failOld = reject)),
  );
  const second = fakeConnection(() => Promise.resolve({}));
  const queue = [first, second];
  let connects = 0;
  const link = startLink(state, {
    connect: async () => {
      connects++;
      return queue.shift()!.conn;
    },
    session: "s1",
    changed: () => {},
  });
  while (state.open !== "s1") await Bun.sleep(5);
  void link.run({ kind: "open", session: "s2" });
  first.close();
  while (connects < 2 || state.connection.state !== "connected") await Bun.sleep(20);
  failOld(new CoreError("internal", "the connection to the core closed"));
  await Bun.sleep(20);
  expect(state.notice?.text ?? "").not.toContain("could not open");
  link.stop();
  second.close();
});

test("a prompt sent while the first connection is being made waits for it instead of being refused", async () => {
  const state = testState();
  state.connection = { state: "connecting" };
  const asked: string[] = [];
  const conn = fakeConnection(async (body) => {
    asked.push(body.type);
    return body.type === "create_session" ? { session: session("s9", `${HOME}/x`, "", 9) } : {};
  });
  const connect = async () => {
    await Bun.sleep(50);
    return conn.conn;
  };
  const link = startLink(state, { connect, changed: () => {} });
  expect(handle(state, typeText("h")) && handle(state, press("enter"))).toEqual([
    { kind: "prompt", session: undefined, cwd: state.cwd, text: "h" },
  ]);
  await link.run({ kind: "prompt", cwd: state.cwd, text: "h" });
  const shown = (t: string) => t !== "core_info" && t !== "list_devices" && t !== "watch_files";
  expect(asked.filter(shown)).toEqual(["create_session", "attach", "prompt"]);
  expect(state.notice).toBeUndefined();
  link.stop();
  conn.close();
});
