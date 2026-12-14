"use client";

import Image from "next/image";
import { QrCode } from "lucide-react";
import type { EventItem, Pass } from "@/lib/data";
import { Badge, Button, MicroLabel, Price } from "./ui";

export function TicketStub({
  pass,
  event,
  onShowQr,
  onResell,
  onKeep,
  onViewReceipt,
}: {
  pass: Pass;
  event: EventItem;
  onShowQr: () => void;
  onResell: () => void;
  onKeep: () => void;
  onViewReceipt: () => void;
}) {
  const tier = event.tiers.find((t) => t.id === pass.tierId);
  const faceLkr = tier?.priceLkr ?? 0;

  return (
    <article className="relative flex min-w-0 flex-col rounded-control border border-subtle bg-surface text-ink-primary [overflow-wrap:anywhere]">
      {/* Top metadata section */}
      <div className="flex gap-4 p-4 md:p-5">
        <div className="relative h-20 w-20 shrink-0 overflow-hidden rounded-none border border-subtle sm:h-24 sm:w-28">
          <Image src={event.poster} alt="" fill sizes="112px" className="object-cover" />
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center justify-between gap-2">
            <MicroLabel className="truncate text-ink-secondary">{event.dateLabel}</MicroLabel>
            <span className="type-mono-micro shrink-0 text-ink-muted">#{pass.id}</span>
          </div>
          <h2 className="type-card-title mt-1 line-clamp-2">{event.title}</h2>
          <p className="type-body mt-1 line-clamp-1 text-[13px] text-ink-secondary">{event.venue}</p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Badge tone={tier?.studentOnly ? "amber" : "neutral"}>{pass.tierName}</Badge>
            {pass.status === "active" && <Badge tone="green">Active</Badge>}
            {pass.status === "listed" && <Badge tone="amber">Listed</Badge>}
            {pass.status === "past" && <Badge tone="neutral">Redeemed</Badge>}
          </div>
        </div>
      </div>

      {/* 1px dashed tear-line with 10px semicircular side notches */}
      <div className="relative flex items-center" aria-hidden>
        <span className="absolute -left-px top-1/2 h-5 w-2.5 -translate-y-1/2 rounded-r-full border border-l-0 border-subtle bg-canvas" />
        <div className="w-full border-t border-dashed border-tearline" />
        <span className="absolute -right-px top-1/2 h-5 w-2.5 -translate-y-1/2 rounded-l-full border border-r-0 border-subtle bg-canvas" />
      </div>

      {/* Bottom action strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-4 md:px-5">
        {pass.status === "active" && (
          <>
            <span className="type-mono-micro uppercase text-ink-secondary">Entry QR available during admission</span>
            <div className="flex w-full items-center gap-2 sm:w-auto">
              {!pass.chainTicket?.extra.studentOnly && (
                <Button variant="outline" className="flex-1 sm:flex-initial" onClick={onResell}>
                  Resell
                </Button>
              )}
              <Button className="flex-1 sm:flex-initial" onClick={onShowQr}>
                <QrCode size={16} />
                Show QR
              </Button>
            </div>
          </>
        )}

        {pass.status === "listed" && (
          <>
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="type-body text-ink-secondary">Listed at</span>
              <Price lkr={pass.listedPriceLkr ?? faceLkr} primaryClassName="font-bold" />
            </div>
            <Button variant="outline" className="w-full sm:w-auto" onClick={onKeep}>
              Keep ticket
            </Button>
            <p className="type-body w-full text-[13px] text-ink-secondary">
              Entry QR unavailable while listed. To attend, choose Keep ticket and confirm the cancellation in your wallet.
            </p>
          </>
        )}

        {pass.status === "past" && (
          <>
            <span className="type-data text-ink-muted">Redeemed {pass.redeemedAt ?? "—"}</span>
            <button onClick={onViewReceipt} className="type-button text-accent-blue hover:underline">
              View receipt
            </button>
          </>
        )}
      </div>
    </article>
  );
}
