import { expect, test } from "bun:test";
import { leftPercent } from "../src/tui/views/parts.ts";

test("what is left shows to two places, and whole numbers plain", () => {
  expect(leftPercent(0.029)).toBe("99.97");
  expect(leftPercent(38)).toBe("62");
  expect(leftPercent(120)).toBe("0");
});
