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
  SEED_EVENTS,
  SEED_PASSES,
  WALLETS,
  randomHex,
  type EventItem,
  type Pass,
  type StaffMember,
  type WalletId,
} from "./data";
import type { Currency } from "./format";

export type Role = "attendee" | "host" | "scan";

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
  scans: ScanEntry[];
  walletModalOpen: boolean;
  verifyOpen: boolean;
  setCurrency: (c: Currency) => void;
  setVerified: (v: boolean) => void;
  loginAs: (session: UserSession, opts?: { walletId?: WalletId; verified?: boolean }) => void;
  continueAsGuest: () => void;
  logout: () => void;
  connect: (id: WalletId) => void;
  disconnect: () => void;
  openWalletModal: (then?: () => void) => void;
  closeWalletModal: () => void;
  openVerify: () => void;
  closeVerify: () => void;
  getEvent: (id: string) => EventItem | undefined;
  canManageEvent: (event: EventItem) => boolean;
  getScanAuthorization: (event: EventItem) => ScanAuth;
  addEventStaff: (eventId: string, input: { name: string; email: string; gate: string }) => StaffMember | null;
  removeEventStaff: (eventId: string, staffId: string) => void;
  buy: (input: BuyInput) => Pass[];
  listPass: (passId: string, priceLkr: number) => void;
  keepPass: (passId: string) => void;
  addEvent: (e: EventItem) => void;
  recordScan: (eventId: string, status: ScanStatus, gateLabel?: string) => ScanEntry;
  resetDemo: () => void;
};

const STORAGE_KEY = "portkey:v2";

const DEFAULTS: Persisted = {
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

export function StoreProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<Persisted>(DEFAULTS);
  const [hydrated, setHydrated] = useState(false);
  const [scans, setScans] = useState<ScanEntry[]>(SEED_SCANS);
  const [walletModalOpen, setWalletModalOpen] = useState(false);
  const [verifyOpen, setVerifyOpen] = useState(false);
  const afterConnect = useRef<(() => void) | null>(null);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<Persisted>;
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setState((s) => ({ ...s, ...parsed }));
      }
    } catch {
      /* ignore corrupt storage */
    }
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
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

  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const canManageEvent = useCallback(
    (event: EventItem) => {
      const s = state.session;
      if (!s || s.role !== "host") return false;
      return (
        event.creatorId === s.id ||
        event.creatorEmail.toLowerCase() === s.email.trim().toLowerCase()
      );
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
      if (s.role === "scan" || s.role === "host") {
        const emailLower = s.email.trim().toLowerCase();
        const codeUpper = s.staffCode?.trim().toUpperCase();
        const match = event.staff.find(
          (st) =>
            (emailLower && st.email.toLowerCase() === emailLower) ||
            (codeUpper && st.accessCode.toUpperCase() === codeUpper),
        );
        if (match) {
          return { allowed: true, badge: "Authorized staff", gate: match.gate };
        }
      }
      return { allowed: false };
    },
    [state.session],
  );

  const addEventStaff = useCallback(
    (eventId: string, input: { name: string; email: string; gate: string }): StaffMember | null => {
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

      const member: StaffMember = {
        id: `st-${randomHex(6)}`,
        name: input.name.trim(),
        email: input.email.trim().toLowerCase(),
        gate: input.gate.trim() || "Gate A",
        accessCode: `PK-${randomHex(4).toUpperCase()}`,
        addedAt: "Just now",
      };

      setState((s) => ({
        ...s,
        events: s.events.map((e) => (e.id === eventId ? { ...e, staff: [...e.staff, member] } : e)),
      }));
      return member;
    },
    [],
  );

  const removeEventStaff = useCallback((eventId: string, staffId: string) => {
    setState((s) => {
      const target = s.events.find((e) => e.id === eventId);
      const sess = s.session;
      if (
        !sess ||
        sess.role !== "host" ||
        !target ||
        (target.creatorId !== sess.id && target.creatorEmail.toLowerCase() !== sess.email.trim().toLowerCase())
      ) {
        return s;
      }
      return {
        ...s,
        events: s.events.map((e) =>
          e.id === eventId ? { ...e, staff: e.staff.filter((st) => st.id !== staffId) } : e,
        ),
      };
    });
  }, []);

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
      scans,
      walletModalOpen,
      verifyOpen,
      setCurrency: (currency) => patch({ currency }),
      setVerified: (verified) => patch({ verified }),
      loginAs,
      continueAsGuest: () => patch({ session: null, guestBrowsing: true }),
      logout: () => patch({ session: null, guestBrowsing: false, wallet: null }),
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
      addEventStaff,
      removeEventStaff,
      buy,
      listPass,
      keepPass,
      addEvent: (e) => patch((s) => ({ events: [...s.events, e] })),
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
      scans,
      walletModalOpen,
      verifyOpen,
      patch,
      loginAs,
      connect,
      canManageEvent,
      getScanAuthorization,
      addEventStaff,
      removeEventStaff,
      buy,
      listPass,
      keepPass,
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
