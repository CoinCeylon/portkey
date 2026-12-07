import { LKR_PER_ADA } from "./data";

export type Currency = "LKR" | "ADA";

const lkrFmt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

export function toAda(lkr: number) {
  return lkr / LKR_PER_ADA;
}

export function formatLkr(lkr: number) {
  return `Rs. ${lkrFmt.format(Math.round(lkr))}`;
}

/** 7.5 → "7.5", 6 → "6.0", 7.875 → "7.88", 1510 → "1,510" */
export function formatAdaNumber(ada: number) {
  const rounded = Math.round(ada * 100) / 100;
  if (Number.isInteger(rounded) && rounded >= 100) {
    return new Intl.NumberFormat("en-US").format(rounded);
  }
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 2,
  }).format(rounded);
}

export function formatAda(ada: number) {
  return `${formatAdaNumber(ada)} tADA`;
}

export function formatPrice(lkr: number, currency: Currency) {
  return currency === "LKR" ? formatLkr(lkr) : formatAda(toAda(lkr));
}

/** The alternate unit, shown muted next to the primary price. */
export function formatAlt(lkr: number, currency: Currency) {
  return currency === "LKR" ? formatAda(toAda(lkr)) : formatLkr(lkr);
}
