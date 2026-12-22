import { cpSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Copies one conversation of Codex from one config folder to another, so it can be resumed there.
 * Nothing else in either folder is read or written. Returns why it could not.
 */
export function carryThread(from: string, to: string, id: string): string | undefined {
  if (!existsSync(to)) return `${to} does not exist`;
  const missing = `the conversation ${id} was not found in ${from}`;
  if (!/^[\w-]+$/.test(id)) return missing;
  try {
    // One file for a conversation, by the day it began. A `.zst` is one Codex has compressed.
    const [file] = new Bun.Glob(`sessions/**/rollout-*-${id}.jsonl{,.zst}`).scanSync({ cwd: from });
    if (!file) return missing;
    mkdirSync(dirname(join(to, file)), { recursive: true, mode: 0o700 });
    cpSync(join(from, file), join(to, file));
  } catch (error) {
    const { code, message } = error as NodeJS.ErrnoException;
    return code === "ENOENT" ? missing : `copying the conversation failed: ${message}`;
  }
  return undefined;
}
