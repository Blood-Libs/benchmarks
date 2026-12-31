use pem::{encode_config, parse_many, EncodeConfig, LineEnding};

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

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let pems = match parse_many(data) {
        Ok(v) => v,
        Err(_) => return REJECTED,
    };
    if pems.is_empty() {
        return REJECTED;
    }

    let cfg_lf = EncodeConfig::new().set_line_ending(LineEnding::LF);
    let cfg_crlf = EncodeConfig::new().set_line_ending(LineEnding::CRLF);

    let mut h: u64 = FNV_OFFSET;
    let mut total_der: u64 = 0;
    let mut total_enc: u64 = 0;

    for (idx, p) in pems.iter().enumerate() {
        let tag = p.tag().as_bytes();
        h = mix(h, tag.len() as u64);
        h = fold_bytes(h, tag);

        let mut hdr_count: u64 = 0;
        for (k, v) in p.headers().iter() {
            hdr_count += 1;
            let kb = k.as_bytes();
            let vb = v.as_bytes();
            h = mix(h, kb.len() as u64);
            h = fold_bytes(h, kb);
            h = mix(h, vb.len() as u64);
            h = fold_bytes(h, vb);
        }
        h = mix(h, hdr_count);

        let der = p.contents();
        total_der += der.len() as u64;
        h = mix(h, der.len() as u64);
        h = fold_bytes(h, der);

        let cfg = if (idx & 1) == 0 { cfg_lf } else { cfg_crlf };
        let encoded = encode_config(p, cfg);
        let enc_bytes = encoded.as_bytes();
        total_enc += enc_bytes.len() as u64;
        h = mix(h, enc_bytes.len() as u64);
        h = fold_bytes(h, enc_bytes);
    }

    h = mix(h, pems.len() as u64);
    h = mix(h, total_der);
    h = mix(h, total_enc);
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
