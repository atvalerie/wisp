import { expect, test } from "bun:test";
import type { ModelOption } from "../src/protocol.ts";
import type { Backend } from "../src/tui/backend.ts";
import { feed, HOME, opened, session, shot, testState } from "./support/tui.ts";
import { fakeBackend, MODES, press, send, sessionState, typeText } from "./support/tui-pickers.ts";

const usage = { input: 3, output: 5, cacheRead: 0, cacheWrite: 0, costUsd: 0.001, durationMs: 900 };

test("the model pill shows the chosen model, by its name once the list is loaded", async () => {
  const state = sessionState();
  feed(state, "s1", [{ type: "agent_model", agent: "a1", model: "sonnet", resolved: "claude-sonnet-5-5" }]);
  expect(shot(state).line(23)).toContain(" sonnet ");
  const { backend } = fakeBackend(state);
  await send(state, backend, press("p", { alt: true }));
  await send(state, backend, press("escape"));
  expect(shot(state).line(23)).toContain(" Sonnet ");
});

test("the current model row is the one with the chosen id, and resolved only finds it when no id matches", async () => {
  const state = sessionState();
  feed(state, "s1", [{ type: "agent_model", agent: "a1", model: "default", resolved: "claude-sonnet-5-5" }]);
  const { backend } = fakeBackend(state);
  await send(state, backend, press("p", { alt: true }));
  expect(state.panel!.rows!.filter((r) => r.current).map((r) => r.id)).toEqual(["default"]);
  await send(state, backend, press("escape"));
  feed(state, "s1", [{ type: "agent_model", agent: "a1", model: "claude-haiku-5-5" }]);
  await send(state, backend, press("p", { alt: true }));
  expect(state.panel!.rows!.filter((r) => r.current).map((r) => r.id)).toEqual(["haiku"]);
  await send(state, backend, press("escape"));
  const fresh = testState(100, 24);
  opened(fresh, session("s2", `${HOME}/x`, "new", 1));
  fresh.views.get("s2")!.transcript.agents.a1!.model = undefined;
  const other = fakeBackend(fresh);
  await send(fresh, other.backend, press("p", { alt: true }));
  expect(fresh.panel!.rows!.some((r) => r.current)).toBe(false);
});

test("mode names come from the welcome: the pill and shift+tab work before any picker opened", async () => {
  const state = sessionState();
  state.modes = { claude: MODES.map((m) => ({ ...m, name: m.id === "acceptEdits" ? "Accept edits" : m.name })) };
  feed(state, "s1", [{ type: "agent_mode", agent: "a1", mode: "acceptEdits" }]);
  expect(shot(state).line(23)).toContain(" Accept edits ");
  let asked = 0;
  const { backend, calls } = fakeBackend(state);
  const counting: Backend = {
    ...backend,
    options: (id) => {
      asked++;
      return backend.options(id);
    },
  };
  await send(state, counting, press("tab", { shift: true }));
  expect(calls).toEqual([{ mode: "plan" }]);
  expect(asked).toBe(0);
  expect(state.notice?.text).toBe("mode: plan");
});

test("older models sit under a dim heading the selection steps over, and the filter drops the heading", async () => {
  const state = sessionState();
  const { backend } = fakeBackend(state);
  await send(state, backend, press("p", { alt: true }));
  const s = shot(state);
  expect(s.text).toMatchSnapshot();
  expect(s.grid.roleOf("older")).toBe("textMute");
  for (let i = 0; i < 2; i++) await send(state, backend, press("down"));
  expect(state.panel!.selected).toBe(5);
  await send(state, backend, press("up"));
  expect(state.panel!.selected).toBe(3);
  await typeText(state, backend, "4");
  expect(state.panel!.rows!.length).toBe(6);
  expect(shot(state).text).not.toMatch(/│ {3}older\n/);
});

test("the context meter marks where the backend compacts and greys what lies past it", () => {
  const state = testState(100, 12, { layout: { sidebarShown: false, status: ["context"] } });
  opened(state, session("s1", `${HOME}/x`, "x", 1));
  const { glyphs } = state.settings;
  feed(state, "s1", [
    { type: "agent_context", agent: "a1", usedTokens: 200_000, windowTokens: 1_000_000, compactAt: 800_000 },
  ]);
  let line = shot(state).line(11);
  expect(line).toContain(
    `ctx ${glyphs.meterUsed.repeat(2)}${glyphs.meterLeft.repeat(6)}${glyphs.meterMark}${glyphs.meterBeyond}`,
  );
  expect(shot(state).grid.roleOf(glyphs.meterMark)).toBe("text");
  feed(state, "s1", [
    { type: "agent_context", agent: "a1", usedTokens: 900_000, windowTokens: 1_000_000, compactAt: 800_000 },
  ]);
  line = shot(state).line(11);
  expect(line).toContain(`ctx ${glyphs.meterUsed.repeat(8)}${glyphs.meterMark}${glyphs.meterBeyond}`);
  feed(state, "s1", [{ type: "agent_context", agent: "a1", usedTokens: 900_000, windowTokens: 1_000_000 }]);
  expect(shot(state).line(11)).not.toContain(glyphs.meterMark);
});

test("a compaction is a quiet line where it happened, with its trigger and sizes", () => {
  const state = testState(80, 16, { layout: { sidebarShown: false } });
  opened(state, session("s1", `${HOME}/x`, "x", 1));
  feed(state, "s1", [
    { type: "prompt", agent: "a1", text: "build it" },
    { type: "message", agent: "a1", id: "m1", text: "Working on it." },
    { type: "compacted", agent: "a1", auto: true, tokensBefore: 412_000, tokensAfter: 38_000 },
    { type: "message", agent: "a1", id: "m2", text: "Done." },
    { type: "turn_ended", agent: "a1", reason: "completed", usage },
    { type: "prompt", agent: "a1", text: "/compact" },
    { type: "compacted", agent: "a1", auto: false, tokensBefore: 25_652 },
    { type: "turn_ended", agent: "a1", reason: "completed", usage: { ...usage, input: 0, output: 0, costUsd: 0 } },
  ]);
  const s = shot(state);
  expect(s.text).toMatchSnapshot();
  const rows = s.grid.rows().map((r) => r.trimEnd());
  const auto = rows.findIndex((r) => r.includes("compacted automatically"));
  expect(rows[auto]).toContain("412k to 38k");
  expect(auto).toBeGreaterThan(rows.findIndex((r) => r.includes("Working on it.")));
  expect(auto).toBeLessThan(rows.findIndex((r) => r.includes("Done.")));
  expect(rows.some((r) => r.includes("compacted on request") && r.includes("from 26k"))).toBe(true);
  expect(s.grid.roleOf("compacted")).toBe("textMute");
});

test("a compaction the core ran while the session sat idle says so", () => {
  const state = testState(80, 12, { layout: { sidebarShown: false } });
  opened(state, session("s1", `${HOME}/x`, "x", 1));
  feed(state, "s1", [
    { type: "prompt", agent: "a1", text: "build it" },
    { type: "turn_ended", agent: "a1", reason: "completed", usage },
    { type: "prompt", agent: "a1", text: "/compact" },
    { type: "compacted", agent: "a1", auto: false, tokensBefore: 152_000, tokensAfter: 9_000, idle: true },
    { type: "turn_ended", agent: "a1", reason: "completed", usage },
  ]);
  const rows = shot(state)
    .grid.rows()
    .map((r) => r.trimEnd());
  expect(rows.some((r) => r.includes("compacted while idle  152k to 9k"))).toBe(true);
});

test("a turn the agent started itself reads as a quiet line, not as a person's prompt", () => {
  const state = testState(80, 12, { layout: { sidebarShown: false } });
  opened(state, session("s1", `${HOME}/x`, "x", 1));
  feed(state, "s1", [{ type: "message", agent: "a1", id: "x", text: "" }]);
  state.views.get("s1")!.transcript.apply({
    type: "event",
    session: "s1",
    event: {
      seq: 10,
      at: 0,
      by: { kind: "agent", agent: "a1" },
      type: "prompt",
      agent: "a1",
      text: "Background task completed: count",
    },
  });
  state.views.get("s1")!.lastSeq = 10;
  feed(state, "s1", [{ type: "message", agent: "a1", id: "m1", text: "It counted 3." }]);
  const s = shot(state);
  expect(s.line(0)).toBe(" Background task completed: count");
  expect(s.grid.roleOf("Background task")).toBe("textMute");
  expect(s.text).not.toContain(" a1 ");
  expect(s.text).toContain("It counted 3.");
});

test("a late subagent message redraws the older turn that holds its call", () => {
  const state = testState(80, 20, { layout: { sidebarShown: false } });
  opened(state, session("s1", `${HOME}/x`, "x", 1));
  feed(state, "s1", [
    { type: "prompt", agent: "a1", text: "count in the background" },
    { type: "tool_call", agent: "a1", call: "b1", name: "Agent", title: "Agent: count", input: {} },
    { type: "tool_result", agent: "a1", call: "b1", ok: true, text: "Async agent launched successfully." },
    { type: "turn_ended", agent: "a1", reason: "completed", usage },
    { type: "prompt", agent: "a1", text: "meanwhile" },
    { type: "message", agent: "a1", id: "m2", text: "Sure." },
    { type: "turn_ended", agent: "a1", reason: "completed", usage },
  ]);
  const before = shot(state).text;
  expect(before).not.toContain("counted to three");
  feed(state, "s1", [{ type: "message", agent: "a1", id: "s1", text: "counted to three", parent: "b1" }]);
  const rows = shot(state)
    .grid.rows()
    .map((r) => r.trimEnd());
  const late = rows.findIndex((r) => r.includes("counted to three"));
  expect(late).toBeGreaterThan(rows.findIndex((r) => r.includes("Agent: count")));
  expect(late).toBeLessThan(rows.findIndex((r) => r.includes("meanwhile")));
});

const CATALOG: ModelOption[] = [
  {
    id: "default",
    name: "Default",
    description: "Sonnet 5.5 · the default",
    efforts: [],
    resolved: "claude-sonnet-5-5",
  },
  {
    id: "opus",
    name: "Opus",
    description: "Opus 5.5 · the most capable",
    efforts: [],
    resolved: "claude-opus-5-5",
    note: "Leaves Dec 17",
  },
  { id: "claude-opus-4-1-20250805", name: "Opus 4.1", description: "an older Opus", efforts: [], overflow: true },
  {
    id: "claude-mythos-5-2",
    name: "Mythos 5.2",
    description: "",
    efforts: [],
    overflow: true,
    program: true,
    badge: "CVP: Defense Access",
  },
  {
    id: "claude-mythos-5-2-1m",
    name: "Mythos 5.2 1M",
    description: "Mythos with a long context",
    efforts: [],
    overflow: true,
    program: true,
    badge: "CVP: Defense Access",
    note: "Leaves Dec 17",
  },
];

test("program models sit after the main rows and above older ones, with their badge and note shown quietly", async () => {
  const state = sessionState(130, 24);
  const { backend } = fakeBackend(state, CATALOG);
  await send(state, backend, press("p", { alt: true }));
  const s = shot(state);
  expect(s.text).toMatchSnapshot();
  const rows = s.grid.rows().map((r) => r.trimEnd());
  const at = (text: string) => rows.findIndex((r) => r.includes(text));
  expect(at("Mythos 5.2   ")).toBeGreaterThan(at("Opus   "));
  expect(at("Mythos 5.2 1M")).toBeLessThan(at("│   older"));
  expect(at("│   older")).toBeLessThan(at("Opus 4.1"));
  expect(rows[at("Mythos 5.2   ")]).toMatch(/Mythos 5\.2 {6}CVP: Defense Access$/);
  expect(rows[at("Mythos 5.2 1M")]).toContain("Mythos with a long context   CVP: Defense Access   Leaves Dec 17");
  expect(rows[at("Opus     ")]).toContain("the most capable   Leaves Dec 17");
  expect(s.grid.roleOf("CVP: Defense Access")).toBe("textDim");
  expect(s.text.toLowerCase()).not.toContain("early");
});

test("on a narrow picker the description gives way before the badge", async () => {
  const state = sessionState(60, 24);
  state.sidebar = false;
  const { backend } = fakeBackend(state, CATALOG);
  await send(state, backend, press("p", { alt: true }));
  const row = shot(state)
    .grid.rows()
    .find((r) => r.includes("Mythos 5.2 1M"))!
    .trimEnd();
  expect(row).toContain("CVP: Defense Access   Leaves Dec 17");
  expect(row).not.toContain("long context");
});

test("/clear starts a fresh session like the open one and opens it, and is never sent to the backend", async () => {
  const state = sessionState();
  const { backend } = fakeBackend(state);
  await typeText(state, backend, "/clear");
  expect(state.panel!.rows!.filter((r) => r.label === "/clear")).toHaveLength(1);
  const effects = await send(state, backend, press("enter"));
  expect(effects).toEqual([{ kind: "create", cwd: `${HOME}/x`, like: "s1" }]);
  expect(state.editor.text).toBe("");
  state.panel = undefined;
  state.editor = { text: "/clear", cursor: 6 };
  state.slashDismissed = "/clear";
  expect(await send(state, backend, press("enter"))).toEqual([{ kind: "create", cwd: `${HOME}/x`, like: "s1" }]);
  state.open = undefined;
  state.editor = { text: "/clear", cursor: 6 };
  expect(await send(state, backend, press("enter"))).toEqual([]);
  expect(state.open).toBeUndefined();
});

test("what woke the agent is one row, however long the command in it", () => {
  const state = testState(60, 12, { layout: { sidebarShown: false } });
  opened(state, session("s1", `${HOME}/x`, "x", 1));
  feed(state, "s1", [{ type: "message", agent: "a1", id: "x", text: "" }]);
  state.views.get("s1")!.transcript.apply({
    type: "event",
    session: "s1",
    event: {
      seq: 10,
      at: 0,
      by: { kind: "agent", agent: "a1" },
      type: "prompt",
      agent: "a1",
      text: `Background task completed: cd /tmp; for r in ${"repo ".repeat(60)}\ndo echo $r; done`,
    },
  });
  state.views.get("s1")!.lastSeq = 10;
  feed(state, "s1", [{ type: "message", agent: "a1", id: "m1", text: "Done." }]);
  const s = shot(state);
  expect(s.line(0)).toStartWith(" Background task completed: cd /tmp; for r in repo");
  expect(s.line(0)).toEndWith("…");
  expect(s.line(1)).not.toContain("repo");
});
