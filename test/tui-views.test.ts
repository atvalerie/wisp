import { expect, test } from "bun:test";
import { handle } from "../src/tui/input.ts";
import { key } from "../src/tui/keys.ts";
import { idColor, imageId, PLACEHOLDER } from "../src/tui/kitty.ts";
import { geometry } from "../src/tui/views/frame.ts";
import { meter } from "../src/tui/views/parts.ts";
import { feed, HOME, opened, session, shot, testState } from "./support/tui.ts";

const USAGE = { input: 1200, output: 340, cacheRead: 5000, cacheWrite: 0, costUsd: 0.0123, durationMs: 4200 };

test("empty state: says what to do, and the sidebar marks the folder the new session starts in", () => {
  const s = shot(testState());
  expect(s.text).toMatchSnapshot();
  expect(s.roles).toMatchSnapshot();
  expect(s.text).toContain("enter - start one in ~/Projects/wisp");
  expect(s.grid.roleOf("~/Projects/wisp")).toBe("accent");
});

test("mid-stream: deltas show as they come, an open fence already renders as code", () => {
  const state = testState();
  opened(state, session("s1", `${HOME}/Projects/wisp`, "fix the build", 1));
  feed(state, "s1", [
    { type: "agent_state", agent: "a1", state: "working" },
    { type: "prompt", agent: "a1", text: "why does the build fail?" },
    { kind: "thinking", agent: "a1", id: "k1", text: "The error mentions\nthe linker." },
    { type: "thinking", agent: "a1", id: "k1", text: "The error mentions\nthe linker." },
    { type: "tool_call", agent: "a1", call: "c1", name: "Bash", title: "Run bun test", input: { command: "bun test" } },
    { kind: "message", agent: "a1", id: "m1", text: "It fails because **the" },
    { kind: "message", agent: "a1", id: "m1", text: " linker** cannot find it:\n\n```sh\nld: cannot find -lfoo" },
  ]);
  const s = shot(state);
  expect(s.text).toMatchSnapshot();
  expect(s.roles).toMatchSnapshot();
  expect(s.text).toContain("│ ld: cannot find -lfoo");
  expect(s.grid.roleOf("⠋ Run bun test")).toBe("accent");
  expect(s.grid.roleOf(" ada ")).toBe("onAccent/accent2");
  expect(s.grid.roleOf(" opus-4-5 ")).toBe("onAccent/modelOpus");
  expect(s.text).toContain("⠋ working");
});

test("a finished turn: a tool call, a failed call, a nested call, and the end line", () => {
  const state = testState();
  opened(state, session("s1", `${HOME}/Projects/wisp`, "tidy up", 1), "claude-sonnet-4-5");
  feed(state, "s1", [
    { type: "prompt", agent: "a1", text: "tidy up" },
    {
      type: "tool_call",
      agent: "a1",
      call: "c1",
      name: "Read",
      title: "Read src/main.ts",
      input: { file_path: "src/main.ts" },
    },
    { type: "tool_result", agent: "a1", call: "c1", ok: true, text: "line 1\nline 2\nline 3" },
    { type: "tool_call", agent: "a1", call: "c2", name: "Bash", title: "Run make", input: { command: "make" } },
    { type: "tool_result", agent: "a1", call: "c2", ok: false, text: "make: *** No targets specified" },
    { type: "tool_call", agent: "a1", call: "c3", name: "Agent", title: "Agent: look for dead code", input: {} },
    { type: "tool_call", agent: "a1", call: "c4", name: "Grep", title: "Grep TODO", input: {}, parent: "c3" },
    { type: "tool_result", agent: "a1", call: "c4", ok: true, text: "3 matches" },
    { type: "message", agent: "a1", id: "s1", text: "Nothing dead.", parent: "c3" },
    { type: "tool_result", agent: "a1", call: "c3", ok: true, text: "Nothing dead." },
    { type: "message", agent: "a1", id: "m1", text: "All tidy. Removed *two* files." },
    { type: "turn_ended", agent: "a1", reason: "completed", usage: USAGE },
  ]);
  const s = shot(state);
  expect(s.text).toMatchSnapshot();
  expect(s.roles).toMatchSnapshot();
  expect(s.text).toContain("▶ Read src/main.ts   3 lines");
  expect(s.grid.roleOf("Run make")).toBe("error");
  expect(s.text).toContain("│ ▶ Grep TODO   1 match");
  expect(s.grid.roleOf("4.2s")).toBe("textMute");
  expect(s.text).toContain("4.2s   6.2k in  340 out   $0.0123");
  expect(s.grid.roleOf(" sonnet-4-5 ")).toBe("onAccent/modelSonnet");

  handle(state, { type: "key", key: key("o", { ctrl: true }) });
  expect(shot(state).text).toContain("│ ▼ Grep TODO");
  handle(state, { type: "mouse", button: "left", release: false, x: 40, y: 2 });
  handle(state, { type: "mouse", button: "left", release: true, x: 40, y: 2 });
  const open = shot(state).text;
  expect(open).toContain("▼ Read src/main.ts");
  expect(open).toContain(
    "│ ▼ Read src/main.ts\n                           │   src/main.ts\n                           │   │ ts\n                           │   │ line 1",
  );
  expect(open).toContain("line 3");
});

test("an open question is a warn block with its keys, and the prompt box shows the keys", () => {
  const state = testState();
  opened(state, session("s1", `${HOME}/Projects/wisp`, "write", 1));
  feed(state, "s1", [
    { type: "prompt", agent: "a1", text: "write hello" },
    { type: "tool_call", agent: "a1", call: "c1", name: "Write", title: "Write hello.txt", input: {} },
    {
      type: "asked",
      agent: "a1",
      ask: "q1",
      call: "c1",
      title: "Write hello.txt",
      choices: [
        { id: "allow", label: "Allow", kind: "allow" },
        { id: "always", label: "Always allow", kind: "allow_always" },
        { id: "reject", label: "Reject", kind: "reject" },
      ],
    },
  ]);
  const s = shot(state);
  expect(s.text).toMatchSnapshot();
  expect(s.roles).toMatchSnapshot();
  const block = s.text.split("\n").find((l) => l.includes("? Write hello.txt"))!;
  expect(block).toContain("│ ? Write hello.txt");
  expect(s.grid.roleOf("│ ? Write")).toBe("warn");
  expect(s.line(30)).toContain("? Write hello.txt   y Allow   a Always allow   n Reject");
  expect(s.grid.roleOf("waiting for you")).toBe("warn");
  expect(handle(state, { type: "key", key: key("a", { text: "a" }) })).toEqual([
    { kind: "answer", session: "s1", ask: "q1", choice: "always" },
  ]);
  expect(state.editor.text).toBe("");
});

test("a narrow terminal drops the sidebar and wraps to the pane. A tiny one says so", () => {
  const state = testState(40, 14);
  opened(state, session("s1", `${HOME}/Projects/wisp`, "narrow", 1));
  feed(state, "s1", [
    { type: "prompt", agent: "a1", text: "explain the renderer in a few words please" },
    {
      type: "message",
      agent: "a1",
      id: "m1",
      text: "It diffs a grid of cells and writes only what changed, inside synchronized output.",
    },
    { type: "turn_ended", agent: "a1", reason: "cancelled", usage: USAGE },
  ]);
  const s = shot(state);
  expect(s.text).toMatchSnapshot();
  for (const row of s.grid.rows()) expect(Bun.stringWidth(row)).toBe(40);
  expect(s.text).not.toContain("narrow\n");
  expect(s.text).toContain("cancelled");
  expect(shot(testState(20, 4)).text.trim()).toBe("wisp needs 24×6");
});

test("the sidebar: three sessions in two folders, one working, one waiting, the open one active", () => {
  const state = testState(110, 16);
  const wisp = `${HOME}/Projects/wisp`;
  opened(state, session("s1", wisp, "renderer", 3));
  state.sessions.push(
    session("s2", wisp, "kitty images", 2, "working"),
    session("s3", `${HOME}/dotfiles`, "theme tweak", 1),
  );
  feed(state, "s3", [
    { type: "session_created", cwd: `${HOME}/dotfiles`, title: "theme tweak" },
    { type: "agent_added", agent: "a1", backend: "claude" },
    { type: "prompt", agent: "a1", text: "edit" },
    {
      type: "asked",
      agent: "a1",
      ask: "q",
      call: "c",
      title: "Edit theme.conf",
      choices: [{ id: "allow", label: "Allow", kind: "allow" }],
    },
  ]);
  const s = shot(state);
  expect(s.text).toMatchSnapshot();
  expect(s.roles).toMatchSnapshot();
  const side = s.grid.rows().map((r) => r.slice(0, 27).trimEnd());
  expect(side.slice(0, 7)).toEqual([
    " this machine  (here)",
    "   ~/Projects/wisp",
    "     ▌ renderer",
    "     ⠋ kitty images",
    "   ~/dotfiles",
    "     ? theme tweak",
    "",
  ]);
  expect(s.grid.roleOf("renderer")).toBe("accent");
  expect(s.grid.roleOf("? theme tweak")).toBe("warn");
  expect(s.grid.roleOf("⠋ kitty")).toBe("accent");
  expect(s.grid.roleOf("wisp")).toBe("textMute");
});

test("scrolled up, the view stays put as text arrives and says there is more below", () => {
  const state = testState(80, 12);
  opened(state, session("s1", `${HOME}/x`, "long", 1));
  feed(state, "s1", [{ type: "prompt", agent: "a1", text: "count" }]);
  for (let i = 0; i < 30; i++) feed(state, "s1", [{ type: "message", agent: "a1", id: `m${i}`, text: `line ${i}` }]);
  handle(state, { type: "key", key: key("pageup") });
  const before = shot(state).text;
  feed(state, "s1", [{ type: "message", agent: "a1", id: "m99", text: "late" }]);
  const after = shot(state);
  expect(after.text.split("\n").slice(0, 5)).toEqual(before.split("\n").slice(0, 5));
  // In the middle of the rule over the prompt box, where a click goes to the end.
  const lines = after.text.split("\n");
  const y = lines.findIndex((l) => l.includes("↓ new below"));
  const x = lines[y]!.indexOf("↓ new below");
  expect(y).toBe(geometry(state).promptTop - 1);
  expect(Math.abs(x + 5 - (80 + geometry(state).prompt.x) / 2)).toBeLessThan(4);
  handle(state, { type: "mouse", button: "left", release: false, x, y });
  expect(shot(state).text).toContain("late");
  expect(shot(state).text).not.toContain("new below");
  handle(state, { type: "key", key: key("pageup") });
  feed(state, "s1", [{ type: "message", agent: "a1", id: "m100", text: "later" }]);
  expect(shot(state).text).toContain("↓ new below");
  handle(state, { type: "key", key: key("end", { ctrl: true }) });
  expect(shot(state).text).toContain("later");
  expect(shot(state).text).not.toContain("new below");
});

test("images: a placeholder line without graphics, Unicode placeholders with the id colour with them", () => {
  const state = testState(80, 20);
  opened(state, session("s1", `${HOME}/x`, "img", 1));
  const image = { path: "/tmp/shot.png", mime: "image/png", width: 160, height: 64 };
  feed(state, "s1", [
    { type: "prompt", agent: "a1", text: "screenshot" },
    { type: "tool_call", agent: "a1", call: "c1", name: "Shot", title: "Take a screenshot", input: {} },
    { type: "tool_result", agent: "a1", call: "c1", ok: true, text: "ok", images: [image] },
  ]);
  handle(state, { type: "key", key: key("o", { ctrl: true }) });
  expect(shot(state).text).toContain("image 160×64  /tmp/shot.png");
  state.graphics = { supported: true, cell: { width: 8, height: 16 }, files: new WeakMap() };
  const s = shot(state);
  const rows = s.grid.rows().filter((r) => r.includes(PLACEHOLDER));
  expect(rows).toHaveLength(4);
  const i = s.grid.chars.findIndex((c) => c.startsWith(PLACEHOLDER));
  expect(s.grid.fg[i]).toBe(idColor(imageId("/tmp/shot.png")));
  expect(s.grid.chars[i]).toBe(`${PLACEHOLDER}̅̅`);
  expect(s.grid.chars[i + 1]).toBe(`${PLACEHOLDER}̅̍`);
});

test("the meter: used cells grey on the left, what is left coloured by how much", () => {
  const { glyphs } = testState().settings;
  expect(meter(0.73, glyphs)).toEqual({
    spans: [
      { text: "━━━", style: { fg: "meterSpent" } },
      { text: "━━━━━━━", style: { fg: "success" } },
    ],
    role: "success",
  });
  expect(meter(0.3, glyphs).spans.map((s) => s.style!.fg)).toEqual(["meterSpent", "warn"]);
  expect(meter(0, glyphs).spans).toEqual([{ text: "━━━━━━━━━━", style: { fg: "meterSpent" } }]);
  expect(meter(0.3, glyphs, false).spans.map((s) => s.style!.fg)).toEqual(["warn", "meterSpent"]);
});

const CHOICES = [
  { id: "allow", label: "Allow", kind: "allow" as const },
  { id: "always", label: "Always allow", kind: "allow_always" as const },
  { id: "reject", label: "Reject", kind: "reject" as const },
];

function ownersTurn(rejectBash: boolean) {
  const state = testState(110, 24);
  opened(state, session("s1", `${HOME}/Projects/wisp`, "hi", 1));
  feed(state, "s1", [
    { type: "prompt", agent: "a1", text: "write hi.sh that prints hi, and run it" },
    { type: "message", agent: "a1", id: "m0", text: "I'll write the script and run it." },
    {
      type: "tool_call",
      agent: "a1",
      call: "c1",
      name: "Write",
      title: "Write hi.sh",
      input: { file_path: "/home/ada/hi.sh", content: "echo hi\n" },
    },
    { type: "asked", agent: "a1", ask: "q1", call: "c1", title: "Write hi.sh", choices: CHOICES },
    { type: "answered", agent: "a1", ask: "q1", choice: "allow" },
    {
      type: "tool_result",
      agent: "a1",
      call: "c1",
      ok: true,
      text: "File created successfully at: /home/ada/hi.sh (file state is current in your context — no need to Read it back)",
    },
    { type: "tool_call", agent: "a1", call: "c2", name: "Read", title: "Read hi.sh", input: {} },
    { type: "tool_result", agent: "a1", call: "c2", ok: true, text: "1\techo hi\n2\t" },
    {
      type: "tool_call",
      agent: "a1",
      call: "c3",
      name: "Bash",
      title: "Bash: chmod +x /home/ada/hi.sh && /home/ada/hi.sh",
      input: {},
    },
    {
      type: "asked",
      agent: "a1",
      ask: "q3",
      call: "c3",
      title: "Bash: chmod +x /home/ada/hi.sh && /home/ada/hi.sh",
      choices: CHOICES,
    },
    { type: "answered", agent: "a1", ask: "q3", choice: rejectBash ? "reject" : "allow" },
    {
      type: "tool_result",
      agent: "a1",
      call: "c3",
      ok: !rejectBash,
      text: rejectBash ? "The user doesn't want to proceed with this tool use." : "hi",
    },
    { type: "message", agent: "a1", id: "m1", text: "Done. The script:\n\n```sh\necho hi\n```" },
    { type: "turn_ended", agent: "a1", reason: "completed", usage: USAGE },
  ]);
  return state;
}

test("spacing: calls in a run sit together, text and the end line are set apart. Answers fold into their calls", () => {
  const s = shot(ownersTurn(false));
  expect(s.text).toMatchSnapshot();
  const rows = s.grid.rows().map((r) => r.slice(29).trimEnd());
  const at = rows.indexOf("▶ Write hi.sh");
  expect(rows.slice(at - 2, at + 6)).toEqual([
    "I'll write the script and run it.",
    "",
    "▶ Write hi.sh",
    "▶ Read hi.sh   2 lines",
    "▶ Bash: chmod +x /home/ada/hi.sh && /home/ada/hi.sh   hi",
    "",
    "Done. The script:",
    "",
  ]);
  expect(s.text).not.toContain("? Write");
  expect(s.text).not.toContain("Allow");
});

test("a rejected call reads as rejected by the person, in warn, not as a failure", () => {
  const s = shot(ownersTurn(true));
  expect(s.text).toMatchSnapshot();
  expect(s.text).toContain("▶ Bash: chmod +x /home/ada/hi.sh && /home/ada/hi.sh   rejected by you");
  expect(s.grid.roleOf("rejected by you")).toBe("warn");
  expect(s.grid.roleOf("Bash: chmod")).toBe("textDim");
  expect(s.text).not.toContain("doesn't want");
});

test("an open question sits right under its call. A withdrawn one is a dim word on the call", () => {
  const state = testState(110, 20);
  opened(state, session("s1", `${HOME}/x`, "q", 1));
  feed(state, "s1", [
    { type: "prompt", agent: "a1", text: "two things" },
    {
      type: "tool_call",
      agent: "a1",
      call: "c1",
      name: "Edit",
      title: "Edit a.ts",
      input: { old_string: "a\nb", new_string: "c" },
    },
    { type: "tool_result", agent: "a1", call: "c1", ok: true, text: "The file a.ts has been updated." },
    { type: "tool_call", agent: "a1", call: "c2", name: "Bash", title: "Bash: rm -rf build", input: {} },
    { type: "asked", agent: "a1", ask: "q2", call: "c2", title: "Bash: rm -rf build", choices: CHOICES },
  ]);
  const s = shot(state);
  expect(s.text).toMatchSnapshot();
  const rows = s.grid.rows().map((r) => r.slice(29).trimEnd());
  const at = rows.findIndex((r) => r.endsWith("Bash: rm -rf build"));
  expect(rows[at - 1]).toBe("▶ Edit a.ts   +1 −2");
  expect(rows[at + 1]).toBe("│ ? Bash: rm -rf build");
  expect(rows[at + 2]).toBe("│ y Allow   a Always allow   n Reject");
  feed(state, "s1", [
    { type: "answered", agent: "a1", ask: "q2", choice: null },
    { type: "turn_ended", agent: "a1", reason: "cancelled" },
  ]);
  expect(shot(state).text).toContain("Bash: rm -rf build   withdrawn");
});

test("summaries: a table by tool name, the first line otherwise, capped. Failures keep their first line", async () => {
  const { summary } = await import("../src/tui/summaries.ts");
  const g = { plus: "+", minus: "−", times: "×" };
  expect(summary("Write", {}, "File created successfully at: /x", g)).toBe("");
  expect(summary("Edit", { old_string: "a", new_string: "b\nc" }, "updated", g)).toBe("+2 −1");
  expect(summary("Read", {}, "1\ta\n2\tb\n3\tc", g)).toBe("3 lines");
  expect(summary("Bash", {}, "hi", g)).toBe("hi");
  expect(summary("Bash", {}, "a\nb", g)).toBe("2 lines");
  expect(summary("Grep", {}, "Found 4 files\na\nb\nc\nd", g)).toBe("4 files");
  expect(summary("Grep", {}, "a.ts:1:x\nb.ts:2:y", g)).toBe("2 matches");
  expect(summary("Glob", {}, "No files found", g)).toBe("no files");
  expect(summary("mcp__thing", {}, "first\nsecond", g)).toBe("first");
  const state = testState(150, 12);
  opened(state, session("s1", `${HOME}/x`, "q", 1));
  feed(state, "s1", [
    { type: "prompt", agent: "a1", text: "go" },
    { type: "tool_call", agent: "a1", call: "c1", name: "Fetch", title: "Fetch", input: {} },
    { type: "tool_result", agent: "a1", call: "c1", ok: true, text: "x".repeat(100) },
    { type: "tool_call", agent: "a1", call: "c2", name: "Fetch", title: "Fetch again", input: {} },
    { type: "tool_result", agent: "a1", call: "c2", ok: false, text: "e".repeat(100) },
  ]);
  const s = shot(state);
  expect(s.text).toContain(`▶ Fetch   ${"x".repeat(47)}…`);
  expect(s.text).toContain(`▶ Fetch again   ${"e".repeat(71)}…`);
  expect(s.grid.roleOf("eeee")).toBe("error");
});

test("a prompt keeps its line breaks, each line under the same indent", () => {
  const state = testState();
  opened(state, session("s1", `${HOME}/Projects/wisp`, "three lines", 1));
  feed(state, "s1", [{ type: "prompt", agent: "a1", text: "first line\nsecond line\n\nafter a gap" }]);
  const rows = shot(state).text.split("\n");
  const first = rows.findIndex((r) => r.includes("first line"));
  expect(rows[first]).not.toContain("second line");
  expect(rows[first + 1]).toContain("second line");
  expect(rows[first + 3]).toContain("after a gap");
  expect(rows[first + 1]?.indexOf("second line")).toBe(rows[first]?.indexOf("first line") ?? -1);
});

test("thinkingOpen streams thinking in place, and closing the block still hides it", () => {
  const state = testState();
  state.settings = { ...state.settings, layout: { ...state.settings.layout, thinkingOpen: true } };
  opened(state, session("s1", `${HOME}/Projects/wisp`, "fix the build", 1));
  feed(state, "s1", [
    { type: "agent_state", agent: "a1", state: "working" },
    { type: "prompt", agent: "a1", text: "why does the build fail?" },
    { kind: "thinking", agent: "a1", id: "k1", text: "The error mentions\nthe linker." },
  ]);
  expect(shot(state).text).toContain("the linker.");
  state.views.get("s1")!.expanded.add("k1");
  expect(shot(state).text).not.toContain("the linker.");
});
