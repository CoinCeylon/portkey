"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Check, ExternalLink, LoaderCircle } from "lucide-react";
import { NETWORK_FEE_ADA, randomHex } from "@/lib/data";
import { formatAda, formatLkr, toAda } from "@/lib/format";
import { useStore } from "@/lib/store";
import { Button, Modal, Price, cx } from "./ui";

export type CheckoutItem = {
  eventId: string;
  eventTitle: string;
  tierId: string;
  tierName: string;
  qty: number;
  unitLkr: number;
  listingId?: string;
  royaltyPct: number;
};

const STEPS = ["1. Checking pass", "2. Sign in wallet", "3. Confirming", "4. Confirmed"];
const STEP_HINT = [
  "Proving your pass privately — nothing about you is shared.",
  "Approve the transaction in your wallet.",
  "Waiting for Cardano Preprod to confirm.",
  "Your ticket is in Passes.",
];

export function CheckoutModal({ item, onClose }: { item: CheckoutItem | null; onClose: () => void }) {
  const { buy, wallet } = useStore();
  const router = useRouter();
  const [step, setStep] = useState<number>(-1); // -1 = receipt review
  const [txHash, setTxHash] = useState("");

  // Reset when a new item opens.
  useEffect(() => {
    if (item) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setStep(-1);
      setTxHash("");
    }
  }, [item]);

  // Advance the tracker.
  useEffect(() => {
    if (!item || step < 0 || step >= 3) return;
    const t = setTimeout(() => {
      const next = step + 1;
      if (next === 3) {
        const passes = buy({ eventId: item.eventId, tierId: item.tierId, qty: item.qty, listingId: item.listingId });
        setTxHash(passes[0]?.txHash ?? randomHex(64));
      }
      setStep(next);
    }, step === 1 ? 1400 : 1100);
    return () => clearTimeout(t);
  }, [step, item, buy]);

  if (!item) return null;

  const ticketLkr = item.unitLkr * item.qty;
  const totalAda = toAda(ticketLkr) + NETWORK_FEE_ADA;
  const inFlight = step >= 0 && step < 3;

  return (
    <Modal
      open={!!item}
      onClose={inFlight ? () => {} : onClose}
      title={step === 3 ? "You're in." : "Checkout"}
    >
      <div className="mb-4 flex flex-col gap-1">
        <p className="type-section">{item.eventTitle}</p>
        <p className="type-micro text-ink-secondary">
          {item.tierName} · {item.qty} {item.qty > 1 ? "tickets" : "ticket"}
          {item.listingId && " · Resale"}
        </p>
      </div>

      {step === -1 ? (
        <>
          <dl className="flex flex-col border-y border-subtle">
            <Row label={item.qty > 1 ? `Ticket × ${item.qty}` : "Ticket"}>
              <Price lkr={ticketLkr} />
            </Row>
            <Row label="Cardano network fee (~0.18 tADA)">
              <span className="type-data text-ink-primary">{formatAda(NETWORK_FEE_ADA)}</span>
            </Row>
            <Row label="Privacy check (Free · Sponsored)">
              <span className="type-data text-status-green">Free</span>
            </Row>
            {item.listingId && (
              <div className="type-micro -mt-1 pb-3 normal-case tracking-normal text-accent-amber">
                Includes {item.royaltyPct}% organizer royalty
              </div>
            )}
            <div className="flex items-baseline justify-between border-t border-subtle py-4">
              <dt className="type-section">Total</dt>
              <dd className="flex flex-col items-end">
                <span className="font-mono text-[18px] font-bold text-ink-primary">{formatAda(totalAda)}</span>
                <span className="type-micro normal-case tracking-normal text-ink-muted">
                  ≈ {formatLkr(totalAda * 200)} · settled in tADA
                </span>
              </dd>
            </div>
          </dl>
          <p className="type-body mt-4 text-[12px] text-ink-muted">
            Paying from <span className="type-data text-ink-secondary">{wallet ? `${wallet.short} · ${wallet.tag}` : "wallet"}</span> on Cardano Preprod.
          </p>
          <Button block className="mt-4" onClick={() => setStep(0)}>
            Confirm &amp; pay
          </Button>
        </>
      ) : (
        <>
          <ol className="flex flex-col gap-3 border-y border-subtle py-4">
            {STEPS.map((label, i) => {
              const done = i < step || step === 3;
              const current = i === step && step < 3;
              return (
                <li key={label} className="flex items-start gap-3">
                  <span
                    className={cx(
                      "mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-badge border",
                      done && "border-status-green bg-status-green text-ink-on-bright",
                      current && "border-accent-orange text-accent-orange",
                      !done && !current && "border-subtle text-ink-muted",
                    )}
                  >
                    {done ? <Check size={12} strokeWidth={3} /> : current ? <LoaderCircle size={12} className="animate-spin" /> : null}
                  </span>
                  <div className="flex flex-col">
                    <span className={cx("type-button", done || current ? "text-ink-primary" : "text-ink-muted")}>{label}</span>
                    {(current || (i === 3 && step === 3)) && (
                      <span className="type-body text-[12px] text-ink-secondary">{STEP_HINT[i]}</span>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>

          {step === 3 && (
            <div className="mt-4 flex flex-col gap-4">
              <a
                href={`https://preprod.cexplorer.io/tx/${txHash}`}
                target="_blank"
                rel="noreferrer"
                className="type-data flex items-center gap-2 text-accent-blue hover:underline"
              >
                View on Cexplorer <ExternalLink size={14} />
                <span className="truncate text-ink-muted">
                  {txHash.slice(0, 8)}…{txHash.slice(-6)}
                </span>
              </a>
              <Button
                block
                onClick={() => {
                  onClose();
                  router.push("/passes");
                }}
              >
                Open pass
              </Button>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-3">
      <dt className="type-body text-ink-secondary">{label}</dt>
      <dd className="text-right">{children}</dd>
    </div>
  );
}
