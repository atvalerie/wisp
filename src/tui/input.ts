import { formKey } from "./ask-form.ts";
import { backspaced, pasted } from "./attach.ts";
import { barKey, enterBar, nextProfile } from "./bar.ts";
import { actMore } from "./commands.ts";
import { coreKeys, switchCore } from "./cores.ts";
import type { Action } from "./defaults.ts";
import { devicesKey, openDevices } from "./devices.ts";
import * as ed from "./editor.ts";
import { fileOfferKey } from "./file-offers.ts";
import { folderKeyFree, newFolderKey, startNewFolder } from "./folders.ts";
import { toggleFold } from "./folds.ts";
import { joinEffects } from "./join-effects.ts";
import { chord, type Input, type Key, key } from "./keys.ts";
import { lendsPicked, removeLentFolder, startAddFolder } from "./lend-folders.ts";
import { formPaste } from "./mcp-form.ts";
import { syncMention } from "./mentions.ts";
import { copy, copyId, menuKey } from "./menu.ts";
import { onMouse } from "./mouse.ts";
import { edit, lastParent, lastTool, onLastLine, open, scroll, scrollHelp, toggle, vertical } from "./navigate.ts";
import { noteAction, noteEditKey } from "./note.ts";
import { notesFocusKey, notesKey, notesPaste, toggleNotes } from "./notes.ts";
import { offerKey } from "./offer.ts";
import { forgetHere } from "./pairings.ts";
import { openPanel, panelKey, syncSlash } from "./panel.ts";
import { stepPlace } from "./places.ts";
import { queueOf, takeBack } from "./queue.ts";
import { homePlace, inMyFolder, isOwn, ownRefuses, ownWorker } from "./reach.ts";
import { renameKey, startRename } from "./rename.ts";
import { dragTo, resizeKey } from "./resize.ts";
import { dragSelection } from "./selection.ts";
import { sendPrompt } from "./send.ts";
import { deleteKey } from "./sessions.ts";
import { openSettings, settingsKey } from "./settings-screen.ts";
import { openShare } from "./share.ts";
import { sideKey, stepSide } from "./side.ts";
import { type Effect, notice, openQuestion, openView, running, type State } from "./state.ts";
import { current, type Target } from "./targets.ts";
import { geometry, helpLayout, helpPane, transcriptWindow } from "./views/frame.ts";
import { onScreen } from "./views/screen.ts";

/** Applies a key, paste or click to the state and says what the runtime must do. */
export function handle(state: State, input: Input): Effect[] {
  if (state.joinView && !state.settingsView && !state.devicesView && (input.type === "key" || input.type === "paste")) {
    return joinEffects(state, input);
  }
  if (input.type === "key") {
    state.selection = undefined;
    return onKey(state, input.key);
  }
  if (input.type === "paste") {
    const form = state.panel?.mcp?.form;
    if (form) {
      formPaste(form, input.text);
      return [];
    }
    // A field on a screen takes a paste as one line, so a long address or name can be pasted.
    const field = state.settingsView?.input ?? state.devicesView?.input;
    if (field && !state.menu) {
      field.editor = ed.insert(field.editor, input.text.replace(/[\x00-\x1f\x7f]+/g, " "));
      return [];
    }
    if (state.menu || onScreen(state)) return [];
    const effects: Effect[] = [];
    if (!state.newFolder && !state.renaming && notesPaste(state, input.text, effects)) return effects;
    if (state.newFolder) {
      state.newFolder.editor = ed.insert(state.newFolder.editor, input.text.replace(/[\x00-\x1f\x7f]+/g, ""));
    } else if (state.renaming) {
      state.renaming.editor = ed.insert(state.renaming.editor, input.text.replace(/[\x00-\x1f\x7f]+/g, " "));
    } else if (!openQuestion(openView(state)) && !pasted(state, input.text, effects)) {
      state.editor = ed.insert(state.editor, input.text.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ""));
    }
    syncSlash(state, effects);
    syncMention(state, effects);
    return effects;
  }
  if (input.type === "mouse") return onMouse(state, input);
  if (input.type === "drag" && state.drag) dragTo(state, input.x);
  else if (input.type === "drag") dragSelection(state, input.x, input.y);
  return [];
}

function onKey(state: State, key: Key): Effect[] {
  if (state.menu) return menuKey(state, key, act);
  if (state.offers?.length) return offerKey(state, key, []);
  if (!openQuestion(openView(state)) && fileOfferKey(state, key)) return [];
  if (state.renaming) return renameKey(state, key);
  if (state.newFolder) return newFolderKey(state, key);
  if (state.deleting) return deleteKey(state, key);
  if (state.help) {
    const actions = state.settings.bindings.get(chord(key)) ?? [];
    const g = geometry(state);
    const page = Math.max(1, helpLayout(state, helpPane(state, g)).visible - 1);
    let by = 0;
    if (actions.includes("scrollUp") || actions.includes("up")) by = -1;
    else if (actions.includes("scrollDown") || actions.includes("down")) by = 1;
    else if (actions.includes("pageUp")) by = -page;
    else if (actions.includes("pageDown")) by = page;
    if (by) scrollHelp(state, by);
    else state.help = false;
    return [];
  }
  if (forgetHere(state, state.settings.bindings.get(chord(key)) ?? [])) {
    return [{ kind: "forgetCore", name: state.core! }];
  }
  const effects: Effect[] = [];
  if (state.barFocus && barKey(state, key, state.settings.bindings.get(chord(key)) ?? [], effects)) return effects;
  const onTarget = (action: Action, out: Effect[]) => act(state, action, current(state, action), out);
  if (state.noteEdit && !state.panel && noteEditKey(state, key, effects)) return effects;
  if (state.panel && panelKey(state, key, onTarget, effects)) return effects;
  if (state.settingsView && !state.panel && settingsKey(state, key, effects)) return effects;
  if (state.devicesView && !state.panel && devicesKey(state, key, effects)) return effects;
  if (!state.panel && !state.settingsView && !state.devicesView && notesKey(state, key, effects)) return effects;
  if (!state.panel && !state.settingsView && !state.devicesView && formKey(state, key, effects)) return effects;
  typed(state, key, effects);
  syncSlash(state, effects);
  syncMention(state, effects);
  return effects;
}

function typed(state: State, key: Key, effects: Effect[]) {
  if (notesFocusKey(state, key) || sideKey(state, key)) return;
  const focus = state.placeFocus;
  state.placeFocus = undefined;
  for (const action of state.settings.bindings.get(chord(key)) ?? []) {
    if (
      focus &&
      (action === "newFolder" || action === "addFolder" || action === "removeFolder" || action === "foldFolder")
    )
      state.placeFocus = true;
    if (perform(state, action, key, effects)) return;
    state.placeFocus = undefined;
  }
  const answering = openQuestion(openView(state)) || state.fileOffers?.length;
  if (key.text && !key.ctrl && !key.alt && !key.super && !answering) {
    state.editor = ed.insert(state.editor, key.text);
    state.quitArmed = undefined;
  }
}

/** An action on a given target: from a menu row, or from a key with the current item as target. */
export function act(state: State, action: Action, target: Target, effects: Effect[]) {
  if (actMore(state, action, target, effects)) return;
  const view = openView(state);
  switch (action) {
    case "expand":
    case "showAll":
      if (target.kind !== "tool" || !view) return;
      if (action === "showAll") {
        view.expanded.add(target.call);
        view.full.add(target.call);
      } else if (view.expanded.delete(target.call)) {
        view.full.delete(target.call);
      } else {
        view.expanded.add(target.call);
      }
      return;
    case "copyInput":
    case "copyOutput":
    case "copyText":
    case "copyCode":
    case "copyPath":
      return copy(state, action, target, effects);
    case "openFile":
      if (target.kind === "image") effects.push({ kind: "openFile", path: target.path });
      return;
    case "openSession":
      if (target.kind === "session") open(state, target.session, effects);
      return;
    case "rename":
      if (target.kind === "session") startRename(state, target.session);
      return;
    case "copyId":
      if (target.kind === "session") copyId(state, target.session, effects);
      else notice(state, "no session open");
      return;
  }
  perform(state, action, key(""), effects);
}

function perform(state: State, action: Action, key: Key, effects: Effect[]): boolean {
  const view = openView(state);
  const question = openQuestion(view);
  const typing = key.text !== undefined && !key.ctrl && !key.alt;
  const { keys } = state.settings;
  if (action !== "quit") state.quitArmed = undefined;
  switch (action) {
    case "answerAllow":
    case "answerAlways":
    case "answerReject": {
      if (!question || state.open === undefined) return false;
      const kind = { answerAllow: "allow", answerAlways: "allow_always", answerReject: "reject" }[action];
      const choice = question.choices.find((c) => c.kind === kind);
      if (!choice) return typing;
      effects.push({ kind: "answer", session: state.open, ask: question.ask, choice: choice.id });
      return true;
    }
    case "suspend":
      effects.push({ kind: "suspend" });
      return true;
    case "foldFolder":
      if (!folderKeyFree(state) || state.onComputer || state.newPool !== undefined) return false;
      toggleFold(state, { ...(state.newWorker ? { worker: state.newWorker } : {}), cwd: state.newCwd }, effects);
      state.placeFocus = true;
      return true;
    case "newFolder":
      if (typing && !folderKeyFree(state)) return false;
      state.placeFocus = undefined;
      startNewFolder(state);
      return true;
    case "addFolder":
    case "removeFolder":
      if (typing && !(state.placeFocus && folderKeyFree(state) && lendsPicked(state))) return false;
      state.placeFocus = undefined;
      if (action === "addFolder") startAddFolder(state);
      else removeLentFolder(state);
      return true;
    case "shareFolder":
      state.editor = { text: "/folder ", cursor: 8 };
      return true;
    case "sendFile":
      state.editor = { text: "/send ", cursor: 6 };
      return true;
    case "note":
      // A letter never reads the note: /note does, so no prompt loses its first letter.
      if (state.noteEdit || typing) return false;
      if (ownRefuses(state, "note")) return true;
      return noteAction(state, effects);
    case "settings":
      if (typing && state.editor.text) return false;
      openSettings(state, effects);
      return true;
    case "share":
      if (typing && state.editor.text) return false;
      openShare(state, effects);
      return true;
    case "notes":
      if (typing) return false;
      toggleNotes(state);
      return true;
    case "devices":
      if (typing && state.editor.text) return false;
      if (!ownRefuses(state, "devices")) openDevices(state, effects);
      return true;
    case "update":
    case "changelog":
      openPanel(state, action, effects);
      return true;
    case "help":
      if (typing && state.editor.text) return false;
      state.help = true;
      state.helpTop = 0;
      return true;
    case "send":
      return (
        !question && sendPrompt(state, view, (action, out) => act(state, action, current(state, action), out), effects)
      );
    case "cancel":
      if (running(view) && state.open !== undefined) {
        effects.push({ kind: "cancel", session: state.open });
        notice(state, "cancelling");
      } else {
        state.editor = ed.emptyEditor();
      }
      return true;
    case "quit":
      if (state.quitArmed !== undefined && state.now - state.quitArmed < 1000) {
        effects.push({ kind: "quit" });
      } else {
        state.quitArmed = state.now;
        notice(state, `${keys.quit[0] ?? ""} again to quit`, "textDim", 1000, "the agent keeps running");
      }
      return true;
    case "quitIfEmpty":
      if (state.editor.text) return false;
      effects.push({ kind: "quit" });
      return true;
    case "newSession":
      state.newCwd = view?.transcript.cwd || state.cwd;
      state.newWorker = view?.transcript.worker?.name;
      // A guest starts sessions only on its own computer or in a folder shared with it.
      if (
        isOwn(state) &&
        state.newWorker !== ownWorker(state)?.name &&
        !inMyFolder(state, state.newWorker, state.newCwd)
      )
        [state.newWorker, state.newCwd] = homePlace(state);
      // Beside a shared session, the new one is shared with the same pool.
      state.newPool = state.sessions.find((s) => s.id === state.open)?.pool;
      state.open = undefined;
      return true;
    case "clearSession":
      if (state.open === undefined) return perform(state, "newSession", key, effects);
      effects.push({ kind: "create", cwd: view?.transcript.cwd || state.cwd, like: state.open });
      return true;
    case "nextSession":
    case "previousSession":
      return stepPlace(state, action === "nextSession" ? 1 : -1, effects);
    case "nextCore": {
      const keys = coreKeys(state);
      switchCore(state, keys[(keys.indexOf(state.at) + 1) % keys.length]!);
      state.open = undefined;
      state.newPool = undefined;
      return true;
    }
    case "toggleSidebar":
      state.sidebar = !state.sidebar;
      return true;
    case "modelPicker":
    case "effortPicker":
    case "subagentModelPicker":
    case "modePicker":
    case "profilePicker":
      if (typing && state.editor.text) return false;
      openPanel(
        state,
        (
          {
            modelPicker: "model",
            effortPicker: "effort",
            subagentModelPicker: "subagentModel",
            modePicker: "mode",
            profilePicker: "profile",
          } as const
        )[action],
        effects,
      );
      return true;
    case "cycleMode":
      if (question) return false;
      effects.push({ kind: "cycleMode" });
      return true;
    case "archive":
    case "unarchive":
    case "deleteSession":
    case "toggleArchived":
    case "runQueue":
    case "changes":
    case "pasteImage":
    case "invite":
    case "join":
    case "subagentOverview":
    case "expandSubagent":
    case "subagents":
      act(state, action, current(state, action), effects);
      return true;
    case "showAll":
    case "copyInput":
    case "copyOutput":
    case "copyText":
    case "copyCode":
    case "copyId":
    case "rename":
      if (typing && state.editor.text) return false;
      act(state, action, current(state, action), effects);
      return true;
    case "paneFocus":
      return true;
    case "sidebarWider":
    case "sidebarNarrower":
    case "paneWider":
    case "paneNarrower":
      return resizeKey(state, action, effects);
    case "nextSubagent":
    case "previousSubagent":
      stepSide(state, action === "nextSubagent" ? 1 : -1);
      return true;
    case "fold": {
      if (!view) return true;
      const last = lastParent(view.transcript.turns.flatMap((t) => t.items));
      if (last) toggle(view.folded, last);
      return true;
    }
    case "expand": {
      if (!view) return true;
      const last = lastTool(view.transcript.turns.flatMap((t) => t.items));
      if (!last) return true;
      const capped = transcriptWindow(state, geometry(state)).rows.some((r) => r.target === `full:${last}`);
      if (!view.expanded.has(last)) {
        view.expanded.add(last);
      } else if (capped) {
        view.full.add(last);
      } else {
        view.expanded.delete(last);
        view.full.delete(last);
      }
      return true;
    }
    case "scrollUp":
    case "scrollDown":
    case "pageUp":
    case "pageDown":
    case "top":
    case "bottom": {
      const page = Math.max(1, geometry(state).pane.height - 2);
      const by = { scrollUp: -1, scrollDown: 1, pageUp: -page, pageDown: page, top: -Infinity, bottom: Infinity }[
        action
      ];
      scroll(state, by, effects);
      return true;
    }
  }
  if (question) return typing;
  switch (action) {
    case "newline":
      state.editor = ed.insert(state.editor, "\n");
      return true;
    case "left":
      return edit(state, ed.left);
    case "right":
      return edit(state, ed.right);
    case "wordLeft":
      return edit(state, ed.wordLeft);
    case "wordRight":
      return edit(state, ed.wordRight);
    case "lineStart":
      return edit(state, ed.lineStart);
    case "lineEnd":
      return edit(state, ed.lineEnd);
    case "backspace":
      return backspaced(state) || edit(state, ed.backspace);
    case "deleteChar":
      return edit(state, ed.del);
    case "deleteWordBack":
      return edit(state, ed.deleteWordBack);
    case "deleteToStart":
      return edit(state, ed.deleteToStart);
    case "deleteToEnd":
      return edit(state, ed.deleteToEnd);
    case "nextProfile":
      nextProfile(state, effects);
      return true;
    case "up":
    case "down": {
      if (action === "down" && !view?.history && onLastLine(state) && enterBar(state)) return true;
      const newest = queueOf(state).at(-1);
      if (action === "up" && newest && !state.editor.text) {
        takeBack(state, newest, effects);
        return true;
      }
      return vertical(state, action === "up" ? -1 : 1);
    }
  }
  return false;
}
