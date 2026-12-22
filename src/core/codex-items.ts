// Codex's thread items as the tool calls and results a session records (kb/codex-items.md).
import type { CallId, FileChange } from "../protocol.ts";
import { fileChange, resultContent, toolTitle } from "./claude-results.ts";
import type { FileUpdate, Item, McpContent, ToolContent } from "./codex-types.ts";

export type Call = { call: CallId; name: string; title: string; input: Record<string, unknown> };
export type Result = {
  call: CallId;
  ok: boolean;
  text: string;
  images?: { path: string; mime: string }[];
  change?: FileChange;
};

/** The tool calls an item stands for, named as Claude Code names them. A patch is one for each file. */
export function callsOf(item: Item, cwd: string): Call[] {
  const one = (name: string, input: Record<string, unknown>, title = toolTitle(name, input, cwd)): Call[] => [
    { call: item.id, name, title, input },
  ];
  switch (item.type) {
    case "commandExecution":
      return one("Bash", { command: plainCommand(item.command) });
    case "fileChange":
      return item.changes.map((change, i) => patchCall(partId(item.id, i), change, cwd));
    case "mcpToolCall":
      return one(`mcp__${item.server}__${item.tool}`, asInput(item.arguments));
    case "webSearch":
      if (item.action?.url) return one("WebFetch", { url: item.action.url });
      return one("WebSearch", { query: item.query });
    case "imageView":
      return one("Read", { file_path: item.path });
    case "imageGeneration":
      return one("ImageGeneration", item.savedPath ? { file_path: item.savedPath } : {});
    case "collabAgentToolCall":
      if (item.tool === "spawnAgent") return one("Agent", { prompt: item.prompt ?? "" });
      return one(COLLAB[item.tool] ?? item.tool, item.prompt ? { prompt: item.prompt } : {});
    default:
      return [];
  }
}

const COLLAB: Record<string, string> = {
  sendInput: "SendMessage",
  sendMessage: "SendMessage",
  followupTask: "SendMessage",
  wait: "WaitAgent",
  closeAgent: "CloseAgent",
  resumeAgent: "ResumeAgent",
  interruptAgent: "InterruptAgent",
  listAgents: "ListAgents",
};

/** The results of a finished item, one for each of its calls. `blobs`: where pictures are kept. */
export function resultsOf(item: Item, cwd: string, blobs: string): Result[] {
  const one = (ok: boolean, text: string): Result[] => [{ call: item.id, ok, text }];
  switch (item.type) {
    case "commandExecution": {
      const code = item.exitCode ?? 0;
      const said = item.aggregatedOutput ?? "";
      const text = code ? `Exit code ${code}\n${said}` : said;
      return one(item.status === "completed" && code === 0, text.trimEnd());
    }
    case "fileChange": {
      const ok = item.status === "completed";
      return item.changes.map((change, i) => {
        const made = ok ? changeOf(change, cwd) : undefined;
        return { call: partId(item.id, i), ok, text: "", ...(made ? { change: made } : {}) };
      });
    }
    case "mcpToolCall": {
      if (item.error) return one(false, item.error.message);
      const { text, images } = resultContent(blobs, item.id, (item.result?.content ?? []).map(asBlock));
      return [{ call: item.id, ok: item.status === "completed", text, ...(images ? { images } : {}) }];
    }
    case "dynamicToolCall": {
      const { text, images } = resultContent(blobs, item.id, (item.contentItems ?? []).map(asPicture));
      return [{ call: item.id, ok: item.success === true, text, ...(images ? { images } : {}) }];
    }
    case "collabAgentToolCall": {
      const said = Object.values(item.agentsStates ?? {}).flatMap((s) => (s?.message ? [s.message] : []));
      return one(item.status === "completed", said.join("\n\n"));
    }
    case "webSearch":
    case "imageView":
    case "imageGeneration":
      return one(true, "");
    default:
      return [];
  }
}

/** The call id of a patch's file: the first keeps the item's own, which a question about it names. */
const partId = (id: string, i: number) => (i ? `${id}:${i}` : id);

function patchCall(call: CallId, change: FileUpdate, cwd: string): Call {
  const input = { file_path: change.path };
  if (change.kind.type === "add") return { call, name: "Write", title: toolTitle("Write", input, cwd), input };
  const title = toolTitle(change.kind.type === "delete" ? "Delete" : "Edit", input, cwd);
  return { call, name: "Edit", title, input };
}

/** An added file's `diff` is its text, a deleted one's too. An updated one's is a unified diff. */
function changeOf(change: FileUpdate, cwd: string): FileChange | undefined {
  if (change.kind.type === "add") {
    const added = { filePath: change.path, type: "create", structuredPatch: [], content: change.diff };
    return fileChange("Write", added, cwd);
  }
  if (change.kind.type === "delete") {
    const lines = change.diff.split("\n");
    if (lines.at(-1) === "") lines.pop();
    const hunk = { oldStart: 1, oldLines: lines.length, newStart: 0, newLines: 0, lines: lines.map((l) => `-${l}`) };
    return fileChange("Edit", { filePath: change.path, structuredPatch: lines.length ? [hunk] : [] }, cwd);
  }
  const filePath = change.kind.move_path || change.path;
  return fileChange("Edit", { filePath, structuredPatch: hunksOf(change.diff) }, cwd);
}

type Hunk = { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] };

export function hunksOf(diff: string): Hunk[] {
  const hunks: Hunk[] = [];
  for (const line of diff.split("\n")) {
    const at = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (at) {
      hunks.push({
        oldStart: Number(at[1]),
        oldLines: Number(at[2] ?? 1),
        newStart: Number(at[3]),
        newLines: Number(at[4] ?? 1),
        lines: [],
      });
    } else if (/^[ +-]/.test(line)) {
      hunks.at(-1)?.lines.push(line);
    }
  }
  return hunks;
}

/** Codex runs a command as `/bin/bash -lc '<command>'`. This is the command inside, as it was written. */
export function plainCommand(command: string): string {
  const wrapped = /^(?:\S*\/)?(?:ba|z|da)?sh\s+-l?c\s+([\s\S]+)$/.exec(command);
  return (wrapped && oneWord(wrapped[1]!)) ?? command;
}

/** The text of one shell word with its quotes resolved, or undefined when it is not one word. */
function oneWord(text: string): string | undefined {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === "'") {
      const end = text.indexOf("'", i + 1);
      if (end === -1) return undefined;
      out += text.slice(i + 1, end);
      i = end + 1;
    } else if (c === '"') {
      i++;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === "\\" && /["\\$`]/.test(text[i + 1] ?? "")) i++;
        out += text[i++];
      }
      if (i >= text.length) return undefined;
      i++;
    } else if (c === "\\" && i + 1 < text.length) {
      out += text[i + 1];
      i += 2;
    } else if (/\s/.test(c)) {
      return undefined;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

const asInput = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/** MCP content as the blocks `resultContent` reads. */
const asBlock = (c: McpContent) =>
  c.type === "image" ? { type: "image", source: { type: "base64", media_type: c.mimeType, data: c.data } } : c;

const DATA_URL = /^data:([\w/+.-]+);base64,(.*)$/s;

/** A dynamic tool's content, whose pictures are data URLs. */
function asPicture(c: ToolContent) {
  if (c.type === "inputText") return { type: "text", text: c.text };
  const [, mime, data] = DATA_URL.exec(c.imageUrl) ?? [];
  if (!mime || data === undefined) return { type: "text", text: "" };
  return { type: "image", source: { type: "base64", media_type: mime, data } };
}
