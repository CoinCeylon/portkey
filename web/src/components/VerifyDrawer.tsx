"use client";

import { Check, LoaderCircle } from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";
import { STUDENT_DOMAINS } from "@/lib/data";
import { useStore } from "@/lib/store";
import { Button, Drawer, cx } from "./ui";

type Step = "email" | "code" | "done";

export function VerifyDrawer() {
  const { verifyOpen, closeVerify, setVerified } = useStore();
  const [step, setStep] = useState<Step>("email");
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [digits, setDigits] = useState<string[]>(Array(6).fill(""));
  const [busy, setBusy] = useState(false);
  const boxes = useRef<Array<HTMLInputElement | null>>([]);

  const close = () => {
    closeVerify();
    // reset for next time
    setTimeout(() => {
      setStep("email");
      setEmail("");
      setError(null);
      setDigits(Array(6).fill(""));
      setBusy(false);
    }, 200);
  };

  const sendCode = () => {
    const domain = email.trim().toLowerCase().split("@")[1];
    if (!domain || !STUDENT_DOMAINS.includes(domain)) {
      setError("Use your university email.");
      return;
    }
    setError(null);
    setBusy(true);
    setTimeout(() => {
      setBusy(false);
      setStep("code");
      setTimeout(() => boxes.current[0]?.focus(), 50);
    }, 900);
  };

  const verify = () => {
    if (digits.some((d) => d === "")) {
      setError("Enter all 6 digits.");
      return;
    }
    setError(null);
    setBusy(true);
    setTimeout(() => {
      setBusy(false);
      setVerified(true);
      setStep("done");
    }, 1100);
  };

  const setDigit = (i: number, v: string) => {
    const clean = v.replace(/\D/g, "");
    if (clean.length > 1) {
      // pasted code
      const next = [...digits];
      clean
        .slice(0, 6 - i)
        .split("")
        .forEach((c, k) => (next[i + k] = c));
      setDigits(next);
      boxes.current[Math.min(5, i + clean.length)]?.focus();
      return;
    }
    const next = [...digits];
    next[i] = clean;
    setDigits(next);
    if (clean && i < 5) boxes.current[i + 1]?.focus();
  };

  const onKey = (i: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Backspace" && !digits[i] && i > 0) boxes.current[i - 1]?.focus();
    if (e.key === "Enter") verify();
  };

  const footer =
    step === "email" ? (
      <Button block onClick={sendCode} disabled={busy}>
        {busy && <LoaderCircle size={16} className="animate-spin" />}
        Send code
      </Button>
    ) : step === "code" ? (
      <Button block onClick={verify} disabled={busy}>
        {busy && <LoaderCircle size={16} className="animate-spin" />}
        Verify
      </Button>
    ) : (
      <Button block variant="outline" onClick={close}>
        Done
      </Button>
    );

  return (
    <Drawer open={verifyOpen} onClose={close} title="Verify student email" footer={footer}>
      {/* Step indicator */}
      <ol className="type-micro mb-6 flex gap-2 text-ink-muted">
        {(["email", "code", "done"] as Step[]).map((s, i) => {
          const idx = ["email", "code", "done"].indexOf(step);
          return (
            <li key={s} className="flex flex-1 flex-col gap-2">
              <span className={cx("h-0.5", i <= idx ? "bg-accent-orange" : "bg-subtle")} />
              <span className={i === idx ? "text-ink-primary" : undefined}>
                {i + 1}. {s === "email" ? "Email" : s === "code" ? "Code" : "Saved"}
              </span>
            </li>
          );
        })}
      </ol>

      {step === "email" && (
        <div className="flex flex-col gap-4">
          <p className="type-body text-ink-secondary">
            Confirm once to access student tickets. Your email is never stored.
          </p>
          <label className="flex flex-col gap-2">
            <span className="type-body font-medium text-ink-primary">University email</span>
            <input
              type="email"
              autoFocus
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && sendCode()}
              placeholder="you@stu.cmb.ac.lk"
              className={cx(
                "type-data h-11 rounded-control border bg-canvas px-3 text-ink-primary placeholder:text-ink-muted focus:outline-none",
                error ? "border-status-red" : "border-subtle focus:border-strong",
              )}
            />
          </label>
          {error && <p className="type-body text-status-red">{error}</p>}
          <div className="rounded-control border border-subtle bg-surface p-4">
            <p className="type-micro mb-2 text-ink-muted">Supported campuses</p>
            <p className="type-data flex flex-wrap gap-x-3 gap-y-1 text-[12px] text-ink-secondary">
              {STUDENT_DOMAINS.map((d) => (
                <span key={d}>@{d}</span>
              ))}
            </p>
          </div>
        </div>
      )}

      {step === "code" && (
        <div className="flex flex-col gap-4">
          <p className="type-body text-ink-secondary">
            We sent a 6-digit code to <span className="type-data text-ink-primary">{email}</span>.
          </p>
          <div className="flex gap-2">
            {digits.map((d, i) => (
              <input
                key={i}
                ref={(el) => {
                  boxes.current[i] = el;
                }}
                inputMode="numeric"
                aria-label={`Digit ${i + 1}`}
                value={d}
                maxLength={6}
                onChange={(e) => setDigit(i, e.target.value)}
                onKeyDown={(e) => onKey(i, e)}
                className="h-12 w-full min-w-0 rounded-control border border-subtle bg-canvas text-center font-mono text-[18px] font-medium text-ink-primary focus:border-strong focus:outline-none"
              />
            ))}
          </div>
          {error && <p className="type-body text-status-red">{error}</p>}
          <p className="type-micro normal-case tracking-normal text-ink-muted">Demo: any 6 digits work.</p>
          <button
            onClick={() => setStep("email")}
            className="type-button self-start text-ink-secondary underline-offset-4 hover:text-ink-primary hover:underline"
          >
            Change email
          </button>
        </div>
      )}

      {step === "done" && (
        <div className="flex flex-col items-start gap-4">
          <span className="flex h-12 w-12 items-center justify-center rounded-control bg-status-green text-ink-on-bright">
            <Check size={24} strokeWidth={2.5} />
          </span>
          <h3 className="type-card-title">Student pass saved to this browser.</h3>
          <p className="type-body text-ink-secondary">
            You can buy student tickets at any Portkey event. Your email was checked and discarded.
          </p>
        </div>
      )}
    </Drawer>
  );
}
