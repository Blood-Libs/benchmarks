use proguard::{ProguardMapper, ProguardMapping, ProguardRecord, StackFrame};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_bytes(mut h: u64, bs: &[u8]) -> u64 {
    for &b in bs {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn read_u16_le(data: &[u8], pos: usize) -> usize {
    u16::from_le_bytes([data[pos], data[pos + 1]]) as usize
}

#[inline(always)]
fn read_u32_le(data: &[u8], pos: usize) -> usize {
    u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 12 || &data[0..4] != b"PGM1" {
        return REJECTED;
    }
    let map_len = read_u32_le(data, 4);
    let frame_count = read_u32_le(data, 8);
    if frame_count == 0 || 12 + map_len > n {
        return REJECTED;
    }

    let map_bytes = &data[12..12 + map_len];
    let mapping = ProguardMapping::new(map_bytes);

    // 1. Validate & fold record summary counts via `ProguardRecordIter`
    let mut headers: u64 = 0;
    let mut r8_headers: u64 = 0;
    let mut classes: u64 = 0;
    let mut fields: u64 = 0;
    let mut methods: u64 = 0;
    let mut line_mapped_methods: u64 = 0;
    let mut errors: u64 = 0;

    for rec in mapping.iter() {
        match rec {
            Ok(ProguardRecord::Header { .. }) => headers += 1,
            Ok(ProguardRecord::R8Header(_)) => r8_headers += 1,
            Ok(ProguardRecord::Class { .. }) => classes += 1,
            Ok(ProguardRecord::Field { .. }) => fields += 1,
            Ok(ProguardRecord::Method { line_mapping, .. }) => {
                methods += 1;
                if line_mapping.is_some() {
                    line_mapped_methods += 1;
                }
            }
            Err(_) => errors += 1,
        }
    }

    let mut h = FNV_OFFSET;
    h = mix(h, headers);
    h = mix(h, r8_headers);
    h = mix(h, classes);
    h = mix(h, fields);
    h = mix(h, methods);
    h = mix(h, line_mapped_methods);
    h = mix(h, errors);

    // 2. Construct `ProguardMapper` over `map_bytes`
    let mapper = ProguardMapper::new(mapping);

    // 3. Remap every obfuscated stack frame and fold all returned frames
    let mut pos = 12 + map_len;
    let mut total_expanded: u64 = 0;

    for _ in 0..frame_count {
        if pos + 2 > n {
            return REJECTED;
        }
        let clen = read_u16_le(data, pos);
        pos += 2;
        if pos + clen + 2 > n {
            return REJECTED;
        }
        let Ok(cls) = std::str::from_utf8(&data[pos..pos + clen]) else {
            return REJECTED;
        };
        pos += clen;

        let mlen = read_u16_le(data, pos);
        pos += 2;
        if pos + mlen + 4 > n {
            return REJECTED;
        }
        let Ok(meth) = std::str::from_utf8(&data[pos..pos + mlen]) else {
            return REJECTED;
        };
        pos += mlen;

        let line = read_u32_le(data, pos);
        pos += 4;

        let frame = StackFrame::new(cls, meth, line);
        let mut expanded: u64 = 0;
        for rf in mapper.remap_frame(&frame) {
            expanded += 1;
            let cb = rf.class().as_bytes();
            let mb = rf.method().as_bytes();
            h = mix(h, cb.len() as u64);
            h = fold_bytes(h, cb);
            h = mix(h, mb.len() as u64);
            h = fold_bytes(h, mb);
            match rf.line() {
                Some(ln) => {
                    h = mix(h, 1);
                    h = mix(h, ln as u64);
                }
                None => {
                    h = mix(h, 0);
                }
            }
            match rf.file() {
                Some(fl) => {
                    let fb = fl.as_bytes();
                    h = mix(h, 1);
                    h = mix(h, fb.len() as u64);
                    h = fold_bytes(h, fb);
                }
                None => {
                    h = mix(h, 0);
                }
            }
            match rf.parameters() {
                Some(ps) => {
                    let pb = ps.as_bytes();
                    h = mix(h, 1);
                    h = mix(h, pb.len() as u64);
                    h = fold_bytes(h, pb);
                }
                None => {
                    h = mix(h, 0);
                }
            }
            h = mix(h, if rf.method_synthesized() { 1 } else { 0 });
        }
        h = mix(h, expanded);
        total_expanded += expanded;
    }

    if pos != n {
        return REJECTED;
    }

    h = mix(h, frame_count as u64);
    h = mix(h, total_expanded);
    if h == REJECTED { h ^ 1 } else { h }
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
