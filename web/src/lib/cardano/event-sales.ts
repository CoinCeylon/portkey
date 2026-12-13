import type { CardanoRegistryView } from "../api.ts";
import { LKR_PER_ADA, LOVELACE_PER_ADA, type EventItem } from "../data.ts";

export function confirmedRegistry(view: CardanoRegistryView | null | undefined, eventId: string, policy?: string | null) {
  if (!policy || view?.eventId !== eventId || view.state !== "confirmed" || !view.registered ||
      view.local?.policyId !== policy || view.onChain?.datum.eventId !== eventId ||
      !view.onChain.beaconUnit.startsWith(policy) || view.local.organizerPkh !== view.onChain.datum.organizerPkh) return null;
  return { local: view.local, onChain: view.onChain };
}

// The event API describes inventory. Only a confirmed registry can count live sales.
export function eventSales(event: Pick<EventItem, "id" | "tiers" | "fromApi" | "settingsFrozen">,
  view: CardanoRegistryView | null | undefined, policy?: string | null) {
  if (!event.fromApi) {
    return { tiers: event.tiers, sold: event.tiers.reduce((sum, t) => sum + t.sold, 0),
      revenueLkr: event.tiers.reduce((sum, t) => sum + t.sold * t.priceLkr, 0) };
  }
  if ((!view && event.settingsFrozen === false) || (view?.eventId === event.id && view.state === "unregistered")) {
    return { tiers: event.tiers.map(t => ({ ...t, sold: 0 })), sold: 0, revenueLkr: 0 };
  }
  const registered = confirmedRegistry(view, event.id, policy)?.onChain.datum.tiers;
  if (!registered || registered.length !== event.tiers.length) return null;
  const byId = new Map(registered.map(t => [t.tierId, t]));
  const tiers = [];
  let sold = 0;
  let lovelace = 0;
  for (const tier of event.tiers) {
    const row = byId.get(tier.id);
    if (!row || row.priceLovelace !== tier.priceLovelace || row.supply !== tier.supply ||
        row.studentOnly !== tier.studentOnly || !Number.isSafeInteger(row.sold) || row.sold < 0 ||
        row.sold > row.supply) return null;
    byId.delete(tier.id);
    tiers.push({ ...tier, sold: row.sold });
    sold += row.sold;
    lovelace += row.priceLovelace * row.sold;
  }
  return { tiers, sold, revenueLkr: lovelace / LOVELACE_PER_ADA * LKR_PER_ADA };
}
