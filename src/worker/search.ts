import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { capped, confine, WorkFailure } from "./paths.ts";

type Where = { root: string | readonly string[]; cwd: string };

const RESULTS_MAX = 1000;
const SEARCH_FILE_MAX = 1024 * 1024;

function shown(found: string[], what: string): string {
  if (found.length === 0) return `No ${what}.`;
  const more = found.length > RESULTS_MAX ? `\n[${found.length - RESULTS_MAX} more not shown]` : "";
  return capped(found.slice(0, RESULTS_MAX).join("\n") + more);
}

export async function glob(at: Where, input: Record<string, unknown>): Promise<string> {
  if (typeof input.pattern !== "string" || input.pattern === "") throw new WorkFailure("a pattern is needed");
  const base = confine(at.root, at.cwd, input.path ?? ".");
  const found: string[] = [];
  for await (const rel of new Bun.Glob(input.pattern).scan({ cwd: base, onlyFiles: true, followSymlinks: false })) {
    try {
      confine(at.root, base, rel);
    } catch {
      continue;
    }
    found.push(rel);
    if (found.length > RESULTS_MAX * 4) break;
  }
  return shown(found.sort(), "files match");
}

/** By ripgrep when it is on the PATH, else by a plain walk. Links are not followed either way. */
export async function grep(at: Where, input: Record<string, unknown>, rg = Bun.which("rg")): Promise<string> {
  if (typeof input.pattern !== "string" || input.pattern === "") throw new WorkFailure("a pattern is needed");
  if (input.glob !== undefined && typeof input.glob !== "string") throw new WorkFailure("glob must be text");
  const mode = input.output_mode ?? "files_with_matches";
  if (mode !== "files_with_matches" && mode !== "content" && mode !== "count") {
    throw new WorkFailure("output_mode is files_with_matches, content or count");
  }
  const base = confine(at.root, at.cwd, input.path ?? ".");
  const q: Query = {
    pattern: input.pattern,
    glob: input.glob as string | undefined,
    mode,
    ignoreCase: input["-i"] === true,
  };
  return rg ? ripgrep(rg, base, q) : walk(at.root, base, q);
}

type Query = { pattern: string; glob?: string; mode: "files_with_matches" | "content" | "count"; ignoreCase: boolean };

async function ripgrep(rg: string, base: string, q: Query): Promise<string> {
  const args = [
    rg,
    "--no-config",
    "--color=never",
    "--no-heading",
    ...(q.ignoreCase ? ["-i"] : []),
    ...(q.glob ? ["--glob", q.glob] : []),
  ];
  const flags = { files_with_matches: "-l", count: "-c", content: "-n" };
  args.push(flags[q.mode], "--", q.pattern, ".");
  const proc = Bun.spawn(args, { cwd: base, stdout: "pipe", stderr: "pipe", stdin: "ignore", windowsHide: true });
  const timer = setTimeout(() => proc.kill(), 60_000);
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  clearTimeout(timer);
  if (code === 1) return "No matches.";
  if (code !== 0) throw new WorkFailure(`the search failed: ${capped(err.trim(), 2000)}`);
  const lines = out.split("\n").filter(Boolean);
  return shown(
    lines.map((l) => l.replace(/^\.\//, "")),
    "matches",
  );
}

function walk(root: string | readonly string[], base: string, q: Query): string {
  let re: RegExp;
  try {
    re = new RegExp(q.pattern, q.ignoreCase ? "i" : "");
  } catch {
    throw new WorkFailure("the pattern is not a valid regular expression");
  }
  const only = q.glob ? new Bun.Glob(q.glob) : undefined;
  const found: string[] = [];
  const visit = (path: string) => {
    if (found.length > RESULTS_MAX) return;
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat || stat.isSymbolicLink()) return;
    if (stat.isDirectory()) {
      if (path !== base && (basename(path) === ".git" || basename(path) === "node_modules")) return;
      for (const name of readdirSync(path).sort()) visit(join(path, name));
      return;
    }
    // Forward slashes, so a glob such as src/*.ts matches on Windows too.
    const rel = (relative(base, path) || basename(path)).split(sep).join("/");
    if (!stat.isFile() || stat.size > SEARCH_FILE_MAX) return;
    if (only && !only.match(rel) && !only.match(basename(path))) return;
    const content = readFileSync(path);
    if (content.subarray(0, 8192).includes(0)) return;
    const lines = content.toString("utf8").split("\n");
    const hits = lines.flatMap((line, i) => (re.test(line) ? [`${rel}:${i + 1}:${line}`] : []));
    if (hits.length === 0) return;
    if (q.mode === "files_with_matches") {
      found.push(rel);
    } else if (q.mode === "count") {
      found.push(`${rel}:${hits.length}`);
    } else {
      found.push(...hits);
    }
  };
  confine(root, base, ".");
  visit(base);
  return shown(found, "matches");
}
