// The Nexus CLI of Fireworks, asked for its sign-in and models (kb/nexus-gateway.md). Its output may
// hold the account's email and never goes to a note or a log.

/** How long `nexus` may take: `status` checks the key with Fireworks. */
const NEXUS_WAIT_MS = 20_000;

/** The installed Nexus, or undefined. */
export const nexusProgram = (): string | undefined => Bun.which("nexus", { PATH: process.env.PATH ?? "" }) ?? undefined;

/** `nexus` arguments for a Nexus home of another account, or the person's own. */
export const nexusArgs = (home: string | undefined, ...rest: string[]) => [...(home ? ["--home", home] : []), ...rest];

/** What prints the stored Fireworks key: the agent runs it, so the key is in no file wisp writes. */
export function keyExport(home: string | undefined): { command: string; args: string[] } {
  return { command: nexusProgram() ?? "nexus", args: nexusArgs(home, "key", "export", "--stored-only") };
}

/** `signedIn`: null when the key is there and Fireworks could not be reached to check it. */
export type NexusStatus = { signedIn: boolean | null; email?: string };

export type NexusModel = { id: string; name: string; context?: number; vision?: boolean };

/** The last status of each Nexus home, by `--home` (the person's own is ""). Memory only. */
const known = new Map<string, NexusStatus>();

export const knownStatus = (home: string | undefined) => known.get(home ?? "");

/** `nexus status --json`, kept for `knownStatus`. A missing Nexus or an answer it cannot read is signed out. */
export async function nexusStatus(home: string | undefined): Promise<NexusStatus> {
  const answer = (await run(nexusArgs(home, "status", "--json"))) as {
    auth?: { signedIn?: unknown; email?: unknown };
  } | null;
  const auth = answer?.auth;
  const signedIn = auth?.signedIn === true ? true : auth?.signedIn === null ? null : false;
  const status: NexusStatus = {
    signedIn,
    ...(signedIn && typeof auth?.email === "string" && auth.email ? { email: auth.email } : {}),
  };
  known.set(home ?? "", status);
  return status;
}

/** `nexus model list --json`: its `models[]` rows with a `shortId`, as the gateway takes them. */
export async function nexusModels(home: string | undefined): Promise<NexusModel[]> {
  const answer = (await run(nexusArgs(home, "model", "list", "--json"))) as { models?: unknown } | null;
  if (!Array.isArray(answer?.models)) throw new Error("nexus model list gave no models");
  const models: NexusModel[] = [];
  for (const row of answer.models as Record<string, unknown>[]) {
    const id = typeof row?.shortId === "string" ? row.shortId : undefined;
    if (!id) continue;
    const name = typeof row.displayName === "string" && row.displayName ? row.displayName : id;
    const context = typeof row.maxInputTokens === "number" && row.maxInputTokens > 0 ? row.maxInputTokens : undefined;
    models.push({ id, name, ...(context ? { context } : {}), ...(row.vision === true ? { vision: true } : {}) });
  }
  return models;
}

/** Runs `nexus` and reads the JSON it prints, or null. Its output is never passed on. */
async function run(args: string[]): Promise<unknown> {
  const program = nexusProgram();
  if (!program) return null;
  const child = Bun.spawn([program, ...args], { stdin: "ignore", stdout: "pipe", stderr: "ignore", windowsHide: true });
  const timer = setTimeout(() => child.kill(), NEXUS_WAIT_MS);
  try {
    const out = await new Response(child.stdout).text();
    await child.exited;
    // `status` exits 1 when signed out and still prints its answer.
    const start = out.indexOf("{");
    const end = out.lastIndexOf("}");
    return start === -1 || end < start ? null : JSON.parse(out.slice(start, end + 1));
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
