import type { PurchasePermitV1 } from './purchase-permit.ts';

export const DEFAULT_STUDENT_COMPANION_URL = 'http://127.0.0.1:16301';
export const COMPANION_GRANT_MS = 60 * 60_000;
export const COMPANION_APPROVAL_MS = 60_000;

export type CompanionApproval = {
  instanceId: string;
  challenge: string;
};

export type CompanionGrant = CompanionApproval & { validForMs: number };

export type StudentCompanionErrorCode =
  | 'UNAUTHORIZED_COMPANION'
  | 'APPROVAL_BUSY'
  | 'APPROVAL_UNAVAILABLE'
  | 'APPROVAL_DECLINED'
  | 'FORBIDDEN_ORIGIN'
  | 'INVALID_REQUEST'
  | 'CREDENTIAL_NOT_REGISTERED'
  | 'EVENT_ALREADY_CLAIMED'
  | 'TIER_NOT_ELIGIBLE'
  | 'DEPLOYMENT_MISMATCH'
  | 'PERMIT_SUBMISSION_UNCERTAIN'
  | 'PROOF_SERVER_UNAVAILABLE'
  | 'MIDNIGHT_UNAVAILABLE';

export type StudentCompanionHealthResponse = {
  status: 'ok';
  service: 'portkey-student-companion';
  version: 1;
  originAllowed: boolean;
  configured: boolean;
  proofServerUrl: string;
  /** Ephemeral process ID. Present only when local interactive approval is available. */
  approvalInstanceId?: string;
};

export type StudentPermitLocateRequest = {
  sourceNetwork: string;
  sourceGenesisHash: string;
  sourceContractAddress: string;
  permitId: string;
};

export type StudentPermitLocateResponse =
  | {
      state: 'finalized';
      permit: PurchasePermitV1;
      finalizedBlock: { height: number; hash: string };
    }
  | {
      state: 'not_found';
      finalizedBlock: { height: number; hash: string };
    };

export type StudentPermitClaimRequest = {
  studentSecretHex: string;
  sourceNetwork: string;
  sourceGenesisHash: string;
  sourceContractAddress: string;
  eventId: string;
  tierId: string;
  buyerPaymentKeyHash: string;
};

export type StudentPermitClaimResponse = {
  state: 'finalized';
  permitId: string;
  permit: PurchasePermitV1;
  finalizedBlock: { height: number; hash: string };
  recovered: boolean;
  txId?: string;
};

export type StudentCompanionErrorResponse = {
  error: {
    code: StudentCompanionErrorCode;
    message: string;
  };
};
