import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeForkPoint, claudeTranscript, siblingTranscripts } from "../src/core/claude-fork.ts";
import { tempDir } from "./support/harness.ts";

/** A Claude Code transcript: each entry the child of the one before, as its main chain is. */
function transcript(path: string, entries: object[]) {
  let parent: string | null = null;
  const lines = entries.map((e, n) => {
    const line = { uuid: `u${n}`, parentUuid: parent, ...e };
    parent = `u${n}`;
    return JSON.stringify(line);
  });
  writeFileSync(path, `${lines.join("\n")}\n`);
}

const said = (text: string) => ({ type: "user", message: { role: "user", content: text } });
const answer = (text: string) => ({ type: "assistant", message: { content: [{ type: "text", text }] } });
const tool = { type: "user", message: { content: [{ type: "tool_result", content: "ok" }] } };

test("with no kept point, the fork goes after the last kept prompt's turn, before the next prompt", () => {
  using dir = tempDir();
  const project = join(dir.path, "projects", "-home-val-app");
  mkdirSync(project, { recursive: true });
  const file = join(project, "c1.jsonl");
  transcript(file, [
    said("first"),
    answer("one"),
    said("notes for the agent\n\nsecond"),
    answer("two"),
    tool,
    answer("two done"),
    said("flagged"),
    answer("refused"),
  ]);
  // wisp's own text sits inside what Claude got, after notes.
  expect(claudeForkPoint(file, "second", 1)).toBe("u5");
  expect(claudeForkPoint(file, "flagged", 2)).toBe("u7");
  expect(claudeForkPoint(file, "missing", 0)).toBeUndefined();
  // A transcript wisp did not know must hold the prompt before as well.
  expect(claudeForkPoint(file, "second", 1, "first")).toBe("u5");
  expect(claudeForkPoint(file, "second", 1, "never said")).toBeUndefined();
  expect(claudeTranscript([dir.path], "c1")).toBe(file);
  transcript(join(project, "c2.jsonl"), [said("other")]);
  expect(siblingTranscripts(file).sort()).toEqual([file, join(project, "c2.jsonl")].sort());
});

test("of prompts with the same words, the one nearest the expected place is taken", () => {
  using dir = tempDir();
  const file = join(dir.path, "c.jsonl");
  transcript(file, [said("go"), answer("a"), said("go"), answer("b"), said("go"), answer("c")]);
  expect(claudeForkPoint(file, "go", 0)).toBe("u1");
  expect(claudeForkPoint(file, "go", 2)).toBe("u5");
});
