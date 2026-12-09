"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { ArrowLeft, ArrowRight, CalendarDays, Check, ScanLine, ShieldCheck, Ticket } from "lucide-react";
import {
  ATTENDEE_PRESETS,
  ORGANIZER_PRESETS,
  WALLETS,
  isUniversityEmail,
  type WalletId,
} from "@/lib/data";
import { useStore, type Role } from "@/lib/store";
import { Badge, Button, cx } from "@/components/ui";

const ROLE_CARDS: Array<{
  id: Role;
  title: string;
  desc: string;
  cta: string;
  icon: typeof Ticket;
}> = [
  {
    id: "attendee",
    title: "Attendee",
    desc: "Browse campus nights and concerts, verify your student email once, and open your live gate pass.",
    cta: "Continue as Attendee",
    icon: Ticket,
  },
  {
    id: "host",
    title: "Event Organizer",
    desc: "Publish events, set student and resale caps, and grant gate scanner access to your staff.",
    cta: "Organizer sign in",
    icon: CalendarDays,
  },
  {
    id: "scan",
    title: "Door Staff",
    desc: "Check attendees in at the door for events you created or were authorized to scan.",
    cta: "Staff sign in",
    icon: ScanLine,
  },
];

export function RoleSelection({ nextPath }: { nextPath?: string | null }) {
  const { continueAsGuest } = useStore();
  const router = useRouter();

  const pickRole = (role: Role) => {
    const q = new URLSearchParams({ role });
    if (nextPath) q.set("next", nextPath);
    router.push(`/login?${q.toString()}`);
  };

  return (
    <div className="mx-auto flex w-full max-w-[920px] flex-1 flex-col justify-center px-4 py-10 md:px-6 md:py-16">
      <div className="max-w-[540px]">
        <h1 className="type-display md:text-[42px] md:leading-[46px]">How are you using Portkey?</h1>
        <p className="type-body mt-3 text-[15px] text-ink-secondary">
          Pick your role to open the right workspace and sign in.
        </p>
      </div>

      <div className="mt-8 grid grid-cols-1 gap-3 md:grid-cols-3">
        {ROLE_CARDS.map((r) => {
          const Icon = r.icon;
          return (
            <button
              key={r.id}
              type="button"
              onClick={() => pickRole(r.id)}
              className="group flex min-h-[112px] flex-col justify-between gap-4 rounded-control border border-subtle bg-surface p-5 text-left transition-colors hover:border-strong hover:bg-elevated md:min-h-[220px]"
            >
              <div className="flex items-start justify-between gap-3 md:flex-col">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-control border border-strong bg-canvas text-accent-orange">
                  <Icon size={20} />
                </span>
                <div className="flex-1 md:mt-4">
                  <h2 className="type-card-title">{r.title}</h2>
                  <p className="type-body mt-1.5 text-[13px] text-ink-secondary">{r.desc}</p>
                </div>
              </div>
              <span className="type-button inline-flex items-center gap-1.5 text-ink-primary group-hover:text-accent-orange">
                {r.cta} <ArrowRight size={15} />
              </span>
            </button>
          );
        })}
      </div>

      <div className="mt-8 flex flex-wrap items-center justify-between gap-4 border-t border-subtle pt-6">
        <p className="type-body text-[13px] text-ink-muted">Want to look around first?</p>
        <button
          type="button"
          onClick={() => {
            continueAsGuest();
            router.push("/");
          }}
          className="type-button inline-flex min-h-10 items-center gap-1.5 text-accent-blue hover:underline"
        >
          Browse upcoming events <ArrowRight size={15} />
        </button>
      </div>
    </div>
  );
}

export function LoginClient() {
  const searchParams = useSearchParams();
  const roleParam = searchParams.get("role") as Role | null;
  const nextPath = searchParams.get("next");

  if (roleParam === "attendee" || roleParam === "host" || roleParam === "scan") {
    return <RoleLoginForm role={roleParam} nextPath={nextPath} />;
  }

  return <RoleSelection nextPath={nextPath} />;
}

function RoleLoginForm({ role, nextPath }: { role: Role; nextPath: string | null }) {
  const { events, loginAs } = useStore();
  const router = useRouter();

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [walletId, setWalletId] = useState<WalletId>("1am");
  const [staffCode, setStaffCode] = useState("");
  const [error, setError] = useState<string | null>(null);

  const staffInvites = useMemo(
    () =>
      events.flatMap((e) =>
        e.staff.map((st) => ({
          eventId: e.id,
          eventTitle: e.shortTitle,
          staff: st,
        })),
      ),
    [events],
  );

  const defaultDest = role === "host" ? "/host" : role === "scan" ? "/scan" : "/";
  const dest = nextPath || defaultDest;

  const submitAttendee = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes("@")) {
      setError("Enter a valid email address.");
      return;
    }
    const cleanName = name.trim() || cleanEmail.split("@")[0];
    const student = isUniversityEmail(cleanEmail);
    loginAs(
      { id: `att-${cleanEmail}`, role: "attendee", name: cleanName, email: cleanEmail },
      { walletId, verified: student },
    );
    router.push(dest);
  };

  const submitHost = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = email.trim().toLowerCase();
    const cleanName = name.trim();
    if (!cleanName || !cleanEmail.includes("@")) {
      setError("Enter your organization name and email.");
      return;
    }
    const matchedPreset = ORGANIZER_PRESETS.find((p) => p.email.toLowerCase() === cleanEmail);
    loginAs(
      {
        id: matchedPreset ? matchedPreset.id : `org-${cleanEmail}`,
        role: "host",
        name: cleanName,
        email: cleanEmail,
      },
      { walletId },
    );
    router.push(dest);
  };

  const submitStaff = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = email.trim().toLowerCase();
    const cleanCode = staffCode.trim().toUpperCase();
    if (!cleanEmail && !cleanCode) {
      setError("Enter your staff email or the access code from Manage Event.");
      return;
    }
    const matched = staffInvites.find(
      (x) =>
        (cleanEmail && x.staff.email.toLowerCase() === cleanEmail) ||
        (cleanCode && x.staff.accessCode.toUpperCase() === cleanCode),
    );
    if (!matched) {
      setError("No active event found for that staff email or code. Ask the event organizer to add you first.");
      return;
    }
    loginAs({
      id: matched.staff.id,
      role: "scan",
      name: matched.staff.name,
      email: matched.staff.email,
      gate: matched.staff.gate,
      staffCode: matched.staff.accessCode,
    });
    router.push(dest);
  };

  return (
    <div className="mx-auto flex w-full max-w-[520px] flex-1 flex-col justify-center px-4 py-8 md:px-6 md:py-14">
      <Link
        href={nextPath ? `/login?next=${encodeURIComponent(nextPath)}` : "/login"}
        className="type-button inline-flex min-h-10 items-center gap-2 self-start text-ink-secondary hover:text-ink-primary"
      >
        <ArrowLeft size={16} /> Choose a different role
      </Link>

      <div className="mt-4 rounded-control border border-subtle bg-surface p-5 sm:p-6">
        {role === "attendee" && (
          <>
            <h1 className="type-card-title text-[24px] leading-[28px]">Sign in as Attendee</h1>
            <p className="type-body mt-1.5 text-ink-secondary">
              Use a quick account below or sign in with your email and wallet.
            </p>

            <div className="mt-5 flex flex-col gap-2">
              <p className="type-micro text-ink-muted">Quick sign-in</p>
              {ATTENDEE_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    loginAs(
                      { id: p.id, role: "attendee", name: p.name, email: p.email },
                      { walletId: p.walletId, verified: p.verified },
                    );
                    router.push(dest);
                  }}
                  className="flex min-h-12 items-center justify-between gap-3 rounded-control border border-subtle bg-canvas px-4 py-3 text-left transition-colors hover:border-strong"
                >
                  <div>
                    <p className="type-section text-[14px]">{p.name}</p>
                    <p className="type-data text-[12px] text-ink-muted">{p.label}</p>
                  </div>
                  {p.verified ? <Badge tone="green">Student</Badge> : <Badge tone="neutral">General</Badge>}
                </button>
              ))}
            </div>

            <form onSubmit={submitAttendee} className="mt-6 flex flex-col gap-4 border-t border-subtle pt-5">
              <label className="flex flex-col gap-1.5">
                <span className="type-body font-medium">Name (optional)</span>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Your name"
                  className="h-11 rounded-control border border-subtle bg-canvas px-3 text-[16px] text-ink-primary placeholder:text-ink-muted focus:border-strong focus:outline-none md:text-[14px]"
                />
              </label>
              <label className="flex flex-col gap-1.5">
                <span className="type-body font-medium">Email</span>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setError(null);
                  }}
                  placeholder="you@stu.cmb.ac.lk"
                  className="h-11 rounded-control border border-subtle bg-canvas px-3 font-mono text-[16px] text-ink-primary placeholder:text-ink-muted focus:border-strong focus:outline-none md:text-[14px]"
                />
              </label>

              {isUniversityEmail(email) && (
                <p className="type-body flex items-center gap-2 text-[13px] text-status-green">
                  <Check size={15} /> University email detected — student tickets unlocked.
                </p>
              )}

              <WalletPicker value={walletId} onChange={setWalletId} />
              {error && <p className="type-body text-status-red">{error}</p>}
              <Button block type="submit">
                Continue
              </Button>
            </form>
          </>
        )}

        {role === "host" && (
          <>
            <h1 className="type-card-title text-[24px] leading-[28px]">Organizer sign in</h1>
            <p className="type-body mt-1.5 text-ink-secondary">
              You can only manage, scan, or assign door staff for events you created.
            </p>

            <div className="mt-5 flex flex-col gap-2">
              <p className="type-micro text-ink-muted">Existing organizers</p>
              {ORGANIZER_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    loginAs(
                      { id: p.id, role: "host", name: p.name, email: p.email },
                      { walletId: p.walletId },
                    );
                    router.push(dest);
                  }}
                  className="flex min-h-12 items-center justify-between gap-3 rounded-control border border-subtle bg-canvas px-4 py-3 text-left transition-colors hover:border-strong"
                >
                  <div>
                    <p className="type-section text-[14px]">{p.name}</p>
                    <p className="type-body text-[12px] text-ink-muted">{p.label}</p>
                  </div>
                  <ArrowRight size={16} className="shrink-0 text-ink-muted" />
                </button>
              ))}
            </div>

            <form onSubmit={submitHost} className="mt-6 flex flex-col gap-4 border-t border-subtle pt-5">
              <label className="flex flex-col gap-1.5">
                <span className="type-body font-medium">Organization or society name</span>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    setError(null);
                  }}
                  placeholder="Rotaract Club of Colombo"
                  className="h-11 rounded-control border border-subtle bg-canvas px-3 text-[16px] text-ink-primary placeholder:text-ink-muted focus:border-strong focus:outline-none md:text-[14px]"
                />
              </label>
              <label className="flex flex-col gap-1.5">
                <span className="type-body font-medium">Organizer email</span>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setError(null);
                  }}
                  placeholder="events@society.lk"
                  className="h-11 rounded-control border border-subtle bg-canvas px-3 font-mono text-[16px] text-ink-primary placeholder:text-ink-muted focus:border-strong focus:outline-none md:text-[14px]"
                />
              </label>
              <WalletPicker value={walletId} onChange={setWalletId} label="Payout wallet" />
              {error && <p className="type-body text-status-red">{error}</p>}
              <Button block type="submit">
                Open Organizer Studio
              </Button>
            </form>
          </>
        )}

        {role === "scan" && (
          <>
            <h1 className="type-card-title text-[24px] leading-[28px]">Door staff sign in</h1>
            <p className="type-body mt-1.5 text-ink-secondary">
              Only staff authorized in an event&apos;s Manage Event screen can scan tickets at the gate.
            </p>

            <div className="mt-5 flex flex-col gap-2">
              <p className="type-micro text-ink-muted">Authorized staff passes</p>
              {staffInvites.length === 0 ? (
                <p className="type-body rounded-control border border-subtle bg-canvas p-3 text-[13px] text-ink-muted">
                  No staff assigned yet. Event creators can add scanners under Manage Event.
                </p>
              ) : (
                staffInvites.map((item) => (
                  <button
                    key={item.staff.id}
                    type="button"
                    onClick={() => {
                      loginAs({
                        id: item.staff.id,
                        role: "scan",
                        name: item.staff.name,
                        email: item.staff.email,
                        gate: item.staff.gate,
                        staffCode: item.staff.accessCode,
                      });
                      router.push(dest);
                    }}
                    className="flex min-h-12 items-center justify-between gap-3 rounded-control border border-subtle bg-canvas px-4 py-3 text-left transition-colors hover:border-strong"
                  >
                    <div className="min-w-0">
                      <p className="type-section flex items-center gap-2 text-[14px]">
                        {item.staff.name}
                        <Badge tone="amber">{item.staff.gate}</Badge>
                      </p>
                      <p className="type-data mt-0.5 truncate text-[12px] text-ink-muted">
                        {item.eventTitle} · {item.staff.email}
                      </p>
                    </div>
                    <span className="type-mono-micro shrink-0 text-ink-secondary">{item.staff.accessCode}</span>
                  </button>
                ))
              )}
            </div>

            <form onSubmit={submitStaff} className="mt-6 flex flex-col gap-4 border-t border-subtle pt-5">
              <label className="flex flex-col gap-1.5">
                <span className="type-body font-medium">Staff email</span>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setError(null);
                  }}
                  placeholder="nimal@staff.kln.ac.lk"
                  className="h-11 rounded-control border border-subtle bg-canvas px-3 font-mono text-[16px] text-ink-primary placeholder:text-ink-muted focus:border-strong focus:outline-none md:text-[14px]"
                />
              </label>
              <label className="flex flex-col gap-1.5">
                <span className="type-body font-medium">Event access code</span>
                <input
                  type="text"
                  value={staffCode}
                  onChange={(e) => {
                    setStaffCode(e.target.value);
                    setError(null);
                  }}
                  placeholder="KLN-GATEA"
                  className="h-11 rounded-control border border-subtle bg-canvas px-3 font-mono text-[16px] uppercase text-ink-primary placeholder:text-ink-muted focus:border-strong focus:outline-none md:text-[14px]"
                />
              </label>
              {error && (
                <p role="alert" className="type-body flex items-start gap-2 rounded-control border border-status-red bg-canvas p-3 text-[13px] text-status-red">
                  <ShieldCheck size={16} className="mt-0.5 shrink-0" />
                  {error}
                </p>
              )}
              <Button block type="submit">
                Open Gate Scanner
              </Button>
            </form>
          </>
        )}
      </div>
    </div>
  );
}

function WalletPicker({
  value,
  onChange,
  label = "Wallet",
}: {
  value: WalletId;
  onChange: (w: WalletId) => void;
  label?: string;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="type-body font-medium">{label}</span>
      <div className="grid grid-cols-3 gap-2">
        {WALLETS.map((w) => (
          <button
            key={w.id}
            type="button"
            onClick={() => onChange(w.id)}
            className={cx(
              "type-button h-11 rounded-control border px-2 transition-colors",
              value === w.id
                ? "border-accent-orange bg-elevated text-ink-primary"
                : "border-subtle bg-canvas text-ink-secondary hover:border-strong",
            )}
          >
            {w.short}
          </button>
        ))}
      </div>
    </div>
  );
}
