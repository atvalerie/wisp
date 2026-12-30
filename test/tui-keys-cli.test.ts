import { expect, test } from "bun:test";
import { describe as describeKeys } from "../src/tui/keys-cli.ts";

test("a chunk shows its bytes and the key wisp reads", () => {
  expect(describeKeys("\x1br")).toBe(`${"ESC r".padEnd(24)} alt+r`);
  expect(describeKeys("\x12")).toBe(`${"0x12".padEnd(24)} ctrl+r`);
  expect(describeKeys("r")).toBe(`${"r".padEnd(24)} r`);
});
