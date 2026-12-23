import { commitLine, thisCommit } from "../update/commit.ts";
import type { JoinTarget } from "../worker/join.ts";
import { vtOutput } from "./console-win.ts";
import { Grid } from "./grid.ts";
import type { Linked } from "./join.ts";
import { drawJoin, type JoinView, joinFailed, joinInput, joinView } from "./join-view.ts";
import { type Input, reader } from "./keys.ts";
import { paint } from "./paint.ts";
import { configPath, load } from "./settings.ts";
import { enterTerminal } from "./term.ts";

export type FirstRunChoice =
  | { kind: "joined"; target: JoinTarget }
  | { kind: "linked"; name: string; session?: string }
  | { kind: "local" }
  | { kind: "quit" };

type Opts = {
  cwd: string;
  pair(ticket: string, cwd: string): Promise<JoinTarget | Linked | { problem: string }>;
};

/**
 * Runs one input on the first-run view: a pairing is awaited with the screen kept, and a failure
 * stays on it with the reason. Resolves `done` once a way in is chosen.
 */
export function firstRunFlow(view: JoinView, opts: Opts, changed: () => void, done: (c: FirstRunChoice) => void) {
  return async (input: Input) => {
    const out = joinInput(view, input);
    changed();
    if (!out) return;
    if (out.kind === "quit" || out.kind === "close") return done({ kind: "quit" });
    if (out.kind === "local") return done({ kind: "local" });
    if (out.kind !== "pair") return;
    const got = await opts.pair(out.ticket, view.cwd);
    if ("linked" in got)
      return done({ kind: "linked", name: got.linked, ...(got.session ? { session: got.session } : {}) });
    if (!("problem" in got)) return done({ kind: "joined", target: got });
    joinFailed(view, got.problem);
    changed();
  };
}

/** The first-run screen on its own, before any client: it owns the terminal until a choice is made. */
export async function firstRunScreen(opts: Opts): Promise<FirstRunChoice> {
  if (!(await vtOutput())) return (await import("./first-run-plain.ts")).plainFirstRun(opts);
  const { settings } = load(configPath());
  const view = joinView(true, opts.cwd);
  const commit = thisCommit();
  if (commit) view.version = commitLine(commit);
  const term = enterTerminal();
  let prev: Grid | null = null;
  const render = () => {
    const width = process.stdout.columns || 80;
    const height = process.stdout.rows || 24;
    const grid = new Grid(width, height);
    drawJoin(view, grid, { x: 2, y: 1, width: Math.max(10, width - 4), height: Math.max(4, height - 2) });
    term.write(paint(prev, grid, settings.colors));
    prev = grid;
  };
  const resized = () => {
    prev = null;
    render();
  };
  process.stdout.on("resize", resized);
  const chosen = Promise.withResolvers<FirstRunChoice>();
  const step = firstRunFlow(view, opts, render, chosen.resolve);
  const incoming = reader();
  const decoder = new TextDecoder();
  let escTimer: Timer | undefined;
  const data = (chunk: Buffer) => {
    clearTimeout(escTimer);
    for (const each of incoming.feed(decoder.decode(chunk, { stream: true }))) void step(each);
    if (!incoming.waiting()) return;
    escTimer = setTimeout(() => {
      for (const i of incoming.flush()) void step(i);
    }, 30);
  };
  process.stdin.on("data", data);
  process.stdin.resume();
  render();
  const choice = await chosen.promise;
  process.stdin.off("data", data);
  process.stdout.off("resize", resized);
  process.stdin.pause();
  term.leave();
  return choice;
}
