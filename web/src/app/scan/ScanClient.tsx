"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { Camera, Check, ShieldAlert, ShieldCheck, TriangleAlert, X } from "lucide-react";
import { Badge, Button, EmptyState, SelectMenu, cx } from "@/components/ui";
import { useStore, type ScanEntry, type ScanStatus } from "@/lib/store";

export function ScanClient() {
  const searchParams = useSearchParams();
  const requestedId = searchParams.get("event");

  const { hydrated, session, events, scans, getScanAuthorization, recordScan, acceptStaffInvitation } = useStore();
  const [selectedId, setSelectedId] = useState<string>("");
  const [verdict, setVerdict] = useState<ScanEntry | null>(null);
  const [inviteToken, setInviteToken] = useState("");
  const [inviteSubmitting, setInviteSubmitting] = useState(false);
  const [inviteStatus, setInviteStatus] = useState<{ ok: boolean; text: string } | null>(null);

  const authorizedEvents = useMemo(
    () => events.filter((e) => getScanAuthorization(e).allowed),
    [events, getScanAuthorization],
  );

  const requestedEvent = useMemo(
    () => (requestedId ? events.find((e) => e.id === requestedId) : undefined),
    [events, requestedId],
  );
  const requestedDenied = !!requestedEvent && !getScanAuthorization(requestedEvent).allowed;

  const activeEvent = useMemo(() => {
    if (requestedEvent && getScanAuthorization(requestedEvent).allowed) {
      return requestedEvent;
    }
    if (selectedId) {
      const found = authorizedEvents.find((e) => e.id === selectedId);
      if (found) return found;
    }
    return authorizedEvents[0];
  }, [authorizedEvents, requestedEvent, selectedId, getScanAuthorization]);

  const activeAuth = activeEvent ? getScanAuthorization(activeEvent) : { allowed: false };
  const totalSold = activeEvent?.tiers.reduce((s, t) => s + t.sold, 0) ?? 0;

  useEffect(() => {
    if (!verdict) return;
    const t = window.setTimeout(() => setVerdict(null), 2500);
    return () => window.clearTimeout(t);
  }, [verdict]);

  if (!hydrated) {
    return (
      <div className="mx-auto w-full max-w-[560px] px-4 py-10">
        <div className="h-96 rounded-control bg-surface" />
      </div>
    );
  }

  if (!session || (session.role !== "scan" && session.role !== "host")) {
    return (
      <div className="mx-auto w-full max-w-[1168px] px-4 py-12 md:px-6">
        <div className="max-w-[520px]">
          <EmptyState
            title="Scanner sign in required"
            body="Only an event's creator or authorized door staff can scan tickets at the\u00A0gate."
            action={
              <div className="flex flex-wrap gap-2">
                <Link
                  href="/login?role=scan&next=/scan"
                  className="type-button inline-flex h-11 items-center justify-center rounded-control bg-accent-orange px-4 text-ink-on-bright hover:bg-accent-orange-hover md:h-10"
                >
                  Sign in as Door Staff
                </Link>
                <Link
                  href="/login?role=host&next=/scan"
                  className="type-button inline-flex h-11 items-center justify-center rounded-control border border-strong px-4 text-ink-primary hover:bg-elevated md:h-10"
                >
                  Sign in as Event Creator
                </Link>
              </div>
            }
          />
        </div>
      </div>
    );
  }

  const handleAcceptInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    const token = inviteToken.trim();
    if (!token) {
      setInviteStatus({ ok: false, text: "Paste the invitation token or staff code." });
      return;
    }
    setInviteSubmitting(true);
    setInviteStatus(null);
    try {
      const res = await acceptStaffInvitation(token);
      setSelectedId(res.eventId);
      setInviteToken("");
      setInviteStatus({ ok: true, text: `Access active for event ${res.eventId}.` });
    } catch (err) {
      setInviteStatus({ ok: false, text: err instanceof Error ? err.message : "Could not accept invitation." });
    } finally {
      setInviteSubmitting(false);
    }
  };

  const invitationPanel = (
    <details className="w-full max-w-[560px] rounded-control border border-subtle bg-surface p-3.5">
      <summary className="type-button cursor-pointer text-ink-primary">
        Accept a staff invitation token
      </summary>
      <form onSubmit={handleAcceptInvite} className="mt-3 flex flex-col gap-2 sm:flex-row">
        <input
          type="text"
          value={inviteToken}
          onChange={(e) => {
            setInviteToken(e.target.value);
            setInviteStatus(null);
          }}
          placeholder="Paste invitation token or code (e.g. KLN-GATEA)"
          className="h-11 flex-1 rounded-control border border-subtle bg-canvas px-3 font-mono text-[14px] text-ink-primary placeholder:text-ink-muted focus:border-strong focus:outline-none md:h-10"
        />
        <Button type="submit" disabled={inviteSubmitting}>
          {inviteSubmitting ? "Applying..." : "Activate"}
        </Button>
      </form>
      {inviteStatus && (
        <p className={cx("type-body mt-2 text-[13px]", inviteStatus.ok ? "text-status-green" : "text-status-red")}>
          {inviteStatus.text}
        </p>
      )}
    </details>
  );

  if (authorizedEvents.length === 0) {
    return (
      <div className="mx-auto flex w-full max-w-[1168px] flex-col gap-4 px-4 py-12 md:px-6">
        <div className="max-w-[560px] rounded-control border border-subtle bg-surface p-6">
          <div className="flex items-start gap-3">
            <ShieldAlert size={22} className="mt-0.5 shrink-0 text-accent-amber" />
            <div>
              <h1 className="type-card-title">No events assigned to scan</h1>
              <p className="type-body mt-2 text-ink-secondary">
                Signed in as <span className="font-medium text-ink-primary">{session.name}</span> ({session.email}).
                Only the creator of an event or staff granted access in <span className="font-medium text-ink-primary">Manage Event</span> can open its gate scanner.
              </p>
              <div className="mt-5 flex flex-wrap gap-2">
                <Link
                  href="/login?role=scan"
                  className="type-button inline-flex h-10 items-center justify-center whitespace-nowrap rounded-control bg-accent-orange px-4 text-center text-ink-on-bright hover:bg-accent-orange-hover"
                >
                  Switch staff account
                </Link>
                {session.role === "host" && (
                  <Link
                    href="/host"
                    className="type-button inline-flex h-10 items-center justify-center whitespace-nowrap rounded-control border border-strong px-4 text-center text-ink-primary hover:bg-elevated"
                  >
                    Back to Manage
                  </Link>
                )}
              </div>
            </div>
          </div>
        </div>
        {invitationPanel}
      </div>
    );
  }

  const trigger = (status: ScanStatus) => {
    if (!activeEvent) return;
    const entry = recordScan(activeEvent.id, status, activeAuth.gate);
    setVerdict(entry);
  };

  return (
    <div className="mx-auto flex w-full max-w-[1168px] flex-col items-center px-4 pb-16 pt-5 md:px-6 md:pt-8">
      {requestedDenied && requestedEvent && (
        <div
          role="alert"
          className="mb-4 flex w-full max-w-[560px] items-start gap-3 rounded-control border border-status-red bg-surface p-4 text-status-red"
        >
          <ShieldAlert size={18} className="mt-0.5 shrink-0" />
          <p className="type-body text-[13px]">
            You don&apos;t have permission to scan <span className="font-semibold">{requestedEvent.title}</span>. Only{" "}
            {requestedEvent.creatorName} or staff added in Manage Event can scan it.
          </p>
        </div>
      )}

      {/* Compact top bar */}
      <div className="flex w-full max-w-[560px] flex-col gap-3 border-b border-subtle pb-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            <SelectMenu
              ariaLabel="Select authorized event to scan"
              value={activeEvent?.id ?? ""}
              onChange={setSelectedId}
              options={authorizedEvents.map((e) => ({ value: e.id, label: e.shortTitle }))}
            />
          </div>

          <div className="type-data inline-flex h-11 shrink-0 items-center gap-2 rounded-control border border-subtle bg-surface px-3 text-ink-primary md:h-10">
            <span className="h-2 w-2 rounded-full bg-status-green" aria-hidden />
            {activeEvent?.checkedIn ?? 0} / {totalSold} in
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="type-body flex items-center gap-1.5 text-[12px] text-ink-secondary">
            <ShieldCheck size={14} className="text-status-green" />
            {activeAuth.badge} · {activeAuth.gate}
          </span>
          <Badge tone="green">Verified access</Badge>
        </div>
      </div>

      <div className="mt-4 w-full max-w-[560px]">{invitationPanel}</div>

      {/* Viewfinder container */}
      <div className="relative mt-5 flex aspect-square w-full max-w-[340px] flex-col items-center justify-center rounded-control border border-subtle bg-surface p-6 sm:max-w-[380px] sm:p-8">
        <span aria-hidden className="absolute left-5 top-5 h-7 w-7 border-l-2 border-t-2 border-ink-primary sm:left-6 sm:top-6" />
        <span aria-hidden className="absolute right-5 top-5 h-7 w-7 border-r-2 border-t-2 border-ink-primary sm:right-6 sm:top-6" />
        <span aria-hidden className="absolute bottom-5 left-5 h-7 w-7 border-b-2 border-l-2 border-ink-primary sm:bottom-6 sm:left-6" />
        <span aria-hidden className="absolute bottom-5 right-5 h-7 w-7 border-b-2 border-r-2 border-ink-primary sm:bottom-6 sm:right-6" />

        <div className="flex flex-col items-center gap-2 text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-control border border-strong bg-elevated text-ink-secondary">
            <Camera size={22} />
          </span>
          <p className="type-section mt-1 text-[14px] text-ink-primary">
            {activeAuth.gate === "All gates" ? "Gate A" : activeAuth.gate} · Ready
          </p>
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
          <span className="type-micro text-ink-muted">
            {activeAuth.gate === "All gates" ? "Gate A" : activeAuth.gate}
          </span>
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
            verdict.status === "used" && "bg-status-red text-ink-on-bright",
            verdict.status === "expired" && "bg-accent-amber text-ink-on-bright",
          )}
        >
          {verdict.status === "valid" && (
            <>
              <Check size={72} strokeWidth={2.5} />
              <p className="mt-4 font-display text-[44px] font-bold leading-[48px] tracking-[-0.02em]">Valid</p>
              <p className="type-section mt-3 text-ink-on-bright">Student GA · Admit 1</p>
              <p className="type-data mt-2 text-ink-on-bright">
                #{verdict.passId} · {verdict.gate}
              </p>
            </>
          )}
          {verdict.status === "used" && (
            <>
              <X size={72} strokeWidth={2.5} />
              <p className="mt-4 font-display text-[44px] font-bold leading-[48px] tracking-[-0.02em]">Already used</p>
              <p className="type-section mt-3 text-ink-on-bright">First scanned at 19:42 · {verdict.gate}</p>
              <p className="type-data mt-2 text-ink-on-bright">#{verdict.passId}</p>
            </>
          )}
          {verdict.status === "expired" && (
            <>
              <TriangleAlert size={72} strokeWidth={2.25} />
              <p className="mt-4 font-display text-[44px] font-bold leading-[48px] tracking-[-0.02em]">QR expired</p>
              <p className="type-section mt-3 text-ink-on-bright">Ask attendee to show live screen</p>
            </>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setVerdict(null);
            }}
            className="type-micro mt-10 rounded-control border border-current px-4 py-2"
          >
            Tap anywhere to dismiss
          </button>
        </div>
      )}
    </div>
  );
}
