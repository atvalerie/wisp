import { rowTask } from "../client/background.ts";
import { channel, STAGGER_MS, withCore } from "../client/channel.ts";
import type { KnownCore } from "../client/cores.ts";
import { draftSender } from "../client/drafts.ts";
import { linkText } from "../client/session-link.ts";
import { ANSWER_CHOICE } from "../protocol.ts";
import { closeSheet, type Deps, openSheet, picked, send } from "./actions.ts";
import { questionOf } from "./ask-card.ts";
import { forgetDraft, formAnswers, formChanged } from "./ask-form.ts";
import { startAttach } from "./attach.ts";
import { pickExport, pickImport } from "./carry.ts";
import { coreActions } from "./core-actions.ts";
import { draftPlace } from "./drafts.ts";
import { offerGone } from "./files.ts";
import { indexedStore } from "./idb.ts";
import { deviceKeyPair, readStored } from "./identity.ts";
import { offered } from "./introduce.ts";
import { openInvite, pickInvite } from "./invite.ts";
import { joinLink, WHO_KEY } from "./join-link.ts";
import { listenKeys } from "./keys.ts";
import { startLink } from "./link.ts";
import { pickMcp } from "./mcp.ts";
import { noteAction, noteTyped } from "./notes.ts";
import { phone, startPhone } from "./phone.ts";
import { pictureStore } from "./pictures.ts";
import { type Page, ticketFromHash } from "./place.ts";
import { startPrompt } from "./prompting.ts";
import { startPush } from "./push.ts";
import { browserPlatform } from "./push-browser.ts";
import { openTarget, shortKey } from "./push-shapes.ts";
import { applyRemembered } from "./remember.ts";
import { pickRewind } from "./rewind.ts";
import { pickShare } from "./share.ts";
import { subagentPath } from "./sheets.ts";
import { startSideDrag } from "./side-drag.ts";
import { initialState, notice, type Sheet } from "./state.ts";
import { stickToEnd } from "./stick.ts";
import { memoryStore, type Store } from "./store.ts";
import { answers } from "./turns.ts";
import { render as draw } from "./view.ts";
import { pickWhere, whereTo } from "./where.ts";
import type { OpenMessage } from "./worker.ts";

/** Sheets whose rows do their own thing when picked, not a change to the agent. */
const PICKS: Partial<Record<Sheet["kind"], (d: Deps, id: string) => unknown>> = {
  rewind: pickRewind,
  share: pickShare,
  mcp: pickMcp,
  invite: pickInvite,
  import: pickImport,
  export: pickExport,
};

/** Closer to the conversation's top than this, in pixels, loads the earlier turns. */
const EARLIER_NEAR = 400;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/** A `#wisp1:` ticket or a `#wisp1s:` session link, taken out of the address bar. */
function takeHash(): { ticket?: string; link?: string } {
  if (!location.hash) return {};
  const ticket = ticketFromHash(location.hash);
  const link = linkText(location.hash);
  history.replaceState(null, "", location.pathname + location.search);
  return { ticket, link };
}

function takeTarget(): { core: string; session?: string } | undefined {
  const q = new URLSearchParams(location.search);
  return openTarget(q.get("core"), q.get("session"));
}

async function boot(fromHash: ReturnType<typeof takeHash>, target: ReturnType<typeof takeTarget>) {
  const page: Page = {
    protocol: location.protocol,
    host: location.host,
    local: document.querySelector('meta[name="wisp-served"]')?.getAttribute("content") === "local",
  };
  let store: Store;
  let kept = true;
  try {
    store = await indexedStore();
  } catch {
    store = memoryStore();
    kept = false;
  }
  const keyPair = await deviceKeyPair(store);
  const read = await readStored(store);
  const state = initialState(location.origin, read.cores);
  for (const line of read.skipped) notice(state, line, "warn");
  let queued = false;
  let phoneLayers: ReturnType<typeof startPhone> | undefined;
  const attaching = startAttach(state, () => changed());
  const pictures = pictureStore((path) =>
    state.open
      ? (link.request({ type: "read_image", session: state.open, path }) as Promise<
          { mime: string; data: string } | undefined
        >)
      : Promise.resolve(undefined),
  );
  const changed = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      render();
    });
  };
  const link = startLink(state, {
    dial: (core) => channel(core, keyPair, "wisp web", STAGGER_MS, "forget it in the list of cores"),
    changed,
    connected: (core) => void push.connected(core),
    introduced: (via, by, cores) => {
      offered(state, via, by, cores);
      changed();
    },
  });
  // A draft that does not arrive says nothing: the next keystroke sends it again.
  const drafts = draftSender(
    (place, text) => void link.ask({ type: "draft", session: place.session, text }, place.core).catch(() => {}),
  );
  /** What the others attached see of this page's prompt (kb/drafts.md). */
  const typing = () => drafts.typed(draftPlace(state), state.draft);
  const ask = (core: KnownCore, body: object) =>
    link.connected(core.name)
      ? link.ask(body, core.name)
      : withCore(core, keyPair, "wisp web", (c) => c.request(body as never));
  const push = startPush({
    view: state.push,
    cores: () => state.cores,
    store,
    platform: browserPlatform(),
    base: new URL("./", location.href).href,
    ask,
    said: (text, level) => {
      notice(state, text, level);
      changed();
    },
    changed,
  });
  /** Shows a core's session, or its list, attaching it first when another is attached. */
  const show = (short: string, session?: string) => {
    const core = state.cores.find((c) => c.key.startsWith(short));
    if (!core) return false;
    if (state.core !== core.name) link.attachCore(core.name);
    void store.set("last", core.name);
    if (session) void link.open(session);
    else state.screen = "sessions";
    changed();
    return true;
  };
  /** The usage page's stats, asked again each time it opens. */
  const loadStats = async () => {
    const asked = state.core;
    state.stats = undefined;
    const answer = await link.request({ type: "stats" }).catch(() => undefined);
    if (!answer || state.core !== asked) return;
    const { type: _, ...stats } = answer;
    state.stats = stats;
    changed();
  };
  const d: Deps = { state, link, store, keyPair, page, changed };
  const cmd = { ...d, open: (session: string) => link.open(session), sidebar: () => keys.sidebar() };
  if (!kept) notice(state, "This browser keeps nothing: pairing ends on reload.", "warn", 15_000);

  if (fromHash.ticket) {
    state.pairing.ticket = fromHash.ticket;
    state.screen = "pair";
  } else if (fromHash.link) {
    const who = await store.get<unknown>(WHO_KEY);
    state.joining = { link: fromHash.link, who: typeof who === "string" ? who : "" };
    state.screen = "join";
    if (state.joining.who) void joinLink(d);
  } else if (target && show(target.core, target.session)) {
    state.screen = target.session ? "session" : "sessions";
  } else if (state.cores.length) {
    const last = await store.get<string>("last");
    link.attachCore(state.cores.find((c) => c.name === last)?.name ?? state.cores[0]!.name);
    state.screen = "sessions";
  }

  link.connectAll();
  const turns = $("turns");
  const prompt = $<HTMLTextAreaElement>("prompt");
  let wasOpen: string | undefined;
  const stick = stickToEnd(turns);
  // Near the top, the outlined turns load whole (kb/attach-outline.md).
  turns.addEventListener(
    "scroll",
    () => {
      if (turns.scrollTop < EARLIER_NEAR && state.open) void link.earlier(state.open);
    },
    { passive: true },
  );

  function address() {
    const core = state.cores.find((c) => c.name === state.core);
    const want =
      state.screen === "session" && state.open && core
        ? `?${new URLSearchParams({ core: shortKey(core.key), session: state.open })}`
        : "";
    if (location.search !== want) history.replaceState(null, "", location.pathname + want);
  }
  function seen() {
    const core = state.cores.find((c) => c.name === state.core);
    if (core && state.open && document.visibilityState === "visible") void push.seen(core, state.open);
  }

  function showCard(id: string) {
    state.sheet = undefined;
    for (const around of subagentPath(state, id)) state.unfolded.add(`sub-${around}`);
    render();
    document.querySelector(`details[data-fold="sub-${CSS.escape(id)}"]`)?.scrollIntoView({ block: "start" });
  }

  function render() {
    typing();
    state.now = Date.now();
    address();
    if (state.notice && state.notice.until < state.now) state.notice = undefined;
    draw(state, { page, pictures, stick });
    phoneLayers?.sync();
    if (state.screen === "session" && wasOpen !== state.open) seen();
    wasOpen = state.screen === "session" ? state.open : undefined;
  }

  /** Scrolls to a tool call, opening it and the subagents around it. */
  function showCall(call: string) {
    state.sheet = undefined;
    state.unfolded.add(call);
    render();
    document.querySelector(`details[data-fold="${CSS.escape(call)}"]`)?.scrollIntoView({ block: "start" });
  }

  function stopBackground(id: string) {
    const picked = rowTask(id);
    state.sheet = undefined;
    render();
    if (picked && state.open) void link.request({ type: "stop_task", session: state.open, ...picked });
  }

  const actions: Record<string, (el: HTMLElement) => unknown> = {
    newFolder: (el) => {
      const [core, worker, cwd] = el.dataset.newFolder!.split("\n") as [string, string, string];
      state.newFolder = { core, worker, cwd, underFolder: !el.closest(".computer-head") };
      changed();
      document.getElementById("new-folder-name")?.focus();
    },
    newFolderCancel: () => {
      state.newFolder = undefined;
      changed();
    },
    noteHide: (el) => {
      state.notesHidden = [...state.notesHidden, el.dataset.noteHide!];
      changed();
    },
    noteShow: (el) => {
      state.notesHidden = state.notesHidden.filter((v) => v !== el.dataset.noteShow);
      changed();
    },
    go: (el) => {
      const to = el.dataset.go as typeof state.screen;
      state.drawer = false;
      if (to === "usage") void loadStats();
      // A phone lists these over the page it was on. Computers stay a page: pairing and notifications live there.
      if (phone() && (to === "usage" || to === "keys")) return openSheet(d, to);
      if (state.sheet) closeSheet(d);
      state.screen = to;
      changed();
    },
    drawer: (el) => {
      state.drawer = el.dataset.drawer !== "0" && !state.drawer;
      if (state.drawer && state.sheet) closeSheet(d);
      changed();
    },
    retitleStart: () => {
      state.renaming = state.open;
      changed();
      requestAnimationFrame(() => document.getElementById("retitle")?.focus());
    },
    invite: () => openInvite(d),
    slash: () => {
      prompt.value = "/";
      state.draft = "/";
      state.dismissed = undefined;
      prompt.focus();
      void typed.complete();
    },
    createHere: (el) => {
      const [core, worker, cwd] = el.dataset.createHere!.split("\n") as [string, string, string];
      state.drawer = false;
      return createIn(core, worker, cwd);
    },
    showCall: (el) => showCall(el.dataset.showCall!),
    fileAnswer: (el) => {
      const [transfer, yes] = el.dataset.fileAnswer!.split("\n") as [string, string];
      const offer = state.fileOffers.find((o) => o.transfer === transfer);
      offerGone(state, transfer);
      changed();
      if (offer) return link.request({ type: "file_answer", transfer, accept: yes === "yes" }, offer.core);
    },
    copyPath: async (el) => {
      try {
        await navigator.clipboard.writeText(el.dataset.copyPath!);
        notice(state, "path copied");
      } catch {
        notice(state, "the browser did not allow copying", "warn");
      }
      changed();
    },
    copy: async (el) => {
      const around = el.parentElement;
      const text =
        el.dataset.copy === "code" ? around?.querySelector("pre")?.textContent : around && answers.get(around);
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text.trim());
        el.classList.add("done");
        setTimeout(() => el.classList.remove("done"), 1500);
      } catch {
        notice(state, "the browser did not allow copying", "warn");
        changed();
      }
    },
    complete: (el) => typed.choose(Number(el.dataset.complete)),
    refreshLimits: async () => {
      void loadStats();
      notice(state, "refreshing");
      changed();
      await link.request({ type: "refresh_limits" });
    },
    delete: async (el) => {
      const session = state.deleting;
      state.deleting = undefined;
      changed();
      if (el.dataset.delete !== "yes" || !session) return;
      if (await link.request({ type: "delete_session", session })) {
        state.screen = "sessions";
        changed();
      }
    },
    place: (el) => {
      pickWhere(state, ...(el.dataset.place!.split("\n") as [string, string, string]));
      changed();
    },
    ...coreActions({ ...d, push }),
    open: (el) => {
      state.drawer = false;
      state.completion = undefined;
      state.renaming = undefined;
      state.deleting = undefined;
      if (el.dataset.open !== state.open) state.options = undefined;
      return link.open(el.dataset.open!, el.dataset.core);
    },
    folder: (el) => {
      $<HTMLInputElement>("new-cwd").value = el.dataset.folder!;
    },
    sheet: (el) => openSheet(d, el.dataset.sheet as Sheet["kind"]),
    pick: (el) => {
      if (state.sheet?.kind === "subagents") return showCard(el.dataset.pick!);
      if (state.sheet?.kind === "changes") return showCall(el.dataset.pick!);
      if (state.sheet?.kind === "background") return stopBackground(el.dataset.pick!);
      const own = state.sheet && PICKS[state.sheet.kind];
      if (own) return own(d, el.dataset.pick!);
      return picked(d, el.dataset.pick!);
    },
    close: () => closeSheet(d),
    noteNew: (el) => noteClicked(el),
    noteAgent: (el) => noteClicked(el),
    noteDelete: (el) => noteClicked(el),
    ask: (el) =>
      link.request({ type: "answer", session: state.open!, ask: el.dataset.ask!, choice: el.dataset.choice! }),
    unqueue: (el) => link.request({ type: "unqueue", session: state.open!, queued: el.dataset.unqueue! }),
    letThrough: () => link.request({ type: "run_queue", session: state.open! }),
    earlier: () => state.open && link.earlier(state.open),
    cancel: () => link.request({ type: "cancel", session: state.open! }),
    send: async () => {
      const text = prompt.value;
      const images = attaching.ready(text);
      if (images && (await send(d, text, images))) {
        if (prompt.value === text) prompt.value = "";
        if (images.length) attaching.clear();
        state.draft = "";
      }
    },
  };

  document.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>(
      "[data-go],[data-attach],[data-rename],[data-forget],[data-pair],[data-confirm],[data-scan],[data-open]," +
        "[data-folder],[data-sheet],[data-pick],[data-close],[data-ask],[data-unqueue],[data-cancel],[data-send]," +
        "[data-push],[data-push-kind],[data-devices],[data-introduce-device],[data-pick-core],[data-introduce]," +
        "[data-introduce-back],[data-offer],[data-place],[data-note-hide],[data-note-show],[data-new-folder]," +
        "[data-new-folder-cancel],[data-drawer],[data-copy],[data-complete],[data-refresh-limits],[data-delete]," +
        "[data-retitle-start],[data-slash],[data-create-here],[data-show-call],[data-file-answer],[data-copy-path]," +
        "[data-note-new],[data-note-agent],[data-note-delete],[data-let-through],[data-invite],[data-earlier]",
    );
    if (!el) return;
    const name = Object.keys(actions).find((k) => k in el.dataset);
    if (name) void actions[name]!(el);
  });
  function noteClicked(el: HTMLElement) {
    noteAction(state, el, link.ask);
    changed();
  }
  document.addEventListener("input", (e) => {
    const el = e.target as HTMLInputElement;
    if (el.dataset.noteText !== undefined) return noteTyped(state, el as unknown as HTMLTextAreaElement, link.ask);
    const asked = el.closest<HTMLElement>("form[data-answer-ask]")?.dataset.answerAsk;
    const q = asked ? questionOf(state, asked) : undefined;
    if (q) formChanged(q, el);
    const field = el.dataset.field as "name" | "address" | "ticket" | "coreName" | undefined;
    if (field) state.pairing[field] = el.value;
    if (el === (prompt as unknown)) {
      // The send button turns to queue or stop as the prompt fills and empties.
      if (!state.draft.trim() !== !el.value.trim()) changed();
      state.draft = el.value;
      typing();
      if (state.dismissed !== el.value) state.dismissed = undefined;
      void typed.complete();
    }
  });
  /** Sends the answers to the agent's questions, or shows which one has none yet. */
  async function answerQuestions(ask: string) {
    const q = questionOf(state, ask);
    if (!q || !state.open) return;
    const answers = formAnswers(q);
    if (typeof answers === "number") {
      notice(state, `answer "${q.questions![answers]!.header || q.questions![answers]!.question}" first`, "warn");
      changed();
      return;
    }
    if (await link.request({ type: "answer", session: state.open, ask, choice: ANSWER_CHOICE, answers }))
      forgetDraft(ask);
  }
  async function makeFolder(place: string, name: string) {
    const [core, worker, parent] = place.split("\n") as [string, string, string];
    if (!name) return;
    const made = await link.request({ type: "make_folder", parent, name, ...(worker ? { worker } : {}) }, core);
    if (!made) return;
    state.newFolder = undefined;
    pickWhere(state, core, worker, made.cwd);
    changed();
  }

  document.addEventListener("submit", async (e) => {
    e.preventDefault();
    const asking = (e.target as HTMLElement).dataset.answerAsk;
    if (asking) return answerQuestions(asking);
    const form = new FormData(e.target as HTMLFormElement);
    const retitle = (e.target as HTMLElement).dataset.retitle;
    if (retitle) {
      const title = form.get("title")?.toString().trim();
      state.renaming = undefined;
      changed();
      if (title) await link.request({ type: "set_title", session: retitle, title });
      return;
    }
    if ((e.target as HTMLElement).dataset.join !== undefined && state.joining) {
      state.joining.who = form.get("who")?.toString() ?? "";
      return joinLink(d);
    }
    const making = (e.target as HTMLElement).dataset.makeFolder;
    if (making) return makeFolder(making, form.get("name")?.toString().trim() ?? "");
    const core = form.get("core")?.toString();
    const cwd = form.get("cwd")?.toString().trim() || state.welcome?.cwd;
    if (cwd) await createIn(core, form.get("worker")?.toString() ?? "", cwd);
  });
  /** A new session in `cwd` on the computer `worker` of the core `core`, opened. */
  async function createIn(core: string | undefined, worker: string, cwd: string) {
    if (core && core !== state.core) link.attachCore(core);
    const on = state.core;
    const where = whereTo(state, on, worker, cwd);
    if ("problem" in where) {
      notice(state, where.problem, "warn");
      changed();
      return;
    }
    const made = await link.request({ type: "create_session", cwd, ...where }, on);
    if (made) {
      const place = {
        core: on,
        worker: "worker" in where ? where.worker : undefined,
        backend: made.session.agents[0]?.backend,
      };
      await applyRemembered(link.ask, place, made.session.id);
    }
    if (made) await link.open(made.session.id, on);
  }
  document.addEventListener(
    "toggle",
    (e) => {
      const id = (e.target as HTMLElement).dataset?.fold;
      if (!id) return;
      const open = (e.target as HTMLDetailsElement).open;
      if (open === state.unfolded.has(id)) return;
      if (open) state.unfolded.add(id);
      else state.unfolded.delete(id);
      changed();
    },
    true,
  );
  const typed = startPrompt({
    ...cmd,
    prompt,
    send: () => actions.send!(prompt),
    cancel: () => actions.cancel!(prompt),
  });
  const keys = listenKeys({ ...d, prompt });
  const sideEl = document.getElementById("side");
  if (sideEl) startSideDrag(sideEl);
  phoneLayers = startPhone({
    state,
    changed,
    turns,
    closeSheet: () => closeSheet(d),
    closeLayer: () => {
      if (state.sheet) closeSheet(d);
      else if (state.completion) {
        state.dismissed = prompt.value;
        state.completion = undefined;
      } else {
        state.drawer = false;
        state.renaming = undefined;
        state.deleting = undefined;
      }
    },
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return link.hide();
    link.show();
    void link.wake();
    seen();
  });
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", (e) => {
      const m = e.data as OpenMessage | { type: "wisp-resubscribed" };
      const target = m?.type === "wisp-open" ? openTarget(m.core, m.session) : undefined;
      if (target) show(target.core, target.session);
      if (m?.type === "wisp-resubscribed")
        for (const core of state.cores.filter((c) => link.connected(c.name))) void push.connected(core);
    });
    navigator.serviceWorker.startMessages();
  }
  void push.boot();
  addEventListener("online", () => void link.wake());
  document.addEventListener("resume", () => void link.wake());
  addEventListener("pageshow", (e) => {
    if ((e as PageTransitionEvent).persisted) void link.wake();
  });
  setInterval(() => {
    if (state.conn.state === "lost" || state.screen === "sessions" || state.notice) changed();
  }, 1000);
  render();
}

boot(takeHash(), takeTarget()).catch((error: unknown) => {
  const shown = document.createElement("p");
  shown.className = "c-error boot-failed";
  shown.setAttribute("role", "alert");
  shown.textContent = `wisp could not start here: ${(error as Error)?.message ?? String(error)}`;
  document.getElementById("main")?.replaceChildren(shown);
});
