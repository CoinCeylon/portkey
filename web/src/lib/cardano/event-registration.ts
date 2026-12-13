import type { CardanoPublicConfig } from "../../../../packages/shared-types/cardano.ts";
import type { RegistrationPhase } from "../../../../packages/shared-types/event-registration.ts";
import type { CardanoWalletChallenge } from "../../../../packages/shared-types/wallet-signature.ts";
import { CARDANO_PREPROD_GENESIS_HASH } from "../../../../packages/sdk/cardano/blueprint.ts";
import { registerEventApi, requestRegistrationChallengeApi } from "../api.ts";
import { organizerAddress, signCip30Data, type ConnectedCardanoWallet } from "./wallet.ts";

export const registrationLabels: Record<RegistrationPhase, string> = {
  requested: "Registration requested",
  midnight_event: "Registering event on Midnight",
  midnight_tiers: "Registering ticket tiers",
  midnight_finality: "Confirming Midnight registration",
  cardano_registry: "Registering on Cardano",
  cardano_finality: "Confirming Cardano registry",
  confirmed: "Event registered successfully",
  conflict: "Registration conflict",
};

export function verifyRegistrationChallenge(challenge: CardanoWalletChallenge, addressHex: string, eventId: string,
  policyId: string, now = Date.now()) {
  const invalid = new Error("The registration request changed or expired. Reopen the event before signing.");
  if (!challenge || challenge.addressHex !== addressHex || !/^[a-f0-9]{64}$/.test(challenge.challengeId) ||
      !Number.isSafeInteger(challenge.expiresAtUnixMs) || challenge.expiresAtUnixMs <= now ||
      !/^(?:[a-f0-9]{2}){1,4096}$/.test(challenge.payloadHex)) throw invalid;
  try {
    const bytes = Uint8Array.from(challenge.payloadHex.match(/../g)!, byte => parseInt(byte, 16));
    const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (data.domain !== "portkey:wallet-challenge" || data.version !== 1 || data.purpose !== "organizer-event-registration" ||
        data.nonce !== challenge.challengeId || data.expiresAtUnixMs !== challenge.expiresAtUnixMs ||
        data.addressHex !== addressHex || data.paymentKeyHash !== addressHex.slice(2, 58) ||
        data.destinationGenesisHash !== CARDANO_PREPROD_GENESIS_HASH || data.context.eventId !== eventId ||
        data.context.policyId !== policyId || !/^[a-f0-9]{64}$/.test(data.context.settingsHash)) throw invalid;
  } catch { throw invalid; }
}

export async function requestRegistration(eventId: string, wallet: ConnectedCardanoWallet | null, config: CardanoPublicConfig | null) {
  if (!wallet || !config?.enabled || config.network !== "preprod" || config.networkId !== 0 ||
      !config.policyId || config.destinationGenesisHash !== CARDANO_PREPROD_GENESIS_HASH) {
    throw new Error("Connect a Cardano Preprod wallet to register this event.");
  }
  const address = await organizerAddress(wallet);
  const challenge = await requestRegistrationChallengeApi(eventId, address);
  verifyRegistrationChallenge(challenge, address, eventId, config.policyId);
  const proof = await signCip30Data(wallet.id, address, challenge.payloadHex);
  await organizerAddress(wallet);
  return registerEventApi(eventId, { challengeId: challenge.challengeId, signature: proof.signature, key: proof.key });
}
