# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Attendees & Sri Lankan University Students:** Browse campus nights and indie concerts on mobile or desktop, verify an institutional university email once to claim student-tier tickets, manage passes, resell within price caps, and present a rotating gate QR on their phone at entry.
- **Event Organizers (Host):** Publish campus and concert events, configure ticket tiers, per-person caps, and resale caps/royalties, monitor sales and check-ins, and grant or manage gate scanner access for authorized staff in a Manage Event workflow.
- **Door Staff / Scanners (Scan):** Log in to their role and check attendees in at the gate for events they have been granted access to by the event creator, verifying live 30-second QR codes with sub-second duplicate rejection.

## Product Purpose

Provide a fair, intuitive, mobile-friendly campus and live-event ticketing platform for Sri Lanka that stops bulk hoarding, off-platform scalping, and QR screenshot sharing while keeping student verification private and compliant with Sri Lanka's PDPA (zero stored NICs or plaintext emails).

## Positioning

- **Role-First Access & Event-Scoped Staff Control:** Users start by choosing their role (Attendee, Organizer, or Door Staff) and signing into the matching experience. Only an event's creator—and staff/scanners explicitly granted access in the organizer's Manage Event section—can scan tickets for that event.
- **Reusable Zero-Knowledge Student Credential (Planned Midnight Layer):** Students verify an active Sri Lankan university email (`@stu.cmb.ac.lk`, `@uom.lk`, `@kln.ac.lk`, `@eng.pdn.ac.lk`, `@sci.sjp.ac.lk`, NSBM/SLIIT) once via OTP without storing plaintext emails or NICs; Midnight `studentTree` commitments and event-scoped `usedNullifiers` enforce strict per-student caps even across multiple wallets, sponsored via a NIGHT/DUST fee reserve.
- **Capped Secondary Resale & Anti-Scalp Tickets (Planned Cardano CIP-68 Layer):** Tickets pair a `(222)` user token with a `(100)` reference token carrying inline datum rules (`max_resale_bps`, `royalty_bps`, `authorized_holder_pkh`, `status`), enforcing capped resale (e.g., 105% max) and automatic 5% organizer royalties while blocking side-channel cash transfers at the gate.
- **Screenshot-Proof Rotating Gate QR:** A one-time wallet session delegation powers a 30-second rotating entry QR code with instant anti-double-entry locking and background on-chain `Redeemed` settlement.

## Operating Context

- Current codebase is a Next.js frontend prototype in `web/` (`/` events feed, `/events/[id]` event detail & checkout, `/passes` wallet passes & rotating QR, `/host` organizer dashboard, `/scan` gate scanner) that will later connect to Midnight Preprod (`unipass.compact`) and Cardano Preprod (`ticket.ak`) plus an ephemeral OTP attester and fast gate relayer.
- Display currency toggles between `LKR` and `tADA` (`1 tADA = Rs. 200`), with mobile phones as the primary consumer surface at campus gates and live gigs.

## Capabilities and Constraints

- **Must Add / Evolve in Upcoming Design Work:**
  - Role selection entry screen showing the three roles (`Attendee`, `Host / Organizer`, `Door Staff / Scanner`) leading into role-specific login screens.
  - Event-scoped scanner authorization: only the event creator can scan or grant scanner/staff access via a `Manage Event` section.
  - Mobile-optimized consumer flows (user will supply a mobile reference image).
  - Clear, intuitive everyday concert-app UX free of AI-sounding fluff or unnecessary crypto jargon.
- **Cardano + Midnight Constraints to Respect Across Copy & Flows:**
  - Strict per-student / per-person purchase limits (default `1 / student`, configurable `K`).
  - Capped secondary resale (`<= 100%–105%` of face value) with organizer royalty (`5%`), invalidating old QRs on transfer.
  - PDPA data minimization: never store plaintext university emails or NICs; verify once, reuse across events.
  - High-contrast scannable gate QR (dark modules on pure white quiet zone) with 30s rotation and `Valid` / `Already used` / `QR expired` gate verdicts.

## Brand Commitments

- **Name:** Portkey (`PORTKEY.`)
- **Existing Design Spec:** `Guidelines.md` and `portkey-tokens.json` exist in the repository as the current baseline and may be refined or updated where needed to make the product clearer, more intuitive, and mobile-first.
- **Supported Wallets:** Lace (Midnight & Cardano), 1AM Wallet, Eternl (Cardano Preprod).

## Evidence on Hand

- `web/` — Working Next.js 16 + Tailwind v4 frontend (`/` discovery, `/events/[id]`, `/passes`, `/host`, `/scan`) with demo data for three Sri Lankan events (`Kelaniya Night '26`, `Colombo Underground: Park Street`, `Mora Unplugged`) and poster assets in `web/public/posters/`.
- `Guidelines.md` and `portkey-tokens.json` — Current design tokens, copy deck, and demo dataset.
- `docs/references/mobile-home-ref.jpg` — User-supplied mobile consumer discovery layout reference (compact icon header, photographic hero banner, circular category grid, location switcher, and horizontal filter tabs).

## Product Principles

1. **Intuitive First, Protocol Invisible:** Make buying, verifying, reselling, managing staff, and scanning feel like a sharp everyday ticketing app—never expose raw blockchain plumbing unless inspecting a receipt.
2. **Enforce Fairness by Construction:** Per-student limits, resale price caps, and event-scoped scanner permissions are non-negotiable product rules, not fine print.
3. **Mobile-First at the Gate:** Consumer browsing, pass activation, and gate scanning must work effortlessly one-handed on a 390px phone screen in dark venues.
4. **Privacy Without Friction:** Verify university eligibility once with zero stored PII so students never upload NICs or repeat paperwork across campus events.
