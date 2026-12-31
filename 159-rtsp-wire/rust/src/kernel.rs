use rtsp_types::{Message, Version};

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
fn fold_bytes_lower(mut h: u64, b: &[u8]) -> u64 {
    for &byte in b {
        let ch = byte.to_ascii_lowercase();
        h = (h ^ (ch as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn version_u64(v: Version) -> u64 {
    match v {
        Version::V1_0 => 1,
        Version::V2_0 => 2,
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n == 0 {
        return REJECTED;
    }
    let mut pos: usize = 0;
    let mut count: u64 = 0;
    let mut h: u64 = FNV_OFFSET;

    while pos < n {
        let (msg, consumed): (Message<&[u8]>, usize) = match Message::parse(&data[pos..]) {
            Ok(res) => res,
            Err(_) => return REJECTED,
        };
        if consumed == 0 {
            return REJECTED;
        }
        pos += consumed;

        match msg {
            Message::Request(req) => {
                h = mix(h, 1);
                h = mix(h, version_u64(req.version()));
                let m: &[u8] = <&str>::from(req.method()).as_bytes();
                h = mix(h, m.len() as u64);
                h = fold_bytes(h, m);
                let uri: &[u8] = req
                    .request_uri()
                    .map(|u| u.as_str().as_bytes())
                    .unwrap_or(b"*");
                h = mix(h, uri.len() as u64);
                h = fold_bytes(h, uri);

                let mut hdr_count: u64 = 0;
                for (name, value) in req.headers() {
                    let nb = name.as_str().as_bytes();
                    let vb = value.as_str().as_bytes();
                    h = mix(h, nb.len() as u64);
                    h = fold_bytes_lower(h, nb);
                    h = mix(h, vb.len() as u64);
                    h = fold_bytes(h, vb);
                    hdr_count += 1;
                }
                h = mix(h, hdr_count);

                let body: &[u8] = *req.body();
                h = mix(h, body.len() as u64);
                h = fold_bytes(h, body);
            }
            Message::Response(resp) => {
                h = mix(h, 2);
                h = mix(h, version_u64(resp.version()));
                h = mix(h, u16::from(resp.status()) as u64);
                let reason: &[u8] = resp.reason_phrase().as_bytes();
                h = mix(h, reason.len() as u64);
                h = fold_bytes(h, reason);

                let mut hdr_count: u64 = 0;
                for (name, value) in resp.headers() {
                    let nb = name.as_str().as_bytes();
                    let vb = value.as_str().as_bytes();
                    h = mix(h, nb.len() as u64);
                    h = fold_bytes_lower(h, nb);
                    h = mix(h, vb.len() as u64);
                    h = fold_bytes(h, vb);
                    hdr_count += 1;
                }
                h = mix(h, hdr_count);

                let body: &[u8] = *resp.body();
                h = mix(h, body.len() as u64);
                h = fold_bytes(h, body);
            }
            Message::Data(d) => {
                h = mix(h, 3);
                h = mix(h, d.channel_id() as u64);
                let pay: &[u8] = d.as_slice();
                h = mix(h, pay.len() as u64);
                h = fold_bytes(h, pay);
            }
        }
        count += 1;
    }

    if count == 0 {
        return REJECTED;
    }
    mix(h, count)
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
