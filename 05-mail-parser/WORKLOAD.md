# 05-mail-parser — Benchmark Workload

Compara a biblioteca Blood `mail_parser` (`05-mail-parser`) contra o upstream Rust `stalwartlabs/mail-parser` `v1.1.2` (`05-mail-parser/_upstream/mail-parser`, `default-features = false`, sem `encoding_rs`/`serde`).

## O que mede

`fixture.bin` contém **60 e-mails RFC 5322 / MIME realistas** separados por NUL (`\x00`), gerados deterministicamente por `gen_fixture.mjs`:

- Cabeçalhos `Received`, `From`, `To` (2–5 destinatários com header folding e RFC 2047 `=?UTF-8?B?...?=` / `=?UTF-8?Q?...?=`), `Date`, `Message-ID`, `Subject` (alternando folding ASCII multi-linha, RFC 2047 Base64 adjacente dobrado e Q-encoding misto com ASCII), `MIME-Version` e `X-Mailer`.
- Estrutura `multipart/mixed` contendo um `multipart/alternative` (`text/plain; charset=utf-8` em Quoted-Printable + `text/html; charset=utf-8` alternando Quoted-Printable e Base64) e 1–2 anexos binários (`Content-Disposition: attachment`, `Content-Transfer-Encoding: base64`, 1–2.5 KiB cada).
- Linhas Quoted-Printable são codificadas sem espaços/tabs soltos antes de `\r\n` para garantir decodificação idêntica bit-a-bit entre `mail_parser` (Blood) e `encodify::qp::BODY` (Rust).

## Fórmula do checksum (`one_call`)

Inicializa `h = FNV0` (`0xcbf29ce484222325`) e `count = 0`. Para cada fatia não-vazia entre bytes `0x00`:

1. Parseia com `MessageParser.new().parse(raw_email)` (retorna `REJECTED` se falhar).
2. `h = fold_str(h, msg.subject() ?? "")` — onde `fold_str(h, s) = fold_bytes(mix(h, s.len()), s.bytes)`.
3. `h = mix(h, from_mailbox_count)` (`msg.from()` → total de mailboxes).
4. `h = mix(h, to_mailbox_count)` (`msg.to()` → total de mailboxes).
5. `h = fold_str(h, msg.message_id() ?? "")`.
6. `h = fold_str(h, msg.body_text(0) ?? "")`.
7. `h = fold_str(h, msg.body_html(0) ?? "")`.
8. `h = mix(h, attachments.len())`; para cada anexo em ordem de documento:
   - decodifica o payload (`part_decoded(att.id)` / `att.decoded()`);
   - `h = mix(h, decoded.len())`;
   - `h = fold_bytes(h, decoded)`.
9. Incrementa `count`. Ao final: se `count == 0` retorna `REJECTED`; senão `h = mix(h, count)` (e `h ^ 1` caso colida com `REJECTED`).

## Notas de Features / WASM32

- Rust usa `default-features = false` (apenas `hashify`, `memchr`, `simdutf8`, `encodify`): **100% compatível com `wasm32-unknown-unknown` com 0 host imports**.
- Blood usa `caps: []` e `0 unsafe`: **100% compatível com nativo e `wasm32-unknown-unknown`**.
