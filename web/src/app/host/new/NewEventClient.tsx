"use client";

import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { ArrowLeft, ArrowRight, Check, LoaderCircle, Plus, Trash2 } from "lucide-react";
import { Badge, Button, EmptyState, MicroLabel, Price, RulesStrip, cx } from "@/components/ui";
import {
  LKR_PER_ADA,
  POSTER_PRESETS,
  type Category,
  type EventItem,
  type EventVisibility,
} from "@/lib/data";
import { formatLkr } from "@/lib/format";
import { useStore } from "@/lib/store";

type TierDraft = {
  name: string;
  priceAda: string;
  supply: string;
  studentOnly: boolean;
};

const INITIAL_TIERS: TierDraft[] = [
  { name: "Student GA", priceAda: "7.5", supply: "150", studentOnly: true },
  { name: "General", priceAda: "12.5", supply: "50", studentOnly: false },
];

const STEPS = [
  { id: 1, code: "01", label: "Basics & Venue" },
  { id: 2, code: "02", label: "Tiers & Rules" },
  { id: 3, code: "03", label: "Review & Publish" },
] as const;

type StepId = (typeof STEPS)[number]["id"];

export function NewEventClient() {
  const router = useRouter();
  const { hydrated, session, addEvent } = useStore();

  const [step, setStep] = useState<StepId>(1);
  const [title, setTitle] = useState("");
  const [dateLabel, setDateLabel] = useState("SAT 16 JAN · 19:30");
  const [venue, setVenue] = useState("");
  const [city, setCity] = useState("Colombo");
  const [category, setCategory] = useState<Category>("Campus");
  const [poster, setPoster] = useState<string>(POSTER_PRESETS[0].src);
  const [doorsNote, setDoorsNote] = useState("Doors 18:30 · Live phone QR only (screenshots won't scan)");
  const [description, setDescription] = useState("");

  const [tiers, setTiers] = useState<TierDraft[]>(INITIAL_TIERS);
  const [limit, setLimit] = useState("1");
  const [capPct, setCapPct] = useState("105");
  const [royaltyPct, setRoyaltyPct] = useState("5");
  const [visibility, setVisibility] = useState<EventVisibility>("listed");

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsedTiers = useMemo(
    () =>
      tiers.map((t, idx) => {
        const priceAda = Number(t.priceAda);
        const supply = Number(t.supply);
        return {
          id: `${t.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "tier"}-${idx}`,
          name: t.name.trim() || `Tier ${idx + 1}`,
          priceAda: Number.isFinite(priceAda) && priceAda > 0 ? priceAda : 0,
          priceLkr: Math.max(100, Math.round((Number.isFinite(priceAda) && priceAda > 0 ? priceAda : 5) * LKR_PER_ADA)),
          supply: Math.max(1, Math.round(Number.isFinite(supply) && supply > 0 ? supply : 50)),
          sold: 0,
          studentOnly: t.studentOnly,
        };
      }),
    [tiers],
  );

  const hasStudentTier = parsedTiers.some((t) => t.studentOnly);
  const limitNum = Math.max(1, Math.min(10, Math.round(Number(limit) || 1)));
  const capNum = Math.max(100, Math.min(150, Math.round(Number(capPct) || 105)));
  const royaltyNum = Math.max(0, Math.min(20, Math.round(Number(royaltyPct) || 5)));
  const totalCapacity = parsedTiers.reduce((s, t) => s + t.supply, 0);
  const maxGrossLkr = parsedTiers.reduce((s, t) => s + t.supply * t.priceLkr, 0);
  const leadTier = parsedTiers[0];
  const leadResaleMaxLkr = leadTier ? Math.round((leadTier.priceLkr * capNum) / 100) : 0;

  if (!hydrated) {
    return (
      <div className="mx-auto w-full max-w-[1168px] px-4 py-10 md:px-6">
        <div className="h-10 w-56 rounded-control bg-surface" />
      </div>
    );
  }

  if (session?.role !== "host") {
    return (
      <div className="mx-auto w-full max-w-[1168px] px-4 py-12 md:px-6">
        <div className="max-w-[500px]">
          <EmptyState
            title="Organiser sign in required"
            body="Sign in with an Event Organiser account to create events, configure ticket tiers, and assign gate staff."
            action={
              <Link
                href="/login?role=host&next=/host/new"
                className="type-button inline-flex h-11 items-center justify-center whitespace-nowrap rounded-control bg-accent-orange px-4 text-center text-ink-on-bright hover:bg-accent-orange-hover md:h-10"
              >
                Sign in as Event Organiser
              </Link>
            }
          />
        </div>
      </div>
    );
  }

  const updateTier = (idx: number, patch: Partial<TierDraft>) => {
    setTiers((list) => list.map((t, i) => (i === idx ? { ...t, ...patch } : t)));
    setError(null);
  };

  const addTier = () => {
    setTiers((list) => [...list, { name: "VIP", priceAda: "15", supply: "40", studentOnly: false }]);
    setError(null);
  };

  const removeTier = (idx: number) => {
    if (tiers.length <= 1) return;
    setTiers((list) => list.filter((_, i) => i !== idx));
    setError(null);
  };

  const validateStep1 = () => {
    if (!title.trim() || !dateLabel.trim() || !venue.trim()) {
      setError("Enter an event title, date & time label, and venue before continuing.");
      return false;
    }
    setError(null);
    return true;
  };

  const validateStep2 = () => {
    for (let i = 0; i < tiers.length; i += 1) {
      const t = tiers[i];
      if (!t.name.trim()) {
        setError(`Enter a name for Tier ${i + 1}.`);
        return false;
      }
      const priceAda = Number(t.priceAda);
      const supply = Number(t.supply);
      if (!Number.isFinite(priceAda) || priceAda < 2) {
        setError(`"${t.name.trim()}" must be at least 2 tADA to register on Cardano.`);
        return false;
      }
      if (!Number.isFinite(supply) || supply < 1) {
        setError(`"${t.name.trim()}" supply must be at least 1 ticket.`);
        return false;
      }
    }
    setError(null);
    return true;
  };

  const goToStep = (target: StepId) => {
    if (target < step) {
      setError(null);
      setStep(target);
      return;
    }
    if (target === 2 && validateStep1()) {
      setStep(2);
      return;
    }
    if (target === 3 && validateStep1() && validateStep2()) {
      setStep(3);
    }
  };

  const handlePublish = async () => {
    if (!validateStep1() || !validateStep2()) return;

    const cleanTitle = title.trim();
    const cleanDate = dateLabel.trim().toUpperCase();
    const cleanVenue = venue.trim();
    const slug = cleanTitle
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");

    const startMs = Date.now() + 14 * 86_400_000;
    const newEvent: EventItem = {
      id: `${slug || "event"}-${Date.now().toString(36)}`,
      title: cleanTitle,
      shortTitle: cleanTitle.slice(0, 24),
      dateLabel: cleanDate,
      startsAt: new Date(startMs).toISOString(),
      endsAt: new Date(startMs + 4 * 3_600_000).toISOString(),
      venue: cleanVenue,
      city: city.trim() || "Colombo",
      category,
      visibility,
      poster,
      doorsNote: doorsNote.trim() || undefined,
      description:
        description.trim() ||
        "Campus and live room night published on Portkey. Student caps and resale rules are enforced automatically.",
      creatorId: session.id,
      creatorName: session.name,
      creatorEmail: session.email,
      staff: [],
      tiers: parsedTiers.map((t) => ({
        id: t.id,
        name: t.name,
        priceLkr: t.priceLkr,
        supply: t.supply,
        sold: t.sold,
        studentOnly: t.studentOnly,
      })),
      rules: {
        limit: limitNum,
        limitUnit: hasStudentTier ? "student" : "person",
        capPct: capNum,
        royaltyPct: royaltyNum,
      },
      resale: [],
      royaltiesLkr: 0,
      checkedIn: 0,
    };

    setSubmitting(true);
    setError(null);
    try {
      const created = await addEvent(newEvent);
      router.push(`/host/events/${created.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save event.");
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-[1168px] px-4 pb-16 pt-6 md:px-6 md:pt-8">
      <Link href="/host" className="type-button inline-flex min-h-10 items-center gap-2 text-ink-secondary hover:text-ink-primary">
        <ArrowLeft size={16} /> Manage
      </Link>

      <div className="mt-3">
        <h1 className="type-display">New Event</h1>
        <p className="type-body mt-1 text-ink-secondary">
          Configure event details, ticket tiers, and resale protection in three steps.
        </p>
      </div>

      {/* Ruled 3-Step Sequence Strip */}
      <nav aria-label="New event steps" className="mt-6 grid grid-cols-3 divide-x divide-subtle border-y border-strong bg-surface">
        {STEPS.map((s) => {
          const active = step === s.id;
          const completed = step > s.id;
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => goToStep(s.id)}
              aria-current={active ? "step" : undefined}
              className={cx(
                "flex min-h-[54px] flex-col items-start justify-center px-3 py-2.5 text-left sm:flex-row sm:items-center sm:justify-start sm:gap-2.5 sm:px-5",
                active ? "bg-elevated text-ink-primary" : "text-ink-muted hover:bg-elevated hover:text-ink-primary",
              )}
            >
              <span
                className={cx(
                  "type-mono-micro inline-flex h-5 items-center rounded-badge px-1.5",
                  active
                    ? "bg-accent-orange text-ink-on-bright"
                    : completed
                      ? "bg-[var(--badge-green-bg)] text-[var(--badge-green-ink)]"
                      : "border border-subtle text-ink-muted",
                )}
              >
                {completed ? <Check size={11} /> : s.code}
              </span>
              <span className={cx("type-button mt-1 text-[12px] sm:mt-0 sm:text-[13px]", active && "text-ink-primary")}>
                {s.label}
              </span>
            </button>
          );
        })}
      </nav>

      {/* Main 2-column guided workflow */}
      <div className="mt-8 grid gap-8 lg:grid-cols-12">
        <section className="flex flex-col gap-6 rounded-control border border-subtle bg-surface p-5 sm:p-6 lg:col-span-7">
          {step === 1 && (
            <>
              <div>
                <h2 className="type-card-title">Basics &amp; Venue</h2>
                <p className="type-body mt-1 text-ink-secondary">
                  Where and when the event takes place, plus the poster shown on ticket stubs.
                </p>
              </div>

              <label className="flex flex-col gap-1.5">
                <span className="type-body font-medium text-ink-primary">Event title</span>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    setError(null);
                  }}
                  placeholder="Peradeniya Open Air '27"
                  className="h-11 rounded-control border border-subtle bg-canvas px-3 text-[16px] text-ink-primary placeholder:text-ink-muted focus:border-strong focus:outline-none md:h-10 md:text-[14px]"
                />
              </label>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <label className="flex flex-col gap-1.5">
                  <span className="type-body font-medium text-ink-primary">Date &amp; time label</span>
                  <input
                    type="text"
                    value={dateLabel}
                    onChange={(e) => {
                      setDateLabel(e.target.value);
                      setError(null);
                    }}
                    placeholder="SAT 16 JAN · 19:30"
                    className="type-data h-11 rounded-control border border-subtle bg-canvas px-3 uppercase text-ink-primary placeholder:text-ink-muted focus:border-strong focus:outline-none md:h-10"
                  />
                </label>
                <div className="flex flex-col gap-1.5">
                  <span className="type-body font-medium text-ink-primary">Category</span>
                  <div className="grid h-11 grid-cols-2 rounded-control border border-subtle bg-canvas p-1 md:h-10">
                    {(["Campus", "Concerts"] as const).map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setCategory(c)}
                        className={cx(
                          "type-button rounded-badge transition-colors",
                          category === c
                            ? "border border-subtle bg-surface text-ink-primary"
                            : "text-ink-muted hover:text-ink-primary",
                        )}
                      >
                        {c}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <label className="flex flex-col gap-1.5 sm:col-span-2">
                  <span className="type-body font-medium text-ink-primary">Venue</span>
                  <input
                    type="text"
                    value={venue}
                    onChange={(e) => {
                      setVenue(e.target.value);
                      setError(null);
                    }}
                    placeholder="Sarachchandra Open Air Theatre, Peradeniya"
                    className="h-11 rounded-control border border-subtle bg-canvas px-3 text-[16px] text-ink-primary placeholder:text-ink-muted focus:border-strong focus:outline-none md:h-10 md:text-[14px]"
                  />
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className="type-body font-medium text-ink-primary">City</span>
                  <input
                    type="text"
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    placeholder="Colombo"
                    className="h-11 rounded-control border border-subtle bg-canvas px-3 text-[16px] text-ink-primary placeholder:text-ink-muted focus:border-strong focus:outline-none md:h-10 md:text-[14px]"
                  />
                </label>
              </div>

              <div className="flex flex-col gap-2">
                <span className="type-body font-medium text-ink-primary">Poster artwork</span>
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  {POSTER_PRESETS.map((p) => {
                    const selected = poster === p.src;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setPoster(p.src)}
                        className={cx(
                          "flex flex-col overflow-hidden rounded-control border text-left transition-colors",
                          selected ? "border-accent-orange bg-elevated" : "border-subtle bg-canvas hover:border-strong",
                        )}
                      >
                        <div className="relative aspect-[4/3] w-full rounded-none">
                          <Image src={p.src} alt="" fill sizes="140px" className="object-cover" />
                        </div>
                        <span className="type-micro truncate px-2 py-1.5 normal-case tracking-normal text-ink-primary">
                          {p.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <label className="flex flex-col gap-1.5">
                <span className="type-body font-medium text-ink-primary">Doors &amp; gate note (optional)</span>
                <input
                  type="text"
                  value={doorsNote}
                  onChange={(e) => setDoorsNote(e.target.value)}
                  className="h-11 rounded-control border border-subtle bg-canvas px-3 text-[16px] text-ink-primary placeholder:text-ink-muted focus:border-strong focus:outline-none md:h-10 md:text-[14px]"
                />
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="type-body font-medium text-ink-primary">Description (optional)</span>
                <textarea
                  rows={3}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Four campus bands, one headliner, and acoustic sessions on the main lawn."
                  className="type-body rounded-control border border-subtle bg-canvas p-3 text-ink-primary placeholder:text-ink-muted focus:border-strong focus:outline-none"
                />
              </label>

              {error && (
                <p role="alert" className="type-body rounded-control border border-[var(--badge-red-border)] bg-[var(--badge-red-bg)] p-3 text-[13px] text-[var(--badge-red-ink)]">
                  {error}
                </p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-subtle pt-4">
                <Link
                  href="/host"
                  className="type-button inline-flex h-11 items-center justify-center whitespace-nowrap rounded-control border border-strong px-4 text-center text-ink-primary hover:bg-elevated md:h-10"
                >
                  Cancel
                </Link>
                <Button onClick={() => validateStep1() && setStep(2)}>
                  Continue to Tiers &amp; Rules <ArrowRight size={15} />
                </Button>
              </div>
            </>
          )}

          {step === 2 && (
            <>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="type-card-title">Tiers &amp; Rules</h2>
                  <p className="type-body mt-1 text-ink-secondary">
                    Set primary pricing in tADA, ticket supply, purchase caps, and secondary royalties.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={addTier}
                  className="type-button inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-control border border-strong px-3 py-1.5 text-ink-primary hover:bg-elevated"
                >
                  <Plus size={14} /> Add tier
                </button>
              </div>

              <div className="flex flex-col gap-3">
                {tiers.map((t, idx) => {
                  const adaVal = Number(t.priceAda);
                  const previewLkr = Number.isFinite(adaVal) ? adaVal * LKR_PER_ADA : 0;
                  return (
                    <div key={idx} className="flex flex-col gap-3 rounded-control border border-subtle bg-canvas p-4">
                      <div className="flex items-center justify-between gap-2">
                        <input
                          type="text"
                          aria-label={`Tier ${idx + 1} name`}
                          value={t.name}
                          onChange={(e) => updateTier(idx, { name: e.target.value })}
                          placeholder="Student GA"
                          className="h-10 flex-1 rounded-control border border-subtle bg-surface px-3 text-[14px] text-ink-primary focus:border-strong focus:outline-none"
                        />
                        {tiers.length > 1 && (
                          <button
                            type="button"
                            aria-label={`Remove ${t.name || `tier ${idx + 1}`}`}
                            onClick={() => removeTier(idx)}
                            className="flex h-10 w-10 items-center justify-center rounded-control border border-subtle bg-surface text-ink-muted hover:border-status-red hover:text-status-red"
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <label className="flex flex-col gap-1">
                          <span className="type-micro text-ink-muted">Price (tADA)</span>
                          <input
                            type="number"
                            step="0.5"
                            min="2"
                            value={t.priceAda}
                            onChange={(e) => updateTier(idx, { priceAda: e.target.value })}
                            className="type-data h-10 rounded-control border border-subtle bg-surface px-3 text-ink-primary focus:border-strong focus:outline-none"
                          />
                          <span className="type-micro normal-case tracking-normal text-ink-secondary">
                            ≈ {formatLkr(previewLkr)}
                          </span>
                        </label>
                        <label className="flex flex-col gap-1">
                          <span className="type-micro text-ink-muted">Supply</span>
                          <input
                            type="number"
                            min="1"
                            value={t.supply}
                            onChange={(e) => updateTier(idx, { supply: e.target.value })}
                            className="type-data h-10 rounded-control border border-subtle bg-surface px-3 text-ink-primary focus:border-strong focus:outline-none"
                          />
                        </label>
                      </div>

                      <label className="type-body flex cursor-pointer items-center gap-2 text-[13px] text-ink-secondary">
                        <input
                          type="checkbox"
                          checked={t.studentOnly}
                          onChange={(e) => updateTier(idx, { studentOnly: e.target.checked })}
                          className="h-4 w-4 accent-[var(--color-accent-orange)]"
                        />
                        Student-only (verified university email required)
                      </label>
                    </div>
                  );
                })}
              </div>

              <div className="flex flex-col gap-3 border-t border-subtle pt-5">
                <h3 className="type-section text-[15px]">Purchase &amp; resale rules</h3>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <label className="flex flex-col gap-1">
                    <span className="type-micro text-ink-muted">
                      {hasStudentTier ? "Limit / student" : "Limit / person"}
                    </span>
                    <input
                      type="number"
                      min="1"
                      max="10"
                      value={limit}
                      onChange={(e) => setLimit(e.target.value)}
                      className="type-data h-10 rounded-control border border-subtle bg-canvas px-3 text-ink-primary focus:border-strong focus:outline-none"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="type-micro text-ink-muted">Resale cap %</span>
                    <input
                      type="number"
                      min="100"
                      max="150"
                      value={capPct}
                      onChange={(e) => setCapPct(e.target.value)}
                      className="type-data h-10 rounded-control border border-subtle bg-canvas px-3 text-ink-primary focus:border-strong focus:outline-none"
                    />
                    {leadTier && (
                      <span className="type-micro normal-case tracking-normal text-ink-secondary">
                        Max {leadTier.name}: {formatLkr(leadResaleMaxLkr)}
                      </span>
                    )}
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="type-micro text-ink-muted">Royalty %</span>
                    <input
                      type="number"
                      min="0"
                      max="20"
                      value={royaltyPct}
                      onChange={(e) => setRoyaltyPct(e.target.value)}
                      className="type-data h-10 rounded-control border border-subtle bg-canvas px-3 text-ink-primary focus:border-strong focus:outline-none"
                    />
                  </label>
                </div>
              </div>

              {error && (
                <p role="alert" className="type-body rounded-control border border-[var(--badge-red-border)] bg-[var(--badge-red-bg)] p-3 text-[13px] text-[var(--badge-red-ink)]">
                  {error}
                </p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-subtle pt-4">
                <Button variant="outline" onClick={() => setStep(1)}>
                  <ArrowLeft size={15} /> Back
                </Button>
                <Button onClick={() => validateStep2() && setStep(3)}>
                  Continue to Review <ArrowRight size={15} />
                </Button>
              </div>
            </>
          )}

          {step === 3 && (
            <>
              <div>
                <h2 className="type-card-title">Review &amp; Publish</h2>
                <p className="type-body mt-1 text-ink-secondary">
                  Confirm event details, tier capacity, and listing visibility before saving to Manage.
                </p>
              </div>

              <div className="rounded-control border border-subtle bg-canvas p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-subtle pb-3">
                  <div>
                    <p className="type-mono-micro uppercase text-ink-secondary">{dateLabel.trim().toUpperCase()}</p>
                    <p className="type-card-title mt-1">{title.trim()}</p>
                    <p className="type-body mt-0.5 text-[13px] text-ink-secondary">
                      {venue.trim()} · {city.trim() || "Colombo"}
                    </p>
                  </div>
                  <Badge tone="neutral">{category}</Badge>
                </div>

                <ul className="divide-y divide-subtle">
                  {parsedTiers.map((t) => (
                    <li key={t.id} className="flex items-center justify-between gap-3 py-3">
                      <div>
                        <p className="type-section flex items-center gap-2 text-[14px]">
                          {t.name}
                          {t.studentOnly && <Badge tone="amber">Student</Badge>}
                        </p>
                        <p className="type-data mt-0.5 text-[12px] text-ink-muted">{t.supply} tickets</p>
                      </div>
                      <Price lkr={t.priceLkr} stacked className="items-end" />
                    </li>
                  ))}
                </ul>

                <div className="pt-2">
                  <RulesStrip
                    limit={limitNum}
                    limitUnit={hasStudentTier ? "student" : "person"}
                    capPct={capNum}
                    royaltyPct={royaltyNum}
                  />
                </div>
              </div>

              <div className="flex flex-col gap-2">
                <span className="type-body font-medium text-ink-primary">Listing visibility</span>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {(
                    [
                      {
                        id: "listed",
                        title: "Publicly listed",
                        desc: "Visible immediately to Attendee accounts for ticket sales.",
                      },
                      {
                        id: "draft",
                        title: "Unlisted draft",
                        desc: "Stays private inside Manage until you choose Publish listing.",
                      },
                    ] as const
                  ).map((opt) => {
                    const selected = visibility === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setVisibility(opt.id)}
                        className={cx(
                          "flex flex-col items-start gap-1 rounded-control border p-3.5 text-left transition-colors",
                          selected ? "border-accent-orange bg-elevated" : "border-subtle bg-canvas hover:border-strong",
                        )}
                      >
                        <span className="type-section text-[14px] text-ink-primary">{opt.title}</span>
                        <span className="type-body text-[12px] text-ink-secondary">{opt.desc}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {error && (
                <p role="alert" className="type-body rounded-control border border-[var(--badge-red-border)] bg-[var(--badge-red-bg)] p-3 text-[13px] text-[var(--badge-red-ink)]">
                  {error}
                </p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-subtle pt-4">
                <Button variant="outline" onClick={() => setStep(2)} disabled={submitting}>
                  <ArrowLeft size={15} /> Back
                </Button>
                <Button onClick={() => void handlePublish()} disabled={submitting}>
                  {submitting && <LoaderCircle size={16} className="animate-spin" />}
                  {submitting ? "Saving..." : visibility === "listed" ? "Publish event" : "Save draft"}
                </Button>
              </div>
            </>
          )}
        </section>

        {/* Right sticky event preview summary */}
        <aside className="overflow-hidden rounded-control border border-subtle bg-surface lg:sticky lg:top-20 lg:col-span-5 lg:self-start">
          <div className="relative aspect-[16/10] w-full rounded-none">
            <Image src={poster} alt="" fill sizes="(min-width: 1024px) 460px, 100vw" className="object-cover" />
            <div className="absolute left-3 top-3 flex flex-wrap gap-1.5">
              <Badge tone={visibility === "listed" ? "green" : "neutral"}>
                {visibility === "listed" ? "Listed" : "Draft"}
              </Badge>
              {hasStudentTier && <Badge tone="amber">Student tier</Badge>}
            </div>
          </div>

          <div className="flex flex-col gap-4 p-5">
            <div>
              <p className="type-mono-micro uppercase text-ink-secondary">{dateLabel.trim().toUpperCase() || "DATE TBD"}</p>
              <h2 className="type-card-title mt-1">{title.trim() || "Untitled event"}</h2>
              <p className="type-body mt-1 text-[13px] text-ink-secondary">{venue.trim() || "Venue TBD"}</p>
              <p className="type-body mt-0.5 text-[12px] text-ink-muted">Organised by {session.name}</p>
            </div>

            <div className="grid grid-cols-2 border-y border-strong py-3">
              <div>
                <MicroLabel>Total Capacity</MicroLabel>
                <p className="type-data mt-1 text-ink-primary">{totalCapacity} tickets</p>
              </div>
              <div>
                <MicroLabel>Max Primary Gross</MicroLabel>
                <div className="mt-1">
                  <Price lkr={maxGrossLkr} stacked />
                </div>
              </div>
            </div>

            <RulesStrip
              limit={limitNum}
              limitUnit={hasStudentTier ? "student" : "person"}
              capPct={capNum}
              royaltyPct={royaltyNum}
            />
          </div>
        </aside>
      </div>
    </div>
  );
}
