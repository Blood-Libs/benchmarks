use weezl::decode::Decoder;
use weezl::encode::Encoder;
use weezl::{BitOrder, LzwStatus};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

const COMP_BUF_LEN: usize = 131_072;
const OUT_BUF_LEN: usize = 65_600;

struct CodecSet {
    enc_lsb8: Encoder,
    dec_lsb8: Decoder,
    enc_lsb4: Encoder,
    dec_lsb4: Decoder,
    enc_msb8: Encoder,
    dec_msb8: Decoder,
    enc_tiff8: Encoder,
    dec_tiff8: Decoder,
    comp_buf: Vec<u8>,
    out_buf: Vec<u8>,
}

impl CodecSet {
    fn new() -> Self {
        CodecSet {
            enc_lsb8: Encoder::new(BitOrder::Lsb, 8),
            dec_lsb8: Decoder::new(BitOrder::Lsb, 8),
            enc_lsb4: Encoder::new(BitOrder::Lsb, 4),
            dec_lsb4: Decoder::new(BitOrder::Lsb, 4),
            enc_msb8: Encoder::new(BitOrder::Msb, 8),
            dec_msb8: Decoder::new(BitOrder::Msb, 8),
            enc_tiff8: Encoder::with_tiff_size_switch(BitOrder::Msb, 8),
            dec_tiff8: Decoder::with_tiff_size_switch(BitOrder::Msb, 8),
            comp_buf: vec![0u8; COMP_BUF_LEN],
            out_buf: vec![0u8; OUT_BUF_LEN],
        }
    }
}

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
fn read_u32_le(data: &[u8], pos: usize) -> usize {
    u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize
}

#[inline]
fn encode_with(enc: &mut Encoder, raw: &[u8], dst: &mut [u8]) -> Option<usize> {
    enc.reset();
    enc.finish();
    let mut in_pos = 0usize;
    let mut out_pos = 0usize;
    let max_steps = raw.len().saturating_add(dst.len()).saturating_add(64);
    for _ in 0..max_steps {
        let res = enc.encode_bytes(&raw[in_pos..], &mut dst[out_pos..]);
        in_pos += res.consumed_in;
        out_pos += res.consumed_out;
        match res.status {
            Ok(LzwStatus::Done) => return if out_pos > 0 { Some(out_pos) } else { None },
            Ok(LzwStatus::Ok) => {
                if out_pos > dst.len() {
                    return None;
                }
            }
            Ok(LzwStatus::NoProgress) | Err(_) => return None,
        }
    }
    None
}

#[inline]
fn decode_with(dec: &mut Decoder, comp: &[u8], dst: &mut [u8]) -> Option<usize> {
    dec.reset();
    let mut in_pos = 0usize;
    let mut out_pos = 0usize;
    let max_steps = comp.len().saturating_add(dst.len()).saturating_add(64);
    for _ in 0..max_steps {
        let res = dec.decode_bytes(&comp[in_pos..], &mut dst[out_pos..]);
        in_pos += res.consumed_in;
        out_pos += res.consumed_out;
        match res.status {
            Ok(LzwStatus::Done) => return Some(out_pos),
            Ok(LzwStatus::Ok) => {
                if out_pos > dst.len() {
                    return None;
                }
            }
            Ok(LzwStatus::NoProgress) | Err(_) => return None,
        }
    }
    None
}

fn roundtrip_item(
    cs: &mut CodecSet,
    order: u8,
    min_size: u8,
    tiff: u8,
    raw: &[u8],
) -> Option<usize> {
    let clen = match (order, min_size, tiff) {
        (0, 8, 0) => encode_with(&mut cs.enc_lsb8, raw, &mut cs.comp_buf)?,
        (0, 4, 0) => encode_with(&mut cs.enc_lsb4, raw, &mut cs.comp_buf)?,
        (1, 8, 0) => encode_with(&mut cs.enc_msb8, raw, &mut cs.comp_buf)?,
        (1, 8, 1) => encode_with(&mut cs.enc_tiff8, raw, &mut cs.comp_buf)?,
        _ => return None,
    };
    let comp_view = &cs.comp_buf[..clen];
    let dlen = match (order, min_size, tiff) {
        (0, 8, 0) => decode_with(&mut cs.dec_lsb8, comp_view, &mut cs.out_buf)?,
        (0, 4, 0) => decode_with(&mut cs.dec_lsb4, comp_view, &mut cs.out_buf)?,
        (1, 8, 0) => decode_with(&mut cs.dec_msb8, comp_view, &mut cs.out_buf)?,
        (1, 8, 1) => decode_with(&mut cs.dec_tiff8, comp_view, &mut cs.out_buf)?,
        _ => return None,
    };
    if dlen != raw.len() || &cs.out_buf[..dlen] != raw {
        return None;
    }
    Some(dlen)
}

fn decode_item(
    cs: &mut CodecSet,
    order: u8,
    min_size: u8,
    tiff: u8,
    comp: &[u8],
    expect_len: usize,
) -> Option<usize> {
    let dlen = match (order, min_size, tiff) {
        (0, 8, 0) => decode_with(&mut cs.dec_lsb8, comp, &mut cs.out_buf)?,
        (0, 4, 0) => decode_with(&mut cs.dec_lsb4, comp, &mut cs.out_buf)?,
        (1, 8, 0) => decode_with(&mut cs.dec_msb8, comp, &mut cs.out_buf)?,
        (1, 8, 1) => decode_with(&mut cs.dec_tiff8, comp, &mut cs.out_buf)?,
        _ => return None,
    };
    if dlen != expect_len {
        return None;
    }
    Some(dlen)
}

fn one_call_with(data: &[u8], cs: &mut CodecSet) -> u64 {
    let n = data.len();
    if n < 12 {
        return REJECTED;
    }
    if &data[0..4] != b"WLZW" {
        return REJECTED;
    }
    let rt_count = read_u32_le(data, 4);
    let dec_count = read_u32_le(data, 8);
    if rt_count == 0 || dec_count == 0 {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut pos = 12usize;

    // Part 1: Encode + Decode roundtrip verification
    for _ in 0..rt_count {
        if n - pos < 8 {
            return REJECTED;
        }
        let order = data[pos];
        let min_size = data[pos + 1];
        let tiff = data[pos + 2];
        let raw_len = read_u32_le(data, pos + 4);
        pos += 8;
        if raw_len == 0 || raw_len > OUT_BUF_LEN - 64 || raw_len > n - pos {
            return REJECTED;
        }
        let raw = &data[pos..pos + raw_len];
        pos += raw_len;

        let Some(dlen) = roundtrip_item(cs, order, min_size, tiff, raw) else {
            return REJECTED;
        };
        h = mix(h, dlen as u64);
        h = fold_bytes(h, &cs.out_buf[..dlen]);
    }

    // Part 2: Canonical pre-encoded LZW stream decoding
    for _ in 0..dec_count {
        if n - pos < 12 {
            return REJECTED;
        }
        let order = data[pos];
        let min_size = data[pos + 1];
        let tiff = data[pos + 2];
        let expect_len = read_u32_le(data, pos + 4);
        let comp_len = read_u32_le(data, pos + 8);
        pos += 12;
        if expect_len == 0 || expect_len > OUT_BUF_LEN - 64 || comp_len == 0 || comp_len > n - pos {
            return REJECTED;
        }
        let comp = &data[pos..pos + comp_len];
        pos += comp_len;

        let Some(dlen) = decode_item(cs, order, min_size, tiff, comp, expect_len) else {
            return REJECTED;
        };
        h = mix(h, dlen as u64);
        h = fold_bytes(h, &cs.out_buf[..dlen]);
    }

    if pos != n {
        return REJECTED;
    }
    h = mix(h, rt_count as u64);
    h = mix(h, dec_count as u64);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn one_call(data: &[u8]) -> u64 {
    let mut cs = CodecSet::new();
    one_call_with(data, &mut cs)
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut cs = CodecSet::new();
    let mut h: u64 = 0;
    let seed64 = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call_with(data, &mut cs);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ seed64 ^ i);
    }
    h
}
