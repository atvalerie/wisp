import { byOf, cardOf, checkOffer, deadline, keptFrom, standing } from "../client/kept.ts";
import type { Device, IntroducedCore } from "../protocol.ts";
import { keepCore, storedCores } from "./identity.ts";
import type { Deps } from "./pairing.ts";
import { type DevicesView, type IntroRow, notice, type WebOffer, type WebState } from "./state.ts";

const NOT_APPROVER = "Only the computer that runs the agents, and devices allowed to approve others, see this list.";
const why = (error: unknown) => {
  if ((error as { code?: string }).code === "forbidden") return "this device may not approve others there";
  return (error as Error).message;
};

export async function openDevices(d: Deps, core: string) {
  const view: DevicesView = { core };
  d.state.devices = view;
  d.state.screen = "devices";
  d.changed();
  try {
    view.list = ((await deadline(d.link.ask({ type: "list_devices" }, core))) as { devices: Device[] }).devices;
  } catch (error) {
    view.error =
      (error as { code?: string }).code === "forbidden"
        ? NOT_APPROVER
        : `could not list the devices: ${(error as Error).message}`;
  }
  d.changed();
}

export async function startIntroducing(d: Deps, id: string) {
  const view = d.state.devices!;
  const device = view.list?.find((x) => x.id === id);
  if (!device) return;
  const intro = {
    device,
    rows: d.state.cores
      .filter((c) => c.name !== view.core)
      .map((c): IntroRow => ({ name: c.name, status: "checking", picked: false })),
  };
  view.introduce = intro;
  d.changed();
  await Promise.all(
    intro.rows.map(async (row) => {
      if (!d.link.connected(row.name)) row.status = "not connected now";
      else
        row.status = await deadline(d.link.ask({ type: "list_devices" }, row.name)).then((r) => {
          row.already = (r as { devices: Device[] }).devices.some((x) => x.key === device.key);
          return "ready";
        }, why);
      d.changed();
    }),
  );
}

export function pickCore(d: Deps, name: string) {
  const row = d.state.devices?.introduce?.rows.find((r) => r.name === name);
  if (row?.status === "ready") row.picked = !row.picked;
  d.changed();
}

export { cardOf };

export async function introduce(d: Deps) {
  const view = d.state.devices!;
  const intro = view.introduce!;
  intro.sending = true;
  d.changed();
  const picked = intro.rows.filter((r) => r.picked);
  const took = await Promise.all(
    picked.map(async (row) => {
      const core = d.state.cores.find((c) => c.name === row.name);
      try {
        if (!core) throw new Error("it is no longer kept here");
        const said = row.already
          ? { type: "already_paired" }
          : await deadline(
              d.link.ask(
                { type: "approve_device", key: intro.device.key, name: intro.device.name, approver: false },
                row.name,
              ),
            );
        row.outcome = {
          text: (said as { type?: string }).type === "already_paired" ? "already lets it in" : "approved",
          ok: true,
        };
        return cardOf(core);
      } catch (error) {
        row.outcome = { text: `not approved: ${(error as Error).message}`, ok: false };
        return undefined;
      } finally {
        d.changed();
      }
    }),
  );
  const taken = took.filter((c): c is IntroducedCore => !!c);
  if (!taken.length) intro.result = { text: "No computer let it in.", ok: false };
  else
    try {
      const { delivered } = (await deadline(
        d.link.ask({ type: "introduce", device: intro.device.id, cores: taken }, view.core),
      )) as { delivered: boolean };
      intro.result = delivered
        ? { text: `${intro.device.name} was told.`, ok: true }
        : { text: `${intro.device.name} is told when it connects.`, ok: true };
    } catch (error) {
      intro.result = { text: `Could not tell ${intro.device.name}: ${(error as Error).message}`, ok: false };
    }
  intro.sending = false;
  d.changed();
}

/** An introduction that came, kept in memory only, the newest per carrying core. */
export function offered(state: WebState, via: string, by: unknown, cores: unknown) {
  const checked = checkOffer(cores);
  if ("problem" in checked)
    return notice(state, `An introduction through ${via} was dropped: ${checked.problem}`, "warn");
  state.offers = state.offers.filter((o) => o.via !== via);
  state.offers.push({
    via,
    by: byOf(by),
    cores: checked.cores.map((core) => ({
      core,
      standing: standing(state.cores, core) as WebOffer["cores"][number]["standing"],
    })),
  });
}

/** Yes keeps each core that is new against what is stored at this moment. No drops it all. */
export async function answerOffer(d: Deps, yes: boolean) {
  const offer = d.state.offers.shift();
  if (offer && yes)
    for (const { core } of offer.cores) {
      const stored = await storedCores(d.store);
      if (standing(stored, core) !== "new") continue;
      try {
        d.state.cores = await keepCore(d.store, keptFrom(core));
        notice(d.state, `kept ${core.name}, connecting`);
      } catch (error) {
        notice(d.state, `${core.name} was not kept: ${(error as Error).message}`, "warn");
      }
    }
  d.link.connectAll();
  d.changed();
}
