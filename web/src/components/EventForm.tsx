"use client";

import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { ArrowLeft, ArrowRight, Check, LoaderCircle, Plus, Trash2 } from "lucide-react";
import { Badge, Button, EmptyState, MicroLabel, Price, RulesStrip, cx } from "@/components/ui";
import { DateTimePicker } from "@/components/DateTimePicker";
import {
  LKR_PER_ADA,
  POSTER_PRESETS,
  type Category,
  type EventItem,
  type EventVisibility,
} from "@/lib/data";
import { formatLkr } from "@/lib/format";
import { useStore } from "@/lib/store";
import { addHoursLocal, eventInstant, eventTime, formatDisplayDateTime, tierDraft, tierFields, toUnits, type TierDraft } from "@/lib/event-form";
import { ApiClientError } from "@/lib/api";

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

type EventFormProps = {
  event?: EventItem;
  onCancel?: () => void;
  onSaved?: () => void;
  onFrozen?: (message: string) => void;
};

export function EventForm({ event, onCancel, onSaved, onFrozen }: EventFormProps) {
  const router = useRouter();
  const { hydrated, session, addEvent, updateEvent, eventsLoading } = useStore();

  const timeZone = event?.timeZone ?? "Asia/Colombo";
  const [step, setStep] = useState<StepId>(1);
  const [title, setTitle] = useState(event?.title ?? "");
  const [start, setStart] = useState(() => eventTime(event?.startsAt, timeZone));
  const [end, setEnd] = useState(() => eventTime(event?.endsAt, timeZone));
  const startsAt = useMemo(() => eventInstant(start, timeZone, event?.startsAt), [start, timeZone, event?.startsAt]);
  const endsAt = useMemo(() => eventInstant(end, timeZone, event?.endsAt), [end, timeZone, event?.endsAt]);
  const dateLabel = start ? (formatDisplayDateTime(start) || start.replace("T", " · ")) : "";
  const [venue, setVenue] = useState(event?.venue ?? "");
  const [city, setCity] = useState(event?.city ?? "Colombo");
  const [category, setCategory] = useState<Category>(event?.category ?? "Campus");
  const [poster, setPoster] = useState<string>(event?.poster ?? POSTER_PRESETS[0].src);
  const [doorsNote, setDoorsNote] = useState(event?.doorsNote ?? "");
  const [description, setDescription] = useState(event?.description ?? "");

  const [tiers, setTiers] = useState<TierDraft[]>(() => event?.tiers.map(tierDraft) ?? INITIAL_TIERS);
  const [capPct, setCapPct] = useState(String(event?.rules.capPct ?? 105));
  const [royaltyPct, setRoyaltyPct] = useState(String(event?.rules.royaltyPct ?? 5));
  const [visibility, setVisibility] = useState<EventVisibility>(event?.visibility ?? "listed");
  const [createdId, setCreatedId] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsedTiers = useMemo(
    () =>
      tiers.map((t, idx) => {
        const priceAda = Number(t.priceAda);
        const supply = Number(t.supply);
        return {
          id: t.id ?? `new-${idx}`,
          name: t.name.trim() || `Tier ${idx + 1}`,
          priceAda: t.priceAda,
          priceLkr: Number.isFinite(priceAda) && priceAda > 0 ? priceAda * LKR_PER_ADA : 0,
          supply: Number.isInteger(supply) && supply > 0 ? supply : 0,
          studentOnly: t.studentOnly,
        };
      }),
    [tiers],
  );

  const hasStudentTier = parsedTiers.some((t) => t.studentOnly);
  const limitNum = 1;
  const capNum = Number(capPct);
  const royaltyNum = Number(royaltyPct);
  const totalCapacity = parsedTiers.reduce((s, t) => s + t.supply, 0);
  const maxGrossLkr = parsedTiers.reduce((s, t) => s + t.supply * t.priceLkr, 0);
  const leadTier = parsedTiers[0];
  const leadResaleMaxLkr = leadTier ? Math.round((leadTier.priceLkr * capNum) / 100) : 0;

  if (!hydrated || eventsLoading) {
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
    if (!title.trim() || !venue.trim() || !city.trim() || !description.trim()) {
      setError("Enter the title, venue, city and description.");
      return false;
    }
    if (!startsAt || !endsAt || Date.parse(startsAt) >= Date.parse(endsAt)) {
      setError("Enter valid dates and times. The event must end after it starts.");
      return false;
    }
    setError(null);
    return true;
  };

  const validateStep2 = () => {
    const names = new Set<string>();
    for (const tier of tiers) {
      const { name, priceLovelace, supply } = tierFields(tier);
      const key = name.normalize("NFC").toLowerCase();
      if (!name || names.has(key)) {
        setError("Give each tier a unique name.");
        return false;
      }
      names.add(key);
      if (!Number.isSafeInteger(priceLovelace) || priceLovelace < 2_000_000) {
        setError(`"${name}" must cost at least 2 tADA with up to six decimal places.`);
        return false;
      }
      if (!Number.isInteger(supply) || supply < 1 || supply > 1_000_000) {
        setError(`"${name}" needs a whole number of tickets between 1 and 1,000,000.`);
        return false;
      }
    }
    if (!Number.isFinite(toUnits(capPct, 2)) || capNum < 100 || capNum > 150 ||
        !Number.isFinite(toUnits(royaltyPct, 2)) || royaltyNum < 0 || royaltyNum > 20) {
      setError("Enter a resale cap of 100–150% and a royalty of 0–20%, with up to two decimal places.");
      return false;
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

  const handleSave = async () => {
    if (submitting || createdId || !validateStep1() || !validateStep2() || !startsAt || !endsAt) return;
    const fields = {
      title: title.trim(), description: description.trim(), venue: venue.trim(), city: city.trim(),
      category, poster, doorsNote: doorsNote.trim(), timeZone,
      startsAt, endsAt,
      resaleCapBps: toUnits(capPct, 2), royaltyBps: toUnits(royaltyPct, 2),
      tiers: tiers.map(tierFields),
    };
    setSubmitting(true);
    try {
      if (event) {
        await updateEvent(event.id, fields);
        onSaved?.();
      } else {
        const { id, publishError } = await addEvent(fields, visibility);
        setCreatedId(id);
        if (publishError) {
          setError(`Event saved. Listing could not be confirmed. ${publishError}`);
        } else if (onSaved) {
          onSaved();
        } else {
          router.push(`/host/events/${id}`);
        }
      }
    } catch (err) {
      if (err instanceof ApiClientError && err.code === "EVENT_SETTINGS_FROZEN" && onFrozen) {
        onFrozen(err.message);
      } else {
        setError(err instanceof Error ? err.message : "Could not save event.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  const cancel = () => onCancel ? onCancel() : router.push("/host");

  return (
    <div className="mx-auto w-full max-w-[1168px] px-4 pb-16 pt-6 [overflow-wrap:anywhere] md:px-6 md:pt-8">
      <button type="button" disabled={submitting} onClick={cancel}
        className="type-button inline-flex min-h-10 items-center gap-2 text-ink-secondary hover:text-ink-primary">
        <ArrowLeft size={16} /> {event ? "Cancel" : "Manage"}
      </button>

      <div className="mt-3">
        <h1 className="type-display">{event ? "Edit Event" : "New Event"}</h1>
        <p className="type-body mt-1 text-ink-secondary">
          Configure event details, ticket tiers, and resale protection in three steps.
        </p>
      </div>

      {/* Ruled 3-Step Sequence Strip */}
      <nav aria-label="Event steps" className="mt-6 grid grid-cols-3 divide-x divide-subtle border-y border-strong bg-surface">
        {STEPS.map((s) => {
          const active = step === s.id;
          const completed = step > s.id;
          return (
            <button
              key={s.id}
              type="button"
              disabled={submitting || !!createdId}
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
                {event && s.id === 3 ? "Review & Save" : s.label}
              </span>
            </button>
          );
        })}
      </nav>

      {/* Main 2-column guided workflow */}
      <div className="mt-8 grid grid-cols-1 gap-8 lg:grid-cols-12">
        <section className="flex min-w-0 flex-col gap-6 rounded-control border border-subtle bg-surface p-5 sm:p-6 lg:col-span-7">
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
                  maxLength={120} value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    setError(null);
                  }}
                  placeholder="Peradeniya Open Air '27"
                  className="h-11 min-w-0 rounded-control border border-field bg-canvas px-3 text-[16px] text-ink-primary focus:border-strong md:h-10 md:text-[14px]"
                />
              </label>

              <fieldset className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
                <legend className="type-micro mb-2 text-ink-muted">Event time · {timeZone}</legend>
                <DateTimePicker
                  label="Starts"
                  value={start}
                  defaultTime="19:00"
                  onChange={(nextStart) => {
                    setStart(nextStart);
                    if (!end && nextStart) {
                      setEnd(addHoursLocal(nextStart, 3));
                    }
                    setError(null);
                  }}
                />
                <DateTimePicker
                  label="Ends"
                  value={end}
                  defaultTime="22:30"
                  minDateTime={start || undefined}
                  onChange={(nextEnd) => {
                    setEnd(nextEnd);
                    setError(null);
                  }}
                />
              </fieldset>

              <div>
                <div className="flex flex-col gap-1.5">
                  <span className="type-body font-medium text-ink-primary">Category</span>
                  <div className="grid h-11 grid-cols-2 rounded-control border border-field bg-canvas p-1 md:h-10">
                    {(["Campus", "Concerts"] as const).map((c) => (
                      <button
                        key={c}
                        type="button"
                        aria-pressed={category === c}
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
                    maxLength={200} value={venue}
                    onChange={(e) => {
                      setVenue(e.target.value);
                      setError(null);
                    }}
                    placeholder="Sarachchandra Open Air Theatre, Peradeniya"
                    className="h-11 min-w-0 rounded-control border border-field bg-canvas px-3 text-[16px] text-ink-primary focus:border-strong md:h-10 md:text-[14px]"
                  />
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className="type-body font-medium text-ink-primary">City</span>
                  <input
                    type="text"
                    maxLength={100} value={city}
                    onChange={(e) => setCity(e.target.value)}
                    placeholder="Colombo"
                    className="h-11 min-w-0 rounded-control border border-field bg-canvas px-3 text-[16px] text-ink-primary focus:border-strong md:h-10 md:text-[14px]"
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
                        aria-pressed={selected}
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
                  maxLength={300} value={doorsNote}
                  onChange={(e) => setDoorsNote(e.target.value)}
                  className="h-11 min-w-0 rounded-control border border-field bg-canvas px-3 text-[16px] text-ink-primary focus:border-strong md:h-10 md:text-[14px]"
                />
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="type-body font-medium text-ink-primary">Description</span>
                <textarea
                  rows={3}
                  maxLength={5000} value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Four campus bands, one headliner, and acoustic sessions on the main lawn."
                  className="type-body min-w-0 rounded-control border border-field bg-canvas p-3 text-ink-primary focus:border-strong"
                />
              </label>

              {error && (
                <p role="alert" className="type-body rounded-control border border-[var(--badge-red-border)] bg-[var(--badge-red-bg)] p-3 text-[13px] text-[var(--badge-red-ink)]">
                  {error}
                </p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-subtle pt-4">
                <Button variant="outline" onClick={cancel}>Cancel</Button>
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
                  disabled={tiers.length >= 20}
                  onClick={addTier}
                  className="type-button disabled:cursor-not-allowed disabled:border-subtle disabled:text-ink-muted inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-control border border-strong px-3 py-1.5 text-ink-primary hover:bg-elevated"
                >
                  <Plus size={14} /> Add tier
                </button>
              </div>

              <div className="flex flex-col gap-3">
                {tiers.map((t, idx) => {
                  const adaVal = Number(t.priceAda);
                  const previewLkr = Number.isFinite(adaVal) ? adaVal * LKR_PER_ADA : 0;
                  return (
                    <div key={t.id ?? idx} className="flex flex-col gap-3 rounded-control border border-subtle bg-canvas p-4">
                      <div className="flex items-center justify-between gap-2">
                        <input
                          type="text"
                          aria-label={`Tier ${idx + 1} name`}
                          maxLength={80} value={t.name}
                          onChange={(e) => updateTier(idx, { name: e.target.value })}
                          placeholder="Student GA"
                          className="h-10 min-w-0 flex-1 rounded-control border border-field bg-surface px-3 text-[14px] text-ink-primary focus:border-strong"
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
                            step="0.000001"
                            min="2"
                            value={t.priceAda}
                            onChange={(e) => updateTier(idx, { priceAda: e.target.value })}
                            className="type-data h-10 w-full min-w-0 rounded-control border border-field bg-surface px-3 text-ink-primary focus:border-strong"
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
                            max="1000000" value={t.supply}
                            onChange={(e) => updateTier(idx, { supply: e.target.value })}
                            className="type-data h-10 w-full min-w-0 rounded-control border border-field bg-surface px-3 text-ink-primary focus:border-strong"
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
                    <span className="type-micro text-ink-muted">Student claim limit (fixed)</span>
                    <input
                      type="number"
                      readOnly
                      value={limitNum}
                      className="type-data h-10 w-full min-w-0 rounded-control border border-subtle bg-elevated px-3 text-ink-secondary"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="type-micro text-ink-muted">Resale cap %</span>
                    <input
                      type="number"
                      min="100"
                      max="150"
                      step="0.01" value={capPct}
                      onChange={(e) => setCapPct(e.target.value)}
                      className="type-data h-10 w-full min-w-0 rounded-control border border-field bg-canvas px-3 text-ink-primary focus:border-strong"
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
                      step="0.01" value={royaltyPct}
                      onChange={(e) => setRoyaltyPct(e.target.value)}
                      className="type-data h-10 w-full min-w-0 rounded-control border border-field bg-canvas px-3 text-ink-primary focus:border-strong"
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
                <h2 className="type-card-title">{event ? "Review & Save" : "Review & Publish"}</h2>
                <p className="type-body mt-1 text-ink-secondary">
                  Confirm event details, ticket capacity and sale terms before saving.
                </p>
              </div>

              <div className="rounded-control border border-subtle bg-canvas p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-subtle pb-3">
                  <div>
                    <p className="type-mono-micro uppercase text-ink-secondary">{dateLabel} – {end.replace("T", " · ")} ({timeZone})</p>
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
                        <p className="type-section flex flex-wrap items-center gap-2 text-[14px]">
                          {t.name}
                          {t.studentOnly && <Badge tone="amber">Student</Badge>}
                        </p>
                        <p className="type-data mt-0.5 text-[12px] text-ink-muted">{t.supply} tickets</p>
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="type-data">{t.priceAda} tADA</p>
                        <p className="type-mono-micro text-ink-muted">≈ {formatLkr(t.priceLkr)}</p>
                      </div>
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

              {!event && !createdId && (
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
                          aria-pressed={selected}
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
              )}

              {error && (
                <p role="alert" className="type-body rounded-control border border-[var(--badge-red-border)] bg-[var(--badge-red-bg)] p-3 text-[13px] text-[var(--badge-red-ink)]">
                  {error}
                </p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-subtle pt-4">
                {createdId ? (
                  <Link href={`/host/events/${createdId}`} className="type-button text-accent-blue underline">Manage saved event</Link>
                ) : (
                  <>
                    <Button variant="outline" onClick={() => setStep(2)} disabled={submitting}>
                      <ArrowLeft size={15} /> Back
                    </Button>
                    <Button onClick={() => void handleSave()} disabled={submitting}>
                      {submitting && <LoaderCircle size={16} className="animate-spin" />}
                      {submitting ? "Saving..." : event ? "Save changes" : visibility === "listed" ? "Publish event" : "Save draft"}
                    </Button>
                  </>
                )}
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
