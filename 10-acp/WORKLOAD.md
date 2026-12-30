# 10-acp — ACP v1 NDJSON + JSON-RPC 2.0 Typed Wire Decode & Roundtrip

## Libraries Compared
- **Blood:** `acp` (`../10-acp`, `caps: []`, `0 unsafe`) + official Blood `jsonrpc`
- **Rust:** `agent-client-protocol-schema` `1.26.1` (`../../../10-acp/_upstream/acp-spec/agent-client-protocol-schema`, `default-features = false`) + `serde_json` (with `raw_value`)

## Fixture (`fixture.bin`)
Generated deterministically by `gen_fixture.mjs`: **600 NDJSON lines** (40 complete agent turns × 15 frames per turn) carrying authentic ACP v1 traffic:
- Client → Agent requests & Agent → Client responses: `initialize`, `session/new`, `session/prompt`
- Agent → Client callbacks & Client → Agent responses: `fs/read_text_file`, `session/request_permission` (both `selected` and `cancelled` outcomes)
- Agent → Client `session/update` notifications: `plan`, `tool_call` (with `locations` and `content`), `tool_call_update` (flattened fields + `diff` content), and streamed `agent_message_chunk` (with `messageId`)
- Both numeric (`i64`) and string JSON-RPC request IDs, correlated across requests and responses via an in-memory pending map.

## Workload (`one_call`)
For each non-blank NDJSON frame in `data`:
1. Frame the line (`acp.LineFramer` in Blood; `\r?\n` line splitting in Rust).
2. Decode the JSON-RPC 2.0 envelope and correlate response IDs with prior request methods.
3. Decode the payload into the strongly-typed ACP v1 struct (`InitializeRequest`, `NewSessionRequest`, `PromptRequest`, `ReadTextFileRequest`, `RequestPermissionRequest`, `SessionNotification`, and their responses).
4. Compute deterministic FNV-1a hash `h1` over the typed fields (ID, message tag, protocol version, capabilities, session ID, tool call ID/kind/status/locations/diff, plan entries, content text/links).
5. Re-serialize the typed JSON-RPC 2.0 message back to JSON bytes, re-decode it into typed ACP v1 structs, compute `h2`, assert `h1 == h2` (returning `REJECTED` on mismatch), and fold `h2` into the global accumulator.

Raw serialized JSON bytes are **never** hashed (key ordering may legitimately differ between Blood's `std.Json` and `serde_json`); only typed fields extracted after the full roundtrip are hashed.

## Checksum Formula
```text
h = FNV0
for each frame:
    h = mix(h, roundtrip_typed_hash(frame))
h = mix(h, frame_count)
if h == REJECTED { h ^ 1 } else { h }
```

## Notes on `wasm32-unknown-unknown`
- Both Blood `acp` (`caps: []`) and Rust `agent-client-protocol-schema` (`default-features = false`, omitting `schemars` and `uuid`) compile cleanly to freestanding `wasm32-unknown-unknown` with 0 host imports.
