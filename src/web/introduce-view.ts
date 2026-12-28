import { type Child, h } from "./dom.ts";
import type { WebOffer, WebState } from "./state.ts";

const shortKey = (key: string) => key.slice(0, 16).replace(/(.{4})(?=.)/g, "$1 ");
const SAID = {
  new: "new here",
  known: "already known here",
  conflict: "conflict: it clashes with a computer kept here, which stays as it is",
};

export function offerEl(offer: WebOffer): Child {
  const fresh = offer.cores.some((c) => c.standing === "new");
  return h(
    "section",
    { class: "offer", role: "alert" },
    h("h2", { text: "An introduction" }),
    h("p", { text: `From ${offer.by}, through ${offer.via}. Keep only computers you expect.` }),
    h(
      "ul",
      { class: "rows" },
      offer.cores.map(({ core, standing }) =>
        h(
          "li",
          { class: "intro-row" },
          h("span", { class: "row-title", text: core.name }),
          h("span", { class: "key", text: shortKey(core.key) }),
          h("span", {
            class: `why ${standing === "conflict" ? "c-warn" : standing === "new" ? "c-success" : "c-textMute"}`,
            text: SAID[standing],
          }),
        ),
      ),
    ),
    h(
      "div",
      { class: "actions" },
      fresh && h("button", { class: "primary", "data-offer": "yes", text: "Keep the new ones" }),
      h("button", { "data-offer": "no", text: fresh ? "Decline" : "Put it away" }),
    ),
  );
}

export function devicesScreen(state: WebState): Child[] {
  const view = state.devices!;
  const intro = view.introduce;
  if (intro)
    return [
      h("h1", { text: `Let ${intro.device.name} into my other computers` }),
      intro.rows.length === 0 && h("p", { class: "c-textDim", text: "No other computer." }),
      h(
        "ul",
        { class: "rows" },
        intro.rows.map((r) => {
          const said =
            r.outcome ??
            (r.status === "ready"
              ? r.already
                ? { text: "already lets it in", ok: true }
                : undefined
              : { text: r.status === "checking" ? "checking" : `not available: ${r.status}`, ok: true });
          return h(
            "li",
            { class: "intro-row" },
            h("input", {
              type: "checkbox",
              id: `pick-${r.name}`,
              "data-pick-core": r.name,
              checked: r.picked,
              disabled: r.status !== "ready" || !!intro.sending || !!intro.result,
            }),
            h("label", { for: `pick-${r.name}`, class: "row-title", text: r.name }),
            said &&
              h("span", {
                class: `why ${r.outcome ? (said.ok ? "c-success" : "c-error") : "c-textMute"}`,
                text: said.text,
              }),
          );
        }),
      ),
      intro.result &&
        h("p", { class: intro.result.ok ? "c-success" : "c-error", role: "status", text: intro.result.text }),
      h(
        "div",
        { class: "actions" },
        !intro.result &&
          h("button", {
            class: "primary",
            "data-introduce": "1",
            disabled: !!intro.sending || !intro.rows.some((r) => r.picked),
            text: "Let it in",
          }),
        h("button", { "data-introduce-back": "1", text: "Back" }),
      ),
    ];
  return [
    h("h1", { text: `Devices paired with ${view.core}` }),
    view.error && h("p", { class: "c-warn", text: view.error }),
    !view.error && !view.list && h("p", { class: "c-textMute", text: "loading" }),
    view.list &&
      h(
        "ul",
        { class: "rows" },
        view.list.map((x) =>
          h(
            "li",
            { class: "row" },
            h(
              "span",
              { class: "row-main" },
              h("span", { class: "row-title", text: x.name }),
              h("span", {
                class: "row-sub",
                text: [x.connected ? "connected now" : "", x.approver ? "approver" : ""].filter(Boolean).join("   "),
              }),
            ),
            state.cores.length > 1 &&
              h("button", { class: "quiet", "data-introduce-device": x.id, text: "let it into my other computers" }),
          ),
        ),
      ),
    view.core === state.core &&
      state.welcome?.owner &&
      h("button", { class: "primary", "data-invite": "1", text: "Invite someone" }),
    h("button", { "data-go": "cores", text: "Back" }),
  ];
}
