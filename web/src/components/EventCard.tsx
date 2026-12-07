"use client";

import Image from "next/image";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { minPriceLkr, type EventItem } from "@/lib/data";
import { Badge, MicroLabel, Price } from "./ui";

export function EventCard({ event, index }: { event: EventItem; index: number }) {
  const resaleOpen = event.resale.length > 0;
  const soldOut = event.tiers.every((t) => t.sold >= t.supply);
  return (
    <Link
      href={`/events/${event.id}`}
      className="group flex flex-col overflow-hidden rounded-control border border-subtle bg-surface transition-colors hover:border-strong"
    >
      <div className="relative aspect-[4/3] w-full overflow-hidden rounded-none">
        <Image
          src={event.poster}
          alt=""
          fill
          sizes="(min-width: 768px) 360px, 100vw"
          className="object-cover transition-transform duration-500 group-hover:scale-[1.02]"
        />
        <div className="absolute left-2 top-2 flex gap-1">
          {resaleOpen && <Badge tone="amber">Resale open</Badge>}
          {soldOut && <Badge tone="red">Sold out</Badge>}
        </div>
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-[linear-gradient(to_top,#060B18_0%,transparent_65%)]"
        />
        <span className="type-micro absolute bottom-2 right-3 text-ink-primary">
          {String(index + 1).padStart(2, "0")}
        </span>
      </div>
      <div className="flex flex-1 flex-col p-4">
        <MicroLabel className="text-ink-secondary">{event.dateLabel}</MicroLabel>
        <h3 className="type-card-title mt-4">{event.title}</h3>
        <p className="type-body mt-2 text-[13px] text-ink-secondary">{event.venue}</p>
        <div className="min-h-6 flex-1" />
        <div className="flex items-end justify-between border-t border-subtle pt-3">
          <div className="flex flex-col gap-1">
            <MicroLabel className="text-[10px]">From</MicroLabel>
            <Price lkr={minPriceLkr(event)} primaryClassName="text-[14px] font-bold" />
          </div>
          <span
            aria-hidden
            className="flex h-7 w-7 items-center justify-center rounded-full border border-strong text-ink-primary transition-colors group-hover:border-accent-orange group-hover:bg-accent-orange group-hover:text-ink-on-bright"
          >
            <ArrowRight size={14} />
          </span>
        </div>
      </div>
    </Link>
  );
}
