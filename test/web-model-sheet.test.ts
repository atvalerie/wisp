import { expect, test } from "bun:test";
import { sheetFor } from "../src/web/sheets.ts";
import { initialState } from "../src/web/state.ts";

test("the web's model sheet lists program models such as Mythos, after the main ones and before older ones", () => {
  const state = initialState("http://localhost");
  const models = [
    { id: "default", name: "Default", description: "", efforts: [] },
    { id: "claude-opus-4-8", name: "Opus 4.8", description: "", efforts: [], overflow: true },
    {
      id: "claude-mythos-5-2",
      name: "Mythos 5.2",
      description: "",
      efforts: [],
      overflow: true,
      program: true,
      badge: "CVP: Defense Access",
    },
    { id: "sonnet", name: "Sonnet", description: "Most efficient", efforts: [] },
  ];
  const sheet = sheetFor("model", { models, modes: [], profiles: [] }, state);
  if (!("options" in sheet)) throw new Error("no options");
  const options = sheet.options as { label: string; detail?: string }[];
  expect(options.map((o) => o.label)).toEqual(["Default", "Sonnet", "Mythos 5.2", "Opus 4.8"]);
  expect(options[2]!.detail).toBe("CVP: Defense Access");
});
