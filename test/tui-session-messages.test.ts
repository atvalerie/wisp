import { expect, test } from "bun:test";
import type { Actor, EventBody } from "../src/protocol.ts";
import { handle } from "../src/tui/input.ts";
import { key } from "../src/tui/keys.ts";
import { applyUpdate, type State } from "../src/tui/state.ts";
import { geometry } from "../src/tui/views/frame.ts";
import { HOME, NOW, opened, session, shot, testState } from "./support/tui.ts";

const AGENT: Actor = { kind: "agent", agent: "a1" };
const GPU = { session: "g1", title: "gpu" };
const HV = { session: "h1", title: "hv" };

function put(state: State, bodies: EventBody[]) {
  for (const body of bodies) {
    const seq = (state.views.get("s1")?.lastSeq ?? -1) + 1;
    applyUpdate(state, "s1", { type: "event", session: "s1", event: { seq, at: NOW, by: AGENT, ...body } });
  }
}

const k = (state: State, name: string) => handle(state, { type: "key", key: key(name) });
const typeText = (state: State, text: string) =>
  text.split("").flatMap((c) => handle(state, { type: "key", key: key(c, { text: c }) }));

test("a message from another session shows dim under whose it is, and one sent shows where it went", () => {
  const state = testState(90, 24, { layout: { sidebarShown: false } });
  opened(state, session("s1", `${HOME}/x`, "x", 1));
  put(state, [
    { type: "prompt", agent: "a1", text: "please check the kernel", from: GPU },
    { type: "message", agent: "a1", id: "m1", text: "Checked." },
    { type: "peer_sent", agent: "a1", to: GPU, text: "it builds" },
    { type: "peers_linked", peer: HV },
    { type: "turn_ended", agent: "a1", reason: "completed" },
  ]);
  const s = shot(state);
  expect(s.text).toContain('msg from session "gpu"');
  expect(s.grid.roleOf('msg from session "gpu"')).toBe("textMute");
  expect(s.grid.roleOf("please check the kernel")).toBe("textDim");
  expect(s.text).toContain('msg to session "gpu"');
  expect(s.grid.roleOf("it builds")).toBe("textDim");
  expect(s.text).toContain('linked with session "hv"');
});

test("a held message waits over the prompt box, and the run key lets it through", () => {
  const state = testState(90, 24, { layout: { sidebarShown: false } });
  opened(state, session("s1", `${HOME}/x`, "x", 1));
  put(state, [{ type: "prompt_queued", agent: "a1", queued: "q1", text: "one more", from: GPU, held: true }]);
  const s = shot(state);
  const g = geometry(state);
  expect(s.line(g.queue!.y)).toContain("queue held");
  expect(s.line(g.queue!.y + 1)).toContain('held from "gpu"   one more');
  expect(handle(state, { type: "key", key: key("r", { alt: true }) })).toEqual([{ kind: "runQueue", session: "s1" }]);
  put(state, [{ type: "prompt_released", agent: "a1", queued: "q1" }]);
  expect(state.views.get("s1")!.transcript.agents.a1!.queue).toEqual([
    { queued: "q1", seq: 3, text: "one more", from: GPU },
  ]);
});

test("/id copies the open session's id and says it with the title", () => {
  const state = testState(90, 24);
  opened(state, session("s1", `${HOME}/x`, "tidy", 1));
  typeText(state, "/id");
  expect(k(state, "enter")).toContainEqual({ kind: "copy", text: "s1" });
  expect(state.notice?.text).toBe("tidy   s1   copied");
});
