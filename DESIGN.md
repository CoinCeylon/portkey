---
name: Portkey
description: Fair tickets for campus nights and live rooms in Sri Lanka.
colors:
  canvas: "#060b18"
  surface: "#0d1528"
  elevated: "#142038"
  border-subtle: "#1e2e4d"
  border-strong: "#324a75"
  border-tearline: "#2a3f66"
  ink-primary: "#f5f2eb"
  ink-secondary: "#9fb0cc"
  ink-muted: "#6b7e9e"
  ink-on-bright: "#060b18"
  accent-orange: "#ff6b1a"
  accent-orange-hover: "#e85a0c"
  accent-amber: "#f5a623"
  accent-blue: "#3b82f6"
  status-green: "#10b981"
  status-red: "#ef4444"
  qr-paper: "#ffffff"
typography:
  display:
    fontFamily: "Fraunces, Georgia, serif"
    fontSize: "32px"
    fontWeight: 700
    lineHeight: "36px"
    letterSpacing: "-0.02em"
  headline:
    fontFamily: "Fraunces, Georgia, serif"
    fontSize: "20px"
    fontWeight: 600
    lineHeight: "25px"
    letterSpacing: "-0.015em"
  title:
    fontFamily: "Plus Jakarta Sans, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 600
    lineHeight: "22px"
  body:
    fontFamily: "Plus Jakarta Sans, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: "20px"
  label:
    fontFamily: "Plus Jakarta Sans, system-ui, sans-serif"
    fontSize: "11px"
    fontWeight: 600
    lineHeight: "14px"
  data:
    fontFamily: "JetBrains Mono, ui-monospace, monospace"
    fontSize: "13px"
    fontWeight: 500
    lineHeight: "18px"
rounded:
  none: "0px"
  badge: "2px"
  control: "4px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "24px"
  xl: "32px"
components:
  button-primary:
    backgroundColor: "{colors.accent-orange}"
    textColor: "{colors.ink-on-bright}"
    rounded: "{rounded.control}"
    height: "44px"
  button-primary-hover:
    backgroundColor: "{colors.accent-orange-hover}"
  card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink-primary}"
    rounded: "{rounded.control}"
    padding: "16px"
  qr-card:
    backgroundColor: "{colors.qr-paper}"
    textColor: "{colors.ink-on-bright}"
    rounded: "{rounded.control}"
    padding: "20px"
---

# Design System: Portkey

## Overview

**Creative North Star: "Nocturnal Cinema Print"**

Portkey pairs Wong Kar-Wai nocturnal cinema tones—aquarium indigo, goldfish orange, tungsten amber, and Hong Kong emerald—with crisp editorial ticketing geometry. Every card, navigation bar, modal, and ticket stub is 100% opaque matte, separated by 1px hairline borders.

## Colors

- **Primary:** Goldfish Orange (`#ff6b1a`, hover `#e85a0c`) for primary CTAs (`Sign in`, `Buy`, `Show QR`, `Grant scanner access`), always paired with `#060b18` dark ink.
- **Secondary:** Tungsten Amber (`#f5a623`, `#060b18` ink) for resale caps, student badges, royalties, gate tags, and expired QR overlays; Signal Blue (`#3b82f6`) for active nav underlines, links, and focus outlines.
- **Neutral:** Abyssal Canvas (`#060b18`), Nocturnal Surface (`#0d1528`), Elevated Slate (`#142038`), borders (`#1e2e4d`, `#324a75`, `#2a3f66`), and warm film-white/slate text (`#f5f2eb`, `#9fb0cc`, `#6b7e9e`).
- **Semantic:** Emerald (`#10b981`, `#060b18` ink) for verified/valid states; Red (`#ef4444`, `#ffffff` ink) for duplicate/limit errors; Pure White (`#ffffff`) strictly for the gate QR container.

## Typography

- **Fraunces** (`SOFT 0`, `opsz 72`): Page titles (`32px/36px`, `700`) and card/stub titles (`20px/25px`, `600`).
- **Plus Jakarta Sans**: Section headings (`16px`), UI body (`14px`, `16px` mobile inputs), buttons (`13px`), and UI micro labels (`11px`).
- **JetBrains Mono** (`tabular-nums`): Prices, event dates, countdowns, access codes, and wallet addresses.

## Layout

- Max width `1168px`, `16px` mobile / `24px` desktop padding.
- Fixed `56px` top bar (`#060b18`) + mobile `<768px` bottom navigation (`60px` + `env(safe-area-inset-bottom)`).
- Mobile event detail includes a sticky bottom buy bar above the bottom navigation.

## Elevation & Depth

**Flat-By-Default:** Zero drop shadows and zero `backdrop-filter` blur. Hierarchy comes from stepped opaque surfaces (`#060b18` -> `#0d1528` -> `#142038`) and `1px` hairline borders.

## Shapes

- `0px` on full-bleed poster photography; `2px` on badges; `4px` on cards, buttons, inputs, modals, and drawers; full circle on mobile category icon tiles (`48×48px`).

## Components

- **Buttons:** `44px` mobile / `40px` desktop height, `4px` radius.
- **Ticket Stub:** Opaque `#0d1528` card split by a `1px dashed #2a3f66` tear-line with `10px` `#060b18` side notches.
- **Gate QR Card:** `#ffffff` square card (`>=20px` quiet zone, `#060b18` modules) with external `#ff6b1a` countdown bar and timer.

## Do's and Don'ts

- **Do** keep all surfaces matte, pair bright fills with `#060b18` ink, and restrict scanning to event creators and authorized staff.
- **Don't** add eyebrow kickers above headings, decorative card numbers, glassmorphism, or inverted QR codes.
