use ihex::{Reader, Record};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_bytes(mut h: u64, b: &[u8]) -> u64 {
    for &byte in b {
        h = (h ^ (byte as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    let text = match std::str::from_utf8(data) {
        Ok(s) => s,
        Err(_) => return REJECTED,
    };

    let mut h: u64 = FNV_OFFSET;
    let mut rec_count: u64 = 0;
    let mut reenc_count: u64 = 0;
    let mut saw_eof = false;

    for item in Reader::new(text) {
        let rec = match item {
            Ok(r) => r,
            Err(_) => return REJECTED,
        };

        let do_reencode = match &rec {
            Record::Data { offset, value } => {
                h = mix(h, 0);
                h = mix(h, *offset as u64);
                h = mix(h, value.len() as u64);
                h = fold_bytes(h, value);
                (rec_count & 7) == 0
            }
            Record::EndOfFile => {
                h = mix(h, 1);
                saw_eof = true;
                true
            }
            Record::ExtendedSegmentAddress(esa) => {
                h = mix(h, 2);
                h = mix(h, *esa as u64);
                true
            }
            Record::StartSegmentAddress { cs, ip } => {
                h = mix(h, 3);
                h = mix(h, *cs as u64);
                h = mix(h, *ip as u64);
                true
            }
            Record::ExtendedLinearAddress(ela) => {
                h = mix(h, 4);
                h = mix(h, *ela as u64);
                true
            }
            Record::StartLinearAddress(sla) => {
                h = mix(h, 5);
                h = mix(h, *sla as u64);
                true
            }
        };

        if do_reencode {
            let encoded = match rec.to_record_string() {
                Ok(s) => s,
                Err(_) => return REJECTED,
            };
            let eb = encoded.as_bytes();
            h = mix(h, eb.len() as u64);
            h = fold_bytes(h, eb);
            reenc_count += 1;
        }

        rec_count += 1;
    }

    if rec_count == 0 || !saw_eof {
        return REJECTED;
    }
    h = mix(h, rec_count);
    mix(h, reenc_count)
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
