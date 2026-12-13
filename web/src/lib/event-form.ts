import type { Tier } from "./data";

export type TierDraft = {
  id?: string;
  name: string;
  priceAda: string;
  supply: string;
  studentOnly: boolean;
};

// Keep prices and percentage values in their exact integer units at the API boundary.
export function toUnits(value: string, decimals: number): number {
  if (!/^(?:\d+|\d*\.\d+)$/.test(value)) return NaN;
  const [whole, fraction = ""] = value.split(".");
  if (fraction.length > decimals) return NaN;
  const units = Number(whole + fraction.padEnd(decimals, "0"));
  return Number.isSafeInteger(units) ? units : NaN;
}

export function tierDraft(tier: Tier): TierDraft {
  const price = String(tier.priceLovelace ?? 0).padStart(7, "0");
  return {
    id: tier.id,
    name: tier.name,
    priceAda: (price.slice(0, -6) + "." + price.slice(-6)).replace(/\.?0+$/, ""),
    supply: String(tier.supply),
    studentOnly: Boolean(tier.studentOnly),
  };
}

export function tierFields({ id, name, priceAda, supply, studentOnly }: TierDraft) {
  return { ...(id ? { id } : {}), name: name.trim(), priceLovelace: toUnits(priceAda, 6), supply: Number(supply), studentOnly };
}

// datetime-local has no time zone. Show and interpret wall time in the event's zone.
export function eventTime(iso: string | undefined, timeZone: string): string {
  if (!iso) return "";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const value = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${value.year}-${value.month}-${value.day}T${value.hour}:${value.minute}`;
}

export function eventInstant(local: string, timeZone: string, original?: string): string | null {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(local)) return null;
  // Unchanged fields keep the original seconds and offset, even during a DST overlap.
  if (original && eventTime(original, timeZone) === local) return original;
  const wall = Date.parse(local + "Z");
  if (!Number.isFinite(wall)) return null;
  let instant = wall;
  for (let i = 0; i < 3; i++) {
    const iso = new Date(instant).toISOString();
    const rendered = eventTime(iso, timeZone);
    if (rendered === local) return iso;
    instant += wall - Date.parse(rendered + "Z");
  }
  return null; // Nonexistent wall time, e.g. a spring-forward gap.
}
