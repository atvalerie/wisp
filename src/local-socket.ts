import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createFile } from "./durable.ts";

/** Whether a socket path is a Windows named pipe, which is no file: it is only found by connecting. */
export const isPipe = (path: string) => /^\\\\[.?]\\pipe\\/i.test(path);

/** Whether a core may be on the path. A pipe always may. */
export const mayAnswer = (path: string) => isPipe(path) || existsSync(path);

const NAME = /^wisp-[0-9a-f]{32}$/;

/** This user's pipe, its random name kept in `folder`, which only they can read (kb/windows-core.md). */
export function userPipe(folder: string): string {
  const path = join(folder, "pipe");
  if (!existsSync(path)) {
    try {
      createFile(path, `wisp-${randomBytes(16).toString("hex")}\n`);
    } catch (error) {
      // Another wisp made it first.
      if (!existsSync(path)) throw error;
    }
  }
  const name = readFileSync(path, "utf8").trim();
  if (!NAME.test(name)) throw new Error(`${path} does not hold a pipe name: remove it, then start wisp again`);
  return `\\\\.\\pipe\\${name}`;
}
