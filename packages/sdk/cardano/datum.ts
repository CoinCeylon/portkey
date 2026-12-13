// Copyright 2026 CoinCeylon / Portkey Contributors
// SPDX-License-Identifier: Apache-2.0

import { decodeUuid, encodeUuid } from '../purchase-permit.ts';
import {
  CIP68_REF_PREFIX,
  CIP68_USER_PREFIX,
  MIN_ROYALTY_LOVELACE,
  REGISTRY_BEACON_PREFIX,
} from './blueprint.ts';
import type {
  EventRegistryData,
  TicketRefData,
  TicketStateData,
  TicketStatusTag,
  TierConfigData,
} from '../../shared-types/cardano.ts';

export type PlutusDataJson =
  | { constructor: number | bigint | string; fields: PlutusDataJson[] }
  | { bytes: string }
  | { int: number | bigint | string }
  | { list: PlutusDataJson[] }
  | { map: Array<{ k: PlutusDataJson; v: PlutusDataJson }> };

function isConstr(
  data: PlutusDataJson,
): data is { constructor: number | bigint | string; fields: PlutusDataJson[] } {
  return 'constructor' in data && 'fields' in data && Array.isArray(data.fields);
}

function ctor(data: PlutusDataJson): number {
  if (!isConstr(data)) return -1;
  return Number(data.constructor);
}

const UTF8 = new TextEncoder();
const UTF8_DECODE = new TextDecoder();

export function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
    throw new Error('Invalid hex string');
  }
  return Uint8Array.from({ length: hex.length / 2 }, (_, i) => Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16));
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function utf8ToHex(text: string): string {
  return bytesToHex(UTF8.encode(text));
}

export function hexToUtf8(hex: string): string {
  return UTF8_DECODE.decode(hexToBytes(hex));
}

export function uuidToHex16(uuid: string): string {
  return encodeUuid(uuid, 'UUID').toString(16).padStart(32, '0');
}

export function hex16ToUuid(hex16: string): string {
  if (hex16.length !== 32 || !/^[0-9a-fA-F]+$/.test(hex16)) {
    throw new Error('Expected 16 bytes (32 hex chars) for UUID');
  }
  return decodeUuid(BigInt(`0x${hex16.toLowerCase()}`));
}

export function boolToPlutus(value: boolean): PlutusDataJson {
  return { constructor: value ? 1 : 0, fields: [] };
}

export function plutusToBool(data: PlutusDataJson): boolean {
  if (!isConstr(data) || data.fields.length !== 0 || ![0, 1].includes(ctor(data))) {
    throw new Error('Expected Plutus Bool constructor 0 or 1');
  }
  return ctor(data) === 1;
}

export function encodeTicketStatus(status: TicketStatusTag, askPriceLovelace?: number): PlutusDataJson {
  if (status === 'active') return { constructor: 0, fields: [] };
  if (status === 'listed') {
    if (askPriceLovelace === undefined || !Number.isSafeInteger(askPriceLovelace) || askPriceLovelace <= 0) {
      throw new Error('Listed status requires positive integer askPriceLovelace');
    }
    return { constructor: 1, fields: [{ int: askPriceLovelace }] };
  }
  return { constructor: 2, fields: [] };
}

export function decodeTicketStatus(data: PlutusDataJson): { status: TicketStatusTag; askPriceLovelace?: number } {
  if (!isConstr(data)) throw new Error('Expected TicketStatus constructor');
  const c = ctor(data);
  if (c === 0 && data.fields.length === 0) return { status: 'active' };
  if (c === 1 && data.fields.length === 1) {
    const rawPrice = data.fields[0];
    if (!rawPrice || !('int' in rawPrice)) throw new Error('Listed status missing ask_price');
    const askPriceLovelace = Number(rawPrice.int);
    if (!Number.isSafeInteger(askPriceLovelace) || askPriceLovelace <= 0) throw new Error('Invalid listed ask_price');
    return { status: 'listed', askPriceLovelace };
  }
  if (c === 2 && data.fields.length === 0) return { status: 'redeemed' };
  throw new Error(`Unknown TicketStatus constructor ${String(data.constructor)}`);
}

export function encodeTicketState(state: TicketStateData): PlutusDataJson {
  return {
    constructor: 0,
    fields: [
      { bytes: uuidToHex16(state.eventId) },
      { bytes: uuidToHex16(state.tierId) },
      { int: state.faceValueLovelace },
      { int: state.maxResaleBps },
      { int: state.royaltyBps },
      { bytes: state.organizerPkh.toLowerCase() },
      { bytes: state.authorizedHolderPkh.toLowerCase() },
      boolToPlutus(state.studentOnly),
      encodeTicketStatus(state.status, state.askPriceLovelace),
    ],
  };
}

export function decodeTicketState(data: PlutusDataJson): TicketStateData {
  if (!isConstr(data) || ctor(data) !== 0 || data.fields.length !== 9) {
    throw new Error('Invalid TicketState PlutusData');
  }
  const [f0, f1, f2, f3, f4, f5, f6, f7, f8] = data.fields;
  if (!('bytes' in f0) || !('bytes' in f1) || !('int' in f2) || !('int' in f3) || !('int' in f4) || !('bytes' in f5) || !('bytes' in f6)) {
    throw new Error('Malformed TicketState field types');
  }
  const st = decodeTicketStatus(f8);
  return {
    eventId: hex16ToUuid(f0.bytes),
    tierId: hex16ToUuid(f1.bytes),
    faceValueLovelace: Number(f2.int),
    maxResaleBps: Number(f3.int),
    royaltyBps: Number(f4.int),
    organizerPkh: f5.bytes.toLowerCase(),
    authorizedHolderPkh: f6.bytes.toLowerCase(),
    studentOnly: plutusToBool(f7),
    status: st.status,
    ...(st.askPriceLovelace !== undefined ? { askPriceLovelace: st.askPriceLovelace } : {}),
  };
}

export function encodeTicketRefDatum(ref: TicketRefData): PlutusDataJson {
  const entries: Array<{ k: PlutusDataJson; v: PlutusDataJson }> = [
    { k: { bytes: utf8ToHex('name') }, v: { bytes: utf8ToHex(ref.name) } },
  ];
  if (ref.image) entries.push({ k: { bytes: utf8ToHex('image') }, v: { bytes: utf8ToHex(ref.image) } });
  if (ref.description) entries.push({ k: { bytes: utf8ToHex('description') }, v: { bytes: utf8ToHex(ref.description) } });
  return {
    constructor: 0,
    fields: [{ map: entries }, { int: ref.version }, encodeTicketState(ref.extra)],
  };
}

export function decodeTicketRefDatum(data: PlutusDataJson): TicketRefData {
  if (!isConstr(data) || ctor(data) !== 0 || data.fields.length !== 3) {
    throw new Error('Expected TicketRef Constructor 0');
  }
  const [metaNode, verNode, extraNode] = data.fields;
  if (!('map' in metaNode) || !('int' in verNode)) throw new Error('Malformed TicketRef metadata or version');
  const meta: Record<string, string> = {};
  for (const { k, v } of metaNode.map) {
    if ('bytes' in k && 'bytes' in v) meta[hexToUtf8(k.bytes)] = hexToUtf8(v.bytes);
  }
  return {
    name: meta.name ?? 'Portkey Ticket',
    ...(meta.image ? { image: meta.image } : {}),
    ...(meta.description ? { description: meta.description } : {}),
    version: Number(verNode.int),
    extra: decodeTicketState(extraNode),
  };
}

export function encodeTierConfig(cfg: Omit<TierConfigData, 'tierId'>): PlutusDataJson {
  return {
    constructor: 0,
    fields: [{ int: cfg.priceLovelace }, { int: cfg.supply }, { int: cfg.sold }, boolToPlutus(cfg.studentOnly)],
  };
}

export function decodeTierConfig(tierHex: string, data: PlutusDataJson): TierConfigData {
  if (!isConstr(data) || ctor(data) !== 0 || data.fields.length !== 4) {
    throw new Error('Invalid TierConfig PlutusData');
  }
  const [f0, f1, f2, f3] = data.fields;
  if (!('int' in f0) || !('int' in f1) || !('int' in f2)) throw new Error('Malformed TierConfig ints');
  return {
    tierId: hex16ToUuid(tierHex),
    priceLovelace: Number(f0.int),
    supply: Number(f1.int),
    sold: Number(f2.int),
    studentOnly: plutusToBool(f3),
  };
}

export function encodeEventRegistryDatum(reg: EventRegistryData): PlutusDataJson {
  return {
    constructor: 1,
    fields: [
      { bytes: uuidToHex16(reg.eventId) },
      { bytes: reg.sourceGenesisHash.toLowerCase() },
      { bytes: reg.sourceContractAddress.toLowerCase() },
      { bytes: reg.relayVerificationKey.toLowerCase() },
      { bytes: reg.organizerPkh.toLowerCase() },
      { int: reg.maxResaleBps },
      { int: reg.royaltyBps },
      {
        map: reg.tiers.map((t) => ({
          k: { bytes: uuidToHex16(t.tierId) },
          v: encodeTierConfig(t),
        })),
      },
      { list: reg.consumedPermits.map((p) => ({ bytes: p.toLowerCase() })) },
    ],
  };
}

export function decodeEventRegistryDatum(data: PlutusDataJson): EventRegistryData {
  if (!isConstr(data) || ctor(data) !== 1 || data.fields.length !== 9) {
    throw new Error('Expected EventRegistry Constructor 1');
  }
  const [f0, f1, f2, f3, f4, f5, f6, f7, f8] = data.fields;
  if (
    !('bytes' in f0) || !('bytes' in f1) || !('bytes' in f2) || !('bytes' in f3) || !('bytes' in f4) ||
    !('int' in f5) || !('int' in f6) || !('map' in f7) || !('list' in f8)
  ) {
    throw new Error('Malformed EventRegistry field types');
  }
  return {
    eventId: hex16ToUuid(f0.bytes),
    sourceGenesisHash: f1.bytes.toLowerCase(),
    sourceContractAddress: f2.bytes.toLowerCase(),
    relayVerificationKey: f3.bytes.toLowerCase(),
    organizerPkh: f4.bytes.toLowerCase(),
    maxResaleBps: Number(f5.int),
    royaltyBps: Number(f6.int),
    tiers: f7.map.map(({ k, v }) => {
      if (!('bytes' in k)) throw new Error('Expected tier key bytes');
      return decodeTierConfig(k.bytes, v);
    }),
    consumedPermits: f8.list.map((item) => {
      if (!('bytes' in item)) throw new Error('Expected consumed permit bytes');
      return item.bytes.toLowerCase();
    }),
  };
}

export function encodeMintRegistryRedeemer(eventId: string): PlutusDataJson {
  return { constructor: 0, fields: [{ bytes: uuidToHex16(eventId) }] };
}

export function encodeMintTicketRedeemer(input: {
  tierId: string;
  buyerPkh: string;
  permit?: { permitId: string; expiresAtUnixMs: string | number; signature: string };
}): PlutusDataJson {
  const permitOpt: PlutusDataJson = input.permit
    ? {
        constructor: 0, // Some
        fields: [
          {
            constructor: 0,
            fields: [
              { bytes: input.permit.permitId.toLowerCase() },
              { int: Number(input.permit.expiresAtUnixMs) },
              { bytes: input.permit.signature.toLowerCase() },
            ],
          },
        ],
      }
    : { constructor: 1, fields: [] }; // None
  return {
    constructor: 1,
    fields: [{ bytes: uuidToHex16(input.tierId) }, { bytes: input.buyerPkh.toLowerCase() }, permitOpt],
  };
}

export const SPEND_RECORD_MINT_REDEEMER: PlutusDataJson = { constructor: 0, fields: [] };
export function encodeListRedeemer(askPriceLovelace: number): PlutusDataJson {
  return { constructor: 1, fields: [{ int: askPriceLovelace }] };
}
export const SPEND_DELIST_REDEEMER: PlutusDataJson = { constructor: 2, fields: [] };
export function encodeBuyResaleRedeemer(buyerPkh: string): PlutusDataJson {
  return { constructor: 3, fields: [{ bytes: buyerPkh.toLowerCase() }] };
}
export const SPEND_REDEEM_REDEEMER: PlutusDataJson = { constructor: 4, fields: [] };

/** Canonical Plutus `cbor.serialise(OutputReference { transaction_id, output_index })`. */
export function encodeOutputReferencePlutusCbor(txHashHex: string, outputIndex: number): Uint8Array {
  const txBytes = hexToBytes(txHashHex);
  if (txBytes.length !== 32) throw new Error('Expected 32-byte txHash');
  if (!Number.isInteger(outputIndex) || outputIndex < 0 || outputIndex > 65535) {
    throw new Error('Expected outputIndex between 0 and 65535');
  }
  const indexBytes =
    outputIndex <= 23
      ? [outputIndex]
      : outputIndex <= 255
        ? [0x18, outputIndex]
        : [0x19, (outputIndex >> 8) & 0xff, outputIndex & 0xff];
  // Outer Plutus Constr 0 tag = 0xd8 0x79, indefinite-length array 0x9f ... 0xff, 32-byte bstr 0x58 0x20
  return Uint8Array.from([0xd8, 0x79, 0x9f, 0x58, 0x20, ...txBytes, ...indexBytes, 0xff]);
}

export function deriveRegistryBeaconName(blake2b256: (data: Uint8Array) => Uint8Array, eventId: string): string {
  const digest = blake2b256(hexToBytes(uuidToHex16(eventId)));
  return REGISTRY_BEACON_PREFIX + bytesToHex(digest.slice(0, 28));
}

export function deriveTicketAssetNames(
  blake2b256: (data: Uint8Array) => Uint8Array,
  firstInputTxHash: string,
  firstInputOutputIndex: number,
): { suffix: string; refName: string; userName: string } {
  const serializedRef = encodeOutputReferencePlutusCbor(firstInputTxHash, firstInputOutputIndex);
  const suffix = bytesToHex(blake2b256(serializedRef).slice(0, 28));
  return {
    suffix,
    refName: CIP68_REF_PREFIX + suffix,
    userName: CIP68_USER_PREFIX + suffix,
  };
}

/** Lexicographic Cardano ledger UTxO input ordering matching Plutus `self.inputs`. */
export function compareTxInputs(
  a: { txHash: string; outputIndex: number },
  b: { txHash: string; outputIndex: number },
): number {
  const hashCmp = a.txHash.toLowerCase().localeCompare(b.txHash.toLowerCase());
  if (hashCmp !== 0) return hashCmp;
  return a.outputIndex - b.outputIndex;
}

export function computeResalePayouts(askPriceLovelace: number, royaltyBps: number): {
  royaltyLovelace: number;
  sellerProceedsLovelace: number;
} {
  if (!Number.isSafeInteger(askPriceLovelace) || askPriceLovelace < MIN_SCRIPT_LOVELACE_FOR_CHECK) {
    throw new Error('Ask price must be at least 2,000,000 lovelace');
  }
  const raw = Math.floor((askPriceLovelace * royaltyBps) / 10_000);
  const royaltyLovelace = royaltyBps <= 0 ? 0 : raw < MIN_ROYALTY_LOVELACE ? MIN_ROYALTY_LOVELACE : raw;
  const sellerProceedsLovelace = askPriceLovelace - royaltyLovelace;
  if (sellerProceedsLovelace < 1_000_000) {
    throw new Error('Seller proceeds must remain at least 1,000,000 lovelace');
  }
  return { royaltyLovelace, sellerProceedsLovelace };
}
const MIN_SCRIPT_LOVELACE_FOR_CHECK = 2_000_000;

/* ───────── Portable Compact 0.29 SHA-256 Student/Permit Derivations (Browser & Node) ───────── */

function pad32Ascii(label: string): Uint8Array {
  const buf = new Uint8Array(32);
  buf.set(UTF8.encode(label));
  return buf;
}

function uint128LeFromUuid(uuid: string): Uint8Array {
  let n = encodeUuid(uuid, 'UUID');
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) {
    out[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  return out;
}

export function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

export async function sha256WebCrypto(data: Uint8Array): Promise<Uint8Array> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new Uint8Array(data));
  return new Uint8Array(digest);
}

export async function deriveStudentCommitmentHex(secret: Uint8Array): Promise<string> {
  if (secret.length !== 32) throw new Error('Expected 32-byte student secret');
  const preimage = concatBytes([pad32Ascii('portkey:student:v1'), secret]);
  return bytesToHex(await sha256WebCrypto(preimage));
}

export async function deriveEventNullifierHex(
  contractAddressHex: string,
  eventIdUuid: string,
  secret: Uint8Array,
): Promise<string> {
  const addr = hexToBytes(contractAddressHex);
  if (addr.length !== 32 || secret.length !== 32) throw new Error('Expected 32-byte contract address and secret');
  const preimage = concatBytes([
    pad32Ascii('portkey:nullifier:v1'),
    addr,
    uint128LeFromUuid(eventIdUuid),
    secret,
  ]);
  return bytesToHex(await sha256WebCrypto(preimage));
}

export async function derivePurchasePermitIdHex(input: {
  contractAddressHex: string;
  eventId: string;
  tierId: string;
  buyerPaymentKeyHash: string;
  nullifierHex: string;
}): Promise<string> {
  const addr = hexToBytes(input.contractAddressHex);
  const buyer = hexToBytes(input.buyerPaymentKeyHash);
  const nullifier = hexToBytes(input.nullifierHex);
  if (addr.length !== 32 || buyer.length !== 28 || nullifier.length !== 32) {
    throw new Error('Invalid contract address, buyer PKH, or nullifier byte length');
  }
  const preimage = concatBytes([
    pad32Ascii('portkey:purchase-permit:v1'),
    addr,
    uint128LeFromUuid(input.eventId),
    uint128LeFromUuid(input.tierId),
    buyer,
    nullifier,
  ]);
  return bytesToHex(await sha256WebCrypto(preimage));
}
