// A built wisp with no checkout to rebuild from takes the release's own program from GitHub
// (kb/update-download.md).
import { chmodSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** The release assets wisp is built as, by platform. Others are told how to update. */
const ASSETS: Partial<Record<NodeJS.Platform, string>> = { win32: "wisp.exe", linux: "wisp" };

/** A real build is tens of megabytes: anything smaller is an error page, not a program. */
const SMALLEST = 1_000_000;

const WAIT_MS = 120_000;

export const downloads = (platform: NodeJS.Platform) => ASSETS[platform] !== undefined;

export type DownloadSteps = {
  fetch?: typeof fetch;
  /** What the new program prints for `version`, or undefined when it does not run. */
  version?: (program: string) => Promise<string | undefined>;
  platform?: NodeJS.Platform;
  now?: () => number;
};

/** Puts `version`'s program for this platform in place of `exe`. Undefined `version`: none is newer. */
export async function updateDownload(
  exe: string,
  repo: string,
  version: string | undefined,
  steps: DownloadSteps = {},
): Promise<{ ok: boolean; lines: string[] }> {
  if (!version) return { ok: true, lines: ["already up to date"] };
  const platform = steps.platform ?? process.platform;
  const asset = ASSETS[platform];
  if (!asset) return { ok: false, lines: [`not updated: no release is built for ${platform}`] };
  const no = (why: string) => ({ ok: false, lines: [`not updated: ${why}`] });
  const url = `https://github.com/${repo}/releases/download/v${version}/${asset}`;
  let bytes: ArrayBuffer;
  try {
    const answer = await (steps.fetch ?? fetch)(url, {
      headers: { "User-Agent": "wisp" },
      signal: AbortSignal.timeout(WAIT_MS),
    });
    if (!answer.ok) return no(`GitHub answered ${answer.status} for ${asset} of ${version}`);
    bytes = await answer.arrayBuffer();
  } catch (error) {
    return no(`the download failed: ${(error as Error).message}`);
  }
  if (bytes.byteLength < SMALLEST) return no(`${asset} of ${version} is too small to be wisp`);
  const fresh = `${exe}.new`;
  try {
    writeFileSync(fresh, new Uint8Array(bytes));
    if (platform !== "win32") chmodSync(fresh, 0o755);
  } catch (error) {
    return no(`could not write ${fresh}: ${(error as Error).message}`);
  }
  const said = await (steps.version ?? runVersion)(fresh);
  if (!said?.includes(version)) {
    rmSync(fresh, { force: true });
    return no(`the downloaded ${asset} did not run as ${version}`);
  }
  try {
    swap(exe, fresh, platform, (steps.now ?? Date.now)());
  } catch (error) {
    rmSync(fresh, { force: true });
    return no(`could not replace ${exe}: ${(error as Error).message}`);
  }
  return { ok: true, lines: [`installed ${version} at ${exe}`, "updated: reopen wisp to use it"] };
}

/**
 * Windows refuses to write or delete a running program but lets it be renamed, so the old one steps
 * aside first and is removed at a later start. Elsewhere a rename over it is enough.
 */
function swap(exe: string, fresh: string, platform: NodeJS.Platform, now: number) {
  if (platform !== "win32") {
    renameSync(fresh, exe);
    return;
  }
  const aside = `${exe}.old-${now}`;
  renameSync(exe, aside);
  try {
    renameSync(fresh, exe);
  } catch (error) {
    renameSync(aside, exe);
    throw error;
  }
}

/** Removes the programs an update set aside, those no longer running. Quiet: one still running stays. */
export function clearAside(exe: string) {
  const prefix = `${basename(exe)}.old-`;
  let names: string[];
  try {
    names = readdirSync(dirname(exe));
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    try {
      rmSync(join(dirname(exe), name));
    } catch {
      // Still running: a later start removes it.
    }
  }
}

async function runVersion(program: string): Promise<string | undefined> {
  try {
    const child = Bun.spawn([program, "version"], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
    });
    const timer = setTimeout(() => child.kill(), 15_000);
    const out = await new Response(child.stdout).text();
    clearTimeout(timer);
    return (await child.exited) === 0 ? out : undefined;
  } catch {
    return undefined;
  }
}
