import { expect, test } from "bun:test";
import type { Connection } from "../src/client/connection.ts";
import type { Result } from "../src/protocol.ts";
import { rewindRequest } from "../src/tui/rewind.ts";
import { applyUpdate, type State } from "../src/tui/state.ts";
import { feed, NOW, shot } from "./support/tui.ts";
import { fakeBackend, press, send, sessionState, typeText } from "./support/tui-pickers.ts";

const POINTS: Extract<Result, { type: "rewind_points" }> = {
  type: "rewind_points",
  points: [
    { seq: 9, at: NOW - 60_000, by: "bea", text: "make it blue\nand round", saved: true },
    { seq: 5, at: NOW - 120_000, by: "ada", text: "hello", saved: false },
  ],
  files: true,
  changed: 2,
  undo: true,
};

/** A core that answers the picker's list with `points`, and keeps every request. */
function core(points = POINTS) {
  const asked: unknown[] = [];
  const c = {
    request: async (body: { type: string }) => {
      asked.push(body);
      return body.type === "rewind_points" ? points : { type: "done" };
    },
  } as unknown as Connection;
  return { c, asked };
}

async function openPicker(state: State, points = POINTS) {
  const { backend } = fakeBackend(state);
  await typeText(state, backend, "/rewind");
  const effects = await send(state, backend, press("enter"));
  expect(effects).toContainEqual({ kind: "rewind" });
  const { c, asked } = core(points);
  await rewindRequest(state, c, { kind: "rewind" });
  return { backend, c, asked };
}

test("/rewind lists the undo, then each prompt newest first with who and when, and asks before overwriting changed files", async () => {
  const state = sessionState();
  const { backend, c, asked } = await openPicker(state);
  expect(state.panel?.kind).toBe("rewind");
  expect(state.panel!.rows!.map((r) => r.label)).toEqual(["Undo the last rewind", "make it blue", "hello"]);
  const s = shot(state);
  expect(s.text).toContain("Rewind");
  expect(s.text).toContain("bea");
  expect(s.text).toContain("files not saved");
  expect(s.text).not.toContain("·");

  await send(state, backend, press("down"));
  await send(state, backend, press("enter"));
  expect(state.panel?.title).toBe("2 files changed since the agents' last turn");
  expect(state.panel!.rows!.map((r) => r.label)).toEqual(["Rewind anyway", "Cancel"]);
  const effects = await send(state, backend, press("enter"));
  expect(state.panel).toBeUndefined();
  const go = effects.find((e) => e.kind === "rewind");
  expect(go).toEqual({ kind: "rewind", request: { type: "rewind", session: "s1", to: 9 } });
  await rewindRequest(state, c, go as never);
  expect(asked.at(-1)).toEqual({ type: "rewind", session: "s1", to: 9 });
  expect(state.notice?.text).toBe("rewound");
});

test("a prompt whose files were not saved rewinds without asking, and the undo row takes the last rewind back", async () => {
  const state = sessionState();
  const { backend } = await openPicker(state);
  await send(state, backend, press("down"));
  await send(state, backend, press("down"));
  const effects = await send(state, backend, press("enter"));
  expect(effects).toContainEqual({ kind: "rewind", request: { type: "rewind", session: "s1", to: 5 } });
  await openPicker(state);
  const undo = await send(state, backend, press("enter"));
  expect(undo).toContainEqual({ kind: "rewind", request: { type: "undo_rewind", session: "s1" } });
});

test("a session whose files are not saved says the rewind is of the conversation only", async () => {
  const state = sessionState();
  await openPicker(state, { ...POINTS, files: false, undo: false, changed: 0 });
  expect(state.panel?.title).toBe("Rewind   conversation only");
  expect(shot(state).text).not.toContain("files not saved");
});

test("the transcript hides what a rewind cut and says who rewound, and the undo brings it back", () => {
  const state = sessionState();
  feed(state, "s1", [
    { type: "prompt", agent: "a1", text: "second" },
    { type: "message", agent: "a1", id: "m2", text: "Two." },
    { type: "turn_ended", agent: "a1", reason: "completed" },
  ]);
  const view = state.views.get("s1")!;
  const second = view.transcript.turns[1]!.seq;
  const by = { kind: "user" as const, name: "bea" };
  const seq = view.lastSeq + 1;
  applyUpdate(state, "s1", {
    type: "event",
    session: "s1",
    event: { seq, at: NOW, by, type: "rewound", to: second, files: true },
  });
  expect(view.transcript.turns.map((t) => t.prompt)).toEqual(["hello"]);
  let text = shot(state).text;
  expect(text).not.toContain("Two.");
  expect(text).toContain("rewound by bea");
  applyUpdate(state, "s1", {
    type: "event",
    session: "s1",
    event: { seq: seq + 1, at: NOW, by, type: "rewind_undone", rewound: seq },
  });
  text = shot(state).text;
  expect(text).toContain("Two.");
  expect(text).toContain("rewind taken back by bea");
});

test("a rewind to the first prompt leaves only its own line", () => {
  const state = sessionState();
  const view = state.views.get("s1")!;
  const first = view.transcript.turns[0]!.seq;
  applyUpdate(state, "s1", {
    type: "event",
    session: "s1",
    event: {
      seq: view.lastSeq + 1,
      at: NOW,
      by: { kind: "user", name: "ada" },
      type: "rewound",
      to: first,
      files: false,
    },
  });
  const text = shot(state).text;
  expect(text).not.toContain("Hi.");
  expect(text).toContain("rewound by ada   conversation only");
});
