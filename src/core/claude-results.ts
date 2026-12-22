import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { CallId, FileChange, Image, LimitWindow } from "../protocol.ts";
import { imageSize } from "./image.ts";

type Patch = { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] };

/**
 * The file an Edit, Write or NotebookEdit result changed, from Claude Code's `tool_use_result`
 * (FileEditOutput, FileWriteOutput and NotebookEditOutput in sdk-tools.d.ts).
 */
export function fileChange(name: string, result: unknown, cwd: string): FileChange | undefined {
  if (typeof result !== "object" || result === null) return undefined;
  const r = result as Record<string, unknown>;
  if (r.staged === true) return undefined;
  // A worker's paths may be Windows ones, under a folder named with backslashes.
  const where = (path: string) => {
    if (path.startsWith(`${cwd}/`)) return relative(cwd, path);
    if (path.startsWith(`${cwd}\\`)) return path.slice(cwd.length + 1);
    return path;
  };
  if (name === "NotebookEdit") {
    if (typeof r.notebook_path !== "string" || typeof r.new_source !== "string") return undefined;
    const [added, removed] = lineCounts(typeof r.old_source === "string" ? r.old_source : "", r.new_source);
    return { path: where(r.notebook_path), added, removed };
  }
  if (name !== "Edit" && name !== "Write") return undefined;
  if (typeof r.filePath !== "string" || !Array.isArray(r.structuredPatch)) return undefined;
  let hunks = r.structuredPatch as Patch[];
  const isHunk = (h: Patch) =>
    typeof h === "object" && h !== null && Array.isArray(h.lines) && h.lines.every((l) => typeof l === "string");
  if (!hunks.every(isHunk)) return undefined;
  if (name === "Write" && r.type === "create" && !hunks.length && typeof r.content === "string") {
    const lines = r.content.split("\n");
    if (lines.at(-1) === "") lines.pop();
    hunks = [];
    if (lines.length) {
      hunks.push({ oldStart: 0, oldLines: 0, newStart: 1, newLines: lines.length, lines: lines.map((l) => `+${l}`) });
    }
  }
  const count = (mark: string) => hunks.reduce((n, h) => n + h.lines.filter((l) => l.startsWith(mark)).length, 0);
  return { path: where(r.filePath), added: count("+"), removed: count("-"), hunks };
}

/** Lines added and removed between two texts, around their common start and end. */
function lineCounts(before: string, after: string): [number, number] {
  const a = before ? before.split("\n") : [];
  const b = after ? after.split("\n") : [];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return [b.length - start - end, a.length - start - end];
}

type Reported = { utilization?: number; resetsAt?: number };

/** Plan windows from a rate limit event: `unifiedWindows` when the CLI sends it, else the one documented window. */
export function limitWindows(
  info: Reported & { rateLimitType?: string; unifiedWindows?: Record<string, Reported> },
): LimitWindow[] {
  const reported = info.unifiedWindows ?? (info.rateLimitType ? { [info.rateLimitType]: info } : {});
  const windows: LimitWindow[] = [];
  for (const [name, w] of Object.entries(reported)) {
    if (typeof w.utilization !== "number") continue;
    windows.push({
      name,
      usedPercent: Math.round(w.utilization * 1000) / 10,
      ...(w.resetsAt ? { resetsAt: w.resetsAt * 1000 } : {}),
    });
  }
  return windows;
}

export function resultContent(dir: string, call: CallId, content: unknown): { text: string; images?: Image[] } {
  if (typeof content === "string") return { text: content };
  if (!Array.isArray(content)) return { text: "" };
  const texts: string[] = [];
  const images: Image[] = [];
  for (const block of content) {
    if (block.type === "text") texts.push(block.text);
    if (block.type === "image" && block.source?.type === "base64") {
      images.push(saveImage(dir, call, images.length, block.source));
    }
  }
  return images.length ? { text: texts.join("\n"), images } : { text: texts.join("\n") };
}

function saveImage(dir: string, call: CallId, n: number, source: { media_type: string; data: string }): Image {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, `${call.replace(/[^\w-]/g, "_")}-${n}.${source.media_type.split("/")[1] ?? "bin"}`);
  const bytes = Buffer.from(source.data, "base64");
  writeFileSync(path, bytes, { mode: 0o600 });
  return { path, mime: source.media_type, ...imageSize(bytes) };
}

/** A short human line for a tool call: `Write hello.txt`, `Bash: ls -la`. */
export function toolTitle(name: string, input: unknown, cwd: string): string {
  const i = (input ?? {}) as Record<string, unknown>;
  if (name === "Bash" && typeof i.command === "string") return clip(`Bash: ${i.command}`);
  if (name === "AskUserQuestion" && Array.isArray(i.questions)) {
    const first = (i.questions[0] as { question?: unknown } | undefined)?.question;
    const more = i.questions.length > 1 ? `  +${i.questions.length - 1}` : "";
    if (typeof first === "string") return clip(`asks: ${first}${more}`);
  }
  if (name === "TodoWrite" && Array.isArray(i.todos)) {
    const done = i.todos.filter((t) => (t as { status?: unknown })?.status === "completed").length;
    return `todos  ${done} of ${i.todos.length} done`;
  }
  if (name === "mcp__wisp__send_file" && typeof i.path === "string" && typeof i.to === "string") {
    return clip(`send ${i.path.split(/[\\/]/).filter(Boolean).at(-1) ?? i.path} to ${i.to}`);
  }
  if (name === "mcp__wisp__fetch_file" && typeof i.path === "string" && typeof i.from === "string") {
    return clip(`fetch ${i.path.split(/[\\/]/).filter(Boolean).at(-1) ?? i.path} from ${i.from}`);
  }
  if (name === "mcp__wisp__ask_agent" && typeof i.agent === "string") {
    return clip(`ask ${i.agent}: ${typeof i.prompt === "string" ? i.prompt : ""}`);
  }
  if (name === "SendMessage" && typeof i.to === "string") return clip(`SendMessage to ${i.to}`);
  if (typeof i.subject === "string") return clip(`${name}: ${i.subject}`);
  const path = i.file_path ?? i.notebook_path ?? i.path;
  if (typeof path === "string") {
    const shown = path.startsWith(`${cwd}/`) || path.startsWith(`${cwd}\\`) ? path.slice(cwd.length + 1) : path;
    return clip(`${name} ${shown}`);
  }
  const main = i.pattern ?? i.url ?? i.query ?? i.description ?? i.prompt;
  return typeof main === "string" ? clip(`${name}: ${main}`) : name;
}

function clip(text: string): string {
  const line = text.split("\n")[0]!;
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}
