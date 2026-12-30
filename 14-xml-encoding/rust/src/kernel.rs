use encoding_rs::{GB18030, SHIFT_JIS, UTF_16LE, WINDOWS_1252};
use roxmltree::{Document, NodeType};

const P: u64 = 0x100000001b3;
const FNV0: u64 = 0xcbf29ce484222325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(P)
}

#[inline(always)]
fn fold_bytes(mut h: u64, b: &[u8]) -> u64 {
    for &byte in b {
        h = (h ^ (byte as u64)).wrapping_mul(P);
    }
    h
}

#[inline(always)]
fn node_kind_tag(nt: NodeType) -> u64 {
    match nt {
        NodeType::Root => 1,
        NodeType::Element => 2,
        NodeType::Text => 3,
        NodeType::Comment => 4,
        NodeType::PI => 5,
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let mut seps = [0usize; 4];
    let mut found = 0usize;
    for (i, &b) in data.iter().enumerate() {
        if b == 0 {
            if found >= 4 {
                return REJECTED;
            }
            seps[found] = i;
            found += 1;
        }
    }
    if found != 4 {
        return REJECTED;
    }

    let b0 = &data[0..seps[0]];
    let b1 = &data[(seps[0] + 1)..seps[1]];
    let b2 = &data[(seps[1] + 1)..seps[2]];
    let b3 = &data[(seps[2] + 1)..seps[3]];
    let b4 = &data[(seps[3] + 1)..];

    let mut h = FNV0;

    // (a) Decode the 4 legacy encoding buffers without BOM handling and fold UTF-8 bytes
    let (s0, err0) = WINDOWS_1252.decode_without_bom_handling(b0);
    if err0 {
        return REJECTED;
    }
    h = mix(h, s0.len() as u64);
    h = fold_bytes(h, s0.as_bytes());

    let (s1, err1) = SHIFT_JIS.decode_without_bom_handling(b1);
    if err1 {
        return REJECTED;
    }
    h = mix(h, s1.len() as u64);
    h = fold_bytes(h, s1.as_bytes());

    let (s2, err2) = GB18030.decode_without_bom_handling(b2);
    if err2 {
        return REJECTED;
    }
    h = mix(h, s2.len() as u64);
    h = fold_bytes(h, s2.as_bytes());

    let (s3, err3) = UTF_16LE.decode_without_bom_handling(b3);
    if err3 {
        return REJECTED;
    }
    h = mix(h, s3.len() as u64);
    h = fold_bytes(h, s3.as_bytes());

    // (b) Parse XML 1.0 document and traverse all nodes in document order
    let xml_src = match std::str::from_utf8(b4) {
        Ok(s) => s,
        Err(_) => return REJECTED,
    };
    let doc = match Document::parse(xml_src) {
        Ok(d) => d,
        Err(_) => return REJECTED,
    };

    let mut node_count: u64 = 0;
    for _ in doc.descendants() {
        node_count += 1;
    }
    h = mix(h, node_count);

    for node in doc.descendants() {
        let nt = node.node_type();
        h = mix(h, node_kind_tag(nt));
        match nt {
            NodeType::Element => {
                let local = node.tag_name().name();
                h = mix(h, local.len() as u64);
                h = fold_bytes(h, local.as_bytes());
                h = mix(h, node.attributes().len() as u64);
                h = mix(h, 0);
            }
            NodeType::Text | NodeType::Comment => {
                h = mix(h, 0);
                h = mix(h, 0);
                match node.text() {
                    Some(t) => {
                        h = mix(h, t.len() as u64);
                        h = fold_bytes(h, t.as_bytes());
                    }
                    None => {
                        h = mix(h, 0);
                    }
                }
            }
            NodeType::Root | NodeType::PI => {
                h = mix(h, 0);
                h = mix(h, 0);
                h = mix(h, 0);
            }
        }
    }

    h
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let seed64 = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(P) ^ (payload ^ seed64 ^ i);
    }
    h
}
