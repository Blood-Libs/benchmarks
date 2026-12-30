# Workload — `17-tiktoken` (`tiktoken` Blood vs `openai/tiktoken` 0.14.0)

## What It Measures
Deterministic, end-to-end BPE vocabulary loading (`.tiktoken` Base64 parsing + `CoreBPE` table construction) and `cl100k_base` tokenization on a ~135 KiB binary fixture containing:

1. **Synthetic `.tiktoken` vocabulary (~27 KiB, 1,920 tokens):**
   - All `256` single bytes at ranks `0..=255` plus `1,664` bottom-up BPE merge tokens at ranks `256..=1919` trained deterministically over English prose, Rust/Blood/JS/Python/SQL code, JSON payloads, numbers, Markdown, and multilingual UTF-8 text (`<base64> <rank>\n` format).
   - Special tokens registered: `<|endoftext|>` (`100257`) and `<|fim_prefix|>` (`100258`).
2. **80 realistic LLM prompts (`\x1e`-separated, ~108 KiB total):**
   - **Prompts 0..63 (64 prompts, `encode_ordinary`):** technical prose with case-mixed contractions, multi-language source code, structured JSON logs, Markdown tables, numeric sequences (`\p{N}{1,3}+`), multilingual Unicode (Latin accented, Greek, Cyrillic, CJK, emoji), and two long continuous `> 100`-byte tokens exercising the `O(n log n)` heap BPE merge path.
   - **Prompts 64..79 (16 prompts, `encode_with_special_tokens`):** chat and Fill-In-the-Middle (FIM) prompts containing `<|endoftext|>` and `<|fim_prefix|>` at start, middle, and end positions.

## Checksum Parity
- Both Blood (`tiktoken.CoreBPE.from_tiktoken_bpe(..., .Cl100kBase)`) and Rust (`tiktoken::CoreBPE::new` with the exact upstream `CL100K_PAT_STR` regex and a zero-dependency RFC 4648 Base64 parser) parse the exact same `.tiktoken` vocabulary and encode all 80 prompts identically.
- Folds each prompt's token count, every emitted `u32` token ID, and total prompt count into 64-bit FNV-1a (`P = 0x0100_0000_01b3`, `FNV0 = 0xcbf2_9ce4_8422_2325`).

## Freestanding WASM32 Notes
- Blood (`tiktoken`, `caps: []`, `0 unsafe`) compiles to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- Rust uses `tiktoken = { path = "../../../17-tiktoken/_upstream/tiktoken", default-features = false }` (disabling `pyo3` / Python bindings; only pure-Rust `fancy-regex`, `regex`, `rustc-hash`, `bstr`). Note that upstream `tiktoken` 0.14.0 calls `std::thread::current().id()` inside `hash_current_thread()` (indexing a 128-slot `regex_tls` table with `transmute::<ThreadId, NonZeroU64>`). On `wasm32-unknown-unknown`, `ThreadId` remains 8 bytes and `std::thread::current()` uses static main-thread TLS with 0 host imports (to be confirmed by the Docker WASM32 harness run; if a future stdlib change breaks `std::thread::current()` on freestanding `wasm32-unknown-unknown`, mark `wasm_rust_unsupported: true`).
