use opml::{OPML, Outline};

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
fn fold_str(h: u64, b: &[u8]) -> u64 {
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline(always)]
fn fold_opt_str(h: u64, opt: Option<&str>) -> u64 {
    match opt {
        Some(s) => fold_str(mix(h, 1), s.as_bytes()),
        None => mix(h, 0),
    }
}

#[inline(always)]
fn fold_opt_i32(h: u64, opt: Option<i32>) -> u64 {
    match opt {
        Some(v) => mix(mix(h, 1), (v as u32) as u64),
        None => mix(h, 0),
    }
}

#[inline(always)]
fn fold_opt_bool(h: u64, opt: Option<bool>) -> u64 {
    match opt {
        Some(v) => mix(h, if v { 2 } else { 1 }),
        None => mix(h, 0),
    }
}

fn fold_outline(mut h: u64, o: &Outline, depth: u64, total_outlines: &mut u64) -> u64 {
    *total_outlines += 1;
    h = mix(h, 0x1001);
    h = mix(h, depth);
    h = fold_str(h, o.text.as_bytes());
    h = fold_opt_str(h, o.r#type.as_deref());
    h = fold_opt_str(h, o.title.as_deref());
    h = fold_opt_str(h, o.xml_url.as_deref());
    h = fold_opt_str(h, o.html_url.as_deref());
    h = fold_opt_str(h, o.description.as_deref());
    h = fold_opt_str(h, o.category.as_deref());
    h = fold_opt_str(h, o.language.as_deref());
    h = fold_opt_bool(h, o.is_comment);
    h = fold_opt_bool(h, o.is_breakpoint);
    for child in &o.outlines {
        h = fold_outline(h, child, depth + 1, total_outlines);
    }
    h = mix(h, 0x1002);
    mix(h, o.outlines.len() as u64)
}

pub fn one_call(data: &[u8]) -> u64 {
    let xml = match std::str::from_utf8(data) {
        Ok(s) => s,
        Err(_) => return REJECTED,
    };
    let doc = match OPML::from_str(xml) {
        Ok(d) => d,
        Err(_) => return REJECTED,
    };

    let mut h: u64 = fold_str(FNV_OFFSET, doc.version.as_bytes());
    match &doc.head {
        Some(head) => {
            h = mix(h, 1);
            h = fold_opt_str(h, head.title.as_deref());
            h = fold_opt_str(h, head.date_created.as_deref());
            h = fold_opt_str(h, head.date_modified.as_deref());
            h = fold_opt_str(h, head.owner_name.as_deref());
            h = fold_opt_str(h, head.owner_email.as_deref());
            h = fold_opt_str(h, head.owner_id.as_deref());
            h = fold_opt_str(h, head.docs.as_deref());
            h = fold_opt_str(h, head.expansion_state.as_deref());
            h = fold_opt_i32(h, head.vert_scroll_state);
            h = fold_opt_i32(h, head.window_top);
            h = fold_opt_i32(h, head.window_left);
            h = fold_opt_i32(h, head.window_bottom);
            h = fold_opt_i32(h, head.window_right);
        }
        None => {
            h = mix(h, 0);
        }
    }

    let mut total_outlines: u64 = 0;
    for o in &doc.body.outlines {
        h = fold_outline(h, o, 0, &mut total_outlines);
    }
    if total_outlines == 0 {
        return REJECTED;
    }
    h = mix(h, total_outlines);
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
