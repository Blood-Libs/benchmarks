use html5ever::parse_document;
use html5ever::tendril::TendrilSink;
use markup5ever_rcdom::{Handle, NodeData, RcDom};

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

#[inline]
fn fold_str_lower(h: u64, s: &str) -> u64 {
    let b = s.as_bytes();
    let mut h = mix(h, b.len() as u64);
    for &byte in b {
        let lb = if byte.is_ascii_uppercase() {
            byte + 32
        } else {
            byte
        };
        h = (h ^ (lb as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

fn walk_children(parent: &Handle, mut h: u64, order: &mut Vec<usize>) -> u64 {
    let mut in_text = false;
    let mut text_len: u64 = 0;

    let children = parent.children.borrow();
    for child in children.iter() {
        match &child.data {
            NodeData::Text { contents } => {
                let text_ref = contents.borrow();
                let s: &str = &*text_ref;
                let tb = s.as_bytes();
                if !tb.is_empty() {
                    if !in_text {
                        h = mix(h, 2);
                        in_text = true;
                        text_len = 0;
                    }
                    h = fold_bytes(h, tb);
                    text_len = text_len.wrapping_add(tb.len() as u64);
                }
            }
            NodeData::Element { name, attrs, .. } => {
                if in_text {
                    h = mix(h, text_len);
                    in_text = false;
                    text_len = 0;
                }
                h = mix(h, 1);
                h = fold_str_lower(h, &name.local);
                {
                    let attrs_ref = attrs.borrow();
                    let n = attrs_ref.len();
                    h = mix(h, n as u64);
                    if n == 1 {
                        h = fold_str(h, &attrs_ref[0].name.local);
                        h = fold_str(h, &attrs_ref[0].value);
                    } else if n > 1 {
                        order.clear();
                        order.extend(0..n);
                        order.sort_unstable_by(|&a, &b| {
                            let ka: &str = &attrs_ref[a].name.local;
                            let kb: &str = &attrs_ref[b].name.local;
                            ka.cmp(kb).then_with(|| {
                                let va: &str = &attrs_ref[a].value;
                                let vb: &str = &attrs_ref[b].value;
                                va.cmp(vb)
                            })
                        });
                        for &idx in order.iter() {
                            let attr = &attrs_ref[idx];
                            h = fold_str(h, &attr.name.local);
                            h = fold_str(h, &attr.value);
                        }
                    }
                }
                h = walk_children(child, h, order);
                h = mix(h, 5);
            }
            NodeData::Comment { contents } => {
                if in_text {
                    h = mix(h, text_len);
                    in_text = false;
                    text_len = 0;
                }
                h = mix(h, 3);
                h = fold_str(h, contents);
            }
            NodeData::Doctype { name, .. } => {
                if in_text {
                    h = mix(h, text_len);
                    in_text = false;
                    text_len = 0;
                }
                h = mix(h, 4);
                h = fold_str_lower(h, name);
            }
            NodeData::Document | NodeData::ProcessingInstruction { .. } => {
                if in_text {
                    h = mix(h, text_len);
                    in_text = false;
                    text_len = 0;
                }
            }
        }
    }

    if in_text {
        h = mix(h, text_len);
    }
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut doc_count: u64 = 0;
    let mut order: Vec<usize> = Vec::with_capacity(16);

    for raw in data.split(|&b| b == 0) {
        if raw.is_empty() {
            continue;
        }
        let src = match std::str::from_utf8(raw) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let dom = parse_document(RcDom::default(), Default::default()).one(src);
        h = walk_children(&dom.document, h, &mut order);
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
