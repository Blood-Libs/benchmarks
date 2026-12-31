#!/usr/bin/env node
// Deterministic fixture generator + dual independent parity oracle
// (Oracle A: exact `softprops/codeowners 0.1.3` + `glob 0.2.11` semantics;
//  Oracle B: strict GitHub CODEOWNERS / gitignore semantics)
// for `_bench/235-codeowners/fixture.bin`.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(HERE, 'fixture.bin');

// Deterministic Mulberry32 PRNG (fixed seed, zero Math.random / Date)
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}

// ---------------------------------------------------------------------------
// 1. Build Realistic Corporate Monorepo CODEOWNERS (~220 rules)
// ---------------------------------------------------------------------------

function buildCodeowners() {
  const lines = [
    '# ==========================================================================',
    '# Monorepo CODEOWNERS — Enterprise Platform & Services',
    '# Ordered from broad language/directory defaults to specific overrides.',
    '# ==========================================================================',
    '',
    '# --- Language & File-Type Defaults ---',
    '*.rs @acme/rust-core @alice',
    '*.ts @acme/frontend @bob',
    '*.tsx @acme/frontend @carol',
    '*.js @acme/frontend @bob',
    '*.mjs @acme/frontend @bob',
    '*.sql @acme/dba dba@example.org',
    '*.proto @acme/api-schema api@example.org @dave',
    '*.yaml @acme/platform ops@example.org',
    '*.yml @acme/platform ops@example.org',
    '*.toml @acme/platform @alice',
    '*.go @acme/backend @erin',
    '*.py @acme/data data@example.org',
    '*.tf @acme/infra infra@example.org @frank',
    '*.hcl @acme/infra infra@example.org',
    '*.md @acme/docs docs@example.org',
    '*.sh @acme/sre ops@example.org',
    '*.css @acme/design @grace',
    '*.scss @acme/design @grace',
    '*.graphql @acme/api-schema @dave',
    '*.json @acme/platform',
    '*.spec.ts @acme/qa @heidi',
    '*.test.ts @acme/qa @heidi',
    '*.test.rs @acme/rust-core @acme/qa',
    '*.pb.go @acme/api-schema',
    '',
    '# --- Well-Known Build & Config Basenames ---',
    'Makefile @acme/build @frank',
    'Dockerfile @acme/infra ops@example.org',
    'Cargo.toml @acme/rust-core @alice',
    'package.json @acme/frontend @bob',
    'tsconfig.json @acme/frontend @carol',
    'helmfile.yaml @acme/sre infra@example.org',
    'Jenkinsfile @acme/release release@example.org',
    'buf.yaml @acme/api-schema @dave',
    'schema.prisma @acme/dba dba@example.org',
    '',
    '# --- Unanchored Directory Subtrees (Anywhere in Repo) ---',
    'apps/ @acme/apps @bob @carol',
    'migrations/ @acme/dba dba@example.org @ivan',
    'fixtures/ @acme/qa @heidi',
    'scripts/ @acme/sre ops@example.org',
    'charts/ @acme/infra infra@example.org',
    'snapshots/ @acme/qa',
    'benchmarks/ @acme/perf @alice',
    'e2e/ @acme/qa @heidi qa@example.org',
    '**/proto/*.proto @acme/api-schema @dave api@example.org',
    '**/docs/* @acme/docs docs@example.org',
    '**/tests/** @acme/qa @heidi',
    '**/logs @acme/sre ops@example.org',
    '**/sql/*.sql @acme/dba dba@example.org',
    '**/configs/*.yaml @acme/platform @frank',
    '**/schemas/*.json @acme/api-schema @dave',
    '**/docker/** @acme/infra ops@example.org',
    '',
    '# --- Root Anchored Directories & Direct-Child Rules ---',
    '/docs/ @acme/docs docs@example.org @grace',
    '/docs/* @acme/docs-editors docs@example.org',
    '/build/logs/ @acme/release release@example.org',
    '/scripts/* @acme/sre @frank',
    '/config/* @acme/platform @alice',
    '/config/env-?.yaml @acme/sre security@example.org',
    '/db/migrations/[0-9][0-9]_*.sql @acme/dba dba@example.org @ivan',
    '/db/seeds/[a-z]*.sql @acme/dba @judy',
    '/Cargo.toml @acme/rust-core @acme/platform @alice',
    '/README.md @acme/docs docs@example.org',
    '/LICENSE @acme/legal legal@example.org',
    '/SECURITY.md @acme/security security@example.org',
    '/Makefile @acme/build @frank',
    '',
    '# --- Services (Anchored Subtrees, Scoped Extensions & Wildcards) ---',
  ];

  const services = [
    { name: 'auth', team: '@acme/security', lead: '@alice', email: 'security@example.org' },
    { name: 'billing', team: '@acme/billing', lead: '@bob', email: 'billing@example.org' },
    { name: 'payments', team: '@acme/payments', lead: '@carol', email: 'payments@example.org' },
    { name: 'ledger', team: '@acme/ledger', lead: '@dave', email: 'billing@example.org' },
    { name: 'search', team: '@acme/search', lead: '@erin', email: 'search@example.org' },
    { name: 'notifications', team: '@acme/comms', lead: '@frank', email: 'comms@example.org' },
    { name: 'analytics', team: '@acme/data', lead: '@grace', email: 'data@example.org' },
    { name: 'gateway', team: '@acme/edge', lead: '@heidi', email: 'ops@example.org' },
    { name: 'catalog', team: '@acme/catalog', lead: '@ivan', email: 'catalog@example.org' },
    { name: 'orders', team: '@acme/orders', lead: '@judy', email: 'orders@example.org' },
    { name: 'inventory', team: '@acme/inventory', lead: '@alice', email: 'ops@example.org' },
    { name: 'shipping', team: '@acme/fulfillment', lead: '@bob', email: 'shipping@example.org' },
    { name: 'fraud', team: '@acme/risk', lead: '@carol', email: 'security@example.org' },
    { name: 'identity', team: '@acme/security', lead: '@dave', email: 'security@example.org' },
    { name: 'webhooks', team: '@acme/platform', lead: '@erin', email: 'api@example.org' },
    { name: 'scheduler', team: '@acme/platform', lead: '@frank', email: 'ops@example.org' },
  ];

  for (const svc of services) {
    lines.push(`/services/${svc.name}/** ${svc.team} ${svc.lead}`);
    lines.push(`/services/${svc.name}/src/*.rs ${svc.team} ${svc.lead} ${svc.email}`);
    lines.push(`/services/${svc.name}/proto/*.proto ${svc.team} @acme/api-schema`);
    lines.push(`/services/${svc.name}/migrations/** ${svc.team} @acme/dba ${svc.email}`);
    lines.push(`/services/${svc.name}/config/* ${svc.team} @acme/sre`);
  }

  lines.push('');
  lines.push('# --- Service Character-Class & Globstar Cross-Cutting Rules ---');
  lines.push('/services/[a-m]*/src/main.rs @acme/platform @alice');
  lines.push('/services/[n-z]*/src/main.rs @acme/platform @bob');
  lines.push('/services/[!0-9]*/helm/** @acme/infra infra@example.org');
  lines.push('/services/**/migrations/** @acme/dba dba@example.org');
  lines.push('/services/**/security/** @acme/security security@example.org');
  lines.push('/services/**/audit/*.rs @acme/compliance compliance@example.org @acme/security');
  lines.push('/services/auth/src/jwt.rs @acme/security @alice security@example.org');
  lines.push('/services/billing/src/ledger.rs @acme/billing @acme/ledger billing@example.org');
  lines.push('/services/payments/src/settlement.rs @acme/payments @carol compliance@example.org');
  lines.push('/services/gateway/src/ratelimit.rs @acme/edge @acme/security @heidi');
  lines.push('/services/fraud/src/scoring.rs @acme/risk @acme/data @carol');

  lines.push('');
  lines.push('# --- Frontend & Shared Packages ---');
  const packages = [
    { name: 'web', team: '@acme/web', lead: '@bob', email: 'web@example.org' },
    { name: 'ui', team: '@acme/design', lead: '@grace', email: 'design@example.org' },
    { name: 'sdk', team: '@acme/sdk', lead: '@dave', email: 'sdk@example.org' },
    { name: 'mobile', team: '@acme/mobile', lead: '@carol', email: 'mobile@example.org' },
    { name: 'admin', team: '@acme/internal', lead: '@erin', email: 'ops@example.org' },
    { name: 'cli', team: '@acme/devtools', lead: '@frank', email: 'devtools@example.org' },
    { name: 'checkout', team: '@acme/payments', lead: '@judy', email: 'payments@example.org' },
    { name: 'docs-site', team: '@acme/docs', lead: '@grace', email: 'docs@example.org' },
  ];

  for (const pkg of packages) {
    lines.push(`/packages/${pkg.name}/** ${pkg.team} ${pkg.lead}`);
    lines.push(`/packages/${pkg.name}/src/*.ts ${pkg.team} ${pkg.email}`);
    lines.push(`/packages/${pkg.name}/src/*.tsx ${pkg.team} ${pkg.lead} ${pkg.email}`);
    lines.push(`/packages/${pkg.name}/tests/** ${pkg.team} @acme/qa`);
  }
  lines.push('/packages/web/src/auth/** @acme/security @acme/web');
  lines.push('/packages/ui/tokens/* @acme/design @grace');
  lines.push('/packages/sdk/src/client.ts @acme/sdk @acme/api-schema @dave');
  lines.push('/packages/**/stories/*.tsx @acme/design @grace');

  lines.push('');
  lines.push('# --- Core Rust Crates ---');
  const crates = [
    { name: 'core', team: '@acme/rust-core', lead: '@alice', email: 'core@example.org' },
    { name: 'net', team: '@acme/net', lead: '@heidi', email: 'net@example.org' },
    { name: 'storage', team: '@acme/storage', lead: '@ivan', email: 'storage@example.org' },
    { name: 'crypto', team: '@acme/security', lead: '@alice', email: 'security@example.org' },
    { name: 'telemetry', team: '@acme/sre', lead: '@frank', email: 'ops@example.org' },
    { name: 'wire', team: '@acme/api-schema', lead: '@dave', email: 'api@example.org' },
  ];
  for (const cr of crates) {
    lines.push(`/crates/${cr.name}/** ${cr.team} ${cr.lead}`);
    lines.push(`/crates/${cr.name}/src/*.rs ${cr.team} ${cr.lead} ${cr.email}`);
    lines.push(`/crates/${cr.name}/benches/** ${cr.team} @acme/perf`);
  }
  lines.push('/crates/crypto/src/kdf.rs @acme/security security@example.org @alice');
  lines.push('/crates/storage/src/wal.rs @acme/storage @acme/dba @ivan');

  lines.push('');
  lines.push('# --- Infrastructure, CI & Compliance ---');
  lines.push('/infra/terraform/** @acme/infra infra@example.org @frank');
  lines.push('/infra/terraform/prod/** @acme/infra @acme/security infra@example.org security@example.org');
  lines.push('/infra/k8s/** @acme/sre ops@example.org');
  lines.push('/infra/k8s/prod/*.yaml @acme/sre @acme/release ops@example.org');
  lines.push('/infra/helm/** @acme/infra @acme/sre');
  lines.push('/infra/policies/*.rego @acme/security security@example.org');
  lines.push('/.github/workflows/** @acme/release @acme/security release@example.org');
  lines.push('/.github/CODEOWNERS @acme/platform @acme/security @alice');
  lines.push('/tools/codegen/** @acme/devtools @dave');
  lines.push('/tools/linters/* @acme/devtools @erin');
  lines.push('/data/pipelines/** @acme/data data@example.org');
  lines.push('/data/models/[a-z]*/schema.sql @acme/data @acme/dba');

  lines.push('');
  lines.push('# --- Explicit Unowned Resets (Last-Match-Wins Ownership Clearing) ---');
  lines.push('/vendor/');
  lines.push('/generated/');
  lines.push('/third_party/**');
  lines.push('*.lock');
  lines.push('*.min.js');
  lines.push('/services/analytics/tmp/**');

  return { text: lines.join('\n') + '\n', services, packages, crates };
}

// ---------------------------------------------------------------------------
// 2. Build 1,200 Realistic Monorepo Paths (Deterministic)
// ---------------------------------------------------------------------------

function buildPaths(services, packages, crates) {
  const rng = mulberry32(0x235C0DE5);
  const paths = [];

  // Curated high-signal paths exercising every single rule class, override, reset, and miss
  const curated = [
    // Exact root files
    'Cargo.toml',
    'README.md',
    'LICENSE',
    'SECURITY.md',
    'Makefile',
    '.github/CODEOWNERS',
    '.github/workflows/ci.yml',
    '.github/workflows/release.yml',
    // Direct child vs nested docs
    'docs/getting-started.md',
    'docs/architecture.md',
    'docs/guides/deep-dive.md',
    'docs/api/v1/endpoints.md',
    // Root build/logs & config & db
    'build/logs/ci.log',
    'build/logs/nightly/run.log',
    'scripts/deploy.sh',
    'scripts/ci/helper.sh',
    'config/app.yaml',
    'config/env-a.yaml',
    'config/env-9.yaml',
    'config/env-10.yaml',
    'config/nested/deep.yaml',
    'db/migrations/01_init.sql',
    'db/migrations/42_ledger.sql',
    'db/migrations/alpha_fix.sql',
    'db/seeds/users.sql',
    // Specific service overrides
    'services/auth/src/jwt.rs',
    'services/auth/src/main.rs',
    'services/billing/src/ledger.rs',
    'services/billing/migrations/001_accounts.sql',
    'services/billing/security/rbac.rs',
    'services/billing/audit/trail.rs',
    'services/payments/src/settlement.rs',
    'services/payments/src/main.rs',
    'services/gateway/src/ratelimit.rs',
    'services/fraud/src/scoring.rs',
    'services/webhooks/src/main.rs',
    'services/orders/helm/values.yaml',
    // Specific package & crate overrides
    'packages/web/src/auth/login.tsx',
    'packages/ui/tokens/colors.json',
    'packages/sdk/src/client.ts',
    'packages/ui/components/stories/button.tsx',
    'crates/crypto/src/kdf.rs',
    'crates/storage/src/wal.rs',
    'crates/core/benches/parse.rs',
    // Infra & data
    'infra/terraform/staging/main.tf',
    'infra/terraform/prod/vpc.tf',
    'infra/k8s/prod/ingress.yaml',
    'infra/k8s/prod/sub/pod.yaml',
    'infra/policies/authz.rego',
    'data/models/events/schema.sql',
    // Unanchored dirs & basenames
    'legacy/apps/portal/index.ts',
    'sandbox/migrations/2026_init.sql',
    'sandbox/fixtures/sample.bin',
    'sandbox/e2e/checkout.bin',
    'sandbox/logs/error.txt',
    'sandbox/logs',
    'sandbox/proto/service.proto',
    'sandbox/docs/overview.txt',
    'sandbox/docs/sub/overview.txt',
    'sandbox/nested/Makefile',
    'sandbox/nested/Dockerfile',
    // Explicit unowned resets (matched = 1, owner_count = 0)
    'vendor/dep_a/src/lib.rs',
    'vendor/dep_b/index.ts',
    'generated/proto/v1/api.pb.go',
    'generated/schema/types.ts',
    'third_party/zlib/adler32.c',
    'Cargo.lock',
    'packages/web/yarn.lock',
    'packages/web/dist/bundle.min.js',
    'services/analytics/tmp/scratch.py',
    // Completely unmatched paths (matched = 0, owner_count = 0)
    'archive/2024/notes.txt',
    'assets/branding/logo.png',
    'assets/icons/check.svg',
    'misc/notes.rst',
    'scratch/experiment.bin',
    'media/demo.mp4',
    'fonts/inter.woff2',
    'raw/data.csv',
    'unowned/subdir/file.dat',
    'tmp/output.out',
  ];

  for (const p of curated) {
    paths.push(p);
  }

  const svcNames = services.map((s) => s.name);
  const pkgNames = packages.map((p) => p.name);
  const crNames = crates.map((c) => c.name);

  const rsFiles = ['main.rs', 'lib.rs', 'handler.rs', 'router.rs', 'model.rs', 'store.rs', 'worker.rs', 'metrics.rs', 'error.rs', 'codec.rs'];
  const tsFiles = ['index.ts', 'app.tsx', 'client.ts', 'store.ts', 'hooks.ts', 'utils.ts', 'form.tsx', 'table.tsx', 'theme.css', 'app.spec.ts', 'unit.test.ts'];
  const miscExts = ['txt', 'png', 'svg', 'bin', 'csv', 'dat', 'woff2', 'pdf', 'rst', 'xml'];
  const codeExts = ['rs', 'ts', 'tsx', 'js', 'sql', 'proto', 'yaml', 'toml', 'go', 'py', 'tf', 'md', 'sh', 'css', 'json'];
  const subdirs = ['internal', 'v1', 'v2', 'common', 'utils', 'domain', 'adapters', 'http', 'grpc', 'jobs'];
  const unownedRoots = ['archive', 'assets', 'media', 'fonts', 'misc', 'scratch', 'raw', 'downloads', 'samples', 'blobs'];

  let seq = 0;
  while (paths.length < 1200) {
    seq += 1;
    const bucket = Math.floor(rng() * 100);
    if (bucket < 26) {
      // Services subtree
      const svc = pick(rng, svcNames);
      const sub = Math.floor(rng() * 8);
      if (sub === 0) {
        paths.push(`services/${svc}/src/${pick(rng, rsFiles)}`);
      } else if (sub === 1) {
        paths.push(`services/${svc}/src/${pick(rng, subdirs)}/${pick(rng, rsFiles)}`);
      } else if (sub === 2) {
        paths.push(`services/${svc}/proto/v${(seq % 3) + 1}_${svc}.proto`);
      } else if (sub === 3) {
        const num = String((seq % 89) + 10);
        paths.push(`services/${svc}/migrations/${num}_${pick(rng, subdirs)}.sql`);
      } else if (sub === 4) {
        paths.push(`services/${svc}/config/${pick(rng, ['dev', 'staging', 'prod'])}.yaml`);
      } else if (sub === 5) {
        paths.push(`services/${svc}/audit/check_${seq % 20}.rs`);
      } else if (sub === 6) {
        paths.push(`services/${svc}/security/policy_${seq % 12}.rs`);
      } else {
        paths.push(`services/${svc}/helm/templates/deploy_${seq % 8}.yaml`);
      }
    } else if (bucket < 46) {
      // Packages subtree
      const pkg = pick(rng, pkgNames);
      const sub = Math.floor(rng() * 5);
      if (sub === 0) {
        paths.push(`packages/${pkg}/src/${pick(rng, tsFiles)}`);
      } else if (sub === 1) {
        paths.push(`packages/${pkg}/src/${pick(rng, subdirs)}/${pick(rng, tsFiles)}`);
      } else if (sub === 2) {
        paths.push(`packages/${pkg}/tests/${pick(rng, subdirs)}/case_${seq % 30}.spec.ts`);
      } else if (sub === 3) {
        paths.push(`packages/${pkg}/stories/comp_${seq % 25}.tsx`);
      } else {
        paths.push(`packages/${pkg}/package.json`);
      }
    } else if (bucket < 60) {
      // Crates subtree
      const cr = pick(rng, crNames);
      const sub = Math.floor(rng() * 4);
      if (sub === 0) {
        paths.push(`crates/${cr}/src/${pick(rng, rsFiles)}`);
      } else if (sub === 1) {
        paths.push(`crates/${cr}/src/${pick(rng, subdirs)}/${pick(rng, rsFiles)}`);
      } else if (sub === 2) {
        paths.push(`crates/${cr}/benches/bench_${seq % 15}.rs`);
      } else {
        paths.push(`crates/${cr}/Cargo.toml`);
      }
    } else if (bucket < 72) {
      // Infra, CI, DB, docs, tools, data
      const sub = Math.floor(rng() * 8);
      if (sub === 0) {
        paths.push(`infra/terraform/${pick(rng, ['dev', 'staging', 'prod'])}/mod_${seq % 20}.tf`);
      } else if (sub === 1) {
        paths.push(`infra/k8s/${pick(rng, ['dev', 'staging', 'prod'])}/svc_${seq % 20}.yaml`);
      } else if (sub === 2) {
        const d1 = seq % 10;
        const d2 = (seq * 7) % 10;
        paths.push(`db/migrations/${d1}${d2}_table_${seq % 40}.sql`);
      } else if (sub === 3) {
        paths.push(seq % 2 === 0 ? `docs/page_${seq % 30}.md` : `docs/${pick(rng, subdirs)}/page_${seq % 30}.md`);
      } else if (sub === 4) {
        paths.push(`tools/codegen/${pick(rng, subdirs)}/gen_${seq % 15}.go`);
      } else if (sub === 5) {
        paths.push(`data/pipelines/${pick(rng, subdirs)}/etl_${seq % 25}.py`);
      } else if (sub === 6) {
        const ch = String.fromCharCode(97 + (seq % 26));
        paths.push(`config/env-${ch}.yaml`);
      } else {
        paths.push(`build/logs/job_${seq % 50}/step_${seq % 5}.log`);
      }
    } else if (bucket < 82) {
      // Unanchored dirs & language extensions at arbitrary depth
      const sub = Math.floor(rng() * 6);
      if (sub === 0) {
        paths.push(`org/${pick(rng, subdirs)}/apps/app_${seq % 15}/main.ts`);
      } else if (sub === 1) {
        paths.push(`modules/${pick(rng, subdirs)}/tests/unit/t_${seq % 40}.rs`);
      } else if (sub === 2) {
        paths.push(`modules/${pick(rng, subdirs)}/proto/msg_${seq % 20}.proto`);
      } else if (sub === 3) {
        paths.push(`modules/${pick(rng, subdirs)}/docs/readme_${seq % 20}.txt`);
      } else if (sub === 4) {
        paths.push(`modules/${pick(rng, subdirs)}/file_${seq % 60}.${pick(rng, codeExts)}`);
      } else {
        paths.push(`modules/${pick(rng, subdirs)}/${pick(rng, ['Makefile', 'Dockerfile', 'buf.yaml', 'schema.prisma'])}`);
      }
    } else if (bucket < 90) {
      // Explicit unowned resets (matched = 1, owners = 0)
      const sub = Math.floor(rng() * 5);
      if (sub === 0) {
        paths.push(`vendor/pkg_${seq % 25}/src/mod_${seq % 10}.rs`);
      } else if (sub === 1) {
        paths.push(`generated/api/v${(seq % 3) + 1}/types_${seq % 30}.ts`);
      } else if (sub === 2) {
        paths.push(`third_party/lib_${seq % 15}/src/file_${seq % 10}.c`);
      } else if (sub === 3) {
        paths.push(`packages/${pick(rng, pkgNames)}/dist/chunk_${seq % 20}.min.js`);
      } else {
        paths.push(`services/${pick(rng, svcNames)}/Cargo.lock`);
      }
    } else {
      // Truly unmatched paths (matched = 0, owners = 0)
      const root = pick(rng, unownedRoots);
      const sub = pick(rng, subdirs);
      const ext = pick(rng, miscExts);
      paths.push(`${root}/${sub}/item_${seq}.${ext}`);
    }
  }

  return paths;
}

// ---------------------------------------------------------------------------
// 3. Independent Parity Oracles (Oracle A: exact `softprops/codeowners 0.1.3`
//    + `glob 0.2.11`; Oracle B: strict GitHub CODEOWNERS / gitignore spec)
// ---------------------------------------------------------------------------

function parseOwner(tok) {
  if (/^@\S+\/\S+/.test(tok)) return { kind: 2, text: tok };
  if (/^@\S+/.test(tok)) return { kind: 1, text: tok };
  if (/^\S+@\S+/.test(tok)) return { kind: 3, text: tok };
  return null;
}

// Exact port of `glob 0.2.11` Pattern::new + Pattern::matches_with
function compileGlob02(pattern) {
  const chars = [...pattern];
  const tokens = [];
  let i = 0;
  while (i < chars.length) {
    const ch = chars[i];
    if (ch === '?') {
      tokens.push({ t: 'anychar' });
      i += 1;
    } else if (ch === '*') {
      const old = i;
      while (i < chars.length && chars[i] === '*') i += 1;
      const count = i - old;
      if (count > 2) throw new Error(`glob 0.2 invalid wildcards in ${pattern}`);
      if (count === 2) {
        const validStart = i === 2 || chars[i - count - 1] === '/';
        if (!validStart) throw new Error(`glob 0.2 invalid ** start in ${pattern}`);
        if (i < chars.length && chars[i] === '/') {
          i += 1;
        } else if (i !== chars.length) {
          throw new Error(`glob 0.2 invalid ** end in ${pattern}`);
        }
        if (!(tokens.length > 1 && tokens[tokens.length - 1].t === 'rec')) {
          tokens.push({ t: 'rec' });
        }
      } else {
        tokens.push({ t: 'seq' });
      }
    } else if (ch === '[') {
      let neg = false;
      let body = null;
      if (i + 4 <= chars.length && chars[i + 1] === '!') {
        const j = chars.slice(i + 3).indexOf(']');
        if (j !== -1) {
          neg = true;
          body = chars.slice(i + 2, i + 3 + j);
          i += j + 4;
        }
      } else if (i + 3 <= chars.length && chars[i + 1] !== '!') {
        const j = chars.slice(i + 2).indexOf(']');
        if (j !== -1) {
          body = chars.slice(i + 1, i + 2 + j);
          i += j + 3;
        }
      }
      if (!body) throw new Error(`glob 0.2 invalid range in ${pattern}`);
      const specs = [];
      for (let k = 0; k < body.length; ) {
        if (k + 3 <= body.length && body[k + 1] === '-') {
          specs.push({ range: true, a: body[k], b: body[k + 2] });
          k += 3;
        } else {
          specs.push({ range: false, c: body[k] });
          k += 1;
        }
      }
      tokens.push({ t: neg ? 'except' : 'within', specs });
    } else {
      tokens.push({ t: 'char', c: ch });
      i += 1;
    }
  }
  return { original: pattern, tokens };
}

function glob02CharEq(a, b, cs) {
  return cs ? a === b : a.toLowerCase() === b.toLowerCase();
}

function glob02InSpecs(specs, c, cs) {
  for (const s of specs) {
    if (!s.range) {
      if (glob02CharEq(c, s.c, cs)) return true;
    } else {
      if (!cs && c.charCodeAt(0) < 128 && s.a.charCodeAt(0) < 128 && s.b.charCodeAt(0) < 128) {
        const sa = s.a.toLowerCase();
        const sb = s.b.toLowerCase();
        if (sa !== sa.toUpperCase() && sb !== sb.toUpperCase()) {
          const cl = c.toLowerCase();
          if (cl >= sa && cl <= sb) return true;
        }
      }
      if (c >= s.a && c <= s.b) return true;
    }
  }
  return false;
}

function glob02Matches(pat, str, opts) {
  const chars = [...str];
  function matchesFrom(followsSep, sIdx, tIdx) {
    let fSep = followsSep;
    let si = sIdx;
    for (let ti = tIdx; ti < pat.tokens.length; ti++) {
      const tok = pat.tokens[ti];
      if (tok.t === 'seq' || tok.t === 'rec') {
        const r0 = matchesFrom(fSep, si, ti + 1);
        if (r0 !== 'sub') return r0;
        while (si < chars.length) {
          const c = chars[si++];
          fSep = c === '/';
          if (tok.t === 'rec' && !fSep) continue;
          if (tok.t === 'seq' && opts.reqLitSep && fSep) return 'sub';
          const r1 = matchesFrom(fSep, si, ti + 1);
          if (r1 !== 'sub') return r1;
        }
      } else {
        if (si >= chars.length) return 'entire';
        const c = chars[si++];
        const isSep = c === '/';
        let ok = false;
        if (tok.t === 'anychar') ok = !(opts.reqLitSep && isSep);
        else if (tok.t === 'within') ok = !(opts.reqLitSep && isSep) && glob02InSpecs(tok.specs, c, opts.cs);
        else if (tok.t === 'except') ok = !(opts.reqLitSep && isSep) && !glob02InSpecs(tok.specs, c, opts.cs);
        else if (tok.t === 'char') ok = glob02CharEq(c, tok.c, opts.cs);
        if (!ok) return 'sub';
        fSep = isSep;
      }
    }
    return si === chars.length ? 'match' : 'sub';
  }
  return matchesFrom(true, 0, 0) === 'match';
}

function pathParent(p) {
  if (p === '') return null;
  const idx = p.lastIndexOf('/');
  return idx === -1 ? '' : p.slice(0, idx);
}

// Oracle A: literal `softprops/codeowners 0.1.3`
function parseSoftprops(text) {
  const rules = [];
  for (const rawLine of text.split(/\r?\n/)) {
    if (rawLine.length === 0 || rawLine.startsWith('#')) continue;
    const parts = rawLine.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) continue;
    const rawPat = parts[0];
    const prefixed = (rawPat.startsWith('*') || rawPat.startsWith('/')) ? rawPat : `**/${rawPat}`;
    let normalized = prefixed.replace(/^\/+/, '');
    if (normalized.endsWith('/')) normalized += '**';
    const compiled = compileGlob02(normalized);
    const owners = [];
    for (let i = 1; i < parts.length; i++) {
      const o = parseOwner(parts[i]);
      if (o) owners.push(o);
    }
    rules.push({ compiled, owners });
  }
  rules.reverse();
  return rules;
}

function resolveSoftprops(rules, path) {
  for (const { compiled, owners } of rules) {
    const opts = { cs: false, reqLitSep: compiled.original.includes('/') };
    if (glob02Matches(compiled, path, opts)) return owners;
    if (compiled.original.endsWith('/*')) continue;
    let p = path;
    while (true) {
      const parent = pathParent(p);
      if (parent === null) break;
      if (glob02Matches(compiled, parent, opts)) return owners;
      p = parent;
    }
  }
  return null;
}

// Oracle B: strict GitHub CODEOWNERS / gitignore spec (case-sensitive, middle `/` anchors)
function compileGithubRule(rawPat) {
  const hasLeadingSlash = rawPat.startsWith('/');
  const trailingSlash = rawPat.endsWith('/');
  const withoutTrailing = trailingSlash ? rawPat.slice(0, -1) : rawPat;
  const hasNonTrailingSlash = withoutTrailing.includes('/');
  const anchored = hasLeadingSlash || (hasNonTrailingSlash && !rawPat.startsWith('**/'));
  let norm = rawPat.replace(/^\/+/, '');
  if (!anchored && !norm.startsWith('**/') && norm !== '*' && norm !== '**') {
    norm = `**/${norm}`;
  }
  if (norm.endsWith('/')) norm += '**';
  const compiled = compileGlob02(norm);
  return { compiled, directOnly: rawPat.endsWith('/*') };
}

function parseGithub(text) {
  const rules = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue;
    const parts = trimmed.split(/\s+/);
    const { compiled, directOnly } = compileGithubRule(parts[0]);
    const owners = [];
    for (let i = 1; i < parts.length; i++) {
      const o = parseOwner(parts[i]);
      if (o) owners.push(o);
    }
    rules.push({ compiled, directOnly, owners });
  }
  rules.reverse();
  return rules;
}

function resolveGithub(rules, path) {
  for (const { compiled, directOnly, owners } of rules) {
    const opts = { cs: true, reqLitSep: compiled.original.includes('/') };
    if (glob02Matches(compiled, path, opts)) return owners;
    if (directOnly) continue;
    let p = path;
    while (true) {
      const parent = pathParent(p);
      if (parent === null) break;
      if (glob02Matches(compiled, parent, opts)) return owners;
      p = parent;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// 4. FNV-1a 64-bit Parity Checksum
// ---------------------------------------------------------------------------

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  let acc = h;
  for (let i = 0; i < buf.length; i++) {
    acc = ((acc ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return acc;
}

function computeChecksum(resolveFn, rules, paths) {
  let h = FNV_OFFSET;
  let matchedCount = 0;
  let unownedResetCount = 0;
  let unmatchedCount = 0;
  let totalOwners = 0;

  for (const p of paths) {
    const owners = resolveFn(rules, p);
    if (owners === null) {
      unmatchedCount += 1;
      h = mix(h, 0);
      h = mix(h, 0);
    } else {
      matchedCount += 1;
      if (owners.length === 0) unownedResetCount += 1;
      h = mix(h, 1);
      h = mix(h, owners.length);
      for (const o of owners) {
        totalOwners += 1;
        const tb = Buffer.from(o.text, 'utf8');
        h = mix(h, o.kind);
        h = mix(h, tb.length);
        h = foldBytes(h, tb);
      }
    }
  }

  h = mix(h, paths.length);
  h = mix(h, matchedCount);
  h = mix(h, totalOwners);
  if (h === REJECTED) h ^= 1n;

  return { h, matchedCount, unownedResetCount, unmatchedCount, totalOwners };
}

// ---------------------------------------------------------------------------
// 5. Emit Framed Binary Fixture & Verify Dual-Oracle Parity
// ---------------------------------------------------------------------------

const { text: cfgText, services, packages, crates } = buildCodeowners();
const paths = buildPaths(services, packages, crates);

const spRules = parseSoftprops(cfgText);
const ghRules = parseGithub(cfgText);

// Verify 100% per-path identity between Softprops 0.1.3 and strict GitHub spec!
for (let i = 0; i < paths.length; i++) {
  const p = paths[i];
  const a = resolveSoftprops(spRules, p);
  const b = resolveGithub(ghRules, p);
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    throw new Error(`Oracle divergence at path[${i}]=${p}:\n  softprops=${JSON.stringify(a)}\n  github=${JSON.stringify(b)}`);
  }
}

const statsA = computeChecksum(resolveSoftprops, spRules, paths);
const statsB = computeChecksum(resolveGithub, ghRules, paths);
if (statsA.h !== statsB.h) {
  throw new Error(`Checksum mismatch: A=${statsA.h} vs B=${statsB.h}`);
}

// Framing: [u32 LE cfg_len][codeowners_bytes][u32 LE path_count][u16 LE path_len][path_bytes]...
const cfgBuf = Buffer.from(cfgText, 'utf8');
const pathBufs = paths.map((p) => Buffer.from(p, 'utf8'));
let totalBytes = 4 + cfgBuf.length + 4;
for (const pb of pathBufs) {
  if (pb.length > 65535) throw new Error(`Path too long: ${pb.length}`);
  totalBytes += 2 + pb.length;
}

const out = Buffer.allocUnsafe(totalBytes);
let pos = 0;
out.writeUInt32LE(cfgBuf.length, pos); pos += 4;
cfgBuf.copy(out, pos); pos += cfgBuf.length;
out.writeUInt32LE(pathBufs.length, pos); pos += 4;
for (const pb of pathBufs) {
  out.writeUInt16LE(pb.length, pos); pos += 2;
  pb.copy(out, pos); pos += pb.length;
}

if (pos !== totalBytes) throw new Error('Framing length mismatch');
writeFileSync(OUT_PATH, out);

const sha256 = createHash('sha256').update(out).digest('hex');
console.log(JSON.stringify({
  fixture: OUT_PATH,
  bytes: out.length,
  cfg_bytes: cfgBuf.length,
  rules: spRules.length,
  paths: paths.length,
  matched: statsA.matchedCount,
  unowned_resets: statsA.unownedResetCount,
  unmatched: statsA.unmatchedCount,
  total_owners: statsA.totalOwners,
  sha256,
  fnv1a_hex: '0x' + statsA.h.toString(16).padStart(16, '0'),
  fnv1a_dec: statsA.h.toString(10),
  dual_oracle_parity: '100% (softprops 0.1.3 == strict GitHub spec)',
}, null, 2));
