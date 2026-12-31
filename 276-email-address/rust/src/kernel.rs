use core::str;

use email_address::{EmailAddress, Error, Options};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn err_code(e: Error) -> u64 {
    match e {
        Error::InvalidCharacter => 0,
        Error::MissingSeparator => 1,
        Error::LocalPartEmpty => 2,
        Error::LocalPartTooLong => 3,
        Error::DomainEmpty => 4,
        Error::DomainTooLong => 5,
        Error::SubDomainEmpty => 6,
        Error::SubDomainTooLong => 7,
        Error::DomainTooFew => 8,
        Error::DomainInvalidSeparator => 9,
        Error::UnbalancedQuotes => 10,
        Error::InvalidComment => 11,
        Error::InvalidIPAddress => 12,
        Error::UnsupportedDomainLiteral => 13,
        Error::UnsupportedDisplayName => 14,
        Error::MissingDisplayName => 15,
        Error::MissingEndBracket => 16,
    }
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let n = data.len();
    if n < 16 {
        return None;
    }
    if &data[0..4] != b"EML1" {
        return None;
    }
    let count = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    let expected_ok_def = u32::from_le_bytes([data[8], data[9], data[10], data[11]]) as u64;
    let expected_ok_tld = u32::from_le_bytes([data[12], data[13], data[14], data[15]]) as u64;
    if count == 0 {
        return None;
    }

    let opts_def = Options::default();
    let opts_tld = opts_def.with_minimum_sub_domains(2);

    let mut pos = 16usize;
    let mut h = FNV_OFFSET;
    let mut ok_def = 0u64;
    let mut err_def = 0u64;
    let mut ok_tld = 0u64;
    let mut err_tld = 0u64;

    for _ in 0..count {
        if pos + 2 > n {
            return None;
        }
        let rlen = u16::from_le_bytes([data[pos], data[pos + 1]]) as usize;
        pos += 2;
        if pos + rlen > n {
            return None;
        }
        let slice = &data[pos..pos + rlen];
        pos += rlen;

        let s = str::from_utf8(slice).ok()?;

        // Pass 1: default Options
        match EmailAddress::parse_with_options(s, opts_def) {
            Ok(addr) => {
                ok_def += 1;
                h = mix(h, 1);
                h = mix(h, addr.local_part().len() as u64);
                h = mix(h, addr.domain().len() as u64);
            }
            Err(err) => {
                err_def += 1;
                h = mix(h, 0);
                h = mix(h, err_code(err));
            }
        }

        // Pass 2: Options with minimum_sub_domains = 2 (required TLD)
        match EmailAddress::parse_with_options(s, opts_tld) {
            Ok(addr) => {
                ok_tld += 1;
                h = mix(h, 1);
                h = mix(h, addr.local_part().len() as u64);
                h = mix(h, addr.domain().len() as u64);
            }
            Err(err) => {
                err_tld += 1;
                h = mix(h, 0);
                h = mix(h, err_code(err));
            }
        }
    }

    if pos != n || ok_def != expected_ok_def || ok_tld != expected_ok_tld {
        return None;
    }

    h = mix(h, ok_def);
    h = mix(h, err_def);
    h = mix(h, ok_tld);
    h = mix(h, err_tld);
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
