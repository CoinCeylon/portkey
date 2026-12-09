"use client";

import Link from "next/link";
import { ChevronDown, Plus, ScanLine, Settings, Users } from "lucide-react";
import { useMemo, useState } from "react";
import { CreateEventDrawer } from "@/components/CreateEventDrawer";
import { Badge, Button, EmptyState, MicroLabel, Price, cx } from "@/components/ui";
import { useStore } from "@/lib/store";

export default function HostPage() {
  const { session, events, canManageEvent, hydrated } = useStore();
  const [scope, setScope] = useState<string>("all");
  const [drawerOpen, setDrawerOpen] = useState(false);

  const myEvents = useMemo(() => events.filter((e) => canManageEvent(e)), [events, canManageEvent]);
  const otherEvents = useMemo(() => events.filter((e) => !canManageEvent(e)), [events, canManageEvent]);

  const activeScope = scope !== "all" && myEvents.some((e) => e.id === scope) ? scope : "all";

  const scopedEvents = useMemo(
    () => (activeScope === "all" ? myEvents : myEvents.filter((e) => e.id === activeScope)),
    [myEvents, activeScope],
  );

  const kpis = useMemo(() => {
    const sold = scopedEvents.reduce((sum, e) => sum + e.tiers.reduce((s, t) => s + t.sold, 0), 0);
    const supply = scopedEvents.reduce((sum, e) => sum + e.tiers.reduce((s, t) => s + t.supply, 0), 0);
    const revenueLkr = scopedEvents.reduce(
      (sum, e) => sum + e.tiers.reduce((s, t) => s + t.sold * t.priceLkr, 0),
      0,
    );
    const checkedIn = scopedEvents.reduce((sum, e) => sum + e.checkedIn, 0);
    const royaltiesLkr = scopedEvents.reduce((sum, e) => sum + e.royaltiesLkr, 0);
    return { sold, supply, revenueLkr, checkedIn, royaltiesLkr };
  }, [scopedEvents]);

  if (!hydrated) {
    return (
      <div className="mx-auto w-full max-w-[1168px] px-4 py-10 md:px-6">
        <div className="h-10 w-48 rounded-control bg-surface" />
      </div>
    );
  }

  if (session?.role !== "host") {
    return (
      <div className="mx-auto w-full max-w-[1168px] px-4 py-12 md:px-6">
        <div className="max-w-[480px]">
          <EmptyState
            title="Organizer sign in required"
            body="Sign in as an Event Organizer to create events, monitor sales, and manage gate scanner permissions."
            action={
              <Link
                href="/login?role=host&next=/host"
                className="type-button inline-flex h-11 items-center justify-center rounded-control bg-accent-orange px-4 text-ink-on-bright hover:bg-accent-orange-hover md:h-10"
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
    <div className="mx-auto w-full max-w-[1168px] px-4 pb-16 pt-6 md:px-6 md:pt-10">
      {/* Header */}
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="type-display">My Events</h1>
          <p className="type-body mt-1 text-ink-secondary">
            Signed in as <span className="font-medium text-ink-primary">{session.name}</span> ·{" "}
            <span className="type-data text-ink-muted">{session.email}</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {myEvents.length > 0 && (
            <div className="relative flex-1 sm:flex-initial">
              <select
                aria-label="Filter KPIs by event"
                value={activeScope}
                onChange={(e) => setScope(e.target.value)}
                className="type-button h-11 w-full appearance-none rounded-control border border-subtle bg-surface pl-3 pr-9 text-ink-primary focus:border-strong focus:outline-none md:h-10"
              >
                <option value="all">All my events ({myEvents.length})</option>
                {myEvents.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.shortTitle}
                  </option>
                ))}
              </select>
              <ChevronDown size={14} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-ink-muted" />
            </div>
          )}
          <Button onClick={() => setDrawerOpen(true)} className="flex-1 sm:flex-initial">
            <Plus size={16} />
            Create event
          </Button>
        </div>
      </div>

      {/* 4 KPI cards */}
      <div className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="flex flex-col justify-between gap-2 rounded-control border border-subtle bg-surface p-4 sm:p-5">
          <MicroLabel>Tickets Sold</MicroLabel>
          <p className="font-mono text-[22px] font-bold leading-[26px] tabular-nums text-ink-primary sm:text-[24px]">
            {kpis.sold} <span className="text-[14px] font-medium text-ink-muted">/ {kpis.supply}</span>
          </p>
        </div>

        <div className="flex flex-col justify-between gap-2 rounded-control border border-subtle bg-surface p-4 sm:p-5">
          <MicroLabel>Primary Revenue</MicroLabel>
          <Price lkr={kpis.revenueLkr} stacked primaryClassName="text-[20px] sm:text-[24px] leading-[26px] font-bold" />
        </div>

        <div className="flex flex-col justify-between gap-2 rounded-control border border-accent-amber bg-surface p-4 sm:p-5">
          <MicroLabel className="text-accent-amber">Resale Royalties</MicroLabel>
          <Price
            lkr={kpis.royaltiesLkr}
            stacked
            primaryClassName="text-[20px] sm:text-[24px] leading-[26px] font-bold text-accent-amber"
          />
        </div>

        <div className="flex flex-col justify-between gap-2 rounded-control border border-subtle bg-surface p-4 sm:p-5">
          <MicroLabel>Checked In</MicroLabel>
          <p className="font-mono text-[22px] font-bold leading-[26px] tabular-nums text-ink-primary sm:text-[24px]">
            {kpis.checkedIn} <span className="text-[14px] font-medium text-ink-muted">/ {kpis.sold}</span>
          </p>
        </div>
      </div>

      {/* Owned Events */}
      <section className="mt-8">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="type-section">Events you manage</h2>
          <span className="type-data text-ink-muted">{myEvents.length} owned</span>
        </div>

        {myEvents.length === 0 ? (
          <EmptyState
            title="No events created yet"
            body="Create your first event to start selling tickets and assigning gate scanners."
            action={<Button onClick={() => setDrawerOpen(true)}>Create event</Button>}
          />
        ) : (
          <>
            {/* Mobile cards */}
            <div className="flex flex-col gap-3 md:hidden">
              {myEvents.map((e) => {
                const sold = e.tiers.reduce((s, t) => s + t.sold, 0);
                const supply = e.tiers.reduce((s, t) => s + t.supply, 0);
                return (
                  <article key={e.id} className="flex flex-col gap-4 rounded-control border border-subtle bg-surface p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="type-mono-micro uppercase text-ink-muted">{e.dateLabel}</p>
                        <h3 className="type-card-title mt-1">{e.title}</h3>
                        <p className="type-body mt-0.5 text-[13px] text-ink-secondary">{e.venue}</p>
                      </div>
                      <Badge tone="green">Creator</Badge>
                    </div>

                    <div className="grid grid-cols-3 gap-2 border-y border-subtle py-3">
                      <div>
                        <span className="type-micro text-ink-muted">Sold</span>
                        <p className="type-data mt-0.5 text-ink-primary">
                          {sold}/{supply}
                        </p>
                      </div>
                      <div>
                        <span className="type-micro text-ink-muted">Royalties</span>
                        <div className="mt-0.5">
                          <Price lkr={e.royaltiesLkr} stacked />
                        </div>
                      </div>
                      <div>
                        <span className="type-micro text-ink-muted">Staff</span>
                        <p className="type-data mt-0.5 text-ink-primary">{e.staff.length} assigned</p>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <Link
                        href={`/host/events/${e.id}`}
                        className="type-button inline-flex h-11 items-center justify-center gap-1.5 rounded-control bg-accent-orange px-3 text-ink-on-bright hover:bg-accent-orange-hover"
                      >
                        <Settings size={15} /> Manage &amp; Staff
                      </Link>
                      <Link
                        href={`/scan?event=${e.id}`}
                        className="type-button inline-flex h-11 items-center justify-center gap-1.5 rounded-control border border-strong px-3 text-ink-primary hover:bg-elevated"
                      >
                        <ScanLine size={15} /> Scan gate
                      </Link>
                    </div>
                  </article>
                );
              })}
            </div>

            {/* Desktop table */}
            <div className="hidden overflow-x-auto rounded-control border border-subtle bg-surface md:block">
              <table className="w-full min-w-[740px] border-collapse text-left">
                <thead>
                  <tr className="border-b border-subtle text-ink-muted">
                    <th className="type-micro px-5 py-3">Event</th>
                    <th className="type-micro px-5 py-3">Sold</th>
                    <th className="type-micro px-5 py-3">Resale Cap</th>
                    <th className="type-micro px-5 py-3">Royalties</th>
                    <th className="type-micro px-5 py-3">Gate Staff</th>
                    <th className="type-micro px-5 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-subtle">
                  {myEvents.map((e) => {
                    const sold = e.tiers.reduce((s, t) => s + t.sold, 0);
                    const supply = e.tiers.reduce((s, t) => s + t.supply, 0);
                    const selectedRow = activeScope === e.id;
                    return (
                      <tr key={e.id} className={cx("transition-colors hover:bg-elevated", selectedRow && "bg-elevated")}>
                        <td className="px-5 py-4">
                          <p className="type-section text-[14px] text-ink-primary">{e.title}</p>
                          <p className="type-mono-micro mt-0.5 uppercase text-ink-muted">{e.dateLabel}</p>
                        </td>
                        <td className="type-data px-5 py-4 text-ink-primary">
                          {sold} <span className="text-ink-muted">/ {supply}</span>
                        </td>
                        <td className="type-data px-5 py-4 text-ink-secondary">{e.rules.capPct}%</td>
                        <td className="px-5 py-4">
                          <Price lkr={e.royaltiesLkr} stacked />
                        </td>
                        <td className="px-5 py-4">
                          <span className="type-data inline-flex items-center gap-1.5 text-ink-secondary">
                            <Users size={14} className="text-ink-muted" />
                            {e.staff.length} staff
                          </span>
                        </td>
                        <td className="px-5 py-4 text-right">
                          <div className="inline-flex items-center gap-2">
                            <Link
                              href={`/host/events/${e.id}`}
                              className="type-button inline-flex h-9 items-center gap-1.5 rounded-control bg-accent-orange px-3 text-ink-on-bright hover:bg-accent-orange-hover"
                            >
                              <Settings size={14} /> Manage &amp; Staff
                            </Link>
                            <Link
                              href={`/scan?event=${e.id}`}
                              className="type-button inline-flex h-9 items-center gap-1.5 rounded-control border border-strong px-3 text-ink-primary hover:bg-canvas"
                            >
                              <ScanLine size={14} /> Scan
                            </Link>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      {/* Other organizers' events (read-only notice) */}
      {otherEvents.length > 0 && (
        <section className="mt-8 rounded-control border border-subtle bg-surface p-5">
          <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
            <h2 className="type-section text-[14px] text-ink-secondary">Other platform events</h2>
            <p className="type-body text-[12px] text-ink-muted">
              Only an event&apos;s creator can manage or scan its tickets.
            </p>
          </div>
          <ul className="mt-4 divide-y divide-subtle border-t border-subtle">
            {otherEvents.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div>
                  <p className="type-body font-medium text-ink-primary">{e.title}</p>
                  <p className="type-body text-[12px] text-ink-muted">
                    Created by {e.creatorName} ({e.creatorEmail})
                  </p>
                </div>
                <Badge tone="neutral">Read-only</Badge>
              </li>
            ))}
          </ul>
        </section>
      )}

      <CreateEventDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)} />
    </div>
  );
}
