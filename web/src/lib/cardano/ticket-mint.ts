import type { MeshTxBuilder } from "@meshsdk/core";
import type { PlutusDataJson } from "../../../../packages/sdk/cardano/datum.ts";

export function addTicketMint(
  builder: MeshTxBuilder, policyId: string, scriptCbor: string,
  names: { refName: string; userName: string }, redeemer: PlutusDataJson,
) {
  // Mesh queues the current mint when the next one starts. Each entry must already have its witness.
  for (const name of [names.refName, names.userName]) {
    builder.mintPlutusScriptV3()
      .mint("1", policyId, name)
      .mintingScript(scriptCbor)
      .mintRedeemerValue(redeemer, "JSON");
  }
  return builder;
}
