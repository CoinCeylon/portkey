"use client";

import Link from "next/link";
import { Plus, ScanLine, Settings, Users } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Badge, EmptyState, MicroLabel, Price, SelectMenu, cx } from "@/components/ui";
import { getCardanoRegistryApi, type CardanoRegistryView } from "@/lib/api";
import { eventSales } from "@/lib/cardano/event-sales";
import { useStore } from "@/lib/store";

export default function HostPage() {
  const { session, events, canManageEvent, hydrated, eventsLoading, eventsError, cardanoConfig, apiOnline } = useStore();
  const [scope, setScope] = useState<string>("all");

  const owned = useMemo(() => events.filter((e) => canManageEvent(e)), [events, canManageEvent]);
  const policy = cardanoConfig?.policyId;
  const ids = owned.filter(e => e.fromApi && e.settingsFrozen !== false).map(e => e.id).sort().join(",");
  const [registries, setRegistries] = useState<Record<string, CardanoRegistryView | null>>({});
  useEffect(() => {
    if (!ids || !apiOnline || !policy) return;
    let active = true;
    let refreshing = false;
    const refresh = async () => {
      if (refreshing || document.hidden) return;
      refreshing = true;
      // Bound concurrent reads against the shared Preprod provider.
      const queue = ids.split(",");
      const read = async () => {
        while (active && queue.length) {
          const id = queue.shift()!;
          const view = await getCardanoRegistryApi(id);
          if (active) setRegistries(previous => ({ ...previous, [id]: view }));
        }
      };
      await Promise.all([read(), read()]);
      refreshing = false;
    };
    void refresh();
    const timer = setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [ids, apiOnline, policy]);

  const myEvents = useMemo(() => owned.map(e => ({
    ...e, sales: eventSales(e, apiOnline ? registries[e.id] : null, policy),
  })), [owned, apiOnline, registries, policy]);

  const activeScope = scope !== "all" && myEvents.some((e) => e.id === scope) ? scope : "all";

  const scopedEvents = useMemo(
    () => (activeScope === "all" ? myEvents : myEvents.filter((e) => e.id === activeScope)),
    [myEvents, activeScope],
  );

  const kpis = useMemo(() => {
    const ready = scopedEvents.every(e => e.sales);
    const sold = ready ? scopedEvents.reduce((sum, e) => sum + e.sales!.sold, 0) : "—";
    const supply = scopedEvents.reduce((sum, e) => sum + e.tiers.reduce((s, t) => s + t.supply, 0), 0);
    const revenueLkr = ready ? scopedEvents.reduce((sum, e) => sum + e.sales!.revenueLkr, 0) : null;
    const checkedIn = scopedEvents.reduce((sum, e) => sum + e.checkedIn, 0);
    const royaltiesLkr = scopedEvents.reduce((sum, e) => sum + e.royaltiesLkr, 0);
    return { sold, supply, revenueLkr, checkedIn, royaltiesLkr };
  }, [scopedEvents]);

  if (!hydrated || eventsLoading) {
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
      {eventsError && <p role="alert" className="type-body mb-4 text-status-red">{eventsError}</p>}
      {/* Header */}
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="type-display">Manage</h1>
          <p className="type-body mt-1 text-ink-secondary">
            Signed in as <span className="font-medium text-ink-primary">{session.name}</span> ·{" "}
            <span className="type-data text-ink-muted">{session.email}</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {myEvents.length > 0 && (
            <div className="min-w-[200px] flex-1 sm:flex-initial">
              <SelectMenu
                ariaLabel="Filter ledger by event"
                value={activeScope}
                onChange={setScope}
                options={[
                  { value: "all", label: `All my events (${myEvents.length})` },
                  ...myEvents.map((e) => ({ value: e.id, label: e.shortTitle })),
                ]}
              />
            </div>
          )}
          <Link
            href="/host/new"
            className="type-button inline-flex h-11 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-control bg-accent-orange px-4 text-center text-ink-on-bright transition-colors hover:bg-accent-orange-hover sm:flex-initial md:h-10"
          >
            <Plus size={16} className="shrink-0" />
            New event
          </Link>
        </div>
      </div>

      {/* Horizontal typographic ledger strip */}
      <section
        aria-label="Ledger totals"
        className="mt-6 grid grid-cols-2 border-y border-strong bg-surface sm:grid-cols-4"
      >
        <div className="border-b border-r border-subtle px-4 py-3.5 sm:border-b-0">
          <MicroLabel>Tickets Sold</MicroLabel>
          <p className="mt-1.5 font-mono text-[20px] font-bold leading-[24px] tabular-nums text-ink-primary sm:text-[22px]">
            {kpis.sold} <span className="text-[13px] font-medium text-ink-muted">/ {kpis.supply}</span>
          </p>
        </div>

        <div className="border-b border-subtle px-4 py-3.5 sm:border-b-0 sm:border-r">
          <MicroLabel>Primary Revenue</MicroLabel>
          <div className="mt-1.5">
            {kpis.revenueLkr === null ? "—" : <Price lkr={kpis.revenueLkr} stacked primaryClassName="text-[18px] sm:text-[22px] leading-[24px] font-bold" />}
          </div>
        </div>

        <div className="border-r border-subtle px-4 py-3.5">
          <MicroLabel className="text-accent-amber">Resale Royalties</MicroLabel>
          <div className="mt-1.5">
            <Price
              lkr={kpis.royaltiesLkr}
              stacked
              primaryClassName="text-[18px] sm:text-[22px] leading-[24px] font-bold text-accent-amber"
            />
          </div>
        </div>

        <div className="px-4 py-3.5">
          <MicroLabel>Checked In</MicroLabel>
          <p className="mt-1.5 font-mono text-[20px] font-bold leading-[24px] tabular-nums text-ink-primary sm:text-[22px]">
            {kpis.checkedIn} <span className="text-[13px] font-medium text-ink-muted">/ {kpis.sold}</span>
          </p>
        </div>
      </section>

      {kpis.revenueLkr === null && (
        <p role="status" className="type-body mt-2 text-ink-secondary">
          {apiOnline && policy && scopedEvents.some(e => !e.sales && registries[e.id] === undefined)
            ? "Checking confirmed sales on Cardano…"
            : "Some sales could not be confirmed. Totals are hidden until the next successful refresh."}
        </p>
      )}

      {/* Owned Events */}
      <section className="mt-8">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="type-section">Events you manage</h2>
          <span className="type-data text-ink-muted">{myEvents.length} owned</span>
        </div>

        {myEvents.length === 0 ? (
          <EmptyState
            title="No events created yet"
            body="Create your first event to configure ticket tiers, resale caps, and gate staff."
            action={
              <Link
                href="/host/new"
                className="type-button inline-flex h-11 items-center justify-center gap-2 whitespace-nowrap rounded-control bg-accent-orange px-4 text-center text-ink-on-bright hover:bg-accent-orange-hover md:h-10"
              >
                <Plus size={16} className="shrink-0" />
                New event
              </Link>
            }
          />
        ) : (
          <>
            {/* Mobile cards */}
            <div className="flex flex-col gap-3 md:hidden">
              {myEvents.map((e) => {
                const sold = e.sales?.sold ?? "—";
                const supply = e.tiers.reduce((s, t) => s + t.supply, 0);
                return (
                  <article key={e.id} className="flex flex-col gap-4 rounded-control border border-subtle bg-surface p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="type-mono-micro uppercase text-ink-muted">{e.dateLabel}</p>
                        <h3 className="type-card-title mt-1">{e.title}</h3>
                        <p className="type-body mt-0.5 text-[13px] text-ink-secondary">{e.venue}</p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone={e.visibility === "listed" ? "green" : "neutral"}>
                          {e.visibility === "listed" ? "Listed" : "Draft"}
                        </Badge>
                      </div>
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
                        className="type-button inline-flex h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-control bg-accent-orange px-3 text-center text-ink-on-bright hover:bg-accent-orange-hover"
                      >
                        <Settings size={15} className="shrink-0" /> Manage &amp; Staff
                      </Link>
                      <Link
                        href={`/scan?event=${e.id}`}
                        className="type-button inline-flex h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-control border border-strong px-3 text-center text-ink-primary hover:bg-elevated"
                      >
                        <ScanLine size={15} className="shrink-0" /> Scan gate
                      </Link>
                    </div>
                  </article>
                );
              })}
            </div>

            {/* Desktop table */}
            <div className="hidden overflow-x-auto rounded-control border border-subtle bg-surface md:block">
              <table className="w-full min-w-[660px] border-collapse text-left">
                <thead>
                  <tr className="border-b border-subtle text-ink-muted">
                    <th className="type-micro whitespace-nowrap px-4 py-3">Event</th>
                    <th className="type-micro whitespace-nowrap px-4 py-3">Sold</th>
                    <th className="type-micro whitespace-nowrap px-4 py-3">Resale Cap</th>
                    <th className="type-micro whitespace-nowrap px-4 py-3">Royalties</th>
                    <th className="type-micro whitespace-nowrap px-4 py-3">Gate Staff</th>
                    <th className="type-micro whitespace-nowrap px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-subtle">
                  {myEvents.map((e) => {
                    const sold = e.sales?.sold ?? "—";
                    const supply = e.tiers.reduce((s, t) => s + t.supply, 0);
                    const selectedRow = activeScope === e.id;
                    return (
                      <tr key={e.id} className={cx("transition-colors hover:bg-elevated", selectedRow && "bg-elevated")}>
                        <td className="px-4 py-4">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="type-section text-[14px] text-ink-primary">{e.title}</p>
                            <Badge tone={e.visibility === "listed" ? "green" : "neutral"}>
                              {e.visibility === "listed" ? "Listed" : "Draft"}
                            </Badge>
                          </div>
                          <p className="type-mono-micro mt-0.5 uppercase text-ink-muted">{e.dateLabel}</p>
                        </td>
                        <td className="type-data whitespace-nowrap px-4 py-4 text-ink-primary">
                          {sold} <span className="text-ink-muted">/ {supply}</span>
                        </td>
                        <td className="type-data whitespace-nowrap px-4 py-4 text-ink-secondary">{e.rules.capPct}%</td>
                        <td className="whitespace-nowrap px-4 py-4">
                          <Price lkr={e.royaltiesLkr} stacked />
                        </td>
                        <td className="whitespace-nowrap px-4 py-4">
                          <span className="type-data inline-flex items-center gap-1.5 whitespace-nowrap text-ink-secondary">
                            <Users size={14} className="shrink-0 text-ink-muted" />
                            {e.staff.length} staff
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-4 py-4 text-right">
                          <div className="inline-flex items-center gap-2">
                            <Link
                              href={`/host/events/${e.id}`}
                              className="type-button inline-flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-control bg-accent-orange px-3.5 text-center text-ink-on-bright hover:bg-accent-orange-hover"
                            >
                              <Settings size={14} className="shrink-0" /> Manage &amp; Staff
                            </Link>
                            <Link
                              href={`/scan?event=${e.id}`}
                              className="type-button inline-flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-control border border-strong px-3.5 text-center text-ink-primary hover:bg-canvas"
                            >
                              <ScanLine size={14} className="shrink-0" /> Scan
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
    </div>
  );
}
