// Every account this device may see with its limit windows, as `wisp limits` prints them.
import { profileLabel } from "../client/accounts.ts";
import { span, windowName } from "../client/limits-cli.ts";
import { personNumbers, points, tokensText, usedText, windowHead } from "../client/stats.ts";
import { DEFAULTS } from "../tui/defaults.ts";
import { meter, resetTime } from "../tui/views/parts.ts";

import { ownCore } from "./cores.ts";
import { type Child, h } from "./dom.ts";
import { spans } from "./markdown.ts";
import type { WebState } from "./state.ts";

/** A guest sees the accounts the core lets it use and their limits, and cannot ask for fresh ones. */
export function usageScreen(state: WebState): Child[] {
  const guest = ownCore(state);
  const mine = standingSection(state);
  const rows = state.profiles.map((p) => {
    const known = state.limits[p.id];
    const plan = p.account?.plan;
    return h(
      "section",
      { class: "usage", "data-profile": p.id },
      h(
        "h2",
        {},
        h("span", { text: profileLabel(state.profiles, p.id) }),
        plan && h("span", { class: "c-textMute", text: `  ${plan}` }),
        !p.available && h("span", { class: "c-warn", text: `  ${p.reason ?? "not available"}` }),
        !!known?.at && h("span", { class: "c-textMute", text: `  as of ${span(state.now - known.at)} ago` }),
      ),
      known?.windows.length
        ? h(
            "ul",
            { class: "windows" },
            known.windows.map((w) => {
              const left = Math.max(0, Math.min(100, Math.round(100 - w.usedPercent)));
              const bar = meter(left / 100, DEFAULTS.theme.glyphs, DEFAULTS.layout.meterUsedFirst, 20);
              return h(
                "li",
                { class: "window" },
                h("span", { class: "w-name", text: windowName(w.name) }),
                h("span", { class: "w-meter" }, spans(bar.spans)),
                h("span", { class: `c-${bar.role} w-used`, text: `${Math.round(w.usedPercent)}% used` }),
                w.resetsAt
                  ? h("span", {
                      class: "c-textMute",
                      text: `resets ${resetTime(w.resetsAt, state.now)}, in ${span(w.resetsAt - state.now)}`,
                    })
                  : false,
              );
            }),
          )
        : h("p", { class: "c-textMute", text: "no limits known yet" }),
    );
  });
  return [
    !state.core && h("p", { class: "c-textMute", text: "no computer" }),
    ...mine,
    ...rows,
    ...statsSection(state),
    state.core && !guest && h("button", { class: "quiet", "data-refresh-limits": "1", text: "refresh" }),
  ];
}

/**
 * A limited device's own allowance before anything else, with what the owner keeps out of reach
 * (kb/guest-limits.md). The caps on models, effort and turns are what `agent_options` already offers.
 */
function standingSection(state: WebState): Child[] {
  const held = Object.entries(state.standing).filter(([, windows]) => windows.length);
  return held.flatMap(([profile, windows]) => {
    const reserves = windows.map((w) => w.reserve).filter((r): r is number => r !== undefined);
    return [
      h(
        "section",
        { class: "usage", "data-profile": profile },
        h(
          "h2",
          {},
          h("span", { text: "your allowance" }),
          held.length > 1 && h("span", { class: "c-textMute", text: `  on ${profileLabel(state.profiles, profile)}` }),
        ),
        h(
          "ul",
          { class: "windows" },
          windows.map((w) => {
            const left = Math.max(0, Math.min(1, 1 - w.used / w.allowance));
            const bar = meter(left, DEFAULTS.theme.glyphs, DEFAULTS.layout.meterUsedFirst, 20);
            return h(
              "li",
              { class: "window" },
              h("span", { class: "w-name", text: windowName(w.name) }),
              h("span", { class: "w-meter" }, spans(bar.spans)),
              h("span", { class: `c-${bar.role} w-used`, text: `~${points(w.used)} of ${points(w.allowance)}` }),
              w.resetsAt
                ? h("span", {
                    class: "c-textMute",
                    text: `resets ${resetTime(w.resetsAt, state.now)}, in ${span(w.resetsAt - state.now)}`,
                  })
                : false,
            );
          }),
        ),
        !!reserves.length &&
          h("p", { class: "c-textMute", text: `the owner keeps ${points(Math.max(...reserves))} of each window` }),
      ),
    ];
  });
}

/** Who used how much: names or numbers as the core decided (kb/usage-ledger.md). */
function statsSection(state: WebState): Child[] {
  const stats = state.stats;
  if (!state.core || !stats?.people.length) return [];
  const row = (who: string, you: boolean | undefined, numbers: string, tag = "") =>
    h(
      "li",
      { class: "window" },
      h("span", { class: `w-name${you ? " c-success" : ""}`, text: who }),
      h("span", { class: "c-textMute", text: numbers }),
      tag && h("span", { class: "c-textDim", text: tag }),
    );
  const windows = stats.accounts.flatMap((a) =>
    a.windows
      .filter((w) => w.people.length)
      .map((w) =>
        h(
          "section",
          { class: "usage" },
          h(
            "h2",
            {},
            h("span", { text: profileLabel(state.profiles, a.profile) }),
            h("span", { class: "c-textMute", text: `  ${windowHead(w)}` }),
          ),
          h(
            "ul",
            { class: "windows" },
            w.people.map((p) => row(p.who, p.you, tokensText(p.tokens), usedText(p))),
          ),
        ),
      ),
  );
  return [
    h(
      "section",
      { class: "usage stats" },
      h("h2", { text: "stats" }),
      h(
        "ul",
        { class: "windows" },
        stats.people.map((p) => row(p.who, p.you, personNumbers(p))),
      ),
    ),
    ...windows,
  ];
}
