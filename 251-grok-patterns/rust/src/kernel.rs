use grok::{Grok, Pattern};

const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
pub const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_bytes(mut h: u64, bytes: &[u8]) -> u64 {
    for &b in bytes {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline]
fn read_u16_le(data: &[u8], off: &mut usize) -> Option<usize> {
    if *off + 2 > data.len() {
        return None;
    }
    let v = u16::from_le_bytes([data[*off], data[*off + 1]]) as usize;
    *off += 2;
    Some(v)
}

#[inline]
fn read_u32_le(data: &[u8], off: &mut usize) -> Option<usize> {
    if *off + 4 > data.len() {
        return None;
    }
    let v = u32::from_le_bytes([
        data[*off],
        data[*off + 1],
        data[*off + 2],
        data[*off + 3],
    ]) as usize;
    *off += 4;
    Some(v)
}

#[inline]
fn read_str16<'a>(data: &'a [u8], off: &mut usize) -> Option<&'a str> {
    let slen = read_u16_le(data, off)?;
    if *off + slen > data.len() {
        return None;
    }
    let s = std::str::from_utf8(&data[*off..*off + slen]).ok()?;
    *off += slen;
    Some(s)
}

struct CompiledRule<'a> {
    pattern: Pattern,
    fields: Vec<&'a str>,
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.len() < 12 || &data[0..4] != b"GRK1" {
        return REJECTED;
    }
    let mut off: usize = 4;
    let Some(num_defs) = read_u16_le(data, &mut off) else {
        return REJECTED;
    };
    let Some(num_rules) = read_u16_le(data, &mut off) else {
        return REJECTED;
    };
    let Some(num_lines) = read_u32_le(data, &mut off) else {
        return REJECTED;
    };
    if num_rules == 0 || num_lines == 0 {
        return REJECTED;
    }

    let mut grok = Grok::empty();
    for _ in 0..num_defs {
        let Some(name) = read_str16(data, &mut off) else {
            return REJECTED;
        };
        let Some(expr) = read_str16(data, &mut off) else {
            return REJECTED;
        };
        grok.add_pattern(name, expr);
    }

    let mut rules: Vec<CompiledRule<'_>> = Vec::with_capacity(num_rules);
    for _ in 0..num_rules {
        let Some(pat_src) = read_str16(data, &mut off) else {
            return REJECTED;
        };
        let Some(nfields) = read_u16_le(data, &mut off) else {
            return REJECTED;
        };
        let Ok(pattern) = grok.compile(pat_src, true) else {
            return REJECTED;
        };
        let mut fields = Vec::with_capacity(nfields);
        for _ in 0..nfields {
            let Some(fname) = read_str16(data, &mut off) else {
                return REJECTED;
            };
            fields.push(fname);
        }
        rules.push(CompiledRule { pattern, fields });
    }

    let mut h: u64 = FNV_OFFSET;
    h = mix(h, num_defs as u64);
    h = mix(h, num_rules as u64);
    h = mix(h, num_lines as u64);

    let mut matched_lines: u64 = 0;
    let mut matched_fields: u64 = 0;

    for line_idx in 0..num_lines {
        if off >= data.len() {
            return REJECTED;
        }
        let ridx = data[off] as usize;
        off += 1;
        if ridx >= num_rules {
            return REJECTED;
        }
        let Some(line) = read_str16(data, &mut off) else {
            return REJECTED;
        };

        h = mix(h, line_idx as u64);
        h = mix(h, ridx as u64);

        let rule = &rules[ridx];
        if let Some(m) = rule.pattern.match_against(line) {
            matched_lines += 1;
            h = mix(h, 1);
            for (fi, &fname) in rule.fields.iter().enumerate() {
                if let Some(val) = m.get(fname) {
                    matched_fields += 1;
                    let fb = fname.as_bytes();
                    let vb = val.as_bytes();
                    h = mix(h, 2);
                    h = mix(h, fi as u64);
                    h = fold_bytes(h, fb);
                    h = mix(h, fb.len() as u64);
                    h = fold_bytes(h, vb);
                    h = mix(h, vb.len() as u64);
                } else {
                    h = mix(h, 3);
                    h = mix(h, fi as u64);
                }
            }
        } else {
            h = mix(h, 0);
        }
    }

    if off != data.len() {
        return REJECTED;
    }

    h = mix(h, matched_lines);
    h = mix(h, matched_fields);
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
