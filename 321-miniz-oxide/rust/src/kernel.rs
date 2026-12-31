use miniz_oxide::deflate::core::{
    CompressorOxide, TDEFLFlush, TDEFLStatus, compress, create_comp_flags_from_zip_params,
};
use miniz_oxide::inflate::TINFLStatus;
use miniz_oxide::inflate::core::{DecompressorOxide, decompress, inflate_flags};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

const OUT_BUF_LEN: usize = 65_536;
const COMP_BUF_LEN: usize = 131_072;

struct BenchState {
    decomp: Box<DecompressorOxide>,
    comp_raw_1: Box<CompressorOxide>,
    comp_zlib_1: Box<CompressorOxide>,
    comp_raw_6: Box<CompressorOxide>,
    comp_zlib_6: Box<CompressorOxide>,
    comp_buf: Vec<u8>,
    out_buf: Vec<u8>,
}

impl BenchState {
    fn new() -> Self {
        BenchState {
            decomp: Box::new(DecompressorOxide::new()),
            comp_raw_1: Box::new(CompressorOxide::new(create_comp_flags_from_zip_params(
                1, 0, 0,
            ))),
            comp_zlib_1: Box::new(CompressorOxide::new(create_comp_flags_from_zip_params(
                1, 1, 0,
            ))),
            comp_raw_6: Box::new(CompressorOxide::new(create_comp_flags_from_zip_params(
                6, 0, 0,
            ))),
            comp_zlib_6: Box::new(CompressorOxide::new(create_comp_flags_from_zip_params(
                6, 1, 0,
            ))),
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
fn read_u32_le(data: &[u8], at: usize) -> usize {
    u32::from_le_bytes([data[at], data[at + 1], data[at + 2], data[at + 3]]) as usize
}

#[inline]
fn compress_with(comp: &mut CompressorOxide, raw: &[u8], dst: &mut [u8]) -> Option<usize> {
    comp.reset();
    let mut in_pos = 0usize;
    let mut out_pos = 0usize;
    loop {
        let (status, bytes_in, bytes_out) =
            compress(comp, &raw[in_pos..], &mut dst[out_pos..], TDEFLFlush::Finish);
        in_pos += bytes_in;
        out_pos += bytes_out;
        match status {
            TDEFLStatus::Done => return Some(out_pos),
            TDEFLStatus::Okay => {
                if in_pos > raw.len()
                    || out_pos >= dst.len()
                    || (bytes_in == 0 && bytes_out == 0)
                {
                    return None;
                }
            }
            _ => return None,
        }
    }
}

fn one_call_with(data: &[u8], st: &mut BenchState) -> u64 {
    let n = data.len();
    if n < 20 {
        return REJECTED;
    }
    // Header magic "MZ01"
    if &data[0..4] != b"MZ01" {
        return REJECTED;
    }
    let n_inflate = read_u32_le(data, 4);
    let n_roundtrip = read_u32_le(data, 8);
    let n_invalid = read_u32_le(data, 12);
    let version = read_u32_le(data, 16);
    if version != 1 || n_inflate == 0 || n_roundtrip == 0 {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut pos = 20usize;

    // Phase 1: Pre-compressed Inflate streams (raw DEFLATE & zlib)
    for _ in 0..n_inflate {
        if n - pos < 12 {
            return REJECTED;
        }
        let is_zlib = data[pos];
        let expect_len = read_u32_le(data, pos + 4);
        let comp_len = read_u32_le(data, pos + 8);
        pos += 12;
        if expect_len == 0 || expect_len > OUT_BUF_LEN || comp_len == 0 || comp_len > n - pos {
            return REJECTED;
        }
        let comp = &data[pos..pos + comp_len];
        pos += comp_len;

        st.decomp.init();
        let flags = inflate_flags::TINFL_FLAG_USING_NON_WRAPPING_OUTPUT_BUF
            | if is_zlib != 0 {
                inflate_flags::TINFL_FLAG_PARSE_ZLIB_HEADER
            } else {
                0
            };
        let (status, _, dlen) = decompress(&mut st.decomp, comp, &mut st.out_buf[..], 0, flags);
        if status != TINFLStatus::Done || dlen != expect_len {
            return REJECTED;
        }

        h = mix(h, dlen as u64);
        h = fold_bytes(h, &st.out_buf[..dlen]);
    }

    // Phase 2: Deflate + Lossless Round-Trip Inflate (levels 1 & 6, raw & zlib)
    for _ in 0..n_roundtrip {
        if n - pos < 8 {
            return REJECTED;
        }
        let is_zlib = data[pos];
        let level = data[pos + 1];
        let compressible = data[pos + 2];
        let raw_len = read_u32_le(data, pos + 4);
        pos += 8;
        if (is_zlib != 0 && is_zlib != 1) || (level != 1 && level != 6) {
            return REJECTED;
        }
        if raw_len == 0 || raw_len > OUT_BUF_LEN || raw_len > n - pos {
            return REJECTED;
        }
        let raw = &data[pos..pos + raw_len];
        pos += raw_len;

        let comp_inst: &mut CompressorOxide = match (is_zlib, level) {
            (0, 1) => &mut st.comp_raw_1,
            (1, 1) => &mut st.comp_zlib_1,
            (0, 6) => &mut st.comp_raw_6,
            (1, 6) => &mut st.comp_zlib_6,
            _ => return REJECTED,
        };
        let Some(clen) = compress_with(comp_inst, raw, &mut st.comp_buf[..]) else {
            return REJECTED;
        };
        if clen == 0 {
            return REJECTED;
        }
        if compressible != 0 {
            if clen >= raw_len {
                return REJECTED;
            }
        } else if clen > raw_len.saturating_add(64) {
            return REJECTED;
        }

        st.decomp.init();
        let flags = inflate_flags::TINFL_FLAG_USING_NON_WRAPPING_OUTPUT_BUF
            | if is_zlib != 0 {
                inflate_flags::TINFL_FLAG_PARSE_ZLIB_HEADER
            } else {
                0
            };
        let (status, _, dlen) = decompress(
            &mut st.decomp,
            &st.comp_buf[..clen],
            &mut st.out_buf[..],
            0,
            flags,
        );
        if status != TINFLStatus::Done || dlen != raw_len || &st.out_buf[..dlen] != raw {
            return REJECTED;
        }

        h = mix(h, 1);
        h = mix(h, dlen as u64);
        h = fold_bytes(h, &st.out_buf[..dlen]);
    }

    // Phase 3: Malformed / corrupted stream rejection
    for _ in 0..n_invalid {
        if n - pos < 8 {
            return REJECTED;
        }
        let is_zlib = data[pos];
        let bad_len = read_u32_le(data, pos + 4);
        pos += 8;
        if bad_len > n - pos {
            return REJECTED;
        }
        let bad = &data[pos..pos + bad_len];
        pos += bad_len;

        st.decomp.init();
        let flags = inflate_flags::TINFL_FLAG_USING_NON_WRAPPING_OUTPUT_BUF
            | if is_zlib != 0 {
                inflate_flags::TINFL_FLAG_PARSE_ZLIB_HEADER
            } else {
                0
            };
        let (status, _, _) = decompress(&mut st.decomp, bad, &mut st.out_buf[..], 0, flags);
        let ok_flag: u64 = if status == TINFLStatus::Done { 1 } else { 0 };
        h = mix(h, ok_flag);
    }

    if pos != n {
        return REJECTED;
    }
    h = mix(h, n_inflate as u64);
    h = mix(h, n_roundtrip as u64);
    h = mix(h, n_invalid as u64);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn one_call(data: &[u8]) -> u64 {
    let mut st = BenchState::new();
    one_call_with(data, &mut st)
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut st = BenchState::new();
    let mut h: u64 = 0;
    let s64 = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call_with(data, &mut st);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s64 ^ i);
    }
    h
}
