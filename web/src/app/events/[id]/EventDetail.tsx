"use client";

import Image from "next/image";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, CalendarDays, Lock, MapPin, Settings, ShieldCheck } from "lucide-react";
import { CheckoutModal, type CheckoutItem } from "@/components/CheckoutModal";
import { Badge, Button, EmptyState, Price, RulesStrip, Tabs, cx } from "@/components/ui";
import { maxResaleLkr, type EventItem, type Listing, type Tier } from "@/lib/data";
import { formatPrice } from "@/lib/format";
import { useStore } from "@/lib/store";

export function EventDetailSkeleton() {
  return (
    <div className="mx-auto w-full max-w-[1168px] px-4 py-8 md:px-6">
      <div className="h-4 w-20 bg-surface" />
      <div className="mt-6 grid gap-8 lg:grid-cols-12">
        <div className="aspect-[16/10] bg-surface lg:col-span-7" />
        <div className="h-[420px] rounded-control border border-subtle bg-surface lg:col-span-5" />
      </div>
    </div>
  );
}

export function EventDetail() {
  const { id } = useParams<{ id: string }>();
  const { getEvent, hydrated, eventsLoading, eventsError } = useStore();
  const event = getEvent(id);

  if (!event) {
    if (!hydrated || eventsLoading) return <EventDetailSkeleton />;
    return (
      <div className="mx-auto w-full max-w-[1168px] px-4 py-12 md:px-6">
        <EmptyState
          title={eventsError ? "Event unavailable" : "Event not found"}
          body={eventsError ?? "It may have been removed by the host."}
          action={
            <Link href="/" className="type-button text-accent-blue hover:underline">
              Back to events
            </Link>
          }
        />
      </div>
    );
  }
  return <EventView event={event} />;
}

function EventView({ event }: { event: EventItem }) {
  const { session, canManageEvent, currency, syncChainState, cardanoConfig } = useStore();
  const [tab, setTab] = useState<"tickets" | "resale">("tickets");
  const [checkout, setCheckout] = useState<CheckoutItem | null>(null);
  const isCreator = canManageEvent(event);
  const isAttendee = !session || session.role === "attendee";
  const minTier = event.tiers.find((t) => t.sold < t.supply) ?? event.tiers[0];

  useEffect(() => {
    if (!cardanoConfig?.enabled) return;
    void syncChainState(event.id);
  }, [event.id, cardanoConfig?.enabled, syncChainState]);

  if (session?.role === "host" && !isCreator) {
    return (
      <div className="mx-auto w-full max-w-[1168px] px-4 py-12 md:px-6">
        <div className="max-w-[520px]">
          <EmptyState
            title="Not your event"
            body="Organiser accounts can only view and manage events they organise."
            action={
              <Link
                href="/host"
                className="type-button inline-flex h-11 items-center justify-center whitespace-nowrap rounded-control bg-accent-orange px-4 text-center text-ink-on-bright hover:bg-accent-orange-hover md:h-10"
              >
                Back to Manage
              </Link>
            }
          />
        </div>
      </div>
    );
  }

  const scrollToTickets = () => {
    setTab("tickets");
    document.getElementById("tickets-panel")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div className="mx-auto w-full max-w-[1168px] px-4 pb-28 pt-5 [overflow-wrap:anywhere] md:px-6 lg:pb-16">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href={isAttendee ? "/" : isCreator ? `/host/events/${event.id}` : "/scan"}
          className="type-button inline-flex min-h-10 items-center gap-2 text-ink-secondary hover:text-ink-primary"
        >
          <ArrowLeft size={16} /> {isAttendee ? "Events" : isCreator ? "Back to Manage event" : "Scanner"}
        </Link>
        {isCreator && (
          <Link
            href={`/host/events/${event.id}`}
            className="type-button inline-flex h-9 items-center justify-center gap-2 whitespace-nowrap rounded-control border border-strong bg-surface px-3 text-center text-ink-primary hover:bg-elevated"
          >
            <Settings size={15} className="shrink-0" /> Manage event &amp; staff
          </Link>
        )}
      </div>

      <div className="mt-4 grid grid-cols-1 gap-8 lg:grid-cols-12">
        {/* Left — poster & practical event details */}
        <div className="lg:col-span-7">
          <div className="relative -mx-4 aspect-[16/10] overflow-hidden rounded-none border-y border-subtle sm:mx-0 sm:border">
            <Image src={event.poster} alt="" fill priority sizes="(min-width: 1024px) 640px, 100vw" className="object-cover" />
            {event.resale.length > 0 && (
              <div className="absolute left-3 top-3">
                <Badge tone="amber">Resale open</Badge>
              </div>
            )}
          </div>

          <div className="mt-6 flex flex-wrap items-center gap-2.5">
            <h1 className="type-display md:text-[42px] md:leading-[46px]">{event.title}</h1>
            {event.visibility === "draft" && <Badge tone="neutral">Draft · Unlisted</Badge>}
          </div>
          <p className="type-body mt-2 text-ink-secondary">Hosted by {event.creatorName}</p>

          <div className="mt-5 flex flex-col gap-2.5 text-ink-secondary">
            <p className="type-data flex items-center gap-2.5 text-ink-primary">
              <CalendarDays size={16} className="shrink-0 text-accent-orange" /> {event.dateLabel}
            </p>
            <p className="type-body flex items-center gap-2.5">
              <MapPin size={16} className="shrink-0 text-ink-muted" /> {event.venue}
            </p>
          </div>

          <div className="mt-6">
            <RulesStrip
              limit={event.rules.limit}
              limitUnit={event.rules.limitUnit}
              capPct={event.rules.capPct}
              royaltyPct={event.rules.royaltyPct}
            />
          </div>

          <p className="type-body mt-6 max-w-[580px] text-ink-secondary">{event.description}</p>

          {event.doorsNote && (
            <div className="mt-6 rounded-control border border-subtle bg-surface p-4">
              <p className="type-section text-[14px]">Entry &amp; doors</p>
              <p className="type-body mt-1 text-[13px] text-ink-secondary">{event.doorsNote}</p>
            </div>
          )}
        </div>

        {/* Right — sticky purchase panel (Attendees) or Organiser preview ledger */}
        <div id="tickets-panel" className="scroll-mt-20 lg:col-span-5">
          {isAttendee ? (
            <div className="rounded-control border border-subtle bg-surface lg:sticky lg:top-20">
              <Tabs
                className="px-2"
                value={tab}
                onChange={setTab}
                tabs={[
                  { id: "tickets", label: "Tickets" },
                  { id: "resale", label: `Resale (${event.resale.length})` },
                ]}
              />
              <div className="p-4 md:p-6">
                {tab === "tickets" ? (
                  <TicketsPanel event={event} onCheckout={setCheckout} />
                ) : (
                  <ResalePanel event={event} onCheckout={setCheckout} />
                )}
              </div>
            </div>
          ) : (
            <div className="rounded-control border border-strong bg-surface p-5 md:p-6 lg:sticky lg:top-20">
              <h2 className="type-card-title">Listing preview</h2>
              <p className="type-body mt-1 text-[13px] text-ink-secondary">
                Organiser accounts cannot buy or resell passes. Use a separate personal Attendee account to purchase tickets.
              </p>
              <ul className="mt-4 divide-y divide-subtle border-y border-subtle">
                {event.tiers.map((t) => (
                  <li key={t.id} className="flex items-center justify-between gap-3 py-3">
                    <div>
                      <p className="type-section flex items-center gap-2 text-[14px]">
                        {t.name}
                        {t.studentOnly && <Badge tone="amber">Student</Badge>}
                      </p>
                      <p className="type-data mt-0.5 text-[12px] text-ink-muted">
                        {t.sold} / {t.supply} sold
                      </p>
                    </div>
                    <Price lkr={t.priceLkr} stacked className="items-end" />
                  </li>
                ))}
              </ul>
              <Link
                href="/login?role=attendee"
                className="type-button mt-4 inline-flex h-10 w-full items-center justify-center whitespace-nowrap rounded-control border border-strong px-4 text-center text-ink-primary hover:bg-elevated"
              >
                Switch to personal Attendee account
              </Link>
            </div>
          )}
        </div>
      </div>

      {/* Mobile sticky buy bar (Attendee view only) */}
      {isAttendee && (
        <div className="fixed inset-x-0 bottom-[calc(60px+env(safe-area-inset-bottom))] z-30 flex items-center justify-between gap-4 border-t border-strong bg-surface px-4 py-3 lg:hidden">
          <div className="flex min-w-0 flex-col">
            <span className="type-micro truncate text-ink-muted">{minTier.name}</span>
            <Price lkr={minTier.priceLkr} className="max-sm:flex-col max-sm:gap-0" primaryClassName="text-[15px] font-bold" />
          </div>
          <Button onClick={scrollToTickets} className="shrink-0">
            {minTier.sold >= minTier.supply ? "Check resale" : (
              <>Get tickets<span className="hidden sm:inline">· {formatPrice(minTier.priceLkr, currency)}</span></>
            )}
          </Button>
        </div>
      )}

      <CheckoutModal item={checkout} onClose={() => setCheckout(null)} />
    </div>
  );
}

/* ───────── Tickets tab ───────── */

function useGate() {
  const { wallet, verified, openWalletModal, openVerify } = useStore();
  const guard = (tier: Tier, go: () => void) => {
    const proceed = () => {
      if (tier.studentOnly && !verified) openVerify();
      else go();
    };
    if (!wallet) openWalletModal(proceed);
    else proceed();
  };
  return { guard, verified };
}

function TicketsPanel({ event, onCheckout }: { event: EventItem; onCheckout: (c: CheckoutItem) => void }) {
  const { currency } = useStore();
  const firstAvailable = event.tiers.find((t) => t.sold < t.supply) ?? event.tiers[0];
  const [tierId, setTierId] = useState(firstAvailable.id);
  const { guard, verified } = useGate();

  const tier = event.tiers.find((t) => t.id === tierId) ?? firstAvailable;
  const soldOut = tier.supply <= tier.sold;
  const select = (t: Tier) => setTierId(t.id);
  const onBuy = () => guard(tier, () => onCheckout({
    eventId: event.id, eventTitle: event.title, tierId: tier.id, tierName: tier.name,
    qty: 1, studentOnly: Boolean(tier.studentOnly), unitLkr: tier.priceLkr, unitLovelace: tier.priceLovelace,
    royaltyPct: event.rules.royaltyPct,
  }));

  return (
    <div className="flex flex-col gap-4">
      <div role="radiogroup" aria-label="Ticket tier" className="flex flex-col gap-2">
        {event.tiers.map((t) => {
          const left = t.supply - t.sold;
          const out = left <= 0;
          const active = t.id === tier.id;
          return (
            <button
              key={t.id}
              role="radio"
              aria-checked={active}
              disabled={out}
              onClick={() => select(t)}
              className={cx(
                "flex flex-col gap-3 rounded-control border p-4 text-left transition-colors",
                active ? "border-accent-orange bg-elevated" : "border-subtle bg-canvas hover:border-strong",
                out && "cursor-not-allowed text-ink-muted hover:border-subtle",
              )}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex flex-col gap-1">
                  <span className="type-section flex flex-wrap items-center gap-2">
                    {t.name}
                    {t.studentOnly && <Badge tone="amber">Student</Badge>}
                  </span>
                  <span className="type-data text-[12px] text-ink-muted">
                    {out ? "Sold out" : `${left} left · ${t.sold}/${t.supply} sold`}
                  </span>
                </div>
                {out ? <Badge tone="red">Sold out</Badge> : <Price lkr={t.priceLkr} stacked className="items-end" />}
              </div>
              <span className="h-0.5 w-full bg-subtle">
                <span
                  className={cx("block h-full", out ? "bg-status-red" : "bg-ink-muted")}
                  style={{ width: `${Math.min(100, (t.sold / t.supply) * 100)}%` }}
                />
              </span>
            </button>
          );
        })}
      </div>

      <div className="flex items-center justify-between border-t border-subtle pt-4">
        <span className="type-body font-medium">One ticket per transaction</span>
        <span className="type-data flex h-11 items-center gap-2 rounded-control border border-subtle px-3 text-ink-secondary md:h-9">
          <Lock size={14} /> 1
        </span>
      </div>

      {tier.studentOnly && !verified && (
        <div className="flex items-center justify-between gap-3 rounded-control border border-accent-amber bg-canvas p-3">
          <span className="type-body flex items-center gap-2 font-medium">
            <ShieldCheck size={16} className="shrink-0 text-accent-amber" />
            Uni email required
          </span>
          <VerifyNowButton />
        </div>
      )}

      <Button block disabled={soldOut || !event.fromApi} onClick={onBuy}>
        {soldOut ? "Sold out" : event.fromApi ? `Buy · ${formatPrice(tier.priceLkr, currency)}` : "Preview event"}
      </Button>
    </div>
  );
}

function VerifyNowButton() {
  const { openVerify } = useStore();
  return (
    <button
      onClick={openVerify}
      className="type-button h-9 shrink-0 rounded-control border border-strong px-3 text-ink-primary hover:bg-elevated"
    >
      Verify now
    </button>
  );
}

/* ───────── Resale tab ───────── */

function ResalePanel({ event, onCheckout }: { event: EventItem; onCheckout: (c: CheckoutItem) => void }) {
  const { guard } = useGate();
  const rows = useMemo(() => [...event.resale].sort((a, b) => a.priceLkr - b.priceLkr), [event.resale]);

  const buyListing = (l: Listing) => {
    const tier = event.tiers.find((t) => t.id === l.tierId)!;
    guard(
      { ...tier, studentOnly: l.studentOnly ?? tier.studentOnly },
      () =>
        onCheckout({
          eventId: event.id,
          eventTitle: event.title,
          tierId: tier.id,
          tierName: tier.name,
          qty: 1,
          studentOnly: Boolean(l.studentOnly ?? tier.studentOnly),
          unitLkr: l.priceLkr,
          listingId: l.id,
          listing: l,
          royaltyPct: event.rules.royaltyPct,
        }),
    );
  };

  if (rows.length === 0) {
    return (
      <div className="flex flex-col gap-2 py-4">
        <p className="type-section">No resale listings yet.</p>
        <p className="type-body text-ink-secondary">
          When holders resell, they appear here — never above {event.rules.capPct}% of face value.
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col">
      <div className="type-micro flex justify-between border-b border-subtle pb-2 text-ink-muted">
        <span>Ticket</span>
        <span>Price · lowest first</span>
      </div>
      <ul>
        {rows.map((l) => {
          const face = event.tiers.find((t) => t.id === l.tierId)?.priceLkr ?? l.priceLkr;
          const cap = maxResaleLkr(face, event.rules.capPct);
          return (
            <li key={l.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-subtle py-4 last:border-b-0">
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="type-section text-[14px]">{l.tierName}</span>
                <span className="type-mono-micro truncate text-ink-muted">{l.seller}</span>
              </div>
              <div className="flex items-center gap-3">
                <div className="flex flex-col items-end gap-1">
                  <Price lkr={l.priceLkr} stacked className="items-end" />
                  {l.priceLkr <= cap && <Badge tone="amber">{event.rules.capPct}% cap</Badge>}
                </div>
                {l.mine ? (
                  <Badge tone="neutral">Yours</Badge>
                ) : (l.studentOnly ?? event.tiers.find((tier) => tier.id === l.tierId)?.studentOnly) ? (
                  <Badge tone="neutral">Student resale paused</Badge>
                ) : (
                  <Button className="h-10 px-3 md:h-9" onClick={() => buyListing(l)}>
                    Buy
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
