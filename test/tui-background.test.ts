import { expect, test } from "bun:test";
import type { WorkflowAgent } from "../src/protocol.ts";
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

test("/workflows lists a workflow's agents under it by phase, and follows them while open", () => {
  const state = testState(120, 24);
  const info = session("s1", `${HOME}/x`, "dev", 1, "working");
  opened(state, info);
  const agents: WorkflowAgent[] = [
    { label: "system", state: "done", phase: 1, tokens: 18898, tools: 2 },
    { label: "disk", state: "running", phase: 1, tools: 1, lastTool: "Bash" },
    { label: "summarize", state: "queued", phase: 2 },
  ];
  info.agents[0]!.background = [
    {
      id: "w1",
      kind: "local_workflow",
      description: "test-basics",
      workflow: { phases: ["Gather", "Summarize"], agents },
    },
  ];
  for (const c of "/workflows") handle(state, { type: "key", key: key(c, { text: c }) });
  handle(state, { type: "key", key: key("enter") });
  expect(state.panel?.kind).toBe("background");
  let text = shot(state).text;
  expect(text).toContain("workflow  1/3 done");
  expect(text).toContain("Gather");
  expect(text).toContain("done  19k tokens  2 tools");
  expect(text).toContain("running  1 tool  Bash");
  expect(text).toContain("Summarize");
  agents[1] = { label: "disk", state: "done", phase: 1, tools: 2 };
  text = shot(state).text;
  expect(text).toContain("workflow  2/3 done");
  expect(handle(state, { type: "key", key: key("enter") })).toContainEqual({
    kind: "stopTask",
    session: "s1",
    agent: "a1",
    task: "w1",
  });
});
