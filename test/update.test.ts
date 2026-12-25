import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installTo } from "../src/install.ts";
import { compiledWords, pullRelease, type Run, updateSource } from "../src/update/apply.ts";
import { headLine, markSeen, sections, seenLines, unseen } from "../src/update/changelog.ts";
import { checkUpdate, EVERY_MS, REPO, updateSettings, updateWords } from "../src/update/check.ts";
import { afterUpdate, changelogCommand, HOW_WORDS, howToUpdate, updateCommand } from "../src/update/cli.ts";
import { commitLine, commitOf } from "../src/update/commit.ts";
import { installRecord, recordInstall, updateInstalled } from "../src/update/installed.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), "wisp-update-"));
  dirs.push(d);
  return d;
};

const SHA = "a".repeat(40);

/** A fetch that answers from `routes` by path and records every request. */
function fakeFetch(routes: Record<string, { status: number; body?: unknown }>) {
  const seen: { url: string; headers: Record<string, string> }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    seen.push({ url, headers: { ...(init?.headers as Record<string, string>) } });
    const path = url.replace("https://api.github.com/repos/", "");
    const hit = routes[path];
    if (!hit) throw new Error("offline");
    return new Response(JSON.stringify(hit.body ?? {}), { status: hit.status });
  }) as unknown as typeof fetch;
  return { f, seen };
}

test("the check asks GitHub's compare once, with only a User-Agent, and keeps the answer 6 hours", async () => {
  const cache = join(temp(), "update.json");
  const { f, seen } = fakeFetch({
    [`${REPO}/compare/${SHA}...main`]: {
      status: 200,
      body: { ahead_by: 2, commits: [{ commit: { message: "Older\n\nbody" } }, { commit: { message: "Newer" } }] },
    },
  });
  const o = { sha: SHA, repo: REPO, cache, fetch: f, now: 1000 };
  expect(await checkUpdate(o)).toEqual({ behind: 2, subjects: ["Newer", "Older"] });
  expect(seen).toEqual([
    { url: `https://api.github.com/repos/${REPO}/compare/${SHA}...main`, headers: { "User-Agent": "wisp" } },
  ]);
  expect(await checkUpdate({ ...o, now: 1000 + EVERY_MS - 1 })).toEqual({ behind: 2, subjects: ["Newer", "Older"] });
  expect(seen.length).toBe(1);
  await checkUpdate({ ...o, now: 1000 + EVERY_MS });
  expect(seen.length).toBe(2);
  // Another commit is another question.
  await checkUpdate({ ...o, sha: "b".repeat(40), now: 1000 + EVERY_MS });
  expect(seen.length).toBe(3);
  expect(updateWords({ behind: 2, subjects: [] })).toBe("2 new");
  expect(updateWords({ behind: 0, subjects: [] })).toBeUndefined();
});

test("a commit GitHub lacks falls back to main's head and reads as differs, and any failure says nothing", async () => {
  const cache = join(temp(), "update.json");
  const { f } = fakeFetch({
    [`${REPO}/compare/${SHA}...main`]: { status: 404 },
    [`${REPO}/commits/main`]: { status: 200, body: { sha: "c".repeat(40), commit: { message: "Head" } } },
  });
  const differs = await checkUpdate({ sha: SHA, repo: REPO, cache, fetch: f });
  expect(differs).toEqual({ behind: 0, subjects: ["Head"], differs: true });
  expect(updateWords(differs)).toBe("main differs");
  const down = fakeFetch({ [`${REPO}/compare/${SHA}...main`]: { status: 500 } });
  expect(await checkUpdate({ sha: SHA, repo: REPO, cache: join(temp(), "u.json"), fetch: down.f })).toBeUndefined();
  const offline = fakeFetch({});
  const lost = join(temp(), "u.json");
  expect(await checkUpdate({ sha: SHA, repo: REPO, cache: lost, fetch: offline.f })).toBeUndefined();
  expect(existsSync(lost)).toBe(false);
});

test("following releases asks for the latest one, a 404 or an older one says nothing, and a newer one is news", async () => {
  const cache = join(temp(), "update.json");
  const latest = `${REPO}/releases/latest`;
  const none = fakeFetch({ [latest]: { status: 404 } });
  const o = { sha: SHA, repo: REPO, cache, follow: "releases" as const, version: "2026.12.0", now: 1000 };
  expect(updateWords(await checkUpdate({ ...o, fetch: none.f }))).toBeUndefined();
  expect(none.seen).toEqual([{ url: `https://api.github.com/repos/${latest}`, headers: { "User-Agent": "wisp" } }]);
  const same = fakeFetch({ [latest]: { status: 200, body: { tag_name: "v2026.12.0" } } });
  const later = { ...o, now: 1000 + EVERY_MS };
  expect(updateWords(await checkUpdate({ ...later, fetch: same.f }))).toBeUndefined();
  const newer = fakeFetch({
    [latest]: { status: 200, body: { tag_name: "v2026.12.1", body: "- One `thing`\n- Two\n\nnot a line" } },
  });
  const got = await checkUpdate({ ...later, version: "2026.12.0", now: 1000 + 2 * EVERY_MS, fetch: newer.f });
  expect(got).toEqual({ behind: 0, subjects: ["One thing", "Two"], release: "2026.12.1" });
  expect(updateWords(got)).toBe("2026.12.1 available");
  expect(compiledWords(REPO, updateWords(got))).toEqual([
    "2026.12.1 available",
    `download: https://github.com/${REPO}/releases/latest`,
  ]);
  // Kept 6 hours, apart from what following commits kept.
  expect(await checkUpdate({ ...later, now: 1000 + 2 * EVERY_MS + 1, fetch: fakeFetch({}).f })).toEqual(got!);
  expect(
    await checkUpdate({ ...later, follow: "commits", now: 1000 + 2 * EVERY_MS + 1, fetch: fakeFetch({}).f }),
  ).toBeUndefined();
  const broken = fakeFetch({ [latest]: { status: 200, body: { tag_name: "nightly" } } });
  expect(await checkUpdate({ ...o, cache: join(temp(), "u.json"), fetch: broken.f })).toBeUndefined();
});

test("[update] turns the check off or names another repository, and the tests' variable turns it off", () => {
  const dir = temp();
  const file = join(dir, "config.toml");
  // A checkout follows commits, as it is run, and a compiled wisp follows releases.
  expect(updateSettings(file, {}, true)).toEqual({ check: true, repo: REPO, follow: "commits" });
  expect(updateSettings(file, {}, false)).toEqual({ check: true, repo: REPO, follow: "releases" });
  writeFileSync(file, '[update]\ncheck = false\nrepo = "someone/fork"\nfollow = "releases"\n');
  expect(updateSettings(file, {}, true)).toEqual({ check: false, repo: "someone/fork", follow: "releases" });
  writeFileSync(file, '[update]\nrepo = "../../evil"\nfollow = "tags"\n');
  expect(updateSettings(file, {}, true)).toEqual({ check: true, repo: REPO, follow: "commits" });
  writeFileSync(file, '[update]\nfollow = "commits"\n');
  expect(updateSettings(file, {}, false).follow).toBe("commits");
  expect(updateSettings(file, { WISP_UPDATE_CHECK: "off" }).check).toBe(false);
});

const git = (cwd: string, ...args: string[]) => {
  const got = Bun.spawnSync(["git", ...args], {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.invalid",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.invalid",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    },
  });
  if (got.exitCode !== 0) throw new Error(got.stderr.toString());
  return got.stdout.toString().trim();
};

/** An upstream repository and a clone of it on main, both in temp folders. */
function repos() {
  const up = temp();
  git(up, "init", "-q", "-b", "main");
  writeFileSync(join(up, "bun.lock"), "one");
  writeFileSync(join(up, "a.txt"), "1");
  git(up, "add", ".");
  git(up, "commit", "-qm", "First");
  const clone = join(temp(), "clone");
  git(tmpdir(), "clone", "-q", up, clone);
  return { up, clone };
}

/** Real git, and bun install only recorded. */
function recorded() {
  const calls: string[][] = [];
  const exec: Run = async (cmd, cwd) => {
    calls.push(cmd);
    if (cmd[0] === "bun") return { code: 0, out: "" };
    const got = Bun.spawnSync(cmd, { cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } });
    return { code: got.exitCode ?? 1, out: `${got.stdout}${got.stderr}`.trim() };
  };
  return { calls, exec };
}

test("a clean checkout on main pulls, installs only when the lockfile changed, and never restarts", async () => {
  const { up, clone } = repos();
  const first = recorded();
  expect(await updateSource(clone, first.exec)).toEqual({ ok: true, lines: ["already up to date"] });
  writeFileSync(join(up, "a.txt"), "2");
  git(up, "commit", "-qam", "Second");
  const second = recorded();
  expect(await updateSource(clone, second.exec)).toEqual({ ok: true, lines: ["updated: reopen wisp to use it"] });
  expect(readFileSync(join(clone, "a.txt"), "utf8")).toBe("2");
  expect(second.calls.some((c) => c[0] === "bun")).toBe(false);
  writeFileSync(join(up, "bun.lock"), "two");
  git(up, "commit", "-qam", "Third");
  const third = recorded();
  await updateSource(clone, third.exec);
  expect(third.calls).toContainEqual(["bun", "install", "--frozen-lockfile"]);
  expect(third.calls.every((c) => c[0] === "git" || c[0] === "bun")).toBe(true);
  expect(third.calls.some((c) => c.includes("restart"))).toBe(false);
  const socket = join(temp(), "core.sock");
  writeFileSync(socket, "");
  expect(afterUpdate(["updated: reopen wisp to use it"], true, socket)).toEqual([
    "updated: reopen wisp to use it",
    "wisp restart - restart the core on this computer",
  ]);
  expect(afterUpdate(["already up to date"], true, socket)).toEqual(["already up to date"]);
});

test("following releases moves main to the release's tag only as a fast-forward", async () => {
  const { up, clone } = repos();
  expect(await updateSource(clone, recorded().exec, { version: undefined })).toEqual({
    ok: true,
    lines: ["already up to date"],
  });
  writeFileSync(join(up, "a.txt"), "2");
  git(up, "commit", "-qam", "Second");
  git(up, "tag", "-a", "v2026.12.1", "-m", "2026.12.1");
  writeFileSync(join(up, "a.txt"), "3");
  git(up, "commit", "-qam", "Third, after the release");
  expect(await updateSource(clone, recorded().exec, { version: "2026.12.1" })).toEqual({
    ok: true,
    lines: ["updated: reopen wisp to use it"],
  });
  // To the release, not past it to main.
  expect(readFileSync(join(clone, "a.txt"), "utf8")).toBe("2");
  expect((await pullRelease(clone, "2026.12.1", recorded().exec)).lines).toEqual([]);
  // A checkout with its own commit is no fast-forward to a later release.
  git(up, "tag", "-a", "v2026.12.2", "-m", "2026.12.2");
  writeFileSync(join(clone, "b.txt"), "mine");
  git(clone, "add", ".");
  git(clone, "commit", "-qm", "Mine");
  expect(await pullRelease(clone, "2026.12.2", recorded().exec)).toEqual({
    ok: false,
    lines: ["not updated: release 2026.12.2 is not a fast-forward of main"],
  });
  expect((await pullRelease(clone, "2026.12.9", recorded().exec)).lines).toEqual([
    "not updated: release 2026.12.9 could not be fetched",
  ]);
});

test("local changes or another branch are refused in a few words", async () => {
  const { clone } = repos();
  writeFileSync(join(clone, "a.txt"), "mine");
  expect(await updateSource(clone, recorded().exec)).toEqual({
    ok: false,
    lines: ["not updated: this folder has local changes"],
  });
  git(clone, "checkout", "-q", "a.txt");
  git(clone, "checkout", "-qb", "work");
  expect(await updateSource(clone, recorded().exec)).toEqual({
    ok: false,
    lines: ["not updated: on branch work, not main"],
  });
});

test("wisp update in a checkout pulls it, a built wisp downloads the release, and one following commits says how far behind it is", async () => {
  const { up, clone } = repos();
  writeFileSync(join(up, "a.txt"), "2");
  git(up, "commit", "-qam", "Second");
  const out: string[] = [];
  const io = { out: (l: string) => out.push(l), err: (l: string) => out.push(`! ${l}`) };
  const commit = commitOf(clone)!;
  expect(commit.source).toBe(clone);
  expect(commitLine({ sha: SHA, date: "2026-12-14T10:00:00+01:00" })).toBe("2026-12-14  aaaaaaa");
  expect(await updateCommand({ commit, folder: temp(), io, exec: recorded().exec })).toBe(0);
  expect(out).toEqual(["updated: reopen wisp to use it"]);
  out.length = 0;
  // A built wisp follows releases unless told to follow commits.
  const released = fakeFetch({ [`${REPO}/releases/latest`]: { status: 200, body: { tag_name: "v2099.1.0" } } });
  expect(await updateCommand({ commit: { sha: SHA, date: "" }, folder: temp(), io, fetch: released.f })).toBe(0);
  expect(out[0]).toBe("2099.1.0 available");
  out.length = 0;
  // One run as wisp itself downloads the release's program over itself.
  const exe = join(temp(), "wisp");
  writeFileSync(exe, "old");
  const download = {
    fetch: (async () => new Response("x".repeat(1_200_000))) as unknown as typeof fetch,
    version: async () => "wisp 2099.1.0\n",
  };
  const built = { commit: { sha: SHA, date: "" }, folder: temp(), io, fetch: released.f, exe, download };
  expect(await updateCommand(built)).toBe(0);
  expect(out).toEqual([`installed 2099.1.0 at ${exe}`, "updated: reopen wisp to use it"]);
  out.length = 0;
  const commits = temp();
  writeFileSync(join(commits, "config.toml"), '[update]\nfollow = "commits"\n');
  const { f } = fakeFetch({ [`${REPO}/compare/${SHA}...main`]: { status: 200, body: { ahead_by: 3, commits: [] } } });
  expect(await updateCommand({ commit: { sha: SHA, date: "" }, folder: commits, io, fetch: f })).toBe(0);
  expect(out).toEqual(compiledWords(REPO, "3 new"));
  expect(out[0]).toBe("3 new on main");
  expect(out[1]).toBe(`source: https://github.com/${REPO}`);
});

test("the changelog: version sections newest first, none shown before the first launch, then only lines not seen", () => {
  const md = "# Changelog\n\n## Unreleased\n\n- D\n\n## 2026.12.1 (2026-12-20)\n\n- B\n- C\n\n## 2026.12.0\n\n- A\n";
  const all = sections(md);
  expect(all).toEqual([
    { head: "Unreleased", lines: ["D"] },
    { head: "2026.12.1", date: "2026-12-20", lines: ["B", "C"] },
    { head: "2026.12.0", lines: ["A"] },
  ]);
  expect(headLine(all[1]!)).toBe("2026.12.1  2026-12-20");
  expect(unseen(all, undefined)).toEqual([]);
  expect(unseen(all, new Set(["A", "B"]))).toEqual([
    { head: "Unreleased", lines: ["D"] },
    { head: "2026.12.1", date: "2026-12-20", lines: ["C"] },
  ]);
  const folder = join(temp(), "wisp");
  expect(seenLines(folder)).toBeUndefined();
  markSeen(folder, all);
  expect(unseen(all, seenLines(folder))).toEqual([]);
  // A line seen under Unreleased stays seen once a release takes it.
  const released = sections("## Unreleased\n\n## 2026.12.2 (2026-12-21)\n\n- D\n- E\n");
  expect(unseen(released, seenLines(folder))).toEqual([{ head: "2026.12.2", date: "2026-12-21", lines: ["E"] }]);
  // The dated changelog's file: everything so far was seen.
  writeFileSync(join(folder, "changelog-seen"), "2026-12-17\n");
  expect(unseen(sections(), seenLines(folder))).toEqual([]);
  const real = sections();
  expect(real[0]!.head).toBe("Unreleased");
  expect(real.slice(1).every((s) => /^\d{4}\.\d{1,2}\.\d+$/.test(s.head) && s.lines.length)).toBe(true);
  expect(real.some((s) => s.head === "2026.12.0")).toBe(true);
  const printed: string[] = [];
  changelogCommand({ out: (l) => printed.push(l), err: () => {} });
  expect(printed[0]).toStartWith("# Changelog");
});

/** A clone that is a checkout of wisp, as `wisp install` finds one: package.json named wisp, and .git. */
function wispRepos() {
  const { up, clone } = repos();
  writeFileSync(join(up, "package.json"), '{"name":"wisp"}');
  writeFileSync(join(up, ".gitignore"), "dist/\n");
  git(up, "add", ".");
  git(up, "commit", "-qm", "Package");
  git(clone, "pull", "-q", "--ff-only");
  return { up, clone };
}

/** Real git, and a build that writes `dist/wisp` with `text`, or fails. */
function building(text: string, fails = false) {
  const calls: string[][] = [];
  const exec: Run = async (cmd, cwd) => {
    calls.push(cmd);
    if (cmd.join(" ") === "bun run build:linux") {
      if (fails) return { code: 1, out: "error: it broke" };
      Bun.spawnSync(["mkdir", "-p", join(cwd, "dist")]);
      writeFileSync(join(cwd, "dist", "wisp"), text);
      return { code: 0, out: "" };
    }
    if (cmd[0] === "bun") return { code: 0, out: "" };
    const got = Bun.spawnSync(cmd, { cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } });
    return { code: got.exitCode ?? 1, out: `${got.stdout}${got.stderr}`.trim() };
  };
  return { calls, exec };
}

test("install records the checkout that built the program, and a program from no checkout records nothing", () => {
  const { clone } = wispRepos();
  const folder = temp();
  const bin = temp();
  recordInstall(folder, join(clone, "dist", "wisp"), join(bin, "wisp"));
  expect(installRecord(folder)).toEqual({ source: clone, path: join(bin, "wisp") });
  expect(howToUpdate({ sha: SHA, date: "" }, folder, "linux")).toEqual({
    kind: "installed",
    record: { source: clone, path: join(bin, "wisp") },
    follow: "releases",
  });
  // Windows has no install to rebuild: it takes the release's program.
  expect(howToUpdate({ sha: SHA, date: "" }, folder, "win32", "C:\\wisp\\wisp.exe")).toEqual({
    kind: "download",
    exe: "C:\\wisp\\wisp.exe",
  });
  expect(HOW_WORDS.installed).toBe("enter - pull, build and install");
  recordInstall(folder, join(temp(), "dist", "wisp"), join(bin, "wisp"));
  expect(installRecord(folder)).toBeUndefined();
  // A checkout that is gone is no record.
  const gone = wispRepos().clone;
  recordInstall(folder, join(gone, "dist", "wisp"), join(bin, "wisp"));
  rmSync(gone, { recursive: true, force: true });
  expect(installRecord(folder)).toBeUndefined();
  expect(howToUpdate({ sha: SHA, date: "" }, folder, "linux", "/opt/wisp")).toEqual({
    kind: "download",
    exe: "/opt/wisp",
  });
  // Nothing is built for a Mac, and a built wisp told to follow commits has no program to take.
  expect(howToUpdate({ sha: SHA, date: "" }, folder, "darwin")).toEqual({ kind: "told" });
  writeFileSync(join(folder, "config.toml"), '[update]\nfollow = "commits"\n');
  expect(howToUpdate({ sha: SHA, date: "" }, folder, "linux")).toEqual({ kind: "told" });
});

test("an installed wisp pulls its checkout, builds, and installs over its path, step by step", async () => {
  const { up, clone } = wispRepos();
  const bin = temp();
  const path = join(bin, "wisp");
  writeFileSync(path, "old");
  const record = { source: clone, path };
  const which = () => "/usr/bin/bun";
  writeFileSync(join(up, "a.txt"), "2");
  git(up, "commit", "-qam", "Second");
  const done = await updateInstalled(record, SHA, { exec: building("new").exec, put: installTo, which });
  expect(done).toEqual({ ok: true, lines: ["pulled", "built", `installed ${path}`, "updated: reopen wisp to use it"] });
  expect(readFileSync(path, "utf8")).toBe("new");
  expect(afterUpdate(done.lines, done.ok, undefined)).toEqual(done.lines);
  // The program is the checkout's commit already: nothing is built.
  const head = git(clone, "rev-parse", "HEAD");
  const same = building("again");
  expect(await updateInstalled(record, head, { exec: same.exec, put: installTo, which })).toEqual({
    ok: true,
    lines: ["already up to date"],
  });
  expect(same.calls.some((c) => c.includes("build:linux"))).toBe(false);
});

test("a failed build leaves the installed program alone, and missing bun or local changes are refused", async () => {
  const { up, clone } = wispRepos();
  const path = join(temp(), "wisp");
  writeFileSync(path, "old");
  const record = { source: clone, path };
  const which = () => "/usr/bin/bun";
  writeFileSync(join(up, "a.txt"), "2");
  git(up, "commit", "-qam", "Second");
  const put = (from: string, dir: string) => installTo(from, dir);
  expect(await updateInstalled(record, SHA, { exec: building("x", true).exec, put, which })).toEqual({
    ok: false,
    lines: ["pulled", "the build failed", "error: it broke"],
  });
  expect(readFileSync(path, "utf8")).toBe("old");
  expect(await updateInstalled(record, SHA, { exec: building("x").exec, put, which: () => null })).toEqual({
    ok: false,
    lines: ["not updated: bun is not on PATH"],
  });
  writeFileSync(join(clone, "a.txt"), "mine");
  expect(await updateInstalled(record, SHA, { exec: building("x").exec, put, which })).toEqual({
    ok: false,
    lines: ["not updated: this folder has local changes"],
  });
  expect(readFileSync(path, "utf8")).toBe("old");
});

test("the install record is written when the config folder does not exist yet", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { installRecord, recordInstall } = await import("../src/update/installed.ts");
  const root = mkdtempSync(join(tmpdir(), "wisp-record-"));
  mkdirSync(join(root, "src/.git"), { recursive: true });
  mkdirSync(join(root, "src/dist"));
  writeFileSync(join(root, "src/package.json"), JSON.stringify({ name: "wisp" }));
  const folder = join(root, "config/wisp");
  recordInstall(folder, join(root, "src/dist/wisp"), join(root, "bin/wisp"));
  expect(installRecord(folder)).toEqual({ source: join(root, "src"), path: join(root, "bin/wisp") });
});
