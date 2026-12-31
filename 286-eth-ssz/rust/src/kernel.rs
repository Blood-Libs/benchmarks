use ssz_rs::prelude::*;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, b: &[u8]) -> u64 {
    for &byte in b {
        h = (h ^ (byte as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[derive(Default, Debug, PartialEq, Eq, Clone, SimpleSerialize)]
struct Checkpoint {
    epoch: u64,
    root: Node,
}

#[derive(Default, Debug, PartialEq, Eq, Clone, SimpleSerialize)]
struct BeaconBlockHeader {
    slot: u64,
    proposer_index: u64,
    parent_root: Node,
    state_root: Node,
    body_root: Node,
}

#[derive(Default, Debug, PartialEq, Eq, Clone, SimpleSerialize)]
struct AttestationData {
    slot: u64,
    index: u64,
    beacon_block_root: Node,
    source: Checkpoint,
    target: Checkpoint,
}

#[derive(Default, Debug, PartialEq, Eq, Clone, SimpleSerialize)]
struct Attestation {
    aggregation_bits: Bitlist<2048>,
    data: AttestationData,
    signature: Vector<u8, 96>,
}

#[derive(Default, Debug, PartialEq, Eq, Clone, SimpleSerialize)]
struct DepositChunk {
    index: u64,
    amount: u64,
    pubkey_root: Node,
    withdrawal_credentials: Node,
    valid: bool,
}

#[derive(Default, Debug, PartialEq, Eq, Clone, SimpleSerialize)]
struct ConsensusBundle {
    header: BeaconBlockHeader,
    finalized: Checkpoint,
    attestation: Attestation,
    validator_indices: List<u64, 64>,
    deposits: List<DepositChunk, 16>,
    slashed: bool,
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let n = data.len();
    if n < 16 {
        return None;
    }
    if &data[0..4] != b"SSZ1" {
        return None;
    }
    let count = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    if count == 0 {
        return None;
    }

    let mut pos = 16usize;
    let mut h = FNV_OFFSET;
    let mut enc_buf: Vec<u8> = Vec::with_capacity(4096);

    for _ in 0..count {
        if pos + 4 > n {
            return None;
        }
        let rlen = u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]])
            as usize;
        pos += 4;
        if pos + rlen > n {
            return None;
        }
        let slice = &data[pos..pos + rlen];
        pos += rlen;

        // (1) Decode canonical SSZ container
        let mut bundle = ConsensusBundle::deserialize(slice).ok()?;

        // (2) Full SHA-256 Merkleization (`hash_tree_root`)
        let root = bundle.hash_tree_root().ok()?;

        // (3) Re-encode into reusable buffer & verify byte-for-byte equality
        enc_buf.clear();
        let written = bundle.serialize(&mut enc_buf).ok()?;
        if written != rlen || enc_buf.as_slice() != slice {
            return None;
        }

        h = fold_bytes(h, root.as_ref());
        h = mix(h, written as u64);
    }

    if pos != n {
        return None;
    }

    h = mix(h, count as u64);
    Some(if h == REJECTED { h ^ 1 } else { h })
}

pub fn one_call(data: &[u8]) -> u64 {
    one_call_inner(data).unwrap_or(REJECTED)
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
