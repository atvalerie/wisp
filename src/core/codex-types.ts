// The part of Codex's app-server protocol wisp uses, as `codex app-server generate-ts` writes it
// (0.179.0). Fields wisp does not read are left out.
import type { Command } from "../protocol.ts";

export type SandboxPolicy =
  | { type: "dangerFullAccess" }
  | { type: "externalSandbox" }
  | { type: "readOnly"; networkAccess: boolean }
  | {
      type: "workspaceWrite";
      writableRoots: string[];
      networkAccess: boolean;
      excludeTmpdirEnvVar: boolean;
      excludeSlashTmp: boolean;
    };

/** How a thread stands after `thread/start` or `thread/resume`. */
export type ThreadOpened = {
  thread: { id: string; name?: string | null };
  model: string;
  approvalPolicy: unknown;
  approvalsReviewer?: string;
  sandbox: SandboxPolicy;
  reasoningEffort: string | null;
};

export type TurnError = {
  message: string;
  codexErrorInfo?: string | Record<string, unknown> | null;
  additionalDetails?: string | null;
};

export type Turn = {
  id: string;
  status: "completed" | "interrupted" | "failed" | "inProgress";
  error?: TurnError | null;
  durationMs?: number | null;
};

export type FileUpdate = {
  path: string;
  kind: { type: "add" } | { type: "delete" } | { type: "update"; move_path?: string | null };
  diff: string;
};

export type McpContent = { type?: string; text?: string; data?: string; mimeType?: string };
export type ToolContent = { type: "inputText"; text: string } | { type: "inputImage"; imageUrl: string };

export type Item =
  | { type: "agentMessage"; id: string; text: string }
  | { type: "plan"; id: string; text: string }
  | { type: "reasoning"; id: string; summary: string[]; content: string[] }
  | {
      type: "commandExecution";
      id: string;
      command: string;
      status: string;
      aggregatedOutput?: string | null;
      exitCode?: number | null;
    }
  | { type: "fileChange"; id: string; changes: FileUpdate[]; status: string }
  | {
      type: "mcpToolCall";
      id: string;
      server: string;
      tool: string;
      status: string;
      arguments: unknown;
      result?: { content?: McpContent[] } | null;
      error?: { message: string } | null;
    }
  | {
      type: "dynamicToolCall";
      id: string;
      tool: string;
      arguments: unknown;
      status: string;
      contentItems?: ToolContent[] | null;
      success?: boolean | null;
    }
  | {
      type: "collabAgentToolCall";
      id: string;
      tool: string;
      status: string;
      receiverThreadIds: string[];
      prompt?: string | null;
      model?: string | null;
      agentsStates?: Record<string, { status: string; message?: string | null } | undefined>;
    }
  | { type: "webSearch"; id: string; query: string; action?: { type: string; url?: string } | null }
  | { type: "imageView"; id: string; path: string }
  | { type: "imageGeneration"; id: string; status: string; savedPath?: string | null }
  | { type: "contextCompaction"; id: string };

export type TokenUsage = {
  total: { totalTokens: number };
  last: {
    totalTokens: number;
    inputTokens: number;
    cachedInputTokens: number;
    cacheWriteInputTokens?: number;
    outputTokens: number;
    /** Inside `outputTokens`. A model whose reasoning is hidden streams none of these. */
    reasoningOutputTokens?: number;
  };
  modelContextWindow?: number | null;
};

export type RateWindow = { usedPercent: number; windowDurationMins?: number | null; resetsAt?: number | null };
export type RateLimits = {
  limitId?: string | null;
  limitName?: string | null;
  primary?: RateWindow | null;
  secondary?: RateWindow | null;
};

export type CodexModel = {
  id: string;
  model: string;
  displayName: string;
  description: string;
  hidden?: boolean;
  isDefault?: boolean;
  defaultReasoningEffort: string;
  supportedReasoningEfforts: { reasoningEffort: string }[];
};

export type CodexAccount =
  | { type: "chatgpt"; email?: string | null; planType?: string; workspaceName?: string | null }
  | { type: "apiKey" }
  | { type: string };

export type Skill = { name: string; description: string; path: string; enabled: boolean };

/** The person's own Codex settings that a policy sent with a turn would otherwise replace. */
export type CodexConfig = {
  developer_instructions?: string | null;
  sandbox_workspace_write?: {
    writable_roots?: string[];
    network_access?: boolean;
    exclude_tmpdir_env_var?: boolean;
    exclude_slash_tmp?: boolean;
  } | null;
  mcp_servers?: Record<string, unknown> | null;
};

/** `/compact`, which Codex runs through a request of its own. */
export const COMPACT: Command = { name: "compact", description: "Shorten the conversation to free up context" };
