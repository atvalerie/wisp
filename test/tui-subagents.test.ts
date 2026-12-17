import { expect, test } from "bun:test";
import type { EventBody } from "../src/protocol.ts";
import { handle } from "../src/tui/input.ts";
import { key } from "../src/tui/keys.ts";
import { markOf, openQuestion, type State } from "../src/tui/state.ts";
import { sidebarRows } from "../src/tui/views/sidebar.ts";
import { feed, NOW, opened, session, shot, testState } from "./support/tui.ts";

const a = "a1";
const k = (state: State, name: string, mods: Record<string, boolean> = {}) =>
  handle(state, { type: "key", key: key(name, mods) });
const agentCall = (call: string, title: string, extra: object = {}): EventBody =>
  ({ type: "tool_call", agent: a, call, name: "Agent", title, input: {}, ...extra }) as EventBody;
const started = (subagent: string, description: string, extra: object = {}): EventBody =>
  ({ type: "subagent_started", agent: a, subagent, description, kind: "general-purpose", ...extra }) as EventBody;
const tool = (call: string, title: string, subagent: string, done = false): EventBody[] => [
  { type: "tool_call", agent: a, call, name: "Read", title, input: {}, subagent } as EventBody,
  ...(done ? [{ type: "tool_result", agent: a, call, ok: true, text: "12 lines", subagent } as EventBody] : []),
];
const said = (id: string, text: string, subagent?: string): EventBody =>
  ({ type: "message", agent: a, id, text, ...(subagent ? { subagent } : {}) }) as EventBody;
const done = (subagent: string, summary: string): EventBody =>
  ({
    type: "subagent_ended",
    agent: a,
    subagent,
    outcome: "completed",
    summary,
    model: "claude-haiku-4-5",
    usage: { tokens: 18_400, toolUses: 6, durationMs: 41_000 },
  }) as EventBody;

/** A turn with two subagents side by side: one still reading, one done with a report. */
function two(): State {
  const state = testState(90, 22);
  opened(state, session("s1", "/home/ada/Projects/wisp", "Look around", NOW));
  feed(state, "s1", [
    { type: "prompt", agent: a, text: "find where pairing and push are handled" } as EventBody,
    agentCall("c1", "Pairing", {
      input: {
        description: "Pairing",
        prompt: "Find where **pairing** is handled.\nList the files and say what each does.",
      },
    }),
    agentCall("c2", "Push"),
    started("p1", "Find where pairing is handled", { call: "c1" }),
    started("p2", "Find where push is handled", { call: "c2", kind: "Explore" }),
    ...tool("r1", "Read src/client/channel.ts", "p1", true),
    ...tool("r2", "Read src/web/push.ts", "p2", true),
    ...tool("r3", "Read src/wire/pairing.ts", "p1"),
    said(
      "m2",
      "Push lives in src/web/push.ts and the worker in src/web/worker.ts, with the core side in src/core/push.ts.",
      "p2",
    ),
    done(
      "p2",
      "Push lives in src/web/push.ts, the worker in src/web/worker.ts, and the core side in src/core/push.ts, which signs with VAPID.",
    ),
  ]);
  return state;
}

test("two subagents side by side, collapsed: one says what it does now, the other its report and what it spent", () => {
  const state = two();
  expect(shot(state).text).toMatchSnapshot();
  expect(shot(state).text).toContain("1 subagent");
});

test("ctrl+g reads the running subagent in the pane, steps reach its parent, and open blocks stay short", () => {
  const state = two();
  feed(state, "s1", [
    agentCall("c3", "Deeper", { subagent: "p1" }),
    started("n1", "Check the ticket format", { call: "c3", parent: "p1" }),
    ...tool("r4", "Read src/wire/ticket.ts", "n1", true),
    said("m3", "Tickets are base64url of the addresses and key.", "n1"),
  ]);
  k(state, "g", { ctrl: true });
  expect(state.views.get("s1")?.side?.sub).toBe("n1");
  expect(shot(state).text).toMatchSnapshot();
  k(state, "h", { alt: true });
  expect(shot(state).text).toContain("Check the ticket format");
  expect(shot(state).text).toContain("Read src/wire/pairing.ts");
  k(state, "escape");
  k(state, "g", { alt: true });
  const open = shot(state).text;
  expect(open).toContain("asked to Find where pairing is handled.");
  expect(open).not.toContain("Tickets are base64url");
  k(state, "g", { alt: true });
  expect(shot(state).text).not.toContain("asked to");
});

test("a question from inside a collapsed subagent stands out as a top-level one does, says who asks, and is answered without expanding", () => {
  const state = two();
  feed(state, "s1", [
    {
      type: "tool_call",
      agent: a,
      call: "w1",
      name: "Write",
      title: "Write notes.md",
      input: {},
      subagent: "p1",
    } as EventBody,
    {
      type: "asked",
      agent: a,
      ask: "q1",
      call: "w1",
      title: "Write notes.md",
      choices: [
        { id: "y", label: "Allow", kind: "allow" },
        { id: "n", label: "Reject", kind: "reject" },
      ],
      subagent: "p1",
    } as EventBody,
  ]);
  expect(shot(state).text).toMatchSnapshot();
  expect(openQuestion(state.views.get("s1"))?.ask).toBe("q1");
  expect(markOf(state, state.sessions[0]!)).toBe("waiting");
  expect(k(state, "y")).toEqual([{ kind: "answer", session: "s1", ask: "q1", choice: "y" }]);
});

test("a background subagent still running after its turn ended stays running, and the sidebar marks the session as working", () => {
  const state = two();
  feed(state, "s1", [{ type: "turn_ended", agent: a, reason: "completed" } as EventBody]);
  state.open = undefined;
  expect(markOf(state, state.sessions[0]!)).toBe("working");
  state.open = "s1";
  expect(shot(state).text).toContain("working in the background");
  feed(state, "s1", [said("late", "Found it in src/wire/pairing.ts.", "p1")]);
  expect(shot(state).text).toContain("Found it in src/wire/pairing.ts.");
  expect(sidebarRows(state, 30).some((r) => r.session === "s1")).toBe(true);
});

test("the bar's subagents count can be left out", () => {
  const state = testState(90, 22, { layout: { status: ["model", "state"] } });
  opened(state, session("s1", "/home/ada/Projects/wisp", "Look around", NOW));
  feed(state, "s1", [{ type: "prompt", agent: a, text: "go" } as EventBody, started("p1", "Find things")]);
  expect(shot(state).text).not.toContain("1 subagent");
});

/** A running subagent that told us what it runs, how full its own context is and what it spent. */
function live(state: State, model = "claude-haiku-4-5") {
  const transcript = state.views.get("s1")!.transcript;
  transcript.apply({
    type: "subagent_context",
    session: "s1",
    agent: a,
    subagent: "p1",
    usedTokens: 62_000,
    windowTokens: 200_000,
    model,
  });
  transcript.apply({
    type: "subagent_progress",
    session: "s1",
    agent: a,
    subagent: "p1",
    usage: { tokens: 61_000, toolUses: 8, durationMs: 134_000 },
  });
}

test("an open subagent has a row of its own: model, context, calls and time, as the pane has room", () => {
  const wide = testState(160, 24);
  opened(wide, session("s1", "/home/ada/Projects/wisp", "Look around", NOW));
  feed(wide, "s1", [
    { type: "prompt", agent: a, text: "go" } as EventBody,
    started("p1", "Find where pairing is handled"),
    ...tool("r1", "Read src/wire/pairing.ts", "p1", true),
  ]);
  k(wide, "g", { ctrl: true });
  live(wide);
  const row = shot(wide).text;
  expect(row).toContain("Haiku 4.5");
  expect(row).toContain("62k/200k");
  expect(row).toContain("8 calls");
  expect(row).toContain("2m14s");

  // A narrow pane keeps the model and the context, and gives the rest back to the stream.
  const narrow = testState(120, 24);
  opened(narrow, session("s1", "/home/ada/Projects/wisp", "Look around", NOW));
  feed(narrow, "s1", [
    { type: "prompt", agent: a, text: "go" } as EventBody,
    started("p1", "Find where pairing is handled"),
  ]);
  k(narrow, "g", { ctrl: true });
  live(narrow);
  const small = shot(narrow).text;
  expect(small).toContain("Haiku 4.5");
  expect(small).toContain("62k/200k");
  expect(small).not.toContain("8 calls");
});

test("a finished subagent's row shows its spend, and one never told keeps the pane as it was", () => {
  const state = testState(160, 24);
  opened(state, session("s1", "/home/ada/Projects/wisp", "Look around", NOW));
  feed(state, "s1", [
    { type: "prompt", agent: a, text: "go" } as EventBody,
    started("p1", "Find where pairing is handled"),
    ...tool("r1", "Read src/wire/pairing.ts", "p1", true),
  ]);
  k(state, "g", { ctrl: true });
  const before = shot(state).text;
  expect(before).not.toContain("18k tok");

  feed(state, "s1", [done("p1", "Pairing is in src/wire/pairing.ts.")]);
  const after = shot(state).text;
  expect(after).toContain("18k tok");
  expect(after).toContain("6 calls");
  expect(after).toContain("41.0s");
});
