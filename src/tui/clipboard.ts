import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

type Env = Record<string, string | undefined>;

/** Runs a program and gives its output, or undefined when it fails or takes over `ms`. Never blocks. */
export async function run(cmd: string[], input?: Uint8Array, ms = 4000): Promise<Uint8Array | undefined> {
  try {
    const p = Bun.spawn(cmd, {
      stdin: input ? new Blob([input]) : "ignore",
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
    });
    const timer = setTimeout(() => p.kill(), ms);
    const out = new Uint8Array(await new Response(p.stdout).arrayBuffer());
    clearTimeout(timer);
    return (await p.exited) === 0 ? out : undefined;
  } catch {
    return undefined;
  }
}

/** A program on the given PATH, by its full path, so a test's stub is the only one that can run. */
export const tool = (name: string, env: Env) => Bun.which(name, { PATH: env.PATH ?? env.Path ?? "" }) ?? undefined;

/**
 * The clipboard's picture. Linux: Wayland's `wl-paste`, else X11's `xclip`, the first type the core
 * takes. Windows: Windows PowerShell's `Get-Clipboard -Format Image` saved to a temporary PNG, since
 * pwsh dropped that format. `missing` when no tool is there, `none` when it holds no picture.
 */
export async function clipboardPicture(
  env: Env = process.env,
  platform: string = process.platform,
): Promise<Uint8Array | "missing" | "none"> {
  if (platform === "win32") return windowsPicture(env);
  const wl = tool("wl-paste", env);
  const x = tool("xclip", env);
  const which = pickTool(env, wl, x);
  if (!which) return "missing";
  const ask = (args: string[]) => run(which === "wl" ? [wl!, ...args] : [x!, "-selection", "clipboard", ...args, "-o"]);
  const listed = new TextDecoder()
    .decode((await ask(which === "wl" ? ["--list-types"] : ["-t", "TARGETS"])) ?? new Uint8Array())
    .split(/\s+/);
  const type = TYPES.find((t) => listed.includes(t));
  if (!type) return "none";
  const bytes = await ask(["-t", type]);
  return bytes?.length ? bytes : "none";
}

function pickTool(env: Env, wl: string | undefined, x: string | undefined): "wl" | "x" | undefined {
  if (env.WAYLAND_DISPLAY && wl) return "wl";
  if (env.DISPLAY && x) return "x";
  if (wl) return "wl";
  if (x) return "x";
  return undefined;
}

async function windowsPicture(env: Env): Promise<Uint8Array | "missing" | "none"> {
  const shell = tool("powershell.exe", env);
  if (!shell) return "missing";
  const file = join(env.TEMP || tmpdir(), `wisp-paste-${process.pid}-${Date.now()}.png`);
  const quoted = file.replace(/'/g, "''");
  const script =
    "$i = Get-Clipboard -Format Image; if ($null -eq $i) { exit 3 }; " +
    `$i.Save('${quoted}', [System.Drawing.Imaging.ImageFormat]::Png)`;
  await run([shell, "-NoProfile", "-NonInteractive", "-STA", "-Command", script], undefined, 8000);
  const saved = Bun.file(file);
  const bytes = (await saved.exists()) ? new Uint8Array(await saved.arrayBuffer()) : undefined;
  await rm(file, { force: true });
  return bytes?.length ? bytes : "none";
}

export const missingTool = (platform: string = process.platform) =>
  platform === "win32"
    ? "pasting a picture needs Windows PowerShell (powershell.exe) on the PATH"
    : "pasting a picture needs wl-paste (wl-clipboard) on Wayland or xclip on X11";
