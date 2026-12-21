// What a phone needs beyond the layout: the page sized to what the keyboard leaves, the drawer
// opened by a swipe from the left edge, back closing what is open before leaving, sheets dragged
// down to close, and the conversation kept in place when the phone turns.
import type { WebState } from "./state.ts";

/** Up to a tablet: the drawer, the one-row bar and the bottom sheets. Wider gets the sidebar. */
export const PHONE = "(max-width: 768px)";
export const phone = () => matchMedia(PHONE).matches;

const EDGE = 24;
const SWIPE = 56;
const DRAG = 64;
/** Below this share of the tallest height seen, the keyboard is taken to be up. */
const KEYBOARD = 0.8;
/** When the viewport is read again after it moves, in ms: the last after the keyboard's slide. */
const SETTLE = [100, 250, 450, 800];

export type PhoneDeps = {
  state: WebState;
  changed(): void;
  /** Closes what is open over the page, topmost first. */
  closeLayer(): void;
  closeSheet(): void;
  turns: HTMLElement;
};

/** Something over the page that back should close. */
export const layered = (s: WebState) => !!(s.sheet || s.drawer || s.completion || s.renaming || s.deleting);

export function startPhone(d: PhoneDeps) {
  const { state, changed, turns } = d;
  fitViewport();
  swipes(d);
  drags(d);
  keepPlace(turns);
  // Back closes the layer first: one history entry stands for whatever is open.
  let pushed = false;
  let skip = false;
  addEventListener("popstate", () => {
    if (skip) {
      skip = false;
      return;
    }
    if (!pushed) return;
    pushed = false;
    d.closeLayer();
    changed();
  });
  return {
    /** Called on each draw: an entry for a layer just opened, gone with the layer closed. */
    sync() {
      const now = layered(state);
      if (now && !pushed) {
        history.pushState({ wisp: "layer" }, "");
        pushed = true;
      } else if (!now && pushed) {
        pushed = false;
        skip = true;
        history.back();
      }
    },
  };
}

/**
 * The page takes the height the keyboard leaves. iOS resizes the visual viewport alone and scrolls
 * the page under it, so the body is pinned to that viewport through two variables. The keyboard
 * is up when the viewport is well short of the tallest it has been at this width.
 * Measured on iOS 26 with the keyboard up: visual 267 at offset 98, layout 365, the screen 365.
 */
function fitViewport() {
  const vv = window.visualViewport;
  if (!vv) return;
  const root = document.documentElement;
  const tallest = new Map<number, number>();
  const fit = () => {
    const width = Math.round(vv.width);
    const most = Math.max(tallest.get(width) ?? 0, vv.height);
    tallest.set(width, most);
    const keyboard = vv.height < most * KEYBOARD;
    // iOS leaves the page scrolled once the keyboard goes, with the prompt half off the screen.
    if (!keyboard && scrollY !== 0) scrollTo(0, 0);
    // iOS 26 shrinks the layout for the keyboard and then takes the scroll off the visual height
    // again. A layout shrunk for the keyboard is the height to fill.
    const shrunk = root.clientHeight < most * KEYBOARD;
    const height = shrunk ? Math.max(vv.height, root.clientHeight) : vv.height;
    root.style.setProperty("--vvh", `${height}px`);
    root.style.setProperty("--vvt", `${vv.offsetTop}px`);
    document.body.classList.toggle("keyboard", keyboard);
  };
  // iOS reports the viewport partway through the keyboard's slide and may say nothing at its end,
  // which left the prompt pushed up until a scroll. So it is read again until the slide is over.
  const settle = () => {
    fit();
    for (const ms of SETTLE) setTimeout(fit, ms);
  };
  vv.addEventListener("resize", settle);
  vv.addEventListener("scroll", fit);
  document.addEventListener("focusin", settle);
  document.addEventListener("focusout", settle);
  fit();
}

/** A swipe right from the left edge opens the drawer. A swipe left on the open drawer closes it. */
function swipes(d: PhoneDeps) {
  const { state, changed } = d;
  // `done`: the drawer moved, and the rest of this touch is still the drawer's.
  let from: { x: number; y: number; open: boolean; done?: boolean } | undefined;
  document.addEventListener(
    "touchstart",
    (e) => {
      const t = e.touches[0];
      from = undefined;
      if (!t || e.touches.length > 1 || !phone() || state.cores.length === 0) return;
      if (state.drawer || t.clientX <= EDGE) from = { x: t.clientX, y: t.clientY, open: state.drawer };
    },
    { passive: true },
  );
  document.addEventListener(
    "touchmove",
    (e) => {
      const t = e.touches[0];
      if (!from || !t) return;
      const dx = t.clientX - from.x;
      const dy = Math.abs(t.clientY - from.y);
      if (!from.done && dy > Math.abs(dx)) {
        from = undefined;
        return;
      }
      // The browser's own swipe from the edge goes back a page: this one is the drawer's.
      if (e.cancelable) e.preventDefault();
      if (!from.done && ((!from.open && dx > SWIPE) || (from.open && dx < -SWIPE))) {
        from.done = true;
        state.drawer = !from.open;
        changed();
      }
    },
    { passive: false },
  );
  document.addEventListener("touchend", () => {
    from = undefined;
  });
}

/** A sheet dragged down by its head closes, as does a tap beside it. */
function drags(d: PhoneDeps) {
  const { state, changed } = d;
  let start: { y: number; el: HTMLElement } | undefined;
  document.addEventListener("pointerdown", (e) => {
    const target = e.target as HTMLElement;
    if (target.id === "sheet") {
      d.closeSheet();
      return;
    }
    // A tap outside the command list and the prompt closes the list, as escape does.
    if (state.completion && phone() && !target.closest("#composer")) {
      state.dismissed = (document.getElementById("prompt") as HTMLTextAreaElement | null)?.value;
      state.completion = undefined;
      changed();
    }
    const grip = target.closest<HTMLElement>(".grab, .sheet-head, .complete-head");
    const panel = grip?.closest<HTMLElement>(".sheet, #complete");
    if (grip && panel && e.pointerType !== "mouse") start = { y: e.clientY, el: panel };
  });
  document.addEventListener("pointermove", (e) => {
    if (!start) return;
    const dy = Math.max(0, e.clientY - start.y);
    start.el.style.setProperty("--pull", `${dy}px`);
  });
  const end = (e: PointerEvent) => {
    if (!start) return;
    const { el, y } = start;
    start = undefined;
    el.style.removeProperty("--pull");
    if (e.clientY - y < DRAG) return;
    if (el.id === "complete") {
      state.dismissed = (document.getElementById("prompt") as HTMLTextAreaElement | null)?.value;
      state.completion = undefined;
      changed();
    } else d.closeSheet();
  };
  document.addEventListener("pointerup", end);
  document.addEventListener("pointercancel", end);
}

/**
 * The conversation keeps the turn at its top in place when the phone turns or the page resizes.
 * One that showed its end keeps showing it: main.ts does that.
 */
function keepPlace(turns: HTMLElement) {
  let anchor: { el: Element; offset: number } | undefined;
  let restoring = false;
  turns.addEventListener(
    "scroll",
    () => {
      if (restoring) return;
      const top = turns.getBoundingClientRect().top;
      const el = [...turns.children].find((c) => c.getBoundingClientRect().bottom > top + 1);
      anchor = el ? { el, offset: el.getBoundingClientRect().top - top } : undefined;
    },
    { passive: true },
  );
  addEventListener("resize", () => {
    const a = anchor;
    if (!a?.el.isConnected) return;
    if (turns.scrollHeight - turns.scrollTop - turns.clientHeight < 120) return;
    restoring = true;
    requestAnimationFrame(() => {
      const top = turns.getBoundingClientRect().top;
      turns.scrollTop += a.el.getBoundingClientRect().top - top - a.offset;
      requestAnimationFrame(() => {
        restoring = false;
      });
    });
  });
}
