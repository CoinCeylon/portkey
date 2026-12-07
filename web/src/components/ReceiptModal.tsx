"use client";

import { ExternalLink } from "lucide-react";
import { NETWORK_FEE_ADA, type EventItem, type Pass } from "@/lib/data";
import { formatAda } from "@/lib/format";
import { Badge, Modal, Price } from "./ui";

export function ReceiptModal({
  pass,
  event,
  onClose,
}: {
  pass: Pass | null;
  event: EventItem | null;
  onClose: () => void;
}) {
  if (!pass || !event) return null;
  const faceLkr = event.tiers.find((t) => t.id === pass.tierId)?.priceLkr ?? 1200;

  return (
    <Modal open={!!pass} onClose={onClose} title="Receipt">
      <div className="flex flex-col gap-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="type-section">{event.title}</p>
            <p className="type-micro mt-1 text-ink-secondary">
              {event.dateLabel} · {pass.tierName}
            </p>
          </div>
          <Badge tone="neutral">#{pass.id}</Badge>
        </div>

        <dl className="flex flex-col border-y border-subtle">
          <div className="flex items-baseline justify-between py-3">
            <dt className="type-body text-ink-secondary">Ticket</dt>
            <dd>
              <Price lkr={faceLkr} />
            </dd>
          </div>
          <div className="flex items-baseline justify-between py-3">
            <dt className="type-body text-ink-secondary">Cardano network fee (~0.18 tADA)</dt>
            <dd className="type-data text-ink-primary">{formatAda(NETWORK_FEE_ADA)}</dd>
          </div>
          <div className="flex items-baseline justify-between py-3">
            <dt className="type-body text-ink-secondary">Privacy check (Free · Sponsored)</dt>
            <dd className="type-data text-status-green">Free</dd>
          </div>
          <div className="flex items-baseline justify-between border-t border-subtle py-3">
            <dt className="type-body text-ink-secondary">Status</dt>
            <dd className="type-data text-ink-primary">Redeemed {pass.redeemedAt ?? "—"}</dd>
          </div>
        </dl>

        <a
          href={`https://preprod.cexplorer.io/tx/${pass.txHash}`}
          target="_blank"
          rel="noreferrer"
          className="type-data flex items-center gap-2 text-accent-blue hover:underline"
        >
          View tx <ExternalLink size={14} />
          <span className="truncate text-ink-muted">
            {pass.txHash.slice(0, 10)}…{pass.txHash.slice(-6)}
          </span>
        </a>
      </div>
    </Modal>
  );
}
