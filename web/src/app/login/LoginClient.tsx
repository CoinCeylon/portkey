"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { ArrowLeft, ArrowRight, Check, LoaderCircle, ShieldAlert } from "lucide-react";
import {
  ATTENDEE_PRESETS,
  ORGANIZER_PRESETS,
  WALLETS,
  formatGateLabel,
  isUniversityEmail,
  type WalletId,
} from "@/lib/data";
import { useStore, type Role } from "@/lib/store";
import { Badge, Button, cx } from "@/components/ui";

const ROLES: Array<{
  id: Role;
  num: string;
  title: string;
  desc: string;
}> = [
  {
    id: "attendee",
    num: "01",
    title: "Attendee",
    desc: "Browse campus nights and live gigs, verify your university email once, and present your live gate QR.",
  },
  {
    id: "host",
    num: "02",
    title: "Event Organiser",
    desc: "Publish events, set student and resale caps, and invite gate scanners for events you own.",
  },
  {
    id: "scan",
    num: "03",
    title: "Gate Scanner",
    desc: "Check attendees in at the door for events you created or were invited to staff.",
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
    <div className="mx-auto flex w-full max-w-[1040px] flex-1 flex-col justify-center px-4 py-10 md:px-6 md:py-16">
      <div className="grid gap-10 md:grid-cols-12 md:items-start">
        {/* Left editorial anchor */}
        <div className="md:col-span-5">
          <h1 className="type-display md:text-[42px] md:leading-[44px]">Choose your entrance.</h1>
          <p className="type-body mt-4 text-[15px] text-ink-secondary">
            Pick a workspace to sign in. Organiser and scanner access follow event ownership and email invitations.
          </p>
          <button
            type="button"
            onClick={() => {
              continueAsGuest();
              router.push("/");
            }}
            className="type-button mt-6 inline-flex min-h-10 items-center gap-1.5 text-accent-blue hover:underline"
          >
            Browse events without signing in <ArrowRight size={15} />
          </button>
        </div>

        {/* Right ruled ledger list (zero icon-tile boxes) */}
        <div className="border-y border-strong bg-surface md:col-span-7">
          <ul className="divide-y divide-subtle">
            {ROLES.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => pickRole(r.id)}
                  className="group flex w-full items-center justify-between gap-4 px-5 py-6 text-left transition-colors hover:bg-elevated"
                >
                  <div className="flex min-w-0 items-baseline gap-4">
                    <span className="type-data shrink-0 text-accent-orange">{r.num}</span>
                    <div className="min-w-0">
                      <h2 className="type-card-title">{r.title}</h2>
                      <p className="type-body mt-1 text-ink-secondary">{r.desc}</p>
                    </div>
                  </div>
                  <ArrowRight
                    size={18}
                    className="shrink-0 text-ink-muted transition-transform group-hover:translate-x-0.5 group-hover:text-ink-primary"
                  />
                </button>
              </li>
            ))}
          </ul>
        </div>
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
  const { events, apiOnline, loginAs, requestEmailOtp, verifyEmailOtp, acceptStaffInvitation } = useStore();
  const router = useRouter();

  const [step, setStep] = useState<"email" | "otp">("email");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [otp, setOtp] = useState("");
  const [walletId, setWalletId] = useState<WalletId>("1am");
  const [staffCode, setStaffCode] = useState("");
  const [busy, setBusy] = useState(false);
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

  const title =
    role === "host" ? "Organiser sign in" : role === "scan" ? "Gate scanner sign in" : "Attendee sign in";
  const subtitle =
    role === "host"
      ? "Manage events you created and invite door scanners."
      : role === "scan"
        ? "Verify your email or enter an invitation code from an event organiser."
        : "Sign in with your email to claim passes and show your live gate QR.";

  const startOtpOrLocal = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = email.trim().toLowerCase();

    if (role === "scan" && !apiOnline) {
      const cleanCode = staffCode.trim().toUpperCase();
      if (!cleanEmail && !cleanCode) {
        setError("Enter your staff email or event access code.");
        return;
      }
      const matched = staffInvites.find(
        (x) =>
          (cleanEmail && x.staff.email.toLowerCase() === cleanEmail) ||
          (cleanCode && x.staff.accessCode.toUpperCase() === cleanCode),
      );
      if (!matched) {
        setError("No event matched that staff email or code. Ask the organiser to add you in Manage Event.");
        return;
      }
      loginAs({
        id: matched.staff.id,
        role: "scan",
        name: matched.staff.name,
        email: matched.staff.email,
        gate: formatGateLabel(matched.staff.gate),
        staffCode: matched.staff.accessCode,
      });
      router.push(dest);
      return;
    }

    if (!cleanEmail || !cleanEmail.includes("@")) {
      setError("Enter a valid email address.");
      return;
    }
    if (role === "host" && !name.trim()) {
      setError("Enter your society or organisation name.");
      return;
    }

    if (!apiOnline) {
      // Offline preview sign-in directly
      if (role === "attendee") {
        loginAs(
          { id: `att-${cleanEmail}`, role: "attendee", name: name.trim() || cleanEmail.split("@")[0], email: cleanEmail },
          { walletId, verified: isUniversityEmail(cleanEmail) },
        );
      } else {
        const matchedPreset = ORGANIZER_PRESETS.find((p) => p.email.toLowerCase() === cleanEmail);
        loginAs(
          { id: matchedPreset ? matchedPreset.id : `org-${cleanEmail}`, role: "host", name: name.trim(), email: cleanEmail },
          { walletId },
        );
      }
      router.push(dest);
      return;
    }

    setBusy(true);
    setError(null);
    try {
      await requestEmailOtp(cleanEmail, role);
      setStep("otp");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send login code.");
    } finally {
      setBusy(false);
    }
  };

  const completeOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanOtp = otp.trim();
    if (!/^\d{6}$/.test(cleanOtp)) {
      setError("Enter the 6-digit code from your email.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await verifyEmailOtp({
        email,
        code: cleanOtp,
        role,
        displayName: name.trim() || undefined,
        walletId: role === "scan" ? undefined : walletId,
      });
      if (role === "scan" && staffCode.trim()) {
        await acceptStaffInvitation(staffCode.trim());
      }
      router.push(dest);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invalid or expired code.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-[560px] flex-1 flex-col justify-center px-4 py-8 md:px-6 md:py-14">
      <Link
        href={nextPath ? `/login?next=${encodeURIComponent(nextPath)}` : "/login"}
        className="type-button inline-flex min-h-10 items-center gap-2 self-start text-ink-secondary hover:text-ink-primary"
      >
        <ArrowLeft size={16} /> Choose a different role
      </Link>

      <div className="mt-4 rounded-control border border-strong bg-surface p-5 sm:p-7">
        <div className="flex items-center justify-between gap-2">
          <h1 className="type-card-title text-[24px] leading-[28px]">{title}</h1>
          <Badge tone={apiOnline ? "green" : "neutral"}>{apiOnline ? "Email OTP" : "Local mode"}</Badge>
        </div>
        <p className="type-body mt-1.5 text-ink-secondary">{subtitle}</p>

        {step === "email" ? (
          <form onSubmit={startOtpOrLocal} className="mt-6 flex flex-col gap-4">
            {role === "host" && (
              <label className="flex flex-col gap-1.5">
                <span className="type-body font-medium">Organiser / society name</span>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    setError(null);
                  }}
                  placeholder="FCT Student Union"
                  className="h-11 rounded-control border border-subtle bg-canvas px-3 text-[16px] text-ink-primary placeholder:text-ink-muted focus:border-strong focus:outline-none md:text-[14px]"
                />
              </label>
            )}

            {role === "attendee" && (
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
            )}

            <label className="flex flex-col gap-1.5">
              <span className="type-body font-medium">{role === "scan" ? "Staff email" : "Email address"}</span>
              <input
                type="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  setError(null);
                }}
                placeholder={
                  role === "host"
                    ? "host@kln.ac.lk"
                    : role === "scan"
                      ? "nimal@staff.kln.ac.lk"
                      : "you@stu.cmb.ac.lk"
                }
                className="h-11 rounded-control border border-subtle bg-canvas px-3 font-mono text-[16px] text-ink-primary placeholder:text-ink-muted focus:border-strong focus:outline-none md:text-[14px]"
              />
            </label>

            {role === "attendee" && isUniversityEmail(email) && (
              <p className="type-body flex items-center gap-2 text-[13px] text-status-green">
                <Check size={15} /> University email detected — student tickets unlocked.
              </p>
            )}

            {role === "scan" && (
              <label className="flex flex-col gap-1.5">
                <span className="type-body font-medium">
                  {apiOnline ? "Invitation token (optional if already accepted)" : "Event access code"}
                </span>
                <input
                  type="text"
                  value={staffCode}
                  onChange={(e) => {
                    setStaffCode(e.target.value);
                    setError(null);
                  }}
                  placeholder={apiOnline ? "Paste 43-char invitation token" : "KLN-GATEA"}
                  className="h-11 rounded-control border border-subtle bg-canvas px-3 font-mono text-[16px] text-ink-primary placeholder:text-ink-muted focus:border-strong focus:outline-none md:text-[14px]"
                />
              </label>
            )}

            {role !== "scan" && <WalletPicker value={walletId} onChange={setWalletId} label={role === "host" ? "Payout wallet" : "Wallet"} />}

            {error && (
              <p role="alert" className="type-body flex items-start gap-2 rounded-control border border-[var(--badge-red-border)] bg-[var(--badge-red-bg)] p-3 text-[13px] text-[var(--badge-red-ink)]">
                <ShieldAlert size={16} className="mt-0.5 shrink-0" />
                {error}
              </p>
            )}

            <Button block type="submit" disabled={busy}>
              {busy && <LoaderCircle size={16} className="animate-spin" />}
              {apiOnline ? "Send 6-digit login code" : role === "host" ? "Open Organiser Studio" : role === "scan" ? "Open Gate Scanner" : "Continue"}
            </Button>
          </form>
        ) : (
          <form onSubmit={completeOtp} className="mt-6 flex flex-col gap-4">
            <p className="type-body text-ink-secondary">
              Enter the 6-digit code sent to <span className="type-data text-ink-primary">{email}</span>.
            </p>
            <input
              type="text"
              inputMode="numeric"
              maxLength={6}
              autoFocus
              value={otp}
              onChange={(e) => {
                setOtp(e.target.value.replace(/\D/g, ""));
                setError(null);
              }}
              placeholder="000000"
              className="h-12 rounded-control border border-strong bg-canvas px-4 text-center font-mono text-[20px] tracking-[0.25em] text-ink-primary focus:outline-none"
            />
            {error && (
              <p role="alert" className="type-body rounded-control border border-[var(--badge-red-border)] bg-[var(--badge-red-bg)] p-3 text-[13px] text-[var(--badge-red-ink)]">
                {error}
              </p>
            )}
            <Button block type="submit" disabled={busy}>
              {busy && <LoaderCircle size={16} className="animate-spin" />}
              Verify &amp; continue
            </Button>
            <button
              type="button"
              onClick={() => {
                setStep("email");
                setOtp("");
                setError(null);
              }}
              className="type-button self-start text-ink-secondary hover:text-ink-primary hover:underline"
            >
              Change email
            </button>
          </form>
        )}

        {/* Quick demo accounts drawer */}
        <details className="mt-6 border-t border-subtle pt-4" open={!apiOnline}>
          <summary className="type-button cursor-pointer text-ink-secondary hover:text-ink-primary">
            Instant preview accounts
          </summary>

          <div className="mt-3 flex flex-col gap-2">
            {role === "attendee" &&
              ATTENDEE_PRESETS.map((p) => (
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
                  className="flex min-h-12 items-center justify-between gap-3 rounded-control border border-subtle bg-canvas px-3.5 py-2.5 text-left transition-colors hover:border-strong"
                >
                  <div>
                    <p className="type-section text-[14px]">{p.name}</p>
                    <p className="type-data text-[12px] text-ink-muted">{p.label}</p>
                  </div>
                  {p.verified ? <Badge tone="green">Student</Badge> : <Badge tone="neutral">General</Badge>}
                </button>
              ))}

            {role === "host" &&
              ORGANIZER_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    loginAs({ id: p.id, role: "host", name: p.name, email: p.email }, { walletId: p.walletId });
                    router.push(dest);
                  }}
                  className="flex min-h-12 items-center justify-between gap-3 rounded-control border border-subtle bg-canvas px-3.5 py-2.5 text-left transition-colors hover:border-strong"
                >
                  <div>
                    <p className="type-section text-[14px]">{p.name}</p>
                    <p className="type-body text-[12px] text-ink-muted">{p.label}</p>
                  </div>
                  <ArrowRight size={15} className="shrink-0 text-ink-muted" />
                </button>
              ))}

            {role === "scan" &&
              (staffInvites.length === 0 ? (
                <p className="type-body text-[13px] text-ink-muted">
                  No staff assigned yet. Add a scanner under Manage Event first.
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
                        gate: formatGateLabel(item.staff.gate),
                        staffCode: item.staff.accessCode,
                      });
                      router.push(dest);
                    }}
                    className="flex min-h-12 items-center justify-between gap-3 rounded-control border border-subtle bg-canvas px-3.5 py-2.5 text-left transition-colors hover:border-strong"
                  >
                    <div className="min-w-0">
                      <p className="type-section flex items-center gap-2 text-[14px]">
                        {item.staff.name}
                        <Badge tone="amber">{formatGateLabel(item.staff.gate)}</Badge>
                      </p>
                      <p className="type-data mt-0.5 truncate text-[12px] text-ink-muted">
                        {item.eventTitle} · {item.staff.email}
                      </p>
                    </div>
                    <span className="type-mono-micro shrink-0 text-ink-secondary">{item.staff.accessCode}</span>
                  </button>
                ))
              ))}
          </div>
        </details>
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
                ? "border-strong bg-elevated text-ink-primary"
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
