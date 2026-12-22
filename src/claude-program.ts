import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { win32 } from "node:path";

/**
 * The installed Claude Code, or undefined. On Windows npm puts a `.cmd` on PATH, so the program it
 * starts is found instead, and the installer's folder is tried when PATH lacks it (kb/installed-claude.md).
 */
export function claudeProgram(
  platform: string = process.platform,
  which: (name: string) => string | null = Bun.which,
  home = homedir(),
  exists: (path: string) => boolean = existsSync,
): string | undefined {
  const found = which("claude") ?? undefined;
  if (platform !== "win32") return found;
  if (found && !/\.(cmd|bat|ps1)$/i.test(found)) return found;
  const places = [win32.join(home, ".local", "bin", "claude.exe")];
  if (found) {
    places.unshift(
      win32.join(win32.dirname(found), "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe"),
    );
  }
  return places.find(exists) ?? found;
}

/** The command that starts Claude Code on a profile's folder: for PowerShell when it is a Windows one. */
export function signInCommand(dir?: string, platform: string = process.platform): string {
  if (!dir) return "claude";
  if (platform !== "win32" && !/^[a-zA-Z]:[\\/]/.test(dir)) return `CLAUDE_CONFIG_DIR=${dir} claude`;
  return `$env:CLAUDE_CONFIG_DIR="${dir.replace(/^~(?=[\\/]|$)/, "$HOME")}"; claude`;
}
