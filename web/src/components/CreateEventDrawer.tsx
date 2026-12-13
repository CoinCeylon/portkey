"use client";

import Image from "next/image";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { LKR_PER_ADA, POSTER_PRESETS, type Category, type EventItem, type EventVisibility } from "@/lib/data";
import { formatLkr } from "@/lib/format";
import { useStore } from "@/lib/store";
import { Button, Drawer, cx } from "./ui";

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

export function CreateEventDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { addEvent, session } = useStore();
  const [title, setTitle] = useState("");
  const [dateLabel, setDateLabel] = useState("SAT 16 JAN · 19:30");
  const [venue, setVenue] = useState("");
  const [city, setCity] = useState("Colombo");
  const [category, setCategory] = useState<Category>("Campus");
  const [visibility, setVisibility] = useState<EventVisibility>("listed");
  const [poster, setPoster] = useState<string>(POSTER_PRESETS[0].src);
  const [description, setDescription] = useState("");
  const [tiers, setTiers] = useState<TierDraft[]>(INITIAL_TIERS);
  const [limit, setLimit] = useState("1");
  const [capPct, setCapPct] = useState("105");
  const [royaltyPct, setRoyaltyPct] = useState("5");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setTitle("");
    setDateLabel("SAT 16 JAN · 19:30");
    setVenue("");
    setCity("Colombo");
    setCategory("Campus");
    setVisibility("listed");
    setPoster(POSTER_PRESETS[0].src);
    setDescription("");
    setTiers(INITIAL_TIERS);
    setLimit("1");
    setCapPct("105");
    setRoyaltyPct("5");
    setError(null);
  };

  const updateTier = (idx: number, patch: Partial<TierDraft>) => {
    setTiers((list) => list.map((t, i) => (i === idx ? { ...t, ...patch } : t)));
  };

  const addTier = () => {
    setTiers((list) => [...list, { name: "VIP", priceAda: "15", supply: "40", studentOnly: false }]);
  };

  const removeTier = (idx: number) => {
    if (tiers.length <= 1) return;
    setTiers((list) => list.filter((_, i) => i !== idx));
  };

  const submit = async () => {
    const cleanTitle = title.trim();
    const cleanVenue = venue.trim();
    const cleanDate = dateLabel.trim().toUpperCase();
    if (!cleanTitle || !cleanVenue || !cleanDate) {
      setError("Enter a title, date, and venue.");
      return;
    }

    if (tiers.some((tier) => !Number.isFinite(Number(tier.priceAda)) || Number(tier.priceAda) < 2)) {
      setError("Cardano registration requires at least 2 tADA per ticket tier.");
      return;
    }

    const parsedTiers = tiers.map((t, idx) => {
      const priceAda = Number(t.priceAda);
      const supply = Number(t.supply);
      return {
        id: `${t.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "tier"}-${idx}`,
        name: t.name.trim() || `Tier ${idx + 1}`,
        priceLkr: Math.max(100, Math.round((Number.isFinite(priceAda) ? priceAda : 5) * LKR_PER_ADA)),
        supply: Math.max(1, Math.round(Number.isFinite(supply) ? supply : 50)),
        sold: 0,
        studentOnly: t.studentOnly,
      };
    });

    const slug = cleanTitle
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");

    const hasStudentTier = parsedTiers.some((t) => t.studentOnly);
    const startMs = Date.now() + 14 * 86_400_000;
    const startsAt = new Date(startMs).toISOString();
    const endsAt = new Date(startMs + 4 * 3_600_000).toISOString();

    const newEvent: EventItem = {
      id: `${slug || "event"}-${Date.now().toString(36)}`,
      title: cleanTitle,
      shortTitle: cleanTitle.slice(0, 24),
      dateLabel: cleanDate,
      startsAt,
      endsAt,
      venue: cleanVenue,
      city: city.trim() || "Colombo",
      category,
      visibility,
      poster,
      description:
        description.trim() ||
        "Campus and live room night published on Portkey. Student caps and resale rules are enforced automatically.",
      creatorId: session?.id ?? "org-kelaniya",
      creatorName: session?.name ?? "Organizer",
      creatorEmail: session?.email ?? "host@portkey.lk",
      staff: [],
      tiers: parsedTiers,
      rules: {
        limit: Math.max(1, Math.round(Number(limit) || 1)),
        limitUnit: hasStudentTier ? "student" : "person",
        capPct: Math.max(100, Math.min(150, Math.round(Number(capPct) || 105))),
        royaltyPct: Math.max(0, Math.min(20, Math.round(Number(royaltyPct) || 5))),
      },
      resale: [],
      royaltiesLkr: 0,
      checkedIn: 0,
    };

    setSubmitting(true);
    try {
      await addEvent(newEvent);
      reset();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save event.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Create event"
      footer={
        <Button block onClick={() => void submit()} disabled={submitting}>
          {submitting ? "Saving..." : visibility === "listed" ? "Publish event" : "Save draft"}
        </Button>
      }
    >
      <div className="flex flex-col gap-5">
        <label className="flex flex-col gap-2">
          <span className="type-body font-medium text-ink-primary">Event title</span>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Peradeniya Open Air '27"
            className="type-body h-11 rounded-control border border-subtle bg-canvas px-3 text-ink-primary placeholder:text-ink-muted focus:border-strong focus:outline-none"
          />
        </label>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <label className="flex flex-col gap-2">
            <span className="type-body font-medium text-ink-primary">Date &amp; time</span>
            <input
              type="text"
              value={dateLabel}
              onChange={(e) => setDateLabel(e.target.value)}
              placeholder="SAT 16 JAN · 19:30"
              className="type-data h-11 rounded-control border border-subtle bg-canvas px-3 uppercase text-ink-primary placeholder:text-ink-muted focus:border-strong focus:outline-none"
            />
          </label>
          <div className="flex flex-col gap-2">
            <span className="type-body font-medium text-ink-primary">Category</span>
            <div className="grid h-11 grid-cols-2 rounded-control border border-subtle bg-canvas p-1">
              {(["Campus", "Concerts"] as const).map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setCategory(c)}
                  className={cx(
                    "type-button rounded-badge transition-colors",
                    category === c ? "bg-elevated text-ink-primary" : "text-ink-muted hover:text-ink-secondary",
                  )}
                >
                  {c}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <label className="flex flex-col gap-2 sm:col-span-2">
            <span className="type-body font-medium text-ink-primary">Venue</span>
            <input
              type="text"
              value={venue}
              onChange={(e) => setVenue(e.target.value)}
              placeholder="Sarachchandra Open Air Theatre, Peradeniya"
              className="type-body h-11 rounded-control border border-subtle bg-canvas px-3 text-ink-primary placeholder:text-ink-muted focus:border-strong focus:outline-none"
            />
          </label>
          <label className="flex flex-col gap-2">
            <span className="type-body font-medium text-ink-primary">City</span>
            <input
              type="text"
              value={city}
              onChange={(e) => setCity(e.target.value)}
              placeholder="Colombo"
              className="type-body h-11 rounded-control border border-subtle bg-canvas px-3 text-ink-primary placeholder:text-ink-muted focus:border-strong focus:outline-none"
            />
          </label>
        </div>

        {/* Poster preset selector */}
        <div className="flex flex-col gap-2">
          <span className="type-body font-medium text-ink-primary">Poster</span>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {POSTER_PRESETS.map((p) => {
              const selected = poster === p.src;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setPoster(p.src)}
                  className={cx(
                    "flex flex-col overflow-hidden rounded-control border text-left transition-colors",
                    selected ? "border-accent-orange bg-surface" : "border-subtle bg-canvas hover:border-strong",
                  )}
                >
                  <div className="relative aspect-[4/3] w-full rounded-none">
                    <Image src={p.src} alt="" fill sizes="100px" className="object-cover" />
                  </div>
                  <span className="type-micro truncate px-2 py-1.5 normal-case tracking-normal text-ink-secondary">
                    {p.label}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Ticket Tiers */}
        <div className="flex flex-col gap-3 border-t border-subtle pt-4">
          <div className="flex items-center justify-between">
            <span className="type-section text-[14px]">Ticket tiers</span>
            <button
              type="button"
              onClick={addTier}
              className="type-button inline-flex items-center gap-1 text-accent-blue hover:underline"
            >
              <Plus size={14} /> Add tier
            </button>
          </div>

          {tiers.map((t, idx) => {
            const adaVal = Number(t.priceAda);
            const previewLkr = Number.isFinite(adaVal) ? adaVal * LKR_PER_ADA : 0;
            return (
              <div key={idx} className="flex flex-col gap-3 rounded-control border border-subtle bg-surface p-3">
                <div className="flex items-center justify-between gap-2">
                  <input
                    type="text"
                    aria-label="Tier name"
                    value={t.name}
                    onChange={(e) => updateTier(idx, { name: e.target.value })}
                    placeholder="Student GA"
                    className="type-body h-9 flex-1 rounded-control border border-subtle bg-canvas px-3 text-ink-primary focus:border-strong focus:outline-none"
                  />
                  {tiers.length > 1 && (
                    <button
                      type="button"
                      aria-label="Remove tier"
                      onClick={() => removeTier(idx)}
                      className="flex h-9 w-9 items-center justify-center rounded-control border border-subtle text-ink-muted hover:border-strong hover:text-status-red"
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
                      className="type-data h-9 rounded-control border border-subtle bg-canvas px-3 text-ink-primary focus:border-strong focus:outline-none"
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
                      className="type-data h-9 rounded-control border border-subtle bg-canvas px-3 text-ink-primary focus:border-strong focus:outline-none"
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
                  Student-only (uni email required)
                </label>
              </div>
            );
          })}
        </div>

        {/* Rules */}
        <div className="flex flex-col gap-3 border-t border-subtle pt-4">
          <span className="type-section text-[14px]">Rules</span>
          <div className="grid grid-cols-3 gap-2">
            <label className="flex flex-col gap-1">
              <span className="type-micro text-ink-muted">Limit / student</span>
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

        <div className="flex flex-col gap-2">
          <span className="type-body font-medium text-ink-primary">Listing visibility</span>
          <div className="grid h-11 grid-cols-2 rounded-control border border-subtle bg-canvas p-1">
            {(
              [
                { id: "listed", label: "Publicly listed" },
                { id: "draft", label: "Unlisted draft" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setVisibility(opt.id)}
                className={cx(
                  "type-button rounded-badge transition-colors",
                  visibility === opt.id ? "bg-surface text-ink-primary border border-subtle" : "text-ink-muted hover:text-ink-secondary",
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <label className="flex flex-col gap-2">
          <span className="type-body font-medium text-ink-primary">Notes (optional)</span>
          <textarea
            rows={2}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Doors open at 18:30. Bring a mat for the lawn."
            className="type-body rounded-control border border-subtle bg-canvas p-3 text-ink-primary placeholder:text-ink-muted focus:border-strong focus:outline-none"
          />
        </label>

        {error && <p className="type-body text-status-red">{error}</p>}
      </div>
    </Drawer>
  );
}
