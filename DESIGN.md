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

**Creative North Star: "Campus Print & Ticket Ledger"**

Portkey pairs crisp archival paper stock (`#f6f7f9`), white ledger cards (`#ffffff`), and carbon ink (`#141413`) with rubber-stamp Signal Vermilion (`#d63a1e`) and Forest Green (`#146c43`) accents. Every surface is 100% opaque matte, separated by 1px hairline rules and sharp 4px print geometry.

## Colors

- **Primary:** Signal Vermilion (`#d63a1e`, hover `#b52d14`) for primary CTAs (`Sign in`, `Buy`, `Show QR`, `Create event`, `Send staff invite`), always paired with crisp `#ffffff` ink.
- **Secondary:** Warm Amber (`#8a4f00`) for resale caps, student tags, royalties, and gate labels; Signal Blue (`#1d4ed8`) for active nav underlines, links, and focus accents.
- **Neutral:** Archival Stock (`#f6f7f9`), White Stock (`#ffffff`), Cool Slate Wash (`#eceff4`), borders (`#dcdfe6`, `#141413`, `#b4bac7`), and Carbon/Slate text (`#141413`, `#43464d`, `#5a5f6a`, all >= 5.5:1 contrast).
- **Semantic:** Forest Green (`#146c43`, `#ffffff` ink) for verified status, listed events, and valid gate verdicts; Paper Red (`#b91c1c`, `#ffffff` ink) for duplicate/limit errors and sold-out stamps; Pure White (`#ffffff`) with carbon border strictly for the scannable gate QR card.

## Typography

- **Bricolage Grotesque**: Page titles (`32px/36px`, `700`, `-0.025em`) and card/stub titles (`20px/24px`, `600`, `-0.015em`).
- **Schibsted Grotesk**: Section headings (`16px`), body copy (`14px`, `16px` mobile inputs), buttons (`13px`), and UI micro labels (`11px`).
- **Azeret Mono** (`tabular-nums`): Prices, event dates, countdowns, access codes, rules strips, and currency toggles.

## Layout

- Max width `1168px`, `16px` mobile / `24px` desktop padding.
- Fixed `56px` top bar (`#f6f7f9`) + mobile `<768px` bottom navigation (`60px` + `env(safe-area-inset-bottom)`).
- Mobile discovery (`/`) features a full-bleed poster hero with an opaque `#f6f7f9` placard, 5 circular category filters, custom `<SelectMenu>` location picker, and compact underline tabs (`All`, `Student`, `Dec`, `Jan`).
- Organiser views (`/host`, `/host/events/[id]`) summarize totals in a single horizontal typographic ledger strip (`border-y border-strong`) rather than 4-box SaaS KPI card grids.

## Shapes & Components

- **Sharp Print Radii:** `0px` on poster photography; `2px` on high-contrast paper stamp badges; `4px` on cards, buttons, inputs, modals, and drawers; `9999px` on mobile category icons and ticket stub side notches.
- **Custom `<SelectMenu>`:** Replaces native `<select>` controls to prevent OS double-chevron rendering across desktop and mobile.
- **Ticket Stub:** Opaque `#ffffff` card split by a `1px dashed #b4bac7` tear-line with `10px` `#f6f7f9` semicircular side notches.
- **Gate QR Card:** `#ffffff` square card (`>=20px` quiet zone, `1px solid #141413` border, `#141413` modules) with external `#d63a1e` countdown bar and timer.

## Do's and Don'ts

- **Do** keep all surfaces opaque matte, use real `/api/v1` OTP & staff invitations when backend is running, and scope gate scanning strictly to creators and invited staff.
- **Don't** render eyebrow kickers above headings, decorative `01/02/03` poster corner numbers, 4-box KPI card grids, native OS `<select>` chevrons, or low-contrast text directly over gradients.
