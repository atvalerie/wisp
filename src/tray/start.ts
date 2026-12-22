import { readTrayConfig } from "./config.ts";
import { selfCommand } from "./terminal.ts";

/** Whether there is a desktop to show a tray on: on Linux a session bus and a display. Not macOS yet. */
export function hasDesktop(env: Record<string, string | undefined>, platform: string): boolean {
  if (platform === "win32") return true;
  if (platform !== "linux") return false;
  return !!env.DBUS_SESSION_BUS_ADDRESS && !!(env.WAYLAND_DISPLAY || env.DISPLAY);
}

/** Starts `wisp tray` beside the core. A tray that cannot start, or stops early, is one log line. */
export function startTray(opts: {
  config: string;
  socket: string;
  note(line: string): void;
  env?: Record<string, string | undefined>;
  platform?: string;
}): { stop(): void } {
  const env = opts.env ?? process.env;
  const read = readTrayConfig(opts.config);
  for (const problem of read.problems) opts.note(`config: ${problem}`);
  if (!read.tray || !hasDesktop(env, opts.platform ?? process.platform)) return { stop() {} };
  let stopping = false;
  try {
    const p = Bun.spawn([...selfCommand(), "tray", "--socket", opts.socket, "--config", opts.config], {
      stdio: ["ignore", "ignore", "pipe"],
      env,
      windowsHide: true,
    });
    void (async () => {
      const said = (await new Response(p.stderr).text()).trim().split("\n").at(-1);
      const code = await p.exited;
      if (!stopping && code !== 0) opts.note(`tray: stopped (${said || `exit ${code}`}), the core goes on without it`);
    })();
    return {
      stop: () => {
        stopping = true;
        p.kill();
      },
    };
  } catch (error) {
    opts.note(`tray: could not start (${(error as Error).message})`);
    return { stop() {} };
  }
}
