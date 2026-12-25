import { expect, test } from "bun:test";
import { addStreamed, StreamRate } from "../src/core/stream-rate.ts";
import { speed } from "../src/tui/views/parts.ts";

/** A rate on a clock the test moves. */
function clocked() {
  let now = 0;
  const rate = new StreamRate(() => now);
  return { rate, at: (ms: number) => (now = ms) };
}

test("a request's tokens count over the time they streamed, not the wait before the first", () => {
  const { rate, at } = clocked();
  at(0);
  rate.reset();
  // Three seconds to the first token, then 1001 tokens in two seconds.
  at(3000);
  rate.delta();
  at(4000);
  rate.delta();
  at(5000);
  rate.delta();
  rate.ended(1001);
  const measured = rate.take();
  expect(measured).toEqual({ tokens: 1000, ms: 2000 });
  expect(speed(measured)).toBe("500 tok/s");
  // Taken: the next turn starts from nothing.
  expect(rate.take()).toBeUndefined();
});

test("several requests add their tokens and their streaming time, tool time between them left out", () => {
  const { rate, at } = clocked();
  at(0);
  rate.delta();
  at(1000);
  rate.delta();
  rate.ended(101);
  // A tool runs for a minute: no deltas, nothing counted.
  at(61_000);
  rate.reset();
  rate.delta();
  at(62_000);
  rate.delta();
  rate.ended(301);
  expect(rate.take()).toEqual({ tokens: 400, ms: 2000 });
});

test("too short, too few, or not all streamed: the request is left out", () => {
  const { rate, at } = clocked();
  at(0);
  rate.delta();
  at(100);
  rate.delta();
  rate.ended(500);
  at(1000);
  rate.delta();
  at(2000);
  rate.delta();
  rate.ended(5);
  at(3000);
  rate.delta();
  at(4000);
  rate.delta();
  rate.ended(500, false);
  expect(rate.take()).toBeUndefined();
  expect(speed(undefined)).toBeUndefined();
  expect(addStreamed({ tokens: 1, ms: 2 }, undefined)).toEqual({ tokens: 1, ms: 2 });
  expect(addStreamed({ tokens: 1, ms: 2 }, { tokens: 3, ms: 4 })).toEqual({ tokens: 4, ms: 6 });
});
