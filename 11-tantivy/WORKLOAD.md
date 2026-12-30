# 11-tantivy — In-Memory Full-Text Indexing & BM25 Search Engine

## Libraries Compared
- **Blood:** `tantivy` (`../11-tantivy`, `caps: []`, `0 unsafe`, pure `RamDirectory`, `"default"` tokenizer)
- **Rust:** `tantivy` `0.28.0-dev` (`../../../11-tantivy/_upstream/tantivy`, `default-features = false, features = []` — no mmap/lz4/zstd/stemmer, matching Blood's uncompressed store and `"default"` tokenizer), using single-threaded `IndexWriter` (`index.writer_with_num_threads(1, 15_000_000)` + `NoMergePolicy`) and `ReloadPolicy::Manual`.

## Fixture (`fixture.bin`)
Generated deterministically by `gen_fixture.mjs` in `DOCS\x00QUERIES` format:
- **400 documents** (`<id>\t<price>\t<category>\t<title>\t<body>`):
  - `id`: `u64` (`STORED`)
  - `price`: `u64` (`INDEXED | FAST | STORED`)
  - `cat`: hierarchical `Facet` across 8 paths (`/tech/systems`, `/tech/compilers`, `/tech/databases`, `/tech/network`, `/science/physics`, `/science/biology`, `/media/audio`, `/media/video`)
  - `title`, `body`: clean ASCII lowercase English text (`TEXT` with `"default"` tokenizer = `Simple` + `RemoveLong(40)` + `LowerCaser`)
- **30 queries** covering:
  - 6 single-term BM25 queries
  - 9 boolean queries (`AND`, `OR`, `AND -term`, `+must -must_not`, parenthesized combinations)
  - 6 exact phrase queries (`"..."`, including field-scoped `title:"distributed lock"`)
  - 9 numeric `u64` range (`price:[lo TO hi]`, `price:{lo TO hi}`) and hierarchical facet (`cat:/tech`, `cat:/tech/systems`, `cat:/science/physics`, `cat:/tech/databases`) queries

## Workload (`one_call`)
1. Parse the 400 documents from the `DOCS` section, create a fresh in-memory `RamDirectory` index, add all 400 documents, and `commit()`.
2. Open a `Searcher` and `QueryParser` over `[title, body]`.
3. For each of the 30 queries: parse with `QueryParser::parse_query`, run `TopDocs(limit = 10)` + `Count`, fetch the stored `id` of `top_docs[0]`, and fold `(total_hits, top1_doc_id)` into FNV-1a.

## Checksum Formula
```text
h = mix(FNV0, doc_count)
for each query:
    top_docs = search TopDocs(10)
    total_hits = search Count
    top1_id = stored id of top_docs[0] (or u64::MAX if empty)
    h = mix(h, total_hits)
    h = mix(h, top1_id)
h = mix(h, query_count)
if h == REJECTED { h ^ 1 } else { h }
```

## Notes on Determinism & `wasm32-unknown-unknown`
- **Score-margin determinism:** Every text/boolean/phrase/facet query has a uniquely dominant champion document (target terms repeated 5× in `title` and 6× in `body` vs at most 1× in `body` for non-champion hits, giving a >3× BM25 score gap), and the pure range query `price:[9950 TO 9999]` matches a single unique document (`id = 382`). This eliminates any sensitivity to `f32` vs `f64` BM25 rounding or `fieldnorm` tie-breaks.
- **Query-syntax parity note:** Negated conjunctions use `AND -term` / `+must -must_not` rather than `AND NOT term`, because upstream Tantivy's `query-grammar` lowers `a AND NOT b` into `(+a +(-b))` (whose nested all-`MustNot` `BooleanQuery` evaluates to `EmptyScorer`), whereas `a AND -b` lowers cleanly to `(+a -b)` in both Rust Tantivy and Blood `tantivy`.
- **WASM32 note:** Blood `tantivy` (`caps: []`, `0 unsafe`) compiles freestanding to `wasm32-unknown-unknown` with 0 host imports. Upstream Rust `tantivy` depends unconditionally on `std::thread`, `crossbeam-channel`, `rayon`, and `uuid/v4` (`getrandom`), so `wasm32-unknown-unknown` freestanding is unsupported on the Rust side (`wasm_rust_unsupported: true`); `run-all.mjs` handles this automatically while running the full Native duel and Blood WASM32 measurements.
