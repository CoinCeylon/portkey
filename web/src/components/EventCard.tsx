"use client";

import Image from "next/image";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { minPriceLkr, type EventItem } from "@/lib/data";
import { Badge, Price } from "./ui";

export function EventCard({ event }: { event: EventItem }) {
  const resaleOpen = event.resale.length > 0;
  const soldOut = event.tiers.every((t) => t.sold >= t.supply);
  const hasStudent = event.tiers.some((t) => t.studentOnly);

  return (
    <Link
      href={`/events/${event.id}`}
      className="group flex flex-col overflow-hidden rounded-control border border-subtle bg-surface transition-colors hover:border-strong"
    >
      <div className="relative aspect-[16/10] w-full overflow-hidden rounded-none sm:aspect-[4/3]">
        <Image
          src={event.poster}
          alt=""
          fill
          sizes="(min-width: 1024px) 360px, (min-width: 640px) 50vw, 100vw"
          className="object-cover transition-transform duration-500 group-hover:scale-[1.02]"
        />
        <div className="absolute left-2.5 top-2.5 flex flex-wrap gap-1.5">
          {event.visibility === "draft" && <Badge tone="neutral">Draft</Badge>}
          {resaleOpen && <Badge tone="amber">Resale open</Badge>}
          {hasStudent && !soldOut && (
            <Badge tone="neutral" className="border-strong bg-surface text-ink-primary">
              Student tier
            </Badge>
          )}
          {soldOut && <Badge tone="red">Sold out</Badge>}
        </div>
      </div>

      <div className="flex flex-1 flex-col p-4">
        <p className="type-mono-micro uppercase text-ink-secondary">{event.dateLabel}</p>
        <h3 className="type-card-title mt-2 line-clamp-2">{event.title}</h3>
        <p className="type-body mt-1.5 text-[13px] text-ink-secondary">{event.venue}</p>
        <p className="type-body mt-1 text-[12px] text-ink-muted">by {event.creatorName}</p>

        <div className="min-h-5 flex-1" />
        <div className="flex items-end justify-between border-t border-subtle pt-3">
          <div className="flex flex-col gap-0.5">
            <span className="type-micro text-ink-muted">From</span>
            <Price lkr={minPriceLkr(event)} primaryClassName="text-[14px] font-bold" />
          </div>
          <span
            aria-hidden
            className="flex h-8 w-8 items-center justify-center rounded-full border border-strong text-ink-primary transition-colors group-hover:border-accent-orange group-hover:bg-accent-orange group-hover:text-ink-on-bright"
          >
            <ArrowRight size={14} />
          </span>
        </div>
      </div>
    </Link>
  );
}
