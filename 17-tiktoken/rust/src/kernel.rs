use std::collections::HashSet;
use tiktoken::{CoreBPE, Rank};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

const CL100K_PAT_STR: &str = r"'(?i:[sdmt]|ll|ve|re)|[^\r\n\p{L}\p{N}]?+\p{L}++|\p{N}{1,3}+| ?[^\s\p{L}\p{N}]++[\r\n]*+|\s++$|\s*[\r\n]|\s+(?!\S)|\s";

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn b64_val(b: u8) -> Option<u8> {
    match b {
        b'A'..=b'Z' => Some(b - b'A'),
        b'a'..=b'z' => Some(b - b'a' + 26),
        b'0'..=b'9' => Some(b - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

fn decode_base64(input: &[u8]) -> Option<Vec<u8>> {
    if input.is_empty() || input.len() % 4 != 0 {
        return None;
    }
    let chunks_len = input.len() / 4;
    let mut out = Vec::with_capacity(chunks_len * 3);
    for (ci, c) in input.chunks_exact(4).enumerate() {
        let a = b64_val(c[0])?;
        let b = b64_val(c[1])?;
        if c[2] == b'=' {
            if c[3] != b'=' || ci + 1 != chunks_len || (b & 0x0f) != 0 {
                return None;
            }
            out.push((a << 2) | (b >> 4));
        } else if c[3] == b'=' {
            if ci + 1 != chunks_len {
                return None;
            }
            let d = b64_val(c[2])?;
            if (d & 0x03) != 0 {
                return None;
            }
            out.push((a << 2) | (b >> 4));
            out.push((b << 4) | (d >> 2));
        } else {
            let d = b64_val(c[2])?;
            let e = b64_val(c[3])?;
            out.push((a << 2) | (b >> 4));
            out.push((b << 4) | (d >> 2));
            out.push((d << 6) | e);
        }
    }
    Some(out)
}

fn parse_tiktoken_vocab(vocab_str: &str) -> Option<Vec<(Vec<u8>, Rank)>> {
    let mut entries: Vec<(Vec<u8>, Rank)> = Vec::new();
    let mut seen_tokens: HashSet<Vec<u8>> = HashSet::new();
    let mut seen_ranks: HashSet<Rank> = HashSet::new();

    for raw_line in vocab_str.split('\n') {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line).trim_matches([' ', '\t']);
        if line.is_empty() {
            continue;
        }
        let mut parts = line.split(|c| c == ' ' || c == '\t').filter(|p| !p.is_empty());
        let b64_part = parts.next()?;
        let rank_part = parts.next()?;
        if parts.next().is_some() {
            return None;
        }
        let token_bytes = decode_base64(b64_part.as_bytes())?;
        if token_bytes.is_empty() {
            return None;
        }
        let rank: Rank = rank_part.parse::<u32>().ok()?;
        if rank == Rank::MAX {
            return None;
        }
        if !seen_tokens.insert(token_bytes.clone()) || !seen_ranks.insert(rank) {
            return None;
        }
        entries.push((token_bytes, rank));
    }

    if entries.is_empty() {
        return None;
    }
    Some(entries)
}

pub fn one_call(data: &[u8]) -> u64 {
    let sep = match data.iter().position(|&b| b == 0) {
        Some(i) => i,
        None => return REJECTED,
    };
    if sep == 0 || sep + 1 >= data.len() {
        return REJECTED;
    }

    let vocab_str = match std::str::from_utf8(&data[..sep]) {
        Ok(s) => s,
        Err(_) => return REJECTED,
    };
    let encoder = match parse_tiktoken_vocab(vocab_str) {
        Some(e) => e,
        None => return REJECTED,
    };

    let specials = [
        ("<|endoftext|>".to_string(), 100257u32),
        ("<|fim_prefix|>".to_string(), 100258u32),
    ];

    let bpe = match CoreBPE::new::<_, _, std::iter::Empty<(String, (u32, u32))>>(
        encoder,
        specials,
        CL100K_PAT_STR,
    ) {
        Ok(b) => b,
        Err(_) => return REJECTED,
    };

    let prompts: Vec<&[u8]> = data[sep + 1..]
        .split(|&b| b == 0x1e)
        .filter(|s| !s.is_empty())
        .collect();

    let prompt_count = prompts.len();
    if prompt_count == 0 {
        return REJECTED;
    }
    let ordinary_limit = if prompt_count > 16 {
        prompt_count - 16
    } else {
        prompt_count / 2
    };

    let mut h = FNV_OFFSET;
    for (pi, raw) in prompts.iter().enumerate() {
        let prompt = match std::str::from_utf8(raw) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let tokens = if pi < ordinary_limit {
            bpe.encode_ordinary(prompt)
        } else {
            bpe.encode_with_special_tokens(prompt)
        };
        h = mix(h, tokens.len() as u64);
        for &tok in &tokens {
            h = mix(h, tok as u64);
        }
    }

    mix(h, prompt_count as u64)
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let seed64 = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ seed64 ^ i);
    }
    h
}
