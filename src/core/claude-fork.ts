import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** Claude Code's folder under `projects/` for a working folder. */
export const claudeProject = (cwd: string) => cwd.replace(/[^A-Za-z0-9]/g, "-");

/** Claude Code's transcript of conversation `id`, looked for in each config folder in turn. */
export function claudeTranscript(dirs: (string | undefined)[], id: string): string | undefined {
  if (!/^[\w-]+$/.test(id)) return undefined;
  const all = [...dirs, process.env.CLAUDE_CONFIG_DIR, join(homedir(), ".claude")];
  for (const dir of all) {
    if (!dir) continue;
    const projects = join(dir, "projects");
    let names: string[] = [];
    try {
      names = readdirSync(projects);
    } catch {
      continue;
    }
    for (const name of names) {
      const file = join(projects, name, `${id}.jsonl`);
      if (existsSync(file)) return file;
    }
  }
  return undefined;
}

type Entry = {
  uuid?: string;
  parentUuid?: string | null;
  type?: string;
  isSidechain?: boolean;
  isMeta?: boolean;
  isCompactSummary?: boolean;
  message?: { role?: string; content?: unknown };
};

/** A person's prompt in an entry, or undefined for tool results, notes the CLI adds and summaries. */
function promptText(e: Entry): string | undefined {
  if (e.type !== "user" || e.isMeta || e.isCompactSummary || e.isSidechain) return undefined;
  const content = e.message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  if (content.some((c) => c?.type === "tool_result")) return undefined;
  const text = content.flatMap((c) => (c?.type === "text" && typeof c.text === "string" ? [c.text] : []));
  return text.length ? text.join("\n") : undefined;
}

/** The transcripts in the same project folder as `file`, newest first, for a conversation wisp lost track of. */
export function siblingTranscripts(file: string, most = 50): string[] {
  const folder = dirname(file);
  try {
    return readdirSync(folder)
      .filter((name) => name.endsWith(".jsonl"))
      .map((name) => join(folder, name))
      .map((path) => ({ path, at: statSync(path).mtimeMs }))
      .sort((a, b) => b.at - a.at)
      .slice(0, most)
      .map((f) => f.path);
  } catch {
    return [];
  }
}

/**
 * Where to fork a conversation wisp kept no point for (kb/rewind-points.md): just after the turn of
 * the last prompt kept, `kept`, before the next prompt in that chain, or at its end when none
 * follows. `index` is how many of the agent's prompts come before it, to pick among prompts with
 * the same words. `earlier`, the prompt before it, must come before it too when given, so a
 * transcript of another session that shares one sentence is not taken.
 */
export function claudeForkPoint(file: string, kept: string, index: number, earlier?: string): string | undefined {
  let lines: string[];
  try {
    lines = readFileSync(file, "utf8").split("\n");
  } catch {
    return undefined;
  }
  const byUuid = new Map<string, Entry>();
  let leaf: Entry | undefined;
  for (const line of lines) {
    if (!line.trim()) continue;
    let e: Entry;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (!e.uuid || e.isSidechain) continue;
    byUuid.set(e.uuid, e);
    if (e.type === "user" || e.type === "assistant") leaf = e;
  }
  // The main chain, oldest first, from the last message back through its parents.
  const chain: Entry[] = [];
  const seen = new Set<string>();
  for (let e = leaf; e?.uuid && !seen.has(e.uuid); e = e.parentUuid ? byUuid.get(e.parentUuid) : undefined) {
    seen.add(e.uuid);
    chain.unshift(e);
  }
  const prompts = chain.flatMap((e, at) => {
    const said = promptText(e);
    return said === undefined ? [] : [{ at, said }];
  });
  // wisp adds notes and what an agent missed before the person's words, so they are looked for inside.
  const has = (said: string, text: string) => {
    const words = text.trim().slice(0, 500);
    return words !== "" && said.includes(words);
  };
  const matches = prompts.map((p, n) => ({ ...p, n })).filter((p) => has(p.said, kept));
  if (!matches.length) return undefined;
  const best = matches.reduce((a, b) => (Math.abs(b.n - index) < Math.abs(a.n - index) ? b : a));
  if (earlier !== undefined && !prompts.slice(0, best.n).some((p) => has(p.said, earlier))) return undefined;
  const next = prompts[best.n + 1];
  return next ? chain[next.at - 1]!.uuid : chain.at(-1)?.uuid;
}
