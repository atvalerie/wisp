// `wisp update` and `wisp changelog`.
import { join } from "node:path";
import { clientFolder } from "../client/identity.ts";
import { installTo } from "../install.ts";
import { mayAnswer } from "../local-socket.ts";
import { compiledWords, type Run, updateSource } from "./apply.ts";
import { CHANGELOG } from "./changelog.ts";
import { checkUpdate, type Follow, type Update, updateSettings, updateWords } from "./check.ts";
import { type Commit, thisCommit } from "./commit.ts";
import { type DownloadSteps, downloads, updateDownload } from "./download.ts";
import { type InstallRecord, installRecord, updateInstalled } from "./installed.ts";

type Io = { out(line: string): void; err(line: string): void };

const stdio: Io = {
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
};

/**
 * What enter or `wisp update` does here: pull the checkout wisp runs from, rebuild an install, take
 * the release's program from GitHub, or say how. `follow: "releases"` moves to the newer release only.
 */
export type How =
  | { kind: "source"; root: string; follow?: Follow }
  | { kind: "installed"; record: InstallRecord; follow?: Follow }
  | { kind: "download"; exe: string }
  | { kind: "told" };

export function howToUpdate(
  commit: Commit | undefined,
  folder: string,
  platform = process.platform,
  exe = process.execPath,
): How {
  const { follow } = updateSettings(join(folder, "config.toml"), process.env, !!commit?.source);
  if (commit?.source) return { kind: "source", root: commit.source, follow };
  const record = platform === "win32" ? undefined : installRecord(folder);
  if (record) return { kind: "installed", record, follow };
  // A built wisp with no checkout behind it: the release's own program, when it follows releases.
  // Never one run by another program, as bun runs the tests.
  const wisp = /^wisp(\.exe)?$/i.test(exe.split(/[\\/]/).at(-1) ?? "");
  if (commit && follow === "releases" && wisp && downloads(platform)) return { kind: "download", exe };
  return { kind: "told" };
}

/** The panel's hint for `how`. */
export const HOW_WORDS: Record<How["kind"], string> = {
  source: "enter - update",
  installed: "enter - pull, build and install",
  download: "enter - download and install",
  told: "enter - how to update",
};

type Steps = {
  exec?: Run;
  put?: (from: string, dir: string) => void;
  which?: (name: string) => string | null;
  download?: DownloadSteps;
};

/** Runs `how`. `update` is main's news, for a wisp that can only say how far behind it is. */
export async function updateBy(
  how: How,
  commit: Commit | undefined,
  repo: string,
  update: Update | undefined,
  steps: Steps = {},
): Promise<{ ok: boolean; lines: string[] }> {
  if (how.kind === "download") {
    if (!update) return { ok: false, lines: ["not updated: GitHub could not be asked for the latest release"] };
    return updateDownload(how.exe, repo, update.release, steps.download);
  }
  const release = how.kind !== "told" && how.follow === "releases" ? { version: update?.release } : undefined;
  if (how.kind === "source") return updateSource(how.root, steps.exec, release);
  if (how.kind === "installed")
    return updateInstalled(how.record, commit?.sha, { ...steps, put: steps.put ?? installTo, release });
  return { ok: true, lines: compiledWords(repo, updateWords(update)) };
}

type Opts = Steps & {
  commit?: Commit;
  folder?: string;
  socket?: string;
  fetch?: typeof fetch;
  io?: Io;
  /** The program to replace, this one unless given. */
  exe?: string;
};

/** The words after an update: reopen, and restart the core here if one runs. */
export function afterUpdate(lines: string[], ok: boolean, socket: string | undefined): string[] {
  const restart = ok && lines.some((l) => l.startsWith("updated")) && socket && mayAnswer(socket);
  return restart ? [...lines, "wisp restart - restart the core on this computer"] : lines;
}

export async function updateCommand(o: Opts = {}): Promise<number> {
  const io = o.io ?? stdio;
  const commit = o.commit ?? thisCommit();
  const folder = o.folder ?? clientFolder();
  const { repo, follow } = updateSettings(join(folder, "config.toml"), process.env, !!commit?.source);
  const how = howToUpdate(commit, folder, process.platform, o.exe);
  // A wisp that only says how, or one that moves to a release, needs GitHub's answer first.
  const asks = how.kind === "told" || how.kind === "download" || follow === "releases";
  const update =
    asks && commit
      ? await checkUpdate({ sha: commit.sha, repo, follow, cache: join(folder, "update.json"), fetch: o.fetch })
      : undefined;
  const done = await updateBy(how, commit, repo, update, { ...o, download: o.download ?? { fetch: o.fetch } });
  for (const line of afterUpdate(done.lines, done.ok, o.socket)) (done.ok ? io.out : io.err)(line);
  return done.ok ? 0 : 1;
}

export function changelogCommand(io: Io = stdio): number {
  io.out(CHANGELOG.trimEnd());
  return 0;
}
