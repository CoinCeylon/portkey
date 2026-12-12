// Copyright 2026 CoinCeylon / Portkey Contributors
// SPDX-License-Identifier: Apache-2.0

import type { DatabaseSync } from 'node:sqlite';
import type { createStaff } from '../staff.ts';
import type { GateScanRecord } from '../../../../packages/shared-types/cardano.ts';
import { buildExplorerTxUrl } from './config.ts';

type GateRow = {
  asset_id: string;
  event_id: string;
  tier_id: string | null;
  gate: string | null;
  holder_pkh: string;
  checked_in_at: number;
  redeem_state: GateScanRecord['redeemState'];
  redeem_tx_hash: string | null;
};

/** Historical legacy records for audit only. Admission uses the event-scoped check-in service. */
export function createLegacyGateHistory(db: DatabaseSync, staff: ReturnType<typeof createStaff>, explorerBaseUrl: string) {
  const byEvent = db.prepare(`
    SELECT asset_id, event_id, tier_id, gate, holder_pkh, checked_in_at, redeem_state, redeem_tx_hash
    FROM cardano_gate_redemptions WHERE event_id = ? AND (? IS NULL OR gate = ?)
    ORDER BY checked_in_at DESC LIMIT 50
  `);

  return (userId: string, eventId: string): GateScanRecord[] => {
    const { gate } = staff.scannerEvent(userId, eventId);
    return (byEvent.all(eventId, gate, gate) as GateRow[]).map((row) => ({
      assetId: row.asset_id,
      eventId: row.event_id,
      tierId: row.tier_id,
      gate: row.gate,
      holderPkh: row.holder_pkh,
      checkedInAt: row.checked_in_at,
      redeemState: row.redeem_state,
      redeemTxHash: row.redeem_tx_hash,
      explorerUrl: row.redeem_tx_hash ? buildExplorerTxUrl(explorerBaseUrl, row.redeem_tx_hash) : null,
    }));
  };
}
