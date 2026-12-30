# 08-taffy — Benchmark Workload

Compara a biblioteca Blood `taffy` (`08-taffy`) contra o upstream Rust `DioxusLabs/taffy` `v0.17.0` (`08-taffy/_upstream/taffy`, `default-features = false, features = ["std", "taffy_tree", "flexbox", "grid", "block_layout", "content_size", "detailed_layout_info"]`).

## O que mede

`fixture.bin` contém a especificação binária compacta (`"TAF1"`) de uma árvore de UI/dashboard realista com **300 nós** ordenados bottom-up, gerada deterministicamente por `gen_fixture.mjs`:

- **Root** (`Flex Column`, `width: 100%`, `padding: 16`, `gap: 16`)
- **Header** (`Flex Row Wrap`, `justify: SpaceBetween`, `align: Center`, 12 nós)
- **Main Body Shell** (`Grid`, `grid-template-columns: [192px, 1fr]`, `gap: 16`, 266 nós):
  - **Sidebar** (`Flex Column` + 3 seções `Block` aninhadas com `margin`/`padding`, 22 nós)
  - **KPI Grid** (`Grid`, 3 colunas `[1fr, 1fr, 1fr]`, 9 cards `Flex Column`, 28 nós)
  - **Analytics Split Grid** (`Grid`, `[2fr, 1fr]`, painel de gráfico com toolbar `Flex Wrap` + 12 barras `flex_grow: 1` e feed `Block` de 7 linhas `Flex Row`, 42 nós)
  - **Gallery** (`Flex Row Wrap`, `justify: SpaceBetween`, `gap: 16`, 16 cards com `width: 288`, `min_width: 150`, `max_width: 320`, `flex_grow: 1`, `flex_shrink: 1`, sub-blocos `Block` e barra de ações `Flex Row`, 129 nós)
  - **Data Table Grid** (`Grid`, 5 colunas `[25px, 2fr, 1fr, 2fr, 25px]`, cabeçalho `grid_column: span 5` + 8×5 células, 42 nós)
- **Footer** (`Flex Row Wrap`, 4 colunas `flex_grow: 1` com `min_width: 120`, 21 nós)

Todas as dimensões, paddings, margins, gaps e track ratios foram calibradas aritmeticamente para evitar casos de contorno `.5` de arredondamento nos dois viewports (`1440×900` e `390×844`).

## Fórmula do checksum (`one_call`)

1. Valida cabeçalho `"TAF1"`, `node_count` e `root_idx`.
2. Constrói todos os 300 nós em `TaffyTree` (`with_capacity` + `new_leaf` / `new_with_children`) na ordem determinística `0..node_count`.
3. Inicializa `h = FNV0` (`0xcbf29ce484222325`).
4. Executa `compute_layout(root, Definite(1440.0) × Definite(900.0))` e dobra para cada nó `0..node_count`:
   - `quantize(l.location.x)`, `quantize(l.location.y)`, `quantize(l.size.width)`, `quantize(l.size.height)`
   - onde `quantize(v) = (round(v * 10.0) as i64) as u64` (complemento de dois de 64 bits).
5. Executa `compute_layout(root, Definite(390.0) × Definite(844.0))` e repete o mesmo fold sobre todos os 300 nós.
6. Finaliza `h = mix(h, node_count)` (e `h ^ 1` caso colida com `REJECTED`).

## Notas de Features / WASM32

- Rust habilita exatamente as features correspondentes às implementadas na biblioteca Blood (`std`, `taffy_tree`, `flexbox`, `grid`, `block_layout`, `content_size`, `detailed_layout_info`), sem `parse`/`serde`/`calc`/`float_layout`/`flexbox_balance`: **100% compatível com nativo e `wasm32-unknown-unknown` com 0 host imports**.
- Blood usa `caps: []` e `0 unsafe`.
