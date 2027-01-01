import type { WorkChange, WorkImage, WorkOp } from "../protocol.ts";
import { edit, makeFolder, read, write } from "./files.ts";
import { capped, confine, OUTPUT_MAX, WorkFailure } from "./paths.ts";
import { glob, grep } from "./search.ts";

const RUN_MS = 120_000;
const RUN_MAX_MS = 600_000;

export type ToolResult = { ok: boolean; text: string; change?: WorkChange; image?: WorkImage };

/** The shell a command runs in, named for the model. */
export function shellName(platform = process.platform, which: (cmd: string) => string | null = Bun.which): string {
  if (platform === "win32") return which("pwsh") ? "PowerShell 7 (pwsh)" : "Windows PowerShell";
  return "a POSIX shell (sh)";
}

export function shellFor(
  command: string,
  platform = process.platform,
  env: Record<string, string | undefined> = process.env,
  which: (cmd: string) => string | null = Bun.which,
): string[] {
  if (platform === "win32") {
    const exe = which("pwsh") ? "pwsh" : "powershell.exe";
    return [
      exe,
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ${command}`,
    ];
  }
  return [env.SHELL || "/bin/sh", "-c", command];
}

/** Ends a command and every process it started. */
export function killTree(
  pid: number,
  platform = process.platform,
  spawn: (cmd: string[]) => unknown = (cmd) =>
    Bun.spawn(cmd, { stdout: "ignore", stderr: "ignore", windowsHide: true }),
) {
  if (platform === "win32") {
    spawn(["taskkill", "/T", "/F", "/PID", String(pid)]);
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
}

export async function kept(
  stream: ReadableStream<Uint8Array>,
  max = OUTPUT_MAX,
): Promise<{ text: string; dropped: number }> {
  const decoder = new TextDecoder();
  let text = "";
  let dropped = 0;
  for await (const chunk of stream) {
    if (text.length >= max) {
      dropped += chunk.byteLength;
      continue;
    }
    text += decoder.decode(chunk, { stream: true });
    if (text.length > max) {
      dropped += new TextEncoder().encode(text.slice(max)).byteLength;
      text = text.slice(0, max);
    }
  }
  return { text, dropped };
}

export async function run(
  at: { root: string | readonly string[]; cwd: string },
  input: Record<string, unknown>,
): Promise<ToolResult> {
  if (typeof input.command !== "string" || input.command.trim() === "") throw new WorkFailure("a command is needed");
  const t = input.timeout;
  if (t !== undefined && (typeof t !== "number" || !Number.isFinite(t) || t <= 0)) {
    throw new WorkFailure("timeout is a number of milliseconds");
  }
  const ms = Math.min(typeof t === "number" ? t : RUN_MS, RUN_MAX_MS);
  const cwd = confine(at.root, at.cwd, ".");
  // A group of its own on Unix, so a timeout ends what the command started too.
  const proc = Bun.spawn(shellFor(input.command), {
    cwd,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    detached: process.platform !== "win32",
    windowsHide: true,
  });
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    killTree(proc.pid);
  }, ms);
  const [out, err, code] = await Promise.all([
    kept(proc.stdout, OUTPUT_MAX - 12_000),
    kept(proc.stderr, 10_000),
    proc.exited,
  ]);
  clearTimeout(timer);
  const more = (s: { dropped: number }) => (s.dropped ? `\n[${s.dropped} more bytes not kept]` : "");
  const parts = [
    out.text.trimEnd() + more(out),
    err.text.trimEnd() && `[stderr]\n${err.text.trimEnd()}${more(err)}`,
  ].filter((p) => p.trim());
  if (late) {
    parts.push(`[stopped after ${ms} ms]`);
  } else if (code !== 0) {
    parts.push(`[exit code ${code}]`);
  }
  return { ok: !late && code === 0, text: capped(parts.join("\n") || "(no output)") };
}

/** Any failure becomes text: nothing a call asks for can stop the worker. */
/** `root`: the folder lent, or every folder lent with the session's first. */
export async function runTool(
  root: string | readonly string[],
  cwd: string,
  tool: WorkOp,
  input: Record<string, unknown>,
): Promise<ToolResult> {
  try {
    const main = typeof root === "string" ? root : root[0]!;
    const at = { root, cwd: confine(root, main, typeof cwd === "string" ? cwd : "") };
    const given = input && typeof input === "object" ? input : {};
    switch (tool) {
      case "read":
        return { ok: true, ...read(at, given) };
      case "write":
        return { ok: true, ...write(at, given) };
      case "edit":
        return { ok: true, ...edit(at, given) };
      case "glob":
        return { ok: true, text: await glob(at, given) };
      case "grep":
        return { ok: true, text: await grep(at, given) };
      case "run":
        return await run(at, given);
      case "folder":
        return { ok: true, text: makeFolder(at, given) };
      default:
        return { ok: false, text: `this computer has no tool ${String(tool).slice(0, 40)}` };
    }
  } catch (error) {
    if (error instanceof WorkFailure) return { ok: false, text: error.message };
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, text: capped(`the tool failed: ${message}`, 2000) };
  }
}
