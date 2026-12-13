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

export type CalendarDayCell = {
  dateKey: string; // YYYY-MM-DD
  day: number;
  inCurrentMonth: boolean;
};

export function parseLocalDateTime(value: string): { dateKey: string; hour: string; minute: string } | null {
  const m = /^(\d{4}-\d\d-\d\d)T(\d\d):(\d\d)$/.exec(value);
  if (!m) return null;
  return { dateKey: m[1]!, hour: m[2]!, minute: m[3]! };
}

export function addHoursLocal(localDateTime: string, hoursToAdd: number): string {
  const parsed = parseLocalDateTime(localDateTime);
  if (!parsed) return "";
  const baseMs = Date.parse(`${parsed.dateKey}T${parsed.hour}:${parsed.minute}:00Z`);
  if (!Number.isFinite(baseMs)) return "";
  const shifted = new Date(baseMs + hoursToAdd * 3_600_000);
  return shifted.toISOString().slice(0, 16);
}

const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const DAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export function formatDisplayDateTime(value: string): string {
  const parsed = parseLocalDateTime(value);
  if (!parsed) return "";
  const [yStr, mStr, dStr] = parsed.dateKey.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  const utc = new Date(Date.UTC(y, m - 1, d));
  if (utc.getUTCFullYear() !== y || utc.getUTCMonth() !== m - 1 || utc.getUTCDate() !== d) return value;
  const weekday = DAYS_SHORT[utc.getUTCDay()]!;
  const monthLabel = MONTHS_SHORT[m - 1]!;
  return `${weekday}, ${String(d).padStart(2, "0")} ${monthLabel} ${y} · ${parsed.hour}:${parsed.minute}`;
}

export function buildCalendarDays(year: number, monthZeroBased: number): CalendarDayCell[] {
  const firstDayUtc = new Date(Date.UTC(year, monthZeroBased, 1));
  // Monday = 0 ... Sunday = 6
  const startOffset = (firstDayUtc.getUTCDay() + 6) % 7;
  const daysInMonth = new Date(Date.UTC(year, monthZeroBased + 1, 0)).getUTCDate();
  const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7;
  const cells: CalendarDayCell[] = [];

  for (let idx = 0; idx < totalCells; idx++) {
    const dt = new Date(Date.UTC(year, monthZeroBased, idx - startOffset + 1));
    const yy = dt.getUTCFullYear();
    const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(dt.getUTCDate()).padStart(2, "0");
    cells.push({
      dateKey: `${yy}-${mm}-${dd}`,
      day: dt.getUTCDate(),
      inCurrentMonth: dt.getUTCMonth() === monthZeroBased && dt.getUTCFullYear() === year,
    });
  }
  return cells;
}
