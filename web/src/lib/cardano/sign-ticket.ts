import type { BrowserWallet, UTxO } from "@meshsdk/core";
import { ed25519 } from "@noble/curves/ed25519.js";
import { blake2b } from "@noble/hashes/blake2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { extractPkhFromAddressHex } from "./wallet.ts";

type WalletInputs = {
  wallet: Pick<BrowserWallet, "signTx">;
  pkh: string;
  utxos: UTxO[];
  collateral: UTxO;
};

const ref = (input: UTxO["input"]) => `${input.txHash}#${input.outputIndex}`;

// Ticket transactions spend one Plutus input alongside wallet inputs. Ask CIP-30
// for wallet witnesses only, then check completeness before recording a pending tx.
export async function signTicketTransaction(
  unsignedTx: string,
  { wallet, pkh, utxos, collateral }: WalletInputs,
  scriptInput: UTxO["input"],
) {
  const { cst } = await import("@meshsdk/core");
  const unsigned = cst.Transaction.fromCbor(cst.HexBlob(unsignedTx));
  const body = unsigned.body();
  const txHash = unsigned.getId();
  const inputs = body.inputs().values().map(input => `${input.transactionId()}#${input.index()}`);
  const scriptIndex = inputs.indexOf(ref(scriptInput));
  const spend = unsigned.witnessSet().redeemers()?.values().filter(r => r.tag() === 0);
  const reserved = body.collateral()?.values();
  const required = body.toCore().requiredExtraSignatures;
  if (scriptIndex < 0 || spend?.length !== 1 || Number(spend[0].index()) !== scriptIndex ||
      reserved?.length !== 1 || `${reserved[0].transactionId()}#${reserved[0].index()}` !== ref(collateral.input) ||
      inputs.includes(ref(collateral.input)) || required?.length !== 1 || required[0] !== pkh) {
    throw new Error("The ticket transaction has unexpected inputs or signers. Reopen checkout.");
  }

  // A multi-address wallet can use different keys for change, funding and collateral.
  const needed = new Set([pkh]);
  const addPaymentKey = (utxo: UTxO) => {
    const key = extractPkhFromAddressHex(cst.Address.fromBech32(utxo.output.address).toBytes());
    if (!key) throw new Error("A ticket input needs a Preprod payment address.");
    needed.add(key);
  };
  addPaymentKey(collateral);
  const available = new Map(utxos.map(u => [ref(u.input), u]));
  for (const input of inputs) {
    if (input === ref(scriptInput)) continue;
    const funding = available.get(input);
    if (!funding) throw new Error("A ticket input is missing from the connected wallet. Reconnect and try again.");
    addPaymentKey(funding);
  }

  const signedTx = await wallet.signTx(unsignedTx, true);
  const signed = cst.Transaction.fromCbor(cst.HexBlob(signedTx));
  if (!signed.isValid() || signed.getId() !== txHash) throw new Error("The wallet changed the transaction body.");
  for (const witness of signed.witnessSet().vkeys()?.values() ?? []) {
    const key = hexToBytes(witness.vkey());
    if (!ed25519.verify(hexToBytes(witness.signature()), hexToBytes(txHash), key, { zip215: false })) {
      throw new Error("The wallet returned an invalid ticket signature.");
    }
    needed.delete(bytesToHex(blake2b(key, { dkLen: 28 })));
  }
  if (needed.size) {
    throw new Error("The wallet didn’t sign all required payment inputs. Reconnect the same Preprod account and try again.");
  }
  return { signedTx, txHash };
}
