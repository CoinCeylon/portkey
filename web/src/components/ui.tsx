"use client";

import { X } from "lucide-react";
import { useEffect, type ButtonHTMLAttributes, type ReactNode } from "react";
import { useStore } from "@/lib/store";
import { formatAlt, formatPrice } from "@/lib/format";

export function cx(...parts: Array<string | false | null | undefined>) {
  return parts.filter(Boolean).join(" ");
}

/* ───────── Button ───────── */

type Variant = "primary" | "outline" | "ghost";

export function Button({
  variant = "primary",
  block,
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; block?: boolean }) {
  return (
    <button
      {...rest}
      className={cx(
        "type-button inline-flex h-11 items-center justify-center gap-2 rounded-control px-4 transition-colors md:h-10",
        "disabled:cursor-not-allowed",
        variant === "primary" &&
          "bg-accent-orange text-ink-on-bright hover:bg-accent-orange-hover disabled:bg-elevated disabled:text-ink-muted",
        variant === "outline" &&
          "border border-strong bg-transparent text-ink-primary hover:bg-elevated disabled:border-subtle disabled:text-ink-muted",
        variant === "ghost" && "text-ink-secondary hover:text-ink-primary disabled:text-ink-muted",
        block && "w-full",
        className,
      )}
    >
      {children}
    </button>
  );
}

/* ───────── Badge ───────── */

type Tone = "amber" | "green" | "red" | "blue" | "neutral" | "orange";

export function Badge({ tone = "neutral", children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return (
    <span
      className={cx(
        "type-micro inline-flex h-5 items-center gap-1 whitespace-nowrap rounded-badge px-1.5 normal-case tracking-[0.02em]",
        tone === "amber" && "bg-accent-amber text-ink-on-bright",
        tone === "orange" && "bg-accent-orange text-ink-on-bright",
        tone === "green" && "bg-status-green text-ink-on-bright",
        tone === "red" && "bg-status-red text-white",
        tone === "blue" && "border border-accent-blue text-accent-blue",
        tone === "neutral" && "border border-strong text-ink-secondary",
        className,
      )}
    >
      {children}
    </span>
  );
}

/* ───────── Price (respects LKR | ADA toggle) ───────── */

export function Price({
  lkr,
  stacked,
  className,
  primaryClassName = "text-ink-primary",
}: {
  lkr: number;
  stacked?: boolean;
  className?: string;
  primaryClassName?: string;
}) {
  const { currency } = useStore();
  return (
    <span className={cx(stacked ? "flex flex-col" : "inline-flex items-baseline gap-2", className)}>
      <span className={cx("type-data", primaryClassName)}>{formatPrice(lkr, currency)}</span>
      <span className="type-mono-micro text-ink-muted">{formatAlt(lkr, currency)}</span>
    </span>
  );
}

/* ───────── Tabs ───────── */

export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
  className,
}: {
  tabs: Array<{ id: T; label: string }>;
  value: T;
  onChange: (v: T) => void;
  className?: string;
}) {
  return (
    <div role="tablist" className={cx("flex border-b border-subtle", className)}>
      {tabs.map((t) => (
        <button
          key={t.id}
          role="tab"
          aria-selected={value === t.id}
          onClick={() => onChange(t.id)}
          className={cx(
            "type-button relative -mb-px h-11 px-4 transition-colors",
            value === t.id
              ? "border-b-2 border-accent-blue text-ink-primary"
              : "border-b-2 border-transparent text-ink-muted hover:text-ink-secondary",
          )}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

/* ───────── Overlay plumbing ───────── */

function useLockScroll(open: boolean, onClose: () => void) {
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);
}

/** Opaque matte modal. The backdrop is solid canvas — no translucency, no blur. */
export function Modal({
  open,
  onClose,
  title,
  children,
  width = "max-w-[440px]",
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  width?: string;
}) {
  useLockScroll(open, onClose);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-canvas sm:items-center sm:p-6" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
        className={cx(
          "pk-modal-in flex max-h-full w-full flex-col overflow-y-auto rounded-t-control border border-strong bg-elevated sm:rounded-control",
          width,
        )}
      >
        <div className="flex items-center justify-between border-b border-subtle px-6 py-4">
          <h2 className="type-card-title">{title}</h2>
          <button onClick={onClose} aria-label="Close" className="p-1 text-ink-secondary hover:text-ink-primary">
            <X size={18} />
          </button>
        </div>
        <div className="p-6">{children}</div>
      </div>
    </div>
  );
}

/** Right-side slide-over drawer (full width on mobile). */
export function Drawer({
  open,
  onClose,
  title,
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  useLockScroll(open, onClose);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-canvas" onClick={onClose}>
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
        className="pk-drawer-in flex h-full w-full flex-col border-l border-strong bg-elevated sm:max-w-[480px]"
      >
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-subtle px-6">
          <h2 className="type-section">{title}</h2>
          <button onClick={onClose} aria-label="Close" className="p-1 text-ink-secondary hover:text-ink-primary">
            <X size={18} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-6">{children}</div>
        {footer && <div className="shrink-0 border-t border-subtle p-6">{footer}</div>}
      </aside>
    </div>
  );
}

/* ───────── Misc ───────── */

export function MicroLabel({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cx("type-mono-micro uppercase text-ink-muted", className)}>{children}</p>;
}

export function RulesStrip({ limit, limitUnit, capPct, royaltyPct }: { limit: number; limitUnit: string; capPct: number; royaltyPct: number }) {
  const items = [`Limit: ${limit} / ${limitUnit}`, `Resale cap: ${capPct}%`, `Royalty: ${royaltyPct}%`];
  return (
    <div className="type-data flex flex-wrap items-center gap-x-2.5 gap-y-1 border-y border-subtle py-3 text-ink-secondary">
      {items.map((t, i) => (
        <span key={t} className="inline-flex items-center gap-2.5 whitespace-nowrap">
          {t}
          {i < items.length - 1 && (
            <span aria-hidden className="text-ink-muted">
              ·
            </span>
          )}
        </span>
      ))}
    </div>
  );
}

export function EmptyState({ title, body, action }: { title: string; body?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-3 rounded-control border border-subtle bg-surface p-6">
      <h3 className="type-card-title">{title}</h3>
      {body && <p className="type-body text-ink-secondary">{body}</p>}
      {action}
    </div>
  );
}
