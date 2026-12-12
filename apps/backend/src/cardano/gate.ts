// Copyright 2026 CoinCeylon / Portkey Contributors
// SPDX-License-Identifier: Apache-2.0

import { ed25519 } from '@noble/curves/ed25519.js';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { ApiError } from '../http.ts';
import type { createStaff } from '../staff.ts';
import { verifyCardanoWalletSignature } from '../wallet-signature.ts';
import { buildExplorerTxUrl } from './config.ts';
import { findTicketRefByAssetId, type CardanoChainClient } from './queries.ts';
import type { BlockfrostLikeProvider, RelayerWalletHandle, SerialTaskQueue } from './relayer.ts';
import { redeemTicketOnPreprod } from './tx-builders.ts';
import type { GateDelegationV1, GateScanRecord } from '../../../../packages/shared-types/cardano.ts';

const MAX_QR_AGE_MS = 30_000;
const UTF8 = new TextEncoder();

export const gateScanInput = z.strictObject({
  v: z.literal(1),
  assetId: z.string().length(56).regex(/^[0-9a-f]+$/i),
  eventId: z.string().uuid(),
  ts: z.number().int().positive(),
  sig: z.string().length(128).regex(/^[0-9a-f]+$/i),
  delegation: z.strictObject({
    domain: z.literal('portkey:gate-session:v1'),
    assetId: z.string().length(56).regex(/^[0-9a-f]+$/i),
    eventId: z.string().uuid(),
    gatePubKey: z.string().length(64).regex(/^[0-9a-f]+$/i),
    validUntil: z.number().int().positive(),
    walletAddressHex: z.string().regex(/^(?:[0-9a-f]{58}|[0-9a-f]{114})$/i),
    signature: z.string().max(10_240).regex(/^(?:[0-9a-f]{2})+$/i),
    key: z.string().max(1_024).regex(/^(?:[0-9a-f]{2})+$/i),
  }),
  gate: z.string().trim().min(1).max(60).optional(),
  tierId: z.string().uuid().optional(),
});

export type GateScanPayload = z.infer<typeof gateScanInput>;

export interface GateCardanoRuntime {
  explorerBaseUrl: string;
  policyId: string | null;
  scriptAddress: string | null;
  scriptCbor: string | null;
  client: CardanoChainClient | null;
  provider: BlockfrostLikeProvider | null;
  relayer: RelayerWalletHandle | null;
  queue: SerialTaskQueue;
  redeemTicket?: (assetId: string) => Promise<{ txHash: string }>;
}

export function encodeGateDelegationPayload(
  delegation: Pick<GateDelegationV1, 'domain' | 'assetId' | 'eventId' | 'gatePubKey' | 'validUntil' | 'walletAddressHex'>,
): Uint8Array {
  return UTF8.encode(
    JSON.stringify({
      domain: delegation.domain,
      assetId: delegation.assetId.toLowerCase(),
      eventId: delegation.eventId.toLowerCase(),
      gatePubKey: delegation.gatePubKey.toLowerCase(),
      validUntil: delegation.validUntil,
      walletAddressHex: delegation.walletAddressHex.toLowerCase(),
    }),
  );
}

type GateRow = {
  asset_id: string;
  event_id: string;
  tier_id: string | null;
  gate: string | null;
  holder_pkh: string;
  checked_in_at: number;
  redeem_state: 'queued' | 'submitted' | 'confirmed' | 'failed';
  redeem_tx_hash: string | null;
  redeem_error: string | null;
};

function serializeScanRow(row: GateRow, explorerBaseUrl: string): GateScanRecord {
  return {
    assetId: row.asset_id,
    eventId: row.event_id,
    tierId: row.tier_id,
    gate: row.gate,
    holderPkh: row.holder_pkh,
    checkedInAt: row.checked_in_at,
    redeemState: row.redeem_state,
    redeemTxHash: row.redeem_tx_hash,
    explorerUrl: row.redeem_tx_hash ? buildExplorerTxUrl(explorerBaseUrl, row.redeem_tx_hash) : null,
  };
}

export function createGateService(
  db: DatabaseSync,
  staff: ReturnType<typeof createStaff>,
  runtime: GateCardanoRuntime,
  now: () => number,
) {
  const selectByAsset = db.prepare('SELECT * FROM cardano_gate_redemptions WHERE asset_id = ?');
  const selectByEvent = db.prepare('SELECT * FROM cardano_gate_redemptions WHERE event_id = ? ORDER BY checked_in_at DESC LIMIT 50');
  const insertScan = db.prepare(`
    INSERT INTO cardano_gate_redemptions (asset_id, event_id, tier_id, gate, holder_pkh, checked_in_at, redeem_state, redeem_tx_hash, redeem_error)
    VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)
  `);
  const updateSubmitted = db.prepare(`
    UPDATE cardano_gate_redemptions SET redeem_state = 'submitted', redeem_tx_hash = ?, redeem_error = NULL WHERE asset_id = ?
  `);
  const updateConfirmed = db.prepare(`
    UPDATE cardano_gate_redemptions SET redeem_state = 'confirmed' WHERE asset_id = ?
  `);
  const updateFailed = db.prepare(`
    UPDATE cardano_gate_redemptions SET redeem_state = 'failed', redeem_error = ? WHERE asset_id = ?
  `);

  function scheduleRedeem(assetId: string) {
    const runRedeem =
      runtime.redeemTicket ??
      (runtime.provider && runtime.client && runtime.relayer && runtime.scriptCbor && runtime.policyId && runtime.scriptAddress
        ? (id: string) =>
            redeemTicketOnPreprod({
              provider: runtime.provider!,
              client: runtime.client!,
              relayer: runtime.relayer!,
              scriptCbor: runtime.scriptCbor!,
              policyId: runtime.policyId!,
              scriptAddress: runtime.scriptAddress!,
              assetId: id,
            })
        : null);
    if (!runRedeem) return;

    void runtime.queue
      .enqueue(async () => {
        const { txHash } = await runRedeem(assetId);
        updateSubmitted.run(txHash, assetId);
      })
      .catch((error: unknown) => {
        const msg = error instanceof Error ? error.message.slice(0, 180) : 'Redeem tx submission failed';
        updateFailed.run(msg, assetId);
      });
  }

  async function scanTicket(userId: string, input: GateScanPayload) {
    const eventId = input.eventId.toLowerCase();
    const assetId = input.assetId.toLowerCase();
    const authInfo = staff.scannerEvent(userId, eventId, input.gate);
    const gateLabel = input.gate ?? authInfo.gate ?? 'Main gate';

    if (input.delegation.assetId.toLowerCase() !== assetId || input.delegation.eventId.toLowerCase() !== eventId) {
      throw new ApiError(400, 'DELEGATION_SCOPE_MISMATCH', 'QR delegation does not match this ticket or event');
    }

    const currentMs = now();
    if (Math.abs(currentMs - input.ts) > MAX_QR_AGE_MS) {
      return {
        verdict: 'expired' as const,
        code: 'QR_EXPIRED',
        message: 'QR expired. Ask attendee to show live screen.',
      };
    }

    if (currentMs > input.delegation.validUntil) {
      return {
        verdict: 'expired' as const,
        code: 'DELEGATION_EXPIRED',
        message: 'Gate session expired. Ask attendee to reactivate QR.',
      };
    }

    const verifiedWallet = verifyCardanoWalletSignature({
      addressHex: input.delegation.walletAddressHex.toLowerCase(),
      expectedPayload: encodeGateDelegationPayload(input.delegation),
      signature: input.delegation.signature,
      key: input.delegation.key,
    });
    if (!verifiedWallet) {
      return {
        verdict: 'invalid' as const,
        code: 'INVALID_CIP8_DELEGATION',
        message: 'Wallet delegation signature is invalid.',
      };
    }

    const qrMessage = UTF8.encode(`${assetId}|${input.ts}`);
    const sigOk = ed25519.verify(
      Buffer.from(input.sig, 'hex'),
      qrMessage,
      Buffer.from(input.delegation.gatePubKey, 'hex'),
      { zip215: false },
    );
    if (!sigOk) {
      return {
        verdict: 'invalid' as const,
        code: 'INVALID_QR_SIGNATURE',
        message: 'Rotating QR signature could not be verified.',
      };
    }

    const existing = selectByAsset.get(assetId) as GateRow | undefined;
    if (existing) {
      return {
        verdict: 'used' as const,
        code: 'ALREADY_USED',
        message: 'Ticket has already been scanned.',
        scan: serializeScanRow(existing, runtime.explorerBaseUrl),
      };
    }

    let resolvedTierId: string | null = input.tierId?.toLowerCase() ?? null;
    if (runtime.client && runtime.policyId && runtime.scriptAddress) {
      const ref = await findTicketRefByAssetId(runtime.client, runtime.policyId, runtime.scriptAddress, assetId);
      if (!ref) {
        return {
          verdict: 'invalid' as const,
          code: 'TICKET_NOT_FOUND_ON_CHAIN',
          message: 'Ticket UTxO was not found on Cardano Preprod.',
        };
      }
      if (ref.ticket.extra.eventId !== eventId) {
        return {
          verdict: 'invalid' as const,
          code: 'WRONG_EVENT_TICKET',
          message: 'Ticket belongs to a different event.',
        };
      }
      if (ref.ticket.extra.status === 'redeemed') {
        return {
          verdict: 'used' as const,
          code: 'ALREADY_REDEEMED_ON_CHAIN',
          message: 'Ticket is already redeemed on Cardano Preprod.',
        };
      }
      if (ref.ticket.extra.status === 'listed') {
        return {
          verdict: 'invalid' as const,
          code: 'TICKET_LISTED_FOR_RESALE',
          message: 'Ticket is currently locked in resale escrow. Delist before entry.',
        };
      }
      if (ref.ticket.extra.authorizedHolderPkh !== verifiedWallet.paymentKeyHash) {
        return {
          verdict: 'invalid' as const,
          code: 'HOLDER_MISMATCH',
          message: 'Wallet is not the authorized ticket holder.',
        };
      }
      resolvedTierId = ref.ticket.extra.tierId;
    }

    const canRedeemOnChain = Boolean(
      runtime.redeemTicket || (runtime.provider && runtime.client && runtime.relayer && runtime.scriptCbor && runtime.policyId && runtime.scriptAddress),
    );
    try {
      insertScan.run(
        assetId,
        eventId,
        resolvedTierId,
        gateLabel,
        verifiedWallet.paymentKeyHash,
        currentMs,
        canRedeemOnChain ? 'queued' : 'submitted',
      );
    } catch {
      const raced = selectByAsset.get(assetId) as GateRow | undefined;
      if (raced) {
        return {
          verdict: 'used' as const,
          code: 'ALREADY_USED',
          message: 'Ticket has already been scanned.',
          scan: serializeScanRow(raced, runtime.explorerBaseUrl),
        };
      }
      throw new ApiError(500, 'SCAN_RECORD_FAILED', 'Could not lock ticket redemption');
    }

    if (canRedeemOnChain) {
      scheduleRedeem(assetId);
    }

    const inserted = selectByAsset.get(assetId) as GateRow;
    return {
      verdict: 'valid' as const,
      code: 'VALID',
      message: 'Valid ticket. Entry granted.',
      scan: serializeScanRow(inserted, runtime.explorerBaseUrl),
    };
  }

  async function listScans(userId: string, eventId: string): Promise<GateScanRecord[]> {
    staff.scannerEvent(userId, eventId);
    const rows = selectByEvent.all(eventId.toLowerCase()) as GateRow[];
    if (runtime.client) {
      await Promise.all(
        rows
          .filter((r) => r.redeem_state === 'submitted' && r.redeem_tx_hash)
          .map(async (r) => {
            try {
              const info = await runtime.client!.fetchTxInfo(r.redeem_tx_hash!);
              if (info.confirmed) {
                updateConfirmed.run(r.asset_id);
                r.redeem_state = 'confirmed';
              }
            } catch {
              /* tx may still be propagating */
            }
          }),
      );
    }
    return rows.map((r) => serializeScanRow(r, runtime.explorerBaseUrl));
  }

  return { scanTicket, listScans };
}
