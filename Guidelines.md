# PORTKEY — DESIGN SYSTEM & UI GUIDELINES

## 1. TOKEN QUIRKS & LOAD-BEARING CONSTRAINTS (READ FIRST)

* Always use semantic tokens below instead of raw hex values.
* Base spacing grid is strictly 4px / 8px (use explicit px units: 4px, 8px, 12px, 16px, 24px, 32px).
* Mobile-first responsive PWA layout: design cleanly at 390px width and scale to 1200px desktop (max content width 1120px).
* Dark ink on bright fills: NEVER put white text on orange (#FF6B1A), amber (#F5A623), or green (#10B981) fills. Always use deep ink (#060B18) on those buttons and badges for WCAG AAA contrast.
* QR code integrity: NEVER invert the QR code for dark mode. Always render dark QR modules (#060B18) inside a solid pure white card (#FFFFFF) with at least 20px of empty white padding on all four sides. Keep any countdown bar or helper text outside the white box.

## 2. STRICTLY FORBIDDEN (DO NOT DO)

* NO glassmorphism: never use backdrop-filter, blur, translucent cards, or alpha fills over backgrounds. Every card, modal, nav bar, and drawer must be 100% opaque matte.
* NO neon glows, colored box-shadows, radial purple/cyan Web3 mesh backgrounds, or gradient text.
* NO bubbly corners: never use 16px, 20px, or 24px border radii on cards or buttons. Use sharp editorial corners: 4px on cards/buttons/inputs, 2px on badges/tags, 0px on full-bleed poster images.
* NO wallet login wall on the home screen. Visitors browse events and toggle LKR / ADA freely before connecting a wallet.
* NO AI-sounding marketing fluff or crypto jargon ("Unlock Web3 experiences", "Mint CIP-68 NFT", "ZK-SNARK witness", "0 tDUST gas abstraction"). Use short, blunt, everyday concert-app copy from Section 6.
* NO lorem ipsum. Use only the Sri Lankan demo events and prices in Section 7.

## 3. COLOR TOKENS (ORGANIZED BY DECISION)

Aesthetic: Wong Kar-Wai nocturnal cinema print (aquarium indigo, goldfish orange, tungsten amber, Hong Kong emerald). Flat matte surfaces separated by crisp 1px borders.

### Page Canvas & Opaque Surfaces (60% / 30%)

* `bg-canvas`: #060B18 — Main app background and dark button text ink
* `bg-surface`: #0D1528 — Event cards, ticket stubs, top bar, mobile bottom bar, panels
* `bg-elevated`: #142038 — Modals, drawers, text inputs, active list rows, dropdowns

### Structural Borders

* `border-subtle`: #1E2E4D — Default 1px solid frame on all cards, nav bars, and table dividers
* `border-strong`: #324A75 — Focused inputs, selected filter tabs, outline button borders
* `border-tearline`: #2A3F66 — 1px dashed horizontal tear-line separating ticket stub info from actions

### Text Hierarchy

* `ink-primary`: #F5F2EB — Warm film-white for headings, event titles, primary prices
* `ink-secondary`: #9FB0CC — Dates, venues, body copy, helper lines
* `ink-muted`: #6B7E9E — Secondary converted prices, table headers, inactive tab labels

### Brand & Interactive Accents (10%)

* `accent-orange`: #FF6B1A — Primary CTA fill ("Buy", "Show QR", "List for resale", "Publish event"); always paired with #060B18 text
* `accent-orange-hover`: #E85A0C — Solid hover shift (no glow)
* `accent-amber`: #F5A623 — Resale cap badges ("Max 105%"), student tier tag, royalty highlight, expired QR warning overlay
* `accent-blue`: #3B82F6 — Active nav underline, external explorer links ("View tx"), wallet connected indicator

### Semantic Status & QR Surface

* `status-green`: #10B981 — Verified student dot, gate scan "Valid" overlay, confirmed transaction
* `status-red`: #EF4444 — Gate scan "Already used" overlay, cap limit reached error, sold out badge
* `qr-paper`: #FFFFFF — Solid white container strictly for the scannable gate QR code

## 4. TYPOGRAPHY TABLE

Load Google Fonts: Fraunces (variable serif, SOFT 0, opsz 72), Plus Jakarta Sans, JetBrains Mono.

| Role | Font Family | Weight | Size / Line-Height | Tracking | Usage |
| --- | --- | --- | --- | --- | --- |
| Display Hero | Fraunces | 700 | 32px / 36px (md 42px / 46px) | -0.02em | Page headers, Event detail title, Gate scan verdict ("Valid") |
| Card Title | Fraunces | 600 | 20px / 25px | -0.015em | Event card titles, Ticket stub titles, Modal headers |
| Section Heading | Plus Jakarta Sans | 600 | 16px / 22px | -0.01em | Panel titles, Drawer headers, Table titles |
| Body & UI | Plus Jakarta Sans | 400–500 | 14px / 20px | 0em | Event descriptions, form labels, helper text (inputs 16px on mobile) |
| Button & Nav | Plus Jakarta Sans | 600 | 13px / 18px | 0.01em | Buttons (1–3 words), nav links, tab labels |
| UI Micro Label | Plus Jakarta Sans | 600 | 11px / 14px | 0.02em | Status badges, table headers, navigation labels |
| Data & Prices | JetBrains Mono | 500 | 13px / 18px | 0em | Prices (tabular-nums), countdowns, rules strip, access codes |
| Mono Micro Data | JetBrains Mono | 500 | 11px / 14px | 0.04em | Uppercase dates ("SAT 19 DEC · 19:00"), converted currency |

## 5. LAYOUT, AUTO LAYOUT & COMPONENT BEHAVIOR

* Role-First Entry & Login (`/login`): First-visit visitors pick one of three roles (`Attendee`, `Event Organizer`, `Door Staff`) and sign into the matching login flow (or browse as guest).
* Top Nav Bar (Desktop & Mobile): Fixed 56px height, solid #060B18, 1px solid #1E2E4D bottom border.
* Left: PORTKEY wordmark (Fraunces 700, 20px, #F5F2EB).
* Center (desktop only): Role-aware flat text links (`Events`, `Passes` for Attendees; `My Events`, `Scanner`, `Explore`, `Passes` for Organizers; `Scanner`, `Explore` for Door Staff). Active link uses #F5F2EB text + 2px #3B82F6 bottom bar.
* Right: Segmented `LKR | ADA` toggle (JetBrains Mono 11px) + Account / Role switcher chip (or `Sign in` CTA).
* Mobile Bottom Bar (<768px): Fixed 60px height + `env(safe-area-inset-bottom)`, solid #0D1528, 1px solid #1E2E4D top border, Lucide 18px icons + 11px labels, minimum 44px touch targets.
* Mobile Consumer Discovery (`/`): Full-bleed featured concert banner with dark bottom scrim, 5-item circular category icon picker (`All`, `Campus`, `Concerts`, `Under 2k`, `Resale`), inline `"Browsing events in [Location]"` switcher + live search input, and underline schedule tabs (`All shows`, `Student access`, `December`, `January`). No eyebrow kickers or decorative card numbers.
* Event Detail (`/events/[id]`): 7/5 desktop split + mobile sticky bottom buy bar (`bottom: 60px + safe-area`) on `<1024px`.
* Creator & Staff Access (`/host`, `/host/events/[id]`, `/scan`): Only an event's creator can manage an event or assign door scanners (`Manage Event`). Only the creator or authorized staff in `event.staff` can open `/scan` for that event.
* Card Geometry: Solid #0D1528 fill, 1px solid #1E2E4D border, 4px radius, zero shadow. Use dark gradient scrim (`linear-gradient(to top, #060B18 0%, transparent 65%)`) ONLY when text sits directly over a poster photo.
* Ticket Stub Geometry: Top section holds poster thumb, title, date/venue, tier, and status badge. Separated from the bottom action strip by a 1px dashed #2A3F66 horizontal tear-line with 10px semicircular notch cutouts on the left and right edges matching #060B18.
* Sizing Intent: Cards fill grid tracks; touch targets at least 44px on mobile; icons stay fixed 16px–20px.

## 6. APPROVED UI COPY DECK (USE EXACT STRINGS)

* Entry & Auth: `How are you using Portkey?`, `Attendee`, `Event Organizer`, `Door Staff`, `Sign in`, `Switch role`, `Sign out`
* Nav: `Events`, `Passes`, `My Events`, `Scanner`, `Explore`
* Header controls: `LKR`, `ADA`, `Sign in`
* Categories & Filters: `All`, `Campus`, `Concerts`, `Under 2k`, `Resale`, `All shows`, `Student access`, `December`, `January`
* Rules strip: `Limit: 1 / student` · `Resale cap: 105%` · `Royalty: 5%`
* Tabs (Event detail): `Tickets`, `Resale (3)`
* Student prompt: `Uni email required` + button `Verify now`
* Student drawer: Title `Verify student email` · Subtext `Confirm once to access student tickets. Your email is never stored.` · Button `Send code` -> `Verify` -> `Student pass saved to this browser.`
* Limit error banner: `Limit reached — 1 ticket per student.`
* Buy button: `Buy · Rs. 1,500` (switches to `Buy · 7.5 tADA` when ADA selected)
* Checkout receipt rows: `Ticket`, `Cardano network fee (~0.18 tADA)`, `Privacy check (Free · Sponsored)`, `Total`
* 4-step tx tracker: `1. Checking pass` -> `2. Sign in wallet` -> `3. Confirming` -> `4. Confirmed`
* Passes tabs: `Active`, `Listed`, `Past`
* Pass actions: `Show QR`, `Resell`, `Keep ticket`, `View receipt`
* Resale modal: `Set selling price`, `Max Rs. 1,575 (105% cap)`, `Organizer royalty (5%)`, `You receive`, `Your old QR stops working once sold.`, CTA `List for resale`
* Manage Event (`/host/events/[id]`): `Gate staff & scanner access`, `Grant scanner access`, `Creator · Full access`, `Revoke`
* Gate QR view: `Activate QR` (first time), `Refreshes in 24s`, `Screenshots won't work`
* Gate scanner verdicts:
* Valid: `Valid` · `Student GA · Admit 1`
* Duplicate: `Already used` · `First scanned at 19:42 · Gate A`
* Expired: `QR expired` · `Ask attendee to show live screen`



## 7. REALISTIC SRI LANKAN DEMO DATA

Exchange display rate: `1 tADA = Rs. 200` (Preprod testnet; settlement always in tADA).

1. **Kelaniya Night '26**
* Date: `SAT 19 DEC · 19:00` | Venue: `FCT Auditorium, Univ. of Kelaniya` | Category: `Campus`
* Tiers: `Student GA` — Rs. 1,500 (7.5 tADA, studentOnly: true, 128/150 sold) | `General` — Rs. 2,500 (12.5 tADA, 44/50 sold)
* Rules: Limit 1/student, Resale cap 105% (max Rs. 1,575 / 7.88 tADA), Royalty 5%
* Active Resale Listings: 3 listings (`Student GA · Rs. 1,500`, `Student GA · Rs. 1,550`, `Student GA · Rs. 1,575`)


2. **Colombo Underground: Park Street**
* Date: `FRI 25 DEC · 21:00` | Venue: `Park Street Mews, Colombo 02` | Category: `Concerts`
* Tiers: `Early Entry` — Rs. 3,500 (17.5 tADA, Sold out) | `General` — Rs. 4,500 (22.5 tADA, 180/200 sold)
* Rules: Limit 2/person, Resale cap 105%, Royalty 5%
* Active Resale Listings: 2 listings (`Early Entry · Rs. 3,675`, `General · Rs. 4,500`)


3. **Mora Unplugged**
* Date: `SAT 02 JAN · 18:30` | Venue: `Open Air Theatre, Univ. of Moratuwa` | Category: `Campus`
* Tiers: `Student GA` — Rs. 1,200 (6.0 tADA, studentOnly: true, 90/120 sold) | `Alumni` — Rs. 2,000 (10.0 tADA, 30/60 sold)
* Rules: Limit 1/student, Resale cap 100% (face value), Royalty 5%
* Active Resale Listings: 0 listings
