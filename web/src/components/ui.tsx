"use client";

import { Check, ChevronDown, X } from "lucide-react";
import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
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
          "bg-accent-orange text-ink-on-bright enabled:hover:bg-accent-orange-hover disabled:bg-elevated disabled:text-ink-muted",
        variant === "outline" &&
          "border border-strong bg-surface text-ink-primary enabled:hover:bg-elevated disabled:bg-canvas disabled:border-subtle disabled:text-ink-muted",
        variant === "ghost" && "text-ink-secondary enabled:hover:text-ink-primary disabled:text-ink-muted",
        block && "w-full",
        className,
      )}
    >
      {children}
    </button>
  );
}

/* ───────── Badge (high-contrast paper stamps) ───────── */

type Tone = "amber" | "green" | "red" | "blue" | "neutral" | "orange";

export function Badge({ tone = "neutral", children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return (
    <span
      className={cx(
        "type-micro inline-flex h-5 items-center gap-1 whitespace-nowrap rounded-badge px-1.5",
        tone === "amber" && "border border-[var(--badge-amber-border)] bg-[var(--badge-amber-bg)] text-[var(--badge-amber-ink)]",
        tone === "orange" && "bg-accent-orange text-ink-on-bright",
        tone === "green" && "border border-[var(--badge-green-border)] bg-[var(--badge-green-bg)] text-[var(--badge-green-ink)]",
        tone === "red" && "border border-[var(--badge-red-border)] bg-[var(--badge-red-bg)] text-[var(--badge-red-ink)]",
        tone === "blue" && "border border-[var(--badge-blue-border)] bg-[var(--badge-blue-bg)] text-[var(--badge-blue-ink)]",
        tone === "neutral" && "border border-[var(--badge-neutral-border)] bg-[var(--badge-neutral-bg)] text-[var(--badge-neutral-ink)]",
        className,
      )}
    >
      {children}
    </span>
  );
}

/* ───────── SelectMenu (custom accessible dropdown — zero OS double arrows) ───────── */

export function SelectMenu({
  options,
  value,
  onChange,
  ariaLabel,
  variant = "box",
  className,
}: {
  options: Array<{ value: string; label: string }>;
  value: string;
  onChange: (value: string) => void;
  ariaLabel: string;
  variant?: "box" | "inline";
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const current = options.find((o) => o.value === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={rootRef} className={cx("relative inline-block min-w-0 max-w-full", className)}>
      <button
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={cx(
          "type-button flex items-center justify-between gap-2 rounded-control transition-colors",
          variant === "box"
            ? "h-11 w-full border border-field bg-surface px-3 text-ink-primary hover:border-strong md:h-10"
            : "h-9 max-w-full border border-field bg-surface px-3 text-accent-blue hover:border-strong",
        )}
      >
        <span className="truncate">{current?.label ?? ""}</span>
        <ChevronDown
          size={14}
          className={cx("shrink-0 transition-transform", variant === "inline" ? "text-accent-blue" : "text-ink-muted", open && "rotate-180")}
        />
      </button>

      {open && (
        <ul
          role="listbox"
          aria-label={ariaLabel}
          className="absolute left-0 top-[calc(100%+4px)] z-50 min-w-full max-w-[min(calc(100vw-2rem),24rem)] max-h-64 overflow-y-auto rounded-control border border-strong bg-surface p-1"
        >
          {options.map((o) => {
            const selected = o.value === value;
            return (
              <li key={o.value} role="option" aria-selected={selected}>
                <button
                  type="button"
                  onClick={() => {
                    onChange(o.value);
                    setOpen(false);
                  }}
                  className={cx(
                    "type-button flex w-full items-center justify-between gap-3 rounded-badge px-2.5 py-2 text-left transition-colors",
                    selected ? "bg-elevated text-ink-primary" : "text-ink-secondary hover:bg-canvas hover:text-ink-primary",
                  )}
                >
                  <span className="min-w-0 [overflow-wrap:anywhere]">{o.label}</span>
                  {selected && <Check size={14} className="shrink-0 text-accent-orange" />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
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
    <span className={cx("shrink-0 whitespace-nowrap", stacked ? "flex flex-col" : "inline-flex items-baseline gap-2", className)}>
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
              ? "border-b-2 border-strong text-ink-primary"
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
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-scrim sm:items-center sm:p-6" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
        className={cx(
          "pk-modal-in flex max-h-full w-full min-w-0 flex-col text-ink-primary [overflow-wrap:anywhere] overflow-y-auto rounded-t-control border border-strong bg-surface sm:rounded-control",
          width,
        )}
      >
        <div className="flex items-center justify-between border-b border-subtle px-6 py-4">
          <h2 className="type-card-title">{title}</h2>
          <button onClick={onClose} aria-label="Close" className="p-1 text-ink-secondary hover:text-ink-primary">
            <X size={18} />
          </button>
        </div>
        <div className="p-5 sm:p-6">{children}</div>
      </div>
    </div>
  );
}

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
    <div className="fixed inset-0 z-50 flex justify-end bg-scrim" onClick={onClose}>
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
        className="pk-drawer-in flex h-full w-full flex-col border-l border-strong bg-surface text-ink-primary [overflow-wrap:anywhere] sm:max-w-[480px]"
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

export function RulesStrip({
  limit,
  limitUnit,
  capPct,
  royaltyPct,
}: {
  limit: number;
  limitUnit: string;
  capPct: number;
  royaltyPct: number;
}) {
  const items = [`Limit: ${limit} / ${limitUnit}`, `Resale cap: ${capPct}%`, `Royalty: ${royaltyPct}%`];
  return (
    <div className="type-data flex flex-wrap items-center gap-x-2.5 gap-y-1 border-y border-strong py-3 text-ink-secondary">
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
    <div className="flex flex-col items-start gap-3 rounded-control border border-strong bg-surface p-6">
      <h2 className="type-card-title">{title}</h2>
      {body && <p className="type-body text-ink-secondary">{body}</p>}
      {action}
    </div>
  );
}
