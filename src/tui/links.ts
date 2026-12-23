import { hostname } from "node:os";
import type { Connection } from "../client/connection.ts";
import { byOf, checkOffer, deadline, type KnownCore, standing } from "../client/kept.ts";
import type { IntroducedCore } from "../protocol.ts";
import { addCore, LOCAL, nameOf, scoped, switchCore } from "./cores.ts";
import { type LinkOptions, startLink } from "./link.ts";
import { offerArrived } from "./offer.ts";
import type { Effect, State } from "./state.ts";
import { notice } from "./state.ts";

/**
 * A paired core elsewhere, dialled beside the first one, under the name it was stored as. `card`:
 * how an introduction names it to another device.
 */
export type OtherCore = { name: string; connect(): Promise<Connection>; card: IntroducedCore };

/**
 * `card`: the first core's, when it is a paired core rather than the local one. `remember`: keeps
 * an introduced core this client agreed to, pinned, and says how to dial it. `dial`: a stored core
 * by name, to add one just paired.
 */
export type Extra = {
  card?: IntroducedCore;
  remember?(core: IntroducedCore): OtherCore;
  stored?(): KnownCore[];
  askMs?: number;
  dial?(name: string): OtherCore | undefined;
};

type Link = ReturnType<typeof startLink>;

/**
 * One link per core, each dialling on its own, so a core that cannot be reached holds up no
 * other. What the person does goes to the core of the open session.
 */
export function startLinks(state: State, first: LinkOptions, others: OtherCore[] = [], extra: Extra = {}) {
  const links = new Map<string, Link>();
  const cards = new Map<string, IntroducedCore>();
  const changed = first.changed;

  function add(key: string, opts: LinkOptions, card?: IntroducedCore) {
    if (card) cards.set(key, card);
    links.set(key, startLink(scoped(state, key), { ...opts, introduced: (by, cores) => void offered(key, by, cores) }));
  }

  add(LOCAL, first, extra.card);
  for (const other of others) {
    if (state.cores.has(other.name)) continue;
    addCore(state, other.name);
    add(
      other.name,
      { connect: other.connect, changed, core: other.name, ...(first.backend ? { backend: first.backend } : {}) },
      other.card,
    );
  }

  /** A core's card. The local core's comes from its `core_info`: a ticket's addresses, and its relay apart. */
  async function cardOf(key: string): Promise<IntroducedCore> {
    const known = cards.get(key);
    if (known) return known;
    const { remote } = await deadline(links.get(key)!.ask({ type: "core_info" }), extra.askMs);
    const addresses = (remote?.addresses ?? []).slice(0, 4);
    if (!remote?.key || (!addresses.length && !remote.relay)) throw new Error("remote access is off there");
    return {
      name: [...(hostname() || "home")].slice(0, 40).join(""),
      key: remote.key,
      ...(addresses.length ? { addresses } : {}),
      ...(remote.relay ? { relay: remote.relay.url } : {}),
    };
  }

  /** What is stored, to judge an introduction by: every paired core, not only those dialled now. */
  const stored = () =>
    extra.stored?.() ??
    [...cards.values()].map((c) => ({ name: c.name, key: c.key, addresses: c.addresses ?? [], added: 0 }));

  /** An introduction is checked before anything is shown. The newest per carrying core is kept. */
  async function offered(via: string, by: unknown, cores: unknown) {
    const checked = checkOffer(cores);
    if ("problem" in checked) {
      notice(state, `an introduction through ${nameOf(state, via)} was dropped: ${checked.problem}`, "warn", 8000);
      return changed();
    }
    let localKey: string | undefined;
    if (!extra.card) {
      localKey = await cardOf(LOCAL).then(
        (c) => c.key,
        () => undefined,
      );
    }
    state.offers = (state.offers ?? []).filter((o) => o.via !== via);
    offerArrived(state, via, byOf(by), checked.cores, stored(), localKey);
    changed();
  }

  async function probe(origin: string) {
    const intro = scoped(state, origin).devicesView?.introduce;
    if (!intro) return;
    await Promise.all(
      intro.rows.map(async (row) => {
        if (state.cores.get(row.key)?.connection.state !== "connected") {
          row.status = "not connected now";
        } else {
          try {
            await cardOf(row.key);
            const asked = links.get(row.key)!.ask({ type: "list_devices" });
            const { devices } = (await deadline(asked, extra.askMs)) as unknown as { devices: { key: string }[] };
            row.already = devices.some((d) => d.key === intro.device.key);
            row.status = "ready";
          } catch (error) {
            const { code, message } = error as { code?: string; message: string };
            row.status = code === "forbidden" ? "not an approver there" : message;
          }
        }
        changed();
      }),
    );
  }

  async function introduce(origin: string) {
    const intro = scoped(state, origin).devicesView?.introduce;
    if (!intro) return;
    const { device } = intro;
    const taken: { at: number; card: IntroducedCore }[] = [];
    await Promise.all(
      intro.rows.map(async (row, at) => {
        if (!row.picked) return;
        try {
          const card = await cardOf(row.key);
          let said: unknown = { type: "already_paired" };
          if (!row.already) {
            const link = links.get(row.key)!;
            const asked = link.ask({ type: "approve_device", key: device.key, name: device.name, approver: false });
            said = await deadline(asked, extra.askMs);
          }
          row.outcome = {
            text: (said as { type: string }).type === "already_paired" ? "already lets it in" : "approved",
            ok: true,
          };
          taken.push({ at, card });
        } catch (error) {
          row.outcome = { text: `not approved: ${(error as Error).message}`, ok: false };
        }
        changed();
      }),
    );
    const cores = taken.sort((a, b) => a.at - b.at).map((t) => t.card);
    if (!cores.length) {
      intro.result = { text: "no computer let it in", ok: false };
    } else {
      try {
        const asked = links.get(origin)!.ask({ type: "introduce", device: device.id, cores });
        const { delivered } = await deadline(asked, extra.askMs);
        const text = delivered ? `${device.name} was told` : `${device.name} is told when it connects`;
        intro.result = { text, ok: true };
      } catch (error) {
        intro.result = { text: `could not tell ${device.name}: ${(error as Error).message}`, ok: false };
      }
    }
    intro.sending = false;
    changed();
  }

  /** Keeps the new cores of the first offer, judged again against what is stored now, and dials them. */
  function accept() {
    const offer = state.offers?.shift();
    if (!offer || !extra.remember) return changed();
    const localKey = offer.cores.find((c) => c.standing === "local")?.core.key;
    for (const { core } of offer.cores) {
      if (standing(stored(), core, localKey) !== "new" || state.cores.has(core.name)) continue;
      try {
        const other = extra.remember(core);
        addCore(state, other.name);
        add(other.name, { connect: other.connect, changed, core: other.name }, other.card);
      } catch (error) {
        notice(state, `${core.name} was not kept: ${(error as Error).message}`, "warn", 8000);
      }
    }
    changed();
  }

  /** A computer just kept. `session`: one a link opens, dialled again with the link when already shown. */
  function addDialled(name: string, session?: string) {
    const other = extra.dial?.(name);
    if (!other || (state.cores.has(name) && !session)) return changed();
    if (state.cores.has(name)) links.get(name)?.stop();
    else addCore(state, name);
    add(name, { connect: other.connect, changed, core: name, ...(session ? { session } : {}) }, other.card);
    changed();
  }

  /**
   * A forgotten computer's link stops and its state goes, the open core moving to another. The
   * last one is only stopped: true says nothing is left to show.
   */
  function forget(key: string): boolean {
    links.get(key)?.stop();
    if (state.cores.size === 1) return true;
    links.delete(key);
    if (state.at === key) {
      const next = state.cores.has(LOCAL) && key !== LOCAL ? LOCAL : [...state.cores.keys()].find((k) => k !== key)!;
      switchCore(state, next);
    }
    state.cores.delete(key);
    changed();
    return false;
  }

  const finished = Promise.withResolvers<undefined>();
  return {
    forget,
    run(effect: Effect) {
      if (effect.kind === "probeCores") return probe(state.at);
      if (effect.kind === "introduce") return introduce(state.at);
      if (effect.kind === "acceptOffer") return accept();
      if (effect.kind === "addCore") return addDialled(effect.name, effect.session);
      if (effect.kind === "draft") return links.get(effect.core)?.run(effect);
      return links.get(state.at)!.run(effect);
    },
    stop: () => {
      for (const l of links.values()) l.stop();
      finished.resolve(undefined);
    },
    done: finished.promise,
  };
}
