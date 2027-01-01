// The files of a session's folder before each prompt, in a git repository of wisp's own
// (kb/rewind-snapshots.md). The project's own .git is never read or written.
import { lstatSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import type { SessionId } from "../protocol.ts";

/** What a snapshot leaves out, and how many are kept (kb/rewind-limits.md). */
export const SNAPSHOT_LIMITS = {
  /** A file larger than this is not saved. */
  fileBytes: 10 * 1024 * 1024,
  /** A folder with more files than this, or more bytes, is not saved at all. */
  files: 20_000,
  totalBytes: 500 * 1024 * 1024,
  /** A folder whose listing takes longer than this is not saved. */
  scanMs: 5_000,
  /** How long a folder found too big is not looked at again. */
  tooBigMs: 10 * 60_000,
  /** Prompts of one session whose files are kept. */
  keep: 100,
  /** Snapshots between two `git gc --auto`. */
  gcEvery: 25,
};

type Scan = { tree: string } | { tooBig: true };

/** One repository per folder, its refs `refs/wisp/<session>/<name>`. Calls on one folder run in turn. */
export class Snapshots {
  private readonly chains = new Map<string, Promise<unknown>>();
  private readonly tooBig = new Map<string, number>();
  private taken = 0;

  /** `git`: the program, or null when it is not installed: then nothing is saved. */
  constructor(
    private readonly data: string,
    private readonly git: string | null,
    private readonly limits = SNAPSHOT_LIMITS,
  ) {}

  get on(): boolean {
    return this.git !== null;
  }

  /** Saves the folder as `name`. False when it is over the limits: then `name` is gone. */
  take(cwd: string, session: SessionId, name: string): Promise<boolean> {
    return this.queue(cwd, async (repo) => {
      const scan = await this.scan(repo, cwd);
      const ref = refOf(session, name);
      if ("tooBig" in scan) {
        await this.run(repo, cwd, ["update-ref", "-d", ref]);
        return false;
      }
      const commit = await this.run(repo, cwd, ["commit-tree", scan.tree, "-m", `${session} ${name}`]);
      await this.run(repo, cwd, ["update-ref", ref, commit.trim()]);
      if (/^p\d+$/.test(name)) await this.prune(repo, cwd, session);
      if (++this.taken % this.limits.gcEvery === 0) await this.run(repo, cwd, ["gc", "--auto", "--quiet"]);
      return true;
    });
  }

  /** The names the session has saved. */
  names(cwd: string, session: SessionId): Promise<Set<string>> {
    return this.queue(cwd, async (repo) => new Set(await this.refs(repo, cwd, session)));
  }

  /** How many files differ between the folder now and `name`. Undefined when either cannot be read. */
  changed(cwd: string, session: SessionId, name: string): Promise<number | undefined> {
    return this.queue(cwd, async (repo) => {
      const had = await this.resolve(repo, cwd, session, name);
      if (!had) return undefined;
      const scan = await this.scan(repo, cwd);
      if ("tooBig" in scan) return undefined;
      const out = await this.run(repo, cwd, ["diff-tree", "-r", "-z", "--name-only", had, scan.tree]);
      return out.split("\0").filter(Boolean).length;
    });
  }

  /** Puts the folder back as `name` saved it: changed and removed files come back, newer ones go. */
  restore(cwd: string, session: SessionId, name: string): Promise<void> {
    return this.queue(cwd, async (repo) => {
      const had = await this.resolve(repo, cwd, session, name);
      if (!had) throw new Error(`no snapshot ${name}`);
      // The index must be the folder now, so files it has and `name` lacks are the ones removed.
      const scan = await this.scan(repo, cwd);
      if ("tooBig" in scan) throw new Error("the folder is too big to save now");
      await this.run(repo, cwd, ["read-tree", "--reset", "-u", had]);
    });
  }

  /** Makes `to` name what `from` names. */
  copy(cwd: string, session: SessionId, from: string, to: string): Promise<void> {
    return this.queue(cwd, async (repo) => {
      const had = await this.resolve(repo, cwd, session, from);
      if (had) await this.run(repo, cwd, ["update-ref", refOf(session, to), had]);
    });
  }

  /** Forgets one name of the session, or all of them. A repository no session uses goes. */
  drop(cwd: string, session: SessionId, name?: string): Promise<void> {
    if (this.git && !exists(join(this.repoOf(cwd), "HEAD"))) return Promise.resolve();
    return this.queue(cwd, async (repo) => {
      const names = name ? [name] : await this.refs(repo, cwd, session);
      await this.deleteRefs(
        repo,
        cwd,
        names.map((n) => refOf(session, n)),
      );
      const left = await this.run(repo, cwd, ["for-each-ref", "--count=1", "--format=%(refname)", "refs/wisp/"]);
      if (!left.trim()) rmSync(repo, { recursive: true, force: true });
    });
  }

  /** Runs `work` after what was asked of the folder before, with its repository made. */
  private queue<T>(cwd: string, work: (repo: string) => Promise<T>): Promise<T> {
    if (!this.git) return Promise.reject(new Error("git is not installed"));
    const repo = this.repoOf(cwd);
    const before = this.chains.get(repo) ?? Promise.resolve();
    const next = before
      .catch(() => {})
      .then(async () => {
        await this.made(repo, cwd);
        return work(repo);
      });
    this.chains.set(repo, next);
    const done = () => {
      if (this.chains.get(repo) === next) this.chains.delete(repo);
    };
    next.then(done, done);
    return next;
  }

  private repoOf(cwd: string): string {
    const key = new Bun.CryptoHasher("sha256").update(real(cwd)).digest("hex").slice(0, 20);
    return join(this.data, "snapshots", key);
  }

  private async made(repo: string, cwd: string): Promise<void> {
    if (exists(join(repo, "HEAD"))) return;
    mkdirSync(repo, { recursive: true, mode: 0o700 });
    await this.run(repo, cwd, ["init", "--quiet"]);
  }

  /**
   * Writes the folder into the index and a tree: what .gitignore ignores left out, and files over
   * the size limit. A folder over the count or size limit, or slow to list, is left out whole.
   */
  private async scan(repo: string, cwd: string): Promise<Scan> {
    const since = this.tooBig.get(repo);
    if (since !== undefined && Date.now() - since < this.limits.tooBigMs) return { tooBig: true };
    this.tooBig.delete(repo);
    this.exclude(repo, cwd, []);
    const listed = await this.list(repo, cwd);
    const big = (): Scan => {
      this.tooBig.set(repo, Date.now());
      return { tooBig: true };
    };
    if (!listed) return big();
    const large: string[] = [];
    const drop: string[] = [];
    let total = 0;
    for (const { path, cached } of listed) {
      // An embedded repository: git keeps only its commit, which says nothing of its files.
      if (path.endsWith("/")) continue;
      let size = 0;
      try {
        size = lstatSync(join(cwd, path)).size;
      } catch {}
      if (size > this.limits.fileBytes) {
        large.push(path);
        if (cached) drop.push(path);
        continue;
      }
      total += size;
      if (total > this.limits.totalBytes) return big();
    }
    // A path list makes `git add` match every path against every other: 30 times slower at 3000 files.
    this.exclude(repo, cwd, large);
    if (drop.length) {
      const args = ["rm", "--cached", "-q", "--ignore-unmatch", "--pathspec-from-file=-", "--pathspec-file-nul"];
      await this.run(repo, cwd, args, drop);
    }
    await this.run(repo, cwd, ["add", "-A"]);
    return { tree: (await this.run(repo, cwd, ["write-tree"])).trim() };
  }

  /** The files git would save, those of the last snapshot first. Undefined past the count or the time limit. */
  private async list(repo: string, cwd: string): Promise<{ path: string; cached: boolean }[] | undefined> {
    const args = ["ls-files", "-z", "-t", "--cached", "--others", "--exclude-standard"];
    const proc = Bun.spawn([this.git!, ...args], {
      cwd,
      env: envOf(repo, cwd),
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    const timer = setTimeout(() => proc.kill(), this.limits.scanMs);
    const out: { path: string; cached: boolean }[] = [];
    let rest = "";
    let over = false;
    const decoder = new TextDecoder();
    for await (const chunk of proc.stdout) {
      const parts = (rest + decoder.decode(chunk, { stream: true })).split("\0");
      rest = parts.pop() ?? "";
      for (const entry of parts) out.push({ path: entry.slice(2), cached: entry[0] !== "?" });
      if (out.length > this.limits.files) {
        over = true;
        proc.kill();
        break;
      }
    }
    clearTimeout(timer);
    const code = await proc.exited;
    if (over || proc.signalCode) return undefined;
    if (code !== 0) throw new Error(`git ls-files: ${(await new Response(proc.stderr).text()).trim()}`);
    return out;
  }

  /**
   * What `git add` leaves out beside .gitignore: files over the size limit, and wisp's data folder
   * when it is inside the session's folder (a session in the home folder).
   */
  private exclude(repo: string, cwd: string, large: string[]): void {
    const inside = relative(real(cwd), real(this.data));
    const within = inside && !inside.startsWith("..") && !isAbsolute(inside);
    const paths = [...(within ? [`${inside.split(sep).join("/")}/`] : []), ...large];
    const lines = paths.filter((p) => !p.includes("\n")).map((p) => `/${p.replace(/[\\*?[\]!# ]/g, "\\$&")}\n`);
    mkdirSync(join(repo, "info"), { recursive: true });
    writeFileSync(join(repo, "info", "exclude"), lines.join(""));
  }

  private async prune(repo: string, cwd: string, session: SessionId): Promise<void> {
    const prompts = (await this.refs(repo, cwd, session))
      .filter((n) => /^p\d+$/.test(n))
      .sort((a, b) => Number(b.slice(1)) - Number(a.slice(1)));
    const old = prompts.slice(this.limits.keep).map((n) => refOf(session, n));
    await this.deleteRefs(repo, cwd, old);
  }

  private async deleteRefs(repo: string, cwd: string, refs: string[]): Promise<void> {
    if (!refs.length) return;
    const lines = refs.map((r) => `delete ${r}\n`).join("");
    await this.run(repo, cwd, ["update-ref", "--stdin"], undefined, true, lines);
  }

  private async refs(repo: string, cwd: string, session: SessionId): Promise<string[]> {
    const out = await this.run(repo, cwd, ["for-each-ref", "--format=%(refname)", `refs/wisp/${session}/`]);
    const prefix = `refs/wisp/${session}/`;
    return out.split("\n").flatMap((r) => (r.startsWith(prefix) ? [r.slice(prefix.length)] : []));
  }

  private async resolve(repo: string, cwd: string, session: SessionId, name: string): Promise<string | undefined> {
    const out = await this.run(
      repo,
      cwd,
      ["rev-parse", "--quiet", "--verify", `${refOf(session, name)}^{commit}`],
      [],
      false,
    );
    return out.trim() || undefined;
  }

  /** Runs git on the repository with the folder as its work tree. `paths` go in NUL-separated on stdin. */
  private async run(
    repo: string,
    cwd: string,
    args: string[],
    paths?: string[],
    check = true,
    input?: string,
  ): Promise<string> {
    const stdin = paths?.length ? Buffer.from(`${paths.join("\0")}\0`) : input ? Buffer.from(input) : undefined;
    const proc = Bun.spawn([this.git!, "-c", "core.autocrlf=false", "-c", "core.quotepath=off", ...args], {
      cwd,
      env: envOf(repo, cwd),
      stdin: stdin ?? "ignore",
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    const [out, err, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (check && code !== 0) throw new Error(`git ${args[0]}: ${err.trim() || `exit ${code}`}`);
    return out;
  }
}

const refOf = (session: SessionId, name: string) => `refs/wisp/${session}/${name}`;

/** The environment of git here: none of the caller's own GIT_ variables, which could point it at the project's repository. */
function envOf(repo: string, cwd: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith("GIT_") && v !== undefined) env[k] = v;
  return {
    ...env,
    GIT_DIR: repo,
    GIT_WORK_TREE: cwd,
    GIT_LITERAL_PATHSPECS: "1",
    GIT_AUTHOR_NAME: "wisp",
    GIT_AUTHOR_EMAIL: "wisp@localhost",
    GIT_COMMITTER_NAME: "wisp",
    GIT_COMMITTER_EMAIL: "wisp@localhost",
  };
}

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

function exists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}
