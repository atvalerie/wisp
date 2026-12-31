// A Claude Code transcript as wisp events, for a session imported from it (kb/claude-import.md).
import type { Actor, EventBody } from "../protocol.ts";
import { fileChange, resultContent, toolTitle } from "./claude-results.ts";

type Row = {
  type?: string;
  subtype?: string;
  uuid?: string;
  parentUuid?: string | null;
  logicalParentUuid?: string;
  isSidechain?: boolean;
  isMeta?: boolean;
  isCompactSummary?: boolean;
  timestamp?: string;
  sessionId?: string;
  cwd?: string;
  aiTitle?: string;
  compactMetadata?: { trigger?: string; preTokens?: number; postTokens?: number };
  toolUseResult?: unknown;
  message?: { id?: string; model?: string; content?: unknown };
};

export type Recorded = { by: Actor; at: number; body: EventBody };

export type ClaudeHistory = {
  /** The conversation id, the one `resume` takes. */
  session?: string;
  /** The folder it ran in, as the transcript says. */
  cwd?: string;
  title: string;
  model?: string;
  events: Recorded[];
};

const AGENT = "a1";

/** Parses transcript text. Lines that are not JSON, as a torn last one, are skipped. */
export function transcriptRows(text: string): Row[] {
  const rows: Row[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {}
  }
  return rows;
}

/**
 * The conversation a resume would continue: from the last main-thread entry back through
 * `parentUuid`, crossing each compaction by its `logicalParentUuid`. Side branches left by
 * an edit or a rewind, and subagents' own threads, are not on it.
 */
export function mainThread(rows: Row[]): Row[] {
  const byId = new Map<string, Row>();
  for (const row of rows) if (row.uuid) byId.set(row.uuid, row);
  const leaf = rows.findLast((r) => (r.type === "user" || r.type === "assistant") && !r.isSidechain && r.uuid);
  const chain: Row[] = [];
  const seen = new Set<string>();
  let at: Row | undefined = leaf;
  while (at?.uuid && !seen.has(at.uuid)) {
    seen.add(at.uuid);
    chain.push(at);
    const next: string | null | undefined = at.parentUuid ?? at.logicalParentUuid;
    at = next ? byId.get(next) : undefined;
  }
  return chain.reverse();
}

/** The history to show: prompts, replies, tool calls with their results, and compactions, as turns. */
export function claudeHistory(text: string, cwd: string, blobs: string, by: Actor): ClaudeHistory {
  const rows = transcriptRows(text);
  const events: Recorded[] = [];
  const agent: Actor = { kind: "agent", agent: AGENT };
  const names = new Map<string, string>();
  const parts = new Map<string, number>();
  let open = false;
  let at = 0;
  let model: string | undefined;
  const push = (who: Actor, body: EventBody) => events.push({ by: who, at, body });
  const end = () => {
    if (open) push(agent, { type: "turn_ended", agent: AGENT, reason: "completed" });
    open = false;
  };
  for (const row of mainThread(rows)) {
    const when = row.timestamp ? Date.parse(row.timestamp) : Number.NaN;
    if (Number.isFinite(when)) at = when;
    if (row.type === "system" && row.subtype === "compact_boundary") {
      const meta = row.compactMetadata ?? {};
      push(agent, {
        type: "compacted",
        agent: AGENT,
        auto: meta.trigger === "auto",
        tokensBefore: meta.preTokens ?? 0,
        ...(meta.postTokens ? { tokensAfter: meta.postTokens } : {}),
      });
      continue;
    }
    if (row.type === "assistant") {
      if (!open) continue;
      const m = row.message ?? {};
      if (m.model && m.model !== "<synthetic>") model = m.model;
      if (!Array.isArray(m.content)) continue;
      for (const block of m.content) {
        const index = parts.get(m.id ?? "") ?? 0;
        parts.set(m.id ?? "", index + 1);
        const id = `${m.id ?? row.uuid}:${index}`;
        if (block?.type === "text" && block.text) {
          const plain = m.model === "<synthetic>" ? { plain: true as const } : {};
          push(agent, { type: "message", agent: AGENT, id, text: block.text, ...plain });
        } else if (block?.type === "thinking" && block.thinking) {
          push(agent, { type: "thinking", agent: AGENT, id, text: block.thinking });
        } else if (block?.type === "tool_use") {
          names.set(block.id, block.name);
          const title = toolTitle(block.name, block.input, cwd);
          push(agent, { type: "tool_call", agent: AGENT, call: block.id, name: block.name, title, input: block.input });
        }
      }
      continue;
    }
    if (row.type !== "user" || row.isMeta || row.isCompactSummary) continue;
    const content = row.message?.content;
    const prompt = promptOf(content);
    if (prompt !== undefined) {
      end();
      push(by, { type: "prompt", agent: AGENT, text: prompt });
      open = true;
      continue;
    }
    if (!open || !Array.isArray(content)) continue;
    for (const block of content) {
      if (block?.type !== "tool_result" || !names.has(block.tool_use_id)) continue;
      const call = block.tool_use_id;
      const ok = !block.is_error;
      const change = ok ? fileChange(names.get(call) ?? "", row.toolUseResult, cwd) : undefined;
      push(agent, {
        type: "tool_result",
        agent: AGENT,
        call,
        ok,
        ...resultContent(blobs, call, block.content),
        ...(change ? { change } : {}),
      });
    }
  }
  end();
  const first = rows.find((r) => r.sessionId);
  const firstPrompt = events.find((e) => e.body.type === "prompt");
  const title =
    rows.findLast((r) => r.type === "ai-title" && r.aiTitle)?.aiTitle ??
    (firstPrompt?.body.type === "prompt" ? firstPrompt.body.text.split("\n")[0]!.slice(0, 60) : "");
  return {
    ...(first?.sessionId ? { session: first.sessionId } : {}),
    ...(rows.find((r) => r.cwd)?.cwd ? { cwd: rows.find((r) => r.cwd)!.cwd } : {}),
    title,
    ...(model ? { model } : {}),
    events,
  };
}

/** A person's prompt, or undefined for tool results. Pictures in it are not carried. */
function promptOf(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  if (content.some((c) => c?.type === "tool_result")) return undefined;
  const text = content.flatMap((c) => (c?.type === "text" && typeof c.text === "string" ? [c.text] : []));
  return text.length ? text.join("\n") : undefined;
}
