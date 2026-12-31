use rusty_time_core::ntp::{HEADER_LEN, NtpPacket, Trailer, extension_fields};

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

fn fold_packet(h0: u64, raw: &[u8]) -> Option<(u64, u64)> {
    let pkt = NtpPacket::parse(raw).ok()?;
    if pkt.version == 3 && raw.len() != HEADER_LEN {
        return None;
    }

    let mut h = mix(h0, (pkt.leap as u8) as u64);
    h = mix(h, pkt.version as u64);
    h = mix(h, (pkt.mode as u8) as u64);
    h = mix(h, pkt.stratum as u64);
    h = mix(h, (pkt.poll as u8) as u64);
    h = mix(h, (pkt.precision as u8) as u64);
    h = mix(h, pkt.root_delay.0 as u64);
    h = mix(h, pkt.root_dispersion.0 as u64);
    h = mix(h, u32::from_be_bytes(pkt.reference_id) as u64);
    h = mix(h, pkt.reference_ts.0);
    h = mix(h, pkt.origin_ts.0);
    h = mix(h, pkt.receive_ts.0);
    h = mix(h, pkt.transmit_ts.0);

    let mut ef_count: u64 = 0;
    for trailer in extension_fields(raw) {
        match trailer {
            Trailer::Extension(ef) => {
                h = mix(h, ef.field_type as u64);
                h = mix(h, ef.value.len() as u64);
                h = fold_bytes(h, ef.value);
                ef_count += 1;
            }
            Trailer::Opaque(_) => return None,
        }
    }
    h = mix(h, ef_count);
    Some((h, ef_count))
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut pkt_count: u64 = 0;
    let mut total_efs: u64 = 0;

    while pos < n {
        if n - pos < 2 {
            return REJECTED;
        }
        let plen = u16::from_le_bytes([data[pos], data[pos + 1]]) as usize;
        pos += 2;
        if plen < HEADER_LEN || plen > n - pos {
            return REJECTED;
        }
        let raw = &data[pos..pos + plen];
        pos += plen;

        match fold_packet(h, raw) {
            Some((h_next, efs)) => {
                h = h_next;
                total_efs += efs;
                pkt_count += 1;
            }
            None => return REJECTED,
        }
    }

    if pkt_count == 0 {
        return REJECTED;
    }
    h = mix(h, pkt_count);
    h = mix(h, total_efs);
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
