"use client";

import { Check } from "lucide-react";
import { useStore, type Role } from "@/lib/store";
import { Wordmark } from "./Nav";
import { cx } from "./ui";

const ROLES: Array<{ id: Role; label: string }> = [
  { id: "attendee", label: "Attendee" },
  { id: "host", label: "Host" },
  { id: "scan", label: "Scan" },
];

function DemoCheck({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="type-body flex cursor-pointer items-center gap-2 text-[12px] text-ink-muted hover:text-ink-secondary">
      <input type="checkbox" className="peer sr-only" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span
        className={cx(
          "flex h-3.5 w-3.5 items-center justify-center rounded-badge border peer-focus-visible:outline-2 peer-focus-visible:outline-accent-blue",
          checked ? "border-ink-primary bg-ink-primary text-ink-on-bright" : "border-strong bg-canvas",
        )}
        aria-hidden
      >
        {checked && <Check size={10} strokeWidth={3} />}
      </span>
      {label}
    </label>
  );
}

export function Footer() {
  const { role, setRole, wallet, connect, disconnect, verified, setVerified } = useStore();
  return (
    <footer className="mt-auto border-t border-subtle bg-surface">
      <div className="mx-auto flex max-w-[1168px] flex-col gap-6 px-4 py-10 md:flex-row md:items-center md:justify-between md:px-6">
        <div className="flex flex-col gap-2">
          <Wordmark className="text-[18px]" />
          <p className="type-body text-[12px] text-ink-muted">Fair tickets for louder nights.</p>
        </div>

        <div className="flex items-center gap-2">
          <span className="type-body text-[12px] text-ink-muted">Demo role:</span>
          <div className="flex">
            {ROLES.map((r) => (
              <button
                key={r.id}
                onClick={() => setRole(r.id)}
                aria-pressed={role === r.id}
                className={cx(
                  "type-body h-7 rounded-badge px-2.5 text-[12px] transition-colors",
                  role === r.id ? "bg-elevated text-ink-primary" : "text-ink-muted hover:text-ink-secondary",
                )}
              >
                {r.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-4">
          <DemoCheck checked={!!wallet} onChange={(v) => (v ? connect("1am") : disconnect())} label="Connected" />
          <DemoCheck checked={verified} onChange={setVerified} label="Verified student" />
        </div>
      </div>
    </footer>
  );
}
