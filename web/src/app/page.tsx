"use client";

import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { Compass, GraduationCap, Music, Repeat, Search, Ticket, X } from "lucide-react";
import { RoleSelection } from "@/app/login/LoginClient";
import { EventCard } from "@/components/EventCard";
import { Badge, SelectMenu, cx } from "@/components/ui";
import { minPriceLkr } from "@/lib/data";
import { useStore } from "@/lib/store";

const CATEGORIES = [
  { id: "All", label: "All", icon: Compass },
  { id: "Campus", label: "Campus", icon: GraduationCap },
  { id: "Concerts", label: "Concerts", icon: Music },
  { id: "Under 2k", label: "Under 2k", icon: Ticket },
  { id: "Resale", label: "Resale", icon: Repeat },
] as const;

const TABS = [
  { id: "all", label: "All" },
  { id: "student", label: "Student" },
  { id: "dec", label: "Dec" },
  { id: "jan", label: "Jan" },
] as const;

type CatFilter = (typeof CATEGORIES)[number]["id"];
type TabFilter = (typeof TABS)[number]["id"];

export default function EventsPage() {
  const router = useRouter();
  const { events, session, guestBrowsing, hydrated } = useStore();
  const [cat, setCat] = useState<CatFilter>("All");
  const [city, setCity] = useState<string>("All");
  const [tab, setTab] = useState<TabFilter>("all");
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!hydrated || !session) return;
    if (session.role === "host") router.replace("/host");
    else if (session.role === "scan") router.replace("/scan");
  }, [hydrated, session, router]);

  const listedEvents = useMemo(() => events.filter((e) => e.visibility !== "draft"), [events]);

  const cities = useMemo(() => {
    const uniq = Array.from(new Set(listedEvents.map((e) => e.city)));
    return ["All", ...uniq];
  }, [listedEvents]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return listedEvents.filter((e) => {
      if (cat === "Campus" && e.category !== "Campus") return false;
      if (cat === "Concerts" && e.category !== "Concerts") return false;
      if (cat === "Under 2k" && minPriceLkr(e) >= 2000) return false;
      if (cat === "Resale" && e.resale.length === 0) return false;

      if (city !== "All" && e.city !== city) return false;

      if (tab === "student" && !e.tiers.some((t) => t.studentOnly)) return false;
      if (tab === "dec" && !e.dateLabel.includes("DEC")) return false;
      if (tab === "jan" && !e.dateLabel.includes("JAN")) return false;

      if (q) {
        const hay = `${e.title} ${e.venue} ${e.city} ${e.creatorName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [listedEvents, cat, city, tab, query]);

  // Show minimal shell until localStorage session hydrates so returning users don't flash.
  if (!hydrated) {
    return (
      <div className="mx-auto w-full max-w-[1168px] px-4 py-8 md:px-6">
        <div className="h-[260px] w-full rounded-control border border-subtle bg-surface" />
      </div>
    );
  }

  // Organiser and Gate Scanner accounts must use their own workspace routes, not Attendee discovery.
  if (session?.role === "host" || session?.role === "scan") {
    return (
      <div className="mx-auto w-full max-w-[1168px] px-4 py-8 md:px-6">
        <div className="rounded-control border border-subtle bg-surface p-6">
          <p className="type-body text-ink-secondary">
            Opening your {session.role === "host" ? "Manage" : "Gate Scanner"} workspace…
          </p>
        </div>
      </div>
    );
  }

  // First-time visitors start on the 3-role selection screen before entering a workspace.
  if (!session && !guestBrowsing) {
    return <RoleSelection />;
  }

  const featured = listedEvents[0];
  const locationTitle = city === "All" ? "Sri Lanka" : city;

  return (
    <div className="mx-auto w-full max-w-[1168px] px-4 pb-16 md:px-6">
      {/* Featured Concert Hero Banner (full-bleed photo + opaque paper placard) */}
      {featured && (
        <section className="relative -mx-4 overflow-hidden border-b border-strong sm:mx-0 sm:mt-6 sm:rounded-control sm:border">
          <div className="relative flex min-h-[280px] w-full items-end p-4 sm:min-h-[320px] sm:p-6">
            <Image
              src={featured.poster}
              alt=""
              fill
              priority
              sizes="(min-width: 1168px) 1120px, 100vw"
              className="object-cover"
            />
            <div className="relative z-10 w-full max-w-[500px] rounded-control border border-strong bg-canvas p-4 sm:p-6">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="amber">Campus headliner</Badge>
                <span className="type-mono-micro uppercase text-ink-secondary">{featured.dateLabel}</span>
              </div>
              <h1 className="type-display mt-3 sm:text-[42px] sm:leading-[46px]">
                Live nights, fair tickets.
              </h1>
              <p className="type-body mt-2 max-w-[420px] text-ink-secondary">
                One ticket per verified student. Capped resale. Live gate QR.
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-3">
                <Link
                  href={`/events/${featured.id}`}
                  className="type-button inline-flex h-11 items-center justify-center whitespace-nowrap rounded-control bg-accent-orange px-4 text-center text-ink-on-bright transition-colors hover:bg-accent-orange-hover md:h-10"
                >
                  Get tickets · {featured.shortTitle}
                </Link>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Tactile Circular Category Icons (mobile-first icon picker) */}
      <section aria-label="Event categories" className="border-b border-subtle py-5">
        <div className="grid grid-cols-5 gap-2 sm:flex sm:flex-wrap sm:gap-6">
          {CATEGORIES.map((c) => {
            const Icon = c.icon;
            const active = cat === c.id;
            return (
              <button
                key={c.id}
                type="button"
                aria-pressed={active}
                onClick={() => setCat(c.id)}
                className="group flex flex-col items-center gap-2 text-center"
              >
                <span
                  className={cx(
                    "flex h-12 w-12 items-center justify-center rounded-full border transition-colors",
                    active
                      ? "border-strong bg-accent-orange text-ink-on-bright"
                      : "border-subtle bg-surface text-ink-primary group-hover:border-strong",
                  )}
                >
                  <Icon size={20} strokeWidth={1.75} />
                </span>
                <span
                  className={cx(
                    "text-[12px] font-medium leading-[15px]",
                    active ? "text-ink-primary" : "text-ink-secondary",
                  )}
                >
                  {c.label}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Location Switcher + Search Row */}
      <section className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <span className="type-body text-ink-secondary">Browsing events in</span>
          <SelectMenu
            variant="inline"
            ariaLabel="Filter by location"
            value={city}
            onChange={setCity}
            options={cities.map((c) => ({
              value: c,
              label: c === "All" ? "All Sri Lanka" : c,
            }))}
          />
        </div>

        <div className="relative w-full sm:w-72">
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-muted" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search events or venues…"
            className="h-11 w-full rounded-control border border-subtle bg-surface pl-9 pr-9 text-[16px] text-ink-primary placeholder:text-ink-muted focus:border-strong focus:outline-none md:h-10 md:text-[14px]"
          />
          {query && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => setQuery("")}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-ink-muted hover:text-ink-primary"
            >
              <X size={14} />
            </button>
          )}
        </div>
      </section>

      {/* Underline Filter Tabs */}
      <div
        role="tablist"
        aria-label="Schedule filters"
        className="no-scrollbar -mx-4 flex overflow-x-auto border-b border-subtle px-4 md:mx-0 md:px-0"
      >
        {TABS.map((t) => {
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              role="tab"
              aria-selected={active}
              onClick={() => setTab(t.id)}
              className={cx(
                "type-button -mb-px h-11 shrink-0 border-b-2 px-3 transition-colors sm:px-4",
                active ? "border-accent-blue text-ink-primary" : "border-transparent text-ink-muted hover:text-ink-secondary",
              )}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      {/* Event Grid */}
      <section className="pt-6">
        <div className="mb-5 flex items-baseline justify-between gap-3">
          <h2 className="font-display text-[24px] font-semibold leading-[28px] tracking-[-0.02em]">
            Events in {locationTitle}
          </h2>
          <span className="type-data text-ink-muted">{visible.length} shown</span>
        </div>

        {visible.length === 0 ? (
          <div className="rounded-control border border-subtle bg-surface p-6">
            <p className="type-section">No matching events</p>
            <p className="type-body mt-1 text-ink-secondary">Try switching category, city, or search terms.</p>
            <button
              type="button"
              onClick={() => {
                setCat("All");
                setCity("All");
                setTab("all");
                setQuery("");
              }}
              className="type-button mt-4 text-accent-blue hover:underline"
            >
              Reset filters
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {visible.map((e) => (
              <EventCard key={e.id} event={e} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
