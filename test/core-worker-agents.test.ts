import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { workerAgents } from "../src/core/claude-worker.ts";
import type { DriverContext } from "../src/core/driver.ts";
import { workerAgentList } from "../src/core/worker-agents.ts";
import { parseAgent, readAgents } from "../src/worker/agents.ts";
import { tempDir } from "./support/harness.ts";

const REVIEWER = `---
name: reviewer
description: "Reviews a diff for bugs"
tools: Read, Grep, Bash, WebFetch
model: opus
---
You review code. Say what is wrong.
`;

test("a definition file gives its name, description, tools, model and prompt, and a bad one gives nothing", () => {
  expect(parseAgent(REVIEWER)).toEqual({
    name: "reviewer",
    description: "Reviews a diff for bugs",
    prompt: "You review code. Say what is wrong.",
    tools: ["Read", "Grep", "Bash", "WebFetch"],
    model: "opus",
  });
  const listed =
    "---\r\nname: docs\r\ndescription: >\r\n  Writes the\r\n  docs\r\ntools:\r\n  - Read\r\n  - Write\r\nmodel: inherit\r\n---\r\nWrite docs.";
  expect(parseAgent(listed)).toEqual({
    name: "docs",
    description: "Writes the docs",
    prompt: "Write docs.",
    tools: ["Read", "Write"],
  });
  expect(parseAgent("no frontmatter")).toBeUndefined();
  expect(parseAgent("---\nname: bad name\ndescription: x\n---\nhi")).toBeUndefined();
  expect(parseAgent("---\nname: x\n---\nhi")).toBeUndefined();
});

test("the user's agents and the project's are read, the project's winning on a name", () => {
  using dir = tempDir();
  const user = join(dir.path, "home", ".claude", "agents");
  const project = join(dir.path, "proj", ".claude", "agents");
  mkdirSync(user, { recursive: true });
  mkdirSync(project, { recursive: true });
  writeFileSync(join(user, "reviewer.md"), REVIEWER);
  writeFileSync(join(user, "notes.txt"), "not an agent");
  writeFileSync(join(project, "reviewer.md"), REVIEWER.replace("You review code.", "You review this project."));
  writeFileSync(join(project, "broken.md"), "---\nname: broken\n");
  const agents = readAgents(join(dir.path, "proj"), join(dir.path, "home"), "");
  expect(agents.map((a) => [a.name, a.prompt])).toEqual([["reviewer", "You review this project. Say what is wrong."]]);
  expect(readAgents(join(dir.path, "none"), join(dir.path, "none"), "")).toEqual([]);
});

test("the core takes well formed agents only, capped", () => {
  expect(workerAgentList("x")).toBeUndefined();
  expect(workerAgentList([{ name: "a b", description: "", prompt: "" }])).toBeUndefined();
  const long = workerAgentList([{ name: "a", description: "d".repeat(5000), prompt: "p" }]);
  expect(long?.[0]?.description.length).toBe(2000);
  const many = Array.from({ length: 80 }, (_, i) => ({ name: `a${i}`, description: "d", prompt: "p" }));
  expect(workerAgentList(many)?.length).toBe(50);
});

test("a worker's agents become subagents with its own tools, a guest's without the model it names", () => {
  const worker = (reach: "all" | "own"): NonNullable<DriverContext["worker"]> => ({
    name: "nook",
    os: "win32",
    scratch: "/tmp/scratch",
    reach,
    tools: () => [{ server: "db", name: "query", inputSchema: { type: "object" } }],
    customAgents: () => [
      {
        name: "reviewer",
        description: "Reviews",
        prompt: "Review.",
        tools: ["Read", "Bash", "WebFetch", "mcp__db__query"],
        model: "opus",
      },
      { name: "helper", description: "Helps", prompt: "Help." },
      { name: "Explore", description: "Mine", prompt: "Not this one." },
    ],
    call: async () => ({ ok: true, text: "" }),
  });
  const own = workerAgents(worker("all"), "C:/proj");
  expect(own.reviewer).toMatchObject({
    tools: ["mcp__wisp__read", "mcp__wisp__run", "mcp__db__query"],
    model: "opus",
  });
  expect(own.reviewer!.prompt).toStartWith("Review.\n\n");
  expect(own.reviewer!.disallowedTools).toContain("Bash");
  expect(own.helper!.tools).toContain("mcp__wisp__write");
  expect(own.Explore!.prompt).not.toContain("Not this one.");
  const guest = workerAgents(worker("own"), "C:/proj");
  expect(guest.reviewer!.model).toBeUndefined();
  expect(guest.reviewer!.omitClaudeMd).toBe(true);
});
