#!/usr/bin/env node
// Deterministic fixture generator + independent EditorConfig oracle for 214-editorconfig.
// Produces _bench/214-editorconfig/fixture.bin (~180-200 KiB) framed as:
//   [num_configs: u32 LE]
//     repeat num_configs:
//       [dir_prefix_len: u32 LE][dir_prefix UTF-8 bytes]
//       [config_len: u32 LE][config UTF-8 bytes]
//   [num_paths: u32 LE]
//     repeat num_paths:
//       [path_len: u32 LE][path UTF-8 bytes]
//
// Contains 12 realistic monorepo .editorconfig files (~188 sections, including nested
// `root = true` isolation in `third_party/isolated`, rich globs, `unset`, all 8 standard
// properties, `spelling_language`, and custom IDE properties) and 1,200 file paths.
// 100% bit-for-bit parity verified between Blood `editorconfig`, Rust `ec4rs 1.2.0`,
// and this independent JavaScript oracle.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// Deterministic Mulberry32 PRNG (no Math.random, no Date.now).
function makeRng(seed) {
  let state = seed >>> 0;
  return function nextU32() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

function pick(rng, arr) {
  return arr[rng() % arr.length];
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit canonical fold (wrapping u64 via BigInt)
// ---------------------------------------------------------------------------

const MASK64 = 0xffffffffffffffffn;
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

// ---------------------------------------------------------------------------
// 12 Realistic Multi-Language Monorepo `.editorconfig` Files (~188 sections)
// ---------------------------------------------------------------------------

function makeSection(pattern, comment, props, extraCustom = []) {
  const lines = [];
  if (comment) {
    lines.push(`# ---------------------------------------------------------------------------`);
    lines.push(`# Section: [${pattern}]`);
    lines.push(`# ${comment}`);
    lines.push(`; Applies to relative paths matching the EditorConfig glob pattern above.`);
  }
  lines.push(`[${pattern}]`);
  for (const [k, v] of props) {
    lines.push(`${k} = ${v}`);
  }
  for (const [k, v] of extraCustom) {
    lines.push(`${k} = ${v}`);
  }
  // Realistic enterprise IDE & linter custom properties (JetBrains / VS Code / Roslyn style)
  lines.push(`ij_continuation_indent_size = 4`);
  lines.push(`ij_wrap_on_typing = false`);
  lines.push(`ij_keep_line_breaks = true`);
  lines.push(`ij_keep_multiple_spaces_in_code = false`);
  lines.push(`ij_space_around_assignment_operators = true`);
  lines.push(`ij_space_after_comma = true`);
  lines.push(`ij_space_before_comma = false`);
  lines.push(`ij_align_multiline_parameters = true`);
  lines.push(`x_ci_enforced = true`);
  lines.push(`x_editorconfig_spec = 0.16`);
  return lines.join('\n');
}

function buildConfigs() {
  const configs = [];

  // 1. Root `.editorconfig` (root = true, 28 sections)
  configs.push({
    dir: '',
    text: [
      '# Top-level monorepo EditorConfig (EditorConfig Specification v0.16+)',
      '; Shared baseline conventions across Rust, Blood, TypeScript, Go, Python, C, SQL & Docs',
      'root = true',
      '',
      makeSection('*', 'Global repository defaults for every source and configuration file', [
        ['indent_style', 'space'],
        ['indent_size', '4'],
        ['end_of_line', 'lf'],
        ['charset', 'utf-8'],
        ['trim_trailing_whitespace', 'true'],
        ['insert_final_newline', 'true'],
        ['max_line_length', '100'],
        ['spelling_language', 'en-US'],
        ['ij_formatter_enabled', 'true'],
        ['x_monorepo_layer', 'root-global'],
      ]),
      makeSection('*.{rs,blood,ts,tsx,js,mjs}', 'Primary compiled & web implementation languages', [
        ['indent_style', 'space'],
        ['indent_size', '4'],
        ['end_of_line', 'lf'],
        ['charset', 'utf-8'],
        ['max_line_length', '100'],
        ['trim_trailing_whitespace', 'true'],
        ['insert_final_newline', 'true'],
        ['x_lang_group', 'primary-code'],
      ]),
      makeSection('*.{ts,tsx,js,mjs,cjs,jsx}', 'JavaScript and TypeScript two-space formatting override', [
        ['indent_style', 'space'],
        ['indent_size', '2'],
        ['max_line_length', '96'],
        ['ij_typescript_use_double_quotes', 'false'],
        ['ij_javascript_prefer_strict_mode', 'true'],
      ]),
      makeSection('*.{json,yml,yaml,toml}', 'Structured configuration and manifest files across the monorepo', [
        ['indent_style', 'space'],
        ['indent_size', '2'],
        ['max_line_length', '120'],
        ['trim_trailing_whitespace', 'true'],
        ['insert_final_newline', 'true'],
        ['x_schema_format', 'structured-config'],
      ]),
      makeSection('*.{md,mdx,rst,txt}', 'Human documentation and plain-text prose documents', [
        ['indent_style', 'space'],
        ['indent_size', '2'],
        ['trim_trailing_whitespace', 'false'],
        ['max_line_length', 'off'],
        ['spelling_language', 'en-US'],
        ['x_prose_wrap', 'preserve'],
      ]),
      makeSection('Makefile', 'GNU Makefiles require hard tabs for recipe indentation', [
        ['indent_style', 'tab'],
        ['indent_size', 'tab'],
        ['tab_width', '8'],
        ['max_line_length', 'off'],
        ['x_build_tool', 'gnu-make'],
      ]),
      makeSection('*.mk', 'Included GNU Make fragments follow identical hard-tab recipe rules', [
        ['indent_style', 'tab'],
        ['indent_size', 'tab'],
        ['tab_width', '8'],
        ['max_line_length', '120'],
      ]),
      makeSection('Dockerfile', 'Container build specifications use 2-space continuation alignment', [
        ['indent_style', 'space'],
        ['indent_size', '2'],
        ['max_line_length', '120'],
        ['x_container_runtime', 'oci'],
      ]),
      makeSection('*.{c,h,cpp,hpp,cc}', 'C and C++ native systems sources', [
        ['indent_style', 'space'],
        ['indent_size', '4'],
        ['tab_width', '8'],
        ['max_line_length', '90'],
        ['x_clang_format_style', 'LLVM'],
      ]),
      makeSection('*.go', 'Go sources follow gofmt hard-tab conventions', [
        ['indent_style', 'tab'],
        ['indent_size', 'tab'],
        ['tab_width', '4'],
        ['max_line_length', '120'],
      ]),
      makeSection('*.{py,pyi}', 'Python PEP-8 four-space indentation and 88-column Black width', [
        ['indent_style', 'space'],
        ['indent_size', '4'],
        ['max_line_length', '88'],
        ['x_python_formatter', 'ruff'],
      ]),
      makeSection('*.{sh,bash,zsh}', 'POSIX and Bash automation scripts', [
        ['indent_style', 'space'],
        ['indent_size', '2'],
        ['end_of_line', 'lf'],
        ['max_line_length', '100'],
        ['x_shellcheck_dialect', 'bash'],
      ]),
      makeSection('*.sql', 'Database schema and query files', [
        ['indent_style', 'space'],
        ['indent_size', '2'],
        ['max_line_length', '110'],
        ['x_sql_dialect', 'postgres16'],
      ]),
      makeSection('*.{css,scss,less,html}', 'Frontend stylesheets and markup templates', [
        ['indent_style', 'space'],
        ['indent_size', '2'],
        ['max_line_length', '100'],
      ]),
      makeSection('*.{bat,cmd,ps1}', 'Windows batch and PowerShell scripts require CRLF line endings', [
        ['indent_style', 'space'],
        ['indent_size', '4'],
        ['end_of_line', 'crlf'],
        ['charset', 'utf-8-bom'],
      ]),
      makeSection('*.csv', 'Tabular interchange files avoid trailing whitespace mutation', [
        ['trim_trailing_whitespace', 'false'],
        ['insert_final_newline', 'true'],
        ['max_line_length', 'off'],
      ]),
      makeSection('**/tests/**', 'Relax line length limits inside unit and integration test trees', [
        ['max_line_length', '140'],
        ['trim_trailing_whitespace', 'true'],
        ['x_scope', 'test-tree'],
      ]),
      makeSection('**/fixtures/**', 'Golden test fixtures preserve exact whitespace and line lengths', [
        ['trim_trailing_whitespace', 'false'],
        ['insert_final_newline', 'false'],
        ['max_line_length', 'unset'],
        ['x_golden_freeze', 'true'],
      ]),
      makeSection('**/generated/**', 'Machine-generated code disables manual column limits', [
        ['max_line_length', 'off'],
        ['trim_trailing_whitespace', 'false'],
        ['x_generated', 'true'],
      ]),
      makeSection('**/migrations/**', 'Database migration scripts enforce LF and 2-space SQL indentation', [
        ['indent_style', 'space'],
        ['indent_size', '2'],
        ['end_of_line', 'lf'],
        ['max_line_length', '120'],
      ]),
      makeSection('{01..12}-*.sql', 'Numbered monthly/ordered SQL migration scripts (1..12)', [
        ['indent_style', 'space'],
        ['indent_size', '2'],
        ['max_line_length', '96'],
        ['x_migration_bucket', 'monthly-core'],
      ]),
      makeSection('{-5..10}-*.txt', 'Signed numeric-prefix calibration and offset fixtures', [
        ['indent_style', 'space'],
        ['indent_size', '2'],
        ['end_of_line', 'lf'],
        ['max_line_length', '72'],
        ['x_numeric_range', 'signed'],
      ]),
      makeSection('*.{tar.{gz,zst},zip}', 'Archive metadata/manifest descriptors using nested brace alternation', [
        ['charset', 'latin1'],
        ['insert_final_newline', 'false'],
        ['trim_trailing_whitespace', 'false'],
      ]),
      makeSection('/*.md', 'Root-level repository documentation (README, CHANGELOG, SECURITY)', [
        ['max_line_length', '100'],
        ['trim_trailing_whitespace', 'true'],
        ['x_root_doc', 'true'],
      ]),
      makeSection('Cargo.toml', 'Rust Cargo manifests use 2-space indentation and 100-col wrapping', [
        ['indent_style', 'space'],
        ['indent_size', '2'],
        ['max_line_length', '100'],
      ]),
      makeSection('package.blood', 'Blood package manifests use 4-space indentation', [
        ['indent_style', 'space'],
        ['indent_size', '4'],
        ['max_line_length', '100'],
      ]),
      makeSection('.github/**', 'GitHub Actions workflows and issue templates', [
        ['indent_style', 'space'],
        ['indent_size', '2'],
        ['end_of_line', 'lf'],
        ['max_line_length', '120'],
      ]),
      makeSection('?[!0-9]-*.log', 'Two-char alphabetic-second prefix diagnostic log snapshots', [
        ['trim_trailing_whitespace', 'false'],
        ['max_line_length', 'off'],
        ['end_of_line', 'lf'],
      ]),
    ].join('\n\n') + '\n',
  });

  // 2. `packages/web` (root = false, 18 sections)
  configs.push({
    dir: 'packages/web',
    text: [
      '# Web frontend workspace EditorConfig (inherits from monorepo root)',
      'root = false',
      '',
      makeSection('*', 'Default web workspace settings for TypeScript, CSS, and assets', [
        ['indent_style', 'space'],
        ['indent_size', '2'],
        ['end_of_line', 'lf'],
        ['charset', 'utf-8'],
        ['max_line_length', '90'],
        ['x_workspace', 'packages-web'],
      ]),
      makeSection('*.{ts,tsx}', 'Strict React TypeScript sources in packages/web', [
        ['indent_style', 'space'],
        ['indent_size', '2'],
        ['max_line_length', '92'],
        ['trim_trailing_whitespace', 'true'],
        ['insert_final_newline', 'true'],
        ['ij_typescript_semicolon', 'true'],
      ]),
      makeSection('src/components/**', 'Reusable React UI components keep tight 84-column lines', [
        ['max_line_length', '84'],
        ['x_web_layer', 'components'],
      ]),
      makeSection('src/pages/**', 'Next.js / route page entrypoints', [
        ['max_line_length', '96'],
        ['x_web_layer', 'pages'],
      ]),
      makeSection('src/hooks/**', 'Custom React hooks follow 88-column limit', [
        ['max_line_length', '88'],
        ['x_web_layer', 'hooks'],
      ]),
      makeSection('src/store/**', 'State management slices and selectors', [
        ['max_line_length', '94'],
        ['x_web_layer', 'store'],
      ]),
      makeSection('src/[a-m]*_mod/*.ts', 'First-half alphabetical web feature modules', [
        ['max_line_length', '86'],
        ['x_alpha_partition', 'a-m'],
      ]),
      makeSection('src/[n-z]*_mod/*.ts', 'Second-half alphabetical web feature modules', [
        ['max_line_length', '98'],
        ['x_alpha_partition', 'n-z'],
      ]),
      makeSection('*.{css,scss}', 'PostCSS / Tailwind / SCSS stylesheets', [
        ['indent_style', 'space'],
        ['indent_size', '2'],
        ['max_line_length', '110'],
        ['trim_trailing_whitespace', 'true'],
      ]),
      makeSection('*.{svg,html}', 'Markup and inline vector icon definitions', [
        ['indent_style', 'space'],
        ['indent_size', '2'],
        ['max_line_length', 'off'],
      ]),
      makeSection('**/tests/**', 'Vitest and Playwright suites allow wider assertion lines', [
        ['max_line_length', '130'],
        ['x_test_runner', 'vitest'],
      ]),
      makeSection('*.{spec,test}.{ts,tsx}', 'Co-located unit spec files using nested brace expansion', [
        ['max_line_length', '132'],
        ['trim_trailing_whitespace', 'true'],
      ]),
      makeSection('*.snap', 'Serialized UI snapshot files must not mutate whitespace', [
        ['trim_trailing_whitespace', 'false'],
        ['insert_final_newline', 'false'],
        ['max_line_length', 'unset'],
      ]),
      makeSection('public/**', 'Static public assets and manifests', [
        ['max_line_length', 'off'],
        ['insert_final_newline', 'true'],
      ]),
      makeSection('*.json', 'Web package and tsconfig JSON files', [
        ['indent_size', '2'],
        ['max_line_length', '100'],
      ]),
      makeSection('scripts/**', 'Node ESM build helper scripts', [
        ['indent_size', '2'],
        ['max_line_length', '104'],
      ]),
      makeSection('*.d.ts', 'Ambient TypeScript declarations relax column limits', [
        ['max_line_length', 'off'],
      ]),
      makeSection('config/[!0-9]*.{ts,js,mjs}', 'Named configuration modules (non-digit prefix)', [
        ['indent_size', '2'],
        ['max_line_length', '108'],
      ]),
    ].join('\n\n') + '\n',
  });

  // 3. `packages/web/legacy` (root = false, 12 sections)
  configs.push({
    dir: 'packages/web/legacy',
    text: [
      '# Legacy IE/ES5 browser compatibility layer under packages/web',
      '',
      makeSection('*', 'Legacy web layer uses 4-space indentation and unsets max_line_length', [
        ['indent_style', 'space'],
        ['indent_size', '4'],
        ['max_line_length', 'unset'],
        ['x_legacy_compat', 'es5'],
      ]),
      makeSection('*.js', 'Legacy ES5 scripts preserve CRLF endings for old deployment tooling', [
        ['end_of_line', 'crlf'],
        ['charset', 'utf-8'],
        ['indent_size', '4'],
      ]),
      makeSection('*.html', 'Legacy HTML templates use latin1 charset compatibility', [
        ['charset', 'latin1'],
        ['end_of_line', 'crlf'],
        ['trim_trailing_whitespace', 'false'],
      ]),
      makeSection('*.css', 'Legacy CSS overrides with 4-space indent', [
        ['indent_size', '4'],
        ['end_of_line', 'lf'],
      ]),
      makeSection('polyfills/**', 'Polyfill shims disable final newline and trimming enforcement', [
        ['trim_trailing_whitespace', 'false'],
        ['insert_final_newline', 'false'],
        ['max_line_length', 'off'],
      ]),
      makeSection('vendor/**', 'Unmodified legacy browser bundles', [
        ['indent_size', 'unset'],
        ['tab_width', 'unset'],
        ['trim_trailing_whitespace', 'unset'],
      ]),
      makeSection('templates/**', 'Server-rendered legacy templates', [
        ['indent_size', '2'],
        ['charset', 'utf-8-bom'],
      ]),
      makeSection('*.{xml,xsl}', 'Legacy XML/XSL transformation definitions', [
        ['indent_size', '2'],
        ['end_of_line', 'crlf'],
      ]),
      makeSection('tests/**', 'Legacy regression harness', [
        ['indent_size', '4'],
        ['max_line_length', '120'],
      ]),
      makeSection('fixtures/**', 'Legacy binary-safe fixture snapshots', [
        ['charset', 'latin1'],
        ['trim_trailing_whitespace', 'false'],
        ['insert_final_newline', 'false'],
      ]),
      makeSection('*.{txt,ini}', 'Legacy text configuration files', [
        ['end_of_line', 'crlf'],
        ['max_line_length', '80'],
      ]),
      makeSection('{1..12}-*.sql', 'Legacy reporting SQL snippets', [
        ['indent_size', '4'],
        ['end_of_line', 'lf'],
        ['max_line_length', '100'],
      ]),
    ].join('\n\n') + '\n',
  });

  // 4. `packages/ui` (root = false, 15 sections)
  configs.push({
    dir: 'packages/ui',
    text: [
      '# Shared design system & component library EditorConfig',
      '',
      makeSection('*', 'Design system baseline conventions', [
        ['indent_style', 'space'],
        ['indent_size', '2'],
        ['end_of_line', 'lf'],
        ['charset', 'utf-8'],
        ['max_line_length', '88'],
        ['x_workspace', 'packages-ui'],
      ]),
      makeSection('*.{ts,tsx}', 'Design system TypeScript/TSX primitives', [
        ['indent_size', '2'],
        ['max_line_length', '88'],
        ['trim_trailing_whitespace', 'true'],
      ]),
      makeSection('*.stories.{ts,tsx,mdx}', 'Storybook component stories allow wider prop tables', [
        ['max_line_length', '120'],
        ['x_storybook', 'v8'],
      ]),
      makeSection('tokens/**', 'Design token JSON and CSS variable definitions', [
        ['indent_size', '2'],
        ['max_line_length', '100'],
        ['insert_final_newline', 'true'],
      ]),
      makeSection('icons/**', 'Raw SVG icon sources keep compact single-line path attributes', [
        ['indent_size', '2'],
        ['max_line_length', 'off'],
        ['trim_trailing_whitespace', 'true'],
      ]),
      makeSection('themes/**', 'Light, dark, and high-contrast theme sheets', [
        ['indent_size', '2'],
        ['max_line_length', '96'],
      ]),
      makeSection('src/primitives/**', 'Accessible headless UI primitives', [
        ['max_line_length', '84'],
        ['spelling_language', 'en-US'],
      ]),
      makeSection('src/layout/**', 'Grid, stack, and responsive layout primitives', [
        ['max_line_length', '86'],
      ]),
      makeSection('src/charts/**', 'Data visualization wrappers', [
        ['max_line_length', '104'],
      ]),
      makeSection('**/tests/**', 'Accessibility and visual regression test suites', [
        ['max_line_length', '128'],
      ]),
      makeSection('*.{css,module.css}', 'CSS module stylesheets', [
        ['indent_size', '2'],
        ['max_line_length', '100'],
      ]),
      makeSection('*.mdx', 'Component documentation pages in MDX', [
        ['trim_trailing_whitespace', 'false'],
        ['max_line_length', 'off'],
      ]),
      makeSection('dist/**', 'Built bundle declarations', [
        ['max_line_length', 'off'],
        ['trim_trailing_whitespace', 'false'],
      ]),
      makeSection('Makefile', 'UI package build Makefile uses 4-col tab display', [
        ['indent_style', 'tab'],
        ['indent_size', 'tab'],
        ['tab_width', '4'],
      ]),
      makeSection('{a{bc,cd},e}*.cfg', 'Nested brace-alternation UI preset configs', [
        ['indent_size', '2'],
        ['max_line_length', '76'],
      ]),
    ].join('\n\n') + '\n',
  });

  // 5. `crates/core` (root = false, 18 sections)
  configs.push({
    dir: 'crates/core',
    text: [
      '# Core Rust & Blood systems libraries EditorConfig',
      '',
      makeSection('*', 'Systems core defaults: 4 spaces, LF, UTF-8, 100 columns', [
        ['indent_style', 'space'],
        ['indent_size', '4'],
        ['end_of_line', 'lf'],
        ['charset', 'utf-8'],
        ['trim_trailing_whitespace', 'true'],
        ['insert_final_newline', 'true'],
        ['max_line_length', '100'],
        ['x_workspace', 'crates-core'],
      ]),
      makeSection('*.rs', 'Rustfmt 100-column style for core crate sources', [
        ['indent_style', 'space'],
        ['indent_size', '4'],
        ['max_line_length', '100'],
        ['x_rust_edition', '2024'],
      ]),
      makeSection('*.blood', 'Pure Blood v0.0.26 zero-alloc library modules', [
        ['indent_style', 'space'],
        ['indent_size', '4'],
        ['max_line_length', '104'],
        ['x_blood_caps', 'pure'],
      ]),
      makeSection('src/[a-m]*_mod/*.rs', 'Core Rust modules A-M enforce stricter 92-column wrapping', [
        ['max_line_length', '92'],
        ['x_core_slice', 'a-m'],
      ]),
      makeSection('src/[n-z]*_mod/*.rs', 'Core Rust modules N-Z use 96-column wrapping', [
        ['max_line_length', '96'],
        ['x_core_slice', 'n-z'],
      ]),
      makeSection('src/[a-m]*.blood', 'Core Blood modules A-M', [
        ['max_line_length', '98'],
        ['x_blood_slice', 'a-m'],
      ]),
      makeSection('src/[n-z]*.blood', 'Core Blood modules N-Z', [
        ['max_line_length', '102'],
        ['x_blood_slice', 'n-z'],
      ]),
      makeSection('benches/**', 'Microbenchmark harnesses allow 120-column setup tables', [
        ['max_line_length', '120'],
        ['x_bench_suite', 'true'],
      ]),
      makeSection('examples/**', 'Runnable SDK examples stay compact at 88 columns for docs', [
        ['max_line_length', '88'],
      ]),
      makeSection('**/tests/**', 'Core conformance and property test suites', [
        ['max_line_length', '124'],
      ]),
      makeSection('macros/**', 'Procedural macro crates', [
        ['max_line_length', '108'],
      ]),
      makeSection('ffi/**', 'C ABI header exports use 80-column classic style', [
        ['indent_size', '4'],
        ['tab_width', '8'],
        ['max_line_length', '80'],
      ]),
      makeSection('*.{toml,lock}', 'Cargo manifests and lockfiles', [
        ['indent_size', '2'],
        ['max_line_length', '120'],
      ]),
      makeSection('asm/**', 'Hand-written assembly kernels use 8-column hard tabs', [
        ['indent_style', 'tab'],
        ['indent_size', 'tab'],
        ['tab_width', '8'],
        ['max_line_length', '80'],
      ]),
      makeSection('testdata/**', 'Binary and text golden test inputs', [
        ['trim_trailing_whitespace', 'false'],
        ['insert_final_newline', 'false'],
        ['max_line_length', 'unset'],
      ]),
      makeSection('Cargo.toml', 'Core Cargo manifest keeps 2-space indent', [
        ['indent_size', '2'],
        ['max_line_length', '100'],
      ]),
      makeSection('package.blood', 'Core Blood manifest keeps 4-space indent', [
        ['indent_size', '4'],
        ['max_line_length', '100'],
      ]),
      makeSection('*.{md,txt}', 'Core RFCs and architecture notes', [
        ['indent_size', '2'],
        ['max_line_length', '100'],
        ['trim_trailing_whitespace', 'true'],
      ]),
    ].join('\n\n') + '\n',
  });

  // 6. `crates/net` (root = false, 14 sections)
  configs.push({
    dir: 'crates/net',
    text: [
      '# Networking, HTTP/QUIC/TLS, and Wire Protocol Crates EditorConfig',
      '',
      makeSection('*', 'Network crate baseline', [
        ['indent_style', 'space'],
        ['indent_size', '4'],
        ['end_of_line', 'lf'],
        ['charset', 'utf-8'],
        ['max_line_length', '100'],
        ['x_workspace', 'crates-net'],
      ]),
      makeSection('src/http/**', 'HTTP/1.1, HTTP/2, and HTTP/3 parser modules', [
        ['max_line_length', '96'],
        ['x_proto', 'http'],
      ]),
      makeSection('src/tls/**', 'TLS 1.3 handshake and record layer', [
        ['max_line_length', '90'],
        ['x_proto', 'tls13'],
      ]),
      makeSection('src/quic/**', 'QUIC transport and congestion control', [
        ['max_line_length', '94'],
        ['x_proto', 'quic'],
      ]),
      makeSection('src/dns/**', 'DNS wire codec and resolver', [
        ['max_line_length', '92'],
      ]),
      makeSection('*.proto', 'gRPC / Protocol Buffers schema definitions use 2-space indent', [
        ['indent_style', 'space'],
        ['indent_size', '2'],
        ['max_line_length', '100'],
      ]),
      makeSection('fixtures/http/**', 'Raw HTTP wire fixtures MUST use CRLF line endings', [
        ['end_of_line', 'crlf'],
        ['trim_trailing_whitespace', 'false'],
        ['insert_final_newline', 'false'],
        ['max_line_length', 'off'],
      ]),
      makeSection('fixtures/smtp/**', 'SMTP wire fixtures use CRLF and latin1-safe ASCII', [
        ['end_of_line', 'crlf'],
        ['charset', 'latin1'],
        ['trim_trailing_whitespace', 'false'],
      ]),
      makeSection('**/tests/**', 'Protocol interoperability tests', [
        ['max_line_length', '120'],
      ]),
      makeSection('benches/**', 'Throughput benchmark harnesses', [
        ['max_line_length', '116'],
      ]),
      makeSection('certs/**', 'Test PEM certificates preserve exact formatting', [
        ['trim_trailing_whitespace', 'false'],
        ['max_line_length', 'off'],
      ]),
      makeSection('*.{c,h}', 'C reference interoperability shims', [
        ['indent_size', '4'],
        ['max_line_length', '80'],
      ]),
      makeSection('*.{yaml,yml,json}', 'Wire conformance vector metadata', [
        ['indent_size', '2'],
        ['max_line_length', '120'],
      ]),
      makeSection('Makefile', 'Network crate test Makefile', [
        ['indent_style', 'tab'],
        ['indent_size', 'tab'],
        ['tab_width', '8'],
      ]),
    ].join('\n\n') + '\n',
  });

  // 7. `services/api` (root = false, 16 sections)
  configs.push({
    dir: 'services/api',
    text: [
      '# Public & internal API gateway service EditorConfig',
      '',
      makeSection('*', 'API service baseline', [
        ['indent_style', 'space'],
        ['indent_size', '4'],
        ['end_of_line', 'lf'],
        ['charset', 'utf-8'],
        ['max_line_length', '104'],
        ['x_workspace', 'services-api'],
      ]),
      makeSection('*.go', 'Go API handlers and middleware', [
        ['indent_style', 'tab'],
        ['indent_size', 'tab'],
        ['tab_width', '4'],
        ['max_line_length', '110'],
      ]),
      makeSection('*.rs', 'Rust edge proxy extensions', [
        ['indent_style', 'space'],
        ['indent_size', '4'],
        ['max_line_length', '100'],
      ]),
      makeSection('*.{sql,psql}', 'SQL queries and migrations', [
        ['indent_style', 'space'],
        ['indent_size', '2'],
        ['max_line_length', '100'],
      ]),
      makeSection('migrations/{01..12}-*.sql', 'Core numbered API schema migrations (1..12)', [
        ['indent_style', 'space'],
        ['indent_size', '2'],
        ['max_line_length', '88'],
        ['trim_trailing_whitespace', 'true'],
        ['insert_final_newline', 'true'],
        ['x_schema_tier', 'v1-core'],
      ]),
      makeSection('migrations/{13..24}-*.sql', 'Extended numbered API schema migrations (13..24)', [
        ['indent_style', 'space'],
        ['indent_size', '2'],
        ['max_line_length', '96'],
        ['x_schema_tier', 'v2-ext'],
      ]),
      makeSection('openapi/**', 'OpenAPI 3.1 YAML and JSON specifications', [
        ['indent_size', '2'],
        ['max_line_length', '120'],
      ]),
      makeSection('proto/**', 'Internal gRPC service contracts', [
        ['indent_size', '2'],
        ['max_line_length', '100'],
      ]),
      makeSection('handlers/[a-m]*_api/*.go', 'Go API handlers A-M', [
        ['indent_style', 'tab'],
        ['indent_size', 'tab'],
        ['tab_width', '4'],
        ['max_line_length', '100'],
      ]),
      makeSection('handlers/[n-z]*_api/*.go', 'Go API handlers N-Z', [
        ['indent_style', 'tab'],
        ['indent_size', 'tab'],
        ['tab_width', '4'],
        ['max_line_length', '108'],
      ]),
      makeSection('**/tests/**', 'API integration and contract tests', [
        ['max_line_length', '136'],
      ]),
      makeSection('Dockerfile', 'Multi-stage production API Dockerfile', [
        ['indent_style', 'space'],
        ['indent_size', '2'],
        ['max_line_length', '110'],
      ]),
      makeSection('Makefile', 'API service build targets', [
        ['indent_style', 'tab'],
        ['indent_size', 'tab'],
        ['tab_width', '8'],
      ]),
      makeSection('*.{yml,yaml}', 'Kubernetes deployment manifests', [
        ['indent_size', '2'],
        ['max_line_length', '120'],
      ]),
      makeSection('*.env.example', 'Environment template files', [
        ['max_line_length', 'off'],
        ['trim_trailing_whitespace', 'true'],
      ]),
      makeSection('scripts/*.sh', 'API operational scripts', [
        ['indent_size', '2'],
        ['end_of_line', 'lf'],
        ['max_line_length', '100'],
      ]),
    ].join('\n\n') + '\n',
  });

  // 8. `services/worker` (root = false, 14 sections)
  configs.push({
    dir: 'services/worker',
    text: [
      '# Asynchronous background worker & ETL pipeline EditorConfig',
      '',
      makeSection('*', 'Worker service defaults', [
        ['indent_style', 'space'],
        ['indent_size', '4'],
        ['end_of_line', 'lf'],
        ['charset', 'utf-8'],
        ['max_line_length', '96'],
        ['x_workspace', 'services-worker'],
      ]),
      makeSection('*.{py,pyi}', 'Python worker tasks use 88-column Ruff/Black width', [
        ['indent_style', 'space'],
        ['indent_size', '4'],
        ['max_line_length', '88'],
      ]),
      makeSection('pipelines/**', 'ETL pipeline DAG modules', [
        ['indent_size', '4'],
        ['max_line_length', '92'],
      ]),
      makeSection('jobs/**', 'Scheduled cron job runners', [
        ['indent_size', '4'],
        ['max_line_length', '90'],
      ]),
      makeSection('helm/**', 'Helm chart templates use 2-space YAML', [
        ['indent_size', '2'],
        ['max_line_length', '120'],
      ]),
      makeSection('terraform/**', 'Terraform HCL infrastructure code', [
        ['indent_size', '2'],
        ['max_line_length', '100'],
      ]),
      makeSection('*.{tf,tfvars,hcl}', 'HCL files enforce 2-space indent', [
        ['indent_size', '2'],
        ['max_line_length', '100'],
      ]),
      makeSection('*.{yml,yaml,json}', 'Worker queue config files', [
        ['indent_size', '2'],
        ['max_line_length', '110'],
      ]),
      makeSection('*.sh', 'Container entrypoint shell scripts', [
        ['indent_size', '2'],
        ['end_of_line', 'lf'],
        ['max_line_length', '96'],
      ]),
      makeSection('**/tests/**', 'Pytest worker test suites', [
        ['max_line_length', '116'],
      ]),
      makeSection('fixtures/**', 'ETL replay fixtures', [
        ['trim_trailing_whitespace', 'false'],
        ['max_line_length', 'unset'],
      ]),
      makeSection('*.sql', 'Worker checkpoint SQL scripts', [
        ['indent_size', '2'],
        ['max_line_length', '96'],
      ]),
      makeSection('*.ini', 'Pytest & Alembic INI configs', [
        ['indent_size', '4'],
        ['max_line_length', '100'],
      ]),
      makeSection('Makefile', 'Worker automation Makefile', [
        ['indent_style', 'tab'],
        ['indent_size', 'tab'],
        ['tab_width', '8'],
      ]),
    ].join('\n\n') + '\n',
  });

  // 9. `services/billing` (root = false, 14 sections)
  configs.push({
    dir: 'services/billing',
    text: [
      '# Financial ledger & billing microservice EditorConfig',
      '',
      makeSection('*', 'Strict financial audit formatting baseline', [
        ['indent_style', 'space'],
        ['indent_size', '4'],
        ['end_of_line', 'lf'],
        ['charset', 'utf-8'],
        ['trim_trailing_whitespace', 'true'],
        ['insert_final_newline', 'true'],
        ['max_line_length', '92'],
        ['spelling_language', 'en-US'],
        ['x_audit_tier', 'pci-strict'],
      ]),
      makeSection('*.{rs,blood}', 'Ledger engine Rust & Blood sources', [
        ['indent_size', '4'],
        ['max_line_length', '92'],
      ]),
      makeSection('exports/*.csv', 'Excel-compatible accounting CSV exports require UTF-8 BOM & CRLF', [
        ['charset', 'utf-8-bom'],
        ['end_of_line', 'crlf'],
        ['trim_trailing_whitespace', 'false'],
        ['max_line_length', 'off'],
      ]),
      makeSection('exports/*.tsv', 'Tab-delimited bank reconciliation files', [
        ['indent_style', 'tab'],
        ['indent_size', 'tab'],
        ['tab_width', '8'],
        ['end_of_line', 'crlf'],
        ['charset', 'utf-8-bom'],
        ['trim_trailing_whitespace', 'false'],
      ]),
      makeSection('invoices/**', 'Invoice rendering HTML and LaTeX templates', [
        ['indent_size', '2'],
        ['max_line_length', '100'],
      ]),
      makeSection('*.{sql,ddl}', 'Double-entry accounting schema definitions', [
        ['indent_size', '2'],
        ['max_line_length', '88'],
      ]),
      makeSection('tax/**', 'Regional tax tables (BR/US/EU)', [
        ['indent_size', '2'],
        ['max_line_length', '108'],
        ['spelling_language', 'pt-BR'],
      ]),
      makeSection('webhooks/**', 'Stripe and PSP webhook handlers', [
        ['indent_size', '4'],
        ['max_line_length', '96'],
      ]),
      makeSection('**/tests/**', 'Ledger invariant and rounding tests', [
        ['max_line_length', '120'],
      ]),
      makeSection('fixtures/**', 'Frozen payment webhook payloads', [
        ['trim_trailing_whitespace', 'false'],
        ['insert_final_newline', 'false'],
        ['max_line_length', 'unset'],
      ]),
      makeSection('*.{json,yaml,yml}', 'Billing product catalog definitions', [
        ['indent_size', '2'],
        ['max_line_length', '100'],
      ]),
      makeSection('reports/**', 'UTF-16LE legacy ERP report templates', [
        ['charset', 'utf-16le'],
        ['end_of_line', 'crlf'],
        ['max_line_length', 'off'],
      ]),
      makeSection('reports/be/**', 'UTF-16BE mainframe settlement bridge templates', [
        ['charset', 'utf-16be'],
        ['end_of_line', 'cr'],
        ['max_line_length', '80'],
      ]),
      makeSection('scripts/**', 'Billing reconciliation CLI helpers', [
        ['indent_size', '2'],
        ['max_line_length', '96'],
      ]),
    ].join('\n\n') + '\n',
  });

  // 10. `docs` (root = false, 13 sections)
  configs.push({
    dir: 'docs',
    text: [
      '# Monorepo technical documentation & RFC portal EditorConfig',
      '',
      makeSection('*', 'Documentation baseline', [
        ['indent_style', 'space'],
        ['indent_size', '2'],
        ['end_of_line', 'lf'],
        ['charset', 'utf-8'],
        ['trim_trailing_whitespace', 'false'],
        ['insert_final_newline', 'true'],
        ['max_line_length', 'off'],
        ['spelling_language', 'en-US'],
        ['x_workspace', 'docs'],
      ]),
      makeSection('*.{md,mdx}', 'Markdown guides preserve trailing double-space hard breaks', [
        ['indent_size', '2'],
        ['trim_trailing_whitespace', 'false'],
        ['max_line_length', 'off'],
      ]),
      makeSection('rfcs/**', 'Architecture RFC documents wrap cleanly at 100 columns', [
        ['indent_size', '2'],
        ['trim_trailing_whitespace', 'true'],
        ['max_line_length', '100'],
      ]),
      makeSection('pt-br/**', 'Portuguese documentation sets spelling_language = pt-BR', [
        ['spelling_language', 'pt-BR'],
        ['max_line_length', '100'],
      ]),
      makeSection('api/**', 'API reference guides and schema snippets', [
        ['indent_size', '2'],
        ['max_line_length', '110'],
      ]),
      makeSection('diagrams/**', 'Mermaid and Graphviz diagram sources', [
        ['indent_size', '2'],
        ['trim_trailing_whitespace', 'true'],
        ['max_line_length', '120'],
      ]),
      makeSection('*.{mmd,dot}', 'Mermaid and DOT files', [
        ['indent_size', '2'],
        ['trim_trailing_whitespace', 'true'],
      ]),
      makeSection('samples/*.{rs,blood}', 'Embedded Rust and Blood documentation snippets keep 80-col width', [
        ['indent_size', '4'],
        ['trim_trailing_whitespace', 'true'],
        ['max_line_length', '80'],
      ]),
      makeSection('samples/*.{ts,js}', 'Embedded TypeScript and JS documentation snippets', [
        ['indent_size', '2'],
        ['trim_trailing_whitespace', 'true'],
        ['max_line_length', '80'],
      ]),
      makeSection('*.{yml,yaml,json,toml}', 'Docs site config (Docusaurus / MkDocs)', [
        ['indent_size', '2'],
        ['trim_trailing_whitespace', 'true'],
        ['max_line_length', '100'],
      ]),
      makeSection('changelogs/**', 'Release notes and migration guides', [
        ['trim_trailing_whitespace', 'true'],
        ['max_line_length', '100'],
      ]),
      makeSection('*.rst', 'reStructuredText guides use 3-space directive indentation', [
        ['indent_size', '3'],
        ['max_line_length', '96'],
      ]),
      makeSection('*.txt', 'Plain text glossaries and licenses', [
        ['max_line_length', '78'],
        ['trim_trailing_whitespace', 'true'],
      ]),
    ].join('\n\n') + '\n',
  });

  // 11. `tools` (root = false, 12 sections)
  configs.push({
    dir: 'tools',
    text: [
      '# Developer tooling, linters, and release scripts EditorConfig',
      '',
      makeSection('*', 'Developer tooling defaults', [
        ['indent_style', 'space'],
        ['indent_size', '2'],
        ['end_of_line', 'lf'],
        ['charset', 'utf-8'],
        ['max_line_length', '100'],
        ['x_workspace', 'tools'],
      ]),
      makeSection('*.{mjs,js,ts}', 'Node.js CLI scripts and fixture generators', [
        ['indent_size', '2'],
        ['max_line_length', '100'],
      ]),
      makeSection('*.py', 'Python maintenance scripts', [
        ['indent_size', '4'],
        ['max_line_length', '88'],
      ]),
      makeSection('*.{sh,bash}', 'Shell build and verification scripts', [
        ['indent_size', '2'],
        ['end_of_line', 'lf'],
        ['max_line_length', '100'],
      ]),
      makeSection('*.{c,cpp,h}', 'Native benchmark harness helpers', [
        ['indent_size', '4'],
        ['max_line_length', '90'],
      ]),
      makeSection('Makefile', 'Top-level tools Makefile', [
        ['indent_style', 'tab'],
        ['indent_size', 'tab'],
        ['tab_width', '8'],
      ]),
      makeSection('ci/**', 'CI pipeline helpers and Dockerfiles', [
        ['indent_size', '2'],
        ['max_line_length', '120'],
      ]),
      makeSection('fuzz/**', 'Fuzzing corpus scripts and dictionaries', [
        ['indent_size', '4'],
        ['max_line_length', '110'],
      ]),
      makeSection('bench/**', 'Benchmark runner wrappers', [
        ['indent_size', '2'],
        ['max_line_length', '108'],
      ]),
      makeSection('{-5..10}-*.txt', 'Signed numeric offset calibration vectors in tools', [
        ['indent_size', '4'],
        ['max_line_length', '64'],
      ]),
      makeSection('**/tests/**', 'Tooling self-tests', [
        ['max_line_length', '120'],
      ]),
      makeSection('*.{json,yml,yaml,toml}', 'Tooling configuration schemas', [
        ['indent_size', '2'],
        ['max_line_length', '100'],
      ]),
    ].join('\n\n') + '\n',
  });

  // 12. `third_party/isolated` (ROOT = TRUE!! Stops inheritance from monorepo root! 14 sections)
  configs.push({
    dir: 'third_party/isolated',
    text: [
      '# Vendored third-party workspace with `root = true` isolation boundary',
      '; Inheritance MUST stop here — monorepo root `.editorconfig` does NOT apply below!',
      'root = true',
      '',
      makeSection('*', 'Vendored upstream project uses tabs of width 8 and no max_line_length', [
        ['indent_style', 'tab'],
        ['tab_width', '8'],
        ['end_of_line', 'lf'],
        ['charset', 'utf-8'],
        ['trim_trailing_whitespace', 'false'],
        ['insert_final_newline', 'true'],
        ['x_isolated_root', 'true'],
      ]),
      makeSection('*.{c,h}', 'Kernel-style C sources with 8-col hard tabs', [
        ['indent_style', 'tab'],
        ['indent_size', 'tab'],
        ['tab_width', '8'],
        ['max_line_length', '80'],
      ]),
      makeSection('*.{cpp,hpp}', 'C++ wrapper bindings use 2 spaces', [
        ['indent_style', 'space'],
        ['indent_size', '2'],
        ['max_line_length', '100'],
      ]),
      makeSection('*.rs', 'Vendored Rust bindings', [
        ['indent_style', 'space'],
        ['indent_size', '4'],
        ['max_line_length', '99'],
      ]),
      makeSection('*.py', 'Vendored Python build helpers', [
        ['indent_style', 'space'],
        ['indent_size', '4'],
        ['max_line_length', '79'],
      ]),
      makeSection('*.{md,txt}', 'Upstream README and license documents', [
        ['indent_style', 'space'],
        ['indent_size', '2'],
        ['max_line_length', '80'],
      ]),
      makeSection('*.{json,yml,yaml}', 'Upstream CI configs', [
        ['indent_style', 'space'],
        ['indent_size', '2'],
      ]),
      makeSection('Makefile', 'Upstream POSIX Makefile', [
        ['indent_style', 'tab'],
        ['indent_size', 'tab'],
        ['tab_width', '8'],
      ]),
      makeSection('win32/**', 'Upstream Win32 compatibility layer uses CRLF', [
        ['end_of_line', 'crlf'],
        ['indent_style', 'tab'],
        ['tab_width', '4'],
      ]),
      makeSection('tests/**', 'Upstream unit tests', [
        ['max_line_length', '100'],
        ['trim_trailing_whitespace', 'true'],
      ]),
      makeSection('include/**', 'Public C headers enforce strict 80-col width and UTF-8', [
        ['indent_style', 'tab'],
        ['tab_width', '8'],
        ['max_line_length', '80'],
        ['trim_trailing_whitespace', 'true'],
      ]),
      makeSection('contrib/**', 'Community contributions unset max_line_length', [
        ['max_line_length', 'unset'],
        ['trim_trailing_whitespace', 'unset'],
      ]),
      makeSection('cmake/**', 'CMake build modules use 2 spaces', [
        ['indent_style', 'space'],
        ['indent_size', '2'],
        ['max_line_length', '100'],
      ]),
      makeSection('*.cmake', 'CMakeLists fragments', [
        ['indent_style', 'space'],
        ['indent_size', '2'],
      ]),
    ].join('\n\n') + '\n',
  });

  return configs;
}

// ---------------------------------------------------------------------------
// 1,200 Realistic Monorepo File Paths Generator (Deterministic Mulberry32)
// ---------------------------------------------------------------------------

function buildPaths(rng) {
  const paths = [];
  const modsAM = ['alpha', 'billing', 'cache', 'codec', 'crypto', 'delta', 'engine', 'filter', 'graph', 'http', 'index', 'journal', 'kernel', 'ledger', 'metrics'];
  const modsNZ = ['network', 'oauth', 'parser', 'queue', 'router', 'sched', 'storage', 'telemetry', 'upload', 'vault', 'worker', 'xml', 'yaml', 'zlib'];
  const stems = ['service', 'handler', 'manager', 'codec', 'client', 'server', 'state', 'store', 'model', 'schema', 'util', 'helper', 'runner', 'worker', 'policy', 'registry'];
  const uiNames = ['Button', 'Dialog', 'Table', 'Drawer', 'Select', 'Tooltip', 'Card', 'Badge', 'Tabs', 'Popover', 'Chart', 'Modal'];
  const docTopics = ['getting-started', 'architecture', 'security', 'deployment', 'benchmarks', 'migration', 'protocol', 'internals'];

  // Curated coverage paths first (ensuring every single glob & edge case hits!)
  const curated = [
    'README.md',
    'CHANGELOG.md',
    'Makefile',
    'Dockerfile',
    'Cargo.toml',
    'package.blood',
    'rules.mk',
    '.github/workflows/ci.yml',
    'deploy/setup.ps1',
    'data/export.csv',
    'archive/release.tar.gz',
    'archive/snapshot.tar.zst',
    'archive/bundle.zip',
    'archive/raw.tar.bz2',
    'logs/ax-startup.log',
    'logs/a5-numeric.log',
    'db/1-bootstrap.sql',
    'db/9-constraints.sql',
    'db/12-final.sql',
    'db/13-overflow.sql',
    'calibration/-5-floor.txt',
    'calibration/0-center.txt',
    'calibration/10-ceil.txt',
    'calibration/-6-oob.txt',
    'calibration/11-oob.txt',
    'packages/web/src/components/Button.tsx',
    'packages/web/src/pages/dashboard/index.tsx',
    'packages/web/src/hooks/useAuth.ts',
    'packages/web/src/store/session.ts',
    'packages/web/src/alpha_mod/loader.ts',
    'packages/web/src/zeta_mod/router.ts',
    'packages/web/src/Button.spec.tsx',
    'packages/web/src/Button.test.ts',
    'packages/web/src/__snapshots__/Button.snap',
    'packages/web/src/types/env.d.ts',
    'packages/web/config/vite.mjs',
    'packages/web/config/9-ignored.mjs',
    'packages/web/legacy/app.js',
    'packages/web/legacy/index.html',
    'packages/web/legacy/polyfills/fetch.js',
    'packages/web/legacy/vendor/jquery.js',
    'packages/web/legacy/templates/invoice.html',
    'packages/web/legacy/5-report.sql',
    'packages/ui/src/primitives/Dialog.tsx',
    'packages/ui/src/primitives/Dialog.stories.tsx',
    'packages/ui/tokens/colors.json',
    'packages/ui/icons/arrow.svg',
    'packages/ui/abc-theme.cfg',
    'packages/ui/acd-theme.cfg',
    'packages/ui/e-theme.cfg',
    'packages/ui/Makefile',
    'crates/core/src/alpha_mod/ring.rs',
    'crates/core/src/zlib_mod/stream.rs',
    'crates/core/src/codec.blood',
    'crates/core/src/parser.blood',
    'crates/core/asm/memcpy.S',
    'crates/core/ffi/exports.h',
    'crates/core/benches/throughput.rs',
    'crates/core/testdata/sample.bin',
    'crates/net/src/http/h2.rs',
    'crates/net/src/tls/record.rs',
    'crates/net/src/quic/frame.rs',
    'crates/net/fixtures/http/get_200.raw',
    'crates/net/fixtures/smtp/ehlo.raw',
    'crates/net/proto/gateway.proto',
    'services/api/migrations/1-init.sql',
    'services/api/migrations/12-indexes.sql',
    'services/api/migrations/18-audit.sql',
    'services/api/handlers/alpha_api/users.go',
    'services/api/handlers/vault_api/keys.go',
    'services/api/openapi/spec.yaml',
    'services/api/Dockerfile',
    'services/api/Makefile',
    'services/worker/pipelines/ingest.py',
    'services/worker/helm/values.yaml',
    'services/worker/terraform/main.tf',
    'services/billing/exports/ledger.csv',
    'services/billing/exports/bank.tsv',
    'services/billing/reports/erp.txt',
    'services/billing/reports/be/mainframe.txt',
    'services/billing/tax/icms.json',
    'docs/guide/intro.md',
    'docs/rfcs/0001-blood-runtime.md',
    'docs/pt-br/guia.md',
    'docs/samples/hello.blood',
    'docs/samples/client.ts',
    'docs/diagrams/flow.mmd',
    'docs/manual.rst',
    'tools/gen_fixture.mjs',
    'tools/-3-offset.txt',
    'tools/ci/build.sh',
    'third_party/isolated/src/deflate.c',
    'third_party/isolated/include/zlib.h',
    'third_party/isolated/win32/compat.c',
    'third_party/isolated/contrib/extra.c',
    'third_party/isolated/cmake/FindZlib.cmake',
    'third_party/isolated/Makefile',
    'third_party/isolated/tests/smoke.c',
  ];
  for (const p of curated) {
    paths.push(p);
  }

  // Generate remaining paths deterministically up to 1,200 total
  while (paths.length < 1200) {
    const id = paths.length;
    const bucket = id % 12;
    const mAM = pick(rng, modsAM);
    const mNZ = pick(rng, modsNZ);
    const stem = pick(rng, stems);
    const ui = pick(rng, uiNames);
    const doc = pick(rng, docTopics);
    const num = 1 + (rng() % 24);
    const negNum = (rng() % 18) - 6; // -6..11

    if (bucket === 0) {
      const variants = [
        `src/platform/${mAM}/internal/${stem}_impl_${id}.rs`,
        `src/runtime/${mNZ}/modules/${stem}_core_${id}.blood`,
        `scripts/release/pipeline/deploy_${stem}_${id}.sh`,
        `config/environments/production/${mAM}_service_${id}.${pick(rng, ['json', 'yml', 'yaml', 'toml'])}`,
        `db/schema/migrations/${(rng() % 14) + 1}-${mAM}_table_${id}.sql`,
        `calibration/vectors/${negNum}-${stem}_offset_${id}.txt`,
        `tests/integration/end_to_end/${mAM}_suite_${id}.rs`,
        `fixtures/golden/snapshots/${mNZ}_payload_${id}.json`,
        `generated/protobuf/v2/${mAM}_messages_${id}.rs`,
      ];
      paths.push(pick(rng, variants));
    } else if (bucket === 1) {
      const variants = [
        `packages/web/src/components/features/${mAM}/${ui}Panel${id}.tsx`,
        `packages/web/src/pages/workspace/${mNZ}/${stem}_view_${id}.tsx`,
        `packages/web/src/hooks/domain/use${ui}Controller${id}.ts`,
        `packages/web/src/store/slices/${mAM}_reducer_${id}.ts`,
        `packages/web/src/${mAM}_mod/${stem}_controller_${id}.ts`,
        `packages/web/src/${mNZ}_mod/${stem}_controller_${id}.ts`,
        `packages/web/styles/components/${mAM}_theme_${id}.${pick(rng, ['css', 'scss'])}`,
        `packages/web/tests/unit/components/${ui}Card${id}.spec.tsx`,
        `packages/web/src/__snapshots__/components/${ui}Modal${id}.snap`,
        `packages/web/config/${mAM}_bundler_${id}.mjs`,
      ];
      paths.push(pick(rng, variants));
    } else if (bucket === 2) {
      const variants = [
        `packages/web/legacy/modules/compat/${mAM}_bridge_${id}.js`,
        `packages/web/legacy/views/enterprise/${stem}_page_${id}.html`,
        `packages/web/legacy/styles/overrides/${mNZ}_sheet_${id}.css`,
        `packages/web/legacy/polyfills/es5/${mAM}_shim_${id}.js`,
        `packages/web/legacy/vendor/thirdparty/${mNZ}_bundle_${id}.js`,
        `packages/web/legacy/templates/reports/${stem}_doc_${id}.xml`,
        `packages/web/legacy/tests/regression/${mAM}_case_${id}.js`,
        `packages/web/legacy/queries/${(rng() % 12) + 1}-${mAM}_report_${id}.sql`,
      ];
      paths.push(pick(rng, variants));
    } else if (bucket === 3) {
      const variants = [
        `packages/ui/src/primitives/accessible/${ui}Primitive${id}.tsx`,
        `packages/ui/src/primitives/stories/${ui}Showcase${id}.stories.tsx`,
        `packages/ui/src/layout/responsive/${ui}GridContainer${id}.tsx`,
        `packages/ui/src/charts/interactive/${ui}SeriesPlot${id}.ts`,
        `packages/ui/tokens/semantic/${mAM}_palette_${id}.json`,
        `packages/ui/icons/outline/24px/${mAM}_glyph_${id}.svg`,
        `packages/ui/themes/high_contrast/${mNZ}_vars_${id}.module.css`,
        `packages/ui/tests/a11y/keyboard/${ui}Focus${id}.test.tsx`,
        `packages/ui/docs/components/${ui}Guidelines${id}.mdx`,
        `packages/ui/presets/${pick(rng, ['abc', 'acd', 'e', 'xyz'])}_theme_${id}.cfg`,
      ];
      paths.push(pick(rng, variants));
    } else if (bucket === 4) {
      const variants = [
        `crates/core/src/${mAM}_mod/${stem}_engine_${id}.rs`,
        `crates/core/src/${mNZ}_mod/${stem}_engine_${id}.rs`,
        `crates/core/src/${mAM}_subsystem_${id}.blood`,
        `crates/core/src/${mNZ}_subsystem_${id}.blood`,
        `crates/core/benches/micro/${mAM}_throughput_${id}.rs`,
        `crates/core/examples/standalone/${mAM}_quickstart_${id}.rs`,
        `crates/core/tests/conformance/${mNZ}_property_${id}.rs`,
        `crates/core/ffi/include/${mAM}_c_abi_${id}.h`,
        `crates/core/asm/x86_64/${mAM}_avx2_kernel_${id}.S`,
        `crates/core/testdata/golden/${mAM}_corpus_${id}.txt`,
      ];
      paths.push(pick(rng, variants));
    } else if (bucket === 5) {
      const variants = [
        `crates/net/src/http/h2_framing/${stem}_codec_${id}.rs`,
        `crates/net/src/tls/handshake/${stem}_cipher_${id}.rs`,
        `crates/net/src/quic/transport/${stem}_stream_${id}.rs`,
        `crates/net/src/dns/resolver/${stem}_packet_${id}.rs`,
        `crates/net/proto/internal/v1/${mAM}_rpc_${id}.proto`,
        `crates/net/fixtures/http/rfc9110/req_${id}.raw`,
        `crates/net/fixtures/smtp/rfc5321/msg_${id}.raw`,
        `crates/net/tests/interoperability/wire_${mAM}_${id}.rs`,
        `crates/net/benches/zero_copy/wire_parse_${id}.rs`,
      ];
      paths.push(pick(rng, variants));
    } else if (bucket === 6) {
      const variants = [
        `services/api/handlers/${mAM}_api/${stem}_endpoint_${id}.go`,
        `services/api/handlers/${mNZ}_api/${stem}_endpoint_${id}.go`,
        `services/api/migrations/${num}-${mAM}_schema_${id}.sql`,
        `services/api/openapi/v3/schemas/${mAM}_contract_${id}.yaml`,
        `services/api/proto/gateway/v2/${mNZ}_service_${id}.proto`,
        `services/api/edge/filters/${mAM}_middleware_${id}.rs`,
        `services/api/tests/contract/http_${mAM}_${id}.go`,
        `services/api/scripts/ops/migrate_cluster_${id}.sh`,
      ];
      paths.push(pick(rng, variants));
    } else if (bucket === 7) {
      const variants = [
        `services/worker/pipelines/etl/${mAM}_stage_${id}.py`,
        `services/worker/jobs/scheduled/${mNZ}_cron_${id}.py`,
        `services/worker/helm/templates/deployments/${mAM}_${id}.yaml`,
        `services/worker/terraform/modules/aws/${mNZ}_${id}.tf`,
        `services/worker/tests/integration/test_${mAM}_${id}.py`,
        `services/worker/fixtures/replay/batch_events_${id}.json`,
        `services/worker/sql/checkpoints/state_${id}.sql`,
        `services/worker/scripts/entrypoint/run_task_${id}.sh`,
      ];
      paths.push(pick(rng, variants));
    } else if (bucket === 8) {
      const variants = [
        `services/billing/src/ledger/${mAM}_posting_${id}.rs`,
        `services/billing/src/settlement/${mNZ}_rules_${id}.blood`,
        `services/billing/exports/monthly_ledger_${id}.csv`,
        `services/billing/exports/reconciliation_bank_${id}.tsv`,
        `services/billing/invoices/templates/pdf_${id}.html`,
        `services/billing/tax/jurisdictions/rules_${id}.json`,
        `services/billing/webhooks/providers/stripe_${id}.rs`,
        `services/billing/reports/legacy_erp/batch_${id}.txt`,
        `services/billing/reports/be/mainframe_settle_${id}.txt`,
        `services/billing/tests/invariants/double_entry_${id}.rs`,
      ];
      paths.push(pick(rng, variants));
    } else if (bucket === 9) {
      const variants = [
        `docs/guides/platform/${doc}_overview_${id}.md`,
        `docs/rfcs/accepted/rfc_${id}_${mAM}_design.md`,
        `docs/pt-br/tutoriais/${doc}_pratico_${id}.md`,
        `docs/api/reference/v2/${mAM}_endpoints_${id}.mdx`,
        `docs/diagrams/architecture/${mNZ}_sequence_${id}.mmd`,
        `docs/samples/${mAM}_example_${id}.rs`,
        `docs/samples/${mNZ}_example_${id}.blood`,
        `docs/samples/${mAM}_snippet_${id}.ts`,
        `docs/manual/sections/${doc}_chapter_${id}.rst`,
        `docs/changelogs/releases/v${num}_notes_${id}.md`,
      ];
      paths.push(pick(rng, variants));
    } else if (bucket === 10) {
      const variants = [
        `tools/scripts/automation/${mAM}_runner_${id}.mjs`,
        `tools/scripts/maintenance/${mNZ}_audit_${id}.py`,
        `tools/ci/pipelines/verify_${mAM}_${id}.sh`,
        `tools/bench/native/timing_harness_${id}.c`,
        `tools/fuzz/dictionaries/tokens_${id}.txt`,
        `tools/${negNum}-calibration_vector_${id}.txt`,
        `tools/tests/selfcheck/verify_cli_${id}.ts`,
        `tools/config/linters/${mAM}_rules_${id}.toml`,
      ];
      paths.push(pick(rng, variants));
    } else {
      const variants = [
        `third_party/isolated/src/codec/${mAM}_impl_${id}.c`,
        `third_party/isolated/include/public/${mAM}_api_${id}.h`,
        `third_party/isolated/bindings/cpp/${mNZ}_wrap_${id}.cpp`,
        `third_party/isolated/rust/sys/${mAM}_ffi_${id}.rs`,
        `third_party/isolated/python/ext/${mNZ}_mod_${id}.py`,
        `third_party/isolated/win32/compat/${mAM}_nt_${id}.c`,
        `third_party/isolated/tests/unit/test_case_${id}.c`,
        `third_party/isolated/contrib/extras/${mNZ}_util_${id}.c`,
        `third_party/isolated/cmake/modules/Find${ui}${id}.cmake`,
        `third_party/isolated/docs/upstream/${doc}_${id}.md`,
      ];
      paths.push(pick(rng, variants));
    }
  }

  return paths;
}

// ---------------------------------------------------------------------------
// Independent JavaScript EditorConfig Oracle (Parser + Glob + Cascade + Fallback)
// ---------------------------------------------------------------------------

function parseEditorConfigOracle(text) {
  let isRoot = false;
  const sections = [];
  let curSection = null;
  const rawLines = text.split(/\r?\n/);

  for (let i = 0; i < rawLines.length; i++) {
    let line = rawLines[i];
    if (i === 0 && line.startsWith('\uFEFF')) {
      line = line.slice(1);
    }
    line = line.trimStart();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    if (line.startsWith('[')) {
      const lastClose = line.lastIndexOf(']');
      if (lastClose > 0) {
        const after = line.slice(lastClose + 1).trimStart();
        if (after.startsWith('#') || after.startsWith(';')) {
          line = line.slice(0, lastClose + 1);
        }
      }
      line = line.trimEnd();
      if (line.endsWith(']') && line.length > 2) {
        curSection = { pattern: line.slice(1, -1), pairs: [] };
        sections.push(curSection);
        continue;
      }
    }
    line = line.trimEnd();
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim();
    if (!key || !val) continue;
    if (!curSection) {
      if (key.toLowerCase() === 'root') {
        const lv = val.toLowerCase();
        if (lv === 'true') isRoot = true;
        else if (lv === 'false') isRoot = false;
      }
    } else {
      curSection.pairs.push([key.toLowerCase(), val]);
    }
  }

  return { isRoot, sections };
}

function ecGlobToRegex(pattern) {
  // Exact EditorConfig glob -> JS RegExp compiler (independent of Blood's matcher!)
  const hasSlash = pattern.includes('/');
  let pat = hasSlash ? pattern.replace(/^\/+/, '') : pattern;

  function compile(s, start, end) {
    let re = '';
    let i = start;
    while (i < end) {
      const c = s[i];
      if (c === '\\' && i + 1 < end) {
        re += escapeRe(s[i + 1]);
        i += 2;
      } else if (c === '*') {
        if (i + 1 < end && s[i + 1] === '*') {
          let j = i + 2;
          while (j < end && s[j] === '*') j++;
          const atPatStart = i === start || s[i - 1] === '/' || s[i - 1] === '{' || s[i - 1] === ',';
          if (atPatStart && j < end && s[j] === '/') {
            while (j < end && s[j] === '/') j++;
            re += '(?:.*\\/)?';
            i = j;
          } else {
            re += '.*';
            i = j;
          }
        } else {
          re += '[^/]*';
          i += 1;
        }
      } else if (c === '?') {
        re += '[^/]';
        i += 1;
      } else if (c === '[') {
        // Find matching ] before /
        let close = -1;
        let k = i + 1;
        if (k < end && s[k] === '!') k++;
        if (k < end && s[k] === ']') k++;
        while (k < end) {
          if (s[k] === '/') break;
          if (s[k] === '\\') { k += 2; continue; }
          if (s[k] === ']') { close = k; break; }
          k++;
        }
        if (close === -1) {
          re += '\\[';
          i += 1;
        } else {
          let body = s.slice(i + 1, close);
          let inv = false;
          if (body.startsWith('!')) { inv = true; body = body.slice(1); }
          if (inv) {
            re += `(?!/)[^${body}]`;
          } else {
            re += `(?!/)([${body}])`;
          }
          i = close + 1;
        }
      } else if (c === '{') {
        // Check numeric range {num1..num2}
        const slice = s.slice(i, end);
        const nr = /^\{(-?\d+)\.\.(-?\d+)\}/.exec(slice);
        if (nr) {
          const a = parseInt(nr[1], 10);
          const b = parseInt(nr[2], 10);
          const lo = Math.min(a, b);
          const hi = Math.max(a, b);
          const alts = [];
          for (let v = lo; v <= hi; v++) {
            alts.push(escapeRe(String(v)));
          }
          re += `(?:${alts.join('|')})`;
          i += nr[0].length;
        } else {
          // Find matching } with top-level comma
          let depth = 1;
          let k = i + 1;
          let hasComma = false;
          let close = -1;
          while (k < end) {
            if (s[k] === '\\') { k += 2; continue; }
            if (s[k] === '{') depth++;
            else if (s[k] === '}') {
              depth--;
              if (depth === 0) { close = k; break; }
            } else if (s[k] === ',' && depth === 1) {
              hasComma = true;
            }
            k++;
          }
          if (close !== -1 && hasComma) {
            const branches = [];
            let bs = i + 1;
            let d = 0;
            for (let m = i + 1; m <= close; m++) {
              if (m === close) {
                branches.push(compile(s, bs, m));
              } else if (s[m] === '\\') {
                m++;
              } else if (s[m] === '{') {
                d++;
              } else if (s[m] === '}') {
                d--;
              } else if (s[m] === ',' && d === 0) {
                branches.push(compile(s, bs, m));
                bs = m + 1;
              }
            }
            re += `(?:${branches.join('|')})`;
            i = close + 1;
          } else {
            re += '\\{';
            i += 1;
          }
        }
      } else {
        re += escapeRe(c);
        i += 1;
      }
    }
    return re;
  }

  function escapeRe(ch) {
    return ch.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  }

  const body = compile(pat, 0, pat.length);
  const full = hasSlash ? `^${body}$` : `^(?:.*\\/)?${body}$`;
  return new RegExp(full, 'u');
}

function oracleComputeChecksum(configs, paths) {
  const parsed = configs.map((c) => {
    const doc = parseEditorConfigOracle(c.text);
    return {
      dir: c.dir,
      depth: c.dir === '' ? 0 : c.dir.split('/').length,
      isRoot: doc.isRoot,
      sections: doc.sections.map((s) => ({
        pattern: s.pattern,
        re: ecGlobToRegex(s.pattern),
        pairs: s.pairs,
      })),
    };
  });

  const totalSections = parsed.reduce((acc, c) => acc + c.sections.length, 0);
  let h = FNV_OFFSET;

  for (const path of paths) {
    // Collect applicable layers sorted by ascending depth, truncated at deepest isRoot
    const matched = [];
    for (let i = 0; i < parsed.length; i++) {
      const cfg = parsed[i];
      if (cfg.dir === '' || path.startsWith(cfg.dir + '/')) {
        matched.push(cfg);
      }
    }
    matched.sort((a, b) => a.depth - b.depth);
    let startIdx = 0;
    for (let i = matched.length - 1; i >= 0; i--) {
      if (matched[i].isRoot) {
        startIdx = i;
        break;
      }
    }

    const raw = new Map();
    for (let i = startIdx; i < matched.length; i++) {
      const cfg = matched[i];
      const relPath = cfg.dir === '' ? path : path.slice(cfg.dir.length + 1);
      for (const sec of cfg.sections) {
        if (sec.re.test(relPath)) {
          for (const [k, v] of sec.pairs) {
            raw.set(k, v);
          }
        }
      }
    }

    // Apply official EditorConfig / ec4rs fallbacks
    const getLower = (k) => (raw.has(k) ? raw.get(k).toLowerCase() : null);
    let istyle = getLower('indent_style');
    let isize = getLower('indent_size');
    let twidth = getLower('tab_width');

    if (istyle === 'tab' && isize === null) {
      isize = 'tab';
    }
    if (isize === 'tab') {
      if (twidth !== null && /^\d+$/.test(twidth)) {
        isize = twidth;
      }
    } else if (isize !== null && /^\d+$/.test(isize)) {
      if (twidth === null) {
        twidth = isize;
      }
    }

    // Encode all 8 resolved standard properties identically to Blood & Rust
    const cIndentStyle = istyle === 'tab' ? 1n : istyle === 'space' ? 2n : 0n;
    const cIndentSize =
      isize === 'tab' ? 1n : isize !== null && /^\d+$/.test(isize) ? 2n + BigInt(parseInt(isize, 10)) : 0n;
    const cTabWidth =
      twidth !== null && /^\d+$/.test(twidth) ? 1n + BigInt(parseInt(twidth, 10)) : 0n;

    const eol = getLower('end_of_line');
    const cEol = eol === 'lf' ? 1n : eol === 'cr' ? 2n : eol === 'crlf' ? 3n : 0n;

    const cs = getLower('charset');
    const cCharset =
      cs === 'latin1' ? 1n :
      cs === 'utf-8' ? 2n :
      cs === 'utf-8-bom' ? 3n :
      cs === 'utf-16be' ? 4n :
      cs === 'utf-16le' ? 5n : 0n;

    const tws = getLower('trim_trailing_whitespace');
    const cTrim = tws === 'false' ? 1n : tws === 'true' ? 2n : 0n;

    const ifn = getLower('insert_final_newline');
    const cFinalNl = ifn === 'false' ? 1n : ifn === 'true' ? 2n : 0n;

    const mll = getLower('max_line_length');
    const cMaxLine =
      mll === 'off' ? 1n : mll !== null && /^\d+$/.test(mll) ? 2n + BigInt(parseInt(mll, 10)) : 0n;

    h = mix(h, cIndentStyle);
    h = mix(h, cIndentSize);
    h = mix(h, cTabWidth);
    h = mix(h, cEol);
    h = mix(h, cCharset);
    h = mix(h, cTrim);
    h = mix(h, cFinalNl);
    h = mix(h, cMaxLine);
  }

  h = mix(h, BigInt(parsed.length));
  h = mix(h, BigInt(totalSections));
  h = mix(h, BigInt(paths.length));
  if (h === REJECTED) h ^= 1n;
  return { checksum: h, totalSections };
}

// ---------------------------------------------------------------------------
// Wire Encoder & Main
// ---------------------------------------------------------------------------

function encodeFixture(configs, paths) {
  const chunks = [];
  const pushU32 = (v) => {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32LE(v >>> 0, 0);
    chunks.push(b);
  };
  const pushBytes = (s) => {
    const buf = Buffer.from(s, 'utf8');
    pushU32(buf.length);
    chunks.push(buf);
  };

  pushU32(configs.length);
  for (const c of configs) {
    pushBytes(c.dir);
    pushBytes(c.text);
  }
  pushU32(paths.length);
  for (const p of paths) {
    pushBytes(p);
  }
  return Buffer.concat(chunks);
}

const rng = makeRng(0x2140_ec45);
const configs = buildConfigs();
const paths = buildPaths(rng);
const buf = encodeFixture(configs, paths);
writeFileSync(OUT_PATH, buf);

const sha256 = createHash('sha256').update(buf).digest('hex');
const { checksum, totalSections } = oracleComputeChecksum(configs, paths);

console.log(`Wrote ${OUT_PATH}`);
console.log(`  size_bytes:     ${buf.length} (${(buf.length / 1024).toFixed(2)} KiB)`);
console.log(`  configs:        ${configs.length}`);
console.log(`  total_sections: ${totalSections}`);
console.log(`  paths:          ${paths.length}`);
console.log(`  sha256:         ${sha256}`);
console.log(`  oracle_fnv1a:   0x${checksum.toString(16).padStart(16, '0')} (${checksum.toString(10)})`);
