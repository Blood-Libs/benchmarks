# Workload — `336-ammonia` (Blood `ammonia` vs Rust `ammonia = "=4.2.8"`)

## What It Measures

End-to-end HTML5 XSS sanitization pipeline on the exact same binary fixture (`fixture.bin`), comparing Blood `ammonia` (`caps: []`, `0 unsafe`, pure Blood) against upstream Rust `ammonia = "=4.2.8"` across Native (`x86_64`) and freestanding `wasm32-unknown-unknown`:

1. **Default Policy Sanitization (`48` rich HTML + XSS documents, ~62 KB):**
   - Full articles containing headings, paragraphs, blockquotes, lists, explicit and implicit-`<tbody>` tables, figures/images, `<details><summary>`, `<pre><code>`, void elements (`<br>`, `<hr>`, `<wbr>`), HTML entities (`&mdash;`, `&copy;`, `&nbsp;`, `&hellip;`, `&quot;`, `&amp;`), and `<a>` links receiving automatic `rel="noopener noreferrer"`.
   - Mixed adversarial XSS payloads embedded in every document: `<script>`, `<style>`, `onerror=`/`onload=`/`onclick=`/`onmouseover=`, `javascript:`, mixed-case `JaVaScRiPt:`, decimal and hex entity-encoded `javascript:` (`&#106;...`, `&#x6a;ava&#x09;script&colon;`), `vbscript:`, `data:text/html`, duplicate `href` first-wins tests, comments, `<iframe>`, and `blockquote cite="javascript:..."`.
2. **Custom `Builder` Policy (`24` HTML documents, ~15 KB):**
   - Configured with `allowed_classes` (`span`: `badge`/`highlight`/`note`; `div`: `card`/`callout`; `code`: `lang-rust`/`lang-blood`) and `UrlRelative::Deny`.
   - Tests class allowlist filtering (including all-stripped `class=""`), relative/protocol-relative URL stripping vs absolute `https://` preservation, and embedded XSS payloads.
3. **Plain-Text Fast Path (`48` plain UTF-8 snippets, ~12 KB):**
   - Multi-byte UTF-8 text without HTML markup (`<`, `>`, `&`, `\0`, `\r`, U+00A0), exercising `clean` / `clean_into` (SIMD `u8x32` zero-alloc fast path in Blood vs `html5ever` fragment parse in Rust) and `is_html` (`false`).
4. **Strict Escaping & HTML Detection (`32` mixed untrusted strings, ~2 KB):**
   - Runs `clean_text` (all 14 HTML-sensitive characters) and `is_html` (tags, comments, doctypes, generics `Vec::<u8>::new()`, plain comparisons `1 < 2 && 3 > 2`).

## Checksum Formula (FNV-1a 64-bit, Wrapping `u64`)

- `P = 0x0000_0100_0000_01b3`, `FNV0 = 0xcbf2_9ce4_8422_2325`, `REJECTED = 0xdead_beef_dead_beef`.
- `mix(h, v) = (h ^ v).wrapping_mul(P)`
- `fold_bytes(h, b)` folds every byte of `b` with `mix(h, byte as u64)`.
- Every document's exact serialized HTML byte length and every output byte (preserving exact attribute ordering, `rel="noopener noreferrer"` placement, HTML5 escaping `&amp;`/`&lt;`/`&gt;`/`&quot;`/`&nbsp;`, and `<tbody>` insertion) is folded directly into `h`.
- Every `is_html` boolean result (`0` or `1`) and every `clean_text` output byte is folded into `h`.
- `Blood Native == Rust Native == Blood WASM == Rust WASM` bit-for-bit.

## Freestanding WASM Note

Both Blood (`caps: []`, `0 unsafe`) and Rust (`ammonia = "=4.2.8"`, whose runtime deps `html5ever`, `cssparser`, `maplit`, `url` have zero OS/random host imports on `wasm32-unknown-unknown`) target freestanding `wasm32-unknown-unknown` with **0 host imports**.
