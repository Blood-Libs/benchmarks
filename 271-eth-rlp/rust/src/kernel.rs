use alloy_rlp::{Bytes, Decodable, Encodable, RlpDecodable, RlpEncodable};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn mix_u128(h: u64, v: u128) -> u64 {
    mix(mix(h, (v >> 64) as u64), v as u64)
}

#[inline(always)]
fn fold_bytes(mut h: u64, bytes: &[u8]) -> u64 {
    for &b in bytes {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[derive(RlpEncodable, RlpDecodable)]
struct BlockHeader {
    parent_hash: [u8; 32],
    ommers_hash: [u8; 32],
    beneficiary: [u8; 20],
    state_root: [u8; 32],
    tx_root: [u8; 32],
    receipts_root: [u8; 32],
    number: u64,
    gas_limit: u64,
    gas_used: u64,
    timestamp: u64,
    extra_data: Bytes,
    base_fee: u128,
}

#[derive(RlpEncodable, RlpDecodable)]
struct AccessListItem {
    address: [u8; 20],
    storage_keys: Vec<[u8; 32]>,
}

#[derive(RlpEncodable, RlpDecodable)]
struct Eip1559Tx {
    chain_id: u64,
    nonce: u64,
    max_priority_fee: u128,
    max_fee: u128,
    gas_limit: u64,
    to: [u8; 20],
    value: u128,
    input: Bytes,
    access_list: Vec<AccessListItem>,
}

#[derive(RlpEncodable, RlpDecodable)]
struct EthBlockEnvelope {
    header: BlockHeader,
    txs: Vec<Eip1559Tx>,
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let mut h: u64 = FNV_OFFSET;
    let mut env_count: u64 = 0;
    let mut tx_count: u64 = 0;
    let mut al_item_count: u64 = 0;
    let mut slot_count: u64 = 0;

    let mut cursor: &[u8] = data;
    let mut out_buf: Vec<u8> = Vec::with_capacity(4096);

    while !cursor.is_empty() {
        let before = cursor;
        let Ok(env) = EthBlockEnvelope::decode(&mut cursor) else {
            return REJECTED;
        };
        let consumed = before.len() - cursor.len();
        let orig_slice = &before[..consumed];
        env_count += 1;

        let hdr = &env.header;
        h = fold_bytes(h, &hdr.parent_hash);
        h = fold_bytes(h, &hdr.ommers_hash);
        h = fold_bytes(h, &hdr.beneficiary);
        h = fold_bytes(h, &hdr.state_root);
        h = fold_bytes(h, &hdr.tx_root);
        h = fold_bytes(h, &hdr.receipts_root);
        h = mix(h, hdr.number);
        h = mix(h, hdr.gas_limit);
        h = mix(h, hdr.gas_used);
        h = mix(h, hdr.timestamp);
        h = mix(h, hdr.extra_data.len() as u64);
        h = fold_bytes(h, &hdr.extra_data);
        h = mix_u128(h, hdr.base_fee);

        h = mix(h, env.txs.len() as u64);
        for tx in &env.txs {
            tx_count += 1;
            h = mix(h, tx.chain_id);
            h = mix(h, tx.nonce);
            h = mix_u128(h, tx.max_priority_fee);
            h = mix_u128(h, tx.max_fee);
            h = mix(h, tx.gas_limit);
            h = fold_bytes(h, &tx.to);
            h = mix_u128(h, tx.value);
            h = mix(h, tx.input.len() as u64);
            h = fold_bytes(h, &tx.input);
            h = mix(h, tx.access_list.len() as u64);
            for item in &tx.access_list {
                al_item_count += 1;
                h = fold_bytes(h, &item.address);
                h = mix(h, item.storage_keys.len() as u64);
                for key in &item.storage_keys {
                    slot_count += 1;
                    h = fold_bytes(h, key);
                }
            }
        }

        out_buf.clear();
        env.encode(&mut out_buf);
        if out_buf.as_slice() != orig_slice {
            return REJECTED;
        }
        h = mix(h, out_buf.len() as u64);
        h = fold_bytes(h, &out_buf);
    }

    if env_count == 0 {
        return REJECTED;
    }
    h = mix(h, env_count);
    h = mix(h, tx_count);
    h = mix(h, al_item_count);
    h = mix(h, slot_count);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let s = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s ^ i);
    }
    h
}
