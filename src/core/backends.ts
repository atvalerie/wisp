// The agents wisp runs, each with what the core asks of it. A profile says which one is its own
// (kb/profile-agent.md).
import type { Account, McpServerInfo, Option } from "../protocol.ts";
import { claudeAccount, claudeBaseline, claudeDriver, claudeForget } from "./claude.ts";
import { probeMcp } from "./claude-mcp.ts";
import { claudeUsage } from "./claude-usage.ts";
import { codexDriver } from "./codex.ts";
import { codexAccount, codexBaseline, codexForget, codexMcp, codexUsage } from "./codex-probe.ts";
import type { Baseline, Driver, DriverContext, DriverFactory, McpAsk, UsageAnswer } from "./driver.ts";
import { gatewayAccount, gatewayForget, gatewayModel, gatewayModels } from "./gateway.ts";
import { modesFor } from "./permission-modes.ts";
import { type Backend, backendOf, isBackend, type ProfileSpec } from "./profiles.ts";

export type BackendOptions = {
  keepApiKey: boolean;
  allowBypass: boolean;
  append?: () => string | undefined;
};

type BackendParts = {
  driver(ctx: DriverContext, o: BackendOptions): Driver;
  usage(profile: ProfileSpec, o: BackendOptions): Promise<UsageAnswer>;
  account(profile: ProfileSpec, o: BackendOptions): Promise<Account | undefined>;
  baseline(profile: ProfileSpec, o: BackendOptions): Promise<Baseline | undefined>;
  mcp(profile: ProfileSpec, cwd: string, ask: McpAsk, o: BackendOptions): Promise<McpServerInfo[]>;
  forget(profile: ProfileSpec): void;
};

const PARTS: Record<Backend, BackendParts> = {
  claude: {
    driver: claudeDriver,
    usage: claudeUsage,
    account: (profile, o) => claudeAccount(profile, o.keepApiKey),
    baseline: (profile, o) => claudeBaseline(profile, o.keepApiKey),
    mcp: (profile, cwd, ask, o) => probeMcp({ profile, cwd, keepApiKey: o.keepApiKey }, ask),
    forget: claudeForget,
  },
  codex: {
    driver: codexDriver,
    usage: codexUsage,
    account: codexAccount,
    baseline: codexBaseline,
    mcp: codexMcp,
    forget: codexForget,
  },
};

/** What `startCore` is given to run every agent. */
export function backends(o: BackendOptions) {
  const of = (profile: ProfileSpec) => PARTS[backendOf(profile)];
  const makeDriver: DriverFactory = (backend, ctx) => {
    if (!isBackend(backend)) throw new Error(`unknown backend ${backend}`);
    return PARTS[backend].driver(ctx, o);
  };
  const modes: Record<Backend, Option[]> = { claude: modesFor(o.allowBypass), codex: modesFor(o.allowBypass) };
  return {
    makeDriver,
    modes,
    // Fireworks has no plan windows, and Nexus knows the account and models (kb/nexus-gateway.md).
    usage: (profile: ProfileSpec): Promise<UsageAnswer> =>
      profile.gateway ? Promise.resolve({ nothing: true }) : of(profile).usage(profile, o),
    account: (profile: ProfileSpec) => (profile.gateway ? gatewayAccount(profile) : of(profile).account(profile, o)),
    baseline: (profile: ProfileSpec) => (profile.gateway ? gatewayBaseline(profile) : of(profile).baseline(profile, o)),
    mcp: (profile: ProfileSpec, cwd: string, ask: McpAsk) => of(profile).mcp(profile, cwd, ask, o),
    forget: (profile: ProfileSpec) => {
      if (profile.gateway) gatewayForget(profile);
      of(profile).forget(profile);
    },
  };
}

async function gatewayBaseline(profile: ProfileSpec): Promise<Baseline> {
  const rows = await gatewayModels(profile);
  return { models: rows.map((r) => ({ id: r.id, name: r.name })), model: gatewayModel(profile, rows) };
}
