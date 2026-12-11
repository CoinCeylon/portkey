import { encodeEventId } from '../../../contracts/midnight/src/credential-witnesses.ts';
import { withLocalWallet } from '../../../contracts/midnight/src/local-network.ts';
import { createPortkeyIssuer } from '../../../contracts/midnight/src/portkey.ts';

async function main() {
  const [eventUuid, ...extra] = process.argv.slice(2);
  const issuerHex = process.env.PORTKEY_MIDNIGHT_ISSUER_SECRET_HEX;
  if (!eventUuid || extra.length || !issuerHex || !/^[a-f0-9]{64}$/i.test(issuerHex)) {
    throw new Error('Expected an event UUID and configured issuer secret');
  }
  const eventId = encodeEventId(eventUuid);
  await withLocalWallet(async (wallet, config) => {
    const issuer = createPortkeyIssuer(wallet, config, Buffer.from(issuerHex, 'hex'));
    try {
      const deployment = await issuer.deploy();
      const event = await issuer.registerEvent(deployment.contractAddress, eventId);
      console.log(JSON.stringify({
        contractAddress: deployment.contractAddress, eventId: eventUuid,
        deployment: { txId: deployment.txId, blockHeight: deployment.blockHeight, blockHash: deployment.blockHash },
        event: { txId: event.txId, blockHeight: event.blockHeight, blockHash: event.blockHash },
      }));
    } finally {
      await issuer.dispose();
    }
  });
}

main().catch(() => {
  console.error('Local provisioning failed. Check the issuer configuration, event UUID, wallet and service endpoints.');
  process.exitCode = 1;
});
