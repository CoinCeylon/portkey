"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ApiClientError,
  acceptApiInvitation,
  checkBackendHealth,
  createApiEvent,
  createApiInvitation,
  deleteApiDraft,
  getApiEvent,
  type EventFields,
  fetchMe,
  getCardanoConfigApi,
  getCardanoResalesApi,
  getCardanoRegistryApi,
  getCardanoTicketsApi,
  getOrganiserProfile,
  getStudentCredentialApi,
  listApiEvents,
  listApiInvitations,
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
  type StudentCredentialStatus,
} from "./api";
import { clearLegacyGateKeys } from "./cardano/gate-session";
import { clearCompanionPairing } from "./student-companion-client";
import { confirmedStudentCredential } from "./cardano/student-purchase";
import { walletPendingPurchases } from "./cardano/live-purchase";
import {
  connectCip30Wallet,
  setupPreprodCollateral,
  type ConnectedCardanoWallet,
} from "./cardano/wallet";
import type { CardanoPublicConfig } from "@shared/cardano.ts";
import {
  LKR_PER_ADA,
  LOVELACE_PER_ADA,
  POSTER_PRESETS,
  SEED_EVENTS,
  WALLETS,
  randomHex,
  type EventItem,
  type EventVisibility,
  type Pass,
  type StaffMember,
  type StaffRole,
  type WalletId,
} from "./data";
import type { Currency } from "./format";
import { applyTheme, type ThemeMode } from "./theme";

export type Role = "attendee" | "host" | "scan";
export type { ThemeMode } from "./theme";

export type UserSession = {
  id: string;
  role: Role;
  name: string;
  email: string;
  gate?: string;
  staffCode?: string;
};

export type Wallet = ConnectedCardanoWallet;

type Persisted = {
  theme: ThemeMode;
  currency: Currency;
  session: UserSession | null;
  guestBrowsing: boolean;
  wallet: Wallet | null;
  events: EventItem[];
  passes: Pass[];
};

type Store = Persisted & {
  role: Role;
  hydrated: boolean;
  eventsLoading: boolean;
  eventsError: string | null;
  apiOnline: boolean;
  backendAccountId: string | null;
  cardanoConfig: CardanoPublicConfig | null;
  walletModalOpen: boolean;
  verifyOpen: boolean;
  verified: boolean;
  studentAccountAvailable: boolean;
  studentCredentialUnavailable: boolean;
  studentCredential: StudentCredentialStatus | null;
  refreshStudentCredential: (signal?: AbortSignal) => Promise<StudentCredentialStatus | null>;
  setTheme: (t: ThemeMode) => void;
  toggleTheme: () => void;
  setCurrency: (c: Currency) => void;
  loginAs: (session: UserSession, opts?: { walletId?: WalletId }) => void;
  requestEmailOtp: (email: string, role: Role) => Promise<void>;
  verifyEmailOtp: (input: { email: string; code: string; role: Role; displayName?: string; walletId?: WalletId }) => Promise<void>;
  continueAsGuest: () => void;
  logout: () => Promise<void>;
  connect: (id: WalletId) => Promise<Wallet>;
  refreshWallet: () => Promise<Wallet | null>;
  setupCollateral: () => Promise<string>;
  disconnect: () => void;
  openWalletModal: (then?: () => void) => void;
  closeWalletModal: () => void;
  openVerify: () => void;
  closeVerify: () => void;
  syncChainState: (eventId?: string) => Promise<void>;
  getEvent: (id: string) => EventItem | undefined;
  canManageEvent: (event: EventItem) => boolean;
  refreshEventManagement: (eventId: string) => Promise<void>;
  addEventStaff: (
    eventId: string,
    input: { name: string; email: string; gate: string; role?: StaffRole },
  ) => Promise<StaffMember | null>;
  removeEventStaff: (eventId: string, staffId: string) => Promise<void>;
  revokeInvitation: (eventId: string, invitationId: string) => Promise<void>;
  acceptStaffInvitation: (token: string) => Promise<{ eventId: string; gate: string | null }>;
  updateEvent: (eventId: string, changes: EventFields | { visibility: EventVisibility }) => Promise<void>;
  refreshEvent: (eventId: string) => Promise<void>;
  deleteDraft: (eventId: string) => Promise<void>;
  addEvent: (fields: EventFields, visibility: EventVisibility) => Promise<{ id: string; publishError?: string }>;
  resetDemo: () => void;
};

const STORAGE_KEY = "portkey:v3";

const DEFAULTS: Persisted = {
  theme: "light",
  currency: "LKR",
  session: null,
  guestBrowsing: false,
  wallet: null,
  events: SEED_EVENTS,
  passes: [],
};

const StoreContext = createContext<Store | null>(null);

function walletFromId(id: WalletId): Wallet {
  const w = WALLETS.find((x) => x.id === id)!;
  const tags: Record<WalletId, string> = { lace: "Preprod Preview", "1am": "Preprod Preview", eternl: "Preprod Preview" };
  return {
    id,
    short: w.short,
    tag: tags[id],
    isLive: false,
    networkId: 0,
    wrongNetwork: false,
    hasCollateral: true,
    addressHex: `60${"11".repeat(28)}`,
    bech32Address: "addr_test1vqg3x2p5e8k4n7m9r2d6s4t8y2u6v0w2x4z6a8c0e2g4j6q8s0u2w",
    pkh: "11".repeat(28),
    lovelace: "25000000",
  };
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
    admissionOpensAt: ev.admissionOpensAt,
    endsAt: ev.endsAt,
    venue: ev.venue,
    city: ev.city,
    category: ev.category,
    visibility: ev.visibility,
    timeZone: ev.timeZone,
    settingsFrozen: ev.settingsFrozen,
    poster: ev.poster ?? POSTER_PRESETS[posterIdx].src,
    doorsNote: ev.doorsNote,
    description: ev.description,
    creatorId: owner.id,
    creatorName: owner.name,
    creatorEmail: owner.email,
    staff: [],
    invitations: [],
    tiers: ev.tiers.map((t) => ({
      id: t.id,
      name: t.name,
      priceLovelace: t.priceLovelace,
      priceLkr: Math.round((t.priceLovelace / LOVELACE_PER_ADA) * LKR_PER_ADA),
      supply: t.supply,
      sold: 0,
      studentOnly: t.studentOnly,
    })),
    rules: {
      limit: ev.studentClaimLimit || 1,
      limitUnit: ev.tiers.some((t) => t.studentOnly) ? "student" : "person",
      capPct: ev.resaleCapBps / 100,
      royaltyPct: ev.royaltyBps / 100,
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
  const [eventsLoading, setEventsLoading] = useState(true);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [apiOnline, setApiOnline] = useState(false);
  const [cardanoConfig, setCardanoConfig] = useState<CardanoPublicConfig | null>(null);
  const [walletModalOpen, setWalletModalOpen] = useState(false);
  const [verifyOpen, setVerifyOpen] = useState(false);
  const closeVerification = useCallback(() => setVerifyOpen(false), []);
  const afterConnect = useRef<(() => void) | null>(null);
  const studentScope = useRef({ accountId: null as string | null, read: 0 });
  const [studentAccountId, setStudentAccountId] = useState<string | null>(null);
  const [studentCredential, setStudentCredential] = useState<StudentCredentialStatus | null>(null);
  const [studentCredentialUnavailable, setStudentCredentialUnavailable] = useState(false);
  const bindStudentAccount = useCallback((accountId: string | null) => {
    if (!accountId || (studentScope.current.accountId && accountId !== studentScope.current.accountId)) {
      try { clearCompanionPairing(window.sessionStorage); } catch { /* Sign-out still works without storage. */ }
    }
    studentScope.current = { accountId, read: 0 };
    setStudentAccountId(accountId);
    setStudentCredential(null);
    setStudentCredentialUnavailable(false);
  }, []);
  const refreshStudentCredential = useCallback(async (signal?: AbortSignal) => {
    const scope = studentScope.current;
    if (!scope.accountId || signal?.aborted) return null;
    const read = ++scope.read;
    const current = () => scope === studentScope.current && scope.read === read && !signal?.aborted;
    try {
      const status = await getStudentCredentialApi(signal);
      if (!current()) return null;
      setStudentCredentialUnavailable(false);
      setStudentCredential(status);
      return status;
    } catch (error) {
      if (!current()) return null;
      if (error instanceof ApiClientError && error.status === 401) {
        bindStudentAccount(null);
      } else {
        setStudentCredential(null);
        setStudentCredentialUnavailable(true);
      }
      return null;
    }
  }, [bindStudentAccount]);

  useEffect(() => {
    let active = true;
    let cachedAccountId: string | undefined;
    try { clearLegacyGateKeys(window.sessionStorage); } catch { /* Storage can be unavailable. */ }
    const initialScope = studentScope.current;
    let parsed: Partial<Persisted> & { verified?: boolean; claimedCounts?: unknown } = {};
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) parsed = JSON.parse(raw);
      delete parsed.verified;
      delete parsed.claimedCounts;
      // Rebuild live inventory from the provider after hydration.
      delete parsed.passes;
      // Server events (including deleted drafts and old registration flags) must be reloaded.
      if (parsed.events) parsed.events = parsed.events.filter((event) => !event.fromApi);
      cachedAccountId = parsed.session?.id;
    } catch {
      parsed = {};
    }
    const theme = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setState((s) => ({ ...s, ...parsed, theme }));
    setHydrated(true);

    // Probe apps/backend non-blockingly so the app enhances seamlessly when the API server is running.
    checkBackendHealth().then(async (healthy) => {
      if (!active) return;
      if (!healthy) {
        setEventsError("The event service is offline. Reload to try again.");
        return;
      }
      setApiOnline(true);
      try {
        const mePromise = fetchMe().then((me) => {
          if (active && initialScope === studentScope.current && me && me.account.id === cachedAccountId) {
            bindStudentAccount(me.account.id);
            void refreshStudentCredential();
          }
          return me;
        });
        const [me, publicEvs, cfg] = await Promise.all([
          mePromise,
          listApiEvents("public"),
          getCardanoConfigApi(),
        ]);
        if (!active) return;
        if (cfg) setCardanoConfig(cfg);

        let ownedEvs: BackendEvent[] = [];
        let orgName = me?.account.email ?? "Organizer";
        if (me?.account.portals.organiser) {
          const [prof, owned] = await Promise.all([getOrganiserProfile(), listApiEvents("owned")]);
          ownedEvs = owned;
          if (prof?.displayName) orgName = prof.displayName;
        }
        if (!active) return;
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
      } catch (error) {
        if (active) setEventsError(error instanceof Error ? error.message : "Could not load events.");
      }
    }).finally(() => {
      if (active) setEventsLoading(false);
    });

    return () => {
      active = false;
    };
  }, [bindStudentAccount, refreshStudentCredential]);

  useLayoutEffect(() => {
    if (hydrated) applyTheme(state.theme);
  }, [hydrated, state.theme]);

  useEffect(() => {
    if (!hydrated) return;
    try {
      const events = state.events.filter((event) => !event.fromApi);
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...state, events }));
    } catch {
      // A full or unavailable cache should not break navigation.
    }
  }, [state, hydrated]);

  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const patch = useCallback((p: Partial<Persisted> | ((s: Persisted) => Partial<Persisted>)) => {
    setState((s) => ({ ...s, ...(typeof p === "function" ? p(s) : p) }));
  }, []);

  const connect = useCallback(
    async (id: WalletId) => {
      const resolved = await connectCip30Wallet(id);
      patch({ wallet: resolved });
      setWalletModalOpen(false);
      const cb = afterConnect.current;
      afterConnect.current = null;
      if (cb && !resolved.wrongNetwork) setTimeout(cb, 0);
      return resolved;
    },
    [patch],
  );

  const refreshWallet = useCallback(async () => {
    const cur = stateRef.current.wallet;
    if (!cur) return null;
    const resolved = await connectCip30Wallet(cur.id);
    patch({ wallet: resolved });
    return resolved;
  }, [patch]);

  const setupCollateral = useCallback(async () => {
    const cur = stateRef.current.wallet;
    if (!cur || !cur.isLive) {
      throw new Error("Connect a live CIP-30 Preprod wallet first");
    }
    const txHash = await setupPreprodCollateral(cur.id, cur.pkh);
    await refreshWallet();
    return txHash;
  }, [refreshWallet]);

  const syncChainState = useCallback(async (eventId?: string) => {
    if (!apiOnline || !cardanoConfig?.enabled) return;
    const rate = cardanoConfig.referenceRateLkrPerAda || LKR_PER_ADA;
    const currentWallet = stateRef.current.wallet;
    const [chainTickets, chainListings, registry] = await Promise.all([
      currentWallet?.isLive && !currentWallet.wrongNetwork
        ? getCardanoTicketsApi(currentWallet.bech32Address)
        : Promise.resolve([]),
      getCardanoResalesApi(eventId),
      eventId ? getCardanoRegistryApi(eventId) : null,
    ]);

    let heldTickets = chainTickets;
    if (currentWallet?.pkh && cardanoConfig.policyId) {
      try {
        const pending = new Set(walletPendingPurchases(window.localStorage, {
          buyerPkh: currentWallet.pkh, destinationGenesisHash: cardanoConfig.destinationGenesisHash, policyId: cardanoConfig.policyId,
        }).map((purchase) => purchase.assetId));
        heldTickets = chainTickets.filter((ticket) => !pending.has(ticket.assetId));
      } catch {
        // Corrupt purchase recovery data must not surface an unconfirmed pass.
        heldTickets = [];
      }
    }

    setState((s) => {
      const nextPasses: Pass[] = s.wallet?.pkh !== currentWallet?.pkh ? s.passes : heldTickets.map((ct) => {
        const ev = s.events.find((e) => e.id === ct.ticket.extra.eventId);
        const tierName = ev?.tiers.find((t) => t.id === ct.ticket.extra.tierId)?.name ?? "Ticket";
        return {
          id: `PK-${ct.assetId.slice(0, 6).toUpperCase()}`,
          eventId: ct.ticket.extra.eventId,
          tierId: ct.ticket.extra.tierId,
          tierName,
          status: ct.ticket.extra.status === "listed" ? "listed" : ct.ticket.extra.status === "redeemed" ? "past" : "active",
          ...(ct.ticket.extra.askPriceLovelace !== undefined
            ? { listedPriceLkr: Math.round((ct.ticket.extra.askPriceLovelace / LOVELACE_PER_ADA) * rate) } : {}),
          txHash: ct.refUtxoTxHash,
          assetId: ct.assetId,
          refUtxoTxHash: ct.refUtxoTxHash,
          refUtxoIndex: ct.refUtxoIndex,
          refUtxoLovelace: ct.refUtxoLovelace,
          chainTicket: ct.ticket,
        };
      });

      let nextEvents = s.events;
      if (apiOnline) {
        nextEvents = s.events.map((ev) => {
          if (eventId && ev.id !== eventId) return ev;
          const evChain = chainListings.filter((l) => l.ticket.extra.eventId === ev.id);
          if (!ev.fromApi) return ev;
          const mappedListings = evChain.map((l) => ({
            id: `chain-${l.assetId}`,
            tierId: l.ticket.extra.tierId,
            tierName: ev.tiers.find((t) => t.id === l.ticket.extra.tierId)?.name ?? l.ticket.name,
            askPriceLovelace: l.askPriceLovelace,
            priceLkr: Math.round((l.askPriceLovelace / LOVELACE_PER_ADA) * rate),
            seller: `${l.sellerPkh.slice(0, 8)}…${l.sellerPkh.slice(-4)}`,
            mine: Boolean(currentWallet?.pkh && l.sellerPkh.toLowerCase() === currentWallet.pkh.toLowerCase()),
            assetId: l.assetId,
            refUtxoTxHash: l.refUtxoTxHash,
            refUtxoIndex: l.refUtxoIndex,
            sellerPkh: l.sellerPkh,
            studentOnly: l.ticket.extra.studentOnly,
            organizerPkh: l.ticket.extra.organizerPkh,
            royaltyBps: l.ticket.extra.royaltyBps,
            maxResaleBps: l.ticket.extra.maxResaleBps,
            faceValueLovelace: l.ticket.extra.faceValueLovelace,
            ticketName: l.ticket.name,
          }));
          return {
            ...ev,
            tiers: registry?.eventId === ev.id && registry.onChain ? ev.tiers.map((tier) => {
              const registered = registry.onChain?.datum.tiers.find((entry) => entry.tierId === tier.id);
              return registered ? { ...tier, sold: registered.sold } : tier;
            }) : ev.tiers,
            resale: mappedListings,
          };
        });
      }

      return { ...s, passes: nextPasses, events: nextEvents };
    });
  }, [apiOnline, cardanoConfig]);

  const applySession = useCallback(
    (session: UserSession, walletId?: WalletId) => {
      patch((s) => ({
        session,
        guestBrowsing: false,
        wallet: walletId ? walletFromId(walletId) : session.role === "scan" ? null : s.wallet,
      }));
    },
    [patch],
  );

  const loginAs = useCallback(
    (session: UserSession, opts?: { walletId?: WalletId }) => {
      bindStudentAccount(null);
      setVerifyOpen(false);
      applySession(session, opts?.walletId);
    },
    [applySession, bindStudentAccount],
  );

  const requestEmailOtp = useCallback(async (email: string, role: Role) => {
    await requestOtp(email.trim().toLowerCase(), roleToPortal(role));
  }, []);

  const verifyEmailOtp = useCallback(
    async (input: { email: string; code: string; role: Role; displayName?: string; walletId?: WalletId }) => {
      const cleanEmail = input.email.trim().toLowerCase();
      bindStudentAccount(null);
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

      // In-drawer sign-in keeps the event, current wallet and verification dialog open.
      applySession({ id: account.id, role: input.role, name, email: account.email }, input.walletId);
      bindStudentAccount(account.id);
      void refreshStudentCredential();
    },
    [applySession, bindStudentAccount, refreshStudentCredential],
  );

  const logout = useCallback(async () => {
    bindStudentAccount(null);
    setVerifyOpen(false);
    patch({ session: null, guestBrowsing: false, wallet: null });
    if (apiOnline) {
      await logoutApi().catch(() => {});
    }
  }, [apiOnline, bindStudentAccount, patch]);

  const canManageEvent = useCallback(
    (event: EventItem) => {
      const s = state.session;
      if (!s || s.role !== "host") return false;
      return event.creatorId === s.id || (!event.fromApi && event.creatorEmail.toLowerCase() === s.email.trim().toLowerCase());
    },
    [state.session],
  );

  const refreshEventManagement = useCallback(
    async (eventId: string) => {
      if (!apiOnline) return;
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

  const acceptStaffInvitation = useCallback(async (token: string) => {
    const accepted = await acceptApiInvitation(token.trim());
    return { eventId: accepted.eventId, gate: accepted.gate };
  }, []);

  const backendAccountId = studentAccountId === state.session?.id ? studentAccountId : null;

  const requireOrganizer = useCallback((eventId?: string) => {
    const { session, events } = stateRef.current;
    if (!apiOnline || session?.role !== "host" || session.id !== backendAccountId) {
      throw new Error("Sign in as an organizer with the event service online to save changes.");
    }
    if (eventId && !events.some((e) => e.fromApi && e.id === eventId && e.creatorId === session.id)) {
      throw new Error("Only the owner can manage this event.");
    }
    return session;
  }, [apiOnline, backendAccountId]);

  const applyEvent = useCallback((saved: BackendEvent) => {
    patch((s) => ({
      events: s.events.map((event) => {
        if (event.id !== saved.id) return event;
        const updated = mapBackendEvent(saved, {
          id: event.creatorId, name: event.creatorName, email: event.creatorEmail,
        });
        return {
          ...event, ...updated, staff: event.staff, invitations: event.invitations, resale: event.resale,
          checkedIn: event.checkedIn, royaltiesLkr: event.royaltiesLkr,
          tiers: updated.tiers.map((tier) => ({
            ...tier, sold: event.tiers.find((previous) => previous.id === tier.id)?.sold ?? 0,
          })),
        };
      }),
    }));
  }, [patch]);

  const refreshEvent = useCallback(async (eventId: string) => {
    requireOrganizer(eventId);
    applyEvent(await getApiEvent(eventId));
  }, [applyEvent, requireOrganizer]);

  const updateEvent = useCallback(async (eventId: string, changes: EventFields | { visibility: EventVisibility }) => {
    requireOrganizer(eventId);
    applyEvent(await patchApiEvent(eventId, changes));
  }, [applyEvent, requireOrganizer]);

  const deleteDraft = useCallback(async (eventId: string) => {
    requireOrganizer(eventId);
    await deleteApiDraft(eventId);
    patch((s) => ({ events: s.events.filter((event) => event.id !== eventId) }));
  }, [patch, requireOrganizer]);

  const addEvent = useCallback(async (fields: EventFields, visibility: EventVisibility) => {
    const owner = requireOrganizer();
    let created = await createApiEvent(fields);
    let publishError: string | undefined;
    // POST always creates a draft. Never retry POST if only the listing request fails.
    if (visibility === "listed") {
      try {
        created = await patchApiEvent(created.id, { visibility });
      } catch (error) {
        publishError = error instanceof Error ? error.message : "Listing failed.";
      }
    }
    const mapped = mapBackendEvent(created, owner);
    patch((s) => ({ events: [mapped, ...s.events] }));
    return { id: created.id, publishError };
  }, [patch, requireOrganizer]);

  const studentAccountAvailable = apiOnline && !!backendAccountId;
  const value = useMemo<Store>(
    () => ({
      ...state,
      passes: state.wallet?.isLive && !state.wallet.wrongNetwork
        ? state.passes.filter((pass) => pass.chainTicket?.extra.authorizedHolderPkh === state.wallet?.pkh) : [],
      role: state.session?.role ?? "attendee",
      hydrated,
      eventsLoading,
      eventsError,
      apiOnline,
      cardanoConfig,
      backendAccountId,
      walletModalOpen,
      verifyOpen,
      studentAccountAvailable,
      studentCredentialUnavailable,
      studentCredential: studentAccountAvailable ? studentCredential : null,
      verified: studentAccountAvailable && confirmedStudentCredential(studentCredential),
      refreshStudentCredential,
      setTheme: (theme) => patch({ theme }),
      toggleTheme: () => patch((s) => ({ theme: s.theme === "dark" ? "light" : "dark" })),
      setCurrency: (currency) => patch({ currency }),
      loginAs,
      requestEmailOtp,
      verifyEmailOtp,
      continueAsGuest: () => {
        bindStudentAccount(null);
        setVerifyOpen(false);
        patch({ session: null, guestBrowsing: true });
      },
      logout,
      connect,
      refreshWallet,
      setupCollateral,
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
      closeVerify: closeVerification,
      syncChainState,
      getEvent: (id) => state.events.find((e) => e.id === id),
      canManageEvent,
      refreshEventManagement,
      addEventStaff,
      removeEventStaff,
      revokeInvitation,
      acceptStaffInvitation,
      updateEvent,
      refreshEvent,
      deleteDraft,
      addEvent,
      resetDemo: () => {
        bindStudentAccount(null);
        setVerifyOpen(false);
        try { window.localStorage.removeItem(STORAGE_KEY); } catch { /* Storage unavailable. */ }
        setState((previous) => ({ ...DEFAULTS, theme: previous.theme }));
      },
    }),
    [
      state,
      hydrated,
      eventsLoading,
      eventsError,
      apiOnline,
      cardanoConfig,
      walletModalOpen,
      verifyOpen,
      closeVerification,
      studentAccountAvailable,
      studentCredentialUnavailable,
      backendAccountId,
      studentCredential,
      refreshStudentCredential,
      bindStudentAccount,
      patch,
      loginAs,
      requestEmailOtp,
      verifyEmailOtp,
      logout,
      connect,
      refreshWallet,
      setupCollateral,
      syncChainState,
      canManageEvent,
      refreshEventManagement,
      addEventStaff,
      removeEventStaff,
      revokeInvitation,
      acceptStaffInvitation,
      updateEvent,
      refreshEvent,
      deleteDraft,
      addEvent,
    ],
  );

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore() {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error("useStore must be used inside <StoreProvider>");
  return ctx;
}
