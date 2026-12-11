"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  acceptApiInvitation,
  checkBackendHealth,
  createApiEvent,
  createApiInvitation,
  fetchMe,
  getOrganiserProfile,
  listApiEvents,
  listApiInvitations,
  listApiScannerEvents,
  listApiStaff,
  logoutApi,
  patchApiEvent,
  putOrganiserProfile,
  requestOtp,
  revokeApiInvitation,
  revokeApiStaff,
  verifyOtp,
  type BackendEvent,
  type BackendPortal,
  type BackendScannerEvent,
} from "./api";
import {
  LKR_PER_ADA,
  LOVELACE_PER_ADA,
  POSTER_PRESETS,
  SEED_EVENTS,
  SEED_PASSES,
  WALLETS,
  formatGateLabel,
  isUniversityEmail,
  randomHex,
  type EventItem,
  type EventVisibility,
  type Pass,
  type StaffMember,
  type StaffRole,
  type WalletId,
} from "./data";
import type { Currency } from "./format";

export type Role = "attendee" | "host" | "scan";
export type ThemeMode = "light" | "dark";

export type UserSession = {
  id: string;
  role: Role;
  name: string;
  email: string;
  gate?: string;
  staffCode?: string;
};

export type Wallet = { id: WalletId; short: string; tag: string };

export type ScanStatus = "valid" | "used" | "expired";
export type ScanEntry = {
  id: string;
  passId: string;
  time: string;
  gate: string;
  status: ScanStatus;
  synced: boolean;
};

export type ScanAuth = {
  allowed: boolean;
  badge?: "Event creator" | "Authorized staff";
  gate?: string;
};

type Persisted = {
  theme: ThemeMode;
  currency: Currency;
  session: UserSession | null;
  guestBrowsing: boolean;
  wallet: Wallet | null;
  verified: boolean;
  events: EventItem[];
  passes: Pass[];
  claimedCounts: Record<string, number>;
};

type BuyInput = {
  eventId: string;
  tierId: string;
  qty: number;
  listingId?: string;
};

type Store = Persisted & {
  role: Role;
  hydrated: boolean;
  apiOnline: boolean;
  scans: ScanEntry[];
  scannerEvents: BackendScannerEvent[];
  walletModalOpen: boolean;
  verifyOpen: boolean;
  setTheme: (t: ThemeMode) => void;
  toggleTheme: () => void;
  setCurrency: (c: Currency) => void;
  setVerified: (v: boolean) => void;
  loginAs: (session: UserSession, opts?: { walletId?: WalletId; verified?: boolean }) => void;
  requestEmailOtp: (email: string, role: Role) => Promise<void>;
  verifyEmailOtp: (input: { email: string; code: string; role: Role; displayName?: string; walletId?: WalletId }) => Promise<void>;
  continueAsGuest: () => void;
  logout: () => Promise<void>;
  connect: (id: WalletId) => void;
  disconnect: () => void;
  openWalletModal: (then?: () => void) => void;
  closeWalletModal: () => void;
  openVerify: () => void;
  closeVerify: () => void;
  getEvent: (id: string) => EventItem | undefined;
  canManageEvent: (event: EventItem) => boolean;
  getScanAuthorization: (event: EventItem) => ScanAuth;
  refreshEventManagement: (eventId: string) => Promise<void>;
  addEventStaff: (
    eventId: string,
    input: { name: string; email: string; gate: string; role?: StaffRole },
  ) => Promise<StaffMember | null>;
  removeEventStaff: (eventId: string, staffId: string) => Promise<void>;
  revokeInvitation: (eventId: string, invitationId: string) => Promise<void>;
  acceptStaffInvitation: (token: string) => Promise<{ eventId: string; gate: string | null }>;
  updateEventVisibility: (eventId: string, visibility: EventVisibility) => Promise<void>;
  buy: (input: BuyInput) => Pass[];
  listPass: (passId: string, priceLkr: number) => void;
  keepPass: (passId: string) => void;
  addEvent: (e: EventItem) => Promise<EventItem>;
  recordScan: (eventId: string, status: ScanStatus, gateLabel?: string) => ScanEntry;
  resetDemo: () => void;
};

const STORAGE_KEY = "portkey:v3";

const DEFAULTS: Persisted = {
  theme: "light",
  currency: "LKR",
  session: null,
  guestBrowsing: false,
  wallet: null,
  verified: false,
  events: SEED_EVENTS,
  passes: SEED_PASSES,
  claimedCounts: {},
};

const SEED_SCANS: ScanEntry[] = [
  { id: "s4", passId: "PK-0476", time: "19:41:52", gate: "Gate A", status: "valid", synced: true },
  { id: "s3", passId: "PK-0451", time: "19:41:07", gate: "Gate A", status: "valid", synced: true },
  { id: "s2", passId: "PK-0399", time: "19:40:33", gate: "Gate A", status: "used", synced: true },
  { id: "s1", passId: "PK-0388", time: "19:39:58", gate: "Gate A", status: "valid", synced: true },
];

const StoreContext = createContext<Store | null>(null);

function nowTime() {
  return new Date().toLocaleTimeString("en-GB", { hour12: false });
}

function walletFromId(id: WalletId): Wallet {
  const w = WALLETS.find((x) => x.id === id)!;
  const tags: Record<WalletId, string> = { lace: "3b9c", "1am": "8f4a", eternl: "e21d" };
  return { id, short: w.short, tag: tags[id] };
}

function roleToPortal(role: Role): BackendPortal {
  return role === "host" ? "organiser" : role === "scan" ? "scanner" : "consumer";
}

function formatIsoDateLabel(iso: string, timeZone: string): string {
  try {
    const d = new Date(iso);
    const weekday = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone }).format(d).toUpperCase();
    const day = new Intl.DateTimeFormat("en-US", { day: "2-digit", timeZone }).format(d);
    const month = new Intl.DateTimeFormat("en-US", { month: "short", timeZone }).format(d).toUpperCase();
    const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone }).format(d);
    return `${weekday} ${day} ${month} · ${time}`;
  } catch {
    return iso.slice(0, 16);
  }
}

function mapBackendEvent(ev: BackendEvent, owner: { id: string; name: string; email: string }): EventItem {
  const posterIdx = ev.category === "Concerts" ? 1 : 0;
  return {
    id: ev.id,
    title: ev.title,
    shortTitle: ev.title.slice(0, 24),
    dateLabel: formatIsoDateLabel(ev.startsAt, ev.timeZone),
    startsAt: ev.startsAt,
    endsAt: ev.endsAt,
    venue: ev.venue,
    city: ev.city,
    category: ev.category,
    visibility: ev.visibility,
    poster: POSTER_PRESETS[posterIdx].src,
    description: ev.description,
    creatorId: owner.id,
    creatorName: owner.name,
    creatorEmail: owner.email,
    staff: [],
    invitations: [],
    tiers: ev.tiers.map((t) => ({
      id: t.id,
      name: t.name,
      priceLkr: Math.round((t.priceLovelace / LOVELACE_PER_ADA) * LKR_PER_ADA),
      supply: t.supply,
      sold: 0,
      studentOnly: t.studentOnly,
    })),
    rules: {
      limit: ev.studentClaimLimit || 1,
      limitUnit: ev.tiers.some((t) => t.studentOnly) ? "student" : "person",
      capPct: Math.round(ev.resaleCapBps / 100),
      royaltyPct: Math.round(ev.royaltyBps / 100),
    },
    resale: [],
    royaltiesLkr: 0,
    checkedIn: 0,
    fromApi: true,
  };
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<Persisted>(DEFAULTS);
  const [hydrated, setHydrated] = useState(false);
  const [apiOnline, setApiOnline] = useState(false);
  const [scans, setScans] = useState<ScanEntry[]>(SEED_SCANS);
  const [scannerEvents, setScannerEvents] = useState<BackendScannerEvent[]>([]);
  const [walletModalOpen, setWalletModalOpen] = useState(false);
  const [verifyOpen, setVerifyOpen] = useState(false);
  const afterConnect = useRef<(() => void) | null>(null);

  useEffect(() => {
    let active = true;
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      const parsed = raw ? (JSON.parse(raw) as Partial<Persisted>) : {};
      const paramTheme = new URLSearchParams(window.location.search).get("theme");
      const resolvedTheme: ThemeMode =
        paramTheme === "dark" || paramTheme === "light"
          ? paramTheme
          : parsed.theme === "dark"
            ? "dark"
            : "light";
      document.documentElement.dataset.theme = resolvedTheme;
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setState((s) => ({ ...s, ...parsed, theme: resolvedTheme }));
    } catch {
      /* ignore corrupt storage */
    }
    setHydrated(true);

    // Probe apps/backend non-blockingly so the app enhances seamlessly when the API server is running.
    checkBackendHealth().then(async (healthy) => {
      if (!active || !healthy) return;
      setApiOnline(true);
      try {
        const [me, publicEvs] = await Promise.all([fetchMe(), listApiEvents("public")]);
        if (!active) return;

        let ownedEvs: BackendEvent[] = [];
        let orgName = me?.account.email ?? "Organizer";
        if (me?.account.portals.organiser) {
          const [prof, owned] = await Promise.all([getOrganiserProfile(), listApiEvents("owned")]);
          ownedEvs = owned;
          if (prof?.displayName) orgName = prof.displayName;
        }
        if (me?.account.portals.scanner) {
          listApiScannerEvents()
            .then((rows) => active && setScannerEvents(rows))
            .catch(() => {});
        }

        setState((s) => {
          const mappedPublic = publicEvs.map((ev) =>
            mapBackendEvent(ev, { id: "api-public", name: "Portkey Event", email: "events@portkey.lk" }),
          );
          const mappedOwned = ownedEvs.map((ev) =>
            mapBackendEvent(ev, { id: me!.account.id, name: orgName, email: me!.account.email }),
          );
          const byId = new Map<string, EventItem>();
          s.events.forEach((e) => byId.set(e.id, e));
          mappedPublic.forEach((e) => byId.set(e.id, { ...byId.get(e.id), ...e }));
          mappedOwned.forEach((e) => byId.set(e.id, { ...byId.get(e.id), ...e }));
          return { ...s, events: Array.from(byId.values()) };
        });
      } catch {
        /* ignore optional API hydration failure */
      }
    });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    document.documentElement.dataset.theme = state.theme;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }, [state, hydrated]);

  const patch = useCallback((p: Partial<Persisted> | ((s: Persisted) => Partial<Persisted>)) => {
    setState((s) => ({ ...s, ...(typeof p === "function" ? p(s) : p) }));
  }, []);

  const connect = useCallback(
    (id: WalletId) => {
      patch({ wallet: walletFromId(id) });
      setWalletModalOpen(false);
      const cb = afterConnect.current;
      afterConnect.current = null;
      if (cb) setTimeout(cb, 0);
    },
    [patch],
  );

  const loginAs = useCallback(
    (session: UserSession, opts?: { walletId?: WalletId; verified?: boolean }) => {
      patch((s) => ({
        session,
        guestBrowsing: false,
        wallet: opts?.walletId ? walletFromId(opts.walletId) : session.role === "scan" ? null : s.wallet,
        verified: opts?.verified !== undefined ? opts.verified : session.role === "attendee" ? s.verified : false,
      }));
    },
    [patch],
  );

  const requestEmailOtp = useCallback(async (email: string, role: Role) => {
    await requestOtp(email.trim().toLowerCase(), roleToPortal(role));
  }, []);

  const verifyEmailOtp = useCallback(
    async (input: { email: string; code: string; role: Role; displayName?: string; walletId?: WalletId }) => {
      const cleanEmail = input.email.trim().toLowerCase();
      const { account } = await verifyOtp(cleanEmail, input.code.trim(), roleToPortal(input.role));
      let name = input.displayName?.trim() || cleanEmail.split("@")[0];

      if (input.role === "host") {
        if (input.displayName?.trim()) {
          const prof = await putOrganiserProfile(input.displayName.trim());
          name = prof.displayName;
        } else {
          const existing = await getOrganiserProfile();
          if (existing?.displayName) name = existing.displayName;
        }
        const owned = await listApiEvents("owned");
        const mappedOwned = owned.map((ev) => mapBackendEvent(ev, { id: account.id, name, email: account.email }));
        setState((s) => {
          const byId = new Map<string, EventItem>();
          s.events.forEach((e) => byId.set(e.id, e));
          mappedOwned.forEach((e) => byId.set(e.id, e));
          return { ...s, events: Array.from(byId.values()) };
        });
      }

      if (input.role === "scan" || account.portals.scanner) {
        try {
          const scanEvs = await listApiScannerEvents();
          setScannerEvents(scanEvs);
        } catch {
          setScannerEvents([]);
        }
      }

      loginAs(
        { id: account.id, role: input.role, name, email: account.email },
        { walletId: input.walletId, verified: input.role === "attendee" && isUniversityEmail(cleanEmail) },
      );
    },
    [loginAs],
  );

  const logout = useCallback(async () => {
    if (apiOnline) {
      await logoutApi().catch(() => {});
    }
    setScannerEvents([]);
    patch({ session: null, guestBrowsing: false, wallet: null });
  }, [apiOnline, patch]);

  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const canManageEvent = useCallback(
    (event: EventItem) => {
      const s = state.session;
      if (!s || s.role !== "host") return false;
      return event.creatorId === s.id || event.creatorEmail.toLowerCase() === s.email.trim().toLowerCase();
    },
    [state.session],
  );

  const getScanAuthorization = useCallback(
    (event: EventItem): ScanAuth => {
      const s = state.session;
      if (!s) return { allowed: false };
      if (
        s.role === "host" &&
        (event.creatorId === s.id || event.creatorEmail.toLowerCase() === s.email.trim().toLowerCase())
      ) {
        return { allowed: true, badge: "Event creator", gate: "All gates" };
      }
      const apiMatch = scannerEvents.find((se) => se.id === event.id);
      if (apiMatch) {
        return {
          allowed: true,
          badge: apiMatch.authorisedAs === "owner" ? "Event creator" : "Authorized staff",
          gate: formatGateLabel(apiMatch.gate),
        };
      }
      if (s.role === "scan" || s.role === "host") {
        const emailLower = s.email.trim().toLowerCase();
        const codeUpper = s.staffCode?.trim().toUpperCase();
        const match = event.staff.find(
          (st) =>
            (emailLower && st.email.toLowerCase() === emailLower) ||
            (codeUpper && st.accessCode.toUpperCase() === codeUpper),
        );
        if (match) {
          return { allowed: true, badge: "Authorized staff", gate: formatGateLabel(match.gate) };
        }
      }
      return { allowed: false };
    },
    [state.session, scannerEvents],
  );

  const refreshEventManagement = useCallback(
    async (eventId: string) => {
      if (!apiOnline) return;
      const target = stateRef.current.events.find((e) => e.id === eventId);
      if (!target || !target.fromApi) return;
      try {
        const [staffRows, invRows] = await Promise.all([listApiStaff(eventId), listApiInvitations(eventId)]);
        setState((s) => ({
          ...s,
          events: s.events.map((e) =>
            e.id !== eventId
              ? e
              : {
                  ...e,
                  staff: staffRows.map((row) => ({
                    id: `${row.userId}:${row.role}`,
                    userId: row.userId,
                    name: row.email.split("@")[0],
                    email: row.email,
                    role: row.role,
                    gate: row.gate ?? "",
                    accessCode: "INVITED",
                    addedAt: "Accepted",
                  })),
                  invitations: invRows,
                },
          ),
        }));
      } catch {
        /* ignore if event is local-only */
      }
    },
    [apiOnline],
  );

  const addEventStaff = useCallback(
    async (
      eventId: string,
      input: { name: string; email: string; gate: string; role?: StaffRole },
    ): Promise<StaffMember | null> => {
      const currentSession = stateRef.current.session;
      const target = stateRef.current.events.find((e) => e.id === eventId);
      if (
        !currentSession ||
        currentSession.role !== "host" ||
        !target ||
        (target.creatorId !== currentSession.id &&
          target.creatorEmail.toLowerCase() !== currentSession.email.trim().toLowerCase())
      ) {
        return null;
      }

      const staffRole = input.role ?? "scanner";
      const cleanEmail = input.email.trim().toLowerCase();

      if (apiOnline && target.fromApi) {
        const inv = await createApiInvitation(eventId, {
          email: cleanEmail,
          role: staffRole,
          gate: input.gate ? input.gate : undefined,
        });
        setState((s) => ({
          ...s,
          events: s.events.map((e) =>
            e.id === eventId ? { ...e, invitations: [inv, ...(e.invitations ?? [])] } : e,
          ),
        }));
        return {
          id: inv.id,
          name: input.name.trim() || cleanEmail.split("@")[0],
          email: cleanEmail,
          role: staffRole,
          gate: input.gate,
          accessCode: "EMAILD-OTP",
          addedAt: "Invited",
        };
      }

      const member: StaffMember = {
        id: `st-${randomHex(6)}`,
        name: input.name.trim(),
        email: cleanEmail,
        role: staffRole,
        gate: input.gate.trim(),
        accessCode: `PK-${randomHex(4).toUpperCase()}`,
        addedAt: "Just now",
      };

      setState((s) => ({
        ...s,
        events: s.events.map((e) => (e.id === eventId ? { ...e, staff: [...e.staff, member] } : e)),
      }));
      return member;
    },
    [apiOnline],
  );

  const removeEventStaff = useCallback(
    async (eventId: string, staffId: string) => {
      const target = stateRef.current.events.find((e) => e.id === eventId);
      const member = target?.staff.find((st) => st.id === staffId);
      if (apiOnline && target?.fromApi && member?.userId) {
        await revokeApiStaff(eventId, member.userId, member.role);
      }
      setState((s) => ({
        ...s,
        events: s.events.map((e) =>
          e.id === eventId ? { ...e, staff: e.staff.filter((st) => st.id !== staffId) } : e,
        ),
      }));
    },
    [apiOnline],
  );

  const revokeInvitation = useCallback(
    async (eventId: string, invitationId: string) => {
      const target = stateRef.current.events.find((e) => e.id === eventId);
      if (apiOnline && target?.fromApi) {
        await revokeApiInvitation(eventId, invitationId);
      }
      setState((s) => ({
        ...s,
        events: s.events.map((e) =>
          e.id === eventId
            ? {
                ...e,
                invitations: (e.invitations ?? []).map((inv) =>
                  inv.id === invitationId ? { ...inv, status: "revoked" } : inv,
                ),
              }
            : e,
        ),
      }));
    },
    [apiOnline],
  );

  const acceptStaffInvitation = useCallback(
    async (token: string): Promise<{ eventId: string; gate: string | null }> => {
      const trimmed = token.trim();
      if (apiOnline) {
        const accepted = await acceptApiInvitation(trimmed);
        const scanEvs = await listApiScannerEvents().catch(() => []);
        setScannerEvents(scanEvs);
        return { eventId: accepted.eventId, gate: accepted.gate };
      }
      // Offline fallback: match local access code on any event
      const upper = trimmed.toUpperCase();
      for (const ev of stateRef.current.events) {
        const st = ev.staff.find((m) => m.accessCode.toUpperCase() === upper);
        if (st) {
          loginAs({
            id: st.id,
            role: "scan",
            name: st.name,
            email: st.email,
            gate: formatGateLabel(st.gate),
            staffCode: st.accessCode,
          });
          return { eventId: ev.id, gate: st.gate };
        }
      }
      throw new Error("Invitation token or code not found.");
    },
    [apiOnline, loginAs],
  );

  const updateEventVisibility = useCallback(
    async (eventId: string, visibility: EventVisibility) => {
      const target = stateRef.current.events.find((e) => e.id === eventId);
      if (apiOnline && target?.fromApi) {
        await patchApiEvent(eventId, { visibility });
      }
      setState((s) => ({
        ...s,
        events: s.events.map((e) => (e.id === eventId ? { ...e, visibility } : e)),
      }));
    },
    [apiOnline],
  );

  const addEvent = useCallback(
    async (e: EventItem): Promise<EventItem> => {
      if (apiOnline && stateRef.current.session) {
        try {
          const created = await createApiEvent({
            title: e.title,
            description: e.description,
            venue: e.venue,
            city: e.city,
            category: e.category,
            startsAt: e.startsAt ?? "2027-01-16T19:30:00+05:30",
            endsAt: e.endsAt ?? "2027-01-16T23:00:00+05:30",
            timeZone: "Asia/Colombo",
            resaleCapBps: e.rules.capPct * 100,
            royaltyBps: e.rules.royaltyPct * 100,
            tiers: e.tiers.map((t) => ({
              name: t.name,
              priceLovelace: Math.round((t.priceLkr / LKR_PER_ADA) * LOVELACE_PER_ADA),
              supply: t.supply,
              studentOnly: !!t.studentOnly,
            })),
          });
          const mapped = mapBackendEvent(created, {
            id: stateRef.current.session.id,
            name: stateRef.current.session.name,
            email: stateRef.current.session.email,
          });
          patch((s) => ({ events: [mapped, ...s.events] }));
          return mapped;
        } catch {
          /* fall back to local state if user used offline preview organizer */
        }
      }
      patch((s) => ({ events: [...s.events, e] }));
      return e;
    },
    [apiOnline, patch],
  );

  const buy = useCallback((input: BuyInput) => {
    const current = stateRef.current.events.find((e) => e.id === input.eventId);
    const tier = current?.tiers.find((t) => t.id === input.tierId);
    if (!current || !tier) return [];
    const created: Pass[] = Array.from({ length: input.qty }, () => ({
      id: `PK-${String(500 + Math.floor(Math.random() * 499)).padStart(4, "0")}`,
      eventId: current.id,
      tierId: tier.id,
      tierName: tier.name,
      status: "active" as const,
      txHash: randomHex(64),
    }));
    setState((s) => {
      const events = s.events.map((e) => {
        if (e.id !== input.eventId) return e;
        if (input.listingId) {
          const listing = e.resale.find((l) => l.id === input.listingId);
          return {
            ...e,
            resale: e.resale.filter((l) => l.id !== input.listingId),
            royaltiesLkr:
              e.royaltiesLkr + (listing ? Math.round((listing.priceLkr * e.rules.royaltyPct) / 100) : 0),
          };
        }
        return {
          ...e,
          tiers: e.tiers.map((t) => (t.id === input.tierId ? { ...t, sold: Math.min(t.supply, t.sold + input.qty) } : t)),
        };
      });
      const claimedCounts = input.listingId
        ? s.claimedCounts
        : {
            ...s.claimedCounts,
            [`${input.eventId}:${tier.studentOnly ? "student" : "person"}`]:
              (s.claimedCounts[`${input.eventId}:${tier.studentOnly ? "student" : "person"}`] ?? 0) + input.qty,
          };
      return { ...s, events, passes: [...created, ...s.passes], claimedCounts };
    });
    return created;
  }, []);

  const listPass = useCallback((passId: string, priceLkr: number) => {
    setState((s) => {
      const pass = s.passes.find((p) => p.id === passId);
      if (!pass) return s;
      return {
        ...s,
        passes: s.passes.map((p) => (p.id === passId ? { ...p, status: "listed", listedPriceLkr: priceLkr } : p)),
        events: s.events.map((e) =>
          e.id === pass.eventId
            ? {
                ...e,
                resale: [
                  ...e.resale,
                  {
                    id: `mine-${passId}`,
                    tierId: pass.tierId,
                    tierName: pass.tierName,
                    priceLkr,
                    seller: "addr_test1q9…8f4a",
                    mine: true,
                  },
                ],
              }
            : e,
        ),
      };
    });
  }, []);

  const keepPass = useCallback((passId: string) => {
    setState((s) => ({
      ...s,
      passes: s.passes.map((p) => (p.id === passId ? { ...p, status: "active", listedPriceLkr: undefined } : p)),
      events: s.events.map((e) => ({ ...e, resale: e.resale.filter((l) => l.id !== `mine-${passId}`) })),
    }));
  }, []);

  const validScanSeq = useRef(482);

  const recordScan = useCallback((eventId: string, status: ScanStatus, gateLabel?: string) => {
    const passId =
      status === "valid"
        ? `PK-${String(validScanSeq.current++).padStart(4, "0")}`
        : status === "used"
          ? "PK-0482"
          : "PK-0317";
    const entry: ScanEntry = {
      id: randomHex(8),
      passId,
      time: nowTime(),
      gate: gateLabel && gateLabel !== "All gates" ? gateLabel : "Gate A",
      status,
      synced: status !== "valid",
    };
    setScans((list) => [entry, ...list].slice(0, 5));
    if (status === "valid") {
      setState((s) => ({
        ...s,
        events: s.events.map((e) => (e.id === eventId ? { ...e, checkedIn: e.checkedIn + 1 } : e)),
      }));
      setTimeout(() => {
        setScans((list) => list.map((x) => (x.id === entry.id ? { ...x, synced: true } : x)));
      }, 4000);
    }
    return entry;
  }, []);

  const value = useMemo<Store>(
    () => ({
      ...state,
      role: state.session?.role ?? "attendee",
      hydrated,
      apiOnline,
      scans,
      scannerEvents,
      walletModalOpen,
      verifyOpen,
      setTheme: (theme) => patch({ theme }),
      toggleTheme: () => patch((s) => ({ theme: s.theme === "dark" ? "light" : "dark" })),
      setCurrency: (currency) => patch({ currency }),
      setVerified: (verified) => patch({ verified }),
      loginAs,
      requestEmailOtp,
      verifyEmailOtp,
      continueAsGuest: () => patch({ session: null, guestBrowsing: true }),
      logout,
      connect,
      disconnect: () => patch({ wallet: null }),
      openWalletModal: (then) => {
        afterConnect.current = then ?? null;
        setWalletModalOpen(true);
      },
      closeWalletModal: () => {
        afterConnect.current = null;
        setWalletModalOpen(false);
      },
      openVerify: () => setVerifyOpen(true),
      closeVerify: () => setVerifyOpen(false),
      getEvent: (id) => state.events.find((e) => e.id === id),
      canManageEvent,
      getScanAuthorization,
      refreshEventManagement,
      addEventStaff,
      removeEventStaff,
      revokeInvitation,
      acceptStaffInvitation,
      updateEventVisibility,
      buy,
      listPass,
      keepPass,
      addEvent,
      recordScan,
      resetDemo: () => {
        window.localStorage.removeItem(STORAGE_KEY);
        setState(DEFAULTS);
        setScans(SEED_SCANS);
      },
    }),
    [
      state,
      hydrated,
      apiOnline,
      scans,
      scannerEvents,
      walletModalOpen,
      verifyOpen,
      patch,
      loginAs,
      requestEmailOtp,
      verifyEmailOtp,
      logout,
      connect,
      canManageEvent,
      getScanAuthorization,
      refreshEventManagement,
      addEventStaff,
      removeEventStaff,
      revokeInvitation,
      acceptStaffInvitation,
      updateEventVisibility,
      buy,
      listPass,
      keepPass,
      addEvent,
      recordScan,
    ],
  );

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore() {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error("useStore must be used inside <StoreProvider>");
  return ctx;
}
