use kdl::{KdlDocument, KdlValue};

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

#[inline]
fn fold_str(h: u64, s: &str) -> u64 {
    let b = s.as_bytes();
    fold_bytes(mix(h, b.len() as u64), b)
}

fn fold_value(h: u64, v: &KdlValue) -> u64 {
    match v {
        KdlValue::Null => mix(h, 1),
        KdlValue::Bool(b) => mix(mix(h, 2), if *b { 1 } else { 0 }),
        KdlValue::Integer(iv) => mix(mix(h, 3), (*iv as i64) as u64),
        KdlValue::Float(fv) => {
            let q = (*fv * 100.0 + if *fv >= 0.0 { 0.5 } else { -0.5 }) as i64;
            mix(mix(h, 4), q as u64)
        }
        KdlValue::String(sv) => fold_str(mix(h, 5), sv),
    }
}

fn fold_doc(h0: u64, doc: &KdlDocument) -> u64 {
    let mut h = mix(h0, doc.nodes().len() as u64);
    for node in doc.nodes() {
        if let Some(t) = node.ty() {
            h = fold_str(mix(h, 1), t.value());
        } else {
            h = mix(h, 0);
        }
        h = fold_str(h, node.name().value());
        h = mix(h, node.entries().len() as u64);
        for e in node.entries() {
            if let Some(et) = e.ty() {
                h = fold_str(mix(h, 1), et.value());
            } else {
                h = mix(h, 0);
            }
            if let Some(en) = e.name() {
                h = fold_str(mix(h, 1), en.value());
            } else {
                h = mix(h, 0);
            }
            h = fold_value(h, e.value());
        }
        if let Some(ch) = node.children() {
            h = fold_doc(mix(h, 1), ch);
        } else {
            h = mix(h, 0);
        }
    }
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut doc_count: u64 = 0;
    for raw in data.split(|&b| b == 0) {
        if raw.is_empty() {
            continue;
        }
        let src = match std::str::from_utf8(raw) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let doc: KdlDocument = match src.parse() {
            Ok(d) => d,
            Err(_) => return REJECTED,
        };
        h = fold_doc(h, &doc);
        let roundtrip = doc.to_string();
        if roundtrip != src {
            return REJECTED;
        }
        h = mix(h, roundtrip.len() as u64);
        doc_count += 1;
    }

    if doc_count == 0 {
        return REJECTED;
    }
    mix(h, doc_count)
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let seed64 = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ seed64 ^ i);
    }
    h
}
