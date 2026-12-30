# 06-web-feeds — Benchmark Workload

Compara a biblioteca Blood `web_feeds` (`06-web-feeds`, cobrindo `web_feeds.feed` + `web_feeds.robots`) contra os upstreams Rust `feed-rs` `v3.1.1` (`06-web-feeds/_upstream/feed-rs/feed-rs`) + `texting_robots` `v0.2.2` (`06-web-feeds/_upstream/texting_robots`).

## O que mede

`fixture.bin` contém **5 blocos separados por NUL (`\x00`)**, gerados deterministicamente por `gen_fixture.mjs`:

0. **RSS 2.0** com 100 `<item>`s completos (`title`, `link`, `guid isPermaLink="false"`, `pubDate`, `dc:creator`, `category`, `description`, `content:encoded` CDATA, `enclosure`).
1. **Atom 1.0** com 100 `<entry>`s completos (`id`, `title`, `updated`, `published`, 1–3 `<link>`s, `author`, `category`, `summary`, `content`).
2. **JSON Feed 1.1** com 80 `items` completos (`id`, `url`, `external_url` opcional, `title`, `content_html`, `summary`, `date_published`, `date_modified`, `authors`, `tags`, `attachments` opcional).
3. **`robots.txt`** complexo com **200 regras** `Allow`/`Disallow` (prefixos, wildcards `*` e âncoras de fim `$`), `Sitemap` e `Crawl-delay`, distribuídas em 3 grupos: `Googlebot` (70 regras), `Bingbot` (65 regras) e `*` (65 regras).
4. **300 URLs** absolutas (`https://www.example.org/...`, 1 por linha, ASCII limpo sem `#fragment`).

Todos os itens/entries carregam IDs explícitos (evitando divergência entre geradores de ID fallback: BLAKE3 na Blood vs SipHash/UUIDv4 em `feed-rs`), e os 3 user-agents consultados (`Googlebot`, `Bingbot`, `ArchiveBot` → fallback `*`) usam correspondência exata de token compatível com `texting_robots` e RFC 9309.

## Fórmula do checksum (`one_call`)

Inicializa `h = FNV0` (`0xcbf29ce484222325`). Separa `data` em exatamente 5 blocos por `0x00` (senão `REJECTED`).

1. Para cada um dos 3 feeds (blocos 0, 1, 2):
   - Parseia (`web_feeds.feed.parse_bytes` / `feed_rs::parser::parse`); erro → `REJECTED`.
   - `h = fold_str(h, feed.title.content ?? "")`.
   - `h = mix(h, feed.entries.len())`.
   - Para cada `entry` em ordem:
     - `h = fold_str(h, entry.id)`
     - `h = fold_str(h, entry.title.content ?? "")`
     - `h = mix(h, entry.links.len())`
2. Parseia o `robots.txt` (bloco 3) e prepara 3 avaliadores para `Googlebot`, `Bingbot` e `ArchiveBot`.
3. Para cada linha não-vazia (trimmed) do bloco 4:
   - `h = mix(h, bot0.allowed(url) ? 1 : 0)`
   - `h = mix(h, bot1.allowed(url) ? 1 : 0)`
   - `h = mix(h, bot2.allowed(url) ? 1 : 0)`
   - incrementa `url_count`.
4. Se `url_count == 0`, retorna `REJECTED`; senão `h = mix(h, url_count)` (e `h ^ 1` se colidir com `REJECTED`).

## Notas de Features / WASM32

- **`wasm_rust_unsupported: true` esperado em `wasm32-unknown-unknown`:** o upstream `feed-rs` `v3.1.1` declara incondicionalmente `uuid = { version = "1.29.3", features = ["v4"] }` (que puxa `getrandom` sem backend freestanding em `wasm32-unknown-unknown`) e `jiff = { version = "1.0.1", features = ["serde"] }` (com features default de `std`/timezone do SO) em `06-web-feeds/_upstream/feed-rs/feed-rs/Cargo.toml`, sem feature flag para desabilitá-los. Conforme `HARNESS.md` §1.5, o duelo nativo x86_64 segue integralmente e a compilação/medição WASM freestanding da biblioteca Blood (`caps: []`, `0 unsafe`, 0 host imports) continua sendo reportada.
- Em `06-web-feeds/rust/Cargo.toml`, `feed-rs` é carregado com `default-features = false` (sem `sanitize`/`ammonia`) para paridade exata com `web_feeds.feed`.
