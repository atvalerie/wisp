import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { foldKey, loadFolds, saveFolds } from "../src/tui/folds.ts";
import type { State } from "../src/tui/state.ts";
import { sidebarRows } from "../src/tui/views/sidebar.ts";
import { HOME, NOW, session, testState } from "./support/tui.ts";
import { fakeBackend, press, send } from "./support/tui-pickers.ts";

const text = (state: State) =>
  sidebarRows(state, 30).map((r) =>
    r.line
      .map((s) => s.text)
      .join("")
      .trimEnd(),
  );

/** Twelve sessions in the home folder, one older in a project. */
function crowded(overrides: Record<string, unknown> = {}) {
  const state = testState(100, 40, overrides);
  state.sessions = [
    ...Array.from({ length: 12 }, (_, i) => ({ ...session(`h${i}`, HOME, `home ${i}`, NOW - i * 1000) })),
    { ...session("p1", `${HOME}/Projects/wisp`, "project", NOW - 99_000), updatedAt: NOW - 99_000 },
  ];
  state.sessions = state.sessions.map((s) => ({ ...s, updatedAt: s.updatedAt || s.createdAt }));
  return state;
}

test("a folder lists its newest sessions up to the cap, then a more row that lists the rest", async () => {
  const state = crowded();
  expect(text(state)).toContain("    … 4 more");
  expect(text(state)).toContain("      home 7");
  expect(text(state)).not.toContain("      home 8");
  const { backend } = fakeBackend(state);
  const y = sidebarRows(state, 25).findIndex((r) => r.more);
  await send(state, backend, { type: "mouse", button: "left", release: false, x: 3, y });
  expect(text(state)).toContain("      home 11");
  expect(text(state).some((l) => l.includes("more"))).toBe(false);
});

test("the folder worked in last comes first, and 0 lists every session", () => {
  const state = crowded({ layout: { folderSessions: 0 } });
  const home = (rows: string[]) => rows.findIndex((l) => / ~$/.test(l));
  const project = (rows: string[]) => rows.findIndex((l) => l.endsWith("~/Projects/wisp"));
  expect(home(text(state))).toBeLessThan(project(text(state)));
  state.sessions = state.sessions.map((s) => (s.id === "p1" ? { ...s, updatedAt: NOW + 5000 } : s));
  expect(project(text(state))).toBeLessThan(home(text(state)));
  expect(text(state).some((l) => l.includes("more"))).toBe(false);
});

test("f on the picked folder folds it to one row with its count, f again opens it, and the open session still shows", async () => {
  const state = crowded();
  state.open = undefined;
  state.newCwd = HOME;
  state.placeFocus = true;
  const { backend } = fakeBackend(state);
  const effects = await send(state, backend, press("f"));
  expect(effects).toContainEqual({ kind: "saveFolds" });
  expect(state.folded.has(foldKey(state, { cwd: HOME }))).toBe(true);
  expect(text(state).find((l) => l.includes("12"))).toMatch(/~\s+12$/);
  expect(text(state).some((l) => l.includes("home 0"))).toBe(false);
  state.open = "h9";
  expect(text(state)).toContain("    ▌ home 9");
  expect(text(state).some((l) => l.includes("home 0"))).toBe(false);
  state.open = undefined;
  state.placeFocus = true;
  await send(state, backend, press("f"));
  expect(state.folded.size).toBe(0);
});

test("folds are kept in a file of their own", () => {
  const dir = mkdtempSync(join(tmpdir(), "wisp-folds-"));
  try {
    const path = join(dir, "folds.json");
    expect(loadFolds(path).size).toBe(0);
    saveFolds(new Set(["|ann|/srv"]), path);
    expect([...loadFolds(path)]).toEqual(["|ann|/srv"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
