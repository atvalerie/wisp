import { expect, test } from "bun:test";
import { foldWorkflow } from "../src/core/claude-workflow.ts";

// As Claude Code writes it: the run file's workflowProgress, the same list task_progress carries.
const LIST = [
  { type: "workflow_phase", index: 1, title: "Gather" },
  { type: "workflow_phase", index: 2, title: "Summarize" },
  {
    type: "workflow_agent",
    index: 1,
    label: "system",
    phaseIndex: 1,
    model: "claude-opus-5-5",
    state: "done",
    tokens: 18898,
    toolCalls: 2,
    lastToolName: "StructuredOutput",
    promptPreview: "Run `uname -a`",
  },
  { type: "workflow_agent", index: 4, label: "summarize", phaseIndex: 2, state: "queued" },
];

test("a whole list becomes the phases and agents, and a frame of tool counts updates them by index", () => {
  const first = foldWorkflow(undefined, [], { workflow_progress: LIST })!;
  expect(first.progress).toEqual({
    phases: ["Gather", "Summarize"],
    agents: [
      {
        label: "system",
        state: "done",
        phase: 1,
        model: "claude-opus-5-5",
        tokens: 18898,
        tools: 2,
        lastTool: "StructuredOutput",
      },
      { label: "summarize", state: "queued", phase: 2 },
    ],
  });
  const next = foldWorkflow(first.progress, first.indexes, {
    workflow_agent_tool_calls: [{ index: 4, toolCalls: 3 }],
  })!;
  expect(next.progress.agents[1]).toEqual({ label: "summarize", state: "queued", phase: 2, tools: 3 });
  expect(next.progress.agents[0]).toBe(first.progress.agents[0]!);
});

test("a frame with neither field, or tool counts before any list, says nothing", () => {
  expect(foldWorkflow(undefined, [], {})).toBeUndefined();
  expect(foldWorkflow(undefined, [], { workflow_agent_tool_calls: [{ index: 1, toolCalls: 1 }] })).toBeUndefined();
});
