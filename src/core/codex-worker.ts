// A Codex thread whose tools all run on another computer (kb/codex-worker.md).
import { workerPrompt } from "./claude-worker.ts";
import type { DriverContext } from "./driver.ts";
import { workerSystemPrompt } from "./worker-prompt.ts";

type Worker = NonNullable<DriverContext["worker"]>;

/** Everything of Codex's own that acts here or reads this machine, turned off. */
const OFF = {
  web_search: "disabled",
  "features.shell_tool": false,
  "features.multi_agent": false,
  "features.goals": false,
  "features.apps": false,
  "features.plugins": false,
  "features.image_generation": false,
  "features.browser_use": false,
  "features.computer_use": false,
  "features.default_mode_request_user_input": true,
  include_environment_context: false,
  include_permissions_instructions: false,
  "skills.include_instructions": false,
  project_doc_max_bytes: 0,
};

/** The remembered conversation of a guest's thread, which Codex keeps nowhere. */
export const EPHEMERAL = "ephemeral";

/**
 * The `thread/start` of a worker session. `environments: []` leaves the model no machine to act on.
 * A guest's thread is Codex's isolated kind, which also reads nothing of the owner's.
 * `servers`: the MCP servers of the person's own config, each turned off.
 */
export function workerThread(worker: Worker, cwd: string, append: string | undefined, servers: string[]) {
  const guest = worker.reach === "own";
  const off = Object.fromEntries(servers.map((name) => [`mcp_servers.${name}.enabled`, false]));
  return {
    cwd: worker.scratch,
    environments: [],
    sandbox: "read-only",
    approvalPolicy: "never",
    config: { ...OFF, ...off },
    baseInstructions: workerSystemPrompt(workerPrompt(worker, cwd), append, guest),
    developerInstructions: "Use the tools you are given for everything about the project.",
    ...(guest ? { ephemeral: true, isolatedDynamicTools: true } : {}),
  };
}

/** Items that act on this machine. A worker session never has one: seeing one stops the turn. */
export const LOCAL_ITEMS = ["commandExecution", "fileChange", "imageView", "mcpToolCall"];
