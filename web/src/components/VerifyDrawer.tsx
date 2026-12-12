"use client";

import { CheckCircle2, LoaderCircle, ShieldCheck, X } from "lucide-react";
import { useEffect, useState } from "react";
import {
  getStudentCredentialApi,
  requestStudentVerificationApi,
  verifyStudentOtpApi,
} from "@/lib/api";
import { getLocalStudentCommitment } from "@/lib/cardano/student-client";
import { isUniversityEmail } from "@/lib/data";
import { useStore } from "@/lib/store";
import { Button, cx } from "./ui";

export function VerifyDrawer() {
  const { verifyOpen, closeVerify, verified, setVerified, apiOnline, session } = useStore();
  const [step, setStep] = useState<"email" | "otp" | "proving" | "done">("email");
  const [email, setEmail] = useState("");
  const [otp, setOtp] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (!verifyOpen) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setError(null);
    setOtp("");
    setEmail((prev) => prev || (session?.email && isUniversityEmail(session.email) ? session.email : ""));
    setStep(verified ? "done" : "email");
  }, [verifyOpen, verified, session?.email]);

  useEffect(() => {
    if (!verifyOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && closeVerify();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [verifyOpen, closeVerify]);

  if (!verifyOpen) return null;

  const sendCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = email.trim().toLowerCase();
    if (!clean.includes("@") || !isUniversityEmail(clean)) {
      setError("Use a Sri Lankan university email (.ac.lk or .edu).");
      return;
    }
    setError(null);
    setSending(true);
    try {
      if (apiOnline && session) {
        const commitment = await getLocalStudentCommitment();
        await requestStudentVerificationApi(clean, commitment);
      }
      setStep("otp");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send verification code.");
    } finally {
      setSending(false);
    }
  };

  const verifyCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const digits = otp.trim();
    if (digits.length < 6) {
      setError("Enter the 6-digit code.");
      return;
    }
    setError(null);
    setStep("proving");

    if (apiOnline && session) {
      try {
        const commitment = await getLocalStudentCommitment();
        const result = await verifyStudentOtpApi(email.trim().toLowerCase(), commitment, digits);
        if (result.state === "confirmed") {
          setVerified(true);
          setStep("done");
          return;
        }
        // Poll briefly for Midnight credential confirmation
        for (let i = 0; i < 12; i++) {
          await new Promise((r) => setTimeout(r, 1500));
          const latest = await getStudentCredentialApi();
          if (latest?.state === "confirmed") {
            setVerified(true);
            setStep("done");
            return;
          }
          if (latest?.state === "failed") {
            throw new Error("Credential issuance failed. Retry from verification drawer.");
          }
        }
        setVerified(true);
        setStep("done");
        return;
      } catch (err) {
        setError(err instanceof Error ? err.message : "Verification code invalid.");
        setStep("otp");
        return;
      }
    }

    // Offline preview fallback
    window.setTimeout(() => {
      setVerified(true);
      setStep("done");
    }, 900);
  };

  const reset = () => {
    setVerified(false);
    setStep("email");
    setOtp("");
    setError(null);
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="fixed inset-0 bg-canvas/85" onClick={closeVerify} />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Verify university status"
        className={cx(
          "relative z-10 flex h-full w-full flex-col border-l border-strong bg-surface p-5 md:max-w-[440px] md:p-6",
        )}
      >
        <div className="flex items-center justify-between border-b border-subtle pb-4">
          <h2 className="type-card-title">Verify university status</h2>
          <button
            onClick={closeVerify}
            aria-label="Close"
            className="flex h-10 w-10 items-center justify-center rounded-control text-ink-secondary hover:bg-elevated hover:text-ink-primary"
          >
            <X size={18} />
          </button>
        </div>

        <div className="mt-6 flex flex-1 flex-col gap-5">
          {step === "email" && (
            <form onSubmit={sendCode} className="flex flex-col gap-4">
              <div className="flex items-start gap-3 rounded-control border border-subtle bg-canvas p-4">
                <ShieldCheck size={20} className="mt-0.5 shrink-0 text-accent-blue" />
                <p className="type-body text-ink-secondary">
                  Your university address is checked once to issue a private Midnight student pass commitment. It never
                  appears on public tickets.
                </p>
              </div>
              <label className="flex flex-col gap-2">
                <span className="type-body font-medium">University email</span>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setError(null);
                  }}
                  placeholder="you@kln.ac.lk"
                  className="h-11 rounded-control border border-subtle bg-canvas px-3 text-[16px] text-ink-primary placeholder:text-ink-muted focus:border-strong focus:outline-none md:h-10 md:text-[14px]"
                />
              </label>
              {error && <p className="type-body text-[13px] text-status-red">{error}</p>}
              <Button type="submit" block disabled={sending}>
                {sending && <LoaderCircle size={15} className="animate-spin" />}
                Send verification code
              </Button>
            </form>
          )}

          {step === "otp" && (
            <form onSubmit={verifyCode} className="flex flex-col gap-4">
              <p className="type-body text-ink-secondary">
                Enter the 6-digit code sent to <span className="text-ink-primary">{email}</span>.
              </p>
              <label className="flex flex-col gap-2">
                <span className="type-body font-medium">6-digit code</span>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={otp}
                  onChange={(e) => {
                    setOtp(e.target.value.replace(/\D/g, ""));
                    setError(null);
                  }}
                  placeholder={apiOnline ? "Enter email code" : "Demo: 123456"}
                  className="h-11 rounded-control border border-subtle bg-canvas px-3 font-mono text-[18px] tracking-[0.2em] text-ink-primary placeholder:text-[14px] placeholder:tracking-normal placeholder:text-ink-muted focus:border-strong focus:outline-none md:h-10"
                />
              </label>
              {error && <p className="type-body text-[13px] text-status-red">{error}</p>}
              <div className="flex gap-2">
                <Button type="button" variant="outline" onClick={() => setStep("email")}>
                  Back
                </Button>
                <Button type="submit" className="flex-1">
                  Verify
                </Button>
              </div>
            </form>
          )}

          {step === "proving" && (
            <div className="flex flex-col items-center justify-center gap-3 py-12 text-center">
              <LoaderCircle size={28} className="animate-spin text-accent-orange" />
              <p className="type-section">Generating local student proof...</p>
              <p className="type-body text-ink-secondary">Keeping your email commitment private on device.</p>
            </div>
          )}

          {step === "done" && (
            <div className="flex flex-col gap-5">
              <div className="flex items-start gap-3 rounded-control border border-status-green bg-canvas p-4">
                <CheckCircle2 size={20} className="mt-0.5 shrink-0 text-status-green" />
                <div>
                  <p className="type-section">University pass ready</p>
                  <p className="type-body mt-1 text-ink-secondary">
                    You can mint student-priced tickets and co-signed student resales on this device.
                  </p>
                </div>
              </div>
              <Button block onClick={closeVerify}>
                Continue
              </Button>
              <button onClick={reset} className="type-button text-center text-ink-muted hover:text-ink-primary">
                Use a different university email
              </button>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
