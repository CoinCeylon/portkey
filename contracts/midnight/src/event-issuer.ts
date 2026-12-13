import { encodeEventId, encodeTierId } from './credential-witnesses.ts';
import { hash32 } from './finality.ts';
import { localNodeRpc, openLocalWallet } from './local-network.ts';
import { createPortkeyIssuer, readConfirmedPortkey } from './portkey.ts';

export async function openEventIssuer(source: {
  sourceNetwork: 'undeployed1'; sourceGenesisHash: string; sourceContractAddress: string;
}, secret: Uint8Array) {
  const { wallet, config } = await openLocalWallet();
  const issuer = createPortkeyIssuer(wallet, config, secret);
  const address = source.sourceContractAddress;
  async function close() {
    try { await issuer.dispose(); } finally { await wallet.stop(); }
  }
  async function read() {
    const result = await readConfirmedPortkey(config.node, issuer.indexer, address);
    if (result.ledger.permitProtocolVersion !== 1n || !issuer.authorizes(result.ledger.issuerCommitment)) {
      throw new Error('Configured event issuer or permit contract does not match');
    }
    return result;
  }
  try {
    const [genesis, chain] = await Promise.all([
      localNodeRpc(config.node, 'chain_getBlockHash', [0]).then(hash32),
      localNodeRpc(config.node, 'system_chain'),
    ]);
    if (genesis !== source.sourceGenesisHash || chain !== source.sourceNetwork) throw new Error('Unexpected Midnight source');
    await read();
    return {
      close,
      async inspect(event: string, tierIds: readonly string[]) {
        const { ledger, block } = await read();
        const eventId = encodeEventId(event);
        const tiers = new Map<string, boolean>();
        for (const id of tierIds) {
          const key = { eventId, tierId: encodeTierId(id) };
          if (ledger.ticketTiers.member(key)) tiers.set(id, ledger.ticketTiers.lookup(key));
        }
        return { block, eventRegistered: ledger.events.member(eventId), tiers };
      },
      submit(event: string, tier?: { id: string; studentOnly: boolean }, onSubmitted?: (txId: string) => void) {
        const eventId = encodeEventId(event);
        return tier ? issuer.submitTier(address, eventId, encodeTierId(tier.id), tier.studentOnly, onSubmitted) :
          issuer.submitEvent(address, eventId, onSubmitted);
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
