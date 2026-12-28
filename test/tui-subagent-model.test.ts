import { expect, test } from "bun:test";
import { chooseSubagentModel, SAME_MODEL, subagentModelRows } from "../src/tui/pickers.ts";
import type { Effect } from "../src/tui/state.ts";
import { testState } from "./support/tui.ts";

const models = [
  { id: "default", name: "Default", description: "", efforts: ["high"] },
  { id: "claude-opus-5-5", name: "Opus 5.5", description: "", efforts: ["high"] },
  { id: "claude-opus-5", name: "Opus 5", description: "", efforts: ["high"] },
];

test("the subagent model picker offers the agent's own model first, then any model, the chosen one marked", () => {
  const own = subagentModelRows(models, { model: "claude-opus-5" });
  expect(own.map((r) => [r.id, r.current ?? false])).toEqual([
    [SAME_MODEL, true],
    ["default", false],
    ["claude-opus-5-5", false],
    ["claude-opus-5", false],
  ]);
  expect(own[0]!.description).toBe("Opus 5");
  expect(own.every((r) => !r.efforts)).toBe(true);
  const picked = subagentModelRows(models, { model: "claude-opus-5", subagentModel: "claude-opus-5-5" });
  expect(picked.filter((r) => r.current).map((r) => r.id)).toEqual(["claude-opus-5-5"]);

  const state = testState();
  const effects: Effect[] = [];
  chooseSubagentModel(state, own[2]!, effects);
  chooseSubagentModel(state, picked[0]!, effects);
  expect(effects).toEqual([
    { kind: "configure", change: { subagentModel: "claude-opus-5-5" }, label: "subagents: Opus 5.5" },
    { kind: "configure", change: { subagentModel: null }, label: "subagents: Same as the agent" },
  ]);
});
