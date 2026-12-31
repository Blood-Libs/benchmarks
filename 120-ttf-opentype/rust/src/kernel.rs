use ttf_parser::{Face, GlyphId, OutlineBuilder};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;
const FIXTURE_MAGIC: u32 = 0x5454_4642; // "TTFB"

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
fn f32_bits(v: f32) -> u64 {
    if v == 0.0f32 {
        0u64
    } else {
        v.to_bits() as u64
    }
}

#[inline(always)]
fn read_u16_be(data: &[u8], at: usize) -> u16 {
    u16::from_be_bytes([data[at], data[at + 1]])
}

#[inline(always)]
fn read_u32_be(data: &[u8], at: usize) -> u32 {
    u32::from_be_bytes([data[at], data[at + 1], data[at + 2], data[at + 3]])
}

struct HashOutline {
    h: u64,
}

impl OutlineBuilder for HashOutline {
    #[inline(always)]
    fn move_to(&mut self, x: f32, y: f32) {
        let mut h = mix(self.h, 1);
        h = mix(h, f32_bits(x));
        self.h = mix(h, f32_bits(y));
    }

    #[inline(always)]
    fn line_to(&mut self, x: f32, y: f32) {
        let mut h = mix(self.h, 2);
        h = mix(h, f32_bits(x));
        self.h = mix(h, f32_bits(y));
    }

    #[inline(always)]
    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        let mut h = mix(self.h, 3);
        h = mix(h, f32_bits(x1));
        h = mix(h, f32_bits(y1));
        h = mix(h, f32_bits(x));
        self.h = mix(h, f32_bits(y));
    }

    #[inline(always)]
    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        let mut h = mix(self.h, 4);
        h = mix(h, f32_bits(x1));
        h = mix(h, f32_bits(y1));
        h = mix(h, f32_bits(x2));
        h = mix(h, f32_bits(y2));
        h = mix(h, f32_bits(x));
        self.h = mix(h, f32_bits(y));
    }

    #[inline(always)]
    fn close(&mut self) {
        self.h = mix(self.h, 5);
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let total_len = data.len();
    if total_len < 20 {
        return REJECTED;
    }
    if read_u32_be(data, 0) != FIXTURE_MAGIC {
        return REJECTED;
    }

    let font_count = read_u32_be(data, 4) as usize;
    let cp_count = read_u32_be(data, 8) as usize;
    let kern_count = read_u32_be(data, 12) as usize;
    let outline_count = read_u32_be(data, 16) as usize;
    if font_count == 0 {
        return REJECTED;
    }

    let cp_offset = 20usize;
    let cp_bytes = match cp_count.checked_mul(4) {
        Some(v) if v <= total_len - cp_offset => v,
        _ => return REJECTED,
    };
    let kern_offset = cp_offset + cp_bytes;
    let kern_bytes = match kern_count.checked_mul(4) {
        Some(v) if v <= total_len - kern_offset => v,
        _ => return REJECTED,
    };
    let outline_offset = kern_offset + kern_bytes;
    let outline_bytes = match outline_count.checked_mul(2) {
        Some(v) if v <= total_len - outline_offset => v,
        _ => return REJECTED,
    };

    let mut pos = outline_offset + outline_bytes;
    let mut h = FNV_OFFSET;
    h = mix(h, font_count as u64);
    h = mix(h, cp_count as u64);
    h = mix(h, kern_count as u64);
    h = mix(h, outline_count as u64);

    for _ in 0..font_count {
        if pos + 4 > total_len {
            return REJECTED;
        }
        let flen = read_u32_be(data, pos) as usize;
        pos += 4;
        if flen > total_len - pos {
            return REJECTED;
        }
        let font_bytes = &data[pos..pos + flen];
        pos += flen;

        let face = match Face::parse(font_bytes, 0) {
            Ok(f) => f,
            Err(_) => return REJECTED,
        };

        // 1. Global metrics
        h = mix(h, face.units_per_em() as u64);
        h = mix(h, (face.ascender() as u16) as u64);
        h = mix(h, (face.descender() as u16) as u64);
        h = mix(h, (face.line_gap() as u16) as u64);
        h = mix(h, face.number_of_glyphs() as u64);
        let bb = face.global_bounding_box();
        h = mix(h, (bb.x_min as u16) as u64);
        h = mix(h, (bb.y_min as u16) as u64);
        h = mix(h, (bb.x_max as u16) as u64);
        h = mix(h, (bb.y_max as u16) as u64);
        h = mix(h, face.weight().to_number() as u64);
        h = mix(h, face.width().to_number() as u64);
        let fbits = (if face.is_bold() { 1u64 } else { 0u64 })
            | (if face.is_italic() { 2u64 } else { 0u64 })
            | (if face.is_oblique() { 4u64 } else { 0u64 })
            | (if face.is_monospaced() { 8u64 } else { 0u64 });
        h = mix(h, fbits);
        let xh = match face.x_height() {
            Some(v) => (v as u16) as u64,
            None => 0xffff_ffffu64,
        };
        h = mix(h, xh);
        let ch = match face.capital_height() {
            Some(v) => (v as u16) as u64,
            None => 0xffff_ffffu64,
        };
        h = mix(h, ch);

        // 2. cmap (Format 4 + Format 12) + hmtx horizontal metrics
        for qi in 0..cp_count {
            let cp = read_u32_be(data, cp_offset + qi * 4);
            let gid_opt = char::from_u32(cp).and_then(|c| face.glyph_index(c));
            if let Some(gid) = gid_opt {
                h = mix(h, gid.0 as u64);
                let adv = match face.glyph_hor_advance(gid) {
                    Some(a) => a as u64,
                    None => 0x1_0000u64,
                };
                h = mix(h, adv);
                let lsb = match face.glyph_hor_side_bearing(gid) {
                    Some(s) => (s as u16) as u64,
                    None => 0x1_0000u64,
                };
                h = mix(h, lsb);
            } else {
                h = mix(h, 0xdead_0001u64);
            }
        }

        // 3. kern Format 0 binary search pairs
        let kern_sub = face.tables().kern.and_then(|kern| {
            kern.subtables
                .into_iter()
                .find(|st| st.horizontal && !st.has_cross_stream && !st.variable)
        });
        for ki in 0..kern_count {
            let kat = kern_offset + ki * 4;
            let left = GlyphId(read_u16_be(data, kat));
            let right = GlyphId(read_u16_be(data, kat + 2));
            if let Some(kv) = kern_sub.as_ref().and_then(|st| st.glyphs_kerning(left, right)) {
                h = mix(h, (kv as u16) as u64);
            } else {
                h = mix(h, 0xdead_0002u64);
            }
        }

        // 4. name table UTF-16BE -> UTF-8 records
        for rec in face.names() {
            h = mix(h, rec.name_id as u64);
            if let Some(s) = rec.to_string() {
                h = mix(h, s.len() as u64);
                h = fold_bytes(h, s.as_bytes());
            } else {
                h = mix(h, 0xdead_0003u64);
            }
        }

        // 5. post v2 glyph names (16 sampled glyphs)
        for gi in 0u16..16u16 {
            let gid = GlyphId(gi * 6);
            if let Some(gname) = face.glyph_name(gid) {
                h = mix(h, gname.len() as u64);
                h = fold_bytes(h, gname.as_bytes());
            } else {
                h = mix(h, 0xdead_0004u64);
            }
        }

        // 6. glyf simple & composite glyph outlines + tight bounding boxes
        for oi in 0..outline_count {
            let gid = GlyphId(read_u16_be(data, outline_offset + oi * 2));
            let mut ob = HashOutline { h };
            let rect_opt = face.outline_glyph(gid, &mut ob);
            h = ob.h;
            if let Some(r) = rect_opt {
                h = mix(h, (r.x_min as u16) as u64);
                h = mix(h, (r.y_min as u16) as u64);
                h = mix(h, (r.x_max as u16) as u64);
                h = mix(h, (r.y_max as u16) as u64);
            } else {
                h = mix(h, 0xdead_0005u64);
            }
        }
    }

    if pos != total_len {
        return REJECTED;
    }
    h = mix(h, font_count as u64);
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
