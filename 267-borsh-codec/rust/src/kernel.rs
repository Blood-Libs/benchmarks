use borsh::{BorshDeserialize, BorshSerialize};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[derive(BorshDeserialize, BorshSerialize)]
struct SignedBlockChunk {
    height: u64,
    block_hash: [u8; 32],
    timestamp: i64,
    producer_id: String,
    gas_price: Option<u128>,
    fee_ratio: f64,
    actions: Vec<TxAction>,
    metrics: Vec<(String, i64)>,
}

#[derive(BorshDeserialize, BorshSerialize)]
enum TxAction {
    Transfer {
        to: String,
        amount: u128,
        memo: Option<String>,
    },
    FunctionCall {
        method: String,
        args: Vec<u8>,
        gas: u64,
        deposit: u128,
    },
    Stake {
        amount: u128,
        pubkey: [u8; 32],
    },
    CreateAccount {
        name: String,
        init_balance: u64,
    },
    DeleteAccount {
        beneficiary: String,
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

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 4 {
        return REJECTED;
    }
    let rec_count = u32::from_le_bytes([data[0], data[1], data[2], data[3]]) as usize;
    if rec_count == 0 {
        return REJECTED;
    }
    let mut pos: usize = 4;
    let mut h: u64 = FNV_OFFSET;
    let mut enc_buf: Vec<u8> = Vec::with_capacity(4096);

    for _ in 0..rec_count {
        if n - pos < 4 {
            return REJECTED;
        }
        let rec_len = u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
        pos += 4;
        if rec_len == 0 || rec_len > n - pos {
            return REJECTED;
        }
        let rec_bytes = &data[pos..pos + rec_len];
        pos += rec_len;

        let Ok(rec) = borsh::from_slice::<SignedBlockChunk>(rec_bytes) else {
            return REJECTED;
        };

        h = mix(h, rec.height);
        h = fold_bytes(h, &rec.block_hash);
        h = mix(h, rec.timestamp as u64);
        let prod = rec.producer_id.as_bytes();
        h = mix(h, prod.len() as u64);
        h = fold_bytes(h, prod);
        match rec.gas_price {
            Some(gp) => {
                h = mix(h, 1);
                h = mix(h, gp as u64);
                h = mix(h, (gp >> 64) as u64);
            }
            None => {
                h = mix(h, 0);
            }
        }
        h = mix(h, rec.fee_ratio.to_bits());

        h = mix(h, rec.actions.len() as u64);
        for act in &rec.actions {
            match act {
                TxAction::Transfer { to, amount, memo } => {
                    h = mix(h, 0);
                    let tb = to.as_bytes();
                    h = mix(h, tb.len() as u64);
                    h = fold_bytes(h, tb);
                    h = mix(h, *amount as u64);
                    h = mix(h, (*amount >> 64) as u64);
                    match memo {
                        Some(m) => {
                            let mb = m.as_bytes();
                            h = mix(h, 1);
                            h = mix(h, mb.len() as u64);
                            h = fold_bytes(h, mb);
                        }
                        None => {
                            h = mix(h, 0);
                        }
                    }
                }
                TxAction::FunctionCall { method, args, gas, deposit } => {
                    h = mix(h, 1);
                    let mb = method.as_bytes();
                    h = mix(h, mb.len() as u64);
                    h = fold_bytes(h, mb);
                    h = mix(h, args.len() as u64);
                    h = fold_bytes(h, args);
                    h = mix(h, *gas);
                    h = mix(h, *deposit as u64);
                    h = mix(h, (*deposit >> 64) as u64);
                }
                TxAction::Stake { amount, pubkey } => {
                    h = mix(h, 2);
                    h = mix(h, *amount as u64);
                    h = mix(h, (*amount >> 64) as u64);
                    h = fold_bytes(h, pubkey);
                }
                TxAction::CreateAccount { name, init_balance } => {
                    h = mix(h, 3);
                    let nb = name.as_bytes();
                    h = mix(h, nb.len() as u64);
                    h = fold_bytes(h, nb);
                    h = mix(h, *init_balance);
                }
                TxAction::DeleteAccount { beneficiary } => {
                    h = mix(h, 4);
                    let bb = beneficiary.as_bytes();
                    h = mix(h, bb.len() as u64);
                    h = fold_bytes(h, bb);
                }
            }
        }

        h = mix(h, rec.metrics.len() as u64);
        for (k, v) in &rec.metrics {
            let kb = k.as_bytes();
            h = mix(h, kb.len() as u64);
            h = fold_bytes(h, kb);
            h = mix(h, *v as u64);
        }

        enc_buf.clear();
        if borsh::to_writer(&mut enc_buf, &rec).is_err() {
            return REJECTED;
        }
        if enc_buf.as_slice() != rec_bytes {
            return REJECTED;
        }
        h = mix(h, enc_buf.len() as u64);
        h = fold_bytes(h, &enc_buf);
    }

    if pos != n {
        return REJECTED;
    }
    h = mix(h, rec_count as u64);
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
