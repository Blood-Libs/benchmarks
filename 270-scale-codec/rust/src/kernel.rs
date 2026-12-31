use parity_scale_codec::{Compact, Decode, DecodeAll, Encode, OptionBool};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[derive(Encode, Decode)]
struct SignedExtrinsicBatch {
    #[codec(compact)]
    block_number: u32,
    parent_hash: [u8; 32],
    #[codec(compact)]
    timestamp: u64,
    #[codec(compact)]
    total_issuance: u128,
    is_finalized: OptionBool,
    dispatch_outcome: Result<u64, u16>,
    runtime_spec: String,
    calls: Vec<CallVariant>,
}

#[derive(Encode, Decode)]
enum CallVariant {
    BalancesTransfer {
        dest: [u8; 32],
        #[codec(compact)]
        value: u128,
        keep_alive: bool,
    },
    StakingBond {
        controller: [u8; 32],
        #[codec(compact)]
        amount: u128,
        payee_tag: u8,
    },
    UtilityBatch {
        tags: Vec<u32>,
        payload: Vec<u8>,
    },
    SystemRemark {
        note: String,
        flags: OptionBool,
    },
    GovernanceVote {
        #[codec(compact)]
        poll_index: u32,
        aye: bool,
        conviction: u8,
        #[codec(compact)]
        balance: u128,
    },
}

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, bytes: &[u8]) -> u64 {
    for &b in bytes {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn option_bool_code(v: OptionBool) -> u64 {
    match v.0 {
        None => 0,
        Some(true) => 1,
        Some(false) => 2,
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let mut outer: &[u8] = data;
    let Ok(Compact(record_count_u32)) = Compact::<u32>::decode(&mut outer) else {
        return REJECTED;
    };
    let record_count = record_count_u32 as u64;
    if record_count == 0 {
        return REJECTED;
    }

    let mut h = mix(FNV_OFFSET, record_count);
    let mut total_calls: u64 = 0;
    let mut total_reencoded_bytes: u64 = 0;
    let mut enc_buf: Vec<u8> = Vec::with_capacity(2048);

    for _ in 0..record_count {
        let Ok(Compact(rec_len_u32)) = Compact::<u32>::decode(&mut outer) else {
            return REJECTED;
        };
        let rec_len = rec_len_u32 as usize;
        if rec_len > outer.len() {
            return REJECTED;
        }
        let rec_bytes = &outer[..rec_len];
        outer = &outer[rec_len..];

        let mut slice: &[u8] = rec_bytes;
        let Ok(rec) = SignedExtrinsicBatch::decode_all(&mut slice) else {
            return REJECTED;
        };

        h = mix(h, rec.block_number as u64);
        h = fold_bytes(h, &rec.parent_hash);
        h = mix(h, rec.timestamp);
        h = mix(h, rec.total_issuance as u64);
        h = mix(h, (rec.total_issuance >> 64) as u64);
        h = mix(h, option_bool_code(rec.is_finalized));
        match rec.dispatch_outcome {
            Ok(w) => {
                h = mix(h, 0);
                h = mix(h, w);
            }
            Err(e) => {
                h = mix(h, 1);
                h = mix(h, e as u64);
            }
        }
        let spec_bytes = rec.runtime_spec.as_bytes();
        h = mix(h, spec_bytes.len() as u64);
        h = fold_bytes(h, spec_bytes);
        let n_calls = rec.calls.len() as u64;
        h = mix(h, n_calls);
        total_calls += n_calls;

        for call in &rec.calls {
            match call {
                CallVariant::BalancesTransfer {
                    dest,
                    value,
                    keep_alive,
                } => {
                    h = mix(h, 0);
                    h = fold_bytes(h, dest);
                    h = mix(h, *value as u64);
                    h = mix(h, (*value >> 64) as u64);
                    h = mix(h, if *keep_alive { 1 } else { 0 });
                }
                CallVariant::StakingBond {
                    controller,
                    amount,
                    payee_tag,
                } => {
                    h = mix(h, 1);
                    h = fold_bytes(h, controller);
                    h = mix(h, *amount as u64);
                    h = mix(h, (*amount >> 64) as u64);
                    h = mix(h, *payee_tag as u64);
                }
                CallVariant::UtilityBatch { tags, payload } => {
                    h = mix(h, 2);
                    h = mix(h, tags.len() as u64);
                    for &t in tags {
                        h = mix(h, t as u64);
                    }
                    h = mix(h, payload.len() as u64);
                    h = fold_bytes(h, payload);
                }
                CallVariant::SystemRemark { note, flags } => {
                    let nb = note.as_bytes();
                    h = mix(h, 3);
                    h = mix(h, nb.len() as u64);
                    h = fold_bytes(h, nb);
                    h = mix(h, option_bool_code(*flags));
                }
                CallVariant::GovernanceVote {
                    poll_index,
                    aye,
                    conviction,
                    balance,
                } => {
                    h = mix(h, 4);
                    h = mix(h, *poll_index as u64);
                    h = mix(h, if *aye { 1 } else { 0 });
                    h = mix(h, *conviction as u64);
                    h = mix(h, *balance as u64);
                    h = mix(h, (*balance >> 64) as u64);
                }
            }
        }

        enc_buf.clear();
        rec.encode_to(&mut enc_buf);
        if enc_buf.as_slice() != rec_bytes {
            return REJECTED;
        }
        let wlen = enc_buf.len() as u64;
        total_reencoded_bytes += wlen;
        h = mix(h, wlen);
        h = fold_bytes(h, &enc_buf);
    }

    if !outer.is_empty() {
        return REJECTED;
    }

    h = mix(h, total_calls);
    h = mix(h, total_reencoded_bytes);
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
