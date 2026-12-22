// wisp's own tools as Codex's dynamic tools: named when a thread starts, run here when it calls
// them (kb/codex-tools.md).
import type { SdkMcpToolDefinition } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { McpToolInfo } from "../protocol.ts";
import type { ToolContent } from "./codex-types.ts";

// biome-ignore lint/suspicious/noExplicitAny: each tool has its own schema
export type WispTool = SdkMcpToolDefinition<any>;
export type ToolAnswer = { contentItems: ToolContent[]; success: boolean };
type Content = { type: string; text?: string; data?: string; mimeType?: string };

const NAME = /^[a-zA-Z0-9_-]{1,64}$/;

/** A tool as `thread/start` takes it. */
export function toolSpec(t: WispTool) {
  const { $schema: _, ...inputSchema } = z.toJSONSchema(z.object(t.inputSchema)) as Record<string, unknown>;
  return { type: "function" as const, name: t.name, description: t.description, inputSchema };
}

/** The tools of a worker's own MCP servers, as `<server>__<tool>`. */
export function mcpSpecs(tools: McpToolInfo[]) {
  return tools
    .map((t) => ({
      type: "function" as const,
      name: `${t.server}__${t.name}`,
      description: t.description ?? "",
      inputSchema: t.inputSchema,
    }))
    .filter((t) => NAME.test(t.name));
}

/** The name a tool has everywhere else in wisp: `mcp__<server>__<tool>`, wisp's own under `wisp`. */
export const fullName = (tool: string) => (tool.includes("__") ? `mcp__${tool}` : `mcp__wisp__${tool}`);

export const say = (text: string, success = false): ToolAnswer => ({
  contentItems: [{ type: "inputText", text }],
  success,
});

/** Runs one of `tools` by name, its input checked against its schema first. */
export async function runTool(tools: WispTool[], name: string, input: unknown): Promise<ToolAnswer> {
  const found = tools.find((t) => t.name === name);
  if (!found) return say(`This session has no tool ${name} now.`);
  const read = z.object(found.inputSchema).safeParse(input ?? {});
  if (!read.success) return say(z.prettifyError(read.error));
  const r = await found.handler(read.data, {});
  return { contentItems: contentItems(r.content as Content[]), success: !r.isError };
}

export function contentItems(content: Content[]): ToolContent[] {
  return content.map((c) =>
    c.type === "image"
      ? { type: "inputImage", imageUrl: `data:${c.mimeType};base64,${c.data}` }
      : { type: "inputText", text: c.text ?? "" },
  );
}
