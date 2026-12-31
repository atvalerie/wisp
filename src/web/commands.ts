// What a command from the list does on the page. The words are the terminal's, from its command list.

import { type Deps, openSheet } from "./actions.ts";
import { openExport, openImport } from "./carry.ts";
import { openDevices } from "./introduce.ts";
import { openInvite } from "./invite.ts";
import { openMcp } from "./mcp.ts";
import { phone } from "./phone.ts";
import { applyRemembered } from "./remember.ts";
import { openRewind } from "./rewind.ts";
import { copy, openShare } from "./share.ts";
import { agentOf } from "./sheets.ts";
import { notice } from "./state.ts";

export type CommandDeps = Deps & {
  /** Opens the session, after a new one is made. */
  open: (session: string) => unknown;
  sidebar: () => void;
};

/** Runs one of wisp's own commands. False for a name it does not know, which goes to the agent as typed. */
export async function runCommand(d: CommandDeps, name: string): Promise<boolean> {
  const { state, link } = d;
  const session = state.open;
  const info = state.sessions.find((s) => s.id === session);
  switch (name) {
    case "/model":
      await openSheet(d, "model");
      return true;
    case "/effort":
      await openSheet(d, "effort", agentOf(state)?.model);
      return true;
    case "/sub-model":
      await openSheet(d, "subagentModel");
      return true;
    case "/rewind":
      await openRewind(d);
      return true;
    case "/share":
      await openShare(d);
      return true;
    case "/mcp":
      await openMcp(d);
      return true;
    case "/invite":
      openInvite(d);
      return true;
    case "/import":
      await openImport(d);
      return true;
    case "/export":
      openExport(d);
      return true;
    case "/workflows":
      await openSheet(d, "background");
      return true;
    case "/stats":
      await openSheet(d, "usage");
      return true;
    case "/id":
      if (session) await copy(d, session, "session id copied");
      return true;
    case "/add-dir":
      return false;
    case "/mode":
      await openSheet(d, "mode");
      return true;
    case "/profile":
      await openSheet(d, "account");
      return true;
    case "/notes":
      await openSheet(d, "notes");
      return true;
    case "/changes":
      await openSheet(d, "changes");
      return true;
    case "/files":
      await openSheet(d, "files");
      return true;
    case "/rename":
      state.renaming = session;
      break;
    case "/new":
    case "/clear": {
      if (!session || !info) return true;
      const view = state.views.get(session)?.transcript;
      const worker = view?.worker?.name ?? info.worker;
      const made = await link.request({
        type: "create_session",
        cwd: view?.cwd || info.cwd,
        ...(worker ? { worker } : {}),
        ...(name === "/clear" ? { like: session } : {}),
      });
      if (made && name === "/new") {
        const backend = made.session.agents[0]?.backend;
        await applyRemembered(link.ask, { core: state.core, worker, backend }, made.session.id);
      }
      if (made) await d.open(made.session.id);
      return true;
    }
    case "/join":
      state.screen = "pair";
      break;
    case "/keys":
      if (phone()) return openSheet(d, "keys").then(() => true);
      state.screen = "keys";
      break;
    case "/devices":
      state.screen = "devices";
      state.devices = undefined;
      if (state.core) await openDevices(d, state.core);
      return true;
    case "/note":
      state.notesHidden = [];
      state.screen = "sessions";
      state.drawer = true;
      break;
    case "/sidebar":
      d.sidebar();
      break;
    case "/archive":
      if (session) await link.request({ type: "archive_session", session, archived: !info?.archived });
      break;
    case "/archived": {
      state.archived = !state.archived;
      if (state.archived) {
        const listed = await link.request({ type: "list_sessions", archived: true });
        if (listed) state.sessions = listed.sessions;
      }
      notice(state, state.archived ? "archived shown" : "archived hidden");
      break;
    }
    case "/delete":
      state.deleting = session;
      break;
    default:
      return false;
  }
  d.changed();
  return true;
}
