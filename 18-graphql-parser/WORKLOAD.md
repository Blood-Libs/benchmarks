# Workload — `18-graphql-parser` (`graphql_parser` Blood vs `graphql-rust/graphql-parser` 0.4.1)

## What It Measures
Full GraphQL Executable Query parsing, AST traversal, query minification, and Schema Definition Language (SDL) parsing:

1. **Section 1 (120 GraphQL Executable Query documents):**
   - Covers `query`, `mutation`, `subscription`, shorthand `{ ... }`, variables with defaults & input object literals, directives, aliases, named fragments, inline fragments, block/regular strings, and `#` comments.
   - Parses each document with `parse_query`, recursively walks every operation, fragment, and selection set folding tags/names/argument counts/directive counts into FNV-1a, then calls `minify_query` and re-parses the minified output to verify lossless validity and fold its AST definition count.
2. **Section 2 (36 GraphQL Schema SDL documents):**
   - Covers `schema`, `scalar`, `directive`, `enum`, `interface`, `type ... implements ...` with block-string descriptions, `union`, `input`, and `extend type`.
   - Parses each schema with `parse_schema` and walks all definitions, folding type kinds, names, field names, argument counts, union members, and enum values into FNV-1a.

## Checksum Parity
Exact 64-bit FNV-1a (`P = 0x0100_0000_01b3`, `FNV0 = 0xcbf2_9ce4_8422_2325`) across Blood and Rust (Native + WASM32).

## Freestanding WASM32 Notes
Both Blood (`graphql_parser`, `caps: []`, `0 unsafe`, 0 deps) and Rust (`graphql-parser` 0.4.1) compile to freestanding `wasm32-unknown-unknown` with **0 host imports**.
