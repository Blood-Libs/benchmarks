# 45-html5 Benchmark Workload (WHATWG HTML5 Parse + Pre-Order DOM Tree Fold)

## Libraries Compared
- **Blood:** `html5` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — `html5.parse(src)` (WHATWG HTML5 SIMD fast-scan tokenizer, 2,231-entry named entity decoder, 23-mode tree builder with Adoption Agency & table foster parenting, flat-arena `Document` DOM).
- **Rust:** `html5ever` `0.40.1` + `markup5ever_rcdom` `0.40.1` (`servo/html5ever`, paths `../../../45-html5/_upstream/html5ever/html5ever` and `../../../45-html5/_upstream/html5ever/rcdom`) — `html5ever::parse_document(RcDom::default(), Default::default()).one(src)`.

## Fixture (`fixture.bin`)
15 complete, realistic HTML5 documents separated by `\0` (**143,331 bytes**, ~9,555 B/doc, SHA-256 `091a073354f25b560e6daf20d17954ebfeba1239f949867868e98222c4ced3ad`), cycling deterministically across 5 realistic web-page archetypes (3 distinct pages each: engineering docs, e-commerce catalog, telemetry dashboard, tech editorial portal, API changelog reference).

Aggregate DOM built across the 15 documents: **6,372 arena nodes** (2,757 elements, 2,460 attributes, 3,468 text nodes, 117 comments, 15 doctypes, 15 document roots — all `NoQuirks`).

Constructs exercised across the fixture:
- `<!DOCTYPE html>` and `<head>` with `<meta>`, `<title>` (RCDATA entities), `<link>`, and `<style>` (RAWTEXT CSS with `>` and quotes).
- Semantic structure: `<header>`, `<nav>`, `<main>`, `<article>`, `<section>`, `<aside>`, `<footer>`, `<pre><code>`.
- Lists (`<ul>/<li>`, `<dl>/<dt>/<dd>`) with both explicit and implicit closings (`<li>1<li>2`, `<dt>k<dd>v`).
- Tables (`<table>/<thead>/<tbody>/<tfoot>/<tr>/<th>/<td>`) including implicit `<tbody>` and implicit `</td>`/`</tr>` closing.
- Forms (`<form>/<fieldset>/<legend>/<label>/<input>/<select>/<option>/<textarea>/<button>`) with boolean attributes (`required`, `selected`, `checked`) and entity-bearing attribute values.
- Named entities (`&amp;`, `&lt;`, `&gt;`, `&quot;`, `&copy;`, `&mdash;`, `&nbsp;`, `&ldquo;`, `&rdquo;`, `&euro;`, `&mu;`, `&deg;`, `&times;`, `&sect;`, PT-BR Latin-1 accents) and numeric entities (`&#x1F680;`, `&#x2713;`, `&#x2192;`, `&#8364;`).
- `<script>` blocks containing `if (a < b && c > d)`, loop comparisons (`i < rows.length`, `<=`, `>=`), and escaped comment/script string literals (`"<!-- <script></script> --> <span>"`).
- HTML comments (`<!-- ... -->`) in `<head>`, `<header>`, `<main>`, `<table>`, `<form>`, `<aside>`, and `<footer>`.
- Implicit closing (`<p>a<p>b`, `<li>1<li>2`, `<td>x<td>y`, `<dt>k<dd>v`) and WHATWG Adoption Agency misnested formatting (`<b><i>bold-italic</b></i>`, `<b><i>bold-italic</b> ainda-italico</i>`, `<b class="hl">Nota:<p>Detalhe</b> seguido.</p>`).

## Parity & Correctness Guarantees
- **Text-node coalescing invariance:** The pre-order DOM walker accumulates contiguous sibling `Text` nodes on the fly (emitting Tag `2`, streaming every non-empty UTF-8 byte run, then folding the total byte length of the run) so adjacent text-node splitting/coalescing differences can never cause checksum drift.
- **Attribute order independence:** Every element's attributes are sorted by `(name, value)` in lexicographical UTF-8 byte order (using a reused index buffer with zero per-element heap allocation) before folding into FNV-1a.
- **Tag-name normalization:** Element tags and DOCTYPE names are folded in ASCII lowercase UTF-8.
- **Tree-structure injectivity:** Emitting Tag `5` (`ElementEnd`) after walking each element's children guarantees the checksum distinguishes implicit closing (`<p>a<p>b` -> `<p>a</p><p>b</p>`), Adoption Agency reconstruction (`<b><i>bold-italic</b></i>`), and implicit `<tbody>` insertion from any flat or misnested parse tree.
- **Known spec scope exclusions for parity:** Fixture intentionally avoids `<template>` (Blood `html5` stores `<template>` children directly under the element whereas `RcDom` stores them in a separate `template_contents` document fragment) and non-`<option>` children inside `<select>` (upstream `html5ever` `0.40.1` tracks customizable `<select>` in `InBody`, while Blood `html5` implements classic `InSelect`; standard `<select><option>...</option></select>` produces identical DOMs in both).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

For each `one_call(data)`:
1. Reject empty input (`data.len() == 0`). Initialize `h = FNV_OFFSET`, `doc_count = 0`.
2. For each non-empty `\0`-delimited UTF-8 HTML5 document `src` (returning `REJECTED` on invalid UTF-8):
   - Parse full document into DOM (`html5.parse(src)` vs `parse_document(RcDom::default(), Default::default()).one(src)`).
   - Walk children of the `Document` root recursively in pre-order (depth-first):
     - **Tag `1` (Element open):** flush any open text run -> `mix(h, 1)` -> `fold_str_lower(h, tag)` -> `mix(h, attr_count)` -> for each `(name, value)` sorted by UTF-8 byte order `(name, value)`: `fold_str(h, name)`, `fold_str(h, value)` -> recurse into children -> **Tag `5` (Element close):** `mix(h, 5)`.
     - **Tag `2` (Coalesced Text run):** for consecutive non-empty sibling `Text` nodes, emit `mix(h, 2)` once at run start, `fold_bytes(h, utf8_bytes)` for each node in the run, and `mix(h, total_run_byte_len)` when the run ends (before any non-text sibling or at end of parent).
     - **Tag `3` (Comment):** flush any open text run -> `mix(h, 3)` -> `fold_str(h, text)`.
     - **Tag `4` (Doctype):** flush any open text run -> `mix(h, 4)` -> `fold_str_lower(h, name)`.
   - Increment `doc_count`.
3. Reject if `doc_count == 0`, then return `mix(h, doc_count)`.
   - Verified reference checksum on `fixture.bin` (Blood VM): **`0x6673101893718ec8`** (`7382261911929327304`).

## WASM32 Compatibility
- **Blood:** `html5` (`caps: []`, `0 unsafe`, 0 external deps) compiles cleanly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust:** `html5ever` `0.40.1` + `markup5ever_rcdom` `0.40.1` pull only pure-Rust runtime dependencies (`markup5ever`, `web_atoms`, `tendril` without `encoding_rs`, `xml5ever`, `memchr`, `log`, `phf`/`phf_shared`/`siphasher`, `string_cache` `0.11.0` with `default-features = false` + `serde_support`, `precomputed-hash`, `new_debug_unreachable`, and `parking_lot` `0.12` whose `wasm32-unknown-unknown` backend uses single-threaded uncontended locks without OS syscalls). There are **no** `ahash`, `getrandom`, `rand`, `js-sys`, or `wasm-bindgen` runtime dependencies; `rcdom`'s `std::collections::HashSet` uses Rust `std`'s deterministic `wasm32-unknown-unknown` `RandomState` fallback with **0 host imports**.
