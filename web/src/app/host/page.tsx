"use client";

import Link from "next/link";
import { ChevronDown, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { CreateEventDrawer } from "@/components/CreateEventDrawer";
import { Badge, Button, EmptyState, MicroLabel, Price, cx } from "@/components/ui";
import { useStore } from "@/lib/store";

export default function HostPage() {
  const { role, events } = useStore();
  const [scope, setScope] = useState<string>("kelaniya-night-26");
  const [drawerOpen, setDrawerOpen] = useState(false);

  const scopedEvents = useMemo(
    () => (scope === "all" ? events : events.filter((e) => e.id === scope)),
    [events, scope],
  );

  const kpis = useMemo(() => {
    const sold = scopedEvents.reduce((sum, e) => sum + e.tiers.reduce((s, t) => s + t.sold, 0), 0);
    const supply = scopedEvents.reduce((sum, e) => sum + e.tiers.reduce((s, t) => s + t.supply, 0), 0);
    const revenueLkr = scopedEvents.reduce(
      (sum, e) => sum + e.tiers.reduce((s, t) => s + t.sold * t.priceLkr, 0),
      0,
    );
    const checkedIn = scopedEvents.reduce((sum, e) => sum + e.checkedIn, 0);
    // Organizer royalties across active secondary markets (Rs. 4,250 / 21.25 tADA at seed).
    const royaltiesLkr = events.reduce((sum, e) => sum + e.royaltiesLkr, 0);
    return { sold, supply, revenueLkr, checkedIn, royaltiesLkr };
  }, [scopedEvents, events]);

  if (role !== "host") {
    return (
      <div className="mx-auto w-full max-w-[1168px] px-4 py-12 md:px-6">
        <div className="max-w-[480px]">
          <EmptyState
            title="Host access required"
            body="Switch to the Host demo role to manage events, monitor primary sales, and inspect resale royalties."
            action={
              <Link
                href="/login?role=host&next=/host"
                className="type-button inline-flex h-10 items-center justify-center rounded-control bg-accent-orange px-4 text-ink-on-bright hover:bg-accent-orange-hover"
              >
                Sign in as Event Organizer
              </Link>
            }
          />
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-[1168px] px-4 pb-16 pt-8 md:px-6 md:pt-12">
      {/* Header */}
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="type-micro text-accent-orange">Organizer</p>
          <h1 className="type-display mt-1">Host</h1>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <select
              aria-label="Event KPI scope"
              value={scope}
              onChange={(e) => setScope(e.target.value)}
              className="type-button h-10 appearance-none rounded-control border border-subtle bg-surface pl-3 pr-9 text-ink-primary focus:border-strong focus:outline-none"
            >
              {events.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.shortTitle}
                </option>
              ))}
              <option value="all">All events</option>
            </select>
            <ChevronDown size={14} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-ink-muted" />
          </div>
          <Button onClick={() => setDrawerOpen(true)}>
            <Plus size={16} />
            Create event
          </Button>
        </div>
      </div>

      {/* 4 KPI cards */}
      <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="flex flex-col justify-between gap-3 rounded-control border border-subtle bg-surface p-5">
          <MicroLabel>Tickets Sold</MicroLabel>
          <p className="font-mono text-[24px] font-bold leading-[28px] tabular-nums text-ink-primary">
            {kpis.sold} <span className="text-[15px] font-medium text-ink-muted">/ {kpis.supply}</span>
          </p>
        </div>

        <div className="flex flex-col justify-between gap-3 rounded-control border border-subtle bg-surface p-5">
          <MicroLabel>Primary Revenue</MicroLabel>
          <Price lkr={kpis.revenueLkr} stacked primaryClassName="text-[24px] leading-[28px] font-bold" />
        </div>

        <div className="flex flex-col justify-between gap-3 rounded-control border border-accent-amber bg-surface p-5">
          <MicroLabel className="text-accent-amber">Resale Royalties</MicroLabel>
          <Price
            lkr={kpis.royaltiesLkr}
            stacked
            primaryClassName="text-[24px] leading-[28px] font-bold text-accent-amber"
          />
        </div>

        <div className="flex flex-col justify-between gap-3 rounded-control border border-subtle bg-surface p-5">
          <MicroLabel>Checked In</MicroLabel>
          <p className="font-mono text-[24px] font-bold leading-[28px] tabular-nums text-ink-primary">
            {kpis.checkedIn} <span className="text-[15px] font-medium text-ink-muted">/ {kpis.sold}</span>
          </p>
        </div>
      </div>

      {/* Active Events table */}
      <section className="mt-8 rounded-control border border-subtle bg-surface">
        <div className="flex items-center justify-between border-b border-subtle px-5 py-4">
          <h2 className="type-section">Active Events</h2>
          <span className="type-micro text-ink-muted">{events.length} total</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse text-left">
            <thead>
              <tr className="border-b border-subtle text-ink-muted">
                <th className="type-micro px-5 py-3">Event</th>
                <th className="type-micro px-5 py-3">Sold</th>
                <th className="type-micro px-5 py-3">Resale Cap</th>
                <th className="type-micro px-5 py-3">Royalties Earned</th>
                <th className="type-micro px-5 py-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-subtle">
              {events.map((e) => {
                const sold = e.tiers.reduce((s, t) => s + t.sold, 0);
                const supply = e.tiers.reduce((s, t) => s + t.supply, 0);
                const soldOut = supply > 0 && sold >= supply;
                const hasResale = e.resale.length > 0;
                const selectedRow = scope === e.id;
                return (
                  <tr
                    key={e.id}
                    className={cx("transition-colors hover:bg-elevated", selectedRow && "bg-elevated")}
                  >
                    <td className="px-5 py-4">
                      <p className="type-section text-[14px] text-ink-primary">{e.title}</p>
                      <p className="type-micro mt-0.5 text-ink-muted">{e.dateLabel}</p>
                    </td>
                    <td className="type-data px-5 py-4 text-ink-primary">
                      {sold} <span className="text-ink-muted">/ {supply}</span>
                    </td>
                    <td className="type-data px-5 py-4 text-ink-secondary">{e.rules.capPct}%</td>
                    <td className="px-5 py-4">
                      <Price lkr={e.royaltiesLkr} stacked />
                    </td>
                    <td className="px-5 py-4">
                      {soldOut ? (
                        <Badge tone="red">Sold out</Badge>
                      ) : hasResale ? (
                        <Badge tone="amber">Resale open</Badge>
                      ) : (
                        <Badge tone="green">On sale</Badge>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <CreateEventDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)} />
    </div>
  );
}
