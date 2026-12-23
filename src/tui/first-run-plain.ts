import type { JoinTarget } from "../worker/join.ts";
import type { FirstRunChoice } from "./first-run-screen.ts";
import type { Linked } from "./join.ts";
import { ticketProblem } from "./join-view.ts";

type Opts = {
  cwd: string;
  pair(ticket: string, cwd: string): Promise<JoinTarget | Linked | { problem: string }>;
};
type IO = { out(text: string): void; line(): Promise<string | undefined> };

/** The first-run choices as numbered lines, for a console that cannot draw the screen. */
export async function plainFirstRun(opts: Opts, io: IO = stdio()): Promise<FirstRunChoice> {
  io.out("wisp: coding agents on this computer or on one that invites you.\n\n");
  const ways = ["Join with an invite or link", "Run agents on this machine", "Quit"];
  for (const [i, w] of ways.entries()) io.out(`  ${i + 1}  ${w}\n`);
  for (;;) {
    io.out("Type a number and press enter: ");
    const said = (await io.line())?.trim();
    const way = said === undefined ? "Quit" : ways[Number(said) - 1];
    if (way === "Quit") return { kind: "quit" };
    if (way === "Run agents on this machine") return { kind: "local" };
    if (way === "Join with an invite or link") break;
  }
  for (;;) {
    io.out("Paste the invite or link and press enter: ");
    const ticket = (await io.line())?.replace(/\s+/g, "");
    if (ticket === undefined) return { kind: "quit" };
    const problem = ticketProblem(ticket);
    const got = problem ? { problem } : await opts.pair(ticket, opts.cwd);
    if ("problem" in got) {
      io.out(`${got.problem}\n`);
      continue;
    }
    if ("linked" in got) {
      io.out(`Joined ${got.linked}.\n`);
      return { kind: "linked", name: got.linked, ...(got.session ? { session: got.session } : {}) };
    }
    io.out(`Joined ${got.core.name}.\n`);
    return { kind: "joined", target: got };
  }
}

function stdio(): IO {
  const lines: string[] = [];
  const waiting: ((l: string | undefined) => void)[] = [];
  let rest = "";
  let ended = false;
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    rest += chunk;
    for (let at = rest.indexOf("\n"); at !== -1; at = rest.indexOf("\n")) {
      const line = rest.slice(0, at).replace(/\r$/, "");
      rest = rest.slice(at + 1);
      const w = waiting.shift();
      if (w) w(line);
      else lines.push(line);
    }
  });
  process.stdin.on("end", () => {
    ended = true;
    for (const w of waiting.splice(0)) w(undefined);
  });
  process.stdin.resume();
  return {
    out: (text) => void process.stdout.write(text),
    line: () => {
      if (lines.length) return Promise.resolve(lines.shift());
      if (ended) return Promise.resolve(undefined);
      return new Promise((r) => waiting.push(r));
    },
  };
}

/** A console opened by a double-click closes when wisp ends: an error waits for enter first, so it can be read. */
export async function holdOpen(message: string) {
  const io = stdio();
  io.out(`${message}\n\nenter - close\n`);
  await io.line();
}
