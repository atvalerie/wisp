import { type Dirent, readdirSync } from "node:fs";
import { join } from "node:path";
import type { FileEntry } from "../protocol.ts";

/** How long a folder's list is kept. */
const KEEP_MS = 5000;
/** How many entries a walk outside git reads at most. */
const WALK_LIMIT = 50_000;

const lists = new Map<string, { at: number; entries: Promise<FileEntry[]> }>();

/**
 * Files and folders under `cwd` matching `query`, best first. The query only filters the list of
 * what is under `cwd`, so it cannot name anything outside.
 */
export async function listFiles(cwd: string, query: string, limit: number): Promise<FileEntry[]> {
  const entries = await entriesOf(cwd);
  const q = query.toLowerCase();
  const ranked: { entry: FileEntry; rank: number }[] = [];
  for (const entry of entries) {
    const path = entry.path.toLowerCase();
    const name = path.slice(path.lastIndexOf("/") + 1);
    const rank = rankOf(name, path, q);
    if (rank >= 0) ranked.push({ entry, rank });
  }
  ranked.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (a.entry.path.length !== b.entry.path.length) return a.entry.path.length - b.entry.path.length;
    return a.entry.path < b.entry.path ? -1 : 1;
  });
  return ranked.slice(0, limit).map((r) => r.entry);
}

/** A name that starts with the query, then a name that contains it, then a path that does. -1 for none. */
function rankOf(name: string, path: string, q: string): number {
  if (name.startsWith(q)) return 0;
  if (name.includes(q)) return 1;
  if (path.includes(q)) return 2;
  return -1;
}

/** Drops every kept list. */
export function forgetFiles(): void {
  lists.clear();
}

function entriesOf(cwd: string): Promise<FileEntry[]> {
  const kept = lists.get(cwd);
  if (kept && Date.now() - kept.at < KEEP_MS) return kept.entries;
  const entries = fromGit(cwd).then((files) => (files ? withFolders(files) : walk(cwd)));
  lists.set(cwd, { at: Date.now(), entries });
  entries.catch(() => lists.delete(cwd));
  return entries;
}

/** Tracked and untracked files that are not ignored, relative to `cwd`. Undefined outside a work tree. */
async function fromGit(cwd: string): Promise<string[] | undefined> {
  try {
    const git = Bun.spawn(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      cwd,
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
    });
    const out = await new Response(git.stdout).text();
    if ((await git.exited) !== 0) return undefined;
    return [...new Set(out.split("\0").filter(Boolean))];
  } catch {
    return undefined;
  }
}

function withFolders(files: string[]): FileEntry[] {
  const folders = new Set<string>();
  for (const file of files) {
    for (let at = file.indexOf("/"); at !== -1; at = file.indexOf("/", at + 1)) folders.add(file.slice(0, at));
  }
  return [...[...folders].map((path) => ({ path, dir: true })), ...files.map((path) => ({ path, dir: false }))];
}

/** Breadth first, skipping dot folders and node_modules, stopping at WALK_LIMIT entries. */
function walk(cwd: string): FileEntry[] {
  const out: FileEntry[] = [];
  const pending = [""];
  while (pending.length && out.length < WALK_LIMIT) {
    const rel = pending.shift()!;
    let names: Dirent[];
    try {
      names = readdirSync(join(cwd, rel), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of names) {
      const path = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) {
        if (d.name.startsWith(".") || d.name === "node_modules") continue;
        out.push({ path, dir: true });
        pending.push(path);
      } else {
        out.push({ path, dir: false });
      }
    }
  }
  return out;
}
