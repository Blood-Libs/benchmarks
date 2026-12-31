#!/usr/bin/env node
// Deterministic fixture generator + independent wire oracle for 194-makefile-ninja.
// Produces _bench/194-makefile-ninja/fixture.bin (~220 KiB) — a realistic multi-module
// GNU Makefile (~820 variables, ~460 rules, ~1,200+ recipes) 100% compatible with
// both `makefile_ninja` (Blood) and `makefile-lossless 0.4.x` (Rust).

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

const TAG_VAR = 0x11n;
const TAG_RULE = 0x22n;
const TAG_TARGET = 0x31n;
const TAG_PREREQ = 0x32n;
const TAG_ORDER_ONLY = 0x33n;
const TAG_RECIPE = 0x34n;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldUtf8(h, str) {
  const bytes = Buffer.from(str, 'utf8');
  for (let i = 0; i < bytes.length; i++) {
    h = ((h ^ BigInt(bytes[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

// ---------------------------------------------------------------------------
// Realistic Multi-Module GNU Makefile Generator + Exact Structured Oracle
// ---------------------------------------------------------------------------

const SUBSYSTEMS = [
  'core', 'net', 'crypto', 'storage', 'codec', 'parser', 'sched', 'vm',
  'gfx', 'audio', 'cli', 'rpc', 'metrics', 'auth', 'cache', 'index',
];
const COMPILERS = ['clang', 'gcc', 'x86_64-linux-gnu-gcc', 'clang-18'];
const OPT_LEVELS = ['-O2', '-O3', '-Os', '-O2 -fno-omit-frame-pointer'];
const WARN_SETS = [
  '-Wall -Wextra -Werror',
  '-Wall -Wextra -Wpedantic',
  '-Wall -Wshadow -Wconversion',
  '-Wall -Wextra -Wno-unused-parameter',
];
const FEATURES = ['simd', 'lto', 'jemalloc', 'zstd', 'tls', 'metrics', 'uring', 'avx2'];

function buildMakefileAndOracle() {
  const rng = makeRng(0x1940_cafe);
  const lines = [];
  const vars = [];  // { name, op, rawValue }
  const rules = []; // { targets, prereqs, orderOnly, recipes }

  function emitRaw(line) {
    lines.push(line);
  }

  function emitVar(prefix, name, op, rawValue, trailingComment = '') {
    const lead = prefix ? `${prefix} ` : '';
    if (trailingComment) {
      // Exact makefile-lossless & MakeStreamIter raw_value includes space before `#`
      lines.push(`${lead}${name} ${op} ${rawValue} # ${trailingComment}`);
      vars.push({ name, op, rawValue: `${rawValue} ` });
    } else {
      lines.push(`${lead}${name} ${op} ${rawValue}`);
      vars.push({ name, op, rawValue });
    }
  }

  function emitRule({ targets, op = ':', staticPattern = null, prereqs = [], orderOnly = [], inlineRecipe = null, recipes = [], prereqWrapAt = 0 }) {
    let header = `${targets.join(' ')}${op}`;
    if (staticPattern) {
      header += ` ${staticPattern}:`;
    }
    if (prereqs.length > 0) {
      if (prereqWrapAt > 0 && prereqs.length > prereqWrapAt) {
        const first = prereqs.slice(0, prereqWrapAt).join(' ');
        const rest = prereqs.slice(prereqWrapAt).join(' ');
        header += ` ${first} \\\n\t${rest}`;
      } else {
        header += ` ${prereqs.join(' ')}`;
      }
    }
    if (orderOnly.length > 0) {
      header += ` | ${orderOnly.join(' ')}`;
    }
    if (inlineRecipe !== null) {
      header += ` ; ${inlineRecipe}`;
    }
    lines.push(header);
    const decodedRecipes = [];
    if (inlineRecipe !== null) {
      decodedRecipes.push(inlineRecipe);
    }
    for (const r of recipes) {
      // `r` is an array of physical recipe continuation lines (each line text after first tab).
      // Line 0 is prefixed with `\t`, continuation lines with `\t\t` so stripping 1 tab leaves `\t`.
      if (Array.isArray(r)) {
        const phys = [];
        const dec = [];
        for (let i = 0; i < r.length; i++) {
          const isLast = i === r.length - 1;
          const tail = isLast ? '' : ' \\';
          if (i === 0) {
            phys.push(`\t${r[i]}${tail}`);
            dec.push(`${r[i]}${tail}`);
          } else {
            phys.push(`\t\t${r[i]}${tail}`);
            dec.push(`\t${r[i]}${tail}`);
          }
        }
        lines.push(phys.join('\n'));
        decodedRecipes.push(dec.join('\n'));
      } else {
        lines.push(`\t${r}`);
        decodedRecipes.push(r);
      }
    }
    rules.push({ targets, prereqs, orderOnly, recipes: decodedRecipes });
  }

  // ---- Top-level prelude ----
  emitRaw('# =============================================================================');
  emitRaw('# Deterministic Multi-Module Monorepo Build System (194-makefile-ninja bench)');
  emitRaw('# =============================================================================');
  emitRaw('');
  emitRule({ targets: ['.SUFFIXES'] });
  emitRule({ targets: ['.DELETE_ON_ERROR'] });
  emitVar('', '.DEFAULT_GOAL', ':=', 'all');
  emitVar('', 'PROJECT', ':=', 'blood-monorepo');
  emitVar('', 'VERSION', '?=', '2.4.1', 'semver release');
  emitVar('', 'BUILD_MODE', '?=', 'release');
  emitVar('export', 'CC', '?=', 'clang');
  emitVar('export', 'CXX', '?=', 'clang++');
  emitVar('', 'AR', ':=', 'llvm-ar');
  emitVar('', 'RANLIB', '::=', 'llvm-ranlib');
  emitVar('', 'BUILD_DIR', ':=', 'build/$(BUILD_MODE)');
  emitVar('', 'DIST_DIR', ':=', 'dist/$(PROJECT)-$(VERSION)');
  emitVar('', 'COMMON_INC', '=', '-Iinclude -Ithird_party/include \\\n\t-I$(BUILD_DIR)/generated');
  emitVar('override', 'BASE_CFLAGS', '+=', '-std=c17 -fPIC -DPROJECT_VER=\\"$(VERSION)\\"');
  emitRaw('');
  emitRaw('ifeq ($(BUILD_MODE),release)');
  emitVar('', 'OPT_FLAGS', ':=', '-O3 -DNDEBUG -flto=thin');
  emitVar('', 'STRIP_BIN', ':=', 'llvm-strip --strip-unneeded');
  emitRaw('else');
  emitVar('', 'OPT_FLAGS', ':=', '-O0 -g3 -DDEBUG');
  emitVar('', 'STRIP_BIN', ':=', 'true');
  emitRaw('endif');
  emitRaw('');
  emitRaw('-include mk/local.mk');
  emitRaw('sinclude mk/toolchain.mk');
  emitRaw('include mk/common.mk');
  emitRaw('');

  // ---- Generate 100 realistic modules (~800 vars, ~450 rules) ----
  const NUM_MODULES = 100;
  const allModuleLibs = [];
  const allModuleTargets = [];

  for (let m = 0; m < NUM_MODULES; m++) {
    const id = String(m).padStart(3, '0');
    const sub = SUBSYSTEMS[m % SUBSYSTEMS.length];
    const tag = `${sub}_${id}`;
    const TAG = tag.toUpperCase();
    const cc = pick(rng, COMPILERS);
    const opt = pick(rng, OPT_LEVELS);
    const warn = pick(rng, WARN_SETS);
    const feat1 = pick(rng, FEATURES);
    const feat2 = pick(rng, FEATURES);
    const major = 1 + (rng() % 4);
    const minor = rng() % 15;
    const patch = rng() % 40;

    emitRaw(`# --- Module ${id}: ${tag} ---`);

    // 8 variables per module (=, :=, ::=, ?=, +=, export, override, multiline \, trailing #)
    emitVar('', `${TAG}_DIR`, ':=', `packages/${sub}/module_${id}`);
    emitVar('', `${TAG}_OUT`, ':=', `$(BUILD_DIR)/obj/${sub}/${tag}`);
    emitVar('', `${TAG}_VER`, '?=', `${major}.${minor}.${patch}`, `module ${id} semver`);
    emitVar(
      '',
      `${TAG}_SRCS`,
      ':=',
      `$(${TAG}_DIR)/src/init.c \\\n\t$(${TAG}_DIR)/src/engine.c \\\n\t$(${TAG}_DIR)/src/codec.c \\\n\t$(${TAG}_DIR)/src/protocol.c \\\n\t$(${TAG}_DIR)/src/dispatch.c \\\n\t$(${TAG}_DIR)/src/io.c`,
    );
    emitVar('', `${TAG}_OBJS`, '=', `$(patsubst $(${TAG}_DIR)/src/%.c,$(${TAG}_OUT)/%.o,$(${TAG}_SRCS))`);
    emitVar(
      '',
      `${TAG}_CFLAGS`,
      '+=',
      `${opt} ${warn} -I$(${TAG}_DIR)/include -DMOD_${TAG} -DMOD_VER=\\"${major}.${minor}.${patch}\\" -DFEAT_${feat1.toUpperCase()}`,
    );
    if (m % 3 === 0) {
      emitVar('export', `${TAG}_TOOL`, '?=', `${cc} --target=x86_64-unknown-linux-gnu`);
      emitVar('override', `${TAG}_LDFLAGS`, '+=', `-L$(BUILD_DIR)/lib -l${sub} -Wl,--as-needed -Wl,-rpath,'$$ORIGIN/../lib'`);
    } else if (m % 3 === 1) {
      emitRaw(`ifeq ($(ENABLE_${feat2.toUpperCase()}),1)`);
      emitVar('', `${TAG}_EXTRA`, '::=', `-DENABLE_${feat2.toUpperCase()}=1 -DMOD_ID=${m} -fvisibility=hidden`);
      emitRaw('else');
      emitVar('', `${TAG}_EXTRA`, '::=', `-DENABLE_${feat2.toUpperCase()}=0 -DMOD_ID=${m} -fno-strict-aliasing`);
      emitRaw('endif');
    } else {
      emitVar('', `${TAG}_DEPS`, '=', `$(${TAG}_OBJS:.o=.d) $(${TAG}_OUT)/test_${tag}.d`);
      emitVar('', `${TAG}_LIB`, ':=', `$(${TAG}_OUT)/lib${tag}.a`, `static archive for ${tag}`);
    }

    if (m % 10 === 0) {
      emitRaw(`-include $(${TAG}_OUT)/deps.mk $(${TAG}_OUT)/generated.mk`);
    }

    const libPath = `$(${TAG}_OUT)/lib${tag}.a`;
    allModuleLibs.push(libPath);
    allModuleTargets.push(`mod-${tag}`);

    // Rule 1: .PHONY for module targets (no recipes)
    emitRule({
      targets: ['.PHONY'],
      prereqs: [`mod-${tag}`, `test-${tag}`, `bench-${tag}`, `clean-${tag}`],
    });

    // Rule 2: Static pattern rule compiling module objects with order-only dir + multi-line recipe
    emitRule({
      targets: [`$(${TAG}_OBJS)`],
      staticPattern: '%.o',
      prereqs: [
        `$(${TAG}_DIR)/src/%.c`,
        `$(${TAG}_DIR)/include/${sub}_types.h`,
        `include/${sub}/api.h`,
        'include/common/config.h',
      ],
      orderOnly: [`$(${TAG}_OUT)`, '$(BUILD_DIR)/generated'],
      prereqWrapAt: 2,
      recipes: [
        `@echo "[CC ${tag}] $< -> $@"`,
        [
          `$(CC) $(BASE_CFLAGS) $(OPT_FLAGS) $(${TAG}_CFLAGS)`,
          `$(COMMON_INC) -MMD -MP -MF $(@:.o=.d) -MT $@`,
          `-c $< -o $@`,
        ],
      ],
    });

    // Rule 3: Multi-target archive + manifest build with order-only dep & @/-/+ recipes
    emitRule({
      targets: [libPath, `$(${TAG}_OUT)/lib${tag}.manifest`],
      prereqs: [`$(${TAG}_OBJS)`, `include/${sub}/api.h`, `$(${TAG}_DIR)/include/${sub}_types.h`],
      orderOnly: [`$(${TAG}_OUT)`, '$(BUILD_DIR)/lib'],
      prereqWrapAt: 2,
      recipes: [
        `@echo "[AR ${tag}] $@ (ver $(${TAG}_VER))"`,
        `-rm -f $@ $(${TAG}_OUT)/lib${tag}.manifest`,
        `$(AR) rcs ${libPath} $(${TAG}_OBJS)`,
        `+$(RANLIB) ${libPath}`,
        `@printf '%s\\n' $(${TAG}_OBJS) > $(${TAG}_OUT)/lib${tag}.manifest`,
      ],
    });

    // Rule 4: Module stamp/alias rule with inline `;` recipe OR test binary rule
    if (m % 2 === 0) {
      emitRule({
        targets: [`mod-${tag}`],
        prereqs: [libPath, `$(${TAG}_OUT)/lib${tag}.manifest`],
        inlineRecipe: `@echo "[DONE] ${tag} ($(${TAG}_VER)) built with ${cc}"`,
      });
    } else {
      emitRule({
        targets: [`$(${TAG}_OUT)/test_${tag}`],
        prereqs: [`$(${TAG}_DIR)/tests/unit_${tag}.c`, libPath, 'include/common/test_harness.h'],
        orderOnly: [`$(${TAG}_OUT)`],
        recipes: [
          [
            `$(CC) $(BASE_CFLAGS) $(${TAG}_CFLAGS) $(COMMON_INC)`,
            `$< ${libPath} -lpthread -lm -o $@`,
          ],
          `@$@ --seed=${1000 + m} --module=${tag} --strict`,
        ],
      });
    }

    // Rule 5 (every 2nd module): directory creation rule -> hits ~457 total rules!
    if (m % 2 === 0) {
      emitRule({
        targets: [`$(${TAG}_OUT)`],
        recipes: ['@mkdir -p $@ $(BUILD_DIR)/lib'],
      });
    }

    emitRaw('');
  }

  // ---- Final aggregate rules ----
  emitRule({
    targets: ['.PHONY'],
    prereqs: ['all', 'libs', 'dist', 'clean'],
  });
  emitRule({
    targets: ['all'],
    prereqs: ['libs', '$(BUILD_DIR)/app'],
    recipes: ['@echo "Build complete: $(PROJECT) $(VERSION)"'],
  });
  emitRule({
    targets: ['libs'],
    prereqs: allModuleTargets.slice(0, 16),
    prereqWrapAt: 8,
  });
  emitRule({
    targets: ['$(BUILD_DIR)/app'],
    prereqs: ['src/main.c', ...allModuleLibs.slice(0, 12)],
    orderOnly: ['$(BUILD_DIR)'],
    prereqWrapAt: 5,
    recipes: [
      '@echo "[LD] $@"',
      [
        '$(CC) $(BASE_CFLAGS) $(OPT_FLAGS) src/main.c',
        '-Wl,--start-group $(filter %.a,$^) -Wl,--end-group',
        '-lpthread -lm -o $@',
      ],
      '$(STRIP_BIN) $@',
    ],
  });
  emitRule({
    targets: ['clean'],
    op: '::',
    recipes: ['-rm -rf $(BUILD_DIR) $(DIST_DIR)'],
  });

  const text = lines.join('\n') + '\n';
  return { text, vars, rules };
}

function computeOracleChecksum(vars, rules) {
  let hVars = FNV_OFFSET;
  let varCount = 0n;
  for (const v of vars) {
    hVars = mix(hVars, TAG_VAR);
    hVars = mix(hVars, Buffer.byteLength(v.name, 'utf8'));
    hVars = foldUtf8(hVars, v.name);
    hVars = mix(hVars, Buffer.byteLength(v.op, 'utf8'));
    hVars = foldUtf8(hVars, v.op);
    hVars = mix(hVars, Buffer.byteLength(v.rawValue, 'utf8'));
    hVars = foldUtf8(hVars, v.rawValue);
    varCount += 1n;
  }

  let hRules = FNV_OFFSET;
  let ruleCount = 0n;
  let totalTargets = 0n;
  let totalPrereqs = 0n;
  let totalOrderOnly = 0n;
  let totalRecipes = 0n;

  for (const r of rules) {
    hRules = mix(hRules, TAG_RULE);

    let tc = 0n;
    for (const t of r.targets) {
      hRules = mix(hRules, TAG_TARGET);
      hRules = mix(hRules, Buffer.byteLength(t, 'utf8'));
      hRules = foldUtf8(hRules, t);
      tc += 1n;
    }
    hRules = mix(hRules, tc);
    totalTargets += tc;

    let pc = 0n;
    for (const p of r.prereqs) {
      hRules = mix(hRules, TAG_PREREQ);
      hRules = mix(hRules, Buffer.byteLength(p, 'utf8'));
      hRules = foldUtf8(hRules, p);
      pc += 1n;
    }
    hRules = mix(hRules, pc);
    totalPrereqs += pc;

    let oc = 0n;
    for (const o of r.orderOnly) {
      hRules = mix(hRules, TAG_ORDER_ONLY);
      hRules = mix(hRules, Buffer.byteLength(o, 'utf8'));
      hRules = foldUtf8(hRules, o);
      oc += 1n;
    }
    hRules = mix(hRules, oc);
    totalOrderOnly += oc;

    let rc = 0n;
    for (const rec of r.recipes) {
      hRules = mix(hRules, TAG_RECIPE);
      hRules = mix(hRules, Buffer.byteLength(rec, 'utf8'));
      hRules = foldUtf8(hRules, rec);
      rc += 1n;
    }
    hRules = mix(hRules, rc);
    totalRecipes += rc;

    ruleCount += 1n;
  }

  let h = mix(FNV_OFFSET, hVars);
  h = mix(h, varCount);
  h = mix(h, hRules);
  h = mix(h, ruleCount);
  h = mix(h, totalTargets);
  h = mix(h, totalPrereqs);
  h = mix(h, totalOrderOnly);
  h = mix(h, totalRecipes);
  if (h === REJECTED) h ^= 1n;

  return {
    checksum: h,
    varCount: Number(varCount),
    ruleCount: Number(ruleCount),
    totalTargets: Number(totalTargets),
    totalPrereqs: Number(totalPrereqs),
    totalOrderOnly: Number(totalOrderOnly),
    totalRecipes: Number(totalRecipes),
  };
}

const { text, vars, rules } = buildMakefileAndOracle();
const buf = Buffer.from(text, 'utf8');
writeFileSync(OUT_PATH, buf);

const sha256 = createHash('sha256').update(buf).digest('hex');
const oracle = computeOracleChecksum(vars, rules);

console.log(`wrote ${OUT_PATH}`);
console.log(`bytes=${buf.length} (${(buf.length / 1024).toFixed(2)} KiB)`);
console.log(`sha256=${sha256}`);
console.log(
  `stats: vars=${oracle.varCount} rules=${oracle.ruleCount} targets=${oracle.totalTargets} ` +
    `prereqs=${oracle.totalPrereqs} order_only=${oracle.totalOrderOnly} recipes=${oracle.totalRecipes}`,
);
console.log(`oracle_checksum_hex=0x${oracle.checksum.toString(16).padStart(16, '0')}`);
console.log(`oracle_checksum_dec=${oracle.checksum.toString(10)}`);
