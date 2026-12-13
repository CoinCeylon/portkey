// Copyright 2026 CoinCeylon / Portkey Contributors
// SPDX-License-Identifier: Apache-2.0
"use client";

import type { BrowserWallet, UTxO } from "@meshsdk/core";
import type { WalletId } from "../data";
import { usesFixtureBuyer } from "../../../../packages/sdk/cardano/preview.ts";

export interface Cip30RawApi {
  getNetworkId(): Promise<number>;
  getChangeAddress(): Promise<string>;
  getUsedAddresses(): Promise<string[]>;
  getCollateral?(params?: { amount?: string }): Promise<string[] | undefined>;
  experimental?: { getCollateral?: () => Promise<string[] | undefined> };
  signData(addressHex: string, payloadHex: string): Promise<{ signature: string; key: string }>;
  signTx(txCborHex: string, partialSign?: boolean): Promise<string>;
  submitTx(txCborHex: string): Promise<string>;
}

interface CardanoWindowProvider {
  name?: string;
  enable(): Promise<Cip30RawApi>;
}

function getCardanoExtensions(): Record<string, CardanoWindowProvider | undefined> | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { cardano?: Record<string, CardanoWindowProvider | undefined> }).cardano;
}

export interface ConnectedCardanoWallet {
  id: WalletId;
  short: string;
  tag: string;
  isLive: boolean;
  networkId: number;
  wrongNetwork: boolean;
  hasCollateral: boolean | null;
  collateralTxHash?: string;
  addressHex: string;
  bech32Address: string;
  pkh: string;
  lovelace: string;
}

const PREVIEW_WALLET_META: Record<WalletId, { short: string; addressHex: string; bech32: string; pkh: string }> = {
  lace: {
    short: "addr_test1q9…8f4a",
    pkh: "11".repeat(28),
    addressHex: `60${"11".repeat(28)}`,
    bech32: "addr_test1vqg3x2p5e8k4n7m9r2d6s4t8y2u6v0w2x4z6a8c0e2g4j6q8s0u2w",
  },
  eternl: {
    short: "addr_test1qp…2c91",
    pkh: "22".repeat(28),
    addressHex: `60${"22".repeat(28)}`,
    bech32: "addr_test1vp3x3x3x3x3x3x3x3x3x3x3x3x3x3x3x3x3x3x3x3x3x3x3qc4k28",
  },
  "1am": {
    short: "addr_test1qz…7e03",
    pkh: "33".repeat(28),
    addressHex: `60${"33".repeat(28)}`,
    bech32: "addr_test1vzexexexexexexexexexexexexexexexexexexexexexexexqm9p41",
  },
};

export function detectInstalledWallets(): Record<WalletId, boolean> {
  const cardano = getCardanoExtensions();
  if (!cardano) {
    return { lace: false, eternl: false, "1am": false };
  }
  return {
    lace: Boolean(cardano.lace),
    eternl: Boolean(cardano.eternl),
    "1am": Boolean(cardano["1am"]),
  };
}

export function extractPkhFromAddressHex(addressHex: string): string {
  const clean = addressHex.toLowerCase();
  if (!/^(?:[02]0[0-9a-f]{112}|60[0-9a-f]{56})$/.test(clean)) return "";
  return clean.slice(2, 58);
}

export function requireOrganizerPayout(addressHex: unknown, organizerPkh: string): string {
  if (typeof addressHex !== "string" || !organizerPkh || /^0+$/.test(organizerPkh) ||
      usesFixtureBuyer(organizerPkh) || extractPkhFromAddressHex(addressHex) !== organizerPkh) {
    throw new Error("The organiser’s verified payout address is unavailable or does not match the registry. Contact the organiser.");
  }
  return addressHex.toLowerCase();
}

export function shortBech32(bech32: string): string {
  if (bech32.length <= 16) return bech32;
  return `${bech32.slice(0, 12)}…${bech32.slice(-4)}`;
}

const collateralAmount = "5000000";

function isCollateral({ input, output }: UTxO) {
  return /^[0-9a-f]{64}$/.test(input.txHash) && Number.isSafeInteger(input.outputIndex) && input.outputIndex >= 0 &&
    output.amount.length === 1 && output.amount[0].unit === "lovelace" && output.amount[0].quantity === collateralAmount &&
    !output.dataHash && !output.plutusData && !output.scriptRef && !output.scriptHash;
}

// Some wallets reserve collateral outside getUtxos(). Others expose only ordinary spendable outputs.
// Use the same fresh wallet snapshot for checkout, setup and transaction construction.
export async function readPreprodInputs(wallet: BrowserWallet, expectedPkh?: string) {
  if (await wallet.getNetworkId() !== 0) throw new Error("Switch your wallet to Cardano Preprod.");
  const { cst } = await import("@meshsdk/core");
  const changeAddress = await wallet.getChangeAddress();
  const paymentKey = (address: string) => {
    const key = extractPkhFromAddressHex(cst.Address.fromBech32(address).toBytes());
    return key && !/^0+$/.test(key) && !usesFixtureBuyer(key) ? key : "";
  };
  const pkh = paymentKey(changeAddress);
  if (!pkh || (expectedPkh !== undefined && expectedPkh !== pkh)) {
    throw new Error("The wallet account changed. Reconnect your Preprod payment wallet.");
  }
  const available = await wallet.getUtxos();
  const ordinary = available.filter(isCollateral);
  let reserved: UTxO[] = [];
  try {
    reserved = (await wallet.getCollateral()).filter(isCollateral);
  } catch {
    // The optional collateral API can be unsupported. Never infer missing funds from a read error.
    if (!ordinary.length) throw new Error("Could not check wallet collateral. Reconnect and try again.");
  }
  const candidates = [...reserved, ...ordinary];
  let collateral = candidates.find(u => u.output.address === changeAddress);
  if (!collateral && candidates.length) {
    // Multi-address wallets may receive the funding split on a different key from the change address.
    const owned = new Set(await wallet.getUsedAddresses());
    collateral = candidates.find(u => owned.has(u.output.address) && paymentKey(u.output.address));
    if (!collateral) throw new Error("Reconnect the Preprod wallet that owns the collateral.");
  }
  const utxos = collateral ? available.filter(u =>
    u.input.txHash !== collateral.input.txHash || u.input.outputIndex !== collateral.input.outputIndex) : available;
  return { collateral, utxos, pkh, changeAddress };
}

export async function connectCip30Wallet(id: WalletId): Promise<ConnectedCardanoWallet> {
  const ext = getCardanoExtensions()?.[id];
  if (!ext) {
    const mock = PREVIEW_WALLET_META[id];
    return {
      id,
      short: mock.short,
      tag: "Preprod Preview",
      isLive: false,
      networkId: 0,
      wrongNetwork: false,
      hasCollateral: true,
      addressHex: mock.addressHex,
      bech32Address: mock.bech32,
      pkh: mock.pkh,
      lovelace: "25000000",
    };
  }

  const rawApi = await ext.enable();
  const networkId = await rawApi.getNetworkId();
  const wrongNetwork = networkId !== 0;

  let changeAddrHex = "";
  try {
    changeAddrHex = (await rawApi.getChangeAddress()).toLowerCase();
  } catch {
    const used = await rawApi.getUsedAddresses();
    changeAddrHex = (used[0] ?? "").toLowerCase();
  }

  const pkh = extractPkhFromAddressHex(changeAddrHex);
  const { BrowserWallet, cst } = await import("@meshsdk/core");
  let bech32Address = "";
  try {
    bech32Address = cst.Address.fromBytes(cst.HexBlob(changeAddrHex)).toBech32();
  } catch {
    bech32Address = "";
  }

  let lovelace = "0";
  let hasCollateral: boolean | null = null;
  let collateralTxHash: string | undefined;
  if (!wrongNetwork && pkh) {
    try {
      const browserWallet = await BrowserWallet.enable(id);
      lovelace = await browserWallet.getLovelace();
      const inputs = await readPreprodInputs(browserWallet, pkh);
      bech32Address = inputs.changeAddress;
      hasCollateral = !!inputs.collateral;
      collateralTxHash = inputs.collateral?.input.txHash;
    } catch {
      // A failed balance or UTxO read must never prompt another paid collateral split.
      hasCollateral = null;
    }
  }

  return {
    id,
    short: bech32Address ? shortBech32(bech32Address) : PREVIEW_WALLET_META[id].short,
    tag: wrongNetwork ? "Wrong Network (Mainnet)" : "Preprod",
    isLive: true,
    networkId,
    wrongNetwork,
    hasCollateral,
    collateralTxHash,
    addressHex: changeAddrHex,
    bech32Address,
    pkh,
    lovelace,
  };
}

export async function openCip30Wallet(id: WalletId): Promise<Cip30RawApi> {
  const ext = getCardanoExtensions()?.[id];
  if (!ext) throw new Error("Live CIP-30 wallet extension not available");
  return ext.enable();
}

// Re-read the extension before a relayer-funded registration. A cached wallet may have changed.
export async function organizerAddress(wallet: ConnectedCardanoWallet | null) {
  if (!wallet?.isLive || wallet.wrongNetwork || wallet.networkId !== 0 ||
      !wallet.pkh || /^0+$/.test(wallet.pkh) || usesFixtureBuyer(wallet.pkh) ||
      extractPkhFromAddressHex(wallet.addressHex) !== wallet.pkh) {
    throw new Error("Connect a live Cardano Preprod organizer wallet before registration.");
  }
  const api = await openCip30Wallet(wallet.id);
  if (await api.getNetworkId() !== 0 || (await api.getChangeAddress()).toLowerCase() !== wallet.addressHex) {
    throw new Error("The organizer wallet changed. Reconnect before registration.");
  }
  return wallet.addressHex;
}

export async function signCip30Data(id: WalletId, addressHex: string, payloadHex: string) {
  return (await openCip30Wallet(id)).signData(addressHex, payloadHex);
}

export async function setupPreprodCollateral(id: WalletId, expectedPkh: string): Promise<string> {
  const { BrowserWallet, MeshTxBuilder } = await import("@meshsdk/core");
  const wallet = await BrowserWallet.enable(id);
  const { collateral, changeAddress, utxos } = await readPreprodInputs(wallet, expectedPkh);
  if (collateral) throw new Error("This wallet already has 5 tADA collateral. Reconnect and continue checkout.");
  if (!utxos.length) throw new Error("No spendable Preprod funds found. Check your wallet and network.");
  const txBuilder = new MeshTxBuilder({ network: "preprod" });
  const unsignedTx = await txBuilder
    .txOut(changeAddress, [{ unit: "lovelace", quantity: collateralAmount }])
    .changeAddress(changeAddress)
    .selectUtxosFrom(utxos)
    .complete();
  const signedTx = await wallet.signTx(unsignedTx, false);
  return wallet.submitTx(signedTx);
}
