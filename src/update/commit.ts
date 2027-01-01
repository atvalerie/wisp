// Which commit this wisp is: asked of git in its own checkout, or written in by the build.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { packageVersion } from "../build.ts";

/** `source`: a git checkout wisp runs from, which `wisp update` can pull. */
export type Commit = { sha: string; date: string; source?: string };

declare const WISP_COMMIT: string | undefined;
declare const WISP_COMMIT_DATE: string | undefined;
/** The version when the build's commit is its tag, else empty. */
declare const WISP_RELEASE: string | undefined;

/** The folder above `src/`, where a checkout keeps `.git`. */
export const SOURCE_ROOT = join(import.meta.dir, "..", "..");

/** The commit of a checkout at `root`, or undefined when it is not one or git is missing. */
export function commitOf(root: string): Commit | undefined {
  if (!existsSync(join(root, ".git"))) return undefined;
  try {
    const got = Bun.spawnSync(["git", "-C", root, "log", "-1", "--format=%H %cI"], {
      stdin: "ignore",
      stderr: "ignore",
      windowsHide: true,
    });
    const [sha, date] = got.stdout.toString().trim().split(" ");
    if (got.exitCode !== 0 || !sha || !/^[0-9a-f]{40}$/.test(sha)) return undefined;
    return { sha, date: date ?? "", source: root };
  } catch {
    return undefined;
  }
}

let mine: Commit | null | undefined;

/** This wisp's commit, asked once. A compiled wisp has no checkout: tools/build-windows.ts writes it in. */
export function thisCommit(): Commit | undefined {
  if (typeof WISP_COMMIT === "string")
    return WISP_COMMIT
      ? { sha: WISP_COMMIT, date: typeof WISP_COMMIT_DATE === "string" ? WISP_COMMIT_DATE : "" }
      : undefined;
  if (mine === undefined) mine = commitOf(SOURCE_ROOT) ?? null;
  return mine ?? undefined;
}

/** `2026-12-14  d7abc37`: the commit's day and short id. */
export function commitLine(commit: Commit): string {
  return [commit.date.slice(0, 10), commit.sha.slice(0, 7)].filter(Boolean).join("  ");
}

/** The commit the tag `v<version>` names in the checkout at `root`, or undefined when there is no such tag. */
export function tagCommit(root: string, version: string): string | undefined {
  try {
    const got = Bun.spawnSync(["git", "-C", root, "rev-parse", "-q", "--verify", `refs/tags/v${version}^{commit}`], {
      stdin: "ignore",
      stderr: "ignore",
      windowsHide: true,
    });
    const sha = got.stdout.toString().trim();
    return got.exitCode === 0 && /^[0-9a-f]{40}$/.test(sha) ? sha : undefined;
  } catch {
    return undefined;
  }
}

/** `version` when `commit` is that version's tag. A checkout ahead of its tag is no release. */
export function releaseOf(commit: Commit | undefined, version: string | undefined, root = commit?.source) {
  if (!commit || !version || !root) return undefined;
  return tagCommit(root, version) === commit.sha ? version : undefined;
}

let released: string | null | undefined;

/** The release this wisp is, or undefined for any other commit. A compiled wisp has it written in. */
export function thisRelease(): string | undefined {
  if (typeof WISP_RELEASE === "string") return WISP_RELEASE || undefined;
  if (released === undefined) released = releaseOf(thisCommit(), packageVersion()) ?? null;
  return released ?? undefined;
}

/** `wisp 2026.12.0 (2cfd5ca, 2026-12-17)`, or `wisp 2cfd5ca (2026-12-17)` for a commit that is no release. */
export function versionLine(release: string | undefined, commit: Commit | undefined): string {
  const sha = commit?.sha.slice(0, 7);
  const date = commit?.date.slice(0, 10) || undefined;
  if (release) return `wisp ${release}${sha ? ` (${[sha, date].filter(Boolean).join(", ")})` : ""}`;
  if (sha) return `wisp ${sha}${date ? ` (${date})` : ""}`;
  return "wisp, of no known commit";
}

/** `2026.12.0  2026-12-17  2cfd5ca`, keeping from the left what fits in `width`. */
export function launchLine(release: string | undefined, commit: Commit, width: number): string {
  const parts = [release, commit.date.slice(0, 10), commit.sha.slice(0, 7)].filter(Boolean) as string[];
  let line = "";
  for (const part of parts) {
    const next = line ? `${line}  ${part}` : part;
    if (next.length > width && line) break;
    line = next;
  }
  return line;
}
