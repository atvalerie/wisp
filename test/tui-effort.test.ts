import { expect, test } from "bun:test";
import { shot } from "./support/tui.ts";
import { fakeBackend, MODELS, press, send, sessionState, typeText } from "./support/tui-pickers.ts";

const labels = (rows: { label: string; heading?: boolean }[] | undefined) =>
  (rows ?? []).map((r) => (r.heading ? "--" : r.label));

test("/effort lists the model's levels with a few words, the current marked, and ultracode apart", async () => {
  const state = sessionState(120, 24);
  const { backend, calls } = fakeBackend(state);
  await typeText(state, backend, "/effort");
  await send(state, backend, press("enter"));
  expect(state.panel?.kind).toBe("effort");
  expect(labels(state.panel?.rows)).toEqual(["default", "low", "medium", "high", "--", "ultracode"]);
  expect(state.panel!.rows!.find((r) => r.current)?.label).toBe("default");
  const s = shot(state).text;
  expect(s).toContain("quick, fewer tool calls");
  expect(s).toContain("uses much more of the plan");
  expect(s).toContain("off");

  await typeText(state, backend, "high");
  await send(state, backend, press("enter"));
  expect(calls).toEqual([{ effort: "high" }]);
  expect(state.panel).toBeUndefined();

  await typeText(state, backend, "/effort");
  await send(state, backend, press("enter"));
  expect(state.panel!.rows!.find((r) => r.current)?.label).toBe("high");
  await typeText(state, backend, "ultra");
  await send(state, backend, press("enter"));
  expect(calls.at(-1)).toEqual({ ultracode: true });
  expect(shot(state).text).toContain("high ultracode");

  // Esc closes and changes nothing.
  await typeText(state, backend, "/effort");
  await send(state, backend, press("enter"));
  expect(state.panel!.rows!.at(-1)!.tags).toEqual(["on"]);
  await send(state, backend, press("escape"));
  expect(state.panel).toBeUndefined();
  expect(calls).toHaveLength(2);
});

test("/effort LEVEL sets it at once, and a word that is no level says so", async () => {
  const state = sessionState();
  const { backend, calls } = fakeBackend(state);
  await typeText(state, backend, "/effort low");
  await send(state, backend, press("enter"));
  expect(calls).toEqual([{ effort: "low" }]);
  await typeText(state, backend, "/effort default");
  await send(state, backend, press("enter"));
  expect(calls.at(-1)).toEqual({ effort: null });
  await typeText(state, backend, "/effort loud");
  await send(state, backend, press("enter"));
  expect(calls).toHaveLength(2);
  expect(state.notice?.text).toBe("no effort loud");
});

test("a model without levels lists none, and a session on another computer has no ultracode", async () => {
  const state = sessionState();
  const { backend } = fakeBackend(
    state,
    MODELS.map((m) => (m.id === "sonnet" ? { ...m, efforts: [] } : m)),
  );
  await typeText(state, backend, "/effort");
  await send(state, backend, press("enter"));
  expect(labels(state.panel?.rows)).toEqual(["--", "ultracode"]);
  await send(state, backend, press("escape"));

  state.views.get("s1")!.transcript.worker = { name: "box", os: "linux" };
  await typeText(state, backend, "/effort");
  await send(state, backend, press("enter"));
  expect(labels(state.panel?.rows)).toEqual([]);
});

test("Codex has no ultracode, and /effort knows its model's own levels", async () => {
  const state = sessionState();
  const agent = Object.values(state.views.get(state.open!)!.transcript.agents)[0]!;
  agent.backend = "codex";
  agent.model = "gpt-big";
  const { backend, calls } = fakeBackend(state, [
    { id: "gpt-big", name: "GPT Big", description: "", efforts: ["low", "ultra"] },
  ]);
  await typeText(state, backend, "/effort");
  await send(state, backend, press("enter"));
  expect(labels(state.panel?.rows)).toEqual(["default", "low", "ultra"]);
  await send(state, backend, press("escape"));
  await typeText(state, backend, "/effort ultra");
  await send(state, backend, press("enter"));
  expect(calls).toEqual([{ effort: "ultra" }]);
  await typeText(state, backend, "/effort max");
  await send(state, backend, press("enter"));
  expect(calls).toHaveLength(1);
});
