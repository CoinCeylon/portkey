---
name: Portkey
description: Fair tickets for campus nights and live rooms in Sri Lanka.
colors:
  canvas: "#f6f7f9"
  surface: "#ffffff"
  elevated: "#eceff4"
  border-subtle: "#dcdfe6"
  border-strong: "#141413"
  border-tearline: "#b4bac7"
  ink-primary: "#141413"
  ink-secondary: "#43464d"
  ink-muted: "#5a5f6a"
  ink-on-bright: "#ffffff"
  accent-orange: "#d63a1e"
  accent-orange-hover: "#b52d14"
  accent-amber: "#8a4f00"
  accent-blue: "#1d4ed8"
  status-green: "#146c43"
  status-red: "#b91c1c"
  qr-paper: "#ffffff"
typography:
  display:
    fontFamily: "Bricolage Grotesque, system-ui, sans-serif"
    fontSize: "32px"
    fontWeight: 700
    lineHeight: "36px"
    letterSpacing: "-0.025em"
  headline:
    fontFamily: "Bricolage Grotesque, system-ui, sans-serif"
    fontSize: "20px"
    fontWeight: 600
    lineHeight: "24px"
    letterSpacing: "-0.015em"
  title:
    fontFamily: "Schibsted Grotesk, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 600
    lineHeight: "22px"
  body:
    fontFamily: "Schibsted Grotesk, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: "20px"
  label:
    fontFamily: "Schibsted Grotesk, system-ui, sans-serif"
    fontSize: "11px"
    fontWeight: 600
    lineHeight: "14px"
  data:
    fontFamily: "Azeret Mono, ui-monospace, monospace"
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
    textColor: "{colors.ink-primary}"
    rounded: "{rounded.control}"
    padding: "20px"
---

# Design System: Portkey

## Overview

**Creative North Star: "Campus Print & Ticket Ledger" (Light Default) + "Aquarium Cobalt & Goldfish" (Dark Mode)**

Portkey defaults to tactile archival paper stock (`#f6f7f9`), crisp white ledger cards (`#ffffff`), and carbon ink (`#141413`) with rubber-stamp Signal Vermilion (`#d63a1e`) and Forest Green (`#146c43`) accents. A header toggle switches cleanly to Dark Mode—inspired by deep aquarium cobalt (`#060d24` / `#0b173d` / `#122459`), tungsten warm white (`#fff6e8`), ice-cobalt secondary ink (`#bdd0ff`), luminous cobalt rules (`#4d7cfe`), and goldfish orange (`#ff6b24`). Every surface in both themes is 100% opaque matte.

## Colors

- **Primary:** Signal Vermilion (`#d63a1e`, hover `#b52d14`) in Light mode with `#ffffff` ink; Goldfish Orange (`#ff6b24`, hover `#ff853d`) in Dark mode with `#060d24` deep cobalt ink.
- **Secondary:** Warm Amber (`#8a4f00` light / `#ffb534` dark) for resale caps, student tags, royalties, and gate labels; Signal Blue (`#1d4ed8` light / `#5ca0ff` dark) for active underlines and links.
- **Neutral:** Light: Archival Stock (`#f6f7f9`), White Stock (`#ffffff`), Cool Slate Wash (`#eceff4`), Carbon Ink (`#141413`). Dark: Abyssal Cobalt (`#060d24`), Cobalt Surface (`#0b173d`), Elevated Cobalt (`#122459`), Warm Tungsten Ink (`#fff6e8`), Ice Cobalt (`#bdd0ff`).
- **Semantic:** Forest / Mint Green (`#146c43` light / `#2ce08b` dark) for verified/listed/valid verdicts; Red (`#b91c1c` light / `#ff6b6b` dark) for duplicates, limits, and sold-out stamps; Pure White (`#ffffff`) with `#141413` ink strictly preserved for the scannable gate QR card in both themes.

## Typography

- **Bricolage Grotesque**: Page titles (`32px/36px`, `700`, `-0.025em`) and card/stub titles (`20px/24px`, `600`, `-0.015em`).
- **Schibsted Grotesk**: Section headings (`16px`), body copy (`14px`, `16px` mobile inputs), buttons (`13px`), and UI micro labels (`11px`).
- **Azeret Mono** (`tabular-nums`): Prices, event dates, countdowns, access codes, rules strips, and currency toggles.

## Layout

- Max width `1168px`, `16px` mobile / `24px` desktop padding.
- Fixed `56px` top bar (`#f6f7f9`) + mobile `<768px` bottom navigation (`60px` + `env(safe-area-inset-bottom)`).
- Mobile discovery (`/`) features a full-bleed poster hero with an opaque `#f6f7f9` placard, 5 circular category filters, custom `<SelectMenu>` location picker, and compact underline tabs (`All`, `Student`, `Dec`, `Jan`).
- Strict role isolation: `Attendee` sees `Events` and `Passes`; `Organiser` sees `Manage` (`/host`, showing only events they organise), guided 3-step `New Event` (`/host/new`), and `Scanner`; `Gate Scanner` sees `Scanner` (`/scan`) only.
- Organiser views (`/host`, `/host/events/[id]`) summarize totals in a single horizontal typographic ledger strip (`border-y border-strong`) rather than 4-box SaaS KPI card grids.

## Shapes & Components

- **Sharp Print Radii:** `0px` on poster photography; `2px` on high-contrast paper stamp badges; `4px` on cards, buttons, inputs, modals, and drawers; `9999px` on mobile category icons and ticket stub side notches.
- **Custom `<SelectMenu>`:** Replaces native `<select>` controls to prevent OS double-chevron rendering across desktop and mobile.
- **Ticket Stub:** Opaque `#ffffff` card split by a `1px dashed #b4bac7` tear-line with `10px` `#f6f7f9` semicircular side notches.
- **Gate QR Card:** `#ffffff` square card (`>=20px` quiet zone, `1px solid #141413` border, `#141413` modules) with external `#d63a1e` countdown bar and timer.

## Do's and Don'ts

- **Do** keep all surfaces opaque matte, use real `/api/v1` OTP & staff invitations when backend is running, and scope gate scanning strictly to creators and invited staff.
- **Don't** render eyebrow kickers above headings, decorative `01/02/03` poster corner numbers, 4-box KPI card grids, native OS `<select>` chevrons, or low-contrast text directly over gradients.
