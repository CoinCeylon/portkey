"use client";

import { useEffect, useState } from "react";
import { LKR_PER_ADA, maxResaleLkr, type EventItem, type Pass } from "@/lib/data";
import { formatPrice, toAda } from "@/lib/format";
import { useStore } from "@/lib/store";
import { Button, Modal, Price, cx } from "./ui";

export function ResellModal({
  pass,
  event,
  onClose,
  onListed,
}: {
  pass: Pass | null;
  event: EventItem | null;
  onClose: () => void;
  onListed: () => void;
}) {
  const { currency, listPass } = useStore();

  const faceLkr = event?.tiers.find((t) => t.id === pass?.tierId)?.priceLkr ?? 1500;
  const capPct = event?.rules.capPct ?? 105;
  const royaltyPct = event?.rules.royaltyPct ?? 5;
  const minLkr = Math.round(faceLkr * 0.5);
  const maxLkr = maxResaleLkr(faceLkr, capPct);

  const [priceLkr, setPriceLkr] = useState(faceLkr);
  const [inputText, setInputText] = useState(String(faceLkr));
  const [clampedWarn, setClampedWarn] = useState(false);

  // Sync slider & input whenever modal opens for a pass or currency changes.
  useEffect(() => {
    if (!pass || !event) return;
    const initial = Math.min(faceLkr, maxLkr);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPriceLkr(initial);
    setInputText(currency === "LKR" ? String(initial) : String(Math.round(toAda(initial) * 100) / 100));
    setClampedWarn(false);
  }, [pass, event, faceLkr, maxLkr, currency]);

  if (!pass || !event) return null;

  const royaltyLkr = Math.round((priceLkr * royaltyPct) / 100);
  const netLkr = priceLkr - royaltyLkr;

  const updateFromSlider = (val: number) => {
    const clamped = Math.max(minLkr, Math.min(maxLkr, val));
    setPriceLkr(clamped);
    setInputText(currency === "LKR" ? String(clamped) : String(Math.round(toAda(clamped) * 100) / 100));
    setClampedWarn(false);
  };

  const handleNumericChange = (raw: string) => {
    setInputText(raw);
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || raw.trim() === "") return;
    const rawLkr = currency === "LKR" ? Math.round(parsed) : Math.round(parsed * LKR_PER_ADA);
    if (rawLkr > maxLkr) {
      setPriceLkr(maxLkr);
      setClampedWarn(true);
    } else if (rawLkr < minLkr) {
      setPriceLkr(minLkr);
      setClampedWarn(false);
    } else {
      setPriceLkr(rawLkr);
      setClampedWarn(false);
    }
  };

  const handleBlur = () => {
    const clamped = Math.max(minLkr, Math.min(maxLkr, priceLkr));
    setPriceLkr(clamped);
    setInputText(currency === "LKR" ? String(clamped) : String(Math.round(toAda(clamped) * 100) / 100));
  };

  const submit = () => {
    listPass(pass.id, priceLkr);
    onListed();
    onClose();
  };

  return (
    <Modal open={!!pass} onClose={onClose} title="Set selling price">
      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-1">
          <p className="type-section">{event.title}</p>
          <p className="type-micro text-ink-secondary">
            {pass.tierName} · #{pass.id}
          </p>
        </div>

        {/* Price input + slider */}
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="resell-price" className="type-body font-medium text-ink-primary">
              Selling price ({currency === "LKR" ? "LKR" : "tADA"})
            </label>
            <span className="type-data text-[12px] text-accent-amber">
              Max {formatPrice(maxLkr, currency)} ({capPct}% cap)
            </span>
          </div>

          <div className="flex items-center gap-3">
            <div className="relative flex-1">
              <span className="type-data pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-muted">
                {currency === "LKR" ? "Rs." : "tADA"}
              </span>
              <input
                id="resell-price"
                type="number"
                inputMode="decimal"
                step={currency === "LKR" ? 25 : 0.25}
                value={inputText}
                onChange={(e) => handleNumericChange(e.target.value)}
                onBlur={handleBlur}
                className={cx(
                  "type-data h-11 w-full rounded-control border bg-canvas pr-3 text-right text-[16px] font-bold text-ink-primary focus:border-strong focus:outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none",
                  currency === "LKR" ? "pl-11" : "pl-14",
                  clampedWarn ? "border-accent-amber" : "border-subtle",
                )}
              />
            </div>
          </div>

          <input
            aria-label="Selling price slider"
            type="range"
            min={minLkr}
            max={maxLkr}
            step={25}
            value={priceLkr}
            onChange={(e) => updateFromSlider(Number(e.target.value))}
            className="pk-range w-full"
          />

          <div className="type-micro flex justify-between normal-case tracking-normal text-ink-muted">
            <span>Min {formatPrice(minLkr, currency)} (50%)</span>
            <span>Face {formatPrice(faceLkr, currency)}</span>
            <span>Cap {formatPrice(maxLkr, currency)}</span>
          </div>

          {clampedWarn && (
            <p className="type-data text-[12px] text-accent-amber">
              Price clamped to {formatPrice(maxLkr, currency)} ({capPct}% cap).
            </p>
          )}
        </div>

        {/* Live payout breakdown */}
        <dl className="flex flex-col gap-3 rounded-control border border-subtle bg-surface p-4">
          <div className="flex items-baseline justify-between gap-4">
            <dt className="type-body text-ink-secondary">Listing price</dt>
            <dd>
              <Price lkr={priceLkr} />
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-4">
            <dt className="type-body text-ink-secondary">Organizer royalty ({royaltyPct}%)</dt>
            <dd className="type-data text-accent-amber">- {formatPrice(royaltyLkr, currency)}</dd>
          </div>
          <div className="flex items-baseline justify-between gap-4 border-t border-subtle pt-3">
            <dt className="type-section text-[14px]">You receive</dt>
            <dd>
              <Price lkr={netLkr} primaryClassName="text-[16px] font-bold text-ink-primary" />
            </dd>
          </div>
        </dl>

        <p className="type-body text-[13px] text-ink-secondary">Your old QR stops working once sold.</p>

        <Button block onClick={submit}>
          List for resale
        </Button>
      </div>
    </Modal>
  );
}
