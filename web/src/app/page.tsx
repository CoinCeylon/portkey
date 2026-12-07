"use client";

import { useMemo, useState } from "react";
import { EventCard } from "@/components/EventCard";
import { cx } from "@/components/ui";
import { useStore } from "@/lib/store";

const FILTERS = ["All", "Campus", "Concerts", "Colombo", "Resale open"] as const;
type Filter = (typeof FILTERS)[number];

export default function EventsPage() {
  const { events } = useStore();
  const [filter, setFilter] = useState<Filter>("All");

  const visible = useMemo(
    () =>
      events.filter((e) => {
        switch (filter) {
          case "Campus":
          case "Concerts":
            return e.category === filter;
          case "Colombo":
            return e.city === "Colombo";
          case "Resale open":
            return e.resale.length > 0;
          default:
            return true;
        }
      }),
    [events, filter],
  );

  return (
    <div className="mx-auto w-full max-w-[1168px] px-4 md:px-6">
      {/* Hero */}
      <section className="grid gap-6 border-b border-subtle pb-10 pt-12 md:grid-cols-2 md:items-end md:pb-12 md:pt-20">
        <div>
          <p className="type-micro text-ink-secondary">Curated in Sri Lanka</p>
          <h1
            className="mt-4 font-display text-[48px] font-bold leading-[0.95] tracking-[-0.035em] md:text-[64px]"
            style={{ fontVariationSettings: '"SOFT" 0, "opsz" 144' }}
          >
            Make a night
            <br />
            <em className="font-semibold text-accent-orange">of it.</em>
          </h1>
        </div>
        <p className="type-body max-w-[340px] text-ink-secondary md:justify-self-end md:pb-2">
          Tickets for the campus nights and live rooms worth showing up for. Fair resale, no inflated prices.
        </p>
      </section>

      {/* Upcoming */}
      <section className="pb-16 pt-6">
        <div className="mb-6 flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <div>
            <p className="type-micro text-accent-orange">{String(visible.length).padStart(2, "0")} events</p>
            <h2
              className="mt-2 font-display text-[28px] font-semibold leading-[32px] tracking-[-0.02em]"
              style={{ fontVariationSettings: '"SOFT" 0, "opsz" 72' }}
            >
              Upcoming
            </h2>
          </div>
          <div className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4 pb-1 md:mx-0 md:px-0 md:pb-0">
            {FILTERS.map((f) => (
              <button
                key={f}
                onClick={() => setFilter(f)}
                aria-pressed={filter === f}
                className={cx(
                  "type-button h-8 shrink-0 rounded-control border px-3 text-[12px] font-medium transition-colors",
                  filter === f
                    ? "border-strong bg-elevated text-ink-primary"
                    : "border-subtle text-ink-secondary hover:border-strong hover:text-ink-primary",
                )}
              >
                {f}
              </button>
            ))}
          </div>
        </div>

        {visible.length === 0 ? (
          <div className="rounded-control border border-subtle bg-surface p-8">
            <p className="type-section">Nothing here yet.</p>
            <p className="type-body mt-1 text-ink-secondary">Try another filter.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {visible.map((e) => (
              <EventCard key={e.id} event={e} index={events.indexOf(e)} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
