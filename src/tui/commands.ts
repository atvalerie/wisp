import { addDirCommand } from "./add-dir.ts";
import { openExport, openImport } from "./carry.ts";
import type { Action } from "./defaults.ts";
import { invite } from "./invite.ts";
import { openJoin } from "./join-effects.ts";
import { openMcp } from "./mcp-panel.ts";
import { openOverview, toggleSubagents } from "./overview.ts";
import { openPanel } from "./panel.ts";
import { removeQueued, runQueue, takeBack } from "./queue.ts";
import { ownRefuses } from "./reach.ts";
import { openRewind } from "./rewind.ts";
import { askDelete, toggleArchived } from "./sessions.ts";
import { closeSide, openSide, pickSubagent } from "./side.ts";
import { type Effect, notice, openView, type State } from "./state.ts";
import { openStats } from "./stats.ts";
import type { Target } from "./targets.ts";
import { geometry } from "./views/frame.ts";

/** Session, queue and changes actions on a target. False for any other action. */
export function actMore(state: State, action: Action, target: Target, effects: Effect[]): boolean {
  if (ownRefuses(state, action)) return true;
  switch (action) {
    case "subagentOverview":
      openOverview(state);
      return true;
    case "background":
      openPanel(state, "background", effects);
      return true;
    case "importSession":
      openImport(state, effects);
      return true;
    case "exportSession":
      openExport(state, effects);
      return true;
    case "join":
      openJoin(state);
      return true;
    case "invite":
      invite(state, effects);
      return true;
    case "pasteImage":
      effects.push({ kind: "pasteImage" });
      return true;
    case "expandSubagent": {
      const view = openView(state);
      const sub = view?.side ? undefined : pickSubagent(view);
      if (view?.side) closeSide(state);
      else if (sub) openSide(state, sub);
      else notice(state, "no subagents");
      return true;
    }
    case "subagents": {
      const view = openView(state);
      if (view) toggleSubagents(view, state.settings.layout.subagentsOpen);
      return true;
    }
    case "archive":
    case "unarchive":
      if (target.kind === "session")
        effects.push({ kind: "archive", session: target.session, archived: action === "archive" });
      return true;
    case "deleteSession":
      if (target.kind === "session") askDelete(state, target.session, !!geometry(state).sidebar);
      return true;
    case "editQueued":
      if (target.kind === "queued") takeBack(state, target, effects);
      return true;
    case "removeQueued":
      if (target.kind === "queued") removeQueued(state, target, effects);
      return true;
    case "toggleArchived":
      toggleArchived(state, effects);
      return true;
    case "runQueue":
      runQueue(state, effects);
      return true;
    case "changes":
      openPanel(state, "changes", effects);
      return true;
    case "arrivals":
      openPanel(state, "arrivals", effects);
      return true;
    case "addDir":
      addDirCommand(state, "", effects);
      return true;
    case "mcp":
      openMcp(state, effects);
      return true;
    case "stats":
      openStats(state, effects);
      return true;
    case "rewind":
      openRewind(state, effects);
      return true;
  }
  return false;
}
