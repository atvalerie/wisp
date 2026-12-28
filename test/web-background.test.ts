import { expect, test } from "bun:test";
import { rowTask } from "../src/client/background.ts";
import { backgroundSheet } from "../src/web/sheets.ts";
import { initialState } from "../src/web/state.ts";

test("the web's background sheet lists the open session's background tasks, each one to stop", () => {
  const state = initialState("http://localhost");
  const agent = { agent: "a1", backend: "claude", state: "working" as const, waiting: false };
  state.sessions = [{ id: "s1", cwd: "/x", title: "dev", createdAt: 1, updatedAt: 1, agents: [agent] }];
  state.open = "s1";
  expect(backgroundSheet(state).options).toEqual([]);
  state.sessions[0]!.agents[0] = {
    ...agent,
    background: [
      { id: "b1", kind: "local_bash", description: "bun run dev" },
      { id: "w1", kind: "local_workflow", description: "review" },
    ],
  };
  const sheet = backgroundSheet(state);
  expect(sheet.options.map((o) => [o.label, o.detail])).toEqual([
    ["bun run dev", "command"],
    ["review", "workflow"],
  ]);
  expect(rowTask(sheet.options[1]!.id)).toEqual({ agent: "a1", task: "w1" });
});
