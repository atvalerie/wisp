/** The installed Codex, or undefined. */
export function codexProgram(which: (name: string) => string | null = Bun.which): string | undefined {
  return which("codex") ?? undefined;
}

/** Set by a Codex session for its own children. A Codex started inside one must not get them (kb/nested-session-env.md). */
export const CODEX_NESTED = [
  "CODEX_APPLY_PATCH_PRESERVE_LINE_ENDINGS",
  "CODEX_CI",
  "CODEX_INTERNAL_ORIGINATOR_OVERRIDE",
  "CODEX_SANDBOX",
  "CODEX_SANDBOX_NETWORK_DISABLED",
  "CODEX_SESSION_ID",
  "CODEX_THREAD_ID",
  "CODEX_TOOL_CALL_ID",
  "CODEX_TURN_ID",
];

/** The command that signs Codex in on a profile's folder: for PowerShell when it is a Windows one. Codex will not make the folder. */
export function codexSignIn(dir?: string, platform: string = process.platform): string {
  if (!dir) return "codex login";
  if (platform !== "win32" && !/^[a-zA-Z]:[\\/]/.test(dir)) return `mkdir -p ${dir} && CODEX_HOME=${dir} codex login`;
  const path = `"${dir.replace(/^~(?=[\\/]|$)/, "$HOME")}"`;
  return `mkdir -Force ${path}; $env:CODEX_HOME=${path}; codex login`;
}
