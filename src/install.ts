import { chmodSync, copyFileSync, existsSync, mkdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { clientFolder } from "./client/identity.ts";
import { selfCommand } from "./tray/terminal.ts";
import { recordInstall } from "./update/installed.ts";

export const INSTALL_USAGE = `usage:
  wisp install [--to DIR]   copy this wisp into DIR (default ~/.local/bin) so it runs as wisp`;

type Io = { out(line: string): void; err(line: string): void };

const io: Io = {
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
};

/** Copies the program at `from` to `dir/wisp`, replacing what is there by a rename. Returns the path. */
export function installTo(from: string, dir: string): string {
  mkdirSync(dir, { recursive: true });
  const to = join(dir, "wisp");
  // A rename leaves a running wisp on its old file. Writing over it in place fails with ETXTBSY.
  const temp = `${to}.new-${process.pid}`;
  try {
    copyFileSync(from, temp);
    chmodSync(temp, 0o755);
    renameSync(temp, to);
  } finally {
    rmSync(temp, { force: true });
  }
  return to;
}

/** Whether `dir` is one of the folders in `path`. */
export function onPath(dir: string, path: string | undefined): boolean {
  return (path ?? "")
    .split(delimiter)
    .filter(Boolean)
    .some((entry) => resolve(entry) === resolve(dir));
}

export function installCommand(argv: string[], out: Io = io, folder = clientFolder()): number {
  let dir = join(homedir(), ".local/bin");
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--to" && i + 1 < argv.length) dir = resolve(argv[++i]!);
    else {
      out.err(INSTALL_USAGE);
      return 2;
    }
  }
  if (process.platform === "win32") {
    out.err("wisp: on Windows, install.ps1 installs wisp and puts it on your PATH:");
    out.err("  irm https://raw.githubusercontent.com/atvalerie/wisp/main/install.ps1 | iex");
    return 1;
  }
  const self = selfCommand();
  if (self.length > 1) {
    out.err("wisp: install copies a built wisp. Build one with bun run build:linux, then run dist/wisp install");
    return 1;
  }
  const from = realpathSync(self[0]!);
  const target = join(dir, "wisp");
  // The checkout that built it, so `wisp update` can rebuild and install again (src/update/installed.ts).
  recordInstall(folder, from, target);
  if (existsSync(target) && realpathSync(target) === from) {
    out.out(`${target} is already this wisp`);
    return 0;
  }
  installTo(from, dir);
  out.out(`installed ${target}`);
  if (!onPath(dir, process.env.PATH)) out.out(`${dir} is not on PATH: add it in your shell's profile`);
  return 0;
}
