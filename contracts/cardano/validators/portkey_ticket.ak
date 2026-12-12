// Copyright 2026 CoinCeylon / Portkey Contributors
// SPDX-License-Identifier: Apache-2.0

use aiken/cbor
use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{VerificationKeyHash, blake2b_256, verify_ed25519_signature}
use aiken/interval.{Finite, is_entirely_before}
use aiken/primitive/bytearray
use cardano/address.{Address, Credential, Script, VerificationKey}
use cardano/assets.{AssetName, PolicyId, lovelace_of, quantity_of, tokens}
use cardano/transaction.{InlineDatum, Input, Output, OutputReference, Transaction}

pub const min_script_lovelace: Int = 2_000_000

pub const min_royalty_lovelace: Int = 1_000_000

pub const registry_prefix: ByteArray = #"72656731"

// CIP-68 (100) reference token label: 000643b0
pub const ref_prefix: ByteArray = #"000643b0"

// CIP-68 (222) user NFT token label: 000de140
pub const user_prefix: ByteArray = #"000de140"

// 32-byte zero-padded ASCII domain "portkey:cardano-purchase:v1"
pub const purchase_domain_padded: ByteArray =
  #"706f72746b65793a63617264616e6f2d70757263686173653a76310000000000"

pub type TicketStatus {
  Active
  Listed { ask_price: Int }
  Redeemed
}

pub type TicketState {
  event_id: ByteArray,
  tier_id: ByteArray,
  face_value: Int,
  max_resale_bps: Int,
  royalty_bps: Int,
  organizer_pkh: VerificationKeyHash,
  authorized_holder_pkh: VerificationKeyHash,
  student_only: Bool,
  status: TicketStatus,
}

pub type TierConfig {
  price_lovelace: Int,
  supply: Int,
  sold: Int,
  student_only: Bool,
}

pub type ScriptDatum {
  // Constructor 0 matches exact CIP-68 (100) reference datum [metadata, version, extra]
  TicketRef { metadata: Pairs<ByteArray, Data>, version: Int, extra: TicketState }
  // Constructor 1 holds per-event configuration + consumed permit replay set
  EventRegistry {
    event_id: ByteArray,
    source_genesis_hash: ByteArray,
    source_contract_address: ByteArray,
    relay_verification_key: ByteArray,
    organizer_pkh: VerificationKeyHash,
    max_resale_bps: Int,
    royalty_bps: Int,
    tiers: Pairs<ByteArray, TierConfig>,
    consumed_permits: List<ByteArray>,
  }
}

pub type PermitProof {
  permit_id: ByteArray,
  expires_at_unix_ms: Int,
  signature: ByteArray,
}

pub type MintRedeemer {
  MintRegistry { event_id: ByteArray }
  MintTicket {
    tier_id: ByteArray,
    buyer_pkh: VerificationKeyHash,
    permit_opt: Option<PermitProof>,
  }
}

pub type SpendRedeemer {
  RecordMint
  List { ask_price: Int }
  Delist
  BuyResale { buyer_pkh: VerificationKeyHash }
  Redeem
}

pub fn registry_beacon_name(event_id: ByteArray) -> AssetName {
  bytearray.concat(registry_prefix, bytearray.take(blake2b_256(event_id), 28))
}

pub fn ticket_suffix(first_ref: OutputReference) -> ByteArray {
  bytearray.take(blake2b_256(cbor.serialise(first_ref)), 28)
}

pub fn build_purchase_message(
  source_genesis_hash: ByteArray,
  source_contract_address: ByteArray,
  permit_id: ByteArray,
  event_id: ByteArray,
  tier_id: ByteArray,
  buyer_pkh: ByteArray,
  destination_genesis_hash: ByteArray,
  policy_id: ByteArray,
  expires_at_unix_ms: Int,
) -> ByteArray {
  bytearray.concat(purchase_domain_padded, #"01")
    |> bytearray.concat(source_genesis_hash)
    |> bytearray.concat(source_contract_address)
    |> bytearray.concat(permit_id)
    |> bytearray.concat(event_id)
    |> bytearray.concat(tier_id)
    |> bytearray.concat(buyer_pkh)
    |> bytearray.concat(#"01")
    |> bytearray.concat(destination_genesis_hash)
    |> bytearray.concat(policy_id)
    |> bytearray.concat(bytearray.from_int_big_endian(expires_at_unix_ms, 8))
}

pub fn compute_royalty(ask_price: Int, royalty_bps: Int) -> Int {
  if royalty_bps <= 0 {
    0
  } else {
    let raw = ask_price * royalty_bps / 10_000
    if raw < min_royalty_lovelace {
      min_royalty_lovelace
    } else {
      raw
    }
  }
}

fn paid_to_pkh(outputs: List<Output>, target_pkh: VerificationKeyHash) -> Int {
  list.foldl(
    outputs,
    0,
    fn(out, acc) {
      when out.address.payment_credential is {
        VerificationKey(pkh) ->
          if pkh == target_pkh {
            acc + lovelace_of(out.value)
          } else {
            acc
          }
        _ -> acc
      }
    },
  )
}

fn has_user_token(
  outputs: List<Output>,
  target_pkh: VerificationKeyHash,
  policy_id: PolicyId,
  user_name: AssetName,
) -> Bool {
  list.any(
    outputs,
    fn(out) {
      out.address.payment_credential == VerificationKey(target_pkh) && quantity_of(
        out.value,
        policy_id,
        user_name,
      ) == 1
    },
  )
}

fn script_inputs_for(inputs: List<Input>, cred: Credential) -> List<Input> {
  list.filter(inputs, fn(i) { i.output.address.payment_credential == cred })
}

fn script_outputs_for(outputs: List<Output>, cred: Credential) -> List<Output> {
  list.filter(outputs, fn(o) { o.address.payment_credential == cred })
}

fn expect_inline_script_datum(output: Output) -> ScriptDatum {
  expect InlineDatum(raw) = output.datum
  expect parsed: ScriptDatum = raw
  parsed
}

fn tiers_init_valid(
  tiers: Pairs<ByteArray, TierConfig>,
  seen: List<ByteArray>,
) -> Bool {
  when tiers is {
    [] -> !list.is_empty(seen)
    [Pair(tid, cfg), ..rest] ->
      bytearray.length(tid) == 16 && !list.has(seen, tid) && cfg.sold == 0 && cfg.supply > 0 && cfg.price_lovelace >= min_script_lovelace && tiers_init_valid(
        rest,
        [tid, ..seen],
      )
  }
}

fn find_and_increment_tier(
  tiers: Pairs<ByteArray, TierConfig>,
  target_tier_id: ByteArray,
) -> (TierConfig, Pairs<ByteArray, TierConfig>) {
  when tiers is {
    [] -> fail
    [Pair(tid, cfg), ..rest] ->
      if tid == target_tier_id {
        expect cfg.sold < cfg.supply
        let updated = TierConfig { ..cfg, sold: cfg.sold + 1 }
        (cfg, [Pair(tid, updated), ..rest])
      } else {
        let (found, next_rest) = find_and_increment_tier(rest, target_tier_id)
        (found, [Pair(tid, cfg), ..next_rest])
      }
  }
}

fn extract_ref_asset_name(
  output: Output,
  policy_id: PolicyId,
) -> AssetName {
  let script_tokens = dict.to_pairs(tokens(output.value, policy_id))
  let ref_pairs =
    list.filter(
      script_tokens,
      fn(p) {
        let Pair(name, qty) = p
        qty == 1 && bytearray.length(name) == 32 && bytearray.take(name, 4) == ref_prefix
      },
    )
  expect [Pair(ref_name, 1)] = ref_pairs
  ref_name
}

pub fn validate_mint(
  platform_relayer_pkh: VerificationKeyHash,
  destination_genesis_hash: ByteArray,
  redeemer: MintRedeemer,
  policy_id: PolicyId,
  self: Transaction,
) -> Bool {
  let script_cred = Script(policy_id)
  when redeemer is {
      MintRegistry { event_id } -> {
        expect bytearray.length(event_id) == 16
        expect list.has(self.extra_signatories, platform_relayer_pkh)
        expect [] = script_inputs_for(self.inputs, script_cred)

        let beacon = registry_beacon_name(event_id)
        expect [Pair(minted_name, 1)] =
          dict.to_pairs(tokens(self.mint, policy_id))
        expect minted_name == beacon

        expect [reg_out] = script_outputs_for(self.outputs, script_cred)
        expect reg_out.address == Address(script_cred, None)
        expect lovelace_of(reg_out.value) >= min_script_lovelace
        expect quantity_of(reg_out.value, policy_id, beacon) == 1

        expect EventRegistry {
          event_id: out_event_id,
          source_genesis_hash,
          source_contract_address,
          relay_verification_key,
          organizer_pkh,
          max_resale_bps,
          royalty_bps,
          tiers,
          consumed_permits,
        } = expect_inline_script_datum(reg_out)

        expect out_event_id == event_id
        expect bytearray.length(source_genesis_hash) == 32
        expect bytearray.length(source_contract_address) == 32
        expect bytearray.length(relay_verification_key) == 32
        expect bytearray.length(organizer_pkh) == 28
        expect max_resale_bps >= 10_000 && max_resale_bps <= 15_000
        expect royalty_bps >= 0 && royalty_bps <= 5_000
        expect [] = consumed_permits
        tiers_init_valid(tiers, [])
      }

      MintTicket { tier_id, buyer_pkh, permit_opt } -> {
        expect bytearray.length(tier_id) == 16
        expect bytearray.length(buyer_pkh) == 28
        expect list.has(self.extra_signatories, buyer_pkh)

        expect [reg_in] = script_inputs_for(self.inputs, script_cred)
        expect EventRegistry {
          event_id,
          source_genesis_hash,
          source_contract_address,
          relay_verification_key,
          organizer_pkh,
          max_resale_bps,
          royalty_bps,
          tiers: in_tiers,
          consumed_permits: in_consumed,
        } = expect_inline_script_datum(reg_in.output)

        let beacon = registry_beacon_name(event_id)
        expect quantity_of(reg_in.output.value, policy_id, beacon) == 1

        let (tier_cfg, expected_tiers) =
          find_and_increment_tier(in_tiers, tier_id)

        let expected_consumed =
          if tier_cfg.student_only {
            expect Some(PermitProof {
              permit_id,
              expires_at_unix_ms,
              signature,
            }) = permit_opt
            expect bytearray.length(permit_id) == 32
            expect bytearray.length(signature) == 64
            expect expires_at_unix_ms > 0
            expect !list.has(in_consumed, permit_id)
            expect Finite(_) = self.validity_range.upper_bound.bound_type
            expect is_entirely_before(self.validity_range, expires_at_unix_ms)

            let msg =
              build_purchase_message(
                source_genesis_hash,
                source_contract_address,
                permit_id,
                event_id,
                tier_id,
                buyer_pkh,
                destination_genesis_hash,
                policy_id,
                expires_at_unix_ms,
              )
            expect bytearray.length(msg) == 258
            expect
              verify_ed25519_signature(relay_verification_key, msg, signature)
            [permit_id, ..in_consumed]
          } else {
            in_consumed
          }

        expect [first_in, ..] = self.inputs
        let suffix = ticket_suffix(first_in.output_reference)
        let ref_name = bytearray.concat(ref_prefix, suffix)
        let user_name = bytearray.concat(user_prefix, suffix)

        let minted_pairs = dict.to_pairs(tokens(self.mint, policy_id))
        expect list.length(minted_pairs) == 2
        expect dict.get(tokens(self.mint, policy_id), ref_name) == Some(1)
        expect dict.get(tokens(self.mint, policy_id), user_name) == Some(1)

        expect [out_a, out_b] = script_outputs_for(self.outputs, script_cred)
        let (reg_out, ref_out) =
          if quantity_of(out_a.value, policy_id, beacon) == 1 {
            (out_a, out_b)
          } else {
            (out_b, out_a)
          }

        expect reg_out.address == reg_in.output.address
        expect lovelace_of(reg_out.value) >= min_script_lovelace
        expect quantity_of(reg_out.value, policy_id, beacon) == 1
        expect quantity_of(reg_out.value, policy_id, ref_name) == 0
        expect quantity_of(reg_out.value, policy_id, user_name) == 0
        expect EventRegistry {
          event_id: out_event_id,
          source_genesis_hash: out_genesis,
          source_contract_address: out_contract,
          relay_verification_key: out_vk,
          organizer_pkh: out_org,
          max_resale_bps: out_cap,
          royalty_bps: out_royalty,
          tiers: out_tiers,
          consumed_permits: out_consumed,
        } = expect_inline_script_datum(reg_out)
        expect out_event_id == event_id
        expect out_genesis == source_genesis_hash
        expect out_contract == source_contract_address
        expect out_vk == relay_verification_key
        expect out_org == organizer_pkh
        expect out_cap == max_resale_bps
        expect out_royalty == royalty_bps
        expect out_tiers == expected_tiers
        expect out_consumed == expected_consumed

        expect ref_out.address == reg_in.output.address
        expect lovelace_of(ref_out.value) >= min_script_lovelace
        expect quantity_of(ref_out.value, policy_id, ref_name) == 1
        expect quantity_of(ref_out.value, policy_id, beacon) == 0
        expect quantity_of(ref_out.value, policy_id, user_name) == 0
        expect TicketRef { metadata: _, version: 1, extra } =
          expect_inline_script_datum(ref_out)
        expect
          extra == TicketState {
            event_id,
            tier_id,
            face_value: tier_cfg.price_lovelace,
            max_resale_bps,
            royalty_bps,
            organizer_pkh,
            authorized_holder_pkh: buyer_pkh,
            student_only: tier_cfg.student_only,
            status: Active,
          }

        expect has_user_token(self.outputs, buyer_pkh, policy_id, user_name)

        if buyer_pkh != organizer_pkh {
          paid_to_pkh(self.outputs, organizer_pkh) >= tier_cfg.price_lovelace
        } else {
          True
        }
      }
    }
}

pub fn validate_spend(
  platform_relayer_pkh: VerificationKeyHash,
  _destination_genesis_hash: ByteArray,
  datum_opt: Option<ScriptDatum>,
  redeemer: SpendRedeemer,
  own_ref: OutputReference,
  self: Transaction,
) -> Bool {
  expect Some(in_datum) = datum_opt
    expect Some(own_input) =
      list.find(self.inputs, fn(i) { i.output_reference == own_ref })
    expect Script(own_script_hash) = own_input.output.address.payment_credential
    let script_cred = Script(own_script_hash)

    // Anti-double-satisfaction guard: strictly one script input allowed per tx.
    expect [single_script_in] = script_inputs_for(self.inputs, script_cred)
    expect single_script_in.output_reference == own_ref

    when (in_datum, redeemer) is {
      (EventRegistry { .. }, RecordMint) ->
        !dict.is_empty(tokens(self.mint, own_script_hash))

      (TicketRef { metadata, version, extra }, ticket_action) -> {
        expect dict.is_empty(tokens(self.mint, own_script_hash))
        let ref_name = extract_ref_asset_name(own_input.output, own_script_hash)
        let suffix = bytearray.drop(ref_name, 4)
        let user_name = bytearray.concat(user_prefix, suffix)

        expect [cont_out] = script_outputs_for(self.outputs, script_cred)
        expect cont_out.address == own_input.output.address
        expect lovelace_of(cont_out.value) >= min_script_lovelace
        expect quantity_of(cont_out.value, own_script_hash, ref_name) == 1

        expect TicketRef {
          metadata: out_meta,
          version: out_ver,
          extra: out_extra,
        } = expect_inline_script_datum(cont_out)
        expect out_meta == metadata
        expect out_ver == version
        expect out_extra.event_id == extra.event_id
        expect out_extra.tier_id == extra.tier_id
        expect out_extra.face_value == extra.face_value
        expect out_extra.max_resale_bps == extra.max_resale_bps
        expect out_extra.royalty_bps == extra.royalty_bps
        expect out_extra.organizer_pkh == extra.organizer_pkh
        expect out_extra.student_only == extra.student_only

        when ticket_action is {
          List { ask_price } -> {
            expect Active = extra.status
            expect list.has(self.extra_signatories, extra.authorized_holder_pkh)
            expect ask_price >= min_script_lovelace
            expect
              ask_price * 10_000 <= extra.face_value * extra.max_resale_bps
            // Both (100) and (222) are locked in escrow inside the continuing UTxO
            expect quantity_of(cont_out.value, own_script_hash, user_name) == 1
            expect out_extra.authorized_holder_pkh == extra.authorized_holder_pkh
            out_extra.status == Listed { ask_price }
          }

          Delist -> {
            expect Listed { .. } = extra.status
            expect list.has(self.extra_signatories, extra.authorized_holder_pkh)
            expect quantity_of(cont_out.value, own_script_hash, user_name) == 0
            expect
              has_user_token(
                self.outputs,
                extra.authorized_holder_pkh,
                own_script_hash,
                user_name,
              )
            expect out_extra.authorized_holder_pkh == extra.authorized_holder_pkh
            out_extra.status == Active
          }

          BuyResale { buyer_pkh } -> {
            expect Listed { ask_price } = extra.status
            expect bytearray.length(buyer_pkh) == 28
            expect list.has(self.extra_signatories, buyer_pkh)
            expect
              !extra.student_only || list.has(
                self.extra_signatories,
                platform_relayer_pkh,
              )
            expect quantity_of(cont_out.value, own_script_hash, user_name) == 0
            expect
              has_user_token(self.outputs, buyer_pkh, own_script_hash, user_name)

            let royalty = compute_royalty(ask_price, extra.royalty_bps)
            let seller_proceeds = ask_price - royalty
            expect seller_proceeds >= 1_000_000

            let payouts_ok =
              if extra.organizer_pkh == extra.authorized_holder_pkh {
                paid_to_pkh(self.outputs, extra.organizer_pkh) >= ask_price
              } else {
                let seller_paid =
                  paid_to_pkh(self.outputs, extra.authorized_holder_pkh) >= seller_proceeds
                let royalty_paid =
                  royalty == 0 || paid_to_pkh(self.outputs, extra.organizer_pkh) >= royalty
                seller_paid && royalty_paid
              }
            expect payouts_ok
            expect out_extra.authorized_holder_pkh == buyer_pkh
            out_extra.status == Active
          }

          Redeem -> {
            expect Active = extra.status
            expect
              list.has(self.extra_signatories, extra.organizer_pkh) || list.has(
                self.extra_signatories,
                platform_relayer_pkh,
              )
            expect quantity_of(cont_out.value, own_script_hash, user_name) == 0
            expect out_extra.authorized_holder_pkh == extra.authorized_holder_pkh
            out_extra.status == Redeemed
          }

          RecordMint -> fail
        }
      }

      _ -> fail
    }
}

validator portkey_ticket(
  platform_relayer_pkh: VerificationKeyHash,
  destination_genesis_hash: ByteArray,
) {
  mint(redeemer: MintRedeemer, policy_id: PolicyId, self: Transaction) {
    validate_mint(
      platform_relayer_pkh,
      destination_genesis_hash,
      redeemer,
      policy_id,
      self,
    )
  }

  spend(
    datum_opt: Option<ScriptDatum>,
    redeemer: SpendRedeemer,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    validate_spend(
      platform_relayer_pkh,
      destination_genesis_hash,
      datum_opt,
      redeemer,
      own_ref,
      self,
    )
  }

  else(_) {
    fail
  }
}
