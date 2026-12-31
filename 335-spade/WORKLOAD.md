# Workload — `335-spade` (Blood `spade` vs Rust `spade = "=2.15.1"`)

## What It Measures

End-to-end 2D computational-geometry pipeline on the exact same binary fixture (`fixture.bin`, 35,544 bytes), exercising both libraries identically across Native (`x86_64`) and freestanding `wasm32-unknown-unknown`:

1. **Delaunay Triangulation construction (`1,500` vertices):**
   - `DelaunayTriangulation::bulk_load` on `1,200` general-position `Point2<f64>` points (`[-500, 500]^2`).
   - Incremental `DelaunayTriangulation::insert` of `300` additional general-position points.
   - Full convex hull extraction and undirected edge traversal (`2,976` inner triangles, `4,475` undirected edges, `21` hull edges).
2. **Spatial queries & interpolation (`500` query points):**
   - `500` exact `nearest_neighbor` lookups (60 `OnVertex`, 40 `OnEdge` at `t = 0.25`, 320 strict `OnFace`, 80 strict `OutsideOfConvexHull`).
   - `500` exact `locate` classifications + incident vertex/edge/face verification.
   - `500` barycentric interpolations of the non-linear analytic surface `h(x, y) = 2.5*x - 1.75*y + (x^2 - y^2)/2048 + 500`.
3. **Constrained Delaunay Triangulation (`200` vertices + `40` crossing constraints):**
   - Incremental insertion of `200` general-position vertices into `ConstrainedDelaunayTriangulation`.
   - Enforcement of `40` verified non-crossing constraint edges (triggering conflict-region edge flipping and constrained Lawson legalization).
   - Full traversal verifying all constrained and unconstrained undirected edges.

## Fixture Uniqueness & Bit-Exact Parity Contract

`gen_fixture.mjs` uses deterministic SplitMix64 (`BigInt`, zero `Math.random()`, zero timestamps) with exact binary64 multiples of `1/512` and mathematically verifies before emitting `fixture.bin`:
- Strict non-collinearity (`min |orient2d| > 5.32`) and strict non-cocircularity (`min |incircle| > 7.50`) across all adjacent Delaunay triangles, guaranteeing the triangulation is **globally unique**.
- Strict nearest-neighbor separation (`d_2nd - d_1st > 1.0`) for all 500 queries (using `t = 0.25` exact quarter-points for `OnEdge` queries to avoid midpoint ties).
- Quantized barycentric values (`round(v * 100.0)`) stay at least `0.15` away from any half-integer `.5` rounding tie.
- All 40 CDT constraints are pairwise strictly non-intersecting and non-collinear with all other vertices.

## Checksum Formula (FNV-1a 64-bit, Wrapping `u64`)

- `P = 0x0100_0000_01b3`, `FNV0 = 0xcbf2_9ce4_8422_2325`, `REJECTED = 0xdead_beef_dead_beef`.
- `mix(h, v) = (h ^ v).wrapping_mul(P)`
- `point_hash(p) = mix(mix(FNV0, p.x.to_bits()), p.y.to_bits())`
- `edge_hash(p0, p1) = mix(mix(FNV0, min(point_hash(p0), point_hash(p1))), max(point_hash(p0), point_hash(p1)))`
- All handle-order-sensitive sets (hull vertices, DT edges, triangle vertices, CDT edges, constrained edges) are combined with commutative `(XOR, wrapping_add)` accumulators, guaranteeing bit-identical 64-bit checksums across `Blood Native == Rust Native == Blood WASM == Rust WASM`.

## Freestanding WASM Note

Both Blood (`caps: []`) and Rust (`spade = { version = "=2.15.1", default-features = false }`, `#![no_std]` + `alloc`) compile to freestanding `wasm32-unknown-unknown` with **0 host imports**.
