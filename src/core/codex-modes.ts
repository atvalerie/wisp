import type { CodexConfig, SandboxPolicy, ThreadOpened } from "./codex-types.ts";
import { BYPASS } from "./permission-modes.ts";

/** What a permission mode is to Codex: a sandbox, when it asks, and who answers (kb/codex-modes.md). */
export type CodexPolicy = {
  approvalPolicy: "on-request" | "never";
  approvalsReviewer: "user" | "auto_review";
  sandboxPolicy: SandboxPolicy;
};

/** `folders`: writable beside the session's own. `config`: the person's, whose sandbox settings are kept. */
export function policyOf(mode: string, folders: string[] = [], config: CodexConfig = {}): CodexPolicy {
  const asks = { approvalPolicy: "on-request", approvalsReviewer: "user" } as const;
  const readOnly = { type: "readOnly", networkAccess: false } as const;
  if (mode === BYPASS) {
    return { approvalPolicy: "never", approvalsReviewer: "user", sandboxPolicy: { type: "dangerFullAccess" } };
  }
  if (mode === "dontAsk") return { approvalPolicy: "never", approvalsReviewer: "user", sandboxPolicy: readOnly };
  if (mode !== "acceptEdits" && mode !== "auto") return { ...asks, sandboxPolicy: readOnly };
  const own = config.sandbox_workspace_write;
  const sandboxPolicy = {
    type: "workspaceWrite" as const,
    writableRoots: [...new Set([...(own?.writable_roots ?? []), ...folders])],
    networkAccess: own?.network_access ?? false,
    excludeTmpdirEnvVar: own?.exclude_tmpdir_env_var ?? false,
    excludeSlashTmp: own?.exclude_slash_tmp ?? false,
  };
  return { ...asks, ...(mode === "auto" ? { approvalsReviewer: "auto_review" as const } : {}), sandboxPolicy };
}

/** The mode a thread stands in by the person's own Codex config, when none was chosen in wisp. */
export function modeOf(opened: Pick<ThreadOpened, "approvalPolicy" | "approvalsReviewer" | "sandbox">): string {
  const { sandbox } = opened;
  if (sandbox.type === "dangerFullAccess" || sandbox.type === "externalSandbox") return BYPASS;
  if (sandbox.type === "readOnly") return opened.approvalPolicy === "never" ? "dontAsk" : "default";
  if (opened.approvalsReviewer && opened.approvalsReviewer !== "user") return "auto";
  return "acceptEdits";
}
