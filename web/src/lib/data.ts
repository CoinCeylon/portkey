/**
 * Demo & backend-compatible data structures for Portkey.
 * Prices are stored in LKR; ADA (and lovelace for backend API) are derived at 1 tADA = Rs. 200.
 */

export const LKR_PER_ADA = 200;
export const LOVELACE_PER_ADA = 1_000_000;
export const NETWORK_FEE_ADA = 0.18;

export type Category = "Campus" | "Concerts";
export type EventVisibility = "draft" | "listed";
export type StaffRole = "scanner" | "registration";

export type Tier = {
  id: string;
  name: string;
  priceLkr: number;
  priceLovelace?: number;
  supply: number;
  sold: number;
  studentOnly?: boolean;
};

export type Listing = {
  id: string;
  tierId: string;
  tierName: string;
  priceLkr: number;
  askPriceLovelace?: number;
  seller: string;
  mine?: boolean;
  assetId?: string;
  refUtxoTxHash?: string;
  refUtxoIndex?: number;
  sellerPkh?: string;
  studentOnly?: boolean;
  organizerPkh?: string;
  royaltyBps?: number;
  maxResaleBps?: number;
  faceValueLovelace?: number;
  ticketName?: string;
};

export type Rules = {
  limit: number;
  limitUnit: "student" | "person";
  capPct: number;
  royaltyPct: number;
};

export type StaffMember = {
  id: string;
  userId?: string;
  name: string;
  email: string;
  role: StaffRole;
  gate: string;
  accessCode: string;
  addedAt: string;
};

export type StaffInvitation = {
  id: string;
  email: string;
  role: StaffRole;
  gate: string | null;
  expiresAt: string;
  status: "accepted" | "revoked" | "expired" | "pending" | "sending";
};

export type EventItem = {
  id: string;
  title: string;
  shortTitle: string;
  dateLabel: string;
  timeZone?: string;
  settingsFrozen?: boolean;
  startsAt?: string;
  admissionOpensAt?: string;
  endsAt?: string;
  venue: string;
  city: string;
  category: Category;
  visibility: EventVisibility;
  poster: string;
  description: string;
  creatorId: string;
  creatorName: string;
  creatorEmail: string;
  doorsNote?: string;
  staff: StaffMember[];
  invitations?: StaffInvitation[];
  tiers: Tier[];
  rules: Rules;
  resale: Listing[];
  royaltiesLkr: number;
  checkedIn: number;
  fromApi?: boolean;
};

export type PassStatus = "active" | "listed" | "past";

export type Pass = {
  id: string;
  eventId: string;
  tierId: string;
  tierName: string;
  status: PassStatus;
  listedPriceLkr?: number;
  redeemedAt?: string;
  txHash: string;
  assetId?: string;
  refUtxoTxHash?: string;
  refUtxoIndex?: number;
  refUtxoLovelace?: string;
  chainTicket?: import("@shared/cardano.ts").TicketRefData;
};

export const POSTER_PRESETS = [
  { id: "kelaniya", label: "Campus lights", src: "/posters/kelaniya.jpg" },
  { id: "colombo", label: "Warehouse green", src: "/posters/colombo.jpg" },
  { id: "mora", label: "Open air", src: "/posters/mora.jpg" },
  { id: "rooftop", label: "Rooftop", src: "/posters/rooftop.jpg" },
] as const;

export const GATE_OPTIONS = [
  { value: "gate-a", label: "Gate A" },
  { value: "gate-b", label: "Gate B" },
  { value: "north-door", label: "North Door" },
  { value: "main-door", label: "Main Door" },
  { value: "vip-gate", label: "VIP Gate" },
  { value: "", label: "All gates" },
] as const;

export function formatGateLabel(gate: string | null | undefined): string {
  if (!gate) return "All gates";
  const matched = GATE_OPTIONS.find((g) => g.value === gate);
  if (matched) return matched.label;
  return gate
    .split("-")
    .map((part) => (part.length === 1 ? part.toUpperCase() : part[0].toUpperCase() + part.slice(1)))
    .join(" ");
}

export const SEED_EVENTS: EventItem[] = [
  {
    id: "kelaniya-night-26",
    title: "Kelaniya Night '26",
    shortTitle: "Kelaniya Night '26",
    dateLabel: "SAT 19 DEC · 19:00",
    startsAt: "2026-12-19T19:00:00+05:30",
    endsAt: "2026-12-19T23:00:00+05:30",
    venue: "FCT Auditorium, Univ. of Kelaniya",
    city: "Kelaniya",
    category: "Campus",
    visibility: "listed",
    poster: "/posters/kelaniya.jpg",
    description:
      "The faculty's end-of-year night. Four campus bands, one headliner, and the big tree lit up till late. Student tickets are capped at one per verified student.",
    creatorId: "org-kelaniya",
    creatorName: "FCT Student Union",
    creatorEmail: "host@kln.ac.lk",
    doorsNote: "Doors 18:15 · Live phone QR only (screenshots won't scan)",
    staff: [
      {
        id: "st-k1",
        name: "Nimal Perera",
        email: "nimal@staff.kln.ac.lk",
        role: "scanner",
        gate: "gate-a",
        accessCode: "KLN-GATEA",
        addedAt: "Assigned",
      },
    ],
    tiers: [
      { id: "student-ga", name: "Student GA", priceLkr: 1500, supply: 150, sold: 128, studentOnly: true },
      { id: "general", name: "General", priceLkr: 2500, supply: 50, sold: 44 },
    ],
    rules: { limit: 1, limitUnit: "student", capPct: 105, royaltyPct: 5 },
    resale: [
      { id: "l-k1", tierId: "student-ga", tierName: "Student GA", priceLkr: 1500, seller: "addr_test1qz…7c2e" },
      { id: "l-k2", tierId: "student-ga", tierName: "Student GA", priceLkr: 1550, seller: "addr_test1qp…a91f" },
      { id: "l-k3", tierId: "student-ga", tierName: "Student GA", priceLkr: 1575, seller: "addr_test1qr…04bd" },
    ],
    royaltiesLkr: 2250,
    checkedIn: 84,
  },
  {
    id: "colombo-underground",
    title: "Colombo Underground: Park Street",
    shortTitle: "Colombo Underground",
    dateLabel: "FRI 25 DEC · 21:00",
    startsAt: "2026-12-25T21:00:00+05:30",
    endsAt: "2026-12-26T01:00:00+05:30",
    venue: "Park Street Mews, Colombo 02",
    city: "Colombo",
    category: "Concerts",
    visibility: "listed",
    poster: "/posters/colombo.jpg",
    description:
      "Three local acts in the Park Street courtyard. Loud guitars, late finish. Early Entry sold out — resale is open at capped prices.",
    creatorId: "org-parkstreet",
    creatorName: "Park Street Live",
    creatorEmail: "bookings@parkstreet.lk",
    doorsNote: "Doors 20:30 · 18+ Courtyard Stage",
    staff: [],
    tiers: [
      { id: "early-entry", name: "Early Entry", priceLkr: 3500, supply: 80, sold: 80 },
      { id: "general", name: "General", priceLkr: 4500, supply: 200, sold: 180 },
    ],
    rules: { limit: 2, limitUnit: "person", capPct: 105, royaltyPct: 5 },
    resale: [
      { id: "l-c1", tierId: "early-entry", tierName: "Early Entry", priceLkr: 3675, seller: "addr_test1qx…5e8a" },
      { id: "l-c2", tierId: "general", tierName: "General", priceLkr: 4500, seller: "addr_test1qv…c3d0" },
    ],
    royaltiesLkr: 2000,
    checkedIn: 0,
  },
  {
    id: "mora-unplugged",
    title: "Mora Unplugged",
    shortTitle: "Mora Unplugged",
    dateLabel: "SAT 02 JAN · 18:30",
    startsAt: "2027-01-02T18:30:00+05:30",
    endsAt: "2027-01-02T22:00:00+05:30",
    venue: "Open Air Theatre, Univ. of Moratuwa",
    city: "Moratuwa",
    category: "Campus",
    visibility: "listed",
    poster: "/posters/mora.jpg",
    description:
      "Acoustic sets at the Open Air Theatre as the sun goes down. Bring a mat. Resale is locked to face value.",
    creatorId: "org-kelaniya",
    creatorName: "FCT & Mora Music Soc",
    creatorEmail: "host@kln.ac.lk",
    doorsNote: "Doors 17:45 · Open lawn seating",
    staff: [],
    tiers: [
      { id: "student-ga", name: "Student GA", priceLkr: 1200, supply: 120, sold: 90, studentOnly: true },
      { id: "alumni", name: "Alumni", priceLkr: 2000, supply: 60, sold: 30 },
    ],
    rules: { limit: 1, limitUnit: "student", capPct: 100, royaltyPct: 5 },
    resale: [],
    royaltiesLkr: 0,
    checkedIn: 0,
  },
];

export const SEED_PASSES: Pass[] = [
  {
    id: "PK-0482",
    eventId: "kelaniya-night-26",
    tierId: "student-ga",
    tierName: "Student GA",
    status: "active",
    txHash: "9f3c2a71e4b0d85c6a19f2e7b3d04c8a5e61f9b2d7c3a08e4f15b6d29c7a3e10",
  },
  {
    id: "PK-0317",
    eventId: "colombo-underground",
    tierId: "general",
    tierName: "General",
    status: "listed",
    listedPriceLkr: 4500,
    txHash: "4b8e1d2f7a3c09e65d14b8f2a7c3e90d6b25f1a8e4c7d03b9f62a5e18d4c7b02",
  },
  {
    id: "PK-0105",
    eventId: "mora-unplugged",
    tierId: "student-ga",
    tierName: "Student GA",
    status: "past",
    redeemedAt: "02 Jan, 19:14",
    txHash: "c71a5e3d9b2f08e46a1d7c3b5f92e0a8d4b61c7f3e25a9d08b4f71c6e3a5d920",
  },
];

export const STUDENT_DOMAINS = [
  "stu.cmb.ac.lk",
  "uom.lk",
  "kln.ac.lk",
  "eng.pdn.ac.lk",
  "sci.sjp.ac.lk",
  "students.nsbm.ac.lk",
  "my.sliit.lk",
];

export const WALLETS = [
  { id: "lace", name: "Lace", short: "Lace", detail: "Midnight & Cardano" },
  { id: "1am", name: "1AM Wallet", short: "1AM", detail: "iOS / Android / Chrome" },
  { id: "eternl", name: "Eternl", short: "Eternl", detail: "Cardano" },
] as const;

export type WalletId = (typeof WALLETS)[number]["id"];

export const ATTENDEE_PRESETS = [
  {
    id: "stu-kasun",
    name: "Kasun Perera",
    email: "kasun@stu.cmb.ac.lk",
    label: "Verified Student · stu.cmb.ac.lk",
    walletId: "1am" as WalletId,
    verified: true,
  },
  {
    id: "con-amaya",
    name: "Amaya Fernando",
    email: "amaya@gmail.com",
    label: "Concertgoer · General tickets",
    walletId: "lace" as WalletId,
    verified: false,
  },
] as const;

export const ORGANIZER_PRESETS = [
  {
    id: "org-kelaniya",
    name: "FCT Student Union",
    email: "host@kln.ac.lk",
    label: "Owns Kelaniya Night '26 & Mora Unplugged",
    walletId: "lace" as WalletId,
  },
  {
    id: "org-parkstreet",
    name: "Park Street Live",
    email: "bookings@parkstreet.lk",
    label: "Owns Colombo Underground: Park Street",
    walletId: "eternl" as WalletId,
  },
] as const;

export function isUniversityEmail(email: string) {
  const domain = email.trim().toLowerCase().split("@")[1];
  return !!domain && STUDENT_DOMAINS.includes(domain);
}

export function minPriceLkr(e: EventItem) {
  return Math.min(...e.tiers.map((t) => t.priceLkr));
}

export function maxResaleLkr(faceLkr: number, capPct: number) {
  return Math.round((faceLkr * capPct) / 100);
}

export function randomHex(len: number) {
  const chars = "0123456789abcdef";
  let out = "";
  for (let i = 0; i < len; i++) out += chars[Math.floor(Math.random() * 16)];
  return out;
}
