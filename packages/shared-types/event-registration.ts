export type RegistrationPhase = 'requested' | 'midnight_event' | 'midnight_tiers' | 'midnight_finality'
  | 'cardano_registry' | 'cardano_finality' | 'confirmed' | 'conflict';

export type EventRegistrationProgress = {
  eventId: string;
  phase: RegistrationPhase;
  needsMidnight: boolean;
  issue: 'unavailable' | 'relayer_busy' | 'uncertain' | 'conflict' | null;
  txHash: string | null;
};
