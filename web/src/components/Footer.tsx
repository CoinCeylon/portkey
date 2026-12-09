"use client";

import Link from "next/link";
import { useStore } from "@/lib/store";
import { Wordmark } from "./Nav";
import { Badge } from "./ui";

export function Footer() {
  const { resetDemo, apiOnline } = useStore();
  return (
    <footer className="mt-auto border-t border-strong bg-surface">
      <div className="mx-auto flex max-w-[1168px] flex-col gap-5 px-4 py-8 md:flex-row md:items-center md:justify-between md:px-6">
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-3">
            <Wordmark className="text-[18px]" />
            <Badge tone={apiOnline ? "green" : "neutral"}>{apiOnline ? "API connected" : "Offline preview"}</Badge>
          </div>
          <p className="type-body text-[12px] text-ink-secondary">
            Fair tickets for campus nights and live rooms in Sri Lanka.
          </p>
        </div>

        <nav aria-label="Footer links" className="flex flex-wrap items-center gap-5">
          <Link href="/" className="type-body text-[13px] text-ink-secondary hover:text-ink-primary">
            Events
          </Link>
          <Link href="/passes" className="type-body text-[13px] text-ink-secondary hover:text-ink-primary">
            Passes
          </Link>
          <Link href="/login" className="type-body text-[13px] text-ink-secondary hover:text-ink-primary">
            Switch role
          </Link>
          <button
            type="button"
            onClick={resetDemo}
            className="type-body text-[13px] text-ink-muted hover:text-ink-primary"
          >
            Reset demo
          </button>
        </nav>
      </div>
    </footer>
  );
}
