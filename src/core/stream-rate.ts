// Real generation speed (kb/tokens-per-second.md): a request's output tokens over the time its
// tokens streamed, first delta to last. Waiting for the first token, tools and the turn's other
// time are left out.

import type { Usage } from "../protocol.ts";

/** Shorter spans or fewer tokens say more about the network's chunks than about the model. */
const MIN_MS = 250;
const MIN_TOKENS = 16;

export class StreamRate {
  private first: number | undefined;
  private last: number | undefined;
  private tokens = 0;
  private ms = 0;

  constructor(private readonly now: () => number = () => performance.now()) {}

  /** A token or a piece of one arrived. */
  delta() {
    const at = this.now();
    this.first ??= at;
    this.last = at;
  }

  /**
   * The request ended having made `output` tokens. The first arrived at the first delta, so the
   * rest are over the span. `counts` false leaves the request out, as one whose tokens did not all stream.
   */
  ended(output: number, counts = true) {
    const span = this.first === undefined || this.last === undefined ? 0 : this.last - this.first;
    if (counts && span >= MIN_MS && output >= MIN_TOKENS) {
      this.tokens += output - 1;
      this.ms += span;
    }
    this.first = undefined;
    this.last = undefined;
  }

  /** A request started: anything streamed without an end is forgotten. */
  reset() {
    this.first = undefined;
    this.last = undefined;
  }

  /** The turn's measure, and a fresh count for the next. */
  take(): Usage["streamed"] {
    const out = this.ms > 0 ? { tokens: this.tokens, ms: Math.round(this.ms) } : undefined;
    this.tokens = 0;
    this.ms = 0;
    return out;
  }
}

export function addStreamed(a: Usage["streamed"], b: Usage["streamed"]): Usage["streamed"] {
  if (!a || !b) return a ?? b;
  return { tokens: a.tokens + b.tokens, ms: a.ms + b.ms };
}

/** `{ streamed }` when there is a measure, else nothing, for spreading into a usage. */
export const withStreamed = (streamed: Usage["streamed"]) => (streamed ? { streamed } : {});
