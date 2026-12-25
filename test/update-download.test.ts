import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearAside, updateDownload } from "../src/update/download.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), "wisp-download-"));
  dirs.push(d);
  return d;
};

const BIG = "x".repeat(1_200_000);

function github(status = 200, body = BIG) {
  const asked: string[] = [];
  const f = (async (url: string) => {
    asked.push(url);
    return new Response(body, { status });
  }) as unknown as typeof fetch;
  return { f, asked };
}

test("on Windows the running program steps aside and the release's takes its name", async () => {
  const dir = temp();
  const exe = join(dir, "wisp.exe");
  writeFileSync(exe, "old");
  const { f, asked } = github();
  const done = await updateDownload(exe, "o/wisp", "2026.12.9", {
    fetch: f,
    platform: "win32",
    version: async () => "wisp 2026.12.9 (abc1234)\n",
    now: () => 7,
  });
  expect(done).toEqual({ ok: true, lines: [`installed 2026.12.9 at ${exe}`, "updated: reopen wisp to use it"] });
  expect(asked).toEqual(["https://github.com/o/wisp/releases/download/v2026.12.9/wisp.exe"]);
  expect(readFileSync(exe, "utf8")).toBe(BIG);
  expect(readFileSync(`${exe}.old-7`, "utf8")).toBe("old");
  // A later start removes what was set aside.
  clearAside(exe);
  expect(readdirSync(dir)).toEqual(["wisp.exe"]);
});

test("a program that is not the release, too small or not running, leaves the old one alone", async () => {
  const dir = temp();
  const exe = join(dir, "wisp");
  writeFileSync(exe, "old");
  const runs = { version: async () => "wisp 2026.12.9\n", platform: "linux" as const };
  expect(await updateDownload(exe, "o/wisp", "2026.12.9", { ...runs, fetch: github(404).f })).toEqual({
    ok: false,
    lines: ["not updated: GitHub answered 404 for wisp of 2026.12.9"],
  });
  expect((await updateDownload(exe, "o/wisp", "2026.12.9", { ...runs, fetch: github(200, "<html>").f })).lines).toEqual(
    ["not updated: wisp of 2026.12.9 is too small to be wisp"],
  );
  const broken = { ...runs, fetch: github().f, version: async () => undefined };
  expect((await updateDownload(exe, "o/wisp", "2026.12.9", broken)).lines).toEqual([
    "not updated: the downloaded wisp did not run as 2026.12.9",
  ]);
  expect(readFileSync(exe, "utf8")).toBe("old");
  expect(existsSync(`${exe}.new`)).toBe(false);
  expect(await updateDownload(exe, "o/wisp", undefined, runs)).toEqual({ ok: true, lines: ["already up to date"] });
  // Elsewhere the new one is renamed over the old.
  expect((await updateDownload(exe, "o/wisp", "2026.12.9", { ...runs, fetch: github().f })).ok).toBe(true);
  expect(readFileSync(exe, "utf8")).toBe(BIG);
  expect(readdirSync(dir)).toEqual(["wisp"]);
});

test("the install scripts take the assets the updater takes, and install.sh parses", () => {
  const root = join(import.meta.dir, "..");
  expect(readFileSync(join(root, "install.sh"), "utf8")).toContain('/releases/latest/download/wisp"');
  expect(readFileSync(join(root, "install.ps1"), "utf8")).toContain('/releases/latest/download/wisp.exe"');
  expect(Bun.spawnSync(["sh", "-n", join(root, "install.sh")]).exitCode).toBe(0);
});
