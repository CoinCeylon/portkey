import type { EventRegistryData } from "../../../../packages/shared-types/cardano.ts";
import type { ChainRegistrationStatus, PurchaseReadiness, StudentCredentialStatus } from "../api.ts";

const hash32 = /^[0-9a-f]{64}$/;

export function confirmedStudentCredential(credential: StudentCredentialStatus | null): credential is StudentCredentialStatus & { deployment: string } {
  return credential?.state === "confirmed" && typeof credential.deployment === "string" &&
    /^[^:]+:[0-9a-f]{64}:[0-9a-f]{64}$/.test(credential.deployment) &&
    typeof credential.confirmedBlockHash === "string" && hash32.test(credential.confirmedBlockHash) &&
    typeof credential.confirmedBlockHeight === "number" && Number.isSafeInteger(credential.confirmedBlockHeight) &&
    credential.confirmedBlockHeight >= 0;
}

export function studentIssuancePending(credential: StudentCredentialStatus | null) {
  return credential?.state === "pending_registration" || credential?.state === "submitted";
}

export async function waitForStudentCredential(
  initial: StudentCredentialStatus,
  read: () => Promise<StudentCredentialStatus | null>,
  wait: () => Promise<void> = () => new Promise((resolve) => setTimeout(resolve, 2_000)),
  attempts = 10,
): Promise<StudentCredentialStatus | null> {
  let status: StudentCredentialStatus | null = initial;
  for (let i = 0; i < attempts && studentIssuancePending(status); i++) {
    await wait();
    status = await read();
  }
  return status;
}

export function requireStudentPurchaseSource(input: {
  eventId: string;
  tierId: string;
  readiness: PurchaseReadiness;
  registration: ChainRegistrationStatus | null;
  credential: StudentCredentialStatus | null;
  registry: EventRegistryData;
}) {
  const { eventId, tierId, readiness, registration, credential, registry } = input;
  if (!confirmedStudentCredential(credential)) throw new Error("Wait for your Midnight student credential to be confirmed.");
  if (readiness.eventId !== eventId || readiness.tierId !== tierId || !readiness.studentOnly ||
      readiness.registrationState !== "registered" || !readiness.purchaseReady) {
    throw new Error(`This student tier is not ready for purchase${readiness.reason ? ` (${readiness.reason})` : ""}.`);
  }
  const source = registration?.source;
  if (registration?.eventId !== eventId || registration.state !== "registered" || !registration.finalizedBlock || !source ||
      registry.eventId !== eventId || !registry.tiers.some((tier) => tier.tierId === tierId && tier.studentOnly) ||
      source.sourceGenesisHash !== registry.sourceGenesisHash ||
      source.sourceContractAddress !== registry.sourceContractAddress ||
      credential.deployment !== `${source.sourceNetwork}:${source.sourceGenesisHash}:${source.sourceContractAddress}`) {
    throw new Error("Your student credential and the event registry must use the same finalized Midnight deployment.");
  }
  return { source, deployment: credential.deployment };
}

export function publicStudentValue(value: string, field: "commitment" | "permit ID") {
  const normalized = value.trim();
  if (!hash32.test(normalized)) throw new Error(`Enter the CLI's public ${field} as 64 lowercase hex characters.`);
  return normalized;
}
