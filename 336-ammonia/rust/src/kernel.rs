const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
pub const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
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

#[inline]
fn read_u32_le(data: &[u8], at: usize) -> u32 {
    u32::from_le_bytes([data[at], data[at + 1], data[at + 2], data[at + 3]])
}

fn make_custom_builder() -> ammonia::Builder<'static> {
    let mut b = ammonia::Builder::new();
    b.add_allowed_classes("span", &["badge", "highlight", "note"]);
    b.add_allowed_classes("div", &["card", "callout"]);
    b.add_allowed_classes("code", &["lang-rust", "lang-blood"]);
    b.url_relative(ammonia::UrlRelative::Deny);
    b
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.len() < 20 || &data[0..4] != b"AMM1" {
        return REJECTED;
    }
    let n_default = read_u32_le(data, 4) as usize;
    let n_custom = read_u32_le(data, 8) as usize;
    let n_plain = read_u32_le(data, 12) as usize;
    let n_text = read_u32_le(data, 16) as usize;

    let mut pos = 20usize;
    let mut h = FNV_OFFSET;
    let mut out = Vec::<u8>::with_capacity(4096);

    // 1. Default policy HTML sanitization
    for _ in 0..n_default {
        if pos + 4 > data.len() {
            return REJECTED;
        }
        let slen = read_u32_le(data, pos) as usize;
        pos += 4;
        if pos + slen > data.len() {
            return REJECTED;
        }
        let Ok(doc) = std::str::from_utf8(&data[pos..pos + slen]) else {
            return REJECTED;
        };
        pos += slen;
        let cleaned = ammonia::clean(doc);
        let cb = cleaned.as_bytes();
        h = mix(h, cb.len() as u64);
        h = fold_bytes(h, cb);
    }

    // 2. Custom Builder (allowed_classes + UrlRelative::Deny)
    let custom = make_custom_builder();
    for _ in 0..n_custom {
        if pos + 4 > data.len() {
            return REJECTED;
        }
        let slen = read_u32_le(data, pos) as usize;
        pos += 4;
        if pos + slen > data.len() {
            return REJECTED;
        }
        let Ok(doc) = std::str::from_utf8(&data[pos..pos + slen]) else {
            return REJECTED;
        };
        pos += slen;
        out.clear();
        if custom.clean(doc).write_to(&mut out).is_err() {
            return REJECTED;
        }
        h = mix(h, out.len() as u64);
        h = fold_bytes(h, &out);
    }

    // 3. Plain-text fast path + is_html
    for _ in 0..n_plain {
        if pos + 4 > data.len() {
            return REJECTED;
        }
        let slen = read_u32_le(data, pos) as usize;
        pos += 4;
        if pos + slen > data.len() {
            return REJECTED;
        }
        let Ok(doc) = std::str::from_utf8(&data[pos..pos + slen]) else {
            return REJECTED;
        };
        pos += slen;
        let ih = if ammonia::is_html(doc) { 1u64 } else { 0u64 };
        h = mix(h, ih);
        let cleaned = ammonia::clean(doc);
        let cb = cleaned.as_bytes();
        h = mix(h, cb.len() as u64);
        h = fold_bytes(h, cb);
    }

    // 4. clean_text + is_html
    for _ in 0..n_text {
        if pos + 4 > data.len() {
            return REJECTED;
        }
        let slen = read_u32_le(data, pos) as usize;
        pos += 4;
        if pos + slen > data.len() {
            return REJECTED;
        }
        let Ok(doc) = std::str::from_utf8(&data[pos..pos + slen]) else {
            return REJECTED;
        };
        pos += slen;
        let ih = if ammonia::is_html(doc) { 1u64 } else { 0u64 };
        h = mix(h, ih);
        let escaped = ammonia::clean_text(doc);
        let eb = escaped.as_bytes();
        h = mix(h, eb.len() as u64);
        h = fold_bytes(h, eb);
    }

    if pos != data.len() {
        return REJECTED;
    }
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let s64 = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s64 ^ i);
    }
    h
}
