use crc32fast::Hasher as Crc32Hasher;
use vformats::vpk::{self, VpkLocation};
use vformats::Limits;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn mix_bytes(mut h: u64, bytes: &[u8]) -> u64 {
    h = mix(h, bytes.len() as u64);
    for &b in bytes {
        h = mix(h, u64::from(b));
    }
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.len() < 12 {
        return REJECTED;
    }
    let limits = Limits::default();
    let dir = match vpk::parse(data, &limits) {
        Ok(d) => d,
        Err(_) => return REJECTED,
    };

    let version = dir.version();
    let mut count: u64 = 0;
    let mut sum: u64 = 0;
    let mut xor_acc: u64 = 0;

    for entry in dir.entries() {
        let embedded: &[u8] = match entry.location {
            VpkLocation::InDirectory { offset, len } => {
                let start = match usize::try_from(offset) {
                    Ok(v) => v,
                    Err(_) => return REJECTED,
                };
                let length = match usize::try_from(len) {
                    Ok(v) => v,
                    Err(_) => return REJECTED,
                };
                let end = match start.checked_add(length) {
                    Some(v) => v,
                    None => return REJECTED,
                };
                match data.get(start..end) {
                    Some(s) => s,
                    None => return REJECTED,
                }
            }
            VpkLocation::InArchive { .. } => return REJECTED,
        };

        let mut crc = Crc32Hasher::new();
        crc.update(entry.preload);
        crc.update(embedded);
        if crc.finalize() != entry.crc32 {
            return REJECTED;
        }

        let mut eh: u64 = FNV_OFFSET;
        eh = mix_bytes(eh, entry.path.as_bytes());
        eh = mix(eh, u64::from(entry.crc32));
        eh = mix(eh, entry.preload.len() as u64);
        eh = mix(eh, embedded.len() as u64);
        eh = mix_bytes(eh, entry.preload);
        eh = mix_bytes(eh, embedded);

        count = count.wrapping_add(1);
        sum = sum.wrapping_add(eh);
        xor_acc ^= eh;
    }

    if count == 0 {
        return REJECTED;
    }

    let mut h: u64 = FNV_OFFSET;
    h = mix(h, u64::from(version));
    h = mix(h, count);
    h = mix(h, sum);
    h = mix(h, xor_acc);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    for i in 0..iters {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ u64::from(seed) ^ u64::from(i));
    }
    h
}
