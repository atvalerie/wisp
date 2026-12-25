import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { signInCommand } from "../claude-program.ts";
import { CODEX_NESTED, codexSignIn } from "../codex-program.ts";
import type { CoreInfo } from "../protocol.ts";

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

/** This environment for an agent on a profile: a parent session's variables out, the folder in. */
export function launchEnv(
  env: Record<string, string | undefined>,
  dir: string | undefined,
  home = homedir(),
  backend = "claude",
): Record<string, string | undefined> {
  const out = { ...env };
  for (const name of [...NESTED, ...CODEX_NESTED]) delete out[name];
  // Codex keeps a CODEX_HOME of the person's own, as the core's does for a profile without a folder.
  if (backend === "claude") delete out.CLAUDE_CONFIG_DIR;
  if (dir) out[backend === "codex" ? "CODEX_HOME" : "CLAUDE_CONFIG_DIR"] = inHome(dir, home);
  return out;
}

export const inHome = (dir: string, home = homedir()) =>
  dir === "~" || dir.startsWith("~/") ? join(home, dir.slice(1)) : dir;

/** The agent to run here to sign in, when the core reads this UI's config file. Else the command by hand. */
export function signInPlan(
  info: CoreInfo | undefined,
  configPath: string,
  which: (name: string) => string | null,
  dir?: string,
  exists: (path: string) => boolean = existsSync,
  backend = "claude",
): { run: string[] } | { byHand: string } {
  const codex = backend === "codex";
  const command = codex ? codexSignIn(dir) : `${signInCommand(dir)}, then /login in it`;
  const program = which(backend);
  const here = !!info?.configExists && info.config === resolve(configPath) && exists(configPath);
  if (!program || !here) return { byHand: command };
  return { run: codex ? [program, "login"] : [program] };
}

/** A gateway's own sign-in (`nexus login`), run here on the same terms as the agent's. */
export function gatewaySignInPlan(
  info: CoreInfo | undefined,
  configPath: string,
  which: (name: string) => string | null,
  argv: string[],
  exists: (path: string) => boolean = existsSync,
): { run: string[] } | { byHand: string } {
  const program = argv[0] ? which(argv[0]) : null;
  const here = !!info?.configExists && info.config === resolve(configPath) && exists(configPath);
  if (!program || !here) return { byHand: argv.join(" ") };
  return { run: [program, ...argv.slice(1)] };
}
