use rtf_parser::{
    Alignment, CharacterSet, FontFamily, Painter, Paragraph, RtfDocument, SpaceBetweenLine,
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

const TAG_DOC: u64 = 0x10;
const TAG_FONT: u64 = 0x21;
const TAG_COLOR: u64 = 0x22;
const TAG_BLOCK: u64 = 0x31;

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
fn charset_code(cs: &CharacterSet) -> u64 {
    match cs {
        CharacterSet::Ansi => 0,
        CharacterSet::Mac => 1,
        CharacterSet::Pc => 2,
        CharacterSet::Pca => 3,
    }
}

#[inline(always)]
fn font_family_code(ff: &FontFamily) -> u64 {
    match ff {
        FontFamily::Nil => 0,
        FontFamily::Roman => 1,
        FontFamily::Swiss => 2,
        FontFamily::Modern => 3,
        FontFamily::Script => 4,
        FontFamily::Decor => 5,
        FontFamily::Tech => 6,
        FontFamily::Bidi => 7,
    }
}

#[inline(always)]
fn alignment_code(a: Alignment) -> u64 {
    match a {
        Alignment::LeftAligned => 0,
        Alignment::RightAligned => 1,
        Alignment::Center => 2,
        Alignment::Justify => 3,
    }
}

#[inline(always)]
fn fold_painter(h0: u64, p: &Painter) -> u64 {
    let mut h = mix(h0, p.font_ref as u64);
    h = mix(h, p.font_size as u64);
    h = mix(h, p.color_ref as u64);
    let flags: u64 = (if p.bold { 1 } else { 0 })
        | (if p.italic { 2 } else { 0 })
        | (if p.underline { 4 } else { 0 })
        | (if p.strike { 8 } else { 0 })
        | (if p.superscript { 16 } else { 0 })
        | (if p.subscript { 32 } else { 0 })
        | (if p.smallcaps { 64 } else { 0 });
    mix(h, flags)
}

#[inline(always)]
fn fold_paragraph(h0: u64, para: &Paragraph) -> u64 {
    let mut h = mix(h0, alignment_code(para.alignment));
    h = mix(h, (para.spacing.before as u32) as u64);
    h = mix(h, (para.spacing.after as u32) as u64);
    h = match para.spacing.between_line {
        SpaceBetweenLine::Auto => mix(h, 0),
        SpaceBetweenLine::Value(v) => mix(mix(h, 1), (v as u32) as u64),
        SpaceBetweenLine::Invalid => mix(h, 2),
    };
    mix(h, (para.tab_width as u32) as u64)
}

fn fold_one_doc(doc_bytes: &[u8]) -> Option<(u64, u64, u64)> {
    if doc_bytes.is_empty() {
        return None;
    }
    let text = core::str::from_utf8(doc_bytes).ok()?;
    let doc = RtfDocument::try_from(text).ok()?;

    let mut font_cnt: u64 = 0;
    let mut font_sum: u64 = 0;
    let mut font_xor: u64 = 0;
    for (&id, font) in &doc.header.font_table {
        let nb = font.name.as_bytes();
        let mut fh = mix(mix(mix(FNV_OFFSET, TAG_FONT), id as u64), font_family_code(&font.font_family));
        fh = fold_bytes(fh, nb);
        fh = mix(fh, nb.len() as u64);
        fh = mix(fh, fh >> 32);
        font_sum = font_sum.wrapping_add(fh);
        font_xor ^= fh;
        font_cnt += 1;
    }

    let mut col_cnt: u64 = 0;
    let mut col_sum: u64 = 0;
    let mut col_xor: u64 = 0;
    for (&id, col) in &doc.header.color_table {
        let mut ch = mix(
            mix(
                mix(
                    mix(mix(FNV_OFFSET, TAG_COLOR), id as u64),
                    col.red as u64,
                ),
                col.green as u64,
            ),
            col.blue as u64,
        );
        ch = mix(ch, ch >> 32);
        col_sum = col_sum.wrapping_add(ch);
        col_xor ^= ch;
        col_cnt += 1;
    }

    let mut h_body: u64 = FNV_OFFSET;
    let mut block_count: u64 = 0;
    let mut total_text_bytes: u64 = 0;
    for block in &doc.body {
        let tb = block.text.as_bytes();
        h_body = mix(h_body, TAG_BLOCK);
        h_body = fold_painter(h_body, &block.painter);
        h_body = fold_paragraph(h_body, &block.paragraph);
        h_body = fold_bytes(h_body, tb);
        h_body = mix(h_body, tb.len() as u64);
        block_count += 1;
        total_text_bytes += tb.len() as u64;
    }
    if block_count == 0 {
        return None;
    }

    let mut hd = mix(FNV_OFFSET, TAG_DOC);
    hd = mix(hd, charset_code(&doc.header.character_set));
    hd = mix(hd, doc.header.code_page.unwrap_or(0) as u64);
    hd = mix(mix(mix(hd, font_cnt), font_sum), font_xor);
    hd = mix(mix(mix(hd, col_cnt), col_sum), col_xor);
    hd = mix(hd, h_body);
    hd = mix(hd, block_count);
    hd = mix(hd, total_text_bytes);
    Some((hd, block_count, total_text_bytes))
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 5 {
        return REJECTED;
    }
    let mut pos: usize = 0;
    let mut h_all: u64 = FNV_OFFSET;
    let mut doc_count: u64 = 0;
    let mut all_blocks: u64 = 0;
    let mut all_bytes: u64 = 0;

    while pos < n {
        if pos + 4 > n {
            return REJECTED;
        }
        let doc_len = u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
        pos += 4;
        if doc_len == 0 || pos + doc_len > n {
            return REJECTED;
        }
        let (hd, bc, tb) = match fold_one_doc(&data[pos..pos + doc_len]) {
            Some(v) => v,
            None => return REJECTED,
        };
        h_all = mix(h_all, hd);
        doc_count += 1;
        all_blocks += bc;
        all_bytes += tb;
        pos += doc_len;
    }

    if doc_count == 0 {
        return REJECTED;
    }
    let h = mix(mix(mix(h_all, doc_count), all_blocks), all_bytes);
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
