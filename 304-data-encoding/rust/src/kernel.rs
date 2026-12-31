use data_encoding::{
    DecodeKind, Encoding, BASE32, BASE32HEX_NOPAD, BASE64, BASE64URL_NOPAD, BASE64_MIME, HEXLOWER,
    HEXUPPER_PERMISSIVE,
};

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

#[inline(always)]
fn decode_kind_code(k: DecodeKind) -> u64 {
    match k {
        DecodeKind::Length => 1,
        DecodeKind::Symbol => 2,
        DecodeKind::Trailing => 3,
        DecodeKind::Padding => 4,
    }
}

static S_BASE64: Encoding = BASE64;
static S_BASE64URL_NOPAD: Encoding = BASE64URL_NOPAD;
static S_BASE32: Encoding = BASE32;
static S_BASE32HEX_NOPAD: Encoding = BASE32HEX_NOPAD;
static S_HEXLOWER: Encoding = HEXLOWER;
static S_HEXUPPER_PERMISSIVE: Encoding = HEXUPPER_PERMISSIVE;
static S_BASE64_MIME: Encoding = BASE64_MIME;

#[inline(always)]
fn codec_by_id(id: u8) -> &'static Encoding {
    match id {
        0 => &S_BASE64,
        1 => &S_BASE64URL_NOPAD,
        2 => &S_BASE32,
        3 => &S_BASE32HEX_NOPAD,
        4 => &S_HEXLOWER,
        5 => &S_HEXUPPER_PERMISSIVE,
        _ => &S_BASE64_MIME,
    }
}

#[inline(always)]
fn read_u16_le(data: &[u8], at: usize) -> usize {
    u16::from_le_bytes([data[at], data[at + 1]]) as usize
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 8 {
        return REJECTED;
    }
    if data[0] != 0x44 || data[1] != 0x45 || data[2] != 0x33 || data[3] != 0x34 {
        return REJECTED;
    }
    let valid_count = read_u16_le(data, 4);
    let invalid_count = read_u16_le(data, 6);
    let mut pos: usize = 8;

    let mut enc_buf = [0u8; 32768];
    let mut dec_buf = [0u8; 17408];

    let mut h: u64 = FNV_OFFSET;
    let mut total_enc: u64 = 0;
    let mut total_dec: u64 = 0;

    for _ in 0..valid_count {
        if n - pos < 3 {
            return REJECTED;
        }
        let codec_id = data[pos];
        let rlen = read_u16_le(data, pos + 1);
        pos += 3;
        if codec_id >= 7 || n - pos < rlen {
            return REJECTED;
        }
        let payload = &data[pos..pos + rlen];
        pos += rlen;

        let enc = codec_by_id(codec_id);
        let elen = enc.encode_len(rlen);
        if elen > enc_buf.len() {
            return REJECTED;
        }
        enc.encode_mut(payload, &mut enc_buf[..elen]);
        h = mix(h, codec_id as u64);
        h = mix(h, elen as u64);
        h = fold_bytes(h, &enc_buf[..elen]);
        total_enc += elen as u64;

        let dlen = match enc.decode_len(elen) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        if dlen > dec_buf.len() {
            return REJECTED;
        }
        let written = match enc.decode_mut(&enc_buf[..elen], &mut dec_buf[..dlen]) {
            Ok(w) => w,
            Err(_) => return REJECTED,
        };
        if written != rlen || &dec_buf[..written] != payload {
            return REJECTED;
        }
        h = mix(h, written as u64);
        h = fold_bytes(h, &dec_buf[..written]);
        total_dec += written as u64;
    }

    for _ in 0..invalid_count {
        if n - pos < 3 {
            return REJECTED;
        }
        let codec_id = data[pos];
        let rlen = read_u16_le(data, pos + 1);
        pos += 3;
        if codec_id >= 7 || n - pos < rlen {
            return REJECTED;
        }
        let bad = &data[pos..pos + rlen];
        pos += rlen;

        let enc = codec_by_id(codec_id);
        let (kind_code, err_pos, err_read, err_written) = match enc.decode_len(rlen) {
            Err(e) => (decode_kind_code(e.kind), e.position as u64, 0u64, 0u64),
            Ok(dlen) => {
                if dlen > dec_buf.len() {
                    return REJECTED;
                }
                match enc.decode_mut(bad, &mut dec_buf[..dlen]) {
                    Ok(_) => return REJECTED,
                    Err(p) => (
                        decode_kind_code(p.error.kind),
                        p.error.position as u64,
                        p.read as u64,
                        p.written as u64,
                    ),
                }
            }
        };
        h = mix(h, codec_id as u64);
        h = mix(h, kind_code);
        h = mix(h, err_pos);
        h = mix(h, err_read);
        h = mix(h, err_written);
    }

    if pos != n {
        return REJECTED;
    }
    h = mix(h, valid_count as u64);
    h = mix(h, invalid_count as u64);
    h = mix(h, total_enc);
    h = mix(h, total_dec);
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
