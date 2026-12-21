// The conversation follows its end while the person leaves it there, however its turns grow.

/** Closer than this to the end counts as at the end. */
const NEAR = 120;

/**
 * Whether the person left the conversation at its end comes from their scrolling only, never from
 * a draw: a turn grows after the draw that added it, which once looked like a scroll up.
 */
export function stickToEnd(turns: HTMLElement) {
  let pinned = true;
  const toEnd = () => {
    turns.scrollTop = turns.scrollHeight;
  };
  turns.addEventListener(
    "scroll",
    () => {
      pinned = turns.scrollHeight - turns.scrollTop - turns.clientHeight < NEAR;
    },
    { passive: true },
  );
  // The box shrinks with the keyboard, and a turn grows as it streams or a picture loads.
  const sizes = new ResizeObserver(() => {
    if (pinned) toEnd();
  });
  sizes.observe(turns);
  new MutationObserver((records) => {
    for (const r of records) {
      for (const n of r.addedNodes) if (n instanceof Element) sizes.observe(n);
      for (const n of r.removedNodes) if (n instanceof Element) sizes.unobserve(n);
    }
  }).observe(turns, { childList: true });
  return {
    pinned: () => pinned,
    /** To the end, and following it from now on. */
    pin() {
      pinned = true;
      toEnd();
    },
  };
}
