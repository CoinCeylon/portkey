/** Durable local reservation awaiting authoritative Cardano redemption. */
export interface GateCheckInInfo {
  state: 'pending_redemption';
  checkInId: string;
  eventId: string;
  tierId: string;
  gate: string | null;
  createdAtUnixMs: number;
}

export interface GateCheckInConflict {
  state: 'reservation_exists';
  /** Available within the scanner's authorized event and gate. */
  reservation?: GateCheckInInfo;
}
