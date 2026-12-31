use asciidork_ast::{
    AttrData, Block, BlockContent, BlockContext, DocContent, Inline, InlineNode, ListVariant,
    MacroNode, ReadAttr, Section, SpanKind, SpecialCharKind,
};
use asciidork_parser::prelude::{Bump, Parser, SourceFile};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_bytes_raw(mut h: u64, bs: &[u8]) -> u64 {
    for &b in bs {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline]
fn fold_str(h: u64, s: &str) -> u64 {
    let bs = s.as_bytes();
    fold_bytes_raw(mix(h, bs.len() as u64), bs)
}

struct PlainAcc {
    h: u64,
    len: u64,
}

fn walk_plain_nodes(nodes: &[InlineNode<'_>], acc: &mut PlainAcc) {
    for node in nodes {
        match &node.content {
            Inline::Text(s) => {
                let bs = s.as_bytes();
                acc.h = fold_bytes_raw(acc.h, bs);
                acc.len += bs.len() as u64;
            }
            Inline::Span(_, _, children) | Inline::Quote(_, children) | Inline::InlinePassthru(children) => {
                walk_plain_nodes(&children[..], acc);
            }
            Inline::Newline => {
                acc.h = mix(acc.h, b' ' as u64);
                acc.len += 1;
            }
            Inline::MultiCharWhitespace(ws) => {
                let bs = ws.as_bytes();
                acc.h = fold_bytes_raw(acc.h, bs);
                acc.len += bs.len() as u64;
            }
            Inline::SpecialChar(sc) => {
                let b = match sc {
                    SpecialCharKind::Ampersand => b'&',
                    SpecialCharKind::LessThan => b'<',
                    SpecialCharKind::GreaterThan => b'>',
                };
                acc.h = mix(acc.h, b as u64);
                acc.len += 1;
            }
            _ => {}
        }
    }
}

fn fold_plain_nodes(h: u64, nodes: &[InlineNode<'_>]) -> u64 {
    let mut acc = PlainAcc { h, len: 0 };
    walk_plain_nodes(nodes, &mut acc);
    mix(acc.h, acc.len)
}

fn fold_listing_nodes(mut h: u64, nodes: &[InlineNode<'_>]) -> u64 {
    let mut byte_len: u64 = 0;
    let mut newlines: u64 = 0;
    for node in nodes {
        match &node.content {
            Inline::Text(s) => {
                let bs = s.as_bytes();
                h = fold_bytes_raw(h, bs);
                byte_len += bs.len() as u64;
            }
            Inline::Newline => {
                h = mix(h, b'\n' as u64);
                byte_len += 1;
                newlines += 1;
            }
            Inline::MultiCharWhitespace(ws) => {
                let bs = ws.as_bytes();
                h = fold_bytes_raw(h, bs);
                byte_len += bs.len() as u64;
            }
            Inline::SpecialChar(sc) => {
                let b = match sc {
                    SpecialCharKind::Ampersand => b'&',
                    SpecialCharKind::LessThan => b'<',
                    SpecialCharKind::GreaterThan => b'>',
                };
                h = mix(h, b as u64);
                byte_len += 1;
            }
            _ => {}
        }
    }
    let line_count = if byte_len == 0 && newlines == 0 {
        0
    } else {
        newlines + 1
    };
    mix(mix(h, byte_len), line_count)
}

struct InlineAcc {
    h: u64,
    text_len: u64,
    bold: u64,
    italic: u64,
    mono: u64,
    links: u64,
}

fn walk_inlines(nodes: &[InlineNode<'_>], acc: &mut InlineAcc) {
    for node in nodes {
        match &node.content {
            Inline::Text(s) => {
                let bs = s.as_bytes();
                acc.h = fold_bytes_raw(acc.h, bs);
                acc.text_len += bs.len() as u64;
            }
            Inline::Newline => {
                acc.h = mix(acc.h, b' ' as u64);
                acc.text_len += 1;
            }
            Inline::MultiCharWhitespace(ws) => {
                let bs = ws.as_bytes();
                acc.h = fold_bytes_raw(acc.h, bs);
                acc.text_len += bs.len() as u64;
            }
            Inline::SpecialChar(sc) => {
                let b = match sc {
                    SpecialCharKind::Ampersand => b'&',
                    SpecialCharKind::LessThan => b'<',
                    SpecialCharKind::GreaterThan => b'>',
                };
                acc.h = mix(acc.h, b as u64);
                acc.text_len += 1;
            }
            Inline::Span(kind, _, children) => {
                match kind {
                    SpanKind::Bold => acc.bold += 1,
                    SpanKind::Italic => acc.italic += 1,
                    SpanKind::Mono | SpanKind::LitMono => acc.mono += 1,
                    _ => {}
                }
                walk_inlines(&children[..], acc);
            }
            Inline::Macro(MacroNode::Link { target, .. }) => {
                acc.links += 1;
                acc.h = fold_str(acc.h, target.src.as_str());
            }
            _ => {}
        }
    }
}

fn fold_inlines(h: u64, nodes: &[InlineNode<'_>]) -> u64 {
    let mut acc = InlineAcc {
        h,
        text_len: 0,
        bold: 0,
        italic: 0,
        mono: 0,
        links: 0,
    };
    walk_inlines(nodes, &mut acc);
    let mut out = mix(acc.h, acc.text_len);
    out = mix(out, acc.bold);
    out = mix(out, acc.italic);
    out = mix(out, acc.mono);
    mix(out, acc.links)
}

fn fold_section(sec: &Section<'_>, mut h: u64, mut total: u64) -> Option<(u64, u64)> {
    total += 1;
    h = mix(mix(h, 1), sec.level as u64);
    let id = sec.id.as_deref().unwrap_or("");
    h = fold_str(h, id);
    h = fold_plain_nodes(h, &sec.heading[..]);
    h = mix(h, sec.blocks.len() as u64);
    fold_blocks(&sec.blocks[..], h, total)
}

fn fold_blocks(blocks: &[Block<'_>], mut h: u64, mut total: u64) -> Option<(u64, u64)> {
    for block in blocks {
        match (&block.context, &block.content) {
            (_, BlockContent::Section(sec)) => {
                let (nh, nt) = fold_section(sec, h, total)?;
                h = nh;
                total = nt;
            }
            (BlockContext::Paragraph, BlockContent::Simple(inlines)) => {
                total += 1;
                h = mix(h, 2);
                h = fold_inlines(h, &inlines[..]);
            }
            (BlockContext::Listing, BlockContent::Simple(inlines)) => {
                total += 1;
                h = mix(h, 3);
                match block.meta.attrs.source_language() {
                    Some(lang) => {
                        h = mix(h, 1);
                        h = fold_str(h, lang);
                    }
                    None => {
                        h = mix(h, 0);
                    }
                }
                h = fold_listing_nodes(h, &inlines[..]);
            }
            (_, BlockContent::List { variant, items, .. }) => {
                total += 1;
                let tag = match variant {
                    ListVariant::Unordered => 4u64,
                    ListVariant::Ordered => 5u64,
                    _ => return None,
                };
                h = mix(mix(h, tag), items.len() as u64);
                for item in items {
                    h = fold_inlines(h, &item.principle[..]);
                }
            }
            (
                BlockContext::AdmonitionNote
                | BlockContext::AdmonitionTip
                | BlockContext::AdmonitionImportant
                | BlockContext::AdmonitionWarning
                | BlockContext::AdmonitionCaution,
                BlockContent::Simple(inlines),
            ) => {
                total += 1;
                let ktag = match block.context {
                    BlockContext::AdmonitionNote => 1u64,
                    BlockContext::AdmonitionTip => 2u64,
                    BlockContext::AdmonitionImportant => 3u64,
                    BlockContext::AdmonitionWarning => 4u64,
                    BlockContext::AdmonitionCaution => 5u64,
                    _ => return None,
                };
                h = mix(mix(h, 6), ktag);
                h = fold_inlines(h, &inlines[..]);
            }
            (_, BlockContent::Table(tbl)) => {
                total += 1;
                let has_head = if tbl.header_row.is_some() { 1u64 } else { 0u64 };
                h = mix(mix(mix(h, 7), has_head), tbl.rows.len() as u64);
                if let Some(hr) = &tbl.header_row {
                    h = mix(h, hr.cells.len() as u64);
                }
                for row in &tbl.rows {
                    h = mix(h, row.cells.len() as u64);
                }
            }
            _ => return None,
        }
    }
    Some((h, total))
}

fn fold_attr(h: u64, meta: &asciidork_ast::DocumentMeta, key: &str) -> u64 {
    match meta.str(key) {
        Some(v) => fold_str(mix(h, 1), v),
        None => mix(h, 0),
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut doc_count: u64 = 0;
    let mut total_blocks: u64 = 0;
    let mut bump = Bump::new();

    for chunk in data.split(|&b| b == 0) {
        if chunk.is_empty() {
            return REJECTED;
        }
        let src = match core::str::from_utf8(chunk) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };

        bump.reset();
        let parsed = match Parser::from_str(src, SourceFile::Tmp, &bump).parse() {
            Ok(res) => res,
            Err(_) => return REJECTED,
        };
        let doc = &parsed.document;

        let Some(title) = doc.title() else {
            return REJECTED;
        };
        h = mix(h, 1);
        h = fold_plain_nodes(h, &title.main[..]);

        h = fold_attr(h, &doc.meta, "project");
        h = fold_attr(h, &doc.meta, "version");
        h = fold_attr(h, &doc.meta, "owner");
        h = fold_attr(h, &doc.meta, "status");

        match &doc.content {
            DocContent::Sections(sectioned) => {
                let pre_len = sectioned.preamble.as_ref().map_or(0, |p| p.len());
                h = mix(h, (pre_len + sectioned.sections.len()) as u64);
                if let Some(pre) = &sectioned.preamble {
                    let Some((nh, nt)) = fold_blocks(&pre[..], h, total_blocks) else {
                        return REJECTED;
                    };
                    h = nh;
                    total_blocks = nt;
                }
                for sec in &sectioned.sections {
                    let Some((nh, nt)) = fold_section(sec, h, total_blocks) else {
                        return REJECTED;
                    };
                    h = nh;
                    total_blocks = nt;
                }
            }
            DocContent::Blocks(blocks) => {
                h = mix(h, blocks.len() as u64);
                let Some((nh, nt)) = fold_blocks(&blocks[..], h, total_blocks) else {
                    return REJECTED;
                };
                h = nh;
                total_blocks = nt;
            }
            DocContent::Parts(_) => return REJECTED,
        }

        doc_count += 1;
    }

    mix(mix(h, doc_count), total_blocks)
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
