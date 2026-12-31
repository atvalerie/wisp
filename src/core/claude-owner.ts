// Who a Claude Code transcript belongs to, and handing it to this profile's account (kb/claude-owner.md).
import { closeSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type Owner = { accountUuid: string; organizationUuid: string };

/** How much of a transcript's end is read for its owner rows: Claude Code writes one per request. */
const TAIL = 256 * 1024;

/**
 * The account a config folder is signed into, as its newest transcripts' `session-owner` rows name
 * it. The pair most of the newest few name wins. Undefined when none says, as on a fresh profile.
 */
export function profileOwner(configDir: string, except?: string, newest = 30): Owner | undefined {
  const projects = join(configDir, "projects");
  const files: { path: string; at: number }[] = [];
  for (const project of list(projects)) {
    for (const name of list(join(projects, project))) {
      if (!name.endsWith(".jsonl")) continue;
      const path = join(projects, project, name);
      if (path === except) continue;
      try {
        files.push({ path, at: statSync(path).mtimeMs });
      } catch {}
    }
  }
  files.sort((a, b) => b.at - a.at);
  const votes = new Map<string, { owner: Owner; n: number }>();
  for (const { path } of files.slice(0, newest)) {
    const owner = ownerRows(tail(path)).at(-1);
    if (!owner) continue;
    const key = `${owner.accountUuid} ${owner.organizationUuid}`;
    const vote = votes.get(key) ?? { owner, n: 0 };
    vote.n++;
    votes.set(key, vote);
  }
  return [...votes.values()].sort((a, b) => b.n - a.n)[0]?.owner;
}

/** The owner rows in transcript text, in order. Rows without both ids (an API key's) are left out. */
export function ownerRows(text: string): Owner[] {
  const owners: Owner[] = [];
  for (const line of text.split("\n")) {
    if (!line.includes('"session-owner"')) continue;
    try {
      const row = JSON.parse(line);
      if (row.type !== "session-owner") continue;
      if (typeof row.accountUuid === "string" && typeof row.organizationUuid === "string") {
        owners.push({ accountUuid: row.accountUuid, organizationUuid: row.organizationUuid });
      }
    } catch {}
  }
  return owners;
}

/**
 * Rewrites every `session-owner` row of a transcript to `owner`, so Claude Code resumes it on this
 * account instead of refusing. Returns how many rows changed. The file is replaced whole, never torn.
 */
export function adoptTranscript(file: string, owner: Owner): number {
  const lines = readFileSync(file, "utf8").split("\n");
  let changed = 0;
  const out = lines.map((line) => {
    if (!line.includes('"session-owner"')) return line;
    let row: Record<string, unknown>;
    try {
      row = JSON.parse(line);
    } catch {
      return line;
    }
    if (row.type !== "session-owner") return line;
    if (row.accountUuid === owner.accountUuid && row.organizationUuid === owner.organizationUuid) return line;
    changed++;
    return JSON.stringify({ ...row, ...owner, via: "login" });
  });
  if (!changed) return 0;
  const temp = `${file}.wisp-${process.pid}`;
  writeFileSync(temp, out.join("\n"), { mode: 0o600 });
  renameSync(temp, file);
  return changed;
}

function list(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function tail(path: string): string {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const size = statSync(path).size;
    const length = Math.min(size, TAIL);
    const bytes = Buffer.alloc(length);
    readSync(fd, bytes, 0, length, size - length);
    return bytes.toString("utf8");
  } catch {
    return "";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
