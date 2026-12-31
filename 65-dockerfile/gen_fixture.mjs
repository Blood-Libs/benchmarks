#!/usr/bin/env node
// Deterministic fixture generator for 65-dockerfile benchmark (~90 KB).
// Generates 64 realistic multi-stage Dockerfiles separated by NUL (0x00) bytes.
// Zero Math.random(), zero wall-clock reads — 100% reproducible across runs.
// Compatible with both Blood `dockerfile` v0.1.0 and Rust `dockerfile-parser` 0.9.0.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(0x65d0cf1e);
const pick = (arr) => arr[Math.floor(rng() * arr.length)];
const randInt = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));

function fakeSha256(idx) {
  return createHash('sha256').update(`dockerfile-bench-digest-${idx}`).digest('hex');
}

const SERVICES = [
  'billing-api', 'auth-gateway', 'order-worker', 'search-indexer',
  'metrics-collector', 'feed-aggregator', 'image-proxy', 'edge-router',
  'webhook-relay', 'report-engine', 'ledger-sync', 'notify-mailer',
  'catalog-cache', 'session-store', 'audit-ingester', 'scheduler-core',
];

const REGISTRIES = [
  null,
  'ghcr.io',
  'docker.io',
  'registry.internal.corp:5000',
  'localhost:5000',
  'gcr.io',
  'public.ecr.aws',
];

const PLATFORMS = ['linux/amd64', 'linux/arm64', 'linux/arm/v7'];
const REGIONS = ['us-east-1', 'eu-west-1', 'sa-east-1', 'ap-northeast-1'];
const LOG_LEVELS = ['info', 'warn', 'debug', 'error'];
const USERS = ['appuser:appgroup', '10001:10001', 'nobody', 'svc:svc', '65532:65532'];
const SIGNALS = ['SIGTERM', 'SIGINT', 'SIGQUIT', 'SIGUSR1'];

function fmtImage(reg, repo, tag, digest) {
  let s = reg ? `${reg}/${repo}` : repo;
  if (digest) {
    s += `@sha256:${digest}`;
  } else if (tag) {
    s += `:${tag}`;
  }
  return s;
}

function buildRustDockerfile(i) {
  const svc = SERVICES[i % SERVICES.length];
  const ver = `2.${randInt(0, 9)}.${randInt(0, 29)}`;
  const rustVer = pick(['1.82-alpine', '1.83-bookworm', '1.84-slim', '1.85-alpine']);
  const plat = pick(PLATFORMS);
  const reg = pick(REGISTRIES);
  const useDigest = i % 3 === 0;
  const baseImg = fmtImage(reg, 'library/rust', useDigest ? null : rustVer, useDigest ? fakeSha256(i * 10 + 1) : null);
  const runReg = pick(REGISTRIES);
  const runtimeImg = i % 2 === 0
    ? 'scratch'
    : fmtImage(runReg, 'distroless/cc-debian12', 'nonroot', null);
  const port = 8000 + (i % 90);
  const metricsPort = 9000 + (i % 90);
  const logLvl = pick(LOG_LEVELS);
  const user = pick(USERS);
  const sig = pick(SIGNALS);

  return [
    `# Service: ${svc} (Rust multi-stage release build #${i})`,
    `ARG RUST_PROFILE=release`,
    `ARG APP_VERSION="${ver}"`,
    `ARG GIT_COMMIT`,
    ``,
    `FROM --platform=${plat} ${baseImg} AS chef`,
    `WORKDIR /workspace`,
    `ENV CARGO_TERM_COLOR=always \\`,
    `    # disable incremental compilation in CI`,
    `    CARGO_INCREMENTAL=0 \\`,
    `    RUST_BACKTRACE="1"`,
    `RUN set -eux && \\`,
    `    # install native toolchain helpers`,
    `    apk add --no-cache musl-dev pkgconfig openssl-dev && \\`,
    `    mkdir -p /workspace/src /workspace/target`,
    ``,
    `FROM chef AS planner`,
    `COPY Cargo.toml Cargo.lock ./`,
    `COPY src/main.rs src/lib.rs ./src/`,
    `RUN cargo fetch --locked`,
    ``,
    `FROM chef AS builder`,
    `ARG RUST_PROFILE`,
    `ARG APP_VERSION`,
    `COPY --from=planner /workspace/Cargo.toml /workspace/Cargo.lock ./`,
    `COPY --chown=0:0 src ./src`,
    `COPY benches ./benches`,
    `RUN cargo build --profile release --locked --bin ${svc} && \\`,
    `    strip /workspace/target/release/${svc}`,
    ``,
    `FROM ${runtimeImg} AS runtime`,
    `LABEL org.opencontainers.image.title="${svc}" \\`,
    `      org.opencontainers.image.version="${ver}" \\`,
    `      org.opencontainers.image.vendor="NerdOps" \\`,
    `      com.example.tier=backend`,
    `ENV SERVICE_NAME=${svc} \\`,
    `    LOG_LEVEL="${logLvl}" \\`,
    `    HTTP_PORT=${port}`,
    `WORKDIR /app`,
    `COPY --from=builder --chown=10001:10001 /workspace/target/release/${svc} /app/server`,
    `COPY --from=0 /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt`,
    `EXPOSE ${port}/tcp ${metricsPort}/tcp`,
    `USER ${user}`,
    `STOPSIGNAL ${sig}`,
    `ENTRYPOINT ["/app/server"]`,
    `CMD ["--bind", "0.0.0.0:${port}", "--log-level", "${logLvl}"]`,
  ].join('\n');
}

function buildGoDockerfile(i) {
  const svc = SERVICES[(i + 3) % SERVICES.length];
  const ver = `1.${randInt(1, 18)}.${randInt(0, 15)}`;
  const goVer = pick(['1.22-alpine3.20', '1.23-alpine3.20', '1.24-bookworm']);
  const reg = pick(REGISTRIES);
  const builderImg = fmtImage(reg, 'golang', goVer, null);
  const useScratch = i % 2 === 1;
  const runImg = useScratch
    ? 'scratch'
    : fmtImage(null, 'alpine', null, fakeSha256(i * 10 + 2));
  const port = 7000 + (i % 100);
  const region = pick(REGIONS);

  return [
    `# Go microservice Dockerfile for ${svc} (#${i})`,
    `ARG GO_ARCH=amd64`,
    `ARG BUILD_TAG=v${ver}`,
    ``,
    `FROM ${builderImg} AS deps`,
    `WORKDIR /src`,
    `ENV CGO_ENABLED=0 GOOS=linux GOARCH=amd64`,
    `COPY go.mod go.sum ./`,
    `RUN go mod download && go mod verify`,
    ``,
    `FROM deps AS build`,
    `ARG BUILD_TAG`,
    `COPY cmd ./cmd`,
    `COPY internal ./internal`,
    `COPY pkg ./pkg`,
    `RUN go vet ./... && \\`,
    `    # compile static binary with stripped symbols`,
    `    go build -trimpath -ldflags="-s -w -X main.version=${ver}" -o /out/${svc} ./cmd/${svc}`,
    ``,
    `FROM ${runImg} AS final`,
    `LABEL maintainer="platform@example.org" \\`,
    `      service.name="${svc}" \\`,
    `      service.region="${region}"`,
    `ENV APP_ENV production`,
    `ENV REGION=${region} LISTEN_ADDR=":${port}"`,
    `WORKDIR /srv`,
    `COPY --from=build /out/${svc} /srv/${svc}`,
    `COPY --from=deps /src/go.mod /srv/go.mod`,
    `EXPOSE ${port}`,
    `VOLUME ["/srv/data", "/srv/cache"]`,
    `HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD ["/srv/${svc}", "health"]`,
    `USER 65532:65532`,
    `ENTRYPOINT ["/srv/${svc}"]`,
    `CMD ["serve", "--port", "${port}"]`,
  ].join('\n');
}

function buildNodeDockerfile(i) {
  const svc = SERVICES[(i + 6) % SERVICES.length];
  const ver = `3.${randInt(0, 12)}.${randInt(0, 20)}`;
  const nodeVer = pick(['20-alpine3.20', '22-alpine3.20', '22-bookworm-slim']);
  const reg = pick(REGISTRIES);
  const baseImg = fmtImage(reg, 'node', nodeVer, null);
  const port = 3000 + (i % 50);
  const logLvl = pick(LOG_LEVELS);

  return [
    `# Node.js TypeScript service ${svc} (#${i})`,
    `ARG NODE_ENV=production`,
    `ARG RELEASE_SHA`,
    ``,
    `FROM ${baseImg} AS base`,
    `WORKDIR /usr/src/app`,
    `ENV NODE_ENV=production \\`,
    `    NPM_CONFIG_LOGLEVEL=warn \\`,
    `    NEXT_TELEMETRY_DISABLED="1"`,
    `RUN ["corepack", "enable"]`,
    ``,
    `FROM base AS prod_deps`,
    `COPY package.json pnpm-lock.yaml ./`,
    `RUN pnpm install --prod --frozen-lockfile`,
    ``,
    `FROM base AS build_stage`,
    `ARG RELEASE_SHA`,
    `COPY package.json pnpm-lock.yaml tsconfig.json ./`,
    `COPY src ./src`,
    `COPY public ./public`,
    `RUN pnpm install --frozen-lockfile && \\`,
    `    # typecheck and bundle`,
    `    pnpm run typecheck && \\`,
    `    pnpm run build`,
    ``,
    `FROM base AS runner`,
    `LABEL org.opencontainers.image.title="${svc}" \\`,
    `      org.opencontainers.image.version="${ver}" \\`,
    `      com.example.runtime="nodejs"`,
    `ENV PORT=${port} LOG_LEVEL=${logLvl} HOSTNAME="0.0.0.0"`,
    `COPY --from=prod_deps --chown=node:node /usr/src/app/node_modules ./node_modules`,
    `COPY --from=build_stage --chown=node:node /usr/src/app/dist ./dist`,
    `COPY --from=build_stage /usr/src/app/package.json ./package.json`,
    `EXPOSE ${port}/tcp`,
    `USER node`,
    `SHELL ["/bin/sh", "-c"]`,
    `CMD ["node", "dist/server.js"]`,
  ].join('\n');
}

function buildPythonDockerfile(i) {
  const svc = SERVICES[(i + 9) % SERVICES.length];
  const ver = `0.${randInt(4, 24)}.${randInt(0, 12)}`;
  const pyVer = pick(['3.11-slim-bookworm', '3.12-slim-bookworm', '3.13-alpine']);
  const plat = pick(PLATFORMS);
  const reg = pick(REGISTRIES);
  const baseImg = fmtImage(reg, 'python', pyVer, null);
  const port = 5000 + (i % 80);
  const workers = randInt(2, 8);

  return [
    `# Python wheel builder + slim runtime for ${svc} (#${i})`,
    `ARG PIP_INDEX_URL="https://pypi.org/simple"`,
    `ARG APP_VER=${ver}`,
    ``,
    `FROM --platform=${plat} ${baseImg} AS wheels`,
    `ARG PIP_INDEX_URL`,
    `WORKDIR /build`,
    `ENV PYTHONDONTWRITEBYTECODE=1 \\`,
    `    PYTHONUNBUFFERED=1 \\`,
    `    PIP_NO_CACHE_DIR="1"`,
    `COPY pyproject.toml requirements.txt ./`,
    `RUN pip wheel --no-cache-dir --wheel-dir /wheels -r requirements.txt && \\`,
    `    ls -la /wheels`,
    ``,
    `FROM ${baseImg} AS runtime`,
    `ARG APP_VER`,
    `LABEL app.name="${svc}" app.version="${ver}" app.lang="python"`,
    `ENV APP_WORKERS=${workers} \\`,
    `    APP_PORT=${port} \\`,
    `    PYTHONPATH="/opt/app"`,
    `WORKDIR /opt/app`,
    `COPY --from=wheels /wheels /tmp/wheels`,
    `COPY requirements.txt ./`,
    `RUN pip install --no-cache-dir --no-index --find-links=/tmp/wheels -r requirements.txt && \\`,
    `    # remove temporary wheel directory`,
    `    rm -rf /tmp/wheels`,
    `COPY app ./app`,
    `ADD config/defaults.toml /opt/app/config/defaults.toml`,
    `EXPOSE ${port}`,
    `USER 1000:1000`,
    `STOPSIGNAL SIGINT`,
    `ENTRYPOINT ["gunicorn", "--workers", "${workers}"]`,
    `CMD ["--bind", "0.0.0.0:${port}", "app.wsgi:application"]`,
  ].join('\n');
}

function buildJavaDockerfile(i) {
  const svc = SERVICES[(i + 12) % SERVICES.length];
  const ver = `4.${randInt(0, 7)}.${randInt(0, 19)}`;
  const reg = pick(REGISTRIES);
  const jdkImg = fmtImage(reg, 'eclipse-temurin', '21-jdk-alpine', null);
  const jreImg = fmtImage(null, 'eclipse-temurin', null, fakeSha256(i * 10 + 5));
  const port = 8080 + (i % 40);
  const heap = pick(['256m', '512m', '1024m']);

  return [
    `# Java Spring/Micronaut service ${svc} (#${i})`,
    `ARG MAVEN_OPTS="-Xmx512m"`,
    `ARG ARTIFACT_VERSION=${ver}`,
    ``,
    `FROM ${jdkImg} AS build`,
    `ARG MAVEN_OPTS`,
    `WORKDIR /project`,
    `COPY pom.xml mvnw ./`,
    `COPY .mvn ./.mvn`,
    `RUN ./mvnw dependency:go-offline -B`,
    `COPY src ./src`,
    `RUN ./mvnw package -DskipTests -B && \\`,
    `    cp target/${svc}-${ver}.jar /project/app.jar`,
    ``,
    `FROM ${jreImg} AS runtime`,
    `LABEL org.opencontainers.image.title="${svc}" \\`,
    `      org.opencontainers.image.version="${ver}"`,
    `ENV JAVA_TOOL_OPTIONS="-Xms${heap} -Xmx${heap} -XX:+UseG1GC"`,
    `ENV SERVER_PORT=${port}`,
    `WORKDIR /opt/service`,
    `COPY --from=0 /project/app.jar /opt/service/app.jar`,
    `EXPOSE ${port}/tcp`,
    `USER 1001:1001`,
    `CMD java -jar /opt/service/app.jar --server.port=${port}`,
  ].join('\n');
}

const BUILDERS = [
  buildRustDockerfile,
  buildGoDockerfile,
  buildNodeDockerfile,
  buildPythonDockerfile,
  buildJavaDockerfile,
];

const NUM_DOCS = 64;
const docs = [];
for (let i = 0; i < NUM_DOCS; i++) {
  const fn = BUILDERS[i % BUILDERS.length];
  docs.push(fn(i));
}

const fixtureBuf = Buffer.from(docs.join('\0'), 'utf8');
writeFileSync(OUT_PATH, fixtureBuf);

// --- Independent JS Oracle implementing exact same FNV-1a checksum as kernel.blood & kernel.rs ---
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK = (1n << 64n) - 1n;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK;
  }
  return h;
}

function foldStr(h, s) {
  const b = Buffer.from(s, 'utf8');
  return foldBytes(mix(h, b.length), b);
}

function foldOptStr(h, s) {
  if (s === null || s === undefined) return mix(h, 0);
  return foldStr(mix(h, 1), s);
}

function trimAsciiWs(s) {
  let lo = 0;
  let hi = s.length;
  while (lo < hi && (s[lo] === ' ' || s[lo] === '\t' || s[lo] === '\r' || s[lo] === '\n')) lo++;
  while (hi > lo && (s[hi - 1] === ' ' || s[hi - 1] === '\t' || s[hi - 1] === '\r' || s[hi - 1] === '\n')) hi--;
  return s.slice(lo, hi);
}

const KIND_MAP = {
  FROM: 0, ARG: 1, ENV: 2, LABEL: 3, RUN: 4, COPY: 5, CMD: 6, ENTRYPOINT: 7,
  WORKDIR: 8, EXPOSE: 9, USER: 10, ADD: 11, VOLUME: 12, STOPSIGNAL: 13, HEALTHCHECK: 14, SHELL: 15,
};

function parseImageRef(raw) {
  let registry = null;
  let rest = raw;
  const slash = raw.indexOf('/');
  if (slash > 0) {
    const first = raw.slice(0, slash);
    if (first === 'localhost' || first.includes('.') || first.includes(':')) {
      registry = first;
      rest = raw.slice(slash + 1);
    }
  }
  let digest = null;
  let tag = null;
  let repo = rest;
  const at = rest.indexOf('@');
  if (at >= 0) {
    repo = rest.slice(0, at);
    digest = rest.slice(at + 1);
  } else {
    const colon = rest.indexOf(':');
    if (colon >= 0) {
      repo = rest.slice(0, colon);
      tag = rest.slice(colon + 1);
    }
  }
  return { registry, repository: repo, tag, digest };
}

function unquoteSimple(s) {
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).replace(/\\(.)/g, (_, c) => (c === 'n' ? '\n' : c === 't' ? '\t' : c === 'r' ? '\r' : c));
  }
  return s;
}

function splitTokens(text) {
  const out = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    while (i < n && (text[i] === ' ' || text[i] === '\t')) i++;
    if (i >= n) break;
    let tok = '';
    while (i < n && text[i] !== ' ' && text[i] !== '\t') {
      if (text[i] === '"' || text[i] === "'") {
        const q = text[i++];
        tok += q;
        while (i < n && text[i] !== q) {
          if (q === '"' && text[i] === '\\' && i + 1 < n) {
            tok += text[i] + text[i + 1];
            i += 2;
          } else {
            tok += text[i++];
          }
        }
        if (i < n) tok += text[i++];
      } else {
        tok += text[i++];
      }
    }
    out.push(tok);
  }
  return out;
}

function oracleParseDockerfile(src) {
  const lines = src.split('\n');
  const instructions = [];
  const globalArgs = [];
  let seenFrom = false;
  let i = 0;

  while (i < lines.length) {
    const trimmed = trimAsciiWs(lines[i]);
    if (trimmed === '' || trimmed.startsWith('#')) {
      i++;
      continue;
    }
    // Assemble logical line across `\` continuations, skipping `#` comment lines and blank lines inside continuations
    let logical = lines[i];
    i++;
    while (/\\[ \t]*$/.test(logical)) {
      logical = logical.replace(/\\[ \t]*$/, '');
      while (i < lines.length) {
        const t = trimAsciiWs(lines[i]);
        if (t === '' || t.startsWith('#')) {
          i++;
          continue;
        }
        logical += lines[i];
        i++;
        break;
      }
    }
    const m = logical.match(/^[ \t]*([A-Za-z]+)[ \t]+([\s\S]*)$/);
    if (!m) throw new Error(`Oracle failed to parse line: ${logical}`);
    const kw = m[1].toUpperCase();
    const argsRaw = m[2];
    const kind = KIND_MAP[kw];
    if (kind === undefined) throw new Error(`Unknown kw: ${kw}`);

    let ins = { kind, kw };
    if (kw === 'FROM') {
      seenFrom = true;
      const toks = splitTokens(argsRaw);
      const flags = [];
      let idx = 0;
      while (idx < toks.length && toks[idx].startsWith('--')) {
        const eq = toks[idx].indexOf('=');
        flags.push([toks[idx].slice(2, eq), toks[idx].slice(eq + 1)]);
        idx++;
      }
      const image_raw = toks[idx++];
      let alias = null;
      if (idx + 1 < toks.length && toks[idx].toUpperCase() === 'AS') {
        alias = toks[idx + 1];
      }
      ins = { kind, kw, flags, image_raw, image: parseImageRef(image_raw), alias };
    } else if (kw === 'ARG') {
      const t = trimAsciiWs(argsRaw);
      const eq = t.indexOf('=');
      const name = eq >= 0 ? t.slice(0, eq) : t;
      const def = eq >= 0 ? unquoteSimple(t.slice(eq + 1)) : null;
      if (!seenFrom) globalArgs.push({ name, def });
      ins = { kind, kw, name, def };
    } else if (kw === 'ENV') {
      const toks = splitTokens(argsRaw);
      const vars = [];
      if (toks[0].includes('=')) {
        for (const tok of toks) {
          const eq = tok.indexOf('=');
          vars.push([tok.slice(0, eq), trimAsciiWs(unquoteSimple(tok.slice(eq + 1)))]);
        }
      } else {
        const firstSp = argsRaw.search(/[ \t]/);
        const key = argsRaw.slice(0, firstSp);
        const val = trimAsciiWs(unquoteSimple(trimAsciiWs(argsRaw.slice(firstSp))));
        vars.push([key, val]);
      }
      ins = { kind, kw, vars };
    } else if (kw === 'LABEL') {
      const toks = splitTokens(argsRaw);
      const labels = [];
      if (toks[0].includes('=')) {
        for (const tok of toks) {
          const eq = tok.indexOf('=');
          labels.push([unquoteSimple(tok.slice(0, eq)), unquoteSimple(tok.slice(eq + 1))]);
        }
      } else {
        labels.push([unquoteSimple(toks[0]), unquoteSimple(toks[1])]);
      }
      ins = { kind, kw, labels };
    } else if (kw === 'COPY') {
      const toks = splitTokens(argsRaw);
      const flags = [];
      let idx = 0;
      while (idx < toks.length && toks[idx].startsWith('--')) {
        const eq = toks[idx].indexOf('=');
        flags.push([toks[idx].slice(2, eq), toks[idx].slice(eq + 1)]);
        idx++;
      }
      const paths = toks.slice(idx);
      const destination = paths.pop();
      ins = { kind, kw, flags, sources: paths, destination };
    } else if (kw === 'RUN' || kw === 'CMD' || kw === 'ENTRYPOINT') {
      const tr = trimAsciiWs(argsRaw);
      if (tr.startsWith('[')) {
        ins = { kind, kw, isExec: true, args: JSON.parse(tr) };
      } else {
        ins = { kind, kw, isExec: false, shell: tr };
      }
    }
    instructions.push(ins);
  }

  // Stages
  const stages = [];
  for (const ins of instructions) {
    if (ins.kw === 'FROM') {
      const lowImg = ins.image_raw.toLowerCase();
      let parent;
      if (lowImg === 'scratch') {
        parent = { type: 'scratch' };
      } else {
        const prev = stages.find((s) => s.name === lowImg);
        if (prev) {
          parent = { type: 'stage', idx: prev.index };
        } else {
          parent = { type: 'image', repo: ins.image.repository };
        }
      }
      const root = parent.type === 'stage' ? stages[parent.idx].root : parent;
      stages.push({
        index: stages.length,
        name: ins.alias ? ins.alias.toLowerCase() : null,
        instructions: [ins],
        parent,
        root,
      });
    } else if (stages.length > 0) {
      stages[stages.length - 1].instructions.push(ins);
    }
  }
  return { globalArgs, instructions, stages };
}

function oracleOneCall(buf) {
  const chunks = buf.toString('utf8').split('\0');
  let h = FNV_OFFSET;
  const counts = new Array(16).fill(0);
  let totalIns = 0;
  let totalStages = 0;

  for (const doc of chunks) {
    const df = oracleParseDockerfile(doc);
    h = mix(h, df.globalArgs.length);
    h = mix(h, df.instructions.length);
    totalIns += df.instructions.length;

    for (const ins of df.instructions) {
      counts[ins.kind]++;
      h = mix(h, ins.kind);
      if (ins.kind === 0) {
        h = foldStr(h, ins.image_raw);
        h = foldOptStr(h, ins.image.registry);
        h = foldStr(h, ins.image.repository);
        h = foldOptStr(h, ins.image.tag);
        h = foldOptStr(h, ins.image.digest);
        h = foldOptStr(h, ins.alias);
        h = mix(h, ins.flags.length);
        for (const [fn, fv] of ins.flags) {
          h = foldStr(h, fn);
          h = foldStr(h, fv);
        }
      } else if (ins.kind === 1) {
        h = foldStr(h, ins.name);
        h = foldOptStr(h, ins.def);
      } else if (ins.kind === 2) {
        h = mix(h, ins.vars.length);
        for (const [k, v] of ins.vars) {
          h = foldStr(h, k);
          h = foldStr(h, v);
        }
      } else if (ins.kind === 3) {
        h = mix(h, ins.labels.length);
        for (const [k, v] of ins.labels) {
          h = foldStr(h, k);
          h = foldStr(h, v);
        }
      } else if (ins.kind === 5) {
        h = mix(h, ins.flags.length);
        for (const [fn, fv] of ins.flags) {
          h = foldStr(h, fn);
          h = foldStr(h, fv);
        }
        h = mix(h, ins.sources.length);
        for (const s of ins.sources) h = foldStr(h, s);
        h = foldStr(h, ins.destination);
      } else if (ins.kind === 4 || ins.kind === 6 || ins.kind === 7) {
        if (ins.isExec) {
          h = mix(h, 1);
          h = mix(h, ins.args.length);
          for (const a of ins.args) h = foldStr(h, a);
        } else {
          h = mix(h, 0);
          h = foldStr(h, ins.shell);
        }
      }
    }

    h = mix(h, df.stages.length);
    totalStages += df.stages.length;
    for (const st of df.stages) {
      h = mix(h, st.index);
      h = foldOptStr(h, st.name);
      h = mix(h, st.instructions.length);
      for (const p of [st.parent, st.root]) {
        if (p.type === 'scratch') {
          h = mix(h, 0);
        } else if (p.type === 'stage') {
          h = mix(mix(h, 1), p.idx);
        } else {
          h = foldStr(mix(h, 2), p.repo);
        }
      }
    }
  }

  h = mix(h, chunks.length);
  h = mix(h, totalIns);
  h = mix(h, totalStages);
  for (let k = 0; k < 16; k++) h = mix(h, counts[k]);
  return { h, docs: chunks.length, totalIns, totalStages, counts };
}

const sha = createHash('sha256').update(fixtureBuf).digest('hex');
const res = oracleOneCall(fixtureBuf);
console.log(
  `65-dockerfile fixture.bin: ${fixtureBuf.length} bytes, ${res.docs} Dockerfiles, ${res.totalIns} instructions, ${res.totalStages} stages`
);
console.log(`SHA-256: ${sha}`);
console.log(`Oracle FNV-1a: 0x${res.h.toString(16).padStart(16, '0')} (${res.h.toString()})`);
console.log(`Kind counts: [${res.counts.join(', ')}]`);
