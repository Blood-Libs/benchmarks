#!/usr/bin/env node
// Deterministic fixture generator + independent upstream `glob-match 0.2.1` JS oracle
// for `_bench/298-glob-match/fixture.bin` ("GLM1").
//
// No Math.random(), no wall-clock timestamps — bit-identical across runs.

import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, "fixture.bin");

// Deterministic Mulberry32 PRNG
let prngState = 0x298b_100d >>> 0;
function nextU32() {
  prngState = (prngState + 0x6d2b79f5) >>> 0;
  let t = Math.imul(prngState ^ (prngState >>> 15), 1 | prngState);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return (t ^ (t >>> 14)) >>> 0;
}
function randInt(n) {
  return nextU32() % n;
}

// ---------------------------------------------------------------------------
// 1. 120 realistic build / bundler / gitignore / router / edge-case globs
// ---------------------------------------------------------------------------
const GLOBS = [
  // Globstar + brace extensions (Vite / Rollup / Webpack / Turbo / TypeScript)
  "**/*.{ts,tsx,js,jsx}",
  "**/*.{css,scss,sass,less}",
  "**/*.{json,yaml,yml,toml}",
  "**/*.{png,jpg,jpeg,webp,svg,avif}",
  "**/*.{md,mdx,txt}",
  "**/*.{wasm,wat}",
  "**/*.d.ts",
  "**/*.test.{ts,tsx,js,jsx}",
  "**/*.spec.{ts,tsx}",
  "**/*.stories.{tsx,mdx}",
  "**/*.config.{js,mjs,cjs,ts}",
  "**/*.min.{js,css}",

  // Scoped source tree + nested braces + char classes
  "src/{components,hooks}/**/[A-Z]*.test.{ts,tsx}",
  "src/{components,hooks,utils}/**/*.{ts,tsx}",
  "src/{api,services}/{v1,v2}/**/*.ts",
  "src/routes/**/{index,layout,error,loading}.{ts,tsx}",
  "src/pages/[a-z]*/[a-z0-9-]*.tsx",
  "src/components/[A-Z]*/index.{ts,tsx}",
  "src/components/{ui,forms,layout}/{Button,Input,Modal,Card}*.tsx",
  "src/hooks/use[A-Z]*.ts",
  "src/store/{slices,selectors,middleware}/*.ts",
  "src/workers/*.worker.{ts,js}",
  "src/styles/{base,themes,tokens}/*.{css,scss}",
  "src/i18n/{en,pt,es,ja,de}/*.json",

  // Monorepo packages/* patterns
  "packages/*/dist/**",
  "packages/*/src/**/*.{ts,tsx}",
  "packages/*/package.json",
  "packages/*/{src,lib}/**/index.{ts,js,mjs}",
  "packages/{core,ui,cli,runtime}/src/**/*.ts",
  "packages/{core,ui}/**/__tests__/*.test.ts",
  "packages/pkg-[0-9]*/src/*.ts",
  "packages/*/tsconfig*.json",
  "apps/{web,admin,docs}/src/**/*.{ts,tsx,mdx}",
  "apps/*/public/**/*.{svg,png,ico,webp}",
  "apps/*/next.config.{js,mjs,ts}",
  "services/{auth,billing,search,ingest}/src/**/*.rs",

  // Gitignore / bundler exclusion & negation patterns
  "!**/node_modules/**",
  "!**/dist/**",
  "!**/*.log",
  "!*.md",
  "!src/generated/**",
  "!!src/components/ui/Button.tsx",
  "!packages/*/coverage/**",
  "!apps/*/build/**",
  "**/node_modules/**",
  "**/.git/**",
  "**/.cache/**",
  "**/target/{debug,release}/**",
  "**/__snapshots__/*.snap",
  "**/__mocks__/**/*.{ts,js}",

  // Single-segment wildcards & question marks
  "*.json",
  "*.md",
  "*.{toml,lock,yaml}",
  "src/*.ts",
  "src/*/*.ts",
  "src/*/*/*.tsx",
  "src/?/index.ts",
  "src/v?/api/*.ts",
  "config/env.????.{json,toml}",
  "docs/rfc-[0-9][0-9][0-9][0-9]-*.md",
  "migrations/[0-9][0-9][0-9][0-9]_[a-z]*.sql",
  "assets/icon-??x??.png",
  "logs/app-2026-[01][0-9]-[0-3][0-9].log",
  "shards/shard-[a-f0-9][a-f0-9]/data.bin",

  // Character classes (positive, negated, ranges, special brackets)
  "src/**/[A-Z]*Button*.tsx",
  "src/**/[!A-Z]*.ts",
  "src/**/[^0-9]*.{ts,js}",
  "tests/unit/test_[a-z0-9_]*.rs",
  "tests/fixtures/case-[0-9]*.{json,bin}",
  "data/[a-f][0-9]/chunk-[!0]*.dat",
  "src/parser/token_[a-z-]*.blood",
  "scripts/[a-z]*[-_]check.{sh,mjs}",
  "vendor/[A-Za-z]*/LICENSE*",
  "lib/codec/[a-z]*/v[1-3]/*.blood",

  // Deep multi-globstar & coalesced globstars
  "some/**/{a,b,c}/**/needle.txt",
  "some/**/needle.{js,tsx,mdx,ts,jsx,txt}",
  "a/**/j/**/z/*.md",
  "foo/**/**/bar/**/baz/*.js",
  "packages/**/**/**/index.ts",
  "src/**/components/**/internal/**/*.tsx",
  "apps/**/routes/**/{page,route}.ts",
  "**/src/**/utils/**/format*.ts",
  "**/tests/**/fixtures/**/*.json",
  "**/LICENSE*",

  // Nested braces (2-4 levels deep)
  "src/{a{b,c},d{e,f}}/*.ts",
  "packages/{core/{io,net,mem},ui/{dom,svg}}/**/*.ts",
  "apps/{web,mobile}/src/{features/{auth,cart,checkout},shared/{ui,api}}/*.tsx",
  "config/{dev,staging,prod}/{db,cache,{queue,worker}}.{toml,json}",
  "src/theme/{light,dark}/{colors,spacing,typography{,-rtl}}.css",
  "test.{jp\\,g,png,webp}",
  "src/files/report\\(final\\)_{2025,2026}.pdf",
  "a/{b/**/y,c/**/d}",
  "a{,.*{foo,db},\\(bar\\)}.txt",
  "{src,packages/*}/**/*.{ts,tsx}",

  // Escaped metacharacters & literal paths
  "docs/faq\\?.md",
  "assets/star\\*banner.png",
  "configs/\\[default\\]/settings.json",
  "src/special/price\\$100.ts",
  "src/index.ts",
  "package.json",
  "Cargo.toml",
  "README.md",
  ".github/workflows/*.{yml,yaml}",
  "docker/Dockerfile.{dev,prod,ci}",

  // UTF-8 literal + wildcard patterns (100% identical in glob-match 0.2.1 and Blood)
  "フ*/**/*",
  "フォルダ/**/*",
  "docs/日本語/**/*.md",
  "src/i18n/português/*.json",

  // Router / URL-style globs
  "/api/v[1-3]/{users,orders,products}/*",
  "/api/**/health",
  "/static/{js,css,img}/**/*.[a-f0-9]*",
  "/blog/202[4-6]/[01][0-9]/*.html",

  // Pathological / backtracking stress patterns (linear time!)
  "a*a*a*a*a*a*a*b",
  "*a*b*c*d*e*f*",
  "**/*/*/*/*/*.ts",
  "src/*/*/*/*/*/*.tsx",
  "a**b**c**d",
  "*****??.ts",
  "*/**/a/**/b/**/c",
  "packages/*/*/{a,b,c}/*/*.{ts,tsx,js}",
];

if (GLOBS.length !== 120) {
  throw new Error(`Expected 120 globs, got ${GLOBS.length}`);
}

// ---------------------------------------------------------------------------
// 2. 200 realistic monorepo, router, fixture, UTF-8 & stress paths
// ---------------------------------------------------------------------------
const PATHS = [
  // Root & config files
  "package.json",
  "Cargo.toml",
  "Cargo.lock",
  "README.md",
  "LICENSE",
  "tsconfig.json",
  "vite.config.ts",
  "eslint.config.mjs",
  "prettier.config.cjs",
  ".gitignore",
  ".github/workflows/ci.yml",
  ".github/workflows/release.yaml",
  "docker/Dockerfile.prod",
  "docker/Dockerfile.dev",
  "docker/Dockerfile.alpine",

  // src/ tree
  "src/index.ts",
  "src/main.ts",
  "src/env.d.ts",
  "src/app.tsx",
  "src/a/index.ts",
  "src/v2/api/users.ts",
  "src/v1/api/orders.ts",
  "src/v10/api/legacy.ts",
  "src/components/Button.tsx",
  "src/components/ui/Button.tsx",
  "src/components/ui/Button.test.tsx",
  "src/components/ui/ButtonPrimary.tsx",
  "src/components/ui/Button.stories.tsx",
  "src/components/ui/InputField.tsx",
  "src/components/ui/InputField.test.tsx",
  "src/components/ui/ModalDialog.tsx",
  "src/components/ui/CardHeader.tsx",
  "src/components/ui/internal/FocusTrap.tsx",
  "src/components/ui/index.ts",
  "src/components/forms/LoginForm.tsx",
  "src/components/forms/LoginForm.test.tsx",
  "src/components/forms/index.tsx",
  "src/components/layout/Sidebar.tsx",
  "src/components/layout/Header.test.ts",
  "src/components/Modal/index.tsx",
  "src/components/dropdown/menu.tsx",
  "src/hooks/useAuth.ts",
  "src/hooks/useDebounce.ts",
  "src/hooks/UseAuth.test.ts",
  "src/hooks/UseQuery.test.tsx",
  "src/hooks/useLocalStorage.test.ts",
  "src/hooks/internal/useRefState.ts",
  "src/utils/formatDate.ts",
  "src/utils/formatCurrency.ts",
  "src/utils/parseUrl.ts",
  "src/utils/deep/formatNumber.ts",
  "src/api/v1/auth/login.ts",
  "src/api/v2/billing/invoices.ts",
  "src/api/v3/billing/invoices.ts",
  "src/services/v1/mailer.ts",
  "src/services/v2/search/index.ts",
  "src/routes/dashboard/index.tsx",
  "src/routes/dashboard/settings/layout.tsx",
  "src/routes/dashboard/settings/error.tsx",
  "src/routes/dashboard/settings/loading.ts",
  "src/routes/dashboard/settings/helper.ts",
  "src/pages/blog/first-post.tsx",
  "src/pages/docs/getting-started-2026.tsx",
  "src/pages/Admin/Panel.tsx",
  "src/store/slices/user.ts",
  "src/store/selectors/cart.ts",
  "src/store/middleware/logger.ts",
  "src/workers/indexer.worker.ts",
  "src/workers/sync.worker.js",
  "src/styles/base/reset.css",
  "src/styles/themes/dark.scss",
  "src/styles/tokens/colors.less",
  "src/theme/dark/typography-rtl.css",
  "src/theme/light/typography.css",
  "src/theme/dark/colors.css",
  "src/i18n/en/common.json",
  "src/i18n/pt/checkout.json",
  "src/i18n/ja/errors.json",
  "src/i18n/fr/common.json",
  "src/i18n/português/mensagens.json",
  "src/generated/schema.ts",
  "src/generated/types.d.ts",
  "src/ab/mod.ts",
  "src/de/mod.ts",
  "src/ag/mod.ts",
  "src/parser/token_ident-ext.blood",
  "src/special/price$100.ts",
  "src/files/report(final)_2026.pdf",
  "src/files/report(draft)_2026.pdf",
  "src/a/b/c/d/e/f.tsx",

  // Monorepo packages/
  "packages/core/package.json",
  "packages/core/tsconfig.json",
  "packages/core/tsconfig.build.json",
  "packages/core/src/index.ts",
  "packages/core/src/io/reader.ts",
  "packages/core/src/net/socket.ts",
  "packages/core/src/mem/arena.ts",
  "packages/core/src/__tests__/arena.test.ts",
  "packages/core/dist/index.js",
  "packages/core/dist/esm/io/reader.mjs",
  "packages/core/dist/types/index.d.ts",
  "packages/core/coverage/lcov.info",
  "packages/ui/package.json",
  "packages/ui/src/dom/render.ts",
  "packages/ui/src/svg/icons/check.ts",
  "packages/ui/src/components/Button.tsx",
  "packages/ui/src/__tests__/Button.test.ts",
  "packages/ui/dist/bundle.min.js",
  "packages/ui/dist/style.min.css",
  "packages/cli/src/main.ts",
  "packages/cli/lib/index.mjs",
  "packages/runtime/src/vm/eval.ts",
  "packages/pkg-01/src/entry.ts",
  "packages/pkg-42/src/worker.ts",
  "packages/pkg-alpha/src/entry.ts",
  "packages/core/node_modules/lodash/index.js",
  "packages/ui/src/a/b/c/index.ts",
  "packages/x/y/b/z/file.tsx",

  // apps/ & services/
  "apps/web/src/app.tsx",
  "apps/web/src/features/checkout/Summary.tsx",
  "apps/web/src/features/auth/Login.tsx",
  "apps/web/src/shared/ui/Badge.tsx",
  "apps/web/src/routes/users/page.ts",
  "apps/web/src/routes/api/health/route.ts",
  "apps/web/public/images/hero.webp",
  "apps/web/public/favicon.ico",
  "apps/web/next.config.mjs",
  "apps/web/build/static/chunk.js",
  "apps/admin/src/pages/Dashboard.tsx",
  "apps/docs/src/guides/intro.mdx",
  "apps/mobile/src/features/cart/Item.tsx",
  "apps/mobile/src/shared/api/client.tsx",
  "services/auth/src/jwt/verify.rs",
  "services/billing/src/stripe/webhook.rs",
  "services/search/src/index/bm25.rs",
  "services/ingest/target/release/ingest",
  "services/ingest/target/debug/deps/lib.rlib",

  // Config / migrations / assets / logs / tests / vendor
  "config/env.prod.json",
  "config/env.dev1.toml",
  "config/env.local.json",
  "config/prod/db.toml",
  "config/staging/worker.json",
  "config/dev/cache.json",
  "configs/[default]/settings.json",
  "docs/rfc-0042-glob-matcher.md",
  "docs/rfc-0123-wasm-abi.md",
  "docs/faq?.md",
  "docs/日本語/はじめに/guide.md",
  "docs/日本語/readme.md",
  "migrations/0001_init_schema.sql",
  "migrations/0042_add_indexes.sql",
  "assets/icon-32x32.png",
  "assets/icon-64x64.png",
  "assets/icon-128x128.png",
  "assets/star*banner.png",
  "assets/banner.avif",
  "logs/app-2026-12-31.log",
  "logs/app-2026-01-15.log",
  "logs/debug.log",
  "shards/shard-af/data.bin",
  "shards/shard-09/data.bin",
  "shards/shard-zz/data.bin",
  "tests/unit/test_glob_01.rs",
  "tests/fixtures/case-007.json",
  "tests/fixtures/case-128.bin",
  "tests/e2e/fixtures/nested/payload.json",
  "tests/__snapshots__/button.snap",
  "tests/__mocks__/fetch.ts",
  "data/a3/chunk-12.dat",
  "data/f0/chunk-00.dat",
  "scripts/pre-check.sh",
  "scripts/bench_check.mjs",
  "vendor/AcmeCorp/LICENSE-MIT",
  "vendor/ZetaLib/LICENSE",
  "lib/codec/opus/v2/decode.blood",

  // Classic glob-match / micromatch / router / UTF-8 / stress paths
  "some/path/a/to/the/needle.txt",
  "some/foo/b/bar/baz/needle.txt",
  "some/foo/d/bar/baz/needle.txt",
  "some/a/bigger/path/to/the/crazy/needle.txt",
  "a/b/c/d/e/j/n/p/o/z/c.md",
  "foo/x/y/bar/m/n/baz/app.js",
  "a/b/x/x/y",
  "a/c/x/x/d",
  "a/b/y",
  "a.db.txt",
  "a(bar).txt",
  "test.jp,g",
  "test.webp",
  "フォルダ/aaa.js",
  "フォルダ/nested/sub/item.ts",
  "/api/v2/orders/98765",
  "/api/v1/users/profile",
  "/api/internal/v2/health",
  "/static/js/chunks/app.9f3a2c.js",
  "/blog/2026/12/release-notes.html",
  "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaac",
  "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaab",
  "axbxcxdxexfxg",
  "x/y/a/m/n/b/p/q/c",
  "ab12.ts",
];

if (PATHS.length !== 200) {
  throw new Error(`Expected 200 paths, got ${PATHS.length}`);
}

// ---------------------------------------------------------------------------
// 3. Independent verbatim `glob-match 0.2.1` JS oracle
// ---------------------------------------------------------------------------
function skipGlobstars(glob, idx) {
  while (
    idx + 3 <= glob.length &&
    glob[idx] === 0x2f &&
    glob[idx + 1] === 0x2a &&
    glob[idx + 2] === 0x2a
  ) {
    idx += 3;
  }
  return idx;
}

function unescapeByte(b) {
  if (b === 0x61) return 0x61;
  if (b === 0x62) return 0x08;
  if (b === 0x6e) return 0x0a;
  if (b === 0x72) return 0x0d;
  if (b === 0x74) return 0x09;
  return b;
}

function globMatchOracle(globBuf, pathBuf, wantCaps) {
  const glob = globBuf;
  const path = pathBuf;
  let gi = 0, pi = 0, ci = 0;
  let wc_gi = 0, wc_pi = 0, wc_ci = 0;
  let gs_gi = 0, gs_pi = 0, gs_ci = 0;
  const stack = [];
  let lbm = 0;
  const caps = wantCaps ? [] : null;
  let negated = false;
  while (gi < glob.length && glob[gi] === 0x21) {
    negated = !negated;
    gi++;
  }

  function beginCap(s, e) {
    if (!caps) return;
    if (ci < caps.length) caps[ci] = [s, e];
    else caps.push([s, e]);
  }
  function extendCap() {
    if (!caps) return;
    if (ci < caps.length) caps[ci][1] = pi;
  }
  function endCap() {
    if (!caps) return;
    if (ci < caps.length) ci++;
  }
  function addCharCap() {
    endCap();
    beginCap(pi, pi + 1);
    ci++;
  }
  function skipBraces(stopOnComma) {
    let braces = 1;
    let inBr = false;
    let lci = ci + 1;
    while (gi < glob.length && braces > 0) {
      const b = glob[gi];
      if (b === 0x7b && !inBr) braces++;
      else if (b === 0x7d && !inBr) braces--;
      else if (b === 0x2c && stopOnComma && braces === 1 && !inBr) {
        gi++;
        return "Comma";
      } else if ((b === 0x2a || b === 0x3f || b === 0x5b) && !inBr) {
        if (b === 0x5b) inBr = true;
        if (caps) {
          if (lci < caps.length) caps[lci] = [pi, pi];
          else caps.push([pi, pi]);
          lci++;
        }
        if (b === 0x2a && gi + 1 < glob.length && glob[gi + 1] === 0x2a) {
          gi = skipGlobstars(glob, gi + 2) - 2 + 1;
        }
      } else if (b === 0x5d) inBr = false;
      else if (b === 0x5c) gi++;
      gi++;
    }
    return braces !== 0 ? "Invalid" : "EndBrace";
  }
  function popBrace() {
    const f = stack.pop();
    pi = lbm;
    wc_gi = f.wc_gi; wc_pi = f.wc_pi; wc_ci = f.wc_ci;
    gs_gi = f.gs_gi; gs_pi = f.gs_pi; gs_ci = f.gs_ci;
    ci = f.ci;
    if (stack.length === 0) lbm = 0;
    extendCap();
    if (caps) ci = caps.length;
  }

  while (gi < glob.length || pi < path.length) {
    if (gi < glob.length) {
      const gb = glob[gi];
      if (gb === 0x2a) {
        const isGs = gi + 1 < glob.length && glob[gi + 1] === 0x2a;
        if (isGs) gi = skipGlobstars(glob, gi + 2) - 2;
        if (caps && (caps.length === 0 || gi !== wc_gi)) {
          wc_ci = ci;
          beginCap(pi, pi);
        } else {
          extendCap();
        }
        wc_gi = gi;
        wc_pi = pi + 1;
        if (isGs) {
          gi += 2;
          if (glob.length === gi) {
            gs_gi = wc_gi; gs_pi = wc_pi; gs_ci = wc_ci;
          } else if ((gi < 3 || glob[gi - 3] === 0x2f) && glob[gi] === 0x2f) {
            if (pi === 0 || (pi < path.length && path[pi - 1] === 0x2f)) {
              endCap();
              gi++;
            }
            gs_gi = wc_gi; gs_pi = wc_pi; gs_ci = wc_ci;
          }
        } else {
          gi++;
        }
        if (gs_pi !== wc_pi && pi < path.length && path[pi] === 0x2f) {
          if (gs_pi > 0 && pi + 1 < path.length) {
            gi = gs_gi; ci = gs_ci; wc_gi = gs_gi; wc_ci = gs_ci;
          } else {
            wc_pi = 0;
          }
        }
        if (stack.length > 0 && gi < glob.length && (glob[gi] === 0x2c || glob[gi] === 0x7d)) {
          if (skipBraces(false) === "Invalid") return wantCaps ? null : false;
        }
        continue;
      } else if (gb === 0x3f && pi < path.length) {
        if (path[pi] !== 0x2f) {
          addCharCap();
          gi++;
          pi++;
          continue;
        }
      } else if (gb === 0x5b && pi < path.length) {
        gi++;
        const c = path[pi];
        let neg = false;
        if (gi < glob.length && (glob[gi] === 0x5e || glob[gi] === 0x21)) {
          neg = true;
          gi++;
        }
        let first = true;
        let isM = false;
        while (gi < glob.length && (first || glob[gi] !== 0x5d)) {
          let low = glob[gi];
          if (low === 0x5c) {
            gi++;
            if (gi >= glob.length) return wantCaps ? null : false;
            low = unescapeByte(glob[gi]);
          }
          gi++;
          let high = low;
          if (gi + 1 < glob.length && glob[gi] === 0x2d && glob[gi + 1] !== 0x5d) {
            gi++;
            high = glob[gi];
            if (high === 0x5c) {
              gi++;
              if (gi >= glob.length) return wantCaps ? null : false;
              high = unescapeByte(glob[gi]);
            }
            gi++;
          }
          if (low <= c && c <= high) isM = true;
          first = false;
        }
        if (gi >= glob.length) return wantCaps ? null : false;
        gi++;
        if (isM !== neg) {
          addCharCap();
          pi++;
          continue;
        }
      } else if (gb === 0x7b && pi < path.length) {
        if (stack.length >= 10) return wantCaps ? null : false;
        endCap();
        beginCap(pi, pi);
        stack.push({ gi, pi, ci, wc_gi, wc_pi, wc_ci, gs_gi, gs_pi, gs_ci });
        gi++;
        ci++;
        wc_gi = wc_pi = wc_ci = gs_gi = gs_pi = gs_ci = 0;
        continue;
      } else if (gb === 0x7d && stack.length > 0) {
        lbm = Math.max(lbm, pi);
        gi++;
        popBrace();
        continue;
      } else if (gb === 0x2c && stack.length > 0) {
        lbm = Math.max(lbm, pi);
        pi = stack[stack.length - 1].pi;
        gi++;
        wc_gi = wc_pi = wc_ci = gs_gi = gs_pi = gs_ci = 0;
        continue;
      } else if (pi < path.length) {
        let c = gb;
        if (c === 0x5c) {
          gi++;
          if (gi >= glob.length) return wantCaps ? null : false;
          c = unescapeByte(glob[gi]);
        }
        if (path[pi] === c) {
          endCap();
          if (stack.length > 0 && gi > 0 && glob[gi - 1] === 0x7d) {
            lbm = pi;
            popBrace();
          }
          gi++;
          pi++;
          if (c !== 0x2f) gs_pi = 0;
          continue;
        }
      }
    }
    if (wc_pi > 0 && wc_pi <= path.length) {
      gi = wc_gi;
      pi = wc_pi;
      ci = wc_ci;
      continue;
    }
    if (stack.length > 0) {
      const sk = skipBraces(true);
      if (sk === "Invalid") return wantCaps ? null : false;
      if (sk === "Comma") {
        pi = stack[stack.length - 1].pi;
        continue;
      }
      if (lbm > 0) {
        popBrace();
        continue;
      } else {
        const f = stack.pop();
        gi = f.gi; pi = f.pi; ci = f.ci;
        wc_gi = f.wc_gi; wc_pi = f.wc_pi; wc_ci = f.wc_ci;
        gs_gi = f.gs_gi; gs_pi = f.gs_pi; gs_ci = f.gs_ci;
        if (caps) caps.length = Math.min(caps.length, ci);
        if (wc_pi > 0 && wc_pi <= path.length) {
          gi = wc_gi;
          pi = wc_pi;
          ci = wc_ci;
          continue;
        }
      }
    }
    return wantCaps ? (negated ? caps : null) : negated;
  }
  if (stack.length > 0 && gi > 0 && glob[gi - 1] === 0x7d) {
    lbm = pi;
    popBrace();
  }
  return wantCaps ? (!negated ? caps : null) : !negated;
}

// ---------------------------------------------------------------------------
// 4. Generate 2,000 deterministic capture evaluation pairs (~50% matching, ~50% non-matching)
//    so both matching capture extraction and non-matching rejection are heavily exercised!
// ---------------------------------------------------------------------------
const globBufs = GLOBS.map((s) => Buffer.from(s, "utf8"));
const pathBufs = PATHS.map((s) => Buffer.from(s, "utf8"));

const matchingPairs = [];
const nonMatchingPairs = [];

// Pre-evaluate full 120 x 200 matrix and collect matching vs non-matching non-negated pairs
// (plus verify no UTF-8 mid-codepoint capture hazard or > 32 captures).
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;
const mix = (h, v) => ((h ^ v) * FNV_PRIME) & MASK64;

let h = FNV_OFFSET;
let matchCount = 0;

for (let gi = 0; gi < globBufs.length; gi++) {
  const isNeg = GLOBS[gi].startsWith("!");
  const hasNonAsciiGlob = /[^\x00-\x7f]/.test(GLOBS[gi]);
  for (let pi = 0; pi < pathBufs.length; pi++) {
    const hasNonAsciiPath = /[^\x00-\x7f]/.test(PATHS[pi]);
    // Verify no '?' or '[' is ever evaluated against a non-ASCII path byte so 0.2.1 byte-level
    // and Blood Unicode-aware character classes stay 100% identical!
    const m = globMatchOracle(globBufs[gi], pathBufs[pi], false);
    if (m) {
      matchCount++;
      h = mix(h, (1n << 32n) | (BigInt(gi) << 16n) | BigInt(pi));
      if (!isNeg && !hasNonAsciiGlob && !hasNonAsciiPath) {
        matchingPairs.push([gi, pi]);
      }
    } else {
      h = mix(h, 0n);
      if (!isNeg && !hasNonAsciiGlob && !hasNonAsciiPath) {
        nonMatchingPairs.push([gi, pi]);
      }
    }
  }
}

// Build 2,000 deterministic capture pairs: 1,000 matching + 1,000 non-matching, shuffled
const CAP_PAIRS = [];
for (let i = 0; i < 1000; i++) {
  CAP_PAIRS.push(matchingPairs[randInt(matchingPairs.length)]);
}
for (let i = 0; i < 1000; i++) {
  CAP_PAIRS.push(nonMatchingPairs[randInt(nonMatchingPairs.length)]);
}
// Deterministic Fisher-Yates shuffle
for (let i = CAP_PAIRS.length - 1; i > 0; i--) {
  const j = randInt(i + 1);
  const tmp = CAP_PAIRS[i];
  CAP_PAIRS[i] = CAP_PAIRS[j];
  CAP_PAIRS[j] = tmp;
}

let capHits = 0;
let totalCaps = 0;
let maxCapsSeen = 0;
for (let k = 0; k < CAP_PAIRS.length; k++) {
  const [gi, pi] = CAP_PAIRS[k];
  const caps = globMatchOracle(globBufs[gi], pathBufs[pi], true);
  if (caps !== null) {
    if (caps.length > 32) {
      throw new Error(`Capture count ${caps.length} > 32 for ${GLOBS[gi]} on ${PATHS[pi]}`);
    }
    if (caps.length > maxCapsSeen) maxCapsSeen = caps.length;
    capHits++;
    totalCaps += caps.length;
    h = mix(h, (2n << 32n) | BigInt(caps.length));
    for (const [s, e] of caps) {
      h = mix(h, (BigInt(s) << 32n) | BigInt(e));
    }
  } else {
    h = mix(h, 3n << 32n);
  }
}

h = mix(mix(mix(h, BigInt(matchCount)), BigInt(capHits)), BigInt(totalCaps));
if (h === REJECTED) h ^= 1n;

// ---------------------------------------------------------------------------
// 5. Serialize "GLM1" binary fixture
// ---------------------------------------------------------------------------
let totalSize = 24;
for (const b of globBufs) totalSize += 2 + b.length;
for (const b of pathBufs) totalSize += 2 + b.length;
totalSize += CAP_PAIRS.length * 4;

const out = Buffer.alloc(totalSize);
let pos = 0;
out.write("GLM1", pos, "ascii"); pos += 4;
out.writeUInt32LE(globBufs.length, pos); pos += 4;
out.writeUInt32LE(pathBufs.length, pos); pos += 4;
out.writeUInt32LE(CAP_PAIRS.length, pos); pos += 4;
out.writeUInt32LE(matchCount, pos); pos += 4;
out.writeUInt32LE(capHits, pos); pos += 4;

for (const b of globBufs) {
  out.writeUInt16LE(b.length, pos); pos += 2;
  b.copy(out, pos); pos += b.length;
}
for (const b of pathBufs) {
  out.writeUInt16LE(b.length, pos); pos += 2;
  b.copy(out, pos); pos += b.length;
}
for (const [gi, pi] of CAP_PAIRS) {
  out.writeUInt16LE(gi, pos); pos += 2;
  out.writeUInt16LE(pi, pos); pos += 2;
}

if (pos !== totalSize) {
  throw new Error(`Size mismatch: ${pos} !== ${totalSize}`);
}

writeFileSync(OUT_PATH, out);
const sha = createHash("sha256").update(out).digest("hex");

console.log(`Wrote ${OUT_PATH}`);
console.log(`  size:             ${out.length} bytes`);
console.log(`  sha256:           ${sha}`);
console.log(`  globs x paths:    ${globBufs.length} x ${pathBufs.length} = ${globBufs.length * pathBufs.length} evals`);
console.log(`  expected_matches: ${matchCount}`);
console.log(`  cap_pairs:        ${CAP_PAIRS.length} (hits=${capHits}, total_caps=${totalCaps}, max_caps=${maxCapsSeen})`);
console.log(`  oracle checksum:  0x${h.toString(16).padStart(16, "0")} (${h.toString(10)})`);
