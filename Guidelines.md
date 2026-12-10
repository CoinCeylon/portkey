# PORTKEY — DESIGN SYSTEM & UI GUIDELINES

## 1. TOKEN QUIRKS & LOAD-BEARING CONSTRAINTS (READ FIRST)

* Always use semantic tokens below instead of raw hex values.
* Base spacing grid is strictly 4px / 8px (use explicit px units: 4px, 8px, 12px, 16px, 24px, 32px).
* Mobile-first responsive PWA layout: design cleanly at 390px width (`0px` horizontal overflow) and scale to 1200px desktop (max content width 1168px).
* High-contrast paper stamps: pair dark carbon/slate ink (`#141413` / `#43464D` / `#5A5F6A`) with crisp light paper grounds (`#F6F7F9` / `#FFFFFF` / `#ECEFF4`), and crisp white ink (`#FFFFFF`) on vivid Signal Vermilion (`#D63A1E`), Forest Green (`#146C43`), Warm Amber (`#8A4F00`), and Red (`#B91C1C`) fills for >= 5.5:1 contrast.
* QR code integrity: Always render carbon-ink QR modules (`#141413`) inside a solid pure white card (`#FFFFFF`) bordered by `1px solid #141413` with at least 20px of empty white padding on all four sides. Keep any countdown bar or helper text strictly outside the white box.

## 2. STRICTLY FORBIDDEN (DO NOT DO)

* NO glassmorphism: never use backdrop-filter, blur, translucent cards, or alpha fills over backgrounds. Every card, modal, nav bar, and drawer must be 100% opaque matte.
* NO neon glows, colored box-shadows, radial purple/cyan Web3 mesh backgrounds, gradient text, or unbacked text over CSS gradient photo scrims.
* NO bubbly corners: never use 16px, 20px, or 24px border radii on cards or buttons. Use sharp print corners: 4px on cards/buttons/inputs, 2px on badges/tags, 0px on full-bleed poster images.
* NO AI SaaS clichés: never use 4-box KPI card grids, stacked icon-tile onboarding cards, eyebrow kickers above headlines, or decorative `01/02/03` badges on cards.
* NO native OS `<select>` chevrons: use `<SelectMenu>` from `@/components/ui` so every dropdown renders one consistent chevron and menu.
* NO AI-sounding marketing fluff or crypto jargon ("Unlock Web3 experiences", "Mint CIP-68 NFT", "ZK-SNARK witness", "0 tDUST gas abstraction"). Use direct, grounded ticketing copy.
* NO lorem ipsum. Use only the Sri Lankan demo events and prices in Section 7.

## 3. COLOR TOKENS (ORGANIZED BY DECISION)

Aesthetic: **Campus Print & Ticket Ledger** — tactile uncoated warm paper stock, carbon ink, rubber-stamp vermilion, and forest green. Flat matte surfaces separated by crisp 1px borders.

### Dual Theme: Light Default + Aquarium Cobalt & Goldfish Dark Mode

Light mode (`html[data-theme="light"]`, default) uses crisp archival paper (`#F6F7F9` / `#FFFFFF`). Clicking the header theme toggle switches to Dark mode (`html[data-theme="dark"]`), composed with opaque deep aquarium cobalt grounds (`#060D24`, `#0B173D`, `#122459`), tungsten warm white (`#FFF6E8`), ice-cobalt secondary text (`#BDD0FF`, `#91AEF2`), luminous cobalt borders (`#4D7CFE`), and goldfish orange (`#FF6B24` with `#060D24` ink). Gate QR cards remain `#FFFFFF` with `#141413` modules in both themes.

### Page Canvas & Opaque Surfaces (Light Default)

* `bg-canvas`: `#F6F7F9` — Crisp archival paper ground across all pages
* `bg-surface`: `#FFFFFF` — Event cards, ticket stubs, ledger strips, panels
* `bg-elevated`: `#ECEFF4` — Cool slate wash active pills, secondary panels, rules strips, table hover rows

### Structural Borders

* `border-subtle`: `#DCDFE6` — Default 1px solid hairline frame on cards, nav bars, inputs, and table dividers
* `border-strong`: `#141413` — Focused inputs, placard frames, outline button borders, ledger rules
* `border-tearline`: `#B4BAC7` — 1px dashed horizontal tear-line separating ticket stub info from actions

### Text Hierarchy (all >= 5.5:1 against canvas & surface)

* `ink-primary`: `#141413` — Carbon ink for headings, event titles, primary prices
* `ink-secondary`: `#43464D` — Dates, venues, body copy, navigation links
* `ink-muted`: `#5A5F6A` — Secondary converted prices, table headers, inactive tab labels
* `ink-on-bright`: `#FFFFFF` — White ink strictly inside Signal Vermilion / status solid buttons and overlays

### Brand & Interactive Accents

* `accent-orange`: `#D63A1E` — Signal Vermilion CTA fill (`Buy`, `Show QR`, `Create event`, `Send staff invite`); paired with `#FFFFFF` ink
* `accent-orange-hover`: `#B52D14` — Solid vermilion hover shift
* `accent-amber`: `#8A4F00` — Resale cap stamps, royalty totals, expired QR overlay, student/gate tags
* `accent-blue`: `#1D4ED8` — Active nav underlines, inline links (`View receipt`, location switcher)

### Semantic Status & QR Surface

* `status-green`: `#146C43` — Verified student dot, listed badge, gate scan `"Valid"` overlay, confirmed tx
* `status-red`: `#B91C1C` — Gate scan `"Already used"` overlay, cap limit reached error, sold out badge, draft/revoked stamps
* `qr-paper`: `#FFFFFF` — Solid white container strictly for the scannable gate QR code

## 4. TYPOGRAPHY TABLE

Load Google Fonts via `next/font/google`: `Bricolage Grotesque`, `Schibsted Grotesk`, `Azeret Mono`.

| Role | Font Family | Weight | Size / Line-Height | Tracking | Usage |
| --- | --- | --- | --- | --- | --- |
| Display Hero | Bricolage Grotesque | 700 | 32px / 36px (md 42px / 46px) | -0.025em | Page headers, Event detail title, Gate scan verdict (`"Valid"`) |
| Card Title | Bricolage Grotesque | 600 | 20px / 24px | -0.015em | Event card titles, Ticket stub titles, Modal headers |
| Section Heading | Schibsted Grotesk | 600 | 16px / 22px | -0.01em | Panel titles, Drawer headers, Table titles |
| Body & UI | Schibsted Grotesk | 400–500 | 14px / 20px | 0em | Event descriptions, form labels, helper text (inputs 16px on mobile) |
| Button & Nav | Schibsted Grotesk | 600 | 13px / 18px | 0.01em | Buttons (1–3 words), nav links, tab labels |
| UI Micro Label | Schibsted Grotesk | 600 | 11px / 14px | 0.02em | Paper-stamp badges, table headers, navigation labels |
| Data & Prices | Azeret Mono | 500 | 13px / 18px | 0em | Prices (`tabular-nums`), countdowns, rules strip, OTP codes |
| Mono Micro Data | Azeret Mono | 500 | 11px / 14px | 0.04em | Uppercase dates (`SAT 19 DEC · 19:00`), currency switcher |

## 5. LAYOUT, BACKEND INTEGRATION & COMPONENT BEHAVIOR

* **Role-First Entry & OTP Login (`/login`)**: Three ruled editorial index rows (`01 Attendee`, `02 Event Organiser`, `03 Gate Scanner`), real 2-step Email -> 6-digit OTP sign-in wired to `/api/v1/auth/otp/*`, plus a collapsible `"Instant preview accounts"` drawer for offline walkthroughs.
* **Top Nav Bar & Role Scoping**: Fixed 56px height, `1px solid var(--color-strong)` bottom border, segmented `LKR | ADA` toggle, Light/Dark theme toggle button (`Sun`/`Moon`), and Account chip. Accounts are strictly role-isolated: `Attendee` (`Events`, `Passes`), `Organiser` (`Manage`, `New Event`, `Scanner`), `Gate Scanner` (`Scanner` only). Organisers wanting to attend events use a separate personal Attendee account.
* **Footer**: Minimal matte bar with wordmark, backend status badge, and only `Switch role` + `Reset demo` actions.
* **Mobile Bottom Bar (`<768px`)**: Fixed 60px height + `env(safe-area-inset-bottom)`, solid `#FFFFFF`, `1px solid #DCDFE6` top border, Lucide 18px icons + 11px labels.
* **Consumer Discovery (`/`)**: Full-bleed featured banner with an opaque `#F6F7F9` editorial placard, 5 circular category buttons (`All`, `Campus`, `Concerts`, `Under 2k`, `Resale`), inline `<SelectMenu>` location switcher, search bar, and 4 concise underline tabs (`All`, `Student`, `Dec`, `Jan`). Only `listed` events appear publicly.
* **Organiser Studio (`/host`, `/host/new`, `/host/events/[id]`)**: `Manage` displays only the signed-in organiser's own events and summarizes totals in a horizontal typographic ledger strip (`border-y border-strong`). Creating an event uses the dedicated 3-step `/host/new` workflow (`01 Basics & Venue` -> `02 Tiers & Rules` -> `03 Review & Publish`). Creators can toggle `Listed` / `Draft` visibility, review `Staff invitations` (revoking pending invites), and invite gate/registration staff on backend gate slugs (`gate-a`, `gate-b`, `north-door`, `main-door`, `vip-gate`, `""`).
* **Gate Scanner (`/scan`)**: Scoped strictly to creators or invited staff. Includes custom `<SelectMenu>` event selector and `"Accept a staff invitation token"` disclosure wired to `/api/v1/invitations/accept`.

## 6. APPROVED UI COPY DECK

* Entry & Auth: `Choose how you use Portkey.`, `Attendee`, `Event Organiser`, `Gate Scanner`, `Sign in`, `Switch role`, `Sign out`
* Nav: `Events`, `Passes`, `Manage`, `New Event`, `Scanner`
* Header controls: `LKR`, `ADA`, `Sign in`, `API connected`, `Offline preview`
* Categories & Filters: `All`, `Campus`, `Concerts`, `Under 2k`, `Resale`, `Student`, `Dec`, `Jan`
* Rules strip: `Limit: 1 / student` · `Resale cap: 105%` · `Royalty: 5%`
* Passes tabs & stubs: `Active`, `Listed`, `Past`, `Counterfoil · Ready for gate`, `Show QR`, `Resell`, `Keep ticket`, `View receipt`
* Gate QR view: `Activate QR`, `Refreshes in 24s`, `Screenshots won't work`
* Gate scanner verdicts: `Valid` (`Student GA · Admit 1`), `Already used` (`First scanned at 19:42 · Gate A`), `QR expired` (`Ask attendee to show live screen`)

## 7. REALISTIC SRI LANKAN DEMO DATA

Exchange display rate: `1 tADA = Rs. 200` (Preprod testnet; settlement always in tADA).

1. **Kelaniya Night '26** — `SAT 19 DEC · 19:00` | `FCT Auditorium, Univ. of Kelaniya` | `Campus` | `Student GA` Rs. 1,500 (7.5 tADA, 128/150) & `General` Rs. 2,500 (12.5 tADA, 44/50)
2. **Colombo Underground: Park Street** — `FRI 25 DEC · 21:00` | `Park Street Mews, Colombo 02` | `Concerts` | `Early Entry` Rs. 3,500 (Sold out) & `General` Rs. 4,500 (180/200)
3. **Mora Unplugged** — `SAT 02 JAN · 18:30` | `Open Air Theatre, Univ. of Moratuwa` | `Campus` | `Student GA` Rs. 1,200 (90/120) & `Alumni` Rs. 2,000 (30/60)
