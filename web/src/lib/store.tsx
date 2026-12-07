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
  type WalletId,
} from "./data";
import type { Currency } from "./format";

export type Role = "attendee" | "host" | "scan";

export type Wallet = { id: WalletId; short: string; tag: string };

export type ScanStatus = "valid" | "used" | "expired";
export type ScanEntry = {
  id: string;
  passId: string;
  time: string;
  status: ScanStatus;
  synced: boolean;
};

type Persisted = {
  currency: Currency;
  role: Role;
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
  hydrated: boolean;
  scans: ScanEntry[];
  walletModalOpen: boolean;
  verifyOpen: boolean;
  setCurrency: (c: Currency) => void;
  setRole: (r: Role) => void;
  setVerified: (v: boolean) => void;
  connect: (id: WalletId) => void;
  disconnect: () => void;
  openWalletModal: (then?: () => void) => void;
  closeWalletModal: () => void;
  openVerify: () => void;
  closeVerify: () => void;
  getEvent: (id: string) => EventItem | undefined;
  buy: (input: BuyInput) => Pass[];
  listPass: (passId: string, priceLkr: number) => void;
  keepPass: (passId: string) => void;
  addEvent: (e: EventItem) => void;
  recordScan: (eventId: string, status: ScanStatus) => ScanEntry;
  resetDemo: () => void;
};

const STORAGE_KEY = "portkey:v1";

const DEFAULTS: Persisted = {
  currency: "LKR",
  role: "attendee",
  wallet: null,
  verified: false,
  events: SEED_EVENTS,
  passes: SEED_PASSES,
  claimedCounts: {},
};

const SEED_SCANS: ScanEntry[] = [
  { id: "s4", passId: "PK-0476", time: "19:41:52", status: "valid", synced: true },
  { id: "s3", passId: "PK-0451", time: "19:41:07", status: "valid", synced: true },
  { id: "s2", passId: "PK-0399", time: "19:40:33", status: "used", synced: true },
  { id: "s1", passId: "PK-0388", time: "19:39:58", status: "valid", synced: true },
];

const StoreContext = createContext<Store | null>(null);

function nowTime() {
  return new Date().toLocaleTimeString("en-GB", { hour12: false });
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<Persisted>(DEFAULTS);
  const [hydrated, setHydrated] = useState(false);
  const [scans, setScans] = useState<ScanEntry[]>(SEED_SCANS);
  const [walletModalOpen, setWalletModalOpen] = useState(false);
  const [verifyOpen, setVerifyOpen] = useState(false);
  const afterConnect = useRef<(() => void) | null>(null);

  // Load persisted demo state once on the client.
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
      const w = WALLETS.find((x) => x.id === id)!;
      const tags: Record<WalletId, string> = { lace: "3b9c", "1am": "8f4a", eternl: "e21d" };
      patch({ wallet: { id, short: w.short, tag: tags[id] } });
      setWalletModalOpen(false);
      const cb = afterConnect.current;
      afterConnect.current = null;
      if (cb) setTimeout(cb, 0);
    },
    [patch],
  );

  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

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

  const recordScan = useCallback((eventId: string, status: ScanStatus) => {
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
      status,
      synced: status !== "valid",
    };
    setScans((list) => [entry, ...list].slice(0, 5));
    if (status === "valid") {
      setState((s) => ({
        ...s,
        events: s.events.map((e) => (e.id === eventId ? { ...e, checkedIn: e.checkedIn + 1 } : e)),
      }));
      // Simulate the batched on-chain redemption settling later.
      setTimeout(() => {
        setScans((list) => list.map((x) => (x.id === entry.id ? { ...x, synced: true } : x)));
      }, 4000);
    }
    return entry;
  }, []);

  const value = useMemo<Store>(
    () => ({
      ...state,
      hydrated,
      scans,
      walletModalOpen,
      verifyOpen,
      setCurrency: (currency) => patch({ currency }),
      setRole: (role) => patch({ role }),
      setVerified: (verified) => patch({ verified }),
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
    [state, hydrated, scans, walletModalOpen, verifyOpen, patch, connect, buy, listPass, keepPass, recordScan],
  );

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore() {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error("useStore must be used inside <StoreProvider>");
  return ctx;
}
