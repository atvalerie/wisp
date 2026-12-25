import type { Account, McpServerInfo, Option } from "../protocol.ts";
import type { CoreConfig } from "./config.ts";
import type { AgentChoice, Baseline, DriverFactory, McpAsk, UsageAnswer } from "./driver.ts";
import type { Clock } from "./limits-refresh.ts";
import type { ProfileSpec } from "./profiles.ts";
import type { CoreInside, RemoteLayer } from "./remote-layer.ts";

export type CoreOptions = {
  data: string;
  socket: string;
  makeDriver: DriverFactory;
  note(line: string): void;
  /** Model, effort and mode for the agent of every new session. */
  defaults?: AgentChoice;
  /** Each backend's permission modes, for the welcome. */
  modes?: Record<string, Option[]>;
  /** Account profiles. `default` is added first when missing. */
  profiles?: ProfileSpec[];
  /** Move an agent to the next profile when its own reaches its limit. */
  switchOnLimit?: boolean;
  /** The order `switchOnLimit` tries profiles in, else the listing order. */
  switchOrder?: string[];
  /** `[agent] limitsEvery`, in minutes. */
  limitsEvery?: number;
  /** `[agent] idleCompact`, in tokens of context. Absent: off. */
  idleCompact?: number;
  /** `[agent] messageCap`: messages between two sessions before they wait for a person. */
  messageCap?: number;
  usage?(profile: ProfileSpec): Promise<UsageAnswer>;
  limitsClock?: Clock;
  /** `[remote]`: the encrypted listener for devices elsewhere. Off without `listen`, as the relay is without `relay`. */
  remote?: CoreConfig["remote"];
  /** `[files]`: what other computers may send here. */
  files?: CoreConfig["files"];
  /** How long a file offered waits for an answer, in ms. Tests shorten it. */
  fileOfferMs?: number;
  /** The account a profile is signed into, or undefined. Asked only for profiles whose folder exists. */
  account?(profile: ProfileSpec): Promise<Account | undefined>;
  /** What the backend runs with under a profile when nothing is chosen. Asked at start, never awaited by `welcome`. */
  baseline?(profile: ProfileSpec): Promise<Baseline | undefined>;
  /** The backend's own MCP servers in a folder with no session, listed or one turned on or off. No model turn. */
  mcp?(profile: ProfileSpec, cwd: string, ask: McpAsk): Promise<McpServerInfo[]>;
  /** Drops what the backend keeps for a profile, so the next ask probes it afresh. */
  forget?(profile: ProfileSpec): void;
  config?: string;
  flags?: { allowBypass: boolean; keepApiKey: boolean };
  /** Reads the config file again. The core watches `config` and calls it on each change. */
  reload?(): { ok: true; config: CoreConfig } | { ok: false; problem: string };
  /** How long a client may take none of what is queued for it before it is dropped. */
  stallMs?: number;
  /** How long a worker's call may take, in ms, when it names no timeout of its own. */
  workMs?: number;
  /** How long a worker's link may be gone before `worker_left` is said, in ms. */
  workerGraceMs?: number;
  /** How often the config file is looked at, in ms. */
  watchMs?: number;
  /** The git program that saves sessions' files before each prompt (kb/rewind-snapshots.md). Null: none, so nothing is saved. */
  git?: string | null;
  /** Starts the remote side once the core runs: pairing, devices and the encrypted listener. */
  remoteLayer?(core: CoreInside): RemoteLayer;
};
