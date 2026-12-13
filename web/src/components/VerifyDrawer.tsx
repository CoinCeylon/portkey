"use client";

import { CheckCircle2, LoaderCircle, ShieldCheck, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  requestStudentVerificationApi,
  retryStudentCredentialApi,
  verifyStudentOtpApi,
  type StudentCredentialStatus,
} from "@/lib/api";
import { publicStudentValue, waitForStudentCredential } from "@/lib/cardano/student-purchase";
import { useStore } from "@/lib/store";
import { Button, cx } from "./ui";

const fieldClass = "h-11 min-w-0 rounded-control border border-field bg-canvas px-3 text-ink-primary focus:border-strong md:h-10";

const issuanceMessages: Record<Exclude<StudentCredentialStatus["state"], "unverified" | "confirmed">, string> = {
  pending_registration: "Your verification was accepted. The credential is waiting for Midnight registration.",
  submitted: "The credential transaction was submitted and is awaiting Midnight finalization.",
  retryable_failure: "Credential issuance needs another reconciliation attempt. You can request a retry for the same commitment.",
  terminal_failure: "Midnight could not issue this credential. Contact the event organiser.",
};

export function VerifyDrawer() {
  const { verifyOpen, session } = useStore();
  return verifyOpen ? <VerificationForm key={session?.id} initialEmail={session?.email ?? ""} /> : null;
}

function VerificationForm({ initialEmail }: { initialEmail: string }) {
  const { closeVerify, verified, studentAccountAvailable, studentCredential, refreshStudentCredential } = useStore();
  const [step, setStep] = useState<"email" | "otp" | "issuance">("email");
  const [email, setEmail] = useState(initialEmail);
  const [commitment, setCommitment] = useState("");
  const [otp, setOtp] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [issuance, setIssuance] = useState<StudentCredentialStatus | null>(null);
  const lifecycle = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    lifecycle.current = controller;
    void refreshStudentCredential(controller.signal);
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") closeVerify(); };
    window.addEventListener("keydown", onKey);
    return () => {
      controller.abort();
      window.removeEventListener("keydown", onKey);
    };
  }, [closeVerify, refreshStudentCredential]);

  const sendCode = async (event: FormEvent) => {
    event.preventDefault();
    if (!studentAccountAvailable || waiting) return;
    setWaiting(true);
    setError(null);
    try {
      await requestStudentVerificationApi(email.trim().toLowerCase(), publicStudentValue(commitment, "commitment"));
      setStep("otp");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send a verification code.");
    } finally {
      setWaiting(false);
    }
  };

  const followIssuance = async (initial: StudentCredentialStatus) => {
    const signal = lifecycle.current?.signal;
    setIssuance(initial);
    setStep("issuance");
    const result = initial.state === "confirmed" ? await refreshStudentCredential(signal)
      : await waitForStudentCredential(initial, () => refreshStudentCredential(signal));
    if (!signal?.aborted) {
      setIssuance(result);
    }
  };

  const verifyCode = async (event: FormEvent) => {
    event.preventDefault();
    if (!studentAccountAvailable || waiting || !/^\d{6}$/.test(otp)) return;
    setWaiting(true);
    setError(null);
    try {
      const initial = await verifyStudentOtpApi(email.trim().toLowerCase(), publicStudentValue(commitment, "commitment"), otp);
      await followIssuance(initial);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The student code could not be verified.");
    } finally {
      setWaiting(false);
    }
  };

  const refresh = async (retry: boolean) => {
    setWaiting(true);
    setError(null);
    try {
      if (retry) await followIssuance(await retryStudentCredentialApi());
      else {
        const status = await refreshStudentCredential(lifecycle.current?.signal);
        setIssuance(status);
        setStep(status?.state === "unverified" ? "email" : "issuance");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not refresh credential status.");
    } finally {
      setWaiting(false);
    }
  };

  const status = step === "issuance" ? issuance?.state : studentCredential?.state;
  const statusMessage = status && status !== "confirmed" && status !== "unverified" ? issuanceMessages[status] : null;
  const canEnterEmail = studentAccountAvailable && studentCredential?.state === "unverified" && step === "email";
  const showOtp = studentAccountAvailable && step === "otp";
  const formError = error && <p role="alert" className="type-body text-[13px] text-status-red">{error}</p>;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-scrim" onClick={closeVerify}>
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Verify university status"
        onClick={(event) => event.stopPropagation()}
        className={cx("flex h-full w-full max-w-[420px] flex-col overflow-y-auto border-l border-strong bg-surface p-5 text-ink-primary [overflow-wrap:anywhere] md:p-6")}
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
          {verified ? (
            <>
              <div className="flex items-start gap-3 rounded-control border border-status-green bg-canvas p-4">
                <CheckCircle2 size={20} className="mt-0.5 shrink-0 text-status-green" />
                <div>
                  <p className="type-section">University pass confirmed</p>
                  <p className="type-body mt-1 text-ink-secondary">Use the same private student file with the CLI when claiming a purchase permit.</p>
                </div>
              </div>
              <Button block onClick={closeVerify}>Continue</Button>
            </>
          ) : canEnterEmail ? (
            <form onSubmit={sendCode} className="flex flex-col gap-4">
              <div className="flex items-start gap-3 rounded-control border border-subtle bg-canvas p-4">
                <ShieldCheck size={20} className="mt-0.5 shrink-0 text-accent-blue" />
                <p className="type-body text-ink-secondary">
                  Generate a credential with the Portkey student CLI. Keep the private student file on your device and paste only the public commitment.
                </p>
              </div>
              <label className="flex flex-col gap-2">
                <span className="type-body font-medium">University email</span>
                <input required type="email" value={email} onChange={(event) => setEmail(event.target.value)}
                  className={fieldClass} autoComplete="email" />
              </label>
              <label className="flex flex-col gap-2">
                <span className="type-body font-medium">Public student commitment</span>
                <input required value={commitment} onChange={(event) => setCommitment(event.target.value)}
                  spellCheck={false} autoComplete="off" className={fieldClass + " font-mono"} />
              </label>
              {formError}
              <Button type="submit" block disabled={waiting}>
                {waiting && <LoaderCircle size={15} className="animate-spin" />} Send verification code
              </Button>
            </form>
          ) : showOtp ? (
            <form onSubmit={verifyCode} className="flex flex-col gap-4">
              <p className="type-body text-ink-secondary">Enter the 6-digit code sent to {email}.</p>
              <label className="flex flex-col gap-2">
                <span className="type-body font-medium">6-digit code</span>
                <input type="text" inputMode="numeric" maxLength={6} value={otp}
                  onChange={(event) => setOtp(event.target.value.replace(/\D/g, ""))}
                  className={fieldClass + " font-mono tracking-[0.2em]"} autoComplete="one-time-code" />
              </label>
              {formError}
              <div className="flex gap-2">
                <Button type="button" variant="outline" disabled={waiting} onClick={() => setStep("email")}>Back</Button>
                <Button type="submit" className="flex-1" disabled={waiting || otp.length !== 6}>Verify</Button>
              </div>
            </form>
          ) : (
            <div className="flex flex-col gap-4">
              <p role="status" className="type-body text-ink-secondary">
                {!studentAccountAvailable ? "Sign in to the live backend to verify your student credential."
                  : statusMessage ?? "Student credential confirmation is unavailable. Check the status again shortly."}
              </p>
              {formError}
              {studentAccountAvailable && (
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" disabled={waiting} onClick={() => void refresh(false)}>
                    {waiting && <LoaderCircle size={15} className="animate-spin" />} Refresh status
                  </Button>
                  {status === "retryable_failure" && (
                    <Button disabled={waiting} onClick={() => void refresh(true)}>Retry issuance</Button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
