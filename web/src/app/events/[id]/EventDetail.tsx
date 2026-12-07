"use client";

import Image from "next/image";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useMemo, useState } from "react";
import { ArrowLeft, Lock, MapPin, Minus, Plus, TriangleAlert } from "lucide-react";
import { CheckoutModal, type CheckoutItem } from "@/components/CheckoutModal";
import { Badge, Button, EmptyState, MicroLabel, Price, RulesStrip, Tabs, cx } from "@/components/ui";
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
  const { getEvent, hydrated } = useStore();
  const event = getEvent(id);

  if (!event) {
    if (!hydrated) return <EventDetailSkeleton />;
    return (
      <div className="mx-auto w-full max-w-[1168px] px-4 py-12 md:px-6">
        <EmptyState
          title="Event not found"
          body="It may have been removed by the host."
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
  const [tab, setTab] = useState<"tickets" | "resale">("tickets");
  const [checkout, setCheckout] = useState<CheckoutItem | null>(null);

  return (
    <div className="mx-auto w-full max-w-[1168px] px-4 pb-16 pt-6 md:px-6">
      <Link href="/" className="type-button inline-flex items-center gap-2 text-ink-secondary hover:text-ink-primary">
        <ArrowLeft size={16} /> Events
      </Link>

      <div className="mt-6 grid gap-8 lg:grid-cols-12">
        {/* Left — poster & details */}
        <div className="lg:col-span-7">
          <div className="relative aspect-[16/10] w-full overflow-hidden rounded-none border border-subtle">
            <Image src={event.poster} alt="" fill priority sizes="(min-width: 1024px) 640px, 100vw" className="object-cover" />
            {event.resale.length > 0 && (
              <div className="absolute left-3 top-3">
                <Badge tone="amber">Resale open</Badge>
              </div>
            )}
          </div>

          <MicroLabel className="mt-8 text-accent-orange">{event.dateLabel}</MicroLabel>
          <h1 className="type-display mt-3 md:text-[44px] md:leading-[48px]">{event.title}</h1>
          <p className="type-body mt-3 flex items-center gap-2 text-ink-secondary">
            <MapPin size={16} className="shrink-0 text-ink-muted" /> {event.venue}
          </p>

          <div className="mt-6">
            <RulesStrip
              limit={event.rules.limit}
              limitUnit={event.rules.limitUnit}
              capPct={event.rules.capPct}
              royaltyPct={event.rules.royaltyPct}
            />
          </div>

          <p className="type-body mt-6 max-w-[560px] text-ink-secondary">{event.description}</p>

          <div className="mt-8 grid gap-3 sm:grid-cols-3">
            {[
              ["One per student", "Checked privately at checkout. Extra wallets don't help."],
              ["Fair resale", `Resell up to ${event.rules.capPct}% of face value. ${event.rules.royaltyPct}% goes to the host.`],
              ["Live gate QR", "Your code refreshes every 30s. Screenshots won't work."],
            ].map(([t, b]) => (
              <div key={t} className="rounded-control border border-subtle bg-surface p-4">
                <p className="type-section text-[14px]">{t}</p>
                <p className="type-body mt-1 text-[13px] text-ink-secondary">{b}</p>
              </div>
            ))}
          </div>
        </div>

        {/* Right — sticky purchase panel */}
        <div className="lg:col-span-5">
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
        </div>
      </div>

      <CheckoutModal item={checkout} onClose={() => setCheckout(null)} />
    </div>
  );
}

/* ───────── Tickets tab ───────── */

function useGate(event: EventItem) {
  const { wallet, verified, claimedCounts, openWalletModal, openVerify } = useStore();
  const owned = (tier: Tier) => {
    const scope = event.rules.limitUnit === "person" ? "person" : tier.studentOnly ? "student" : "person";
    return claimedCounts[`${event.id}:${scope}`] ?? 0;
  };

  /** Runs `go` once wallet + student checks pass. Returns false if blocked by the limit. */
  const guard = (tier: Tier, qty: number, go: () => void, opts: { checkLimit: boolean; onLimit: () => void }) => {
    const proceed = () => {
      if (tier.studentOnly && !verified) {
        openVerify();
        return;
      }
      if (opts.checkLimit && owned(tier) + qty > event.rules.limit) {
        opts.onLimit();
        return;
      }
      go();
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
  const [qty, setQty] = useState(1);
  const [limitHit, setLimitHit] = useState(false);
  const { guard, verified } = useGate(event);

  const tier = event.tiers.find((t) => t.id === tierId) ?? firstAvailable;
  const remaining = tier.supply - tier.sold;
  const soldOut = remaining <= 0;
  const maxQty = tier.studentOnly ? 1 : Math.max(1, Math.min(event.rules.limit, remaining));
  const effectiveQty = Math.min(qty, maxQty);
  const unit = event.rules.limitUnit === "student" ? "student" : "person";

  const select = (t: Tier) => {
    setTierId(t.id);
    setQty(1);
    setLimitHit(false);
  };

  const onBuy = () =>
    guard(
      tier,
      effectiveQty,
      () =>
        onCheckout({
          eventId: event.id,
          eventTitle: event.title,
          tierId: tier.id,
          tierName: tier.name,
          qty: effectiveQty,
          unitLkr: tier.priceLkr,
          royaltyPct: event.rules.royaltyPct,
        }),
      { checkLimit: true, onLimit: () => setLimitHit(true) },
    );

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
                  <span className="type-section flex items-center gap-2">
                    {t.name}
                    {t.studentOnly && <Badge tone="amber">Student</Badge>}
                  </span>
                  <span className="type-micro normal-case tracking-normal text-ink-muted">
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

      {/* Quantity */}
      <div className="flex items-center justify-between border-t border-subtle pt-4">
        <div className="flex flex-col">
          <span className="type-body font-medium">Quantity</span>
          <span className="type-micro normal-case tracking-normal text-ink-muted">
            {tier.studentOnly ? "Limit 1 per student" : `Limit ${event.rules.limit} per ${unit}`}
          </span>
        </div>
        {tier.studentOnly ? (
          <span className="type-data flex h-9 items-center gap-2 rounded-control border border-subtle px-3 text-ink-secondary">
            <Lock size={14} /> 1
          </span>
        ) : (
          <div className="flex items-center rounded-control border border-subtle">
            <button
              aria-label="Decrease"
              disabled={effectiveQty <= 1}
              onClick={() => setQty(Math.max(1, effectiveQty - 1))}
              className="flex h-9 w-9 items-center justify-center text-ink-secondary hover:text-ink-primary disabled:text-ink-muted"
            >
              <Minus size={14} />
            </button>
            <span className="type-data w-8 text-center">{effectiveQty}</span>
            <button
              aria-label="Increase"
              disabled={effectiveQty >= maxQty}
              onClick={() => setQty(Math.min(maxQty, effectiveQty + 1))}
              className="flex h-9 w-9 items-center justify-center text-ink-secondary hover:text-ink-primary disabled:text-ink-muted"
            >
              <Plus size={14} />
            </button>
          </div>
        )}
      </div>

      {/* Student prompt */}
      {tier.studentOnly && !verified && (
        <div className="flex items-center justify-between gap-3 rounded-control border border-subtle border-l-2 border-l-accent-amber bg-canvas p-3">
          <span className="type-body font-medium">Uni email required</span>
          <VerifyNowButton />
        </div>
      )}

      {/* Limit error */}
      {limitHit && (
        <div role="alert" className="flex items-start gap-2 rounded-control border border-status-red bg-canvas p-3 text-status-red">
          <TriangleAlert size={16} className="mt-0.5 shrink-0" />
          <span className="type-body font-medium">
            Limit reached — {event.rules.limit} ticket{event.rules.limit > 1 ? "s" : ""} per {unit}.
          </span>
        </div>
      )}

      <Button block disabled={soldOut} onClick={onBuy}>
        {soldOut ? "Sold out" : `Buy · ${formatPrice(tier.priceLkr * effectiveQty, currency)}`}
      </Button>

      <button
        onClick={() => setLimitHit((v) => !v)}
        className="type-micro self-center normal-case tracking-normal text-ink-muted underline-offset-4 hover:text-ink-secondary hover:underline"
      >
        Demo: {limitHit ? "hide" : "preview"} limit state
      </button>
    </div>
  );
}

function VerifyNowButton() {
  const { openVerify } = useStore();
  return (
    <button
      onClick={openVerify}
      className="type-button h-8 shrink-0 rounded-control border border-strong px-3 text-ink-primary hover:bg-elevated"
    >
      Verify now
    </button>
  );
}

/* ───────── Resale tab ───────── */

function ResalePanel({ event, onCheckout }: { event: EventItem; onCheckout: (c: CheckoutItem) => void }) {
  const { guard } = useGate(event);
  const rows = useMemo(() => [...event.resale].sort((a, b) => a.priceLkr - b.priceLkr), [event.resale]);

  const buyListing = (l: Listing) => {
    const tier = event.tiers.find((t) => t.id === l.tierId)!;
    guard(
      tier,
      1,
      () =>
        onCheckout({
          eventId: event.id,
          eventTitle: event.title,
          tierId: tier.id,
          tierName: tier.name,
          qty: 1,
          unitLkr: l.priceLkr,
          listingId: l.id,
          royaltyPct: event.rules.royaltyPct,
        }),
      { checkLimit: false, onLimit: () => {} },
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
            <li key={l.id} className="flex items-center justify-between gap-3 border-b border-subtle py-4 last:border-b-0">
              <div className="flex min-w-0 flex-col gap-1">
                <span className="type-section text-[14px]">{l.tierName}</span>
                <span className="type-micro truncate normal-case tracking-normal text-ink-muted">{l.seller}</span>
              </div>
              <div className="flex items-center gap-3">
                <div className="flex flex-col items-end gap-1">
                  <Price lkr={l.priceLkr} stacked className="items-end" />
                  {l.priceLkr <= cap && <Badge tone="amber">{event.rules.capPct}% cap</Badge>}
                </div>
                {l.mine ? (
                  <Badge tone="neutral">Yours</Badge>
                ) : (
                  <Button className="h-9 px-3 md:h-9" onClick={() => buyListing(l)}>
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
