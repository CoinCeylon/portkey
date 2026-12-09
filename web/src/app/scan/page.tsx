"use client";

import Link from "next/link";
import { Camera, Check, ChevronDown, TriangleAlert, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Button, EmptyState, cx } from "@/components/ui";
import { useStore, type ScanEntry, type ScanStatus } from "@/lib/store";

export default function ScanPage() {
  const { role, events, scans, recordScan } = useStore();
  const [eventId, setEventId] = useState(events[0]?.id ?? "kelaniya-night-26");
  const [verdict, setVerdict] = useState<ScanEntry | null>(null);

  const selectedEvent = events.find((e) => e.id === eventId) ?? events[0];
  const totalSold = selectedEvent?.tiers.reduce((s, t) => s + t.sold, 0) ?? 0;

  // Auto-dismiss full-screen verdict after 2.5s.
  useEffect(() => {
    if (!verdict) return;
    const t = window.setTimeout(() => setVerdict(null), 2500);
    return () => window.clearTimeout(t);
  }, [verdict]);

  if (role !== "scan" && role !== "host") {
    return (
      <div className="mx-auto w-full max-w-[1168px] px-4 py-12 md:px-6">
        <div className="max-w-[480px]">
          <EmptyState
            title="Scanner access required"
            body="Switch to the Scan demo role to check rotating gate passes and inspect live check-in verdicts."
            action={
              <Link
                href="/login?role=scan&next=/scan"
                className="type-button inline-flex h-10 items-center justify-center rounded-control bg-accent-orange px-4 text-ink-on-bright hover:bg-accent-orange-hover"
              >
                Sign in as Door Staff
              </Link>
            }
          />
        </div>
      </div>
    );
  }

  const trigger = (status: ScanStatus) => {
    if (!selectedEvent) return;
    const entry = recordScan(selectedEvent.id, status);
    setVerdict(entry);
  };

  return (
    <div className="mx-auto flex w-full max-w-[1168px] flex-col items-center px-4 pb-16 pt-6 md:px-6 md:pt-10">
      {/* Compact top bar */}
      <div className="flex w-full max-w-[560px] flex-wrap items-center justify-between gap-3 border-b border-subtle pb-4">
        <div className="relative min-w-0 flex-1">
          <select
            aria-label="Select event to scan"
            value={selectedEvent?.id ?? ""}
            onChange={(e) => setEventId(e.target.value)}
            className="type-button h-10 w-full appearance-none rounded-control border border-subtle bg-elevated pl-3 pr-9 text-ink-primary focus:border-strong focus:outline-none"
          >
            {events.map((e) => (
              <option key={e.id} value={e.id}>
                {e.shortTitle}
              </option>
            ))}
          </select>
          <ChevronDown size={14} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-ink-muted" />
        </div>

        <div className="type-data inline-flex h-10 shrink-0 items-center gap-2 rounded-control border border-subtle bg-surface px-3 text-ink-primary">
          <span className="h-2 w-2 rounded-full bg-status-green" aria-hidden />
          {selectedEvent?.checkedIn ?? 0} / {totalSold} in
        </div>
      </div>

      {/* Viewfinder container */}
      <div className="relative mt-6 flex aspect-square w-full max-w-[380px] flex-col items-center justify-center rounded-control border border-subtle bg-surface p-8">
        {/* Sharp 2px #F5F2EB corner brackets */}
        <span aria-hidden className="absolute left-6 top-6 h-7 w-7 border-l-2 border-t-2 border-ink-primary" />
        <span aria-hidden className="absolute right-6 top-6 h-7 w-7 border-r-2 border-t-2 border-ink-primary" />
        <span aria-hidden className="absolute bottom-6 left-6 h-7 w-7 border-b-2 border-l-2 border-ink-primary" />
        <span aria-hidden className="absolute bottom-6 right-6 h-7 w-7 border-b-2 border-r-2 border-ink-primary" />

        <div className="flex flex-col items-center gap-2 text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-control border border-strong bg-elevated text-ink-secondary">
            <Camera size={22} />
          </span>
          <p className="type-micro mt-2 text-ink-secondary">Gate A · Ready</p>
          <p className="type-body text-[13px] text-ink-muted">Hold attendee&apos;s live QR inside the frame</p>
        </div>
      </div>

      {/* 3 demo trigger buttons */}
      <div className="mt-4 grid w-full max-w-[560px] grid-cols-1 gap-2 sm:grid-cols-3">
        <Button variant="outline" className="whitespace-nowrap px-3" onClick={() => trigger("valid")}>
          Simulate Valid
        </Button>
        <Button variant="outline" className="whitespace-nowrap px-3" onClick={() => trigger("used")}>
          Simulate Already Used
        </Button>
        <Button variant="outline" className="whitespace-nowrap px-3" onClick={() => trigger("expired")}>
          Simulate Expired QR
        </Button>
      </div>

      {/* Last 5 scans */}
      <section className="mt-6 w-full max-w-[560px] rounded-control border border-subtle bg-surface">
        <div className="flex items-center justify-between border-b border-subtle px-4 py-3">
          <span className="type-micro text-ink-muted">Recent scans</span>
          <span className="type-micro text-ink-muted">Gate A</span>
        </div>
        <ul className="divide-y divide-subtle">
          {scans.map((s) => (
            <li key={s.id} className="type-data flex items-center justify-between gap-3 px-4 py-3">
              <div className="flex items-center gap-3">
                <span
                  aria-hidden
                  className={cx(
                    "h-2 w-2 rounded-full",
                    s.status === "valid" && "bg-status-green",
                    s.status === "used" && "bg-status-red",
                    s.status === "expired" && "bg-accent-amber",
                  )}
                />
                <span className="text-ink-primary">#{s.passId}</span>
                <span className="text-ink-muted">{s.time}</span>
              </div>
              <span
                className={cx(
                  "text-[12px]",
                  s.status === "valid" && (s.synced ? "text-status-green" : "text-accent-amber"),
                  s.status === "used" && "text-status-red",
                  s.status === "expired" && "text-accent-amber",
                )}
              >
                {s.status === "valid"
                  ? s.synced
                    ? "Redeemed · Synced"
                    : "Syncing"
                  : s.status === "used"
                    ? "Duplicate · Blocked"
                    : "Expired · Retry"}
              </span>
            </li>
          ))}
        </ul>
      </section>

      {/* Full-screen Verdict Overlay */}
      {verdict && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-label="Scan verdict"
          onClick={() => setVerdict(null)}
          className={cx(
            "fixed inset-0 z-50 flex cursor-pointer flex-col items-center justify-center p-6 text-center",
            verdict.status === "valid" && "bg-status-green text-ink-on-bright",
            verdict.status === "used" && "bg-status-red text-white",
            verdict.status === "expired" && "bg-accent-amber text-ink-on-bright",
          )}
        >
          {verdict.status === "valid" && (
            <>
              <Check size={72} strokeWidth={2.5} />
              <p className="mt-4 font-display text-[44px] font-bold leading-[48px] tracking-[-0.02em]">Valid</p>
              <p className="type-section mt-3 text-ink-on-bright">Student GA · Admit 1</p>
              <p className="type-data mt-2 text-ink-on-bright">#{verdict.passId}</p>
            </>
          )}
          {verdict.status === "used" && (
            <>
              <X size={72} strokeWidth={2.5} />
              <p className="mt-4 font-display text-[44px] font-bold leading-[48px] tracking-[-0.02em]">Already used</p>
              <p className="type-section mt-3 text-white">First scanned at 19:42 · Gate A</p>
              <p className="type-data mt-2 text-white">#{verdict.passId}</p>
            </>
          )}
          {verdict.status === "expired" && (
            <>
              <TriangleAlert size={72} strokeWidth={2.25} />
              <p className="mt-4 font-display text-[44px] font-bold leading-[48px] tracking-[-0.02em]">QR expired</p>
              <p className="type-section mt-3 text-ink-on-bright">Ask attendee to show live screen</p>
            </>
          )}
          <p className="type-micro mt-10">Tap anywhere to dismiss</p>
        </div>
      )}
    </div>
  );
}
