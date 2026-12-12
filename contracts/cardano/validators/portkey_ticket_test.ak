// Copyright 2026 CoinCeylon / Portkey Contributors
// SPDX-License-Identifier: Apache-2.0

use aiken/crypto.{VerificationKeyHash}
use aiken/interval
use aiken/primitive/bytearray
use cardano/address.{Address, Script, VerificationKey}
use cardano/assets.{PolicyId, add, from_lovelace}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use portkey_ticket.{
  Active, BuyResale, Delist, EventRegistry, List, Listed, MintRegistry,
  MintTicket, PermitProof, RecordMint, Redeem, Redeemed, ScriptDatum,
  TicketRef, TicketState, TierConfig, build_purchase_message, compute_royalty,
  ref_prefix, registry_beacon_name, ticket_suffix, user_prefix, validate_mint,
  validate_spend,
}

// Golden vector constants from tests/purchase-permit-v1.fixture.json
// and tests/purchase-authorization-v1.fixture.json
const golden_source_genesis: ByteArray =
  #"707172737475767778797a7b7c7d7e7f808182838485868788898a8b8c8d8e8f"

const golden_source_contract: ByteArray =
  #"101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f"

const golden_event_id: ByteArray = #"481f1b08f6644507bba535a107a7c6bf"

const golden_student_tier_id: ByteArray = #"60a8418be10c401ea83413fc6b77e527"

const golden_general_tier_id: ByteArray = #"a1b2c3d4e5f640008000000000000001"

const golden_buyer_pkh: VerificationKeyHash =
  #"303132333435363738393a3b3c3d3e3f404142434445464748494a4b"

const golden_buyer2_pkh: VerificationKeyHash =
  #"22222222222222222222222222222222222222222222222222222222"

const golden_organizer_pkh: VerificationKeyHash =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const golden_relayer_pkh: VerificationKeyHash =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const golden_dest_genesis: ByteArray =
  #"909192939495969798999a9b9c9d9e9fa0a1a2a3a4a5a6a7a8a9aaabacadaeaf"

const golden_policy_id: PolicyId =
  #"b0b1b2b3b4b5b6b7b8b9babbbcbdbebfc0c1c2c3c4c5c6c7c8c9cacb"

const golden_permit_id: ByteArray =
  #"0caae3833a8d2439e0506b767fbc2a0947e024d16f8e9b586da442774f0d6187"

const golden_expires_ms: Int = 1800000000000

const golden_relay_vk: ByteArray =
  #"7c6a8c31644689c63e188e15374ea84527b8b3fa0733b8a264fad01eac49fcea"

const golden_signature: ByteArray =
  #"4650a936c7e8f864852e22636559978b2712408dcfe2968d03326cb844b30cdf8c81fc94920ae64da2bd43616adf80d046beb07eb4e89581776df033c7988a0f"

const expected_signing_message: ByteArray =
  #"706f72746b65793a63617264616e6f2d70757263686173653a7631000000000001707172737475767778797a7b7c7d7e7f808182838485868788898a8b8c8d8e8f101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f0caae3833a8d2439e0506b767fbc2a0947e024d16f8e9b586da442774f0d6187481f1b08f6644507bba535a107a7c6bf60a8418be10c401ea83413fc6b77e527303132333435363738393a3b3c3d3e3f404142434445464748494a4b01909192939495969798999a9b9c9d9e9fa0a1a2a3a4a5a6a7a8a9aaabacadaeafb0b1b2b3b4b5b6b7b8b9babbbcbdbebfc0c1c2c3c4c5c6c7c8c9cacb000001a3185c5000"

fn script_addr(pid: PolicyId) -> Address {
  Address(Script(pid), None)
}

fn pkh_addr(pkh: VerificationKeyHash) -> Address {
  Address(VerificationKey(pkh), None)
}

fn sample_tiers(student_sold: Int, general_sold: Int) -> Pairs<ByteArray, TierConfig> {
  [
    Pair(
      golden_student_tier_id,
      TierConfig {
        price_lovelace: 7_500_000,
        supply: 150,
        sold: student_sold,
        student_only: True,
      },
    ),
    Pair(
      golden_general_tier_id,
      TierConfig {
        price_lovelace: 12_500_000,
        supply: 50,
        sold: general_sold,
        student_only: False,
      },
    ),
  ]
}

fn sample_registry(
  student_sold: Int,
  general_sold: Int,
  consumed: List<ByteArray>,
) -> ScriptDatum {
  EventRegistry {
    event_id: golden_event_id,
    source_genesis_hash: golden_source_genesis,
    source_contract_address: golden_source_contract,
    relay_verification_key: golden_relay_vk,
    organizer_pkh: golden_organizer_pkh,
    max_resale_bps: 10_500,
    royalty_bps: 500,
    tiers: sample_tiers(student_sold, general_sold),
    consumed_permits: consumed,
  }
}

fn sample_ticket_datum(
  holder_pkh: VerificationKeyHash,
  student_only: Bool,
  status: portkey_ticket.TicketStatus,
  face_value: Int,
  royalty_bps: Int,
) -> ScriptDatum {
  let name_val: Data = "Portkey Ticket"
  let img_val: Data = "ipfs://portkey"
  let meta: Pairs<ByteArray, Data> =
    [Pair("name", name_val), Pair("image", img_val)]
  TicketRef {
    metadata: meta,
    version: 1,
    extra: TicketState {
      event_id: golden_event_id,
      tier_id: golden_student_tier_id,
      face_value,
      max_resale_bps: 10_500,
      royalty_bps,
      organizer_pkh: golden_organizer_pkh,
      authorized_holder_pkh: holder_pkh,
      student_only,
      status,
    },
  }
}

const reg_ref: OutputReference =
  OutputReference {
    transaction_id: #"1111111111111111111111111111111111111111111111111111111111111111",
    output_index: 0,
  }

const ticket_ref: OutputReference =
  OutputReference {
    transaction_id: #"2222222222222222222222222222222222222222222222222222222222222222",
    output_index: 0,
  }

const fee_ref: OutputReference =
  OutputReference {
    transaction_id: #"3333333333333333333333333333333333333333333333333333333333333333",
    output_index: 1,
  }

fn mint_student_tx(
  upper_bound_ms: Int,
  consumed_before: List<ByteArray>,
  policy: PolicyId,
  permit_id: ByteArray,
) -> Transaction {
  let beacon = registry_beacon_name(golden_event_id)
  let reg_in =
    Input {
      output_reference: reg_ref,
      output: Output {
        address: script_addr(policy),
        value: from_lovelace(2_000_000) |> add(policy, beacon, 1),
        datum: InlineDatum(sample_registry(0, 0, consumed_before)),
        reference_script: None,
      },
    }
  let suffix = ticket_suffix(reg_ref)
  let ref_name = bytearray.concat(ref_prefix, suffix)
  let user_name = bytearray.concat(user_prefix, suffix)

  let reg_out =
    Output {
      address: script_addr(policy),
      value: from_lovelace(2_000_000) |> add(policy, beacon, 1),
      datum: InlineDatum(sample_registry(1, 0, [permit_id, ..consumed_before])),
      reference_script: None,
    }
  let ref_out =
    Output {
      address: script_addr(policy),
      value: from_lovelace(2_000_000) |> add(policy, ref_name, 1),
      datum: InlineDatum(
        sample_ticket_datum(golden_buyer_pkh, True, Active, 7_500_000, 500),
      ),
      reference_script: None,
    }
  let buyer_out =
    Output {
      address: pkh_addr(golden_buyer_pkh),
      value: from_lovelace(2_000_000) |> add(policy, user_name, 1),
      datum: NoDatum,
      reference_script: None,
    }
  let org_out =
    Output {
      address: pkh_addr(golden_organizer_pkh),
      value: from_lovelace(7_500_000),
      datum: NoDatum,
      reference_script: None,
    }

  Transaction {
    ..placeholder,
    inputs: [reg_in],
    outputs: [reg_out, ref_out, buyer_out, org_out],
    mint: assets.zero |> add(policy, ref_name, 1) |> add(policy, user_name, 1),
    validity_range: interval.before(upper_bound_ms),
    extra_signatories: [golden_buyer_pkh],
  }
}

test golden_message_matches_fixture_bytes() {
  let msg =
    build_purchase_message(
      golden_source_genesis,
      golden_source_contract,
      golden_permit_id,
      golden_event_id,
      golden_student_tier_id,
      golden_buyer_pkh,
      golden_dest_genesis,
      golden_policy_id,
      golden_expires_ms,
    )
  bytearray.length(msg) == 258 && msg == expected_signing_message
}

test mint_registry_happy() {
  let beacon = registry_beacon_name(golden_event_id)
  let fee_in =
    Input {
      output_reference: fee_ref,
      output: Output {
        address: pkh_addr(golden_relayer_pkh),
        value: from_lovelace(10_000_000),
        datum: NoDatum,
        reference_script: None,
      },
    }
  let reg_out =
    Output {
      address: script_addr(golden_policy_id),
      value: from_lovelace(2_000_000) |> add(golden_policy_id, beacon, 1),
      datum: InlineDatum(sample_registry(0, 0, [])),
      reference_script: None,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [fee_in],
      outputs: [reg_out],
      mint: assets.zero |> add(golden_policy_id, beacon, 1),
      extra_signatories: [golden_relayer_pkh],
    }
  validate_mint(
    golden_relayer_pkh,
    golden_dest_genesis,
    MintRegistry { event_id: golden_event_id },
    golden_policy_id,
    tx,
  )
}

test mint_ticket_student_golden_vector_happy() {
  let tx =
    mint_student_tx(
      golden_expires_ms - 1,
      [],
      golden_policy_id,
      golden_permit_id,
    )
  let proof =
    Some(
      PermitProof {
        permit_id: golden_permit_id,
        expires_at_unix_ms: golden_expires_ms,
        signature: golden_signature,
      },
    )
  validate_mint(
    golden_relayer_pkh,
    golden_dest_genesis,
    MintTicket {
      tier_id: golden_student_tier_id,
      buyer_pkh: golden_buyer_pkh,
      permit_opt: proof,
    },
    golden_policy_id,
    tx,
  ) && validate_spend(
    golden_relayer_pkh,
    golden_dest_genesis,
    Some(sample_registry(0, 0, [])),
    RecordMint,
    reg_ref,
    tx,
  )
}

test mint_ticket_student_rejects_expired_interval() fail {
  let tx =
    mint_student_tx(golden_expires_ms, [], golden_policy_id, golden_permit_id)
  let proof =
    Some(
      PermitProof {
        permit_id: golden_permit_id,
        expires_at_unix_ms: golden_expires_ms,
        signature: golden_signature,
      },
    )
  validate_mint(
    golden_relayer_pkh,
    golden_dest_genesis,
    MintTicket {
      tier_id: golden_student_tier_id,
      buyer_pkh: golden_buyer_pkh,
      permit_opt: proof,
    },
    golden_policy_id,
    tx,
  )
}

test mint_ticket_student_rejects_infinite_upper_bound() fail {
  let base_tx =
    mint_student_tx(
      golden_expires_ms - 1,
      [],
      golden_policy_id,
      golden_permit_id,
    )
  let tx = Transaction { ..base_tx, validity_range: interval.everything }
  let proof =
    Some(
      PermitProof {
        permit_id: golden_permit_id,
        expires_at_unix_ms: golden_expires_ms,
        signature: golden_signature,
      },
    )
  validate_mint(
    golden_relayer_pkh,
    golden_dest_genesis,
    MintTicket {
      tier_id: golden_student_tier_id,
      buyer_pkh: golden_buyer_pkh,
      permit_opt: proof,
    },
    golden_policy_id,
    tx,
  )
}

test mint_ticket_student_rejects_replayed_permit() fail {
  let tx =
    mint_student_tx(
      golden_expires_ms - 1,
      [golden_permit_id],
      golden_policy_id,
      golden_permit_id,
    )
  let proof =
    Some(
      PermitProof {
        permit_id: golden_permit_id,
        expires_at_unix_ms: golden_expires_ms,
        signature: golden_signature,
      },
    )
  validate_mint(
    golden_relayer_pkh,
    golden_dest_genesis,
    MintTicket {
      tier_id: golden_student_tier_id,
      buyer_pkh: golden_buyer_pkh,
      permit_opt: proof,
    },
    golden_policy_id,
    tx,
  )
}

test mint_ticket_student_rejects_wrong_policy_id() fail {
  let wrong_policy =
    #"c0c1c2c3c4c5c6c7c8c9cacbb0b1b2b3b4b5b6b7b8b9babbbcbdbebf"
  let tx =
    mint_student_tx(
      golden_expires_ms - 1,
      [],
      wrong_policy,
      golden_permit_id,
    )
  let proof =
    Some(
      PermitProof {
        permit_id: golden_permit_id,
        expires_at_unix_ms: golden_expires_ms,
        signature: golden_signature,
      },
    )
  validate_mint(
    golden_relayer_pkh,
    golden_dest_genesis,
    MintTicket {
      tier_id: golden_student_tier_id,
      buyer_pkh: golden_buyer_pkh,
      permit_opt: proof,
    },
    wrong_policy,
    tx,
  )
}

test mint_ticket_student_rejects_mutated_buyer_signature() fail {
  let base_tx =
    mint_student_tx(
      golden_expires_ms - 1,
      [],
      golden_policy_id,
      golden_permit_id,
    )
  let suffix = ticket_suffix(reg_ref)
  let user_name = bytearray.concat(user_prefix, suffix)
  let beacon = registry_beacon_name(golden_event_id)
  let ref_name = bytearray.concat(ref_prefix, suffix)
  let reg_out =
    Output {
      address: script_addr(golden_policy_id),
      value: from_lovelace(2_000_000) |> add(golden_policy_id, beacon, 1),
      datum: InlineDatum(sample_registry(1, 0, [golden_permit_id])),
      reference_script: None,
    }
  let ref_out =
    Output {
      address: script_addr(golden_policy_id),
      value: from_lovelace(2_000_000) |> add(golden_policy_id, ref_name, 1),
      datum: InlineDatum(
        sample_ticket_datum(golden_buyer2_pkh, True, Active, 7_500_000, 500),
      ),
      reference_script: None,
    }
  let buyer_out =
    Output {
      address: pkh_addr(golden_buyer2_pkh),
      value: from_lovelace(2_000_000) |> add(golden_policy_id, user_name, 1),
      datum: NoDatum,
      reference_script: None,
    }
  let org_out =
    Output {
      address: pkh_addr(golden_organizer_pkh),
      value: from_lovelace(7_500_000),
      datum: NoDatum,
      reference_script: None,
    }
  let tx =
    Transaction {
      ..base_tx,
      outputs: [reg_out, ref_out, buyer_out, org_out],
      extra_signatories: [golden_buyer2_pkh],
    }
  let proof =
    Some(
      PermitProof {
        permit_id: golden_permit_id,
        expires_at_unix_ms: golden_expires_ms,
        signature: golden_signature,
      },
    )
  validate_mint(
    golden_relayer_pkh,
    golden_dest_genesis,
    MintTicket {
      tier_id: golden_student_tier_id,
      buyer_pkh: golden_buyer2_pkh,
      permit_opt: proof,
    },
    golden_policy_id,
    tx,
  )
}

test mint_ticket_general_no_permit_happy() {
  let beacon = registry_beacon_name(golden_event_id)
  let reg_in =
    Input {
      output_reference: reg_ref,
      output: Output {
        address: script_addr(golden_policy_id),
        value: from_lovelace(2_000_000) |> add(golden_policy_id, beacon, 1),
        datum: InlineDatum(sample_registry(0, 0, [])),
        reference_script: None,
      },
    }
  let suffix = ticket_suffix(reg_ref)
  let ref_name = bytearray.concat(ref_prefix, suffix)
  let user_name = bytearray.concat(user_prefix, suffix)
  let reg_out =
    Output {
      address: script_addr(golden_policy_id),
      value: from_lovelace(2_000_000) |> add(golden_policy_id, beacon, 1),
      datum: InlineDatum(sample_registry(0, 1, [])),
      reference_script: None,
    }
  let g_name: Data = "General"
  let ref_out =
    Output {
      address: script_addr(golden_policy_id),
      value: from_lovelace(2_000_000) |> add(golden_policy_id, ref_name, 1),
      datum: InlineDatum(
        TicketRef {
          metadata: [Pair("name", g_name)],
          version: 1,
          extra: TicketState {
            event_id: golden_event_id,
            tier_id: golden_general_tier_id,
            face_value: 12_500_000,
            max_resale_bps: 10_500,
            royalty_bps: 500,
            organizer_pkh: golden_organizer_pkh,
            authorized_holder_pkh: golden_buyer_pkh,
            student_only: False,
            status: Active,
          },
        },
      ),
      reference_script: None,
    }
  let buyer_out =
    Output {
      address: pkh_addr(golden_buyer_pkh),
      value: from_lovelace(2_000_000) |> add(golden_policy_id, user_name, 1),
      datum: NoDatum,
      reference_script: None,
    }
  let org_out =
    Output {
      address: pkh_addr(golden_organizer_pkh),
      value: from_lovelace(12_500_000),
      datum: NoDatum,
      reference_script: None,
    }
  let tx =
    Transaction {
      ..placeholder,
      inputs: [reg_in],
      outputs: [reg_out, ref_out, buyer_out, org_out],
      mint: assets.zero
        |> add(golden_policy_id, ref_name, 1)
        |> add(golden_policy_id, user_name, 1),
      extra_signatories: [golden_buyer_pkh],
    }
  validate_mint(
    golden_relayer_pkh,
    golden_dest_genesis,
    MintTicket {
      tier_id: golden_general_tier_id,
      buyer_pkh: golden_buyer_pkh,
      permit_opt: None,
    },
    golden_policy_id,
    tx,
  )
}

test list_at_cap_and_delist_happy() {
  let suffix = ticket_suffix(reg_ref)
  let ref_name = bytearray.concat(ref_prefix, suffix)
  let user_name = bytearray.concat(user_prefix, suffix)
  let max_ask = 7_500_000 * 10_500 / 10_000

  let active_datum =
    sample_ticket_datum(golden_buyer_pkh, True, Active, 7_500_000, 500)
  let listed_datum =
    sample_ticket_datum(
      golden_buyer_pkh,
      True,
      Listed { ask_price: max_ask },
      7_500_000,
      500,
    )

  let list_tx =
    Transaction {
      ..placeholder,
      inputs: [
        Input {
          output_reference: ticket_ref,
          output: Output {
            address: script_addr(golden_policy_id),
            value: from_lovelace(2_000_000)
              |> add(golden_policy_id, ref_name, 1),
            datum: InlineDatum(active_datum),
            reference_script: None,
          },
        },
        Input {
          output_reference: fee_ref,
          output: Output {
            address: pkh_addr(golden_buyer_pkh),
            value: from_lovelace(5_000_000)
              |> add(golden_policy_id, user_name, 1),
            datum: NoDatum,
            reference_script: None,
          },
        },
      ],
      outputs: [
        Output {
          address: script_addr(golden_policy_id),
          value: from_lovelace(2_000_000)
            |> add(golden_policy_id, ref_name, 1)
            |> add(golden_policy_id, user_name, 1),
          datum: InlineDatum(listed_datum),
          reference_script: None,
        },
      ],
      extra_signatories: [golden_buyer_pkh],
    }

  let delist_tx =
    Transaction {
      ..placeholder,
      inputs: [
        Input {
          output_reference: ticket_ref,
          output: Output {
            address: script_addr(golden_policy_id),
            value: from_lovelace(2_000_000)
              |> add(golden_policy_id, ref_name, 1)
              |> add(golden_policy_id, user_name, 1),
            datum: InlineDatum(listed_datum),
            reference_script: None,
          },
        },
      ],
      outputs: [
        Output {
          address: script_addr(golden_policy_id),
          value: from_lovelace(2_000_000)
            |> add(golden_policy_id, ref_name, 1),
          datum: InlineDatum(active_datum),
          reference_script: None,
        },
        Output {
          address: pkh_addr(golden_buyer_pkh),
          value: from_lovelace(2_000_000)
            |> add(golden_policy_id, user_name, 1),
          datum: NoDatum,
          reference_script: None,
        },
      ],
      extra_signatories: [golden_buyer_pkh],
    }

  validate_spend(
    golden_relayer_pkh,
    golden_dest_genesis,
    Some(active_datum),
    List { ask_price: max_ask },
    ticket_ref,
    list_tx,
  ) && validate_spend(
    golden_relayer_pkh,
    golden_dest_genesis,
    Some(listed_datum),
    Delist,
    ticket_ref,
    delist_tx,
  )
}

test list_rejects_200_pct_scalp() fail {
  let suffix = ticket_suffix(reg_ref)
  let ref_name = bytearray.concat(ref_prefix, suffix)
  let user_name = bytearray.concat(user_prefix, suffix)
  let active_datum =
    sample_ticket_datum(golden_buyer_pkh, False, Active, 7_500_000, 500)
  let scalp_datum =
    sample_ticket_datum(
      golden_buyer_pkh,
      False,
      Listed { ask_price: 15_000_000 },
      7_500_000,
      500,
    )
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        Input {
          output_reference: ticket_ref,
          output: Output {
            address: script_addr(golden_policy_id),
            value: from_lovelace(2_000_000)
              |> add(golden_policy_id, ref_name, 1),
            datum: InlineDatum(active_datum),
            reference_script: None,
          },
        },
      ],
      outputs: [
        Output {
          address: script_addr(golden_policy_id),
          value: from_lovelace(2_000_000)
            |> add(golden_policy_id, ref_name, 1)
            |> add(golden_policy_id, user_name, 1),
          datum: InlineDatum(scalp_datum),
          reference_script: None,
        },
      ],
      extra_signatories: [golden_buyer_pkh],
    }
  validate_spend(
    golden_relayer_pkh,
    golden_dest_genesis,
    Some(active_datum),
    List { ask_price: 15_000_000 },
    ticket_ref,
    tx,
  )
}

test buy_resale_student_with_min_royalty_floor_happy() {
  let suffix = ticket_suffix(reg_ref)
  let ref_name = bytearray.concat(ref_prefix, suffix)
  let user_name = bytearray.concat(user_prefix, suffix)
  // Ask = 7_500_000, 5% raw = 375_000 -> clamped up to min_royalty_lovelace = 1_000_000!
  let ask = 7_500_000
  let royalty = compute_royalty(ask, 500)
  expect royalty == 1_000_000
  let proceeds = ask - royalty

  let listed_datum =
    sample_ticket_datum(
      golden_buyer_pkh,
      True,
      Listed { ask_price: ask },
      ask,
      500,
    )
  let next_datum =
    sample_ticket_datum(golden_buyer2_pkh, True, Active, ask, 500)

  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        Input {
          output_reference: ticket_ref,
          output: Output {
            address: script_addr(golden_policy_id),
            value: from_lovelace(2_000_000)
              |> add(golden_policy_id, ref_name, 1)
              |> add(golden_policy_id, user_name, 1),
            datum: InlineDatum(listed_datum),
            reference_script: None,
          },
        },
      ],
      outputs: [
        Output {
          address: script_addr(golden_policy_id),
          value: from_lovelace(2_000_000)
            |> add(golden_policy_id, ref_name, 1),
          datum: InlineDatum(next_datum),
          reference_script: None,
        },
        Output {
          address: pkh_addr(golden_buyer2_pkh),
          value: from_lovelace(2_000_000)
            |> add(golden_policy_id, user_name, 1),
          datum: NoDatum,
          reference_script: None,
        },
        Output {
          address: pkh_addr(golden_buyer_pkh),
          value: from_lovelace(proceeds),
          datum: NoDatum,
          reference_script: None,
        },
        Output {
          address: pkh_addr(golden_organizer_pkh),
          value: from_lovelace(royalty),
          datum: NoDatum,
          reference_script: None,
        },
      ],
      extra_signatories: [golden_buyer2_pkh, golden_relayer_pkh],
    }

  validate_spend(
    golden_relayer_pkh,
    golden_dest_genesis,
    Some(listed_datum),
    BuyResale { buyer_pkh: golden_buyer2_pkh },
    ticket_ref,
    tx,
  )
}

test buy_resale_student_rejects_missing_relayer_cosign() fail {
  let suffix = ticket_suffix(reg_ref)
  let ref_name = bytearray.concat(ref_prefix, suffix)
  let user_name = bytearray.concat(user_prefix, suffix)
  let ask = 7_500_000
  let listed_datum =
    sample_ticket_datum(
      golden_buyer_pkh,
      True,
      Listed { ask_price: ask },
      ask,
      500,
    )
  let next_datum =
    sample_ticket_datum(golden_buyer2_pkh, True, Active, ask, 500)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        Input {
          output_reference: ticket_ref,
          output: Output {
            address: script_addr(golden_policy_id),
            value: from_lovelace(2_000_000)
              |> add(golden_policy_id, ref_name, 1)
              |> add(golden_policy_id, user_name, 1),
            datum: InlineDatum(listed_datum),
            reference_script: None,
          },
        },
      ],
      outputs: [
        Output {
          address: script_addr(golden_policy_id),
          value: from_lovelace(2_000_000)
            |> add(golden_policy_id, ref_name, 1),
          datum: InlineDatum(next_datum),
          reference_script: None,
        },
        Output {
          address: pkh_addr(golden_buyer2_pkh),
          value: from_lovelace(2_000_000)
            |> add(golden_policy_id, user_name, 1),
          datum: NoDatum,
          reference_script: None,
        },
        Output {
          address: pkh_addr(golden_buyer_pkh),
          value: from_lovelace(6_500_000),
          datum: NoDatum,
          reference_script: None,
        },
        Output {
          address: pkh_addr(golden_organizer_pkh),
          value: from_lovelace(1_000_000),
          datum: NoDatum,
          reference_script: None,
        },
      ],
      // Missing golden_relayer_pkh!
      extra_signatories: [golden_buyer2_pkh],
    }
  validate_spend(
    golden_relayer_pkh,
    golden_dest_genesis,
    Some(listed_datum),
    BuyResale { buyer_pkh: golden_buyer2_pkh },
    ticket_ref,
    tx,
  )
}

test buy_resale_general_rejects_underpaid_royalty() fail {
  let suffix = ticket_suffix(reg_ref)
  let ref_name = bytearray.concat(ref_prefix, suffix)
  let user_name = bytearray.concat(user_prefix, suffix)
  let listed_datum =
    sample_ticket_datum(
      golden_buyer_pkh,
      False,
      Listed { ask_price: 25_000_000 },
      25_000_000,
      500,
    )
  let next_datum =
    sample_ticket_datum(golden_buyer2_pkh, False, Active, 25_000_000, 500)
  // Expected royalty = 1_250_000, pay only 500_000
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        Input {
          output_reference: ticket_ref,
          output: Output {
            address: script_addr(golden_policy_id),
            value: from_lovelace(2_000_000)
              |> add(golden_policy_id, ref_name, 1)
              |> add(golden_policy_id, user_name, 1),
            datum: InlineDatum(listed_datum),
            reference_script: None,
          },
        },
      ],
      outputs: [
        Output {
          address: script_addr(golden_policy_id),
          value: from_lovelace(2_000_000)
            |> add(golden_policy_id, ref_name, 1),
          datum: InlineDatum(next_datum),
          reference_script: None,
        },
        Output {
          address: pkh_addr(golden_buyer2_pkh),
          value: from_lovelace(2_000_000)
            |> add(golden_policy_id, user_name, 1),
          datum: NoDatum,
          reference_script: None,
        },
        Output {
          address: pkh_addr(golden_buyer_pkh),
          value: from_lovelace(23_750_000),
          datum: NoDatum,
          reference_script: None,
        },
        Output {
          address: pkh_addr(golden_organizer_pkh),
          value: from_lovelace(500_000),
          datum: NoDatum,
          reference_script: None,
        },
      ],
      extra_signatories: [golden_buyer2_pkh],
    }
  validate_spend(
    golden_relayer_pkh,
    golden_dest_genesis,
    Some(listed_datum),
    BuyResale { buyer_pkh: golden_buyer2_pkh },
    ticket_ref,
    tx,
  )
}

test redeem_active_happy() {
  let suffix = ticket_suffix(reg_ref)
  let ref_name = bytearray.concat(ref_prefix, suffix)
  let active_datum =
    sample_ticket_datum(golden_buyer_pkh, True, Active, 7_500_000, 500)
  let redeemed_datum =
    sample_ticket_datum(golden_buyer_pkh, True, Redeemed, 7_500_000, 500)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        Input {
          output_reference: ticket_ref,
          output: Output {
            address: script_addr(golden_policy_id),
            value: from_lovelace(2_000_000)
              |> add(golden_policy_id, ref_name, 1),
            datum: InlineDatum(active_datum),
            reference_script: None,
          },
        },
      ],
      outputs: [
        Output {
          address: script_addr(golden_policy_id),
          value: from_lovelace(2_000_000)
            |> add(golden_policy_id, ref_name, 1),
          datum: InlineDatum(redeemed_datum),
          reference_script: None,
        },
      ],
      extra_signatories: [golden_relayer_pkh],
    }
  validate_spend(
    golden_relayer_pkh,
    golden_dest_genesis,
    Some(active_datum),
    Redeem,
    ticket_ref,
    tx,
  )
}

test redeem_rejects_listed_ticket() fail {
  let suffix = ticket_suffix(reg_ref)
  let ref_name = bytearray.concat(ref_prefix, suffix)
  let user_name = bytearray.concat(user_prefix, suffix)
  let listed_datum =
    sample_ticket_datum(
      golden_buyer_pkh,
      True,
      Listed { ask_price: 7_500_000 },
      7_500_000,
      500,
    )
  let redeemed_datum =
    sample_ticket_datum(golden_buyer_pkh, True, Redeemed, 7_500_000, 500)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        Input {
          output_reference: ticket_ref,
          output: Output {
            address: script_addr(golden_policy_id),
            value: from_lovelace(2_000_000)
              |> add(golden_policy_id, ref_name, 1)
              |> add(golden_policy_id, user_name, 1),
            datum: InlineDatum(listed_datum),
            reference_script: None,
          },
        },
      ],
      outputs: [
        Output {
          address: script_addr(golden_policy_id),
          value: from_lovelace(2_000_000)
            |> add(golden_policy_id, ref_name, 1),
          datum: InlineDatum(redeemed_datum),
          reference_script: None,
        },
      ],
      extra_signatories: [golden_relayer_pkh],
    }
  validate_spend(
    golden_relayer_pkh,
    golden_dest_genesis,
    Some(listed_datum),
    Redeem,
    ticket_ref,
    tx,
  )
}

test list_rejects_redeemed_ticket() fail {
  let suffix = ticket_suffix(reg_ref)
  let ref_name = bytearray.concat(ref_prefix, suffix)
  let user_name = bytearray.concat(user_prefix, suffix)
  let redeemed_datum =
    sample_ticket_datum(golden_buyer_pkh, False, Redeemed, 7_500_000, 500)
  let listed_datum =
    sample_ticket_datum(
      golden_buyer_pkh,
      False,
      Listed { ask_price: 7_500_000 },
      7_500_000,
      500,
    )
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        Input {
          output_reference: ticket_ref,
          output: Output {
            address: script_addr(golden_policy_id),
            value: from_lovelace(2_000_000)
              |> add(golden_policy_id, ref_name, 1),
            datum: InlineDatum(redeemed_datum),
            reference_script: None,
          },
        },
      ],
      outputs: [
        Output {
          address: script_addr(golden_policy_id),
          value: from_lovelace(2_000_000)
            |> add(golden_policy_id, ref_name, 1)
            |> add(golden_policy_id, user_name, 1),
          datum: InlineDatum(listed_datum),
          reference_script: None,
        },
      ],
      extra_signatories: [golden_buyer_pkh],
    }
  validate_spend(
    golden_relayer_pkh,
    golden_dest_genesis,
    Some(redeemed_datum),
    List { ask_price: 7_500_000 },
    ticket_ref,
    tx,
  )
}

test double_satisfaction_rejects_two_script_inputs() fail {
  let suffix = ticket_suffix(reg_ref)
  let ref_name = bytearray.concat(ref_prefix, suffix)
  let active_datum =
    sample_ticket_datum(golden_buyer_pkh, True, Active, 7_500_000, 500)
  let redeemed_datum =
    sample_ticket_datum(golden_buyer_pkh, True, Redeemed, 7_500_000, 500)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        Input {
          output_reference: ticket_ref,
          output: Output {
            address: script_addr(golden_policy_id),
            value: from_lovelace(2_000_000)
              |> add(golden_policy_id, ref_name, 1),
            datum: InlineDatum(active_datum),
            reference_script: None,
          },
        },
        Input {
          output_reference: fee_ref,
          output: Output {
            address: script_addr(golden_policy_id),
            value: from_lovelace(2_000_000),
            datum: InlineDatum(active_datum),
            reference_script: None,
          },
        },
      ],
      outputs: [
        Output {
          address: script_addr(golden_policy_id),
          value: from_lovelace(2_000_000)
            |> add(golden_policy_id, ref_name, 1),
          datum: InlineDatum(redeemed_datum),
          reference_script: None,
        },
      ],
      extra_signatories: [golden_relayer_pkh],
    }
  validate_spend(
    golden_relayer_pkh,
    golden_dest_genesis,
    Some(active_datum),
    Redeem,
    ticket_ref,
    tx,
  )
}
