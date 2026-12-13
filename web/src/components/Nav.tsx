"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Suspense, useMemo, useState } from "react";
import {
  ArrowLeftRight,
  Compass,
  LayoutDashboard,
  LogOut,
  Moon,
  Plus,
  ScanLine,
  Sun,
  Ticket,
  UserCheck,
  Wallet,
} from "lucide-react";
import { useStore } from "@/lib/store";
import { cx } from "./ui";

type NavItem = {
  href: string;
  label: string;
  mobileLabel: string;
  icon: typeof Compass;
};

function useNavItems(): NavItem[] {
  const { session } = useStore();
  return useMemo(() => {
    if (session?.role === "host") {
      return [
        { href: "/host", label: "Manage", mobileLabel: "Manage", icon: LayoutDashboard },
        { href: "/host/new", label: "New Event", mobileLabel: "New Event", icon: Plus },
        { href: "/scan", label: "Scanner", mobileLabel: "Scan", icon: ScanLine },
      ];
    }
    if (session?.role === "scan") {
      return [
        { href: "/scan", label: "Scanner", mobileLabel: "Scan", icon: ScanLine },
      ];
    }
    return [
      { href: "/", label: "Events", mobileLabel: "Explore", icon: Compass },
      { href: "/passes", label: "Passes", mobileLabel: "Passes", icon: Ticket },
    ];
  }, [session?.role]);
}

function isActive(pathname: string, href: string) {
  if (href === "/") return pathname === "/" || pathname.startsWith("/events");
  if (href === "/host") return pathname === "/host" || pathname.startsWith("/host/events");
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function Wordmark({ className }: { className?: string }) {
  const { session } = useStore();
  const homeHref = session?.role === "host" ? "/host" : session?.role === "scan" ? "/scan" : "/";
  return (
    <Link
      href={homeHref}
      className={cx("font-display text-[20px] font-extrabold leading-none tracking-[-0.03em] text-ink-primary", className)}
    >
      PORTKEY<span className="text-accent-orange">.</span>
    </Link>
  );
}

function DesktopLinks({ pathname }: { pathname: string | null }) {
  const items = useNavItems();
  return (
    <nav className="hidden h-full items-stretch gap-2 md:flex">
      {items.map((n) => {
        const active = pathname !== null && isActive(pathname, n.href);
        return (
          <Link
            key={n.href}
            href={n.href}
            className={cx(
              "type-button flex items-center border-b-2 px-3 pt-0.5",
              active ? "border-strong text-ink-primary" : "border-transparent text-ink-secondary hover:text-ink-primary",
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
    <div role="group" aria-label="Display currency" className="flex rounded-control border border-subtle bg-elevated p-0.5">
      {(["LKR", "ADA"] as const).map((c) => (
        <button
          key={c}
          aria-pressed={currency === c}
          onClick={() => setCurrency(c)}
          className={cx(
            "type-mono-micro h-7 rounded-badge px-1 transition-colors min-[375px]:px-2 sm:px-2.5",
            currency === c ? "border border-subtle bg-surface text-ink-primary" : "text-ink-secondary hover:text-ink-primary",
          )}
        >
          {c}
        </button>
      ))}
    </div>
  );
}

function AccountControl() {
  const { session, wallet, verified, openWalletModal, disconnect, logout } = useStore();
  const [menu, setMenu] = useState(false);
  const router = useRouter();

  if (!session) {
    return (
      <div className="flex items-center gap-2">
        {wallet && (
          <button
            onClick={() => openWalletModal()}
            className="type-data hidden h-9 items-center gap-2 rounded-control border border-subtle bg-surface px-3 text-ink-secondary hover:border-strong sm:flex"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-accent-blue" aria-hidden />
            {wallet.short}
          </button>
        )}
        <Link
          href="/login"
          className="type-button inline-flex h-9 items-center whitespace-nowrap rounded-control bg-accent-orange px-3 text-ink-on-bright transition-colors hover:bg-accent-orange-hover md:px-4"
        >
          Sign in
        </Link>
      </div>
    );
  }

  const shortName = session.name.split(" ")[0];
  const roleTag =
    session.role === "host"
      ? "Organiser"
      : session.role === "scan"
        ? session.gate || "Scanner"
        : verified
          ? "Student"
          : "Attendee";

  const dotColor =
    session.role === "host"
      ? "bg-accent-blue"
      : session.role === "scan"
        ? "bg-accent-amber"
        : verified
          ? "bg-status-green"
          : "bg-ink-secondary";

  return (
    <div className="relative">
      <button
        aria-expanded={menu}
        onClick={() => setMenu((m) => !m)}
        className="type-button flex h-9 items-center gap-2 rounded-control border border-strong bg-surface px-2.5 text-ink-primary hover:bg-elevated sm:px-3"
      >
        <span className={cx("h-2 w-2 shrink-0 rounded-full", dotColor)} aria-hidden />
        <span className="max-w-10 truncate min-[375px]:max-w-14 min-[420px]:max-w-[92px]">{shortName}</span>
        <span className="type-micro hidden border-l border-subtle pl-2 text-ink-secondary sm:inline">{roleTag}</span>
      </button>

      {menu && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setMenu(false)} />
          <div className="absolute right-0 top-11 z-50 w-60 rounded-control border border-strong bg-surface p-2">
            <div className="border-b border-subtle px-2 pb-2.5 pt-1">
              <p className="type-section text-[14px] text-ink-primary [overflow-wrap:anywhere]">{session.name}</p>
              <p className="type-data truncate text-[12px] text-ink-muted">{session.email}</p>
              <p className="type-micro mt-1 text-ink-secondary">Role: {roleTag}</p>
            </div>

            <div className="mt-1 flex flex-col gap-0.5">
              {session.role !== "scan" && (
                <button
                  onClick={() => {
                    setMenu(false);
                    openWalletModal();
                  }}
                  className="type-button flex min-h-10 w-full items-center justify-between gap-2 rounded-badge px-2.5 py-2 text-left text-ink-secondary hover:bg-elevated hover:text-ink-primary"
                >
                  <span className="flex items-center gap-2">
                    <Wallet size={15} />
                    {wallet ? `${wallet.short} · ${wallet.tag}` : "Connect wallet"}
                  </span>
                </button>
              )}

              {wallet && session.role !== "scan" && (
                <button
                  onClick={() => {
                    disconnect();
                    setMenu(false);
                  }}
                  className="type-button flex min-h-10 w-full items-center gap-2 rounded-badge px-2.5 py-2 text-left text-ink-muted hover:bg-elevated hover:text-ink-primary"
                >
                  Disconnect wallet
                </button>
              )}

              <Link
                href="/login"
                onClick={() => setMenu(false)}
                className="type-button flex min-h-10 w-full items-center gap-2 rounded-badge px-2.5 py-2 text-left text-ink-secondary hover:bg-elevated hover:text-ink-primary"
              >
                <ArrowLeftRight size={15} /> Switch role
              </Link>

              <button
                onClick={async () => {
                  await logout();
                  setMenu(false);
                  router.push("/login");
                }}
                className="type-button flex min-h-10 w-full items-center gap-2 rounded-badge px-2.5 py-2 text-left text-status-red hover:bg-elevated"
              >
                <LogOut size={15} /> Sign out
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function TopCurrencyGuard() {
  const pathname = usePathname();
  if (pathname?.startsWith("/scan") || pathname?.startsWith("/login")) return null;
  return <CurrencyToggle />;
}

function ThemeToggle() {
  const { theme, toggleTheme } = useStore();
  const isDark = theme === "dark";
  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
      title={isDark ? "Switch to light mode" : "Switch to dark mode"}
      className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-control border border-field bg-surface text-ink-primary hover:border-strong hover:bg-elevated"
    >
      {isDark ? <Sun size={16} /> : <Moon size={16} />}
    </button>
  );
}

export function TopNav() {
  const { wallet } = useStore();
  return (
    <>
      <header className="fixed inset-x-0 top-0 z-40 h-14 border-b border-strong bg-canvas">
        <div className="mx-auto flex h-full max-w-[1168px] items-center justify-between gap-1 px-2 min-[375px]:gap-3 min-[375px]:px-4 md:px-6">
          <Wordmark />
          <Suspense fallback={<DesktopLinks pathname={null} />}>
            <ActiveDesktopLinks />
          </Suspense>
          <div className="flex min-w-0 items-center gap-1 min-[375px]:gap-2">
            <Suspense fallback={null}>
              <TopCurrencyGuard />
            </Suspense>
            <ThemeToggle />
            <AccountControl />
          </div>
        </div>
      </header>
      {wallet?.wrongNetwork && (
        <div
          role="alert"
          className="fixed inset-x-0 top-14 z-30 border-b border-status-red bg-status-red px-4 py-2 text-center text-[13px] font-semibold text-ink-on-bright"
        >
          Switch wallet to Cardano Preprod
        </div>
      )}
    </>
  );
}

function BottomLinks({ pathname }: { pathname: string | null }) {
  const items = useNavItems();
  const { session } = useStore();
  const accountActive = pathname !== null && pathname.startsWith("/login");

  return (
    <>
      {items.map((n) => {
        const active = pathname !== null && isActive(pathname, n.href);
        const Icon = n.icon;
        return (
          <Link
            key={n.href}
            href={n.href}
            className={cx(
              "relative flex min-h-[56px] flex-1 flex-col items-center justify-center gap-1",
              active ? "text-ink-primary" : "text-ink-muted",
            )}
          >
            {active && <span className="absolute inset-x-5 top-0 h-0.5 bg-accent-orange" aria-hidden />}
            <Icon size={18} strokeWidth={1.75} />
            <span className="text-[11px] font-semibold leading-[14px]">{n.mobileLabel}</span>
          </Link>
        );
      })}
      <Link
        href="/login"
        className={cx(
          "relative flex min-h-[56px] flex-1 flex-col items-center justify-center gap-1",
          accountActive ? "text-ink-primary" : "text-ink-muted",
        )}
      >
        {accountActive && <span className="absolute inset-x-5 top-0 h-0.5 bg-accent-orange" aria-hidden />}
        <UserCheck size={18} strokeWidth={1.75} />
        <span className="text-[11px] font-semibold leading-[14px]">{session ? "Role" : "Sign in"}</span>
      </Link>
    </>
  );
}

function ActiveBottomLinks() {
  return <BottomLinks pathname={usePathname()} />;
}

export function BottomBar() {
  return (
    <nav
      aria-label="Mobile navigation"
      className="fixed inset-x-0 bottom-0 z-40 flex border-t border-strong bg-surface pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      <Suspense fallback={<BottomLinks pathname={null} />}>
        <ActiveBottomLinks />
      </Suspense>
    </nav>
  );
}
