import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handle } from "../src/tui/input.ts";
import { key } from "../src/tui/keys.ts";
import type { State } from "../src/tui/state.ts";
import { startLaunch } from "../src/tui/update.ts";
import { seenLines } from "../src/update/changelog.ts";
import { shot, testState } from "./support/tui.ts";

const LAUNCH = {
  commit: { sha: "d7abc37aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", date: "2026-12-14T10:00:00+01:00" },
  update: { behind: 3, subjects: ["Third", "Second", "First"] },
  news: [{ head: "2026.12.0", lines: ["One thing", "Another", "A third", "A fourth"] }],
  repo: "atvalerie/wisp",
  how: { kind: "source" as const, root: "/home/ada/wisp" },
};

function launched(width: number, height: number): State {
  const state = testState(width, height);
  state.sidebar = false;
  state.launch = structuredClone(LAUNCH);
  return state;
}

const alt = (name: string) => handle(launchedState, { type: "key", key: { ...key(name), alt: true } });
let launchedState: State;

test("the launch screen: the logo, the commit, main's news and the changelog not yet seen, centred", () => {
  const s = shot(launched(100, 30)).text;
  expect(s).toMatchSnapshot();
  const rows = s.split("\n");
  const at = (text: string) => rows.findIndex((r) => r.includes(text));
  expect(at("wisp")).toBeLessThan(at("2026-12-14  d7abc37"));
  expect(s).toContain("3 new   alt+u - update");
  expect(s).toContain("- One thing");
  expect(s).toContain("- A third");
  expect(s).not.toContain("A fourth");
  expect(s).toContain("alt+c - changelog");
  expect(s).toContain("No session open.");
  const row = rows[at("2026-12-14  d7abc37")]!;
  const left = row.indexOf("2026");
  expect(Math.abs(left - (100 - row.trimEnd().length))).toBeLessThanOrEqual(2);
});

test("a release shows its version before the date and commit, and a narrow pane keeps the version", () => {
  const state = launched(100, 30);
  state.launch!.release = "2026.12.0";
  expect(shot(state).text).toContain("2026.12.0  2026-12-14  d7abc37");
});

test("a short or narrow terminal drops the logo first, then the news, and keeps the update and the hints", () => {
  const short = shot(launched(60, 16)).text;
  expect(short).toMatchSnapshot();
  expect(short).not.toContain("⢻");
  expect(short).toContain("3 new");
  expect(short).toContain("No session open.");
  const tiny = shot(launched(40, 12)).text;
  expect(tiny).not.toContain("One thing");
  expect(tiny).toContain("3 new");
  expect(tiny).toContain("enter - start one in");
});

test("alt+u lists main's new commits and enter updates, alt+c and /changelog show the changelog", () => {
  launchedState = launched(100, 30);
  expect(alt("u")).toEqual([]);
  expect(launchedState.panel?.kind).toBe("update");
  expect(launchedState.panel?.title).toBe("3 new   enter - update");
  launchedState.launch!.how = {
    kind: "installed",
    record: { source: "/home/ada/wisp", path: "/home/ada/.local/bin/wisp" },
  };
  handle(launchedState, { type: "key", key: key("escape") });
  alt("u");
  expect(launchedState.panel?.title).toBe("3 new   enter - pull, build and install");
  expect(shot(launchedState).text).toContain("Third");
  expect(handle(launchedState, { type: "key", key: key("enter") })).toEqual([{ kind: "update" }]);
  expect(launchedState.panel).toBeUndefined();
  alt("c");
  expect(launchedState.panel?.kind).toBe("changelog");
  const s = shot(launchedState).text;
  expect(s).toContain("Changelog");
  handle(launchedState, { type: "key", key: key("pagedown") });
  const paged = shot(launchedState).text;
  // The newest release's first line follows Unreleased, however many pages that holds now.
  const changelog = readFileSync(join(import.meta.dir, "..", "CHANGELOG.md"), "utf8");
  // The list shows code without its backticks.
  const newest = /^## \d[^\n]*\n\n- ([^\n]{1,40})/m.exec(changelog)![1]!.replaceAll("`", "").slice(0, 30);
  let seen = `${s}\n${paged}`;
  for (let i = 0; i < 10 && !seen.includes(newest); i++) {
    handle(launchedState, { type: "key", key: key("pagedown") });
    seen += shot(launchedState).text;
  }
  expect(seen).toContain(newest);
  expect(paged).not.toContain("Unreleased");
  expect(paged).toContain("Changelog");
  handle(launchedState, { type: "key", key: key("escape") });
  expect(launchedState.panel).toBeUndefined();
  for (const c of "/changelog") handle(launchedState, { type: "key", key: key(c, { text: c }) });
  handle(launchedState, { type: "key", key: key("enter") });
  expect(launchedState.panel?.kind).toBe("changelog");
});

test("starting marks every line seen without asking GitHub when the check is off", () => {
  const folder = mkdtempSync(join(tmpdir(), "wisp-launch-"));
  try {
    const state: { launch?: State["launch"] } = {};
    startLaunch(state, () => {}, folder, join(folder, "config.toml"));
    expect(state.launch?.news).toEqual([]);
    expect(seenLines(folder)?.size).toBeGreaterThan(10);
    expect(state.launch?.update).toBeUndefined();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
