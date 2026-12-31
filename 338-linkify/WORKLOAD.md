# Benchmark Workload — `338-linkify` (Blood `v0.0.26` vs Rust `linkify 0.12.0`)

## What It Measures

End-to-end plain-text URL and email extraction + contiguous span tokenization
across a realistic multi-genre UTF-8 text corpus (~256 KiB per call, 4 full
passes = ~1 MiB scanned per iteration):

- Chat logs & timestamps (`[12:34:56]`, balanced Wikipedia parentheses, Markdown links)
- Release notes & HTML/CSS snippets (`<a href="...">`, trailing `.`, `,`, `;`, `!`, `?`, `*`, quotes)
- Issue tracker comments & false positives (`foo:bar`, `12:34:56`, `std::io::Error`, `v1.2.3`, `foo.notatld~`, `1abc://bad.com`, `a@b`, `@mention`, `user@v1.1.1`)
- Email threads (subdomains, `+` tags, `root@localhost`, RFC 6531 non-ASCII addresses, `U+00A0` NBSP separation)
- Scheme-less domains (`github.com/org/repo/issues/42`, `docs.blood-lang.dev/guide/perf`, `9292.nl/reizen`, `1.0.0.0/status`)
- IPv4, IPv6, and RFC 6874 zone-ID URLs (`[2001:db8::1]:8443`, `[fe80::1%eth0]/api/data`, `[::ffff:192.0.2.128]:80`)
- IRI UTF-8 URLs (`https://üñîçøðé.com/ä/café`, emoji paths) and long link-free prose paragraphs exercising SIMD trigger skipping

## Fixture Format (`fixture.bin`)

Generated deterministically by `gen_fixture.mjs` (Mulberry32 PRNG, no wall-clock
time or `Math.random()`):

| Offset | Size | Field |
|---|---|---|
| `0` | `4` | Magic `"LKFY"` (`0x4C 0x4B 0x46 0x59`) |
| `4` | `4` | `payload_len` (`u32` little-endian) |
| `8` | `payload_len` | Valid UTF-8 plain-text corpus |

## Passes & Deterministic FNV-1a Checksum

Both Blood (`linkify 0.1.0`) and Rust (`linkify 0.12.0`) validate UTF-8
zero-copy (`std.bytes.is_valid_utf8` / `std::str::from_utf8`) and execute the
exact same 3 modes (4 passes):

1. **Mode 1 — Default** (`url_must_have_scheme(true)`, URL + Email, IRI enabled, email dot required):
   - `links()`: folds `(start, end, kind_tag)` for every link, then `link_count`
   - `spans()`: folds `(start, end, opt_kind_tag)` for every span, then `span_count`
2. **Mode 2 — Scheme-less** (`url_must_have_scheme(false)`, URL + Email):
   - `links()`: folds `(start, end, kind_tag)` for every link, then `link_count`
3. **Mode 3 — ASCII-only & dotless email** (`url_can_be_iri(false)`, `email_domain_must_have_dot(false)`):
   - `links()`: folds `(start, end, kind_tag)` for every link, then `link_count`

Where `kind_tag` is `1` (`Url`), `2` (`Email`), `0` (`None` / plain text), and
`mix(h, v) = (h ^ v).wrapping_mul(0x0100_0000_01b3)` starting from
`0xcbf2_9ce4_8422_2325`.

## Upstream & WASM Notes

- Rust crate: `linkify = { version = "=0.12.0", default-features = false }` (depends only on `memchr`, 0 host imports on `wasm32-unknown-unknown`).
- Blood library: `linkify 0.1.0`, `caps: []`, `0 unsafe`, `0` external deps, `@budget(max_heap_allocs: 0)`, freestanding `wasm32-unknown-unknown` with 0 host imports.
