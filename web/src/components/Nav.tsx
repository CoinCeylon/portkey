"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense, useState } from "react";
import { Compass, LayoutDashboard, LogOut, RefreshCw, ScanLine, Ticket } from "lucide-react";
import { useStore } from "@/lib/store";
import { cx } from "./ui";

export const NAV = [
  { href: "/", label: "Events", icon: Compass },
  { href: "/passes", label: "Passes", icon: Ticket },
  { href: "/host", label: "Host", icon: LayoutDashboard },
  { href: "/scan", label: "Scan", icon: ScanLine },
] as const;

function isActive(pathname: string, href: string) {
  return href === "/" ? pathname === "/" || pathname.startsWith("/events") : pathname.startsWith(href);
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <Link
      href="/"
      className={cx("font-display text-[20px] font-bold leading-none tracking-[-0.02em] text-ink-primary", className)}
      style={{ fontVariationSettings: '"SOFT" 0, "opsz" 72' }}
    >
      PORTKEY<span className="text-accent-orange">.</span>
    </Link>
  );
}

function DesktopLinks({ pathname }: { pathname: string | null }) {
  return (
    <nav className="hidden h-full items-stretch gap-2 md:flex">
      {NAV.map((n) => {
        const active = pathname !== null && isActive(pathname, n.href);
        return (
          <Link
            key={n.href}
            href={n.href}
            className={cx(
              "type-button flex items-center border-b-2 px-3 pt-0.5 transition-colors",
              active ? "border-accent-blue text-ink-primary" : "border-transparent text-ink-muted hover:text-ink-secondary",
            )}
          >
            {n.label}
          </Link>
        );
      })}
    </nav>
  );
}

function ActiveDesktopLinks() {
  return <DesktopLinks pathname={usePathname()} />;
}

export function CurrencyToggle() {
  const { currency, setCurrency } = useStore();
  return (
    <div role="group" aria-label="Display currency" className="flex rounded-control border border-subtle bg-surface p-0.5">
      {(["LKR", "ADA"] as const).map((c) => (
        <button
          key={c}
          aria-pressed={currency === c}
          onClick={() => setCurrency(c)}
          className={cx(
            "type-micro h-7 rounded-badge px-2.5 transition-colors",
            currency === c ? "bg-elevated text-ink-primary" : "text-ink-muted hover:text-ink-secondary",
          )}
        >
          {c}
        </button>
      ))}
    </div>
  );
}

function WalletControl() {
  const { wallet, verified, openWalletModal, disconnect } = useStore();
  const [menu, setMenu] = useState(false);

  if (!wallet) {
    return (
      <button
        onClick={() => openWalletModal()}
        className="type-button h-9 whitespace-nowrap rounded-control bg-accent-orange px-3 text-ink-on-bright transition-colors hover:bg-accent-orange-hover md:px-4"
      >
        Connect wallet
      </button>
    );
  }

  return (
    <div className="relative">
      <button
        onClick={() => setMenu((m) => !m)}
        className="type-data flex h-9 items-center gap-2 rounded-control border border-subtle bg-surface px-3 text-ink-primary hover:border-strong"
      >
        <span className="h-1.5 w-1.5 bg-accent-blue" aria-hidden />
        {wallet.short} · {wallet.tag}
        {verified && (
          <span className="type-micro hidden items-center gap-1 border-l border-subtle pl-2 normal-case tracking-normal text-ink-secondary sm:flex">
            <span className="h-1.5 w-1.5 rounded-full bg-status-green" aria-hidden />
            Student
          </span>
        )}
      </button>
      {menu && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setMenu(false)} />
          <div className="absolute right-0 top-11 z-50 w-48 rounded-control border border-strong bg-elevated p-1">
            <p className="type-micro px-3 py-2 normal-case tracking-normal text-ink-muted">addr_test1q9…8f4a</p>
            <button
              onClick={() => {
                setMenu(false);
                openWalletModal();
              }}
              className="type-button flex w-full items-center gap-2 rounded-badge px-3 py-2 text-left text-ink-secondary hover:bg-surface hover:text-ink-primary"
            >
              <RefreshCw size={16} /> Switch wallet
            </button>
            <button
              onClick={() => {
                disconnect();
                setMenu(false);
              }}
              className="type-button flex w-full items-center gap-2 rounded-badge px-3 py-2 text-left text-ink-secondary hover:bg-surface hover:text-ink-primary"
            >
              <LogOut size={16} /> Disconnect
            </button>
          </div>
        </>
      )}
    </div>
  );
}

export function TopNav() {
  return (
    <header className="fixed inset-x-0 top-0 z-40 h-14 border-b border-subtle bg-canvas">
      <div className="mx-auto flex h-full max-w-[1168px] items-center justify-between gap-4 px-4 md:px-6">
        <Wordmark />
        <Suspense fallback={<DesktopLinks pathname={null} />}>
          <ActiveDesktopLinks />
        </Suspense>
        <div className="flex items-center gap-2">
          <CurrencyToggle />
          <WalletControl />
        </div>
      </div>
    </header>
  );
}

function BottomLinks({ pathname }: { pathname: string | null }) {
  return (
    <>
      {NAV.map((n) => {
        const active = pathname !== null && isActive(pathname, n.href);
        const Icon = n.icon;
        return (
          <Link
            key={n.href}
            href={n.href}
            className={cx(
              "relative flex flex-1 flex-col items-center justify-center gap-1",
              active ? "text-ink-primary" : "text-ink-muted",
            )}
          >
            {active && <span className="absolute inset-x-6 top-0 h-0.5 bg-accent-blue" aria-hidden />}
            <Icon size={18} strokeWidth={1.75} />
            <span className="text-[11px] font-semibold leading-[14px]">{n.label}</span>
          </Link>
        );
      })}
    </>
  );
}

function ActiveBottomLinks() {
  return <BottomLinks pathname={usePathname()} />;
}

export function BottomBar() {
  return (
    <nav className="fixed inset-x-0 bottom-0 z-40 flex h-[60px] border-t border-subtle bg-surface md:hidden">
      <Suspense fallback={<BottomLinks pathname={null} />}>
        <ActiveBottomLinks />
      </Suspense>
    </nav>
  );
}
