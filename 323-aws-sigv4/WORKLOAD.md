# 323-aws-sigv4 Benchmark Workload (AWS Signature Version 4 HTTP Request & Presigned URL Signing)

## Libraries Compared
- **Blood:** `aws_sigv4` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — `aws_sigv4.sign_into` backed by reusable `aws_sigv4.SigningScratch`.
- **Rust:** `aws-sigv4` `1.8.0` (`awslabs/aws-sdk-rust` / `smithy-lang/smithy-rs`, crates.io `=1.8.0`, default RustCrypto pure-Rust backend, features `["sign-http", "http1"]`) + `aws-credential-types` `1.4` + `aws-smithy-runtime-api` `1.23` — `aws_sigv4::http_request::sign`.

## Fixture (`fixture.bin`)
Binary framed `"ASV4"` corpus (`229,455` bytes total, `256` distinct AWS API requests; SHA-256 `2b7704363e3dd3d50f8f98b9abf2622adad1f8e23a0484790daff359caace563`) generated deterministically by `gen_fixture.mjs` across six realistic AWS signing profiles (including both standard 40-byte and `>64`-byte secret keys exercising RFC 2104 SHA-256 key pre-hashing):

1. **Workload A — Amazon S3 Single-Encode + `UNSIGNED-PAYLOAD` + `XAmzSha256` (`56` requests):**
   - `PUT`/`GET`/`HEAD` requests with `PercentEncodingMode::Single`, `UriPathNormalizationMode::Disabled`, `PayloadChecksumKind::XAmzSha256`, `SignableBody::UnsignedPayload`, percent-encoded paths (`%20`, `%2B`, `%3A`, `%E1%88%B4`), `x-amz-meta-*` whitespace/tab/NBSP (`U+00A0`) normalization, default-excluded `User-Agent` & `X-Amzn-Trace-Id`, and S3 Express One Zone `x-amz-s3session-token` overrides.
2. **Workload B — Amazon DynamoDB `POST` JSON with Hashed Payload (`56` requests):**
   - `BatchWriteItem` and `PutItem` JSON bodies (`200 B` – `2 KB`) hashed with SHA-256, `PercentEncodingMode::Double`, default-port `:443` stripping, multi-value headers, and session tokens (`SessionTokenMode::Include`).
3. **Workload C — Amazon SQS / AWS STS Sorted Query Params + Form Body (`44` requests):**
   - Unsorted query strings with percent-encoded UTF-8 (`%E1%88%B4`), form `+` spaces, RFC 3986 unreserved `-._~`, duplicate keys, empty/bare parameters, `application/x-www-form-urlencoded` bodies, excluded `Transfer-Encoding`, and STS `SessionTokenMode::Exclude` (omitted from canonical request yet emitted in `SigningInstructions`).
4. **Workload D — AWS Lambda / API Gateway Double-Encoded Paths & RFC 3986 Normalization (`40` requests):**
   - Double-encoded Lambda ARN paths (`arn%3Aaws%3Alambda...`) and API Gateway `@connections` paths with dot segments and repeated slashes (`/prod/../v2//tenant/./@connections/...%3D`), non-default port `:8443` preservation, UTF-8 header values (`テスト`), tab collapsing, and duplicate headers preserving insertion order.
5. **Workload E — Presigned Query URLs (`SignatureLocation::QueryParams`, `40` requests):**
   - `20` Amazon S3 presigned `GET`/`PUT` requests (`Single`, `UnsignedPayload`, `expires_in` = `300..3600`, excluding `x-amz-user-agent` & `x-amz-checksum-mode`) and `20` API Gateway presigned `GET` requests (`Double`, path normalization, existing unsorted query params, `Include` & `Exclude` session token modes).
6. **Workload F — Precomputed SHA-256 & Streaming Trailer Modes (`20` requests):**
   - S3 `PUT` requests covering `SignableBody::Precomputed`, `SignableBody::StreamingUnsignedPayloadTrailer`, and `SignableBody::StreamingSignedPayloadTrailer` with `PayloadChecksumKind::XAmzSha256`.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_PRIME = 0x0100000001b3`, `FNV_OFFSET = 0xcbf29ce484222325`, `REJECTED = 0xdeadbeefdeadbeef`.
Verified `one_call(fixture.bin)` checksum: **`15534729052080775060`** (bit-identical between Blood `aws_sigv4` VM execution and independent `node:crypto` AWS SigV4 oracle).

For each signed request `i in 0..n_reqs`:
1. Fold 64-byte lowercase hex signature: `h = fold_bytes(mix(h, sig.len()), sig)`.
2. For `SignatureLocation::Headers`:
   - `h = mix(mix(h, 1), out_headers.len())`
   - For each `(name, value)` in exact `SigningInstructions` order (`x-amz-date`, `authorization`, optional `x-amz-content-sha256`, optional `x-amz-security-token` / `x-amz-s3session-token`):
     `h = fold_bytes(mix(h, name.len()), name)` then `h = fold_bytes(mix(h, value.len()), value)`.
3. For `SignatureLocation::QueryParams`:
   - `h = mix(mix(h, 2), out_params.len())`
   - For each `(name, value)` in exact `SigningInstructions` order (`X-Amz-Algorithm`, `X-Amz-Credential`, `X-Amz-Date`, `X-Amz-Expires`, `X-Amz-SignedHeaders`, `X-Amz-Signature`, optional `X-Amz-Security-Token`):
     `h = fold_bytes(mix(h, name.len()), name)` then `h = fold_bytes(mix(h, value.len()), value)`.
4. Verify exact cursor EOF and return `mix(h, n_reqs)`.

## WASM32 Compatibility
- **Blood `aws_sigv4` (`caps: []`, `0 unsafe`):** Compiles cleanly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `aws-sigv4 = "=1.8.0"` (default RustCrypto `hmac`/`sha2` backend, features `["sign-http", "http1"]`):** Avoids `SystemTime::now()` by constructing timestamps via `SystemTime::UNIX_EPOCH + Duration::from_secs(ts)`; compiles to freestanding `wasm32-unknown-unknown` with **0 host imports**.
