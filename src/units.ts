import { spawn } from "node:child_process";
import type { SpawnedProcess, SpawnOptions } from "@anthropic-ai/claude-agent-sdk";

/** Runs a command to its end: its exit code and its trimmed stdout. 127 when it could not start. */
export type Run = (cmd: string[]) => { code: number; out: string };

/** `env` always given: Bun's own default is the environment the process started with, not `process.env` now. */
export function runSync(cmd: string[], env: Record<string, string | undefined> = process.env) {
  try {
    const p = Bun.spawnSync(cmd, {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      env: { ...env },
      windowsHide: true,
    });
    return { code: p.exitCode ?? 1, out: p.stdout.toString().trim() };
  } catch {
    return { code: 127, out: "" };
  }
}

/** What may stand in a unit name we build: session and agent ids, and a prefix. */
const NAME = /^[A-Za-z0-9_]{1,64}$/;
const PREFIX = /^[a-z][a-z0-9-]{0,39}$/;

export type UnitsOptions = {
  run?: Run;
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  pid?: number;
  /** A clock for scope names, so a restart never meets the name of a scope still holding leftovers. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

/**
 * systemd's user manager on Linux: the core and each session's agent in units of their own, so the
 * memory killer takes one session and never the terminal that started the core (kb/systemd-units.md).
 * Without a manager every method gives back today's behaviour.
 */
export class Units {
  private readonly run: Run;
  private readonly env: Record<string, string | undefined>;
  private known: boolean | undefined;
  private seq = 0;

  constructor(private readonly o: UnitsOptions = {}) {
    this.env = o.env ?? process.env;
    this.run = o.run ?? ((cmd) => runSync(cmd, this.env));
  }

  /** `wisp` unless WISP_UNIT_PREFIX names another, as a test does. */
  get prefix(): string {
    const p = this.env.WISP_UNIT_PREFIX;
    return p && PREFIX.test(p) ? p : "wisp";
  }

  /** Asked once: Linux, not turned off by WISP_SYSTEMD=off, and a user manager that answers. */
  available(): boolean {
    if (this.known === undefined) {
      this.known =
        (this.o.platform ?? process.platform) === "linux" &&
        this.env.WISP_SYSTEMD !== "off" &&
        this.run(["systemctl", "--user", "show", "--property=Version", "--value"]).code === 0;
    }
    return this.known;
  }

  /** The command that starts the core in the background, in a scope of its own the memory killer passes over. */
  core(command: string[]): string[] {
    if (!this.available()) return command;
    const name = `${this.prefix}-core`;
    // A second core, for another data folder, or one still on its way out.
    const unit = this.active(`${name}.scope`) ? `${name}-${this.o.pid ?? process.pid}` : name;
    return [
      "systemd-run",
      "--user",
      "--scope",
      "--collect",
      "--quiet",
      `--unit=${unit}`,
      "--property=ManagedOOMPreference=avoid",
      "--",
      ...command,
    ];
  }

  /** The slice holding every agent process a session started, and what they left. */
  slice(session: string): string | undefined {
    if (!this.available() || !NAME.test(session)) return undefined;
    return `${this.prefix}-session-${session}.slice`;
  }

  /** A command for one agent process in a new scope in its session's slice, or undefined without a manager. */
  agent(session: string, agent: string, command: string[]): { command: string[]; scope: string } | undefined {
    const slice = this.slice(session);
    if (!slice || !NAME.test(agent)) return undefined;
    const stamp = `${(this.o.now ?? Date.now)().toString(36)}${(this.seq++).toString(36)}`;
    const scope = `${this.prefix}-session-${session}-${agent}-${stamp}.scope`;
    return {
      scope,
      command: [
        "systemd-run",
        "--user",
        "--scope",
        "--quiet",
        `--unit=${scope}`,
        `--slice=${slice}`,
        "--property=TimeoutStopSec=5s",
        "--",
        ...command,
      ],
    };
  }

  /** Whether the memory killer ended this scope. Forgets the scope either way. */
  async outOfMemory(scope: string): Promise<boolean> {
    const sleep = this.o.sleep ?? Bun.sleep;
    for (let i = 0; i < 20; i++) {
      const [state, result] = this.run([
        "systemctl",
        "--user",
        "show",
        "--property=ActiveState",
        "--property=Result",
        "--value",
        scope,
      ]).out.split("\n");
      if (state === "failed" || state === "inactive") {
        if (state === "failed") this.run(["systemctl", "--user", "reset-failed", scope]);
        return result === "oom-kill";
      }
      // Still active: the process ended and something it started lives on.
      if (state === "active") return false;
      await sleep(100);
    }
    return false;
  }

  /** Stops what a session's agent processes left, once the session ends for good. */
  stopSession(session: string): void {
    const slice = this.slice(session);
    if (!slice) return;
    this.run(["systemctl", "--user", "stop", "--no-block", slice]);
    this.run(["systemctl", "--user", "reset-failed", `${slice.slice(0, -".slice".length)}-*.scope`]);
  }

  private active(unit: string): boolean {
    return this.run(["systemctl", "--user", "is-active", "--quiet", unit]).code === 0;
  }
}

/** The one every part of this process asks. */
export const units = new Units();

/** The SDK's spawn hook: Claude Code as `command`, its stderr to `stderr` as the SDK's own spawn would. */
export function spawnIn(command: (given: string[]) => string[], stderr: (text: string) => void) {
  return (o: SpawnOptions): SpawnedProcess => {
    const [file, ...args] = command([o.command, ...o.args]);
    const child = spawn(file!, args, {
      cwd: o.cwd,
      env: o.env,
      signal: o.signal,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (text: string) => stderr(text));
    return child;
  };
}
