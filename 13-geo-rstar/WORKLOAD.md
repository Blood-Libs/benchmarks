# 13-geo-rstar — Benchmark Workload

## Escopo
Comparação de índice espacial R*-tree + geometria 2D e geodésia esférica entre:
- **Blood:** `geo_rstar` (`caps: []`, 0 `unsafe`)
- **Rust:** `geo` `0.34.0` (`default-features = false`, sem `multithreading`/rayon) + `rstar` `0.14.0` (path `13-geo-rstar/_upstream/rstar/rstar`, unificado com `geo` via `[patch.crates-io]`)

## Fixture (`fixture.bin`)
Payload binário little-endian determinístico (150.912 bytes) com cabeçalho `GEO1` (`8 * u32` LE):
- **3.000 pontos** `(f64, f64)` em `[-60, -30] × [-30, 0]` (longitude/latitude na América do Sul)
- **400 retângulos de busca** `(min_x, min_y, max_x, max_y)` garantindo que nenhum ponto fica a `< 1e-4` das bordas
- **150 pontos de consulta kNN** (`k = 8`) garantindo folga `> 1e-3` em distância quadrada entre o 8º e o 9º vizinho (elimina empates)
- **40 polígonos simples** de 17 vértices (16 distintos + fechamento; 20 convexos + 20 côncavos em estrela; metade CCW, metade CW), com garantia de não-colinearidade, nenhum dos 500 pontos de teste a `< 1e-3` das arestas, e `signed_area * 100` longe de fronteiras `.5` (`margin > 0.08`)
- **120 linestrings** de 40 vértices com verificação recursiva Douglas-Peucker (`epsilon = 0.08`) garantindo margem `> 5e-3` da fronteira `epsilon` e margem `> 2e-3` entre o 1º e o 2º vértice mais distante em cada subsegmento
- **600 pares Haversine** `(pts[i], pts[i + 600])` com `distance * 100` longe de `.5` (`margin > 0.08`), usando `MEAN_EARTH_RADIUS = 6_371_008.8 m` (idêntico entre `geo_rstar` e `geo::Haversine`)

## Trabalho em `one_call(data)` e Checksum FNV-1a
1. Decodifica o cabeçalho e os 3.000 pontos; faz `RTree::bulk_load` com `(Point, id: u32)` e dobra `tree.len()` / `tree.size()`.
2. Executa 400 consultas `locate_in_envelope`, dobrando `(count, wrapping_sum(ids))` (comutativo — independe da ordem de travessia interna da R*-tree).
3. Executa 150 consultas kNN (`k = 8`), dobrando `(count, wrapping_sum(ids))`.
4. Para cada um dos 40 polígonos:
   - Testa `contains` para os primeiros 500 pontos, empacotando os 500 bits em palavras `u64` de 64 bits (7 palavras cheias + 1 palavra final de 52 bits) e dobrando cada palavra.
   - Computa `convex_hull` e dobra o nº de vértices do anel exterior fechado (`exterior.len()`).
   - Computa `signed_area` e dobra `round(area * 100.0) as i64 as u64` (`cast_unsigned()` em Blood).
5. Para cada uma das 120 linestrings, computa `simplify` Douglas-Peucker (`epsilon = 0.08`) e dobra o nº de vértices resultantes.
6. Para 600 pares de pontos, computa `haversine_distance` / `Haversine.distance` e dobra `round(d * 100.0) as i64 as u64`.

## Notas WASM32 & API Rust (`geo 0.34.0` + `rstar 0.14.0`)
- `geo` usa `default-features = false` (desabilitando `multithreading`/`rayon`, `earcut`, `spade`) e `rstar` usa `default = []` (sem `rayon`) → 0 host imports em `wasm32-unknown-unknown`.
- `[patch.crates-io]` aponta `rstar` e `geo-types` para os clones locais em `_upstream/` garantindo uma única versão unificada de `rstar 0.14.0` e `geo-types 0.7.21`.
- Em `rstar 0.14.0`, `locate_in_envelope(env)` e `nearest_neighbor_iter([qx, qy])` recebem os argumentos por valor; em `geo 0.34.0`, `ls.simplify(eps)` recebe `eps` por valor e Haversine usa `Haversine.distance(a, b)` (`GRS80_MEAN_RADIUS = 6_371_008.8`).
