import { expect, test } from "bun:test";
import { fillImport } from "../src/tui/carry.ts";
import { handle } from "../src/tui/input.ts";
import { key } from "../src/tui/keys.ts";
import type { State } from "../src/tui/state.ts";
import { HOME, NOW, opened, session, shot, testState } from "./support/tui.ts";

const typed = (state: State, text: string) =>
  text.split("").flatMap((c) => handle(state, { type: "key", key: key(c, { text: c }) }));
const enter = (state: State) => handle(state, { type: "key", key: key("enter") });

test("/import asks the core what the folder holds, lists it by kind, and enter imports the pick", () => {
  const state = testState(120, 24);
  opened(state, session("s1", `${HOME}/x`, "dev", 1, "idle"));
  typed(state, "/import");
  expect(enter(state)).toContainEqual({ kind: "importChoices", cwd: `${HOME}/x` });
  expect(state.panel?.kind).toBe("import");
  fillImport(state, {
    claude: [
      { id: "c1", title: "Fix the login form", path: `${HOME}/.claude/projects/-x/c1.jsonl`, at: NOW - 120_000 },
    ],
    files: [{ path: `${HOME}/x/old-work.wisp`, at: NOW - 3 * 86_400_000 }],
  });
  const text = shot(state).text;
  expect(text).toContain("Claude Code");
  expect(text).toContain("Fix the login form");
  expect(text).toContain("2 min ago");
  expect(text).toContain("Files");
  expect(text).toContain("old-work.wisp");
  handle(state, { type: "key", key: key("down") });
  expect(enter(state)).toContainEqual({ kind: "import", path: `${HOME}/x/old-work.wisp` });
});

test("/import with nothing to list closes and says so", () => {
  const state = testState(120, 24);
  opened(state, session("s1", `${HOME}/x`, "dev", 1, "idle"));
  typed(state, "/import");
  enter(state);
  fillImport(state, { claude: [], files: [] });
  expect(state.panel).toBeUndefined();
  expect(state.notice?.text).toBe("nothing to import here");
});

test("/export saves beside the session, named for its title, or hands it to claude", () => {
  const state = testState(120, 24);
  opened(state, session("s1", `${HOME}/x`, "Fix the login form!", 1, "idle"));
  typed(state, "/export");
  enter(state);
  expect(shot(state).text).toContain("fix-the-login-form.wisp");
  expect(enter(state)).toContainEqual({ kind: "export", session: "s1", path: `${HOME}/x/fix-the-login-form.wisp` });
  typed(state, "/export");
  enter(state);
  handle(state, { type: "key", key: key("down") });
  expect(enter(state)).toContainEqual({ kind: "export", session: "s1", claude: true });
});

test("a device that is not the owner's is not offered either", () => {
  const state = testState(120, 24);
  state.owner = false;
  opened(state, session("s1", `${HOME}/x`, "dev", 1, "idle"));
  typed(state, "/imp");
  expect(shot(state).text).not.toContain("/import");
});
