import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { CoreInfo } from "../protocol.ts";
import { signInCommand } from "./views/settings-account.ts";

/** What a Claude Code session sets for its children, kept from Claude Code run from here (kb nested-session-env). */
export const NESTED = [
  "AI_AGENT",
  "CLAUDECODE",
  "CLAUDE_AGENT_SDK_VERSION",
  "CLAUDE_CODE_CHILD_NOTES_DIR",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS",
  "CLAUDE_EFFORT",
  "CLAUDE_PID",
];

/** This environment for Claude Code on a profile: the parent session's variables out, the folder in. */
export function launchEnv(
  env: Record<string, string | undefined>,
  dir: string | undefined,
  home = homedir(),
): Record<string, string | undefined> {
  const out = { ...env };
  for (const name of NESTED) delete out[name];
  delete out.CLAUDE_CONFIG_DIR;
  if (dir) out.CLAUDE_CONFIG_DIR = dir === "~" || dir.startsWith("~/") ? join(home, dir.slice(1)) : dir;
  return out;
}

/** Claude Code to run here to sign in, when the core reads this UI's config file. Else the command by hand. */
export function signInPlan(
  info: CoreInfo | undefined,
  configPath: string,
  which: (name: string) => string | null,
  dir?: string,
  exists: (path: string) => boolean = existsSync,
): { run: string } | { byHand: string } {
  const command = `${signInCommand(dir)}, then /login in it`;
  const claude = which("claude");
  const here = !!info?.configExists && info.config === resolve(configPath) && exists(configPath);
  if (!claude || !here) return { byHand: command };
  return { run: claude };
}
