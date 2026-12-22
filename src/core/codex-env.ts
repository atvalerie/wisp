import { homedir } from "node:os";
import { join } from "node:path";
import { CODEX_NESTED } from "../codex-program.ts";
import { NESTED } from "./claude.ts";

/** Codex's own folder when a profile names none. */
export const codexHome = (dir?: string) => dir ?? (process.env.CODEX_HOME || join(homedir(), ".codex"));

/** `dir`: the profile's folder. An API key in the core's environment is not used unless asked for (kb/api-key-removed.md). */
export function codexEnv(keepApiKey: boolean, dir: string | undefined) {
  const env = { ...process.env };
  if (!keepApiKey) {
    delete env.OPENAI_API_KEY;
    delete env.CODEX_API_KEY;
  }
  for (const name of [...NESTED, ...CODEX_NESTED]) delete env[name];
  if (dir) env.CODEX_HOME = dir;
  return env;
}
