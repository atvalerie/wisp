// A folder's Claude Code conversations, for `/import` to pick from (kb/claude-import.md).
import { closeSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ClaudeConversation } from "../protocol.ts";
import { claudeProject } from "./claude-fork.ts";
import { transcriptRows } from "./claude-history.ts";

/** How much of each end of a transcript is read for its title. */
const EDGE = 128 * 1024;

/** Newest first, at most `most`, leaving out `taken`: those a wisp session already goes on with. */
export function claudeConversations(
  configDir: string,
  cwd: string,
  taken: Set<string>,
  most = 50,
): ClaudeConversation[] {
  const dir = join(configDir, "projects", claudeProject(cwd));
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const found = names.flatMap((name) => {
    const id = name.slice(0, -".jsonl".length);
    if (!name.endsWith(".jsonl") || taken.has(id)) return [];
    try {
      const s = statSync(join(dir, name));
      return s.size ? [{ id, path: join(dir, name), at: s.mtimeMs, size: s.size }] : [];
    } catch {
      return [];
    }
  });
  found.sort((a, b) => b.at - a.at);
  return found.slice(0, most).flatMap((f) => {
    const title = titleOf(f.path, f.size);
    return title === undefined ? [] : [{ id: f.id, path: f.path, at: f.at, title }];
  });
}

/** Its title, else its first prompt's first line. Undefined for one with no prompt, which has nothing to import. */
function titleOf(path: string, size: number): string | undefined {
  const tail = transcriptRows(read(path, Math.max(0, size - EDGE), Math.min(size, EDGE)));
  const titled = tail.findLast((r) => r.type === "ai-title" && r.aiTitle)?.aiTitle;
  if (titled) return titled;
  const head = transcriptRows(read(path, 0, Math.min(size, EDGE)));
  for (const row of head) {
    if (row.type !== "user" || row.isMeta || row.isCompactSummary || row.isSidechain) continue;
    const content = row.message?.content;
    const text =
      typeof content === "string"
        ? content
        : Array.isArray(content) && !content.some((c) => c?.type === "tool_result")
          ? content.find((c) => c?.type === "text")?.text
          : undefined;
    if (typeof text === "string" && text.trim()) return text.trim().split("\n")[0]!.slice(0, 80);
  }
  return undefined;
}

function read(path: string, from: number, length: number): string {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const bytes = Buffer.alloc(length);
    readSync(fd, bytes, 0, length, from);
    return bytes.toString("utf8");
  } catch {
    return "";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
