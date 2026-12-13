"use client";

import {
  CheckCircle2,
  Download,
  KeyRound,
  LoaderCircle,
  ShieldCheck,
  TriangleAlert,
  Upload,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { StudentBackupPassphraseRequiredError } from "../../../packages/sdk/student-identity.ts";
import {
  ApiClientError,
  requestStudentVerificationApi,
  retryStudentCredentialApi,
  verifyStudentOtpApi,
  type StudentCredentialStatus,
} from "@/lib/api";
import { waitForStudentCredential } from "@/lib/cardano/student-purchase";
import { useStore } from "@/lib/store";
import {
  buildEncryptedStudentBackupFile,
  buildRawCliStudentSecretFile,
  downloadBrowserFile,
  getOrCreateStudentIdentityForVerification,
  importStudentIdentity,
  markStudentIdentityBackedUp,
  parseRecoveredStudentBackupFile,
  readStudentIdentity,
  StudentIdentityMissingOnDeviceError,
  StudentIdentityOverwriteError,
  type StoredStudentIdentityV1,
} from "@/lib/student-identity";
import { Button, cx } from "./ui";

const fieldClass =
  "h-11 min-w-0 rounded-control border border-field bg-canvas px-3 text-ink-primary focus:border-strong md:h-10";

const issuanceMessages: Record<Exclude<StudentCredentialStatus["state"], "unverified" | "confirmed">, string> = {
  pending_registration: "Creating your student pass. Keep this window open or check back shortly.",
  submitted: "Waiting for your student pass to be confirmed.",
  retryable_failure: "Your pass hasn’t been confirmed yet. Try again on this device.",
  terminal_failure: "We couldn’t issue your student pass. Contact the event organiser.",
};

function readLocalIdentitySafe(accountId: string | null): {
  identity: StoredStudentIdentityV1 | null;
  readError: string | null;
} {
  if (!accountId || typeof window === "undefined") {
    return { identity: null, readError: null };
  }
  try {
    return { identity: readStudentIdentity(window.localStorage, accountId), readError: null };
  } catch (err) {
    return {
      identity: null,
      readError: err instanceof Error ? err.message : "Could not read local student credential.",
    };
  }
}

export function VerifyDrawer() {
  const { verifyOpen, session, backendAccountId } = useStore();
  return verifyOpen ? (
    <VerificationForm key={`${session?.id ?? "anon"}:${backendAccountId ?? "none"}`} initialEmail={session?.email ?? ""} />
  ) : null;
}

function StudentSignIn() {
  const { apiOnline, eventsLoading, session, requestEmailOtp, verifyEmailOtp } = useStore();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (eventsLoading) {
    return <p role="status" className="type-body text-ink-secondary">Checking your sign-in…</p>;
  }
  if (!apiOnline) {
    return (
      <div className="flex flex-col gap-4">
        <p role="alert" className="type-body text-ink-secondary">
          Portkey can’t reach the sign-in service. Reconnect and reload the page to verify your university email.
        </p>
        <Button variant="outline" onClick={() => window.location.reload()}>Reload page</Button>
      </div>
    );
  }

  const signIn = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (!sent) {
        await requestEmailOtp(email, "attendee");
        setSent(true);
      } else {
        await verifyEmailOtp({ email, code, role: "attendee" });
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Could not reach Portkey. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={signIn} className="flex flex-col gap-4">
      <div>
        <h3 className="type-section">Sign in to Portkey</h3>
        <p className="type-body mt-2 text-ink-secondary">
          {sent ? <>Enter the login code sent to <strong>{email.trim()}</strong>.</> :
            <>Use your attendee account email. Once signed in, you can verify your university email here.</>}
        </p>
        {session && !sent && (
          <p className="type-body mt-2 text-[13px] text-ink-secondary">
            A saved profile or preview account can’t verify student status.
          </p>
        )}
      </div>
      {sent ? (
        <label className="flex flex-col gap-2">
          <span className="type-body font-medium">6-digit login code</span>
          <input required inputMode="numeric" autoComplete="one-time-code" maxLength={6} disabled={busy}
            className={fieldClass + " font-mono tracking-[0.2em]"} value={code}
            onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))} />
        </label>
      ) : (
        <label className="flex flex-col gap-2">
          <span className="type-body font-medium">Attendee email</span>
          <input required type="email" autoComplete="email" disabled={busy} className={fieldClass}
            value={email} onChange={(event) => setEmail(event.target.value)} />
        </label>
      )}
      {error && <p role="alert" className="type-body text-status-red">{error}</p>}
      <Button type="submit" block disabled={busy || (sent && code.length !== 6)}>
        {busy && <LoaderCircle size={15} className="animate-spin" />}
        {sent ? "Sign in and continue" : "Send login code"}
      </Button>
      {sent && (
        <Button type="button" variant="outline" disabled={busy}
          onClick={() => { setSent(false); setCode(""); setError(null); }}>
          Change email or resend
        </Button>
      )}
    </form>
  );
}

function VerificationForm({ initialEmail }: { initialEmail: string }) {
  const {
    closeVerify,
    verified,
    studentAccountAvailable,
    studentCredentialUnavailable,
    backendAccountId,
    studentCredential,
    refreshStudentCredential,
  } = useStore();

  const [step, setStep] = useState<"email" | "otp" | "issuance">("email");
  const [email, setEmail] = useState(initialEmail);
  const [otp, setOtp] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [issuance, setIssuance] = useState<StudentCredentialStatus | null>(null);

  const [localIdentity, setLocalIdentity] = useState<StoredStudentIdentityV1 | null>(() =>
    readLocalIdentitySafe(backendAccountId).identity,
  );
  const [identityError, setIdentityError] = useState<string | null>(() =>
    readLocalIdentitySafe(backendAccountId).readError,
  );

  // Backup state
  const [backupOpen, setBackupOpen] = useState(false);
  const [backupPassphrase, setBackupPassphrase] = useState("");
  const [backupNotice, setBackupNotice] = useState<string | null>(null);

  // Restore / CLI recovery state
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [restoreBytes, setRestoreBytes] = useState<Uint8Array | null>(null);
  const [restoreFilename, setRestoreFilename] = useState<string | null>(null);
  const [restorePassphrase, setRestorePassphrase] = useState("");
  const [needsRestorePassphrase, setNeedsRestorePassphrase] = useState(false);
  const [overwritePrompt, setOverwritePrompt] = useState<StudentIdentityOverwriteError | null>(null);
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const [restoreNotice, setRestoreNotice] = useState<string | null>(null);

  const lifecycle = useRef<AbortController | null>(null);
  const effectiveStep = studentCredential && studentCredential.state !== "unverified" ? "issuance" : step;
  const effectiveCredential = effectiveStep === "issuance" ? (issuance ?? studentCredential) : studentCredential;

  const syncLocalIdentity = useCallback(() => {
    const { identity, readError } = readLocalIdentitySafe(backendAccountId);
    setLocalIdentity(identity);
    setIdentityError(readError);
    return identity;
  }, [backendAccountId]);

  useEffect(() => {
    const controller = new AbortController();
    lifecycle.current = controller;
    void refreshStudentCredential(controller.signal);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeVerify();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      controller.abort();
      window.removeEventListener("keydown", onKey);
    };
  }, [closeVerify, refreshStudentCredential]);

  // If the server already shows a pending or submitted credential on open/refresh, continue polling automatically.
  useEffect(() => {
    if (!studentCredential || (studentCredential.state !== "pending_registration" && studentCredential.state !== "submitted")) {
      return;
    }
    const signal = lifecycle.current?.signal;
    void waitForStudentCredential(studentCredential, () => refreshStudentCredential(signal)).then((latest) => {
      if (!signal?.aborted && latest) setIssuance(latest);
    });
  }, [studentCredential, refreshStudentCredential]);

  const resolveIdentityForVerification = () => {
    if (!backendAccountId) {
      throw new Error("Sign in to verify your student status.");
    }
    const createdOrExisting = getOrCreateStudentIdentityForVerification(window.localStorage, {
      accountId: backendAccountId,
      credential: effectiveCredential,
      universityEmail: email,
    });
    setLocalIdentity(createdOrExisting);
    setIdentityError(null);
    return createdOrExisting;
  };

  const handleVerificationError = (err: unknown, fallback: string) => {
    // An invalid university code also returns 401. Only a lost session needs sign-in.
    if (err instanceof ApiClientError && err.code === "UNAUTHENTICATED") {
      void refreshStudentCredential(lifecycle.current?.signal);
    }
    if (err instanceof StudentIdentityMissingOnDeviceError) setRestoreOpen(true);
    setError(err instanceof Error ? err.message : fallback);
  };

  const sendCode = async (event: FormEvent) => {
    event.preventDefault();
    if (!studentAccountAvailable || waiting) return;
    setWaiting(true);
    setError(null);
    setRestoreNotice(null);
    try {
      const identity = resolveIdentityForVerification();
      await requestStudentVerificationApi(email.trim().toLowerCase(), identity.commitmentHex);
      setStep("otp");
    } catch (err) {
      handleVerificationError(err, "Could not send a verification code.");
    } finally {
      setWaiting(false);
    }
  };

  const followIssuance = async (initial: StudentCredentialStatus) => {
    const signal = lifecycle.current?.signal;
    setIssuance(initial);
    setStep("issuance");
    const result =
      initial.state === "confirmed"
        ? await refreshStudentCredential(signal)
        : await waitForStudentCredential(initial, () => refreshStudentCredential(signal));
    if (!signal?.aborted) {
      setIssuance(result);
      syncLocalIdentity();
    }
  };

  const verifyCode = async (event: FormEvent) => {
    event.preventDefault();
    if (!studentAccountAvailable || waiting || !/^\d{6}$/.test(otp)) return;
    setWaiting(true);
    setError(null);
    try {
      const identity = resolveIdentityForVerification();
      const initial = await verifyStudentOtpApi(email.trim().toLowerCase(), identity.commitmentHex, otp);
      await followIssuance(initial);
    } catch (err) {
      handleVerificationError(err, "The student code could not be verified.");
    } finally {
      setWaiting(false);
    }
  };

  const refresh = async (retry: boolean) => {
    setWaiting(true);
    setError(null);
    try {
      if (retry) {
        await followIssuance(await retryStudentCredentialApi());
      } else {
        const status = await refreshStudentCredential(lifecycle.current?.signal);
        setIssuance(status);
        setStep(status?.state === "unverified" ? "email" : "issuance");
        syncLocalIdentity();
      }
    } catch (err) {
      handleVerificationError(err, "Could not refresh credential status.");
    } finally {
      setWaiting(false);
    }
  };

  const handleEncryptedBackup = async (event: FormEvent) => {
    event.preventDefault();
    if (!backendAccountId || !localIdentity) return;
    setError(null);
    setBackupNotice(null);
    try {
      const file = await buildEncryptedStudentBackupFile(
        localIdentity,
        backupPassphrase,
        effectiveCredential?.deployment,
      );
      downloadBrowserFile(file.filename, file.json, "application/json");
      const updated = markStudentIdentityBackedUp(
        window.localStorage,
        backendAccountId,
        effectiveCredential?.deployment,
      );
      setLocalIdentity(updated);
      setBackupPassphrase("");
      setBackupOpen(false);
      setBackupNotice(`Encrypted backup saved as ${file.filename}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not export encrypted student backup.");
    }
  };

  const handleRawCliBackup = () => {
    if (!backendAccountId || !localIdentity) return;
    setError(null);
    setBackupNotice(null);
    try {
      const file = buildRawCliStudentSecretFile(localIdentity);
      downloadBrowserFile(file.filename, file.bytes, "application/octet-stream");
      const updated = markStudentIdentityBackedUp(
        window.localStorage,
        backendAccountId,
        effectiveCredential?.deployment,
      );
      setLocalIdentity(updated);
      setBackupNotice(`Unencrypted student pass saved as ${file.filename}. Keep this file private.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not export CLI student key.");
    }
  };

  const handleRestoreFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    setError(null);
    setRestoreNotice(null);
    setOverwritePrompt(null);
    setConfirmOverwrite(false);
    if (!file) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    setRestoreBytes(bytes);
    setRestoreFilename(file.name);
    setNeedsRestorePassphrase(false);
    await attemptRestore(bytes, restorePassphrase, false);
  };

  const attemptRestore = async (bytes: Uint8Array, passphrase: string, allowReplace: boolean) => {
    if (!backendAccountId) return;
    setError(null);
    setRestoreNotice(null);
    try {
      const recovered = await parseRecoveredStudentBackupFile(bytes, passphrase || undefined);
      try {
        const imported = importStudentIdentity(window.localStorage, {
          accountId: backendAccountId,
          secret: recovered.secret,
          universityEmail: recovered.universityEmail ?? (email.trim() || undefined),
          deployment: recovered.deployment,
          credential: effectiveCredential,
          allowReplaceExisting: allowReplace,
        });
        setLocalIdentity(imported);
        setIdentityError(null);
        setRestoreBytes(null);
        setRestoreFilename(null);
        setRestorePassphrase("");
        setNeedsRestorePassphrase(false);
        setOverwritePrompt(null);
        setConfirmOverwrite(false);
        setRestoreOpen(false);
        if (recovered.universityEmail && !email) {
          setEmail(recovered.universityEmail);
        }
        setRestoreNotice("Student pass restored in this browser.");
      } finally {
        recovered.secret.fill(0);
      }
    } catch (err) {
      if (err instanceof StudentBackupPassphraseRequiredError) {
        setNeedsRestorePassphrase(true);
        return;
      }
      if (err instanceof StudentIdentityOverwriteError) {
        setOverwritePrompt(err);
        return;
      }
      setError(err instanceof Error ? err.message : "Could not restore student credential file.");
    }
  };

  const submitRestoreForm = async (event: FormEvent) => {
    event.preventDefault();
    if (!restoreBytes) return;
    await attemptRestore(restoreBytes, restorePassphrase, confirmOverwrite);
  };

  const status = effectiveCredential?.state;
  const statusMessage = status && status !== "confirmed" && status !== "unverified" ? issuanceMessages[status] : null;
  const canEnterEmail = studentAccountAvailable && studentCredential?.state === "unverified" && effectiveStep === "email";
  const showOtp = studentAccountAvailable && effectiveStep === "otp";
  const missingLocalKeyForRegistered =
    Boolean(studentAccountAvailable && effectiveCredential && effectiveCredential.state !== "unverified" && !localIdentity);

  const activeProgressLabel = !studentAccountAvailable
    ? "Sign in with your account first"
    : missingLocalKeyForRegistered
      ? "Restore your student pass"
      : verified && localIdentity
        ? "Student status verified"
        : status === "pending_registration" || status === "submitted"
          ? "Creating your student pass"
          : effectiveStep === "otp" || waiting
            ? "Verifying university email"
            : "Verifying university email";

  const progressStageIndex =
    verified && localIdentity ? 3 : status === "pending_registration" || status === "submitted" ? 2 : 1;

  const formError = (error ?? identityError) && (
    <p role="alert" className="type-body flex items-start gap-2 rounded-control border border-status-red bg-canvas p-3 text-[13px] text-status-red">
      <TriangleAlert size={15} className="mt-0.5 shrink-0" />
      <span>{error ?? identityError}</span>
    </p>
  );

  const restorePanel = (
    <form onSubmit={submitRestoreForm} className="flex flex-col gap-3 rounded-control border border-subtle bg-canvas p-3.5">
      <div className="flex items-center justify-between gap-2">
        <p className="type-section flex items-center gap-2 text-[14px]">
          <Upload size={15} className="text-accent-blue" /> Restore student pass
        </p>
        {!missingLocalKeyForRegistered && (
          <button
            type="button"
            onClick={() => {
              setRestoreOpen(false);
              setRestoreBytes(null);
              setOverwritePrompt(null);
            }}
            className="type-micro text-ink-secondary hover:text-ink-primary"
          >
            Hide
          </button>
        )}
      </div>
      <p className="type-body text-[13px] text-ink-secondary">
        Choose your encrypted Portkey backup or an original .secret file. The file stays on this device.
      </p>
      <label className="type-body flex cursor-pointer items-center justify-center gap-2 rounded-control border border-field bg-surface px-3 py-2 text-[13px] font-medium hover:border-strong">
        <Upload size={14} />
        <span>{restoreFilename ?? "Choose backup file"}</span>
        <input
          type="file"
          accept=".json,.secret,.txt,*/*"
          className="sr-only"
          onChange={(event) => void handleRestoreFileChange(event)}
        />
      </label>
      {needsRestorePassphrase && (
        <label className="flex flex-col gap-1.5">
          <span className="type-body text-[13px] font-medium">Backup passphrase</span>
          <input
            type="password"
            required
            value={restorePassphrase}
            onChange={(event) => setRestorePassphrase(event.target.value)}
            className={fieldClass}
            autoComplete="off"
          />
        </label>
      )}
      {overwritePrompt && (
        <div className="flex flex-col gap-2 rounded-control border border-subtle bg-surface p-3 text-[12px]">
          <p className="type-body text-ink-primary">{overwritePrompt.message}</p>
          <p className="font-mono text-ink-secondary">
            Current: {overwritePrompt.existingCommitmentHex.slice(0, 14)}… · Backup: {overwritePrompt.incomingCommitmentHex.slice(0, 14)}…
          </p>
          <label className="flex items-center gap-2 text-[13px]">
            <input
              type="checkbox"
              checked={confirmOverwrite}
              onChange={(event) => setConfirmOverwrite(event.target.checked)}
            />
            <span>Replace the local student key for this account</span>
          </label>
        </div>
      )}
      {restoreBytes && (needsRestorePassphrase || overwritePrompt) && (
        <Button type="submit" disabled={Boolean(overwritePrompt && !confirmOverwrite)}>
          Unlock and restore credential
        </Button>
      )}
    </form>
  );

  const restoreOption = restoreOpen ? restorePanel : (
    <button
      type="button"
      onClick={() => setRestoreOpen(true)}
      className="type-micro text-left text-ink-secondary underline hover:text-ink-primary"
    >
      Restore from a backup
    </button>
  );

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-scrim" onClick={closeVerify}>
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Verify university status"
        onClick={(event) => event.stopPropagation()}
        className={cx(
          "flex h-full w-full max-w-[420px] flex-col overflow-y-auto border-l border-strong bg-surface p-5 text-ink-primary [overflow-wrap:anywhere] md:p-6",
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

        <div className="mt-5 flex flex-1 flex-col gap-5">
          {studentAccountAvailable && !studentCredentialUnavailable && (
            <div className="rounded-control border border-subtle bg-canvas p-3.5">
              <div className="flex items-center justify-between gap-2">
                <p role="status" className="type-body flex items-center gap-2 text-[13px] font-medium text-ink-primary">
                  {(waiting || status === "pending_registration" || status === "submitted") && (
                    <LoaderCircle size={14} className="animate-spin text-accent-blue" />
                  )}
                  {verified && localIdentity && <CheckCircle2 size={15} className="text-status-green" />}
                  <span>{activeProgressLabel}</span>
                </p>
                <span className="font-mono text-[11px] text-ink-secondary">{progressStageIndex}/3</span>
              </div>
              <ol className="mt-2.5 grid grid-cols-3 gap-1.5 text-[11px]">
                <li
                  className={cx(
                    "border-t-2 pt-1.5",
                    progressStageIndex >= 1 ? "border-accent-blue text-ink-primary" : "border-subtle text-ink-secondary",
                  )}
                >
                  1. Verify email
                </li>
                <li
                  className={cx(
                    "border-t-2 pt-1.5",
                    progressStageIndex >= 2 ? "border-accent-blue text-ink-primary" : "border-subtle text-ink-secondary",
                  )}
                >
                  2. Create pass
                </li>
                <li
                  className={cx(
                    "border-t-2 pt-1.5",
                    progressStageIndex >= 3 ? "border-status-green text-ink-primary" : "border-subtle text-ink-secondary",
                  )}
                >
                  3. Verified
                </li>
              </ol>
            </div>
          )}

          {restoreNotice && (
            <p role="status" className="type-body rounded-control border border-status-green bg-canvas p-3 text-[13px] text-status-green">
              {restoreNotice}
            </p>
          )}
          {backupNotice && (
            <p role="status" className="type-body rounded-control border border-status-green bg-canvas p-3 text-[13px] text-status-green">
              {backupNotice}
            </p>
          )}

          {!studentAccountAvailable ? (
            <StudentSignIn />
          ) : studentCredentialUnavailable ? (
            <div className="flex flex-col gap-4">
              <p role="alert" className="type-body text-ink-secondary">
                You’re signed in, but Portkey couldn’t check your student status. Try again in a moment.
              </p>
              <Button variant="outline" disabled={waiting} onClick={() => void refresh(false)}>
                {waiting && <LoaderCircle size={15} className="animate-spin" />} Retry status check
              </Button>
            </div>
          ) : verified && localIdentity ? (
            <>
              <div className="flex items-start gap-3 rounded-control border border-status-green bg-canvas p-4">
                <CheckCircle2 size={20} className="mt-0.5 shrink-0 text-status-green" />
                <div>
                  <p className="type-section">Student status verified</p>
                  <p className="type-body mt-1 text-ink-secondary">
                    Your student pass is saved in this browser. At checkout, allow Portkey Student to check it on this computer if prompted.
                  </p>
                </div>
              </div>

              <div className="flex flex-col gap-3 rounded-control border border-subtle bg-canvas p-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="type-section flex items-center gap-2 text-[14px]">
                      <KeyRound size={15} className="text-accent-blue" /> Back up your student pass
                    </p>
                    <p className="type-body mt-1 text-[13px] text-ink-secondary">
                      {localIdentity.backedUpAt
                        ? `Last backed up ${new Date(localIdentity.backedUpAt).toLocaleDateString()}.`
                        : "Save an encrypted backup so you can recover this pass in another browser."}
                    </p>
                  </div>
                  {!backupOpen && (
                    <Button variant="outline" onClick={() => setBackupOpen(true)}>
                      <Download size={14} /> Back up
                    </Button>
                  )}
                </div>

                {backupOpen && (
                  <form onSubmit={handleEncryptedBackup} className="flex flex-col gap-3 border-t border-subtle pt-3">
                    <label className="flex flex-col gap-1.5">
                      <span className="type-body text-[13px] font-medium">Encryption passphrase (min 8 chars)</span>
                      <input
                        type="password"
                        minLength={8}
                        required
                        value={backupPassphrase}
                        onChange={(event) => setBackupPassphrase(event.target.value)}
                        className={fieldClass}
                        autoComplete="new-password"
                      />
                    </label>
                    <div className="flex flex-wrap gap-2">
                      <Button type="submit">
                        <Download size={14} /> Download encrypted backup
                      </Button>
                      <Button type="button" variant="outline" onClick={() => setBackupOpen(false)}>
                        Cancel
                      </Button>
                    </div>
                    <button
                      type="button"
                      onClick={handleRawCliBackup}
                      className="type-micro text-left text-ink-secondary underline hover:text-ink-primary"
                    >
                      Advanced · Export an unencrypted .secret file
                    </button>
                  </form>
                )}
              </div>

              {restoreOption}
              {formError}
              <Button block onClick={closeVerify}>Continue</Button>
            </>
          ) : missingLocalKeyForRegistered ? (
            <div className="flex flex-col gap-4">
              <div className="flex items-start gap-3 rounded-control border border-status-red bg-canvas p-4">
                <TriangleAlert size={20} className="mt-0.5 shrink-0 text-status-red" />
                <div>
                  <p className="type-section">Use your original browser or restore a backup</p>
                  <p className="type-body mt-1 text-[13px] text-ink-secondary">
                    You’ve already verified your email. Your pass is in the browser you used then. If you still have access, you can back it up there and restore it here.
                  </p>
                </div>
              </div>
              {restorePanel}
              {formError}
              <Button variant="outline" disabled={waiting} onClick={() => void refresh(false)}>
                {waiting && <LoaderCircle size={15} className="animate-spin" />} Refresh status
              </Button>
            </div>
          ) : canEnterEmail ? (
            <>
              <form onSubmit={sendCode} className="flex flex-col gap-4">
                <div className="flex items-start gap-3 rounded-control border border-subtle bg-canvas p-4">
                  <ShieldCheck size={20} className="mt-0.5 shrink-0 text-accent-blue" />
                  <p className="type-body text-ink-secondary">
                    We’ll send a code to your university email. Portkey saves your student pass in this browser for checkout.
                  </p>
                </div>
                <label className="flex flex-col gap-2">
                  <span className="type-body font-medium">University email</span>
                  <input
                    required
                    type="email"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    className={fieldClass}
                    autoComplete="email"
                  />
                </label>
                {formError}
                <Button type="submit" block disabled={waiting}>
                  {waiting && <LoaderCircle size={15} className="animate-spin" />} Send verification code
                </Button>
              </form>
              {restoreOption}
            </>
          ) : showOtp ? (
            <form onSubmit={verifyCode} className="flex flex-col gap-4">
              <p className="type-body text-ink-secondary">Enter the 6-digit code sent to {email}.</p>
              <label className="flex flex-col gap-2">
                <span className="type-body font-medium">6-digit code</span>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={otp}
                  onChange={(event) => setOtp(event.target.value.replace(/\D/g, ""))}
                  className={fieldClass + " font-mono tracking-[0.2em]"}
                  autoComplete="one-time-code"
                />
              </label>
              {formError}
              <div className="flex gap-2">
                <Button type="button" variant="outline" disabled={waiting} onClick={() => setStep("email")}>
                  Back
                </Button>
                <Button type="submit" className="flex-1" disabled={waiting || otp.length !== 6}>
                  {waiting && <LoaderCircle size={15} className="animate-spin" />} Verify
                </Button>
              </div>
            </form>
          ) : (
            <div className="flex flex-col gap-4">
              <p role="status" className="type-body text-ink-secondary">
                {statusMessage ?? "Checking student credential status."}
              </p>
              {formError}
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" disabled={waiting} onClick={() => void refresh(false)}>
                  {waiting && <LoaderCircle size={15} className="animate-spin" />} Refresh status
                </Button>
                {status === "retryable_failure" && (
                  <Button disabled={waiting} onClick={() => void refresh(true)}>
                    Retry issuance
                  </Button>
                )}
              </div>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
