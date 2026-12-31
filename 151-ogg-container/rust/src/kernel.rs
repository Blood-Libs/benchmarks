use std::io::Cursor;

use ogg::PacketReader;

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

    let mut reader = PacketReader::new(Cursor::new(data));
    let mut h: u64 = FNV_OFFSET;
    let mut packet_count: u64 = 0;

    loop {
        match reader.read_packet() {
            Ok(Some(pkt)) => {
                packet_count += 1;
                h = mix(h, pkt.stream_serial() as u64);
                h = mix(h, pkt.absgp_page());
                h = mix(h, if pkt.first_in_stream() { 1 } else { 0 });
                h = mix(h, if pkt.last_in_stream() { 1 } else { 0 });
                h = mix(h, pkt.data.len() as u64);
                h = fold_bytes(h, &pkt.data);
            }
            Ok(None) => break,
            Err(_) => return REJECTED,
        }
    }

    if packet_count == 0 {
        return REJECTED;
    }
    mix(h, packet_count)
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
