use ethabi::{decode, encode, long_signature, short_signature, ParamType, Token, Uint};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;
const MAX_BATCH_ITEMS: usize = 16;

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

#[inline(always)]
fn fold_len_bytes(h: u64, b: &[u8]) -> u64 {
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline(always)]
fn fold_u256(h: u64, u: Uint) -> u64 {
    let bytes: [u8; 32] = u.into();
    fold_bytes(h, &bytes)
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let n = data.len();
    if n < 16 {
        return None;
    }
    if &data[0..4] != b"ABI1" {
        return None;
    }
    let count = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    if count == 0 {
        return None;
    }

    // Build canonical ABI ParamType schemas once (identical to Blood `eth_abi` side)
    let s0 = [ParamType::Address, ParamType::Uint(256)];
    let s0_evt = [ParamType::Address, ParamType::Address, ParamType::Uint(256)];
    let s1 = [
        ParamType::Address,
        ParamType::Address,
        ParamType::Uint(256),
        ParamType::Bytes,
    ];
    let s2 = [ParamType::Tuple(vec![
        ParamType::Address,
        ParamType::Address,
        ParamType::Uint(24),
        ParamType::Address,
        ParamType::Uint(256),
        ParamType::Uint(256),
        ParamType::Uint(256),
        ParamType::Uint(160),
    ])];
    let s3 = [ParamType::Uint(256), ParamType::Array(Box::new(ParamType::Bytes))];
    let s4 = [
        ParamType::String,
        ParamType::Array(Box::new(ParamType::Tuple(vec![
            ParamType::Address,
            ParamType::Int(256),
            ParamType::FixedBytes(32),
            ParamType::Bool,
        ]))),
        ParamType::FixedBytes(16),
        ParamType::Bytes,
    ];
    let s5 = [
        ParamType::Tuple(vec![
            ParamType::Address,
            ParamType::String,
            ParamType::FixedArray(Box::new(ParamType::Uint(256)), 3),
            ParamType::Int(24),
            ParamType::FixedBytes(4),
        ]),
        ParamType::FixedArray(Box::new(ParamType::String), 2),
        ParamType::Array(Box::new(ParamType::Uint(256))),
    ];

    let mut pos = 16usize;
    let mut h = FNV_OFFSET;

    for _ in 0..count {
        if pos + 5 > n {
            return None;
        }
        let kind = data[pos];
        let rlen = u32::from_le_bytes([
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
            data[pos + 4],
        ]) as usize;
        pos += 5;
        if rlen < 4 || rlen > 4096 || pos + rlen > n {
            return None;
        }
        let calldata = &data[pos..pos + rlen];
        pos += rlen;
        let got_sel = &calldata[0..4];
        let args = &calldata[4..];

        h = mix(h, kind as u64);

        let reenc: Vec<u8> = match kind {
            0 => {
                // Profile 0: ERC-20 transfer(address,uint256) + Transfer event topic0
                let sel = short_signature("transfer", &s0);
                if got_sel != sel.as_slice() {
                    return None;
                }
                let topic0 = long_signature("Transfer", &s0_evt);
                let tokens = decode(&s0, args).ok()?;
                if tokens.len() != 2 {
                    return None;
                }
                let to = match &tokens[0] {
                    Token::Address(a) => *a,
                    _ => return None,
                };
                let amount = match &tokens[1] {
                    Token::Uint(u) => *u,
                    _ => return None,
                };

                h = fold_bytes(h, &sel);
                h = fold_bytes(h, topic0.as_ref());
                h = fold_bytes(h, to.as_ref());
                h = fold_u256(h, amount);

                encode(&tokens)
            }
            1 => {
                // Profile 1: ERC-721 safeTransferFrom(address,address,uint256,bytes)
                let sel = short_signature("safeTransferFrom", &s1);
                if got_sel != sel.as_slice() {
                    return None;
                }
                let tokens = decode(&s1, args).ok()?;
                if tokens.len() != 4 {
                    return None;
                }
                let from = match &tokens[0] {
                    Token::Address(a) => *a,
                    _ => return None,
                };
                let to = match &tokens[1] {
                    Token::Address(a) => *a,
                    _ => return None,
                };
                let token_id = match &tokens[2] {
                    Token::Uint(u) => *u,
                    _ => return None,
                };
                let payload = match &tokens[3] {
                    Token::Bytes(b) => b.as_slice(),
                    _ => return None,
                };

                h = fold_bytes(h, &sel);
                h = fold_bytes(h, from.as_ref());
                h = fold_bytes(h, to.as_ref());
                h = fold_u256(h, token_id);
                h = fold_len_bytes(h, payload);

                encode(&tokens)
            }
            2 => {
                // Profile 2: Uniswap V3 exactInputSingle((address,address,uint24,address,uint256,uint256,uint256,uint160))
                let sel = short_signature("exactInputSingle", &s2);
                if got_sel != sel.as_slice() {
                    return None;
                }
                let tokens = decode(&s2, args).ok()?;
                if tokens.len() != 1 {
                    return None;
                }
                let fields = match &tokens[0] {
                    Token::Tuple(f) if f.len() == 8 => f,
                    _ => return None,
                };
                let token_in = match &fields[0] {
                    Token::Address(a) => *a,
                    _ => return None,
                };
                let token_out = match &fields[1] {
                    Token::Address(a) => *a,
                    _ => return None,
                };
                let fee = match &fields[2] {
                    Token::Uint(u) => *u,
                    _ => return None,
                };
                let recipient = match &fields[3] {
                    Token::Address(a) => *a,
                    _ => return None,
                };
                let deadline = match &fields[4] {
                    Token::Uint(u) => *u,
                    _ => return None,
                };
                let amount_in = match &fields[5] {
                    Token::Uint(u) => *u,
                    _ => return None,
                };
                let amount_out_min = match &fields[6] {
                    Token::Uint(u) => *u,
                    _ => return None,
                };
                let sqrt_limit = match &fields[7] {
                    Token::Uint(u) => *u,
                    _ => return None,
                };

                h = fold_bytes(h, &sel);
                h = fold_bytes(h, token_in.as_ref());
                h = fold_bytes(h, token_out.as_ref());
                h = fold_u256(h, fee);
                h = fold_bytes(h, recipient.as_ref());
                h = fold_u256(h, deadline);
                h = fold_u256(h, amount_in);
                h = fold_u256(h, amount_out_min);
                h = fold_u256(h, sqrt_limit);

                encode(&tokens)
            }
            3 => {
                // Profile 3: SwapRouter02 multicall(uint256,bytes[])
                let sel = short_signature("multicall", &s3);
                if got_sel != sel.as_slice() {
                    return None;
                }
                let tokens = decode(&s3, args).ok()?;
                if tokens.len() != 2 {
                    return None;
                }
                let deadline = match &tokens[0] {
                    Token::Uint(u) => *u,
                    _ => return None,
                };
                let calls = match &tokens[1] {
                    Token::Array(arr) => arr,
                    _ => return None,
                };
                if calls.len() > MAX_BATCH_ITEMS {
                    return None;
                }

                h = fold_bytes(h, &sel);
                h = fold_u256(h, deadline);
                h = mix(h, calls.len() as u64);
                for item in calls {
                    let sub = match item {
                        Token::Bytes(b) => b.as_slice(),
                        _ => return None,
                    };
                    h = fold_len_bytes(h, sub);
                }

                encode(&tokens)
            }
            4 => {
                // Profile 4: DeFi batchOrder(string,(address,int256,bytes32,bool)[],bytes16,bytes)
                let sel = short_signature("batchOrder", &s4);
                if got_sel != sel.as_slice() {
                    return None;
                }
                let tokens = decode(&s4, args).ok()?;
                if tokens.len() != 4 {
                    return None;
                }
                let memo = match &tokens[0] {
                    Token::String(s) => s.as_bytes(),
                    _ => return None,
                };
                let orders = match &tokens[1] {
                    Token::Array(arr) => arr,
                    _ => return None,
                };
                if orders.len() > MAX_BATCH_ITEMS {
                    return None;
                }
                let tag16 = match &tokens[2] {
                    Token::FixedBytes(b) if b.len() == 16 => b.as_slice(),
                    _ => return None,
                };
                let sig = match &tokens[3] {
                    Token::Bytes(b) => b.as_slice(),
                    _ => return None,
                };

                h = fold_bytes(h, &sel);
                h = fold_len_bytes(h, memo);
                h = mix(h, orders.len() as u64);
                for item in orders {
                    let fields = match item {
                        Token::Tuple(f) if f.len() == 4 => f,
                        _ => return None,
                    };
                    let maker = match &fields[0] {
                        Token::Address(a) => *a,
                        _ => return None,
                    };
                    let delta = match &fields[1] {
                        Token::Int(x) => *x,
                        _ => return None,
                    };
                    let hash32 = match &fields[2] {
                        Token::FixedBytes(b) if b.len() == 32 => b.as_slice(),
                        _ => return None,
                    };
                    let is_buy = match &fields[3] {
                        Token::Bool(b) => *b,
                        _ => return None,
                    };
                    h = fold_bytes(h, maker.as_ref());
                    h = fold_u256(h, delta);
                    h = fold_bytes(h, hash32);
                    h = mix(h, if is_buy { 1 } else { 0 });
                }
                h = fold_len_bytes(h, tag16);
                h = fold_len_bytes(h, sig);

                encode(&tokens)
            }
            5 => {
                // Profile 5: settleVault((address,string,uint256[3],int24,bytes4),string[2],uint256[])
                let sel = short_signature("settleVault", &s5);
                if got_sel != sel.as_slice() {
                    return None;
                }
                let tokens = decode(&s5, args).ok()?;
                if tokens.len() != 3 {
                    return None;
                }
                let vfields = match &tokens[0] {
                    Token::Tuple(f) if f.len() == 5 => f,
                    _ => return None,
                };
                let vault = match &vfields[0] {
                    Token::Address(a) => *a,
                    _ => return None,
                };
                let label = match &vfields[1] {
                    Token::String(s) => s.as_bytes(),
                    _ => return None,
                };
                let reserves = match &vfields[2] {
                    Token::FixedArray(a) if a.len() == 3 => a,
                    _ => return None,
                };
                let res0 = match &reserves[0] {
                    Token::Uint(u) => *u,
                    _ => return None,
                };
                let res1 = match &reserves[1] {
                    Token::Uint(u) => *u,
                    _ => return None,
                };
                let res2 = match &reserves[2] {
                    Token::Uint(u) => *u,
                    _ => return None,
                };
                let tick = match &vfields[3] {
                    Token::Int(x) => *x,
                    _ => return None,
                };
                let code4 = match &vfields[4] {
                    Token::FixedBytes(b) if b.len() == 4 => b.as_slice(),
                    _ => return None,
                };

                let notes = match &tokens[1] {
                    Token::FixedArray(a) if a.len() == 2 => a,
                    _ => return None,
                };
                let note0 = match &notes[0] {
                    Token::String(s) => s.as_bytes(),
                    _ => return None,
                };
                let note1 = match &notes[1] {
                    Token::String(s) => s.as_bytes(),
                    _ => return None,
                };

                let amts = match &tokens[2] {
                    Token::Array(a) => a,
                    _ => return None,
                };
                if amts.len() > MAX_BATCH_ITEMS {
                    return None;
                }

                h = fold_bytes(h, &sel);
                h = fold_bytes(h, vault.as_ref());
                h = fold_len_bytes(h, label);
                h = fold_u256(h, res0);
                h = fold_u256(h, res1);
                h = fold_u256(h, res2);
                h = fold_u256(h, tick);
                h = fold_len_bytes(h, code4);
                h = fold_len_bytes(h, note0);
                h = fold_len_bytes(h, note1);
                h = mix(h, amts.len() as u64);
                for item in amts {
                    let a = match item {
                        Token::Uint(u) => *u,
                        _ => return None,
                    };
                    h = fold_u256(h, a);
                }

                encode(&tokens)
            }
            _ => return None,
        };

        let written = reenc.len() + 4;
        if written != rlen || reenc.as_slice() != args {
            return None;
        }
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
