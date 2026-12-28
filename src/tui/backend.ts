import type { Connection } from "../client/connection.ts";
import type { Command, ModelOption, Option, Profile, SessionId } from "../protocol.ts";

export type Choices = { models: ModelOption[]; modes: Option[]; commands: Command[]; profiles?: Profile[] };

/** `effort: null` is the backend's default. */
export type Change = {
  model?: string;
  effort?: string | null;
  mode?: string;
  profile?: string;
  addFolder?: string;
  removeFolder?: string;
  ultracode?: boolean;
  subagentModel?: string | null;
};

/** What the pickers ask of the core. A refused change rejects with the core's error. */
export type Backend = {
  options(session: SessionId): Promise<Choices>;
  configure(session: SessionId, change: Change): Promise<void>;
  refreshProfile(profile: string): Promise<void>;
};

export function connectionBackend(conn: Connection): Backend {
  return {
    async options(session) {
      const reply = await conn.request({ type: "agent_options", session });
      return {
        models: reply.models,
        modes: reply.modes,
        commands: reply.commands ?? [],
        ...(reply.profiles ? { profiles: reply.profiles } : {}),
      };
    },
    async configure(session, change) {
      await conn.request({ type: "configure_agent", session, ...change });
    },
    async refreshProfile(profile) {
      await conn.request({ type: "refresh_profile", profile });
    },
  };
}

/** Backend descriptions as shown: their middle-dot separators become plain gaps. */
export function shownDescription(text: string): string {
  return text.replaceAll(" \u00b7 ", "   ");
}
