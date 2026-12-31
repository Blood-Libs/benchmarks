use evtx::{EvtxParser, ParserSettings};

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
    let parser = match EvtxParser::from_buffer(data.to_vec()) {
        Ok(p) => p,
        Err(_) => return REJECTED,
    };
    if !parser.header().validate_checksum() {
        return REJECTED;
    }
    let mut parser = parser.with_configuration(ParserSettings::default().validate_checksums(true));

    let mut h: u64 = FNV_OFFSET;
    let mut count: u64 = 0;

    for res in parser.records() {
        let rec = match res {
            Ok(r) => r,
            Err(_) => return REJECTED,
        };
        let xml = rec.data.as_bytes();
        h = mix(h, rec.event_record_id);
        h = mix(h, rec.timestamp.as_second() as u64);
        h = mix(h, rec.timestamp.subsec_nanosecond() as u64);
        h = mix(h, xml.len() as u64);
        h = fold_bytes(h, xml);
        count += 1;
    }

    if count == 0 {
        return REJECTED;
    }
    h = mix(h, count);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    for i in 0..iters {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ (seed as u64) ^ (i as u64));
    }
    h
}
