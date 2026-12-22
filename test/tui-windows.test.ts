import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeProgram, signInCommand } from "../src/claude-program.ts";
import { configPath as coreConfigPath } from "../src/core/config.ts";
import { pushTitle } from "../src/core/push.ts";
import { isPipe, userPipe } from "../src/local-socket.ts";
import { clipboardPicture, missingTool } from "../src/tui/clipboard.ts";
import { canSuspend, endSignals, uiTarget } from "../src/tui/platform.ts";
import { configPath } from "../src/tui/settings.ts";
import { folderName, home as homePath } from "../src/tui/views/parts.ts";
import { tinyPng } from "./support/fake.ts";

const dirs: string[] = [];
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), "wisp-windows-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

test("on Windows the UI's settings file sits with the device key in %APPDATA%\\wisp", () => {
  expect(configPath({ APPDATA: "C:\\Users\\ann\\AppData\\Roaming" }, "win32")).toBe(
    "C:\\Users\\ann\\AppData\\Roaming\\wisp\\config.toml",
  );
  expect(configPath({ APPDATA: "C:\\x", XDG_CONFIG_HOME: "/cfg" }, "win32")).toBe("\\cfg\\wisp\\config.toml");
  expect(configPath({ XDG_CONFIG_HOME: "/cfg" }, "linux")).toBe("/cfg/wisp/config.toml");
});

test("wisp opens the local core once one ran here, and before that Windows opens the computers it joined", () => {
  const fresh = { bare: true, ran: false };
  const ran = { bare: true, ran: true };
  for (const platform of ["linux", "win32"]) {
    expect(uiTarget([], fresh, platform)).toEqual({ firstRun: true });
    expect(uiTarget([], ran, platform)).toEqual({ local: true });
    expect(uiTarget(["bob"], ran, platform)).toEqual({ local: true });
  }
  expect(uiTarget([], { bare: false, ran: false }, "linux")).toEqual({ local: true });
  expect(uiTarget(["bob"], fresh, "linux")).toEqual({ local: true });
  expect(uiTarget(["bob", "work"], fresh, "win32")).toEqual({ core: "bob", others: ["work"] });
});

test("the core on Windows reads the settings file the UI writes", () => {
  const env = { APPDATA: "C:\\Users\\ann\\AppData\\Roaming" };
  expect(coreConfigPath(env, "win32")).toBe(configPath(env, "win32"));
});

test("the user's pipe keeps one random name, and a file that holds none is refused", () => {
  const dir = temp();
  const pipe = userPipe(dir);
  expect(pipe).toMatch(/^\\\\\.\\pipe\\wisp-[0-9a-f]{32}$/);
  expect(isPipe(pipe)).toBe(true);
  expect(userPipe(dir)).toBe(pipe);
  expect(userPipe(temp())).not.toBe(pipe);
  expect(isPipe("/run/user/1000/wisp/core.sock")).toBe(false);
  writeFileSync(join(dir, "pipe"), "..\\other\n");
  expect(() => userPipe(dir)).toThrow("does not hold a pipe name");
});

test("Claude Code on Windows is the program npm's .cmd starts, or the installer's when PATH lacks it", () => {
  const home = "C:\\Users\\ann";
  const native = `${home}\\.local\\bin\\claude.exe`;
  const npm = `${home}\\AppData\\Roaming\\npm`;
  const inNpm = `${npm}\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe`;
  const find = (onPath: string | null, there: string[]) =>
    claudeProgram(
      "win32",
      () => onPath,
      home,
      (p) => there.includes(p),
    );
  expect(find(native, [])).toBe(native);
  expect(find(`${npm}\\claude.cmd`, [inNpm, native])).toBe(inNpm);
  expect(find(null, [native])).toBe(native);
  expect(find(null, [])).toBeUndefined();
  expect(signInCommand("C:\\work", "linux")).toBe('$env:CLAUDE_CONFIG_DIR="C:\\work"; claude');
  expect(signInCommand("~/.claude-work", "win32")).toBe('$env:CLAUDE_CONFIG_DIR="$HOME/.claude-work"; claude');
  expect(signInCommand("~/.claude-work", "linux")).toBe("CLAUDE_CONFIG_DIR=~/.claude-work claude");
});

test("a Windows folder is shown by its name and under ~, and a push names it", () => {
  const home = "C:\\Users\\ann";
  expect(folderName(`${home}\\project`, home)).toBe("project");
  expect(homePath(`${home}\\project`, home)).toBe("~\\project");
  expect(folderName("/tmp/a\\b", "/home/ann")).toBe("a\\b");
  expect(pushTitle({ cwd: `${home}\\project` }, true)).toBe("a session in project");
});

test("a Windows console ends the UI on ctrl+c, ctrl+break or closing, and has no ctrl+z", () => {
  expect(Object.keys(endSignals("win32"))).toEqual(["SIGINT", "SIGBREAK", "SIGHUP"]);
  expect(Object.keys(endSignals("linux"))).toContain("SIGQUIT");
  expect(canSuspend("win32")).toBe(false);
  expect(canSuspend("linux")).toBe(true);
});

test("on Windows the clipboard's picture comes from Windows PowerShell through a temporary PNG, and never from wl-paste", async () => {
  const bin = temp();
  const tmp = temp();
  const png = join(bin, "clip.png");
  writeFileSync(png, tinyPng());
  const shell = join(bin, "powershell.exe");
  writeFileSync(join(bin, "wl-paste"), `#!/bin/sh\ncat '${png}'\n`);
  chmodSync(join(bin, "wl-paste"), 0o755);
  expect(await clipboardPicture({ PATH: bin, TEMP: tmp }, "win32")).toBe("missing");
  expect(missingTool("win32")).toBe("pasting a picture needs Windows PowerShell (powershell.exe) on the PATH");
  writeFileSync(
    shell,
    `#!/bin/sh\nfor a; do s="$a"; done\ncase "$s" in *"Get-Clipboard -Format Image"*) ;; *) exit 9 ;; esac\nto=$(printf '%s' "$s" | sed "s/.*Save('\\([^']*\\)'.*/\\1/")\ncp '${png}' "$to"\n`,
  );
  chmodSync(shell, 0o755);
  expect(await clipboardPicture({ PATH: bin, TEMP: tmp }, "win32")).toEqual(new Uint8Array(tinyPng()));
  expect(readdirSync(tmp)).toEqual([]);
  writeFileSync(shell, `#!/bin/sh\nexit 3\n`);
  expect(await clipboardPicture({ PATH: bin, TEMP: tmp }, "win32")).toBe("none");
});
