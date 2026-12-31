use chrono::Datelike;
use fb2::{
    AnnotationElement, Author, Cite, CiteElement, Date, Epigraph, EpigraphElement, FictionBook,
    Genre, Paragraph, Poem, PoemStanza, Section, SectionPart, Sequence, StyleElement,
    StyleLinkElement, Table, TableCellElement, Title, TitleElement,
};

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
fn fold_str(h: u64, s: &str) -> u64 {
    let b = s.as_bytes();
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline(always)]
fn fold_opt_str(h: u64, opt: Option<&str>) -> u64 {
    match opt {
        Some(s) => fold_str(mix(h, 1), s),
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

fn genre_snake(g: &Genre) -> Option<&'static str> {
    Some(match g {
        Genre::SfSpace => "sf_space",
        Genre::SciCosmos => "sci_cosmos",
        Genre::SciPhys => "sci_phys",
        Genre::ProseRusClassic => "prose_rus_classic",
        Genre::ProseHistory => "prose_history",
        Genre::SciHistory => "sci_history",
        Genre::CompProgramming => "comp_programming",
        Genre::CompOsnet => "comp_osnet",
        Genre::Computers => "computers",
        Genre::DetClassic => "det_classic",
        Genre::DetEspionage => "det_espionage",
        Genre::AdvMaritime => "adv_maritime",
        Genre::Poetry => "poetry",
        Genre::NonfBiography => "nonf_biography",
        Genre::SfCyberpunk => "sf_cyberpunk",
        Genre::SciPhilosophy => "sci_philosophy",
        Genre::ProseContemporary => "prose_contemporary",
        Genre::SciTech => "sci_tech",
        Genre::SfFantasy => "sf_fantasy",
        Genre::Nonfiction => "nonfiction",
        _ => return None,
    })
}

fn fold_date(h0: u64, opt: Option<&Date>) -> u64 {
    let Some(d) = opt else {
        return mix(h0, 0);
    };
    let mut h = mix(h0, 1);
    let code: u64 = match d.iso_date {
        Some(nd) => {
            ((nd.year() as i64) * 10000 + (nd.month() as i64) * 100 + (nd.day() as i64)) as u64
        }
        None => 0,
    };
    h = mix(h, code);
    fold_opt_str(h, d.display_date.as_deref())
}

fn fold_author(h0: u64, tag: u64, a: &Author) -> u64 {
    let mut h = mix(h0, tag);
    match a {
        Author::Verbose(v) => {
            h = mix(h, 1);
            h = fold_str(mix(h, 1), &v.first_name.value);
            h = fold_opt_str(h, v.middle_name.as_ref().map(|t| t.value.as_str()));
            h = fold_str(mix(h, 1), &v.last_name.value);
            h = fold_opt_str(h, v.nickname.as_ref().map(|t| t.value.as_str()));
            h = mix(h, v.emails.len() as u64);
            for em in &v.emails {
                h = fold_str(h, em);
            }
            fold_opt_str(h, v.id.as_deref())
        }
        Author::Anonymous(an) => {
            h = mix(h, 0);
            h = mix(mix(mix(h, 0), 0), 0);
            h = fold_opt_str(h, an.nickname.as_ref().map(|t| t.value.as_str()));
            h = mix(h, an.emails.len() as u64);
            for em in &an.emails {
                h = fold_str(h, em);
            }
            fold_opt_str(h, an.id.as_deref())
        }
    }
}

fn fold_sequence(h0: u64, tag: u64, seq: &Sequence, depth: u64) -> u64 {
    let mut h = mix(mix(h0, tag), depth);
    h = fold_opt_str(h, seq.name.as_deref());
    h = fold_opt_i32(h, seq.number);
    for child in &seq.sequences {
        h = fold_sequence(h, tag, child, depth + 1);
    }
    h
}

fn fold_link_elements(mut h: u64, elems: &[StyleLinkElement]) -> u64 {
    for el in elems {
        match el {
            StyleLinkElement::Text(t) => {
                h = fold_str(mix(h, 0x0701), t);
            }
            StyleLinkElement::Strong { elements } => {
                h = fold_link_elements(mix(h, 0x0702), elements);
                h = mix(h, 0x07f2);
            }
            StyleLinkElement::Emphasis { elements } => {
                h = fold_link_elements(mix(h, 0x0703), elements);
                h = mix(h, 0x07f3);
            }
            StyleLinkElement::Strikethrough { elements } => {
                h = fold_link_elements(mix(h, 0x0705), elements);
                h = mix(h, 0x07f5);
            }
            StyleLinkElement::Code { elements } => {
                h = fold_link_elements(mix(h, 0x0706), elements);
                h = mix(h, 0x07f6);
            }
            StyleLinkElement::Subscript { elements } => {
                h = fold_link_elements(mix(h, 0x0707), elements);
                h = mix(h, 0x07f7);
            }
            StyleLinkElement::Superscript { elements } => {
                h = fold_link_elements(mix(h, 0x0708), elements);
                h = mix(h, 0x07f8);
            }
            StyleLinkElement::Style { elements } => {
                h = fold_link_elements(mix(h, 0x070a), elements);
                h = mix(h, 0x07fa);
            }
            StyleLinkElement::Image(img) => {
                h = mix(h, 0x0709);
                h = fold_opt_str(h, img.href.as_deref());
                h = fold_opt_str(h, img.alt.as_deref());
            }
        }
    }
    h
}

fn fold_style_elements(mut h: u64, elems: &[StyleElement]) -> u64 {
    for el in elems {
        match el {
            StyleElement::Text(t) => {
                h = fold_str(mix(h, 0x0701), t);
            }
            StyleElement::Strong(s) => {
                h = fold_style_elements(mix(h, 0x0702), &s.elements);
                h = mix(h, 0x07f2);
            }
            StyleElement::Emphasis(e) => {
                h = fold_style_elements(mix(h, 0x0703), &e.elements);
                h = mix(h, 0x07f3);
            }
            StyleElement::Link(link) => {
                h = mix(h, 0x0704);
                h = fold_opt_str(h, link.href.as_deref());
                h = fold_opt_str(h, link.kind.as_deref());
                h = fold_link_elements(h, &link.elements);
                h = mix(h, 0x07f4);
            }
            StyleElement::Strikethrough(s) => {
                h = fold_style_elements(mix(h, 0x0705), &s.elements);
                h = mix(h, 0x07f5);
            }
            StyleElement::Code(c) => {
                h = fold_style_elements(mix(h, 0x0706), &c.elements);
                h = mix(h, 0x07f6);
            }
            StyleElement::Subscript(s) => {
                h = fold_style_elements(mix(h, 0x0707), &s.elements);
                h = mix(h, 0x07f7);
            }
            StyleElement::Superscript(s) => {
                h = fold_style_elements(mix(h, 0x0708), &s.elements);
                h = mix(h, 0x07f8);
            }
            StyleElement::Style(ns) => {
                h = fold_style_elements(mix(h, 0x070a), &ns.elements);
                h = mix(h, 0x07fa);
            }
            StyleElement::Image(img) => {
                h = mix(h, 0x0709);
                h = fold_opt_str(h, img.href.as_deref());
                h = fold_opt_str(h, img.alt.as_deref());
            }
        }
    }
    h
}

fn fold_paragraph(h0: u64, tag: u64, p: &Paragraph) -> u64 {
    let mut h = mix(h0, tag);
    if tag == 0x0641 {
        h = fold_opt_str(h, p.id.as_deref());
    }
    h = fold_style_elements(h, &p.elements);
    mix(h, 0x07ff)
}

fn fold_title(h0: u64, title: &Title) -> u64 {
    let mut h = mix(h0, 0x0610);
    for el in &title.elements {
        match el {
            TitleElement::Paragraph(p) => h = fold_paragraph(h, 0x0641, p),
            TitleElement::EmptyLine => h = mix(h, 0x064d),
        }
    }
    mix(h, 0x061f)
}

fn fold_table(h0: u64, tbl: &Table) -> u64 {
    let mut h = mix(h0, 0x0649);
    for row in &tbl.rows {
        h = mix(h, 0x064a);
        for cell in &row.cells {
            match cell {
                TableCellElement::Head(c) => {
                    h = mix(mix(h, 0x064b), 1);
                    h = fold_style_elements(h, &c.elements);
                    h = mix(h, 0x07ff);
                }
                TableCellElement::Data(c) => {
                    h = mix(mix(h, 0x064b), 0);
                    h = fold_style_elements(h, &c.elements);
                    h = mix(h, 0x07ff);
                }
            }
        }
        h = mix(h, 0x065a);
    }
    mix(h, 0x0659)
}

fn fold_epigraph(h0: u64, ep: &Epigraph) -> u64 {
    let mut h = mix(h0, 0x0620);
    for el in &ep.elements {
        match el {
            EpigraphElement::Paragraph(p) => h = fold_paragraph(h, 0x0641, p),
            EpigraphElement::Poem(pm) => h = fold_poem(h, pm),
            EpigraphElement::Cite(c) => h = fold_cite(h, c),
            EpigraphElement::EmptyLine => h = mix(h, 0x064d),
        }
    }
    for ta in &ep.text_authors {
        h = fold_paragraph(h, 0x0645, ta);
    }
    mix(h, 0x062f)
}

fn fold_poem(h0: u64, poem: &Poem) -> u64 {
    let mut h = mix(h0, 0x0642);
    if let Some(t) = &poem.title {
        h = fold_title(h, t);
    }
    for ep in &poem.epigraphs {
        h = fold_epigraph(h, ep);
    }
    for item in &poem.stanzas {
        match item {
            PoemStanza::Subtitle(sub) => {
                h = fold_paragraph(h, 0x0646, sub);
            }
            PoemStanza::Stanza(st) => {
                h = mix(h, 0x0643);
                if let Some(t) = &st.title {
                    h = fold_title(h, t);
                }
                if let Some(sub) = &st.subtitle {
                    h = fold_paragraph(h, 0x0646, sub);
                }
                for v in &st.lines {
                    h = fold_paragraph(h, 0x0644, v);
                }
                h = mix(h, 0x0653);
            }
        }
    }
    for ta in &poem.text_authors {
        h = fold_paragraph(h, 0x0645, ta);
    }
    if let Some(d) = &poem.date {
        h = fold_date(mix(h, 0x064e), Some(d));
    }
    mix(h, 0x0652)
}

fn fold_cite(h0: u64, cite: &Cite) -> u64 {
    let mut h = mix(h0, 0x0647);
    for el in &cite.elements {
        match el {
            CiteElement::Paragraph(p) => h = fold_paragraph(h, 0x0641, p),
            CiteElement::Poem(pm) => h = fold_poem(h, pm),
            CiteElement::Subtitle(sub) => h = fold_paragraph(h, 0x0646, sub),
            CiteElement::Table(tbl) => h = fold_table(h, tbl),
            CiteElement::EmptyLine => h = mix(h, 0x064d),
        }
    }
    for ta in &cite.text_authors {
        h = fold_paragraph(h, 0x0645, ta);
    }
    mix(h, 0x0657)
}

fn fold_section(h0: u64, sec: &Section, depth: u64) -> u64 {
    let mut h = mix(mix(h0, 0x0630), depth);
    h = fold_opt_str(h, sec.id.as_deref());
    if let Some(sc) = &sec.content {
        if let Some(t) = &sc.title {
            h = fold_title(h, t);
        }
        for ep in &sc.epigraphs {
            h = fold_epigraph(h, ep);
        }
        if let Some(img) = &sc.image {
            h = mix(h, 0x064c);
            h = fold_opt_str(h, img.href.as_deref());
            h = fold_opt_str(h, img.alt.as_deref());
        }
        for part in &sc.content {
            match part {
                SectionPart::Paragraph(p) => h = fold_paragraph(h, 0x0641, p),
                SectionPart::Poem(pm) => h = fold_poem(h, pm),
                SectionPart::Subtitle(sub) => h = fold_paragraph(h, 0x0646, sub),
                SectionPart::Cite(c) => h = fold_cite(h, c),
                SectionPart::Table(tbl) => h = fold_table(h, tbl),
                SectionPart::Image(img) => {
                    h = mix(h, 0x064c);
                    h = fold_opt_str(h, img.href.as_deref());
                    h = fold_opt_str(h, img.alt.as_deref());
                }
                SectionPart::EmptyLine => h = mix(h, 0x064d),
            }
        }
        for child in &sc.sections {
            h = fold_section(h, child, depth + 1);
        }
    }
    mix(mix(h, 0x063f), depth)
}

fn fold_book(h0: u64, book: &FictionBook, raw_len: usize) -> Option<u64> {
    let mut h = mix(mix(h0, 0xfb20), raw_len as u64);

    // 1. Stylesheets
    for ss in &book.stylesheets {
        h = mix(h, 0x0101);
        h = fold_str(h, &ss.kind);
        h = fold_str(h, &ss.content);
    }
    h = mix(mix(h, 0x01ff), book.stylesheets.len() as u64);

    // 2. TitleInfo
    let ti = &book.description.title_info;
    for g in &ti.genres {
        let gname = genre_snake(&g.value)?;
        h = mix(mix(h, 0x0201), (g.match_percentage as u32) as u64);
        h = fold_str(h, gname);
    }
    for a in &ti.authors {
        h = fold_author(h, 0x0202, a);
    }
    if let Some(ann) = &ti.annotation {
        h = mix(h, 0x0204);
        for el in &ann.elements {
            match el {
                AnnotationElement::Paragraph(p) => h = fold_paragraph(h, 0x0641, p),
                AnnotationElement::Poem(pm) => h = fold_poem(h, pm),
                AnnotationElement::Cite(c) => h = fold_cite(h, c),
                AnnotationElement::Subtitle(sub) => h = fold_paragraph(h, 0x0646, sub),
                AnnotationElement::Table(tbl) => h = fold_table(h, tbl),
                AnnotationElement::EmptyLine => h = mix(h, 0x064d),
            }
        }
        h = mix(h, 0x0214);
    }
    if let Some(cov) = &ti.cover_page {
        for img in &cov.images {
            h = fold_opt_str(mix(h, 0x0207), img.href.as_deref());
        }
    }
    for tr in &ti.translators {
        h = fold_author(h, 0x020a, tr);
    }
    for seq in &ti.sequences {
        h = fold_sequence(h, 0x020b, seq, 0);
    }
    h = mix(h, 0x02ff);
    h = fold_str(h, &ti.book_title.value);
    h = fold_opt_str(h, ti.keywords.as_ref().map(|k| k.value.as_str()));
    h = fold_date(h, ti.date.as_ref());
    h = fold_str(h, &ti.lang);
    h = fold_opt_str(h, ti.src_lang.as_deref());

    // 3. DocumentInfo
    match &book.description.document_info {
        Some(di) => {
            h = mix(h, 0x0301);
            for a in &di.authors {
                h = fold_author(h, 0x0302, a);
            }
            for u in &di.src_urls {
                h = fold_str(mix(h, 0x0303), u);
            }
            for pub_a in &di.publishers {
                h = fold_author(h, 0x0304, pub_a);
            }
            h = mix(h, 0x03ff);
            h = fold_opt_str(h, di.program_used.as_ref().map(|t| t.value.as_str()));
            h = fold_date(h, di.date.as_ref());
            h = fold_opt_str(h, di.id.as_deref());
            match di.version {
                Some(v) => h = mix(mix(h, 1), v.to_bits()),
                None => h = mix(h, 0),
            }
        }
        None => {
            h = mix(h, 0x0300);
        }
    }

    // 4. PublishInfo
    match &book.description.publish_info {
        Some(pi) => {
            h = mix(h, 0x0401);
            for seq in &pi.sequences {
                h = fold_sequence(h, 0x0402, seq, 0);
            }
            h = mix(h, 0x04ff);
            h = fold_opt_str(h, pi.book_name.as_ref().map(|t| t.value.as_str()));
            h = fold_opt_str(h, pi.publisher.as_ref().map(|t| t.value.as_str()));
            h = fold_opt_str(h, pi.city.as_ref().map(|t| t.value.as_str()));
            h = fold_opt_i32(h, pi.year);
            h = fold_opt_str(h, pi.isbn.as_ref().map(|t| t.value.as_str()));
        }
        None => {
            h = mix(h, 0x0400);
        }
    }

    // 5. CustomInfo
    for ci in &book.description.custom_info {
        h = mix(h, 0x0501);
        h = fold_str(h, &ci.info_type);
        h = fold_str(h, &ci.content);
    }

    // 6. Bodies
    for body in &book.bodies {
        h = fold_opt_str(mix(h, 0x0601), body.name.as_deref());
        if let Some(img) = &body.image {
            h = mix(h, 0x064c);
            h = fold_opt_str(h, img.href.as_deref());
            h = fold_opt_str(h, img.alt.as_deref());
        }
        if let Some(t) = &body.title {
            h = fold_title(h, t);
        }
        for ep in &body.epigraphs {
            h = fold_epigraph(h, ep);
        }
        for sec in &body.sections {
            h = fold_section(h, sec, 0);
        }
        h = mix(h, 0x06ff);
    }

    // 7. Binaries
    for bin in &book.binaries {
        h = mix(h, 0x0801);
        h = fold_str(h, &bin.id);
        h = fold_str(h, &bin.content_type);
        h = fold_str(h, &bin.content);
    }
    h = mix(mix(h, 0x08ff), book.binaries.len() as u64);

    Some(h)
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 4 {
        return REJECTED;
    }
    let mut pos = 0usize;
    let mut book_count: u64 = 0;
    let mut h = FNV_OFFSET;

    while pos < n {
        if pos + 4 > n {
            return REJECTED;
        }
        let len = u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]])
            as usize;
        pos += 4;
        if len == 0 || pos + len > n {
            return REJECTED;
        }
        let xml = match std::str::from_utf8(&data[pos..pos + len]) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let book: FictionBook = match quick_xml::de::from_str(xml) {
            Ok(b) => b,
            Err(_) => return REJECTED,
        };
        h = match fold_book(h, &book, len) {
            Some(v) => v,
            None => return REJECTED,
        };
        pos += len;
        book_count += 1;
    }

    if book_count == 0 {
        return REJECTED;
    }
    h = mix(h, book_count);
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
