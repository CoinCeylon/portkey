import { encodeEventId, encodeTierId } from '../../../contracts/midnight/src/credential-witnesses.ts';
import { withLocalWallet } from '../../../contracts/midnight/src/local-network.ts';
import { createPortkeyIssuer } from '../../../contracts/midnight/src/portkey.ts';

async function main() {
  const [eventUuid, tierUuid, ...extra] = process.argv.slice(2);
  const issuerHex = process.env.PORTKEY_MIDNIGHT_ISSUER_SECRET_HEX;
  if (!eventUuid || !tierUuid || extra.length || !issuerHex || !/^[a-f0-9]{64}$/i.test(issuerHex)) {
    throw new Error('Expected event and tier UUIDs and a configured issuer secret');
  }
  const eventId = encodeEventId(eventUuid);
  const tierId = encodeTierId(tierUuid);
  await withLocalWallet(async (wallet, config) => {
    const issuer = createPortkeyIssuer(wallet, config, Buffer.from(issuerHex, 'hex'));
    try {
      const deployment = await issuer.deploy();
      const event = await issuer.registerEvent(deployment.contractAddress, eventId);
      const tier = await issuer.registerTier(deployment.contractAddress, eventId, tierId, true);
      console.log(JSON.stringify({
        contractAddress: deployment.contractAddress, eventId: eventUuid, tierId: tierUuid,
        deployment: { txId: deployment.txId, blockHeight: deployment.blockHeight, blockHash: deployment.blockHash },
        event: { txId: event.txId, blockHeight: event.blockHeight, blockHash: event.blockHash },
        tier: { txId: tier.txId, blockHeight: tier.blockHeight, blockHash: tier.blockHash },
      }));
    } finally {
      await issuer.dispose();
    }
  });
}

main().catch(() => {
  console.error('Local provisioning failed. Check the issuer configuration, event and tier UUIDs, wallet and service endpoints.');
  process.exitCode = 1;
});
