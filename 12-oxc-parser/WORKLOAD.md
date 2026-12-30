# 12-oxc-parser — Benchmark Workload

## Escopo
Comparação de parsing completo de TypeScript + JSX/TSX + ES2024 entre:
- **Blood:** `oxc_parser` (`SourceType.Tsx`, `caps: []`, 0 `unsafe`)
- **Rust:** `oxc_parser` `0.165.1` (`SourceType::tsx()`, `oxc_allocator`, `oxc_span`, `oxc_ast`, `default-features = false` para desabilitar regex AST desnecessário e manter paridade)

## Fixture (`fixture.bin`)
Gerada deterministicamente por `gen_fixture.mjs` (~200 KB UTF-8): 62 módulos TSX completos contendo 868 statements top-level com identificadores únicos (sem exports duplicados), cobrindo:
- `import { ... }` e `import type { ... }`
- `interface`, `type` (uniões, mapped types, conditional types, template literal types)
- `export interface`, `export type`, `export const`, `export { ... }`
- `class` com campos privados `#cache`, `readonly`, `static`, `get`, `async` methods, destructuring com default
- `async function` genérica com `await`, spread, optional chaining `?.`, nullish coalescing `??`, template literals
- Componente JSX/TSX com atributos string/expressão, fragmentos `<>...</>`, elementos self-closing e callbacks opcionais
- `enum` e `ExpressionStatement`

## Trabalho em `one_call(data)` e Checksum FNV-1a
1. Valida `data` como UTF-8 (retorna `REJECTED` se inválido).
2. Parseia o fonte inteiro em modo TSX (`SourceType.Tsx` / `SourceType::tsx()`).
3. Exige 0 erros sintáticos (`res.is_ok()` em Blood; `!ret.fatal_error && ret.diagnostics.is_empty()` em Rust).
4. Inicia `h = FNV0` e dobra `mix(h, body.len())`.
5. Para cada statement top-level de `program.body`, dobra em ordem:
   - `tag` canônica: `ImportDeclaration=1`, `ExportNamedDeclaration|ExportDeclaration|ExportFromDeclaration=2`, `FunctionDeclaration=3`, `ClassDeclaration=4`, `VariableDeclaration=5`, `TSInterfaceDeclaration=6`, `TSTypeAliasDeclaration=7`, `ExpressionStatement=8`, `Other=9`
   - `span.start` (offset em bytes UTF-8)
   - `span.end` (offset em bytes UTF-8)

## Notas WASM32 & API Rust 0.165.1
- Em `oxc_parser` `0.165.1`, `ParserReturn` expõe `fatal_error: bool` e `diagnostics: Diagnostics` (em vez de `panicked` / `errors`), e `Statement` separa exports nomeados em `ExportDeclaration`, `ExportNamedDeclaration` e `ExportFromDeclaration` (todos mapeados para tag `2`, em paridade com `StmtKind.ExportNamedDecl` na lib Blood).
- `oxc_parser` com `default-features = false` compila em `wasm32-unknown-unknown` com 0 host imports.
