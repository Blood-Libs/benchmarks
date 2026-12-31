# 117-python-ast — Benchmark Workload (Python 3.11/3.12 Full AST Parsing Suite)

## Libraries Compared
- **Blood:** `python_ast` `v0.1.0` (`caps: []`, `0 unsafe`, zero external deps) — zero-copy `[u8]` lexer with 256-byte ASCII LUT, SIMD `std.bytes.find_byte*` scanning, CPython dual-column `INDENT`/`DEDENT` stack, and recursive-descent + Pratt parser producing a flat-arena typed Python 3.12+ AST (`python_ast.parse_module`).
- **Rust:** `rustpython-parser` `0.4.0` (`MIT`, `RustPython/Parser`, `crates.io`) with `default-features = false, features = ["num-bigint"]` — `rustpython_parser::parse(src, Mode::Module, "<bench>")`.

## Fixture (`fixture.bin`)
Generated deterministically by `gen_fixture.mjs` (zero `Math.random()`, zero wall-clock reads):
- **30 realistic Python 3.11+ modules** (6 module families × 5 parameterized variants), length-prefixed (`u32 LE` byte length + UTF-8 bytes)
- **Size:** `126,216` bytes total (`126,096` UTF-8 source bytes)
- **SHA-256:** `7693facaf0c4f9933a922466023e3b3e0bfcc9d2bd5e672cb1512e6ef5effc72`
- Covers:
  1. **Async Service Client & Circuit Breaker:** `@dataclass(frozen=True)`, `@property`, `async def`, `await`, `async with`, `async for`, positional-only `/` & keyword-only `*` params, `**extra_headers`, `try`/`except`/`else`/`finally`, `raise ... from ...`, f-strings with format specs (`:04d`, `:.2f`, `!r`), relative imports (`from ..common.errors import ...`), triple-quoted docstrings.
  2. **Structural Pattern Matching Router:** `match`/`case` (PEP 634) with `MatchSingleton`, `MatchValue`, `MatchSequence`, `MatchStar`, `MatchMapping` + `**extra`, `MatchClass` (positional & keyword), `MatchAs`, `MatchOr`, guards, multi-subject `match left, right:`, and soft-keyword identifier usage (`match = 0`, `case = "default"`, `type(event)`).
  3. **Data Pipeline & Comprehensions:** list/dict/set comprehensions, generator expressions (including bare call-arg `sum(... for ...)`), walrus operator `:=`, lambdas, slicing (`[:n]`, `[::-1]`, `[1:-1:2]`), `*` unpacking in sets, `yield` / `yield from`, chained comparisons, `@lru_cache`.
  4. **Numeric, Bitwise & Matrix Engine:** hex/oct/bin/underscored ints, floats & scientific notation, complex literals, all arithmetic/bitwise/matmul operators (`**`, `@`, `//`, `<<`, `>>`, `^`, `&`, `|`, `~`), augmented assignments (`+=`..`@=`), `global`, `nonlocal`, `assert`, `del`, `for`/`else`.
  5. **Schema Validator & Exception Groups:** deep `if`/`elif`/`else`, parenthesized multi-item `with (...)`, `try`/`except*` (`TryStar`, PEP 654), `@contextmanager`.
  6. **LRU Cache, Binary Framing & Query Builder:** `b"\x89..."` implicit bytes concatenation, raw strings `r"..."`, multiline parenthesized string concatenation, `@classmethod`, `@staticmethod`, `@property`, f-strings with `!r`/`!s` conversions and format specs.

## Work in `one_call(data)` & Parity Checksum (FNV-1a 64-bit)
Constants: `P = 0x100000001b3`, `FNV0 = 0xcbf29ce484222325`, `REJECTED = 0xdead_beef_dead_beef`.

For each `one_call(data)`:
1. Reject `data.len() < 4` or truncated / zero-length chunks or invalid UTF-8.
2. Parse each of the 30 length-prefixed modules via `python_ast.parse_module(src)` (Blood) / `rustpython_parser::parse(src, Mode::Module, "<bench>")` (Rust), rejecting any parse error.
3. Recursively fold the complete AST of every module starting from `h = FNV0`:
   - Every `Stmt` (top-level and nested): exact byte span `(start, end)`, canonical statement tag (`1..28`), names, decorators, `Arguments`, aliases, handlers, `WithItem`s, `MatchCase`s (`Pattern` tags `1..8`, guards), and child statements/expressions.
   - Every `Expr` recursively: canonical expression tag (`1..27`), operator/boolop/unaryop/cmpop/conversion/context tags, identifier/attribute strings, constant values (`Int`, `Float` IEEE-754 bits, `Complex` bits, `Str`, `Bytes`, `Bool`, `None`, `Ellipsis`), keywords, and comprehensions.
4. Return `mix(h, mod_count)`.
   - Verified reference checksum on `fixture.bin`: **`0xe5b8b5ddec920771`** (`16553180395161651057`).

## WASM32 Freestanding Compatibility & Rust Features
- **Blood (`python_ast`):** `caps: []`, `0 unsafe`, zero external deps — compiles cleanly to freestanding `wasm32-unknown-unknown` with `0` host imports.
- **Rust (`rustpython-parser 0.4.0`):** `default-features = false, features = ["num-bigint"]`. Note that `rustpython-ast 0.4.0` requires selecting either `malachite-bigint` or `num-bigint` (`crate::bigint::BigInt` does not compile with `features = []`); choosing `num-bigint` disables the `location` feature and avoids `malachite` overhead while keeping 100% pure-Rust dependencies compatible with freestanding `wasm32-unknown-unknown` (`0` host imports).
