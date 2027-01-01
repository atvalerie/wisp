// `wisp update`: a checkout pulls main, a compiled wisp only says where the new one is.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** A command's exit code and output, run in `cwd`. Tests give their own. */
export type Run = (cmd: string[], cwd: string) => Promise<{ code: number; out: string }>;

export const run: Run = async (cmd, cwd) => {
  try {
    const got = Bun.spawn(cmd, { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true });
    const [out, err, code] = await Promise.all([
      new Response(got.stdout).text(),
      new Response(got.stderr).text(),
      got.exited,
    ]);
    return { code, out: `${out}${err}`.trim() };
  } catch (error) {
    return { code: 1, out: (error as Error).message };
  }
};

const lockOf = (root: string) => {
  const path = join(root, "bun.lock");
  return existsSync(path) ? readFileSync(path, "utf8") : "";
};

type Pulled = { ok: false; lines: string[] } | { ok: true; moved: boolean; lines: string[] };

/**
 * Pulls main into the checkout at `root` when it is clean and on main, then installs packages when
 * the lockfile changed. `lines` says each step done in a few words.
 */
export function pullMain(root: string, exec: Run = run): Promise<Pulled> {
  return pull(root, exec, ["git", "pull", "--ff-only"]);
}

/**
 * Moves main to the release `version`'s tag, only as a fast-forward: a checkout ahead of it or
 * apart from it stays as it is. Undefined `version`: there is no release to move to.
 */
export async function pullRelease(root: string, version: string | undefined, exec: Run = run): Promise<Pulled> {
  if (!version) return { ok: true, moved: false, lines: [] };
  const tag = `v${version}`;
  return pull(root, exec, ["git", "merge", "--ff-only", "-q", tag], async () => {
    const fetched = await exec(["git", "fetch", "-q", "origin", "tag", tag, "--no-tags"], root);
    if (fetched.code !== 0) return `release ${version} could not be fetched`;
    if ((await exec(["git", "merge-base", "--is-ancestor", tag, "HEAD"], root)).code === 0) return "";
    if ((await exec(["git", "merge-base", "--is-ancestor", "HEAD", tag], root)).code !== 0)
      return `release ${version} is not a fast-forward of main`;
    return undefined;
  });
}

/**
 * The checks every pull makes, then `move`. `before` may say why not (a reason), that there is
 * nothing to do (empty), or go on (undefined).
 */
async function pull(
  root: string,
  exec: Run,
  move: string[],
  before?: () => Promise<string | undefined>,
): Promise<Pulled> {
  const no = (why: string): Pulled => ({ ok: false, lines: [`not updated: ${why}`] });
  const branch = await exec(["git", "rev-parse", "--abbrev-ref", "HEAD"], root);
  if (branch.code !== 0) return no("git could not read this folder");
  if (branch.out !== "main") return no(`on branch ${branch.out}, not main`);
  const status = await exec(["git", "status", "--porcelain"], root);
  if (status.code !== 0) return no("git could not read this folder");
  if (status.out) return no("this folder has local changes");
  const lock = lockOf(root);
  const why = await before?.();
  if (why === "") return { ok: true, moved: false, lines: [] };
  if (why) return no(why);
  const was = (await exec(["git", "rev-parse", "HEAD"], root)).out;
  const pulled = await exec(move, root);
  if (pulled.code !== 0) return no(pulled.out.split("\n").at(-1) || `${move.slice(0, 2).join(" ")} failed`);
  const after = (await exec(["git", "rev-parse", "HEAD"], root)).out;
  if (was === after) return { ok: true, moved: false, lines: [] };
  if (lockOf(root) === lock) return { ok: true, moved: true, lines: ["pulled"] };
  const installed = await exec(["bun", "install", "--frozen-lockfile"], root);
  if (installed.code !== 0) return { ok: false, lines: ["pulled, but bun install failed", installed.out] };
  return { ok: true, moved: true, lines: ["pulled", "packages installed"] };
}

/**
 * Updates the checkout wisp runs from, to main or to `release` when it follows releases. Never
 * restarts anything: a restart ends running turns.
 */
export async function updateSource(
  root: string,
  exec: Run = run,
  release?: { version: string | undefined },
): Promise<{ ok: boolean; lines: string[] }> {
  const pulled = release ? await pullRelease(root, release.version, exec) : await pullMain(root, exec);
  if (!pulled.ok) return pulled;
  if (!pulled.moved) return { ok: true, lines: ["already up to date"] };
  return { ok: true, lines: ["updated: reopen wisp to use it"] };
}

/** What a compiled wisp says: it cannot replace itself. */
export function compiledWords(repo: string, behind: string | undefined, platform = process.platform): string[] {
  if (behind?.endsWith(" available")) return [behind, `download: https://github.com/${repo}/releases/latest`];
  return [
    behind ? `${behind} on main` : "this is a built wisp",
    `source: https://github.com/${repo}`,
    platform === "win32" ? "build it there with bun run build:windows" : "bun run build:linux, then dist/wisp install",
  ];
}
