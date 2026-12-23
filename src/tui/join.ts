import { knownCores } from "../client/cores.ts";
import { clientFolder } from "../client/identity.ts";
import { deadline } from "../client/kept.ts";
import { linkText } from "../client/session-link.ts";
import { type JoinIO, type JoinTarget, joinTarget } from "../worker/join.ts";
import { firstRunScreen } from "./first-run-screen.ts";
import { lendHere } from "./lend.ts";
import { remoteUi } from "./main.ts";

/** As long as pairing may take before the screen says so: the welcome's own deadline. */
export const PAIR_MS = 15_000;

/** A session link kept: the computer's name and the session it opens. */
export type Linked = { linked: string; session?: string };

/**
 * Pairs with the invite and keeps the core, or keeps the core with a session link, or says why
 * not in one line for the screen.
 */
export async function pairInvite(
  ticket: string,
  cwd: string,
  folder?: string,
): Promise<JoinTarget | Linked | { problem: string }> {
  const text = linkText(ticket);
  if (text) {
    const { keepLink, visitorName } = await import("./join-link.ts");
    const kept = await keepLink(text, visitorName(), folder ?? clientFolder());
    return "problem" in kept ? kept : { linked: kept.name, ...(kept.session ? { session: kept.session } : {}) };
  }
  const said: string[] = [];
  const io: JoinIO = {
    out: () => {},
    err: (l) => void said.push(l.replace(/^wisp join: /, "")),
    cwd,
    ...(folder ? { folder } : {}),
  };
  try {
    const target = await deadline(joinTarget([ticket], io), PAIR_MS);
    return typeof target === "number" ? { problem: said.at(-1) ?? "could not join" } : target;
  } catch (error) {
    return { problem: `could not join: ${(error as Error).message}` };
  }
}

/** The client on the computer just joined. The pairing's connection serves this folder first. */
export async function runJoined(target: JoinTarget): Promise<"local" | undefined> {
  return remoteUi(
    target.core.name,
    undefined,
    (state, changed) => void lendHere(state, changed, state.at, target.core.name, undefined, target),
  );
}

/** `wisp join` on a terminal: pairs or finds the core, then the client beside the worker. */
export async function joinUi(argv: string[], io: JoinIO): Promise<number | "local"> {
  const target = await joinTarget(argv, io);
  if (typeof target === "number") return target;
  return (await runJoined(target)) ?? 0;
}

/**
 * `wisp join`: the client beside the worker on a terminal, the worker alone with --headless or
 * without one. With no invite and nothing paired, the first-run screen asks for one.
 */
export async function joinEntry(argv: string[]): Promise<number | "local"> {
  const links = await import("./join-link.ts");
  if (links.isLinkArg(argv)) return links.joinLink(argv, (l) => process.stderr.write(`${l}\n`));
  if (argv.includes("--headless") || !process.stdin.isTTY || !process.stdout.isTTY) {
    return (await import("../worker/join-main.ts")).joinMain(argv);
  }
  if (!argv.some((a) => a.startsWith("wisp1:")) && !knownCores(clientFolder()).length) {
    return (await firstRun()) === "local" ? "local" : 0;
  }
  return joinUi(argv, { out: (l) => process.stdout.write(`${l}\n`), err: (l) => process.stderr.write(`${l}\n`) });
}

/** The first-run screen, then the client on the core joined, or "local" for the caller to start one. */
export async function firstRun(): Promise<"local" | "done"> {
  const chosen = await firstRunScreen({ cwd: process.cwd(), pair: (ticket, cwd) => pairInvite(ticket, cwd) });
  if (chosen.kind === "local") return "local";
  if (chosen.kind === "joined" && (await runJoined(chosen.target)) === "local") return "local";
  if (chosen.kind === "linked" && (await remoteUi(chosen.name, chosen.session)) === "local") return "local";
  return "done";
}
