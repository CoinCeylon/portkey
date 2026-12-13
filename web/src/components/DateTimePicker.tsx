// Copyright 2026 CoinCeylon / Portkey Contributors
// SPDX-License-Identifier: Apache-2.0
"use client";

import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Clock } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { buildCalendarDays, formatDisplayDateTime, parseLocalDateTime } from "@/lib/event-form";
import { cx } from "./ui";

const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"] as const;
const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
] as const;
const TIME_PRESETS = ["18:00", "19:00", "20:00", "22:00", "23:00"] as const;
const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0"));
const BASE_MINUTES = Array.from({ length: 12 }, (_, i) => String(i * 5).padStart(2, "0"));

function todayKeyLocal(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function DateTimePicker({
  label,
  value,
  onChange,
  defaultTime = "19:00",
  minDateTime,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  defaultTime?: string;
  minDateTime?: string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const parsed = useMemo(() => parseLocalDateTime(value), [value]);
  const minParsed = useMemo(() => (minDateTime ? parseLocalDateTime(minDateTime) : null), [minDateTime]);

  const initialCursor = useMemo(() => {
    const refDate = parsed?.dateKey ?? minParsed?.dateKey ?? todayKeyLocal();
    const [y, m] = refDate.split("-").map(Number);
    return { year: y!, month: m! - 1 };
  }, [parsed?.dateKey, minParsed?.dateKey]);

  const [viewYear, setViewYear] = useState(initialCursor.year);
  const [viewMonth, setViewMonth] = useState(initialCursor.month);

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

  const toggleOpen = () => {
    if (!open) {
      setViewYear(initialCursor.year);
      setViewMonth(initialCursor.month);
    }
    setOpen((o) => !o);
  };

  const prevMonth = () => {
    if (viewMonth === 0) {
      setViewYear((y) => y - 1);
      setViewMonth(11);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const nextMonth = () => {
    if (viewMonth === 11) {
      setViewYear((y) => y + 1);
      setViewMonth(0);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const cells = useMemo(() => buildCalendarDays(viewYear, viewMonth), [viewYear, viewMonth]);
  const [defHour, defMinute] = defaultTime.split(":");
  const currentHour = parsed?.hour ?? defHour ?? "19";
  const currentMinute = parsed?.minute ?? defMinute ?? "00";
  const currentTime = `${currentHour}:${currentMinute}`;
  const minuteOptions = useMemo(() => {
    if ((BASE_MINUTES as readonly string[]).includes(currentMinute)) return BASE_MINUTES;
    return [...BASE_MINUTES, currentMinute].sort();
  }, [currentMinute]);

  const todayKey = todayKeyLocal();
  const formatted = formatDisplayDateTime(value);

  const pickDate = (dateKey: string) => {
    onChange(`${dateKey}T${currentTime}`);
  };

  const pickTime = (nextHour: string, nextMinute: string) => {
    const baseDate = parsed?.dateKey ?? minParsed?.dateKey ?? todayKey;
    onChange(`${baseDate}T${nextHour}:${nextMinute}`);
  };

  const jumpToToday = () => {
    const t = todayKeyLocal();
    const [yy, mm] = t.split("-").map(Number);
    setViewYear(yy!);
    setViewMonth(mm! - 1);
    onChange(`${t}T${currentTime}`);
  };

  return (
    <div ref={rootRef} className="relative flex min-w-0 flex-col gap-1.5">
      <span className="type-body font-medium text-ink-primary">{label}</span>
      <button
        type="button"
        aria-expanded={open}
        aria-label={`${label}: ${formatted || "Select date and time"}`}
        onClick={toggleOpen}
        className={cx(
          "type-data flex h-11 w-full min-w-0 items-center justify-between gap-2 rounded-control border bg-canvas px-3 text-left transition-colors md:h-10",
          open ? "border-strong" : "border-field hover:border-strong",
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          <CalendarDays size={15} className="shrink-0 text-accent-orange" />
          <span className={cx("truncate", formatted ? "text-ink-primary" : "text-ink-muted")}>
            {formatted || "Select date & time"}
          </span>
        </span>
        <ChevronDown size={15} className={cx("shrink-0 text-ink-muted transition-transform", open && "rotate-180")} />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={`Choose ${label.toLowerCase()} date and time`}
          className="absolute left-0 top-full z-40 mt-1.5 w-full min-w-[280px] rounded-control border border-strong bg-surface p-3.5 sm:w-[320px]"
        >
          {/* Month Header */}
          <div className="flex items-center justify-between gap-2 border-b border-subtle pb-2.5">
            <span className="type-section text-[14px] text-ink-primary">
              {MONTH_NAMES[viewMonth]} {viewYear}
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={jumpToToday}
                className="type-micro rounded-badge border border-subtle px-2 py-1 text-ink-secondary hover:border-strong hover:text-ink-primary"
              >
                Today
              </button>
              <button
                type="button"
                aria-label="Previous month"
                onClick={prevMonth}
                className="flex h-7 w-7 items-center justify-center rounded-badge border border-subtle text-ink-secondary hover:border-strong hover:text-ink-primary"
              >
                <ChevronLeft size={14} />
              </button>
              <button
                type="button"
                aria-label="Next month"
                onClick={nextMonth}
                className="flex h-7 w-7 items-center justify-center rounded-badge border border-subtle text-ink-secondary hover:border-strong hover:text-ink-primary"
              >
                <ChevronRight size={14} />
              </button>
            </div>
          </div>

          {/* Weekday Header */}
          <div className="mt-2.5 grid grid-cols-7 gap-1 text-center">
            {WEEKDAYS.map((wd) => (
              <span key={wd} className="type-micro py-1 text-ink-muted">
                {wd}
              </span>
            ))}

            {cells.map((cell) => {
              const selected = parsed?.dateKey === cell.dateKey;
              const isToday = cell.dateKey === todayKey;
              const beforeMin = Boolean(minParsed && cell.dateKey < minParsed.dateKey);
              return (
                <button
                  key={cell.dateKey}
                  type="button"
                  onClick={() => pickDate(cell.dateKey)}
                  className={cx(
                    "type-data flex h-8 items-center justify-center rounded-badge text-[12px] transition-colors",
                    selected
                      ? "bg-accent-orange font-bold text-ink-on-bright"
                      : isToday
                        ? "border border-strong text-ink-primary hover:bg-elevated"
                        : !cell.inCurrentMonth || beforeMin
                          ? "text-ink-muted hover:bg-elevated hover:text-ink-primary"
                          : "text-ink-primary hover:bg-elevated",
                  )}
                >
                  {cell.day}
                </button>
              );
            })}
          </div>

          {/* Time Controls */}
          <div className="mt-3 flex flex-col gap-2.5 border-t border-subtle pt-3">
            <div className="flex items-center justify-between gap-2">
              <span className="type-micro flex items-center gap-1.5 text-ink-secondary">
                <Clock size={12} /> Time
              </span>
              <div className="flex flex-wrap gap-1">
                {TIME_PRESETS.map((preset) => {
                  const active = currentTime === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => {
                        const [ph, pm] = preset.split(":");
                        pickTime(ph!, pm!);
                      }}
                      className={cx(
                        "type-mono-micro rounded-badge border px-1.5 py-0.5 transition-colors",
                        active
                          ? "border-accent-orange bg-accent-orange text-ink-on-bright"
                          : "border-subtle bg-canvas text-ink-secondary hover:border-strong hover:text-ink-primary",
                      )}
                    >
                      {preset}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <select
                aria-label={`${label} hour`}
                value={currentHour}
                onChange={(e) => pickTime(e.target.value, currentMinute)}
                className="type-data h-9 flex-1 rounded-control border border-field bg-canvas px-2 text-ink-primary focus:border-strong"
              >
                {HOURS.map((h) => (
                  <option key={h} value={h}>
                    {h}h
                  </option>
                ))}
              </select>
              <span className="type-data text-ink-muted">:</span>
              <select
                aria-label={`${label} minute`}
                value={currentMinute}
                onChange={(e) => pickTime(currentHour, e.target.value)}
                className="type-data h-9 flex-1 rounded-control border border-field bg-canvas px-2 text-ink-primary focus:border-strong"
              >
                {minuteOptions.map((m) => (
                  <option key={m} value={m}>
                    {m}m
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="type-button h-9 rounded-control bg-accent-orange px-3 text-ink-on-bright hover:bg-accent-orange-hover"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
