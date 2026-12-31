use linkify::{LinkFinder, LinkKind};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn read_u32_le(data: &[u8], at: usize) -> usize {
    u32::from_le_bytes([data[at], data[at + 1], data[at + 2], data[at + 3]]) as usize
}

#[inline(always)]
fn kind_tag(k: &LinkKind) -> u64 {
    match k {
        LinkKind::Url => 1,
        LinkKind::Email => 2,
        _ => 0,
    }
}

#[inline(always)]
fn opt_kind_tag(k: Option<&LinkKind>) -> u64 {
    match k {
        None => 0,
        Some(v) => kind_tag(v),
    }
}

fn fold_links(h0: u64, finder: &LinkFinder, text: &str) -> u64 {
    let mut h = h0;
    let mut count: u64 = 0;
    for link in finder.links(text) {
        h = mix(mix(mix(h, link.start() as u64), link.end() as u64), kind_tag(link.kind()));
        count = count.wrapping_add(1);
    }
    mix(h, count)
}

fn fold_spans(h0: u64, finder: &LinkFinder, text: &str) -> u64 {
    let mut h = h0;
    let mut count: u64 = 0;
    for span in finder.spans(text) {
        h = mix(mix(mix(h, span.start() as u64), span.end() as u64), opt_kind_tag(span.kind()));
        count = count.wrapping_add(1);
    }
    mix(h, count)
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.len() < 8 {
        return REJECTED;
    }
    if &data[0..4] != b"LKFY" {
        return REJECTED;
    }
    let payload_len = read_u32_le(data, 4);
    if 8 + payload_len != data.len() {
        return REJECTED;
    }
    let Ok(text) = std::str::from_utf8(&data[8..8 + payload_len]) else {
        return REJECTED;
    };

    let mut h = FNV_OFFSET;

    // Mode 1: Default (url_must_have_scheme=true, URL + Email) -> links() + spans()
    let f1 = LinkFinder::new();
    h = fold_links(h, &f1, text);
    h = fold_spans(h, &f1, text);

    // Mode 2: Scheme-less (url_must_have_scheme=false, URL + Email) -> links()
    let mut f2 = LinkFinder::new();
    f2.url_must_have_scheme(false);
    h = fold_links(h, &f2, text);

    // Mode 3: ASCII-only URLs + dotless email domains -> links()
    let mut f3 = LinkFinder::new();
    f3.url_can_be_iri(false);
    f3.email_domain_must_have_dot(false);
    h = fold_links(h, &f3, text);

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
