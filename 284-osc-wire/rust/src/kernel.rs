use rosc::{decoder, encoder, OscPacket, OscType};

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

fn fold_arg(mut h: u64, arg: &OscType) -> u64 {
    match arg {
        OscType::Int(x) => mix(mix(h, 0x69), (*x as u32) as u64),
        OscType::Float(x) => mix(mix(h, 0x66), x.to_bits() as u64),
        OscType::String(s) => {
            let b = s.as_bytes();
            fold_bytes(mix(mix(h, 0x73), b.len() as u64), b)
        }
        OscType::Blob(b) => fold_bytes(mix(mix(h, 0x62), b.len() as u64), b),
        OscType::Time(t) => mix(
            mix(mix(h, 0x74), t.seconds as u64),
            t.fractional as u64,
        ),
        OscType::Long(x) => mix(mix(h, 0x68), *x as u64),
        OscType::Double(x) => mix(mix(h, 0x64), x.to_bits()),
        OscType::Char(c) => mix(mix(h, 0x63), (*c as u32) as u64),
        OscType::Color(c) => {
            let packed = u32::from_be_bytes([c.red, c.green, c.blue, c.alpha]) as u64;
            mix(mix(h, 0x72), packed)
        }
        OscType::Midi(m) => {
            let packed = u32::from_be_bytes([m.port, m.status, m.data1, m.data2]) as u64;
            mix(mix(h, 0x6d), packed)
        }
        OscType::Bool(b) => mix(h, if *b { 0x54 } else { 0x46 }),
        OscType::Nil => mix(h, 0x4e),
        OscType::Inf => mix(h, 0x49),
        OscType::Array(arr) => {
            h = mix(h, 0x5b);
            for item in &arr.content {
                h = fold_arg(h, item);
            }
            mix(h, 0x5d)
        }
    }
}

fn fold_packet(mut h: u64, pkt: &OscPacket) -> u64 {
    match pkt {
        OscPacket::Message(m) => {
            h = mix(h, 0x4d);
            let ab = m.addr.as_bytes();
            h = fold_bytes(mix(h, ab.len() as u64), ab);
            for arg in &m.args {
                h = fold_arg(h, arg);
            }
            h
        }
        OscPacket::Bundle(b) => {
            h = mix(
                mix(mix(h, 0x42), b.timetag.seconds as u64),
                b.timetag.fractional as u64,
            );
            for child in &b.content {
                h = fold_packet(h, child);
            }
            mix(h, 0x45)
        }
    }
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let n = data.len();
    if n < 16 {
        return None;
    }
    if &data[0..4] != b"OSC1" {
        return None;
    }
    let count = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    let expected_ok = u32::from_le_bytes([data[8], data[9], data[10], data[11]]) as u64;
    if count == 0 {
        return None;
    }

    let mut pos = 16usize;
    let mut h = FNV_OFFSET;
    let mut ok_count = 0u64;
    let mut err_count = 0u64;
    let mut enc_buf: Vec<u8> = Vec::with_capacity(4096);

    for _ in 0..count {
        if n - pos < 4 {
            return None;
        }
        let plen = u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
        pos += 4;
        if plen > n - pos {
            return None;
        }
        let pkt_slice = &data[pos..pos + plen];
        pos += plen;

        match decoder::decode_udp(pkt_slice) {
            Ok((rem, pkt)) if rem.is_empty() => {
                ok_count += 1;
                h = mix(h, 1);
                h = fold_packet(h, &pkt);

                enc_buf.clear();
                encoder::encode_into(&pkt, &mut enc_buf).ok()?;
                if enc_buf.as_slice() != pkt_slice {
                    return None;
                }
                h = fold_bytes(mix(h, enc_buf.len() as u64), &enc_buf);
            }
            _ => {
                err_count += 1;
                h = mix(h, 0);
            }
        }
    }

    if pos != n || ok_count != expected_ok {
        return None;
    }

    h = mix(mix(h, ok_count), err_count);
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
