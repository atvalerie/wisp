import { mkdirSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { claudeProgram } from "../claude-program.ts";
import { backendOf } from "../client/accounts.ts";
import type { Connection } from "../client/connection.ts";
import { draftSender } from "../client/drafts.ts";
import { codexProgram } from "../codex-program.ts";
import { runAttach } from "./attach-run.ts";
import { coreKeys, forEachCore, scoped } from "./cores.ts";
import { draftNow } from "./drafts.ts";
import { loadFolds, saveFolds } from "./folds.ts";
import { forgetPairing, pairingsHere } from "./forget.ts";
import type { Grid } from "./grid.ts";
import { handle } from "./input.ts";
import { runJoinEffect } from "./join-app.ts";
import { type Input, reader } from "./keys.ts";
import { graphicsSupport, imageSender } from "./kitty.ts";
import { lendHere } from "./lend.ts";
import { type Extra, type OtherCore, startLinks } from "./links.ts";
import { paint } from "./paint.ts";
import { canSuspend } from "./platform.ts";
import { loadRemembered, saveRemembered } from "./remember.ts";
import { loadSizes, saveSizes } from "./resize.ts";
import { load, watchConfig } from "./settings.ts";
import { runWrite } from "./settings-edit.ts";
import { gatewaySignInPlan, inHome, launchEnv, signInPlan } from "./signin.ts";
import {
  applySettings,
  busySubagents,
  configProblems,
  type Effect,
  initialState,
  markOf,
  notice,
  openView,
  running,
  type State,
} from "./state.ts";
import { enterTerminal, osc52, type Terminal } from "./term.ts";
import { runUpdate, startLaunch } from "./update.ts";
import { frame } from "./views/frame.ts";

/**
 * `core`: the name of a paired core elsewhere, when that one is all this UI shows. Absent for the
 * local one. `others`: more cores, each on its own link, none waiting for another.
 */
export type AppOptions = {
  connect(): Promise<Connection>;
  session?: string;
  configPath: string;
  core?: string;
  others?: OtherCore[];
  extra?: Extra;
  notices?: string[];
  started?(state: State, changed: () => void): void;
  /** The local core's socket, so an update can say to restart it. */
  socket?: string;
};

const size = () => ({ width: process.stdout.columns || 80, height: process.stdout.rows || 24 });

export async function runApp(opts: AppOptions): Promise<"firstRun" | undefined> {
  const loaded = load(opts.configPath);
  const state = initialState(loaded.settings, size(), process.cwd(), homedir());
  state.pairings = () => pairingsHere();
  state.sizes = loadSizes();
  state.folded = loadFolds();
  state.remembered = loadRemembered();
  state.onRemember = () => saveRemembered(state.remembered);
  configProblems(state, loaded.problems);
  if (opts.notices?.length) {
    const more = opts.notices.length > 1 ? `and ${opts.notices.length - 1} more` : undefined;
    notice(state, opts.notices[0]!, "warn", 12_000, more);
  }

  const term = enterTerminal();
  try {
    return await run(state, term, opts);
  } catch (error) {
    term.leave();
    throw error;
  }
}

async function run(state: State, term: Terminal, opts: AppOptions) {
  const images = imageSender(!process.env.SSH_CONNECTION && !process.env.SSH_TTY);
  term.onLeave(images.removeAll);
  const graphicsReplies: string[] = [];
  let prev: Grid | null = null;
  let scheduled = false;

  let away = false;

  function render() {
    scheduled = false;
    if (away) return;
    state.now = Date.now();
    const { grid, images: boxes } = frame(state);
    const { imageLimit, imageForgetSeconds } = state.settings.layout;
    if (state.toCopy) {
      term.write(osc52(state.toCopy));
      state.toCopy = undefined;
    }
    const placed = images.send(boxes, state.now, imageLimit, imageForgetSeconds * 1000);
    const out = placed + paint(prev, grid, state.settings.colors);
    prev = grid;
    term.write(out);
  }

  const changed = () => {
    if (scheduled) return;
    scheduled = true;
    setTimeout(render, 8);
  };

  const link = startLinks(
    state,
    { connect: opts.connect, session: opts.session, changed, core: opts.core },
    opts.others,
    opts.extra,
  );
  const ended = Promise.withResolvers<"firstRun" | undefined>();
  const drafts = draftSender((place, text) => void link.run({ kind: "draft", ...place, text }));
  opts.started?.(state, changed);
  startLaunch(state, changed, dirname(opts.configPath), opts.configPath);
  if (opts.core) void lendHere(state, changed, state.at, opts.core);
  for (const other of opts.others ?? []) void lendHere(state, changed, other.name, other.name);

  /** The last computer was forgotten: the screen goes, for the first-run screen to take its place. */
  function forgotAll() {
    ended.resolve("firstRun");
    away = true;
    process.stdin.off("data", onData);
    process.stdout.off("resize", onResize);
    unwatch();
    clearInterval(ticker);
    link.stop();
    term.leave();
  }

  function quit() {
    link.stop();
    term.leave();
    process.exit(0);
  }

  function returned() {
    away = false;
    term.resume();
    prev = null;
    changed();
  }

  function leaveScreen() {
    away = true;
    term.suspend();
  }

  function suspend() {
    leaveScreen();
    process.once("SIGCONT", returned);
    process.kill(process.pid, "SIGSTOP");
  }

  /**
   * The agent on the profile's folder, in the foreground on this terminal, for the owner to sign
   * in with its own /login or `codex login`. wisp passes it the folder and nothing else, and reads nothing it prints.
   */
  async function signIn(effect: Extract<Effect, { kind: "signIn" }>) {
    const profile = state.profiles.find((p) => p.id === effect.profile);
    // Just added, the core may not have told its sign-in yet: Nexus's own is `nexus login`.
    const gateway = profile?.signIn ?? (profile?.gateway === "nexus" ? ["nexus", "login"] : undefined);
    if (gateway) return gatewaySignIn(effect.profile, gateway);
    const backend = backendOf(state.profiles.find((p) => p.id === effect.profile));
    const codex = backend === "codex";
    const program = () => (codex ? codexProgram() : claudeProgram()) ?? null;
    const plan = signInPlan(state.settingsView?.info, opts.configPath, program, effect.dir, undefined, backend);
    if ("byHand" in plan) {
      if (state.settingsView) state.settingsView.hint = plan.byHand;
      return changed();
    }
    leaveScreen();
    if (!codex) term.write(`Sign in with /login, then exit Claude Code to come back to wisp.\n`);
    try {
      const env = launchEnv(process.env, effect.dir, undefined, backend);
      // Codex refuses a folder that is not there. Claude Code makes its own.
      if (codex && effect.dir) mkdirSync(inHome(effect.dir), { recursive: true, mode: 0o700 });
      await Bun.spawn(plan.run, { env, stdio: ["inherit", "inherit", "inherit"] }).exited;
    } finally {
      returned();
    }
    void link.run({ kind: "refreshProfile", profile: effect.profile });
  }

  /** The gateway's own sign-in in the foreground, with this terminal's environment as it is. */
  async function gatewaySignIn(profile: string, argv: string[]) {
    const plan = gatewaySignInPlan(state.settingsView?.info, opts.configPath, Bun.which, argv);
    if ("byHand" in plan) {
      if (state.settingsView) state.settingsView.hint = plan.byHand;
      return changed();
    }
    leaveScreen();
    try {
      await Bun.spawn(plan.run, { stdio: ["inherit", "inherit", "inherit"] }).exited;
    } finally {
      returned();
    }
    void link.run({ kind: "refreshProfile", profile });
  }

  function apply(input: Input) {
    switch (input.type) {
      case "keyboardFlags":
        return term.pushKeys();
      case "graphics":
        graphicsReplies.push(input.reply);
        return;
      case "deviceAttributes":
        forEachCore(state, (c) => {
          c.graphics.supported = graphicsSupport(graphicsReplies, process.env.TERM);
        });
        return changed();
      case "cellSize":
        if (input.width > 0 && input.height > 0) {
          forEachCore(state, (c) => {
            c.graphics.cell = { width: input.width, height: input.height };
          });
        }
        return changed();
    }
    state.now = Date.now();
    for (const effect of handle(state, input)) {
      if (effect.kind === "quit") return quit();
      if (effect.kind === "copy") {
        term.write(osc52(effect.text));
      } else if (effect.kind === "writeConfig") {
        runWrite(state, effect, opts.configPath);
      } else if (effect.kind === "signIn") {
        void signIn(effect);
      } else if (effect.kind === "suspend") {
        if (canSuspend()) suspend();
        else notice(state, "a Windows console cannot set wisp aside", "warn", 6000);
      } else if (effect.kind === "forgetCore") {
        void forgetPairing(state, effect.name, changed, link.forget).then((last) => {
          if (last) forgotAll();
        });
      } else if (effect.kind === "pairInvite") {
        void runJoinEffect(state, effect, changed, (name, session) =>
          link.run({ kind: "addCore", name, ...(session ? { session } : {}) }),
        );
      } else if (effect.kind === "update") {
        notice(state, "updating", "textDim", 60_000);
        void runUpdate(
          state,
          (lines, ok) => {
            notice(state, lines[0] ?? "", ok ? "success" : "warn", 15_000, lines.slice(1).join("   "));
            changed();
          },
          opts.socket,
        );
      } else if (effect.kind === "saveSizes") {
        saveSizes(state.sizes);
      } else if (effect.kind === "saveFolds") {
        saveFolds(state.folded);
      } else if (effect.kind === "openFile") {
        openHere(state, effect.path);
      } else if (effect.kind === "attachPath" || effect.kind === "pasteImage") {
        void runAttach(state, effect, changed);
      } else {
        void link.run(effect);
      }
    }
    const draft = draftNow(state);
    drafts.typed(draft.place, draft.text);
    changed();
  }

  const incoming = reader();
  let escTimer: Timer | undefined;
  const decoder = new TextDecoder();
  const onData = (chunk: Buffer) => {
    clearTimeout(escTimer);
    for (const each of incoming.feed(decoder.decode(chunk, { stream: true }))) apply(each);
    if (!incoming.waiting()) return;
    escTimer = setTimeout(() => {
      for (const each of incoming.flush()) apply(each);
    }, 30);
  };
  process.stdin.on("data", onData);
  process.stdin.resume();

  const onResize = () => {
    state.size = size();
    // The rows wrap anew, so a selection's cells would land on other text.
    state.selection = undefined;
    prev = null;
    changed();
  };
  process.stdout.on("resize", onResize);

  const unwatch = watchConfig(opts.configPath, () => {
    const next = load(opts.configPath);
    applySettings(state, next.settings);
    if (!configProblems(state, next.problems)) notice(state, "config reloaded", "textDim", 2000);
    prev = null;
    changed();
  });

  const ticker = setInterval(() => {
    state.now = Date.now();
    const moving =
      running(openView(state)) ||
      busySubagents(openView(state)) ||
      coreKeys(state).some((key) => {
        const each = scoped(state, key);
        return (
          each.sessions.some((s) => markOf(each, s) === "working") ||
          each.connection.state === "connecting" ||
          each.connection.state === "lost"
        );
      }) ||
      (state.notice && state.notice.until > state.now - 100) ||
      !!state.devicesView?.ticket ||
      !!state.devicesView?.pending?.length ||
      state.connection.state !== "connected";
    if (moving) changed();
  }, 80);

  render();
  return await Promise.race([link.done, ended.promise]);
}

/** Opens a picture in its default app. One from a core elsewhere is written to a file here first. */
function openHere(state: State, path: string) {
  let file = path;
  if (!state.local) {
    const data = state.graphics.fetched?.get(path)?.data;
    if (!data) return notice(state, "the picture has not arrived yet", "warn");
    file = join(tmpdir(), `wisp-${basename(path)}`);
    writeFileSync(file, Buffer.from(data, "base64"), { mode: 0o600 });
  }
  const opener = process.platform === "win32" ? "explorer.exe" : "xdg-open";
  Bun.spawn([opener, file], { stdio: ["ignore", "ignore", "ignore"], detached: true, windowsHide: true }).unref();
}
