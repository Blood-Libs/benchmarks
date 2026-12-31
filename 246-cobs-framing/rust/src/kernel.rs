const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;
const CUSTOM_SENTINEL: u8 = 0xAA;
const MAX_PACKET_LEN: usize = 2048;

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

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let total = data.len();
    let mut pos = 0usize;
    let mut h = FNV_OFFSET;
    let mut pkt_count = 0u64;
    let mut enc_buf = [0u8; 4096];
    let mut dec_buf = [0u8; 4096];

    while pos < total {
        if pos + 4 > total {
            return None;
        }
        let pkt_len = u32::from_le_bytes([
            data[pos],
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
        ]) as usize;
        pos += 4;
        if pkt_len > MAX_PACKET_LEN || pos + pkt_len > total {
            return None;
        }
        let pkt = &data[pos..pos + pkt_len];
        pos += pkt_len;

        // 1. Standard COBS encode (sentinel 0x00)
        let enc_len = cobs::encode(pkt, &mut enc_buf);
        h = fold_bytes(mix(h, enc_len as u64), &enc_buf[..enc_len]);

        // 2. Standard COBS decode (sentinel 0x00)
        let rep = cobs::decode(&enc_buf[..enc_len], &mut dec_buf).ok()?;
        if rep.frame_size() != pkt_len || rep.parsed_size() != enc_len {
            return None;
        }
        h = fold_bytes(mix(h, rep.frame_size() as u64), &dec_buf[..rep.frame_size()]);

        // 3. Custom sentinel 0xAA round-trip on every 4th packet
        if (pkt_count & 3) == 0 {
            let s_enc_len = cobs::encode_with_sentinel(pkt, &mut enc_buf, CUSTOM_SENTINEL);
            h = fold_bytes(mix(h, s_enc_len as u64), &enc_buf[..s_enc_len]);

            let s_dec_len = cobs::decode_with_sentinel(
                &enc_buf[..s_enc_len],
                &mut dec_buf[..s_enc_len],
                CUSTOM_SENTINEL,
            )
            .ok()?;
            if s_dec_len != pkt_len {
                return None;
            }
            h = fold_bytes(mix(h, s_dec_len as u64), &dec_buf[..s_dec_len]);
        }

        pkt_count += 1;
    }

    if pkt_count == 0 {
        return None;
    }
    h = mix(h, pkt_count);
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
