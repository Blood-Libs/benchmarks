# 14-xml-encoding — Benchmark Workload

## Escopo
Comparação de decodificação WHATWG multi-encoding + parsing DOM XML 1.0 com Namespaces entre:
- **Blood:** `xml_encoding` (`xml_encoding.encoding` + `xml_encoding.xml_dom`, `caps: []`, 0 `unsafe`)
- **Rust:** `encoding_rs` `0.8.44` (`default-features = false, features = ["alloc"]`) + `roxmltree` `0.21.3` (`features = ["std", "positions"]`)

## Fixture (`fixture.bin`)
5 blocos separados por um único byte `\x00` (nenhum bloco contém `0x00`), gerados deterministicamente por `gen_fixture.mjs` (~460 KB total):
- **(0) ~60 KB Windows-1252:** texto PT-BR e Europeu com acentos, pontuação tipográfica e `€` (`0x80`), validado com `TextDecoder('windows-1252', { fatal: true })`.
- **(1) ~60 KB Shift_JIS:** texto japonês real válido (Kanji JIS X 0208, Hiragana, Katakana, Katakana half-width e ASCII), validado com `TextDecoder('shift_jis', { fatal: true })`.
- **(2) ~60 KB GB18030:** texto chinês real válido (GBK/GB2312 de 2 bytes + sequências canônicas de 4 bytes para emojis astrais `U+1F680`/`U+1F31F`), validado com `TextDecoder('gb18030', { fatal: true })`.
- **(3) ~60 KB UTF-16LE:** Unicode variado (Latin Extended-A, Grego, Cirílico, Hiragana, Katakana, CJK, Hangul, símbolos matemáticos e surrogate pairs astrais de emojis), restrito a unidades UTF-16LE sem byte `0x00` para manter `\x00` como separador exato dos 5 blocos; validado com `TextDecoder('utf-16le', { fatal: true })`.
- **(4) ~220 KB XML 1.0:** catálogo multi-namespace (`xmlns`, `xmlns:meta`, `xmlns:fin`, `xml:lang`) com declaração XML, PI, comentários, 2.001 elementos, atributos normais e namespaced, entidades nomeadas/numéricas e seções CDATA adjacentes a texto.

## Trabalho em `one_call(data)` e Checksum FNV-1a
1. Localiza exatamente os 4 separadores `\x00` dividindo os 5 blocos (retorna `REJECTED` se divergente).
2. Inicia `h = FNV0`.
3. **(a) Decodificação legada:** decodifica os 4 blocos via `decode_without_bom_handling` (`WINDOWS_1252`, `SHIFT_JIS`, `GB18030`, `UTF_16LE`), exige `had_errors == false`, e dobra `mix(h, utf8_len)` + `fold_bytes(h, utf8_bytes)` para cada um.
4. **(b) DOM XML 1.0:** valida o bloco 4 como UTF-8, parseia com `Document::parse`, dobra o total de nós em `doc.descendants()`, e para cada nó em ordem de documento dobra:
   - `node_kind`: `Root=1`, `Element=2`, `Text=3`, `Comment=4`, `PI=5`
   - `tag_name_bytes`: para `Element`, `local.len()` + bytes UTF-8 de `local`; para os demais, `0`
   - `attr_count`: para `Element`, `node.attributes().len()`; para os demais, `0`
   - `text_bytes`: para `Text` e `Comment`, `text.len()` + bytes UTF-8 de `text`; para os demais, `0`

## Notas WASM32
- `encoding_rs` (`alloc`, sem `std`/`multiversion`) e `roxmltree` (`#![no_std]` com `std`/`positions`) compilam em `wasm32-unknown-unknown` com 0 host imports.
- Nota: em `rust/src/kernel.rs`, `node_count` é calculado percorrendo `doc.descendants()` antes do loop de fold (equivalente ao `nodes.len()` em Blood), pois `roxmltree::Descendants` não implementa `ExactSizeIterator`.
