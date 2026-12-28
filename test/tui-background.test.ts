import { expect, test } from "bun:test";
import { handle } from "../src/tui/input.ts";
import { key } from "../src/tui/keys.ts";
import { geometry } from "../src/tui/views/frame.ts";
import { statusLayout } from "../src/tui/views/status.ts";
import { HOME, opened, session, shot, testState } from "./support/tui.ts";

test("background tasks show as a count in the status line, list in a panel, and enter stops one", () => {
  const state = testState(120, 20);
  const info = session("s1", `${HOME}/x`, "dev", 1, "working");
  opened(state, info);
  expect(shot(state).text).not.toContain("in background");
  info.agents[0]!.background = [
    { id: "b1", kind: "local_bash", description: "bun run dev" },
    { id: "t1", kind: "local_agent", description: "review the diff" },
  ];
  expect(shot(state).text).toContain("2 in background");
  const g = geometry(state);
  const hit = statusLayout(state, g.status.width).at.find((a) => a.segment === "background")!;
  handle(state, { type: "mouse", button: "left", release: false, x: g.status.x + hit.from, y: g.status.y });
  expect(state.panel?.kind).toBe("background");
  const text = shot(state).text;
  expect(text).toContain("bun run dev");
  expect(text).toContain("command");
  expect(text).toContain("review the diff");
  expect(text).toContain("subagent");
  handle(state, { type: "key", key: key("down") });
  expect(handle(state, { type: "key", key: key("enter") })).toContainEqual({
    kind: "stopTask",
    session: "s1",
    agent: "a1",
    task: "t1",
  });
  expect(state.panel).toBeUndefined();
});
