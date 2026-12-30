use tantivy::collector::{Count, TopDocs};
use tantivy::merge_policy::NoMergePolicy;
use tantivy::query::QueryParser;
use tantivy::schema::{
    Facet, FacetOptions, Schema, TantivyDocument, Value, FAST, INDEXED, STORED, TEXT,
};
use tantivy::{Index, IndexWriter, ReloadPolicy};

const P: u64 = 0x0100_0000_01b3;
const FNV0: u64 = 0xcbf2_9ce4_8422_2325;
pub const REJECTED: u64 = 0xdead_beef_dead_beef;
const NO_HIT_ID: u64 = u64::MAX;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(P)
}

fn run_index_and_queries(docs_bytes: &[u8], queries_bytes: &[u8]) -> Option<u64> {
    let mut sb = Schema::builder();
    let id_field = sb.add_u64_field("id", STORED);
    let price_field = sb.add_u64_field("price", INDEXED | FAST | STORED);
    let cat_field = sb.add_facet_field("cat", FacetOptions::default());
    let title_field = sb.add_text_field("title", TEXT);
    let body_field = sb.add_text_field("body", TEXT);
    let schema = sb.build();

    let index = Index::create_in_ram(schema);
    let mut writer: IndexWriter = index.writer_with_num_threads(1, 15_000_000).ok()?;
    writer.set_merge_policy(Box::new(NoMergePolicy));

    let mut doc_count: u64 = 0;
    for raw_line in docs_bytes.split(|&b| b == b'\n') {
        let line = match raw_line.strip_suffix(b"\r") {
            Some(s) => s,
            None => raw_line,
        };
        if line.is_empty() {
            continue;
        }
        let line_str = std::str::from_utf8(line).ok()?;
        let mut parts = line_str.splitn(5, '\t');
        let id_val: u64 = parts.next()?.parse().ok()?;
        let price_val: u64 = parts.next()?.parse().ok()?;
        let cat_str = parts.next()?;
        let title_str = parts.next()?;
        let body_str = parts.next()?;
        let facet = Facet::from_text(cat_str).ok()?;

        let mut doc = TantivyDocument::new();
        doc.add_u64(id_field, id_val);
        doc.add_u64(price_field, price_val);
        doc.add_facet(cat_field, facet);
        doc.add_text(title_field, title_str);
        doc.add_text(body_field, body_str);
        writer.add_document(doc).ok()?;
        doc_count += 1;
    }

    if doc_count == 0 {
        return None;
    }
    writer.commit().ok()?;
    drop(writer);

    let reader = index
        .reader_builder()
        .reload_policy(ReloadPolicy::Manual)
        .try_into()
        .ok()?;
    let searcher = reader.searcher();
    let qp = QueryParser::for_index(&index, vec![title_field, body_field]);

    let mut h = mix(FNV0, doc_count);
    let mut query_count: u64 = 0;
    for raw_line in queries_bytes.split(|&b| b == b'\n') {
        let line = match raw_line.strip_suffix(b"\r") {
            Some(s) => s,
            None => raw_line,
        };
        if line.is_empty() {
            continue;
        }
        let qstr = std::str::from_utf8(line).ok()?;
        let query = qp.parse_query(qstr).ok()?;
        let top = searcher
            .search(&query, &TopDocs::with_limit(10).order_by_score())
            .ok()?;
        let total_hits = searcher.search(&query, &Count).ok()? as u64;

        let top1_id = if top.is_empty() {
            NO_HIT_ID
        } else {
            let stored_doc = searcher.doc::<TantivyDocument>(top[0].1).ok()?;
            stored_doc.get_first(id_field)?.as_u64()?
        };

        h = mix(h, total_hits);
        h = mix(h, top1_id);
        query_count += 1;
    }

    if query_count == 0 {
        return None;
    }
    h = mix(h, query_count);
    Some(if h == REJECTED { h ^ 1 } else { h })
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }
    let sep = match data.iter().position(|&b| b == 0) {
        Some(pos) => pos,
        None => return REJECTED,
    };
    if sep == 0 || sep + 1 >= data.len() {
        return REJECTED;
    }
    run_index_and_queries(&data[..sep], &data[sep + 1..]).unwrap_or(REJECTED)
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
