use num_bigint::{BigInt, BigUint};
use num_integer::Integer;
use num_traits::Zero;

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
fn fold_len_bytes(h: u64, b: &[u8]) -> u64 {
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline(always)]
fn read_u32_le(data: &[u8], at: usize) -> usize {
    u32::from_le_bytes([data[at], data[at + 1], data[at + 2], data[at + 3]]) as usize
}

#[inline(always)]
fn read_u16_le(data: &[u8], at: usize) -> usize {
    u16::from_le_bytes([data[at], data[at + 1]]) as usize
}

#[inline(always)]
fn next_field<'a>(data: &'a [u8], pos: &mut usize) -> Option<&'a [u8]> {
    if *pos + 2 > data.len() {
        return None;
    }
    let flen = read_u16_le(data, *pos);
    let start = *pos + 2;
    let end = start + flen;
    if end > data.len() {
        return None;
    }
    *pos = end;
    Some(&data[start..end])
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.len() < 16 || &data[0..4] != b"BINT" {
        return REJECTED;
    }
    let count = read_u32_le(data, 4);
    let expected_ops = read_u32_le(data, 8);
    let expected_out = read_u32_le(data, 12);
    if count == 0 {
        return REJECTED;
    }

    let mut pos = 16usize;
    let mut h = FNV_OFFSET;
    let mut ops_done = 0usize;
    let mut total_out = 0usize;

    while ops_done < count {
        if pos >= data.len() {
            return REJECTED;
        }
        let op = data[pos];
        pos += 1;
        h = mix(h, op as u64);

        match op {
            0 => {
                // MUL_KARATSUBA: a * b and a * a
                let Some(f1) = next_field(data, &mut pos) else { return REJECTED };
                let Some(f2) = next_field(data, &mut pos) else { return REJECTED };
                let a = BigUint::from_bytes_le(f1);
                let b = BigUint::from_bytes_le(f2);
                let p_le = (&a * &b).to_bytes_le();
                let s_le = (&a * &a).to_bytes_le();
                h = fold_len_bytes(h, &p_le);
                h = fold_len_bytes(h, &s_le);
                total_out += p_le.len() + s_le.len();
            }
            1 => {
                // DIV_REM_KNUTH: (q, r) = a.div_rem(&b)
                let Some(f1) = next_field(data, &mut pos) else { return REJECTED };
                let Some(f2) = next_field(data, &mut pos) else { return REJECTED };
                let a = BigUint::from_bytes_le(f1);
                let b = BigUint::from_bytes_le(f2);
                if b.is_zero() {
                    return REJECTED;
                }
                let (q, r) = a.div_rem(&b);
                let q_be = q.to_bytes_be();
                let r_le = r.to_bytes_le();
                h = fold_len_bytes(h, &q_be);
                h = fold_len_bytes(h, &r_le);
                total_out += q_be.len() + r_le.len();
            }
            2 => {
                // MODPOW_RSA: base.modpow(&exp, &modulus)
                let Some(f1) = next_field(data, &mut pos) else { return REJECTED };
                let Some(f2) = next_field(data, &mut pos) else { return REJECTED };
                let Some(f3) = next_field(data, &mut pos) else { return REJECTED };
                let base = BigUint::from_bytes_be(f1);
                let exp = BigUint::from_bytes_be(f2);
                let modulus = BigUint::from_bytes_be(f3);
                if modulus.is_zero() {
                    return REJECTED;
                }
                let out_be = base.modpow(&exp, &modulus).to_bytes_be();
                h = fold_len_bytes(h, &out_be);
                total_out += out_be.len();
            }
            3 => {
                // GCD_SQRT: gcd(a, b) and sqrt(a)
                let Some(f1) = next_field(data, &mut pos) else { return REJECTED };
                let Some(f2) = next_field(data, &mut pos) else { return REJECTED };
                let a = BigUint::from_bytes_be(f1);
                let b = BigUint::from_bytes_be(f2);
                let g_le = a.gcd(&b).to_bytes_le();
                let s_be = a.sqrt().to_bytes_be();
                h = fold_len_bytes(h, &g_le);
                h = fold_len_bytes(h, &s_be);
                total_out += g_le.len() + s_be.len();
            }
            4 => {
                // RADIX_ROUNDTRIP: parse decimal & hex, format sum (hex) and product (dec)
                let Some(f1) = next_field(data, &mut pos) else { return REJECTED };
                let Some(f2) = next_field(data, &mut pos) else { return REJECTED };
                let Some(d) = BigUint::parse_bytes(f1, 10) else { return REJECTED };
                let Some(x) = BigUint::parse_bytes(f2, 16) else { return REJECTED };
                let sum_hex = (&d + &x).to_str_radix(16);
                let prod_dec = (&d * &x).to_str_radix(10);
                h = fold_len_bytes(h, sum_hex.as_bytes());
                h = fold_len_bytes(h, prod_dec.as_bytes());
                total_out += sum_hex.len() + prod_dec.len();
            }
            5 => {
                // SIGNED_TWOS_COMPLEMENT: signed add, mul, div_rem, bitwise (x & y) ^ (!y)
                let Some(f1) = next_field(data, &mut pos) else { return REJECTED };
                let Some(f2) = next_field(data, &mut pos) else { return REJECTED };
                let x = BigInt::from_signed_bytes_be(f1);
                let y = BigInt::from_signed_bytes_be(f2);
                if y.is_zero() {
                    return REJECTED;
                }
                let s_le = (&x + &y).to_signed_bytes_le();
                let p_be = (&x * &y).to_signed_bytes_be();
                let (q, r) = x.div_rem(&y);
                let q_le = q.to_signed_bytes_le();
                let r_be = r.to_signed_bytes_be();
                let bx_le = ((&x & &y) ^ (!&y)).to_signed_bytes_le();
                h = fold_len_bytes(h, &s_le);
                h = fold_len_bytes(h, &p_be);
                h = fold_len_bytes(h, &q_le);
                h = fold_len_bytes(h, &r_be);
                h = fold_len_bytes(h, &bx_le);
                total_out += s_le.len() + p_be.len() + q_le.len() + r_be.len() + bx_le.len();
            }
            _ => return REJECTED,
        }

        ops_done += 1;
    }

    if pos != data.len() || ops_done != expected_ops || total_out != expected_out {
        return REJECTED;
    }

    h = mix(h, ops_done as u64);
    h = mix(h, total_out as u64);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h = 0u64;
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
