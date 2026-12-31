#!/usr/bin/env node
// Deterministic fixture generator for 61-purl-cpe benchmark:
//   - Block 1: 330 Package URLs (PURL 1.0 / ECMA-427) across 20 ecosystems
//   - Block 2: 260 NIST CPE 2.3 Formatted Strings (160 concrete assets + 100 wildcard patterns)
//   - Block 3: 240 CPE 2.3 Name Matching pairs (src_idx, tgt_idx) exercising Equal/Superset/Subset/Disjoint
//
// Binary container "PCPE" (16-byte LE header):
//   magic[4] = "PCPE"
//   num_purls: u32 LE (330)
//   num_cpes:  u32 LE (260)
//   num_pairs: u32 LE (240)
//   purls: num_purls * (u16 LE len + UTF-8 bytes)
//   cpes:  num_cpes  * (u16 LE len + UTF-8 bytes)
//   pairs: num_pairs * (u16 LE src_idx + u16 LE tgt_idx)
//
// Zero Math.random(), zero timestamps: 100% byte-for-byte deterministic.
// Includes an independent pure-JS PURL + NIST IR 7695/7696 oracle to verify 100% parity
// across Blood `purl_cpe` v0.1.0, Rust `packageurl` 0.7.1, and Rust `cpe-nistir` 0.1.0.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = (1n << 64n) - 1n;

function mix64(h, v) {
  return ((h ^ v) * FNV_PRIME) & MASK64;
}

function foldBytes64(h0, buf) {
  let h = h0;
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldStr64(h0, s) {
  const buf = Buffer.from(s, "utf8");
  return foldBytes64(mix64(h0, BigInt(buf.length)), buf);
}

function foldOptStr64(h0, opt) {
  if (opt === null || opt === undefined) {
    return mix64(h0, 0n);
  }
  return foldStr64(mix64(h0, 1n), opt);
}

// ============================================================================
// 1. PURL Fixture Generation (320 realistic PURLs across 20 ecosystems)
// ============================================================================

function generatePurls() {
  const purls = [];

  // 1. cargo (30)
  const cargoPkgs = [
    ["serde", "1.0.219", "", ""],
    ["tokio", "1.42.0", "checksum=sha256:0123456789abcdef%2Csha512:fedcba9876543210", ""],
    ["clap", "4.5.23", "", "clap_derive/src/lib.rs"],
    ["reqwest", "0.12.9", "vcs_url=git%2Bhttps://github.com/seanmonstar/reqwest", ""],
    ["openssl-sys", "0.9.104", "", "build/find_normal.rs"],
    ["wasm-bindgen", "0.2.100", "vcs_url=git+https://github.com/rustwasm/wasm-bindgen", "crates/macro"],
    ["hyper", "1.5.1", "checksum=sha256:aabbccddeeff0011", ""],
    ["axum", "0.8.1", "", "axum/src/routing"],
    ["regex", "1.11.1", "repository_url=https://crates.io", ""],
    ["serde_json", "1.0.135", "", ""],
    ["thiserror", "2.0.11", "", ""],
    ["anyhow", "1.0.95", "", ""],
    ["tracing", "0.1.41", "vcs_url=git+https://github.com/tokio-rs/tracing@v0.1.41", "tracing-core"],
    ["sqlx", "0.8.3", "checksum=sha256:1122334455667788", "sqlx-postgres"],
    ["rayon", "1.10.0", "", ""],
  ];
  for (let i = 0; i < cargoPkgs.length; i++) {
    const [name, ver, q, sp] = cargoPkgs[i];
    const ty = i % 3 === 0 ? "Cargo" : "cargo";
    const slashes = i % 5 === 0 ? "///" : "";
    purls.push(`pkg:${slashes}${ty}/${name}@${ver}${q ? "?" + q : ""}${sp ? "#" + sp : ""}`);
    // Second variant: versionless or with extra qualifier/subpath
    if (i % 2 === 0) {
      purls.push(`pkg:cargo/${name}@${ver}+build.${i + 1}?Z_tag=rel&Arch=x86_64`);
    } else {
      purls.push(`pkg:cargo/${name}?download_url=https://static.crates.io/crates/${name}/${name}-${ver}.crate`);
    }
  }

  // 2. npm (35) — lowercase names for 100% Blood/packageurl parity, scoped & unscoped
  const npmScoped = [
    ["@babel", "core", "7.26.0", "vcs_url=git+https://github.com/babel/babel", "packages/babel-core"],
    ["@types", "node", "22.10.2", "", ""],
    ["@angular", "compiler", "19.0.5", "checksum=sha512:9f86d081884c7d65", "fesm2022"],
    ["@aws-sdk", "client-s3", "3.712.0", "repository_url=https://registry.npmjs.org", ""],
    ["@opentelemetry", "api", "1.9.0", "", "build/esm"],
    ["@tanstack", "react-query", "5.62.7", "", ""],
    ["@nestjs", "common", "10.4.15", "vcs_url=git+https://github.com/nestjs/nest@v10.4.15", ""],
    ["@prisma", "client", "6.1.0", "", "runtime"],
    ["@eslint", "js", "9.17.0", "", ""],
    ["@sveltejs", "kit", "2.15.1", "", "src/runtime"],
  ];
  for (let i = 0; i < npmScoped.length; i++) {
    const [scope, name, ver, q, sp] = npmScoped[i];
    const encScope = i % 2 === 0 ? scope.replace("@", "%40") : scope;
    purls.push(`pkg:npm/${encScope}/${name}@${ver}${q ? "?" + q : ""}${sp ? "#" + sp : ""}`);
    purls.push(`pkg:NPM/${encScope}/${name}@${ver}-beta.${i}?Registry=npmjs&Arch=any`);
  }
  const npmPlain = [
    "express@4.21.2",
    "lodash@4.17.21?checksum=sha256:abcdef0123456789",
    "react@19.0.0#cjs/react.production.js",
    "typescript@5.7.2",
    "vite@6.0.6?vcs_url=git+https://github.com/vitejs/vite",
    "zod@3.24.1",
    "webpack@5.97.1#lib/Compiler.js",
    "axios@1.7.9",
    "next@15.1.3",
    "esbuild@0.24.2?os=linux&arch=arm64",
    "rollup@4.29.1",
    "tailwindcss@4.0.0-beta.8",
    "drizzle-orm@0.38.3",
    "better-auth@1.1.5",
    "playwright-core@1.49.1#/./lib/../lib/client",
  ];
  for (const item of npmPlain) {
    purls.push(`pkg:npm/${item}`);
  }

  // 3. pypi (35) — mixed-case + single underscores (no dots/double-seps), lowercase versions
  const pypiPkgs = [
    ["Django_Rest", "3.15.2", "file_name=djangorest-3.15.2-py3-none-any.whl", "rest_framework/views.py"],
    ["Flask_SQLAlchemy", "3.1.1", "", ""],
    ["PyYAML", "6.0.2", "checksum=sha256:554433221100ffeedd", ""],
    ["Requests_Toolbelt", "1.0.0", "vcs_url=git+https://github.com/requests/toolbelt", ""],
    ["Scikit_Learn", "1.6.0", "arch=x86_64&os=manylinux", "sklearn/linear_model"],
    ["Typing_Extensions", "4.12.2", "", ""],
    ["Pydantic_Core", "2.27.2", "download_url=https://files.pythonhosted.org/packages/pydantic_core-2.27.2.whl", ""],
    ["Cryptography", "44.0.0", "", "src/cryptography/hazmat"],
    ["FastAPI", "0.115.6", "", ""],
    ["NumPy", "2.2.1", "checksum=sha256:9988776655443322%2Cmd5:11223344", ""],
    ["SQLAlchemy", "2.0.36", "", ""],
    ["Boto3", "1.35.90", "", ""],
    ["Urllib3", "2.3.0", "", "src/urllib3/util"],
    ["Jinja2", "3.1.5", "", ""],
    ["Celery_Beat", "2.7.0", "repository_url=https://pypi.org/simple", ""],
    ["Pillow_SIMD", "10.4.0", "", ""],
    ["PyTorch_Lightning", "2.5.0", "", ""],
    ["AsyncPG", "0.30.0", "", ""],
  ];
  for (let i = 0; i < pypiPkgs.length; i++) {
    const [name, ver, q, sp] = pypiPkgs[i];
    const ty = i % 2 === 0 ? "PYPI" : "pypi";
    purls.push(`pkg:${ty}/${name}@${ver}${q ? "?" + q : ""}${sp ? "#" + sp : ""}`);
    if (i < 17) {
      purls.push(`pkg:pypi/${name}@${ver}rc${(i % 3) + 1}?Distro=manylinux_2_28&File_Name=${name.toLowerCase()}.tar.gz`);
    }
  }

  // 4. maven (35)
  const mavenPkgs = [
    ["org.apache.logging.log4j", "log4j-core", "2.24.3", "classifier=sources&type=jar", "META-INF/MANIFEST.MF"],
    ["com.fasterxml.jackson.core", "jackson-databind", "2.18.2", "type=jar", ""],
    ["io.netty", "netty-codec-http2", "4.1.116.Final", "repository_url=https://repo.maven.apache.org/maven2", ""],
    ["org.springframework.boot", "spring-boot-starter-web", "3.4.1", "", ""],
    ["com.google.guava", "guava", "33.4.0-jre", "Classifier=javadoc&Type=jar", ""],
    ["org.slf4j", "slf4j-api", "2.0.16", "", ""],
    ["org.apache.commons", "commons-lang3", "3.17.0", "checksum=sha256:cafe0123456789ab", ""],
    ["io.grpc", "grpc-netty-shaded", "1.69.0", "", "io/grpc/netty"],
    ["org.postgresql", "postgresql", "42.7.4", "", ""],
    ["org.apache.kafka", "kafka-clients", "3.9.0", "type=jar", ""],
    ["org.junit.jupiter", "junit-jupiter-api", "5.11.4", "", ""],
    ["com.squareup.okhttp3", "okhttp", "4.12.0", "", ""],
    ["ch.qos.logback", "logback-classic", "1.5.15", "", ""],
    ["org.bouncycastle", "bcprov-jdk18on", "1.79", "classifier=sources", ""],
    ["org.apache.httpcomponents.client5", "httpclient5", "5.4.1", "", ""],
    ["io.micrometer", "micrometer-core", "1.14.2", "", ""],
    ["org.hibernate.orm", "hibernate-core", "6.6.4.Final", "type=jar", ""],
    ["com.zaxxer", "HikariCP", "6.2.1", "", ""],
  ];
  for (let i = 0; i < mavenPkgs.length; i++) {
    const [ns, name, ver, q, sp] = mavenPkgs[i];
    purls.push(`pkg:maven/${ns}/${name}@${ver}${q ? "?" + q : ""}${sp ? "#" + sp : ""}`);
    if (i < 17) {
      purls.push(`pkg:Maven/${ns}/${name}@${ver}?Type=pom&Repository_Url=https://maven.pkg.github.com/org/repo`);
    }
  }

  // 5. github (25) — mixed-case owner/repo lowercased in both, version case preserved
  const githubPkgs = [
    ["Rust-Lang", "Cargo", "0.84.0", "src/cargo"],
    ["Kubernetes", "Kubernetes", "v1.32.0-RC1", "staging/src/k8s.io/apimachinery"],
    ["OpenSSL", "OpenSSL", "openssl-3.4.0", "crypto/evp"],
    ["Google", "Protobuf", "v29.2", "src/google/protobuf"],
    ["Torvalds", "Linux", "v6.12.6", "net/ipv4"],
    ["Apache", "Arrow", "apache-arrow-18.1.0", "cpp/src/arrow"],
    ["Microsoft", "TypeScript", "v5.7.2", ""],
    ["Cloudflare", "Workerd", "v1.20241218.0", "src/workerd"],
    ["LLVM", "LLVM-Project", "llvmorg-19.1.6", "clang/lib"],
    ["Docker", "Compose", "v2.32.1", ""],
    ["Prometheus", "Prometheus", "v3.0.1", "promql"],
    ["Grafana", "Loki", "v3.3.1", ""],
    ["HashiCorp", "Terraform", "v1.10.3", "internal/configs"],
  ];
  for (let i = 0; i < githubPkgs.length; i++) {
    const [owner, repo, ver, sp] = githubPkgs[i];
    purls.push(`pkg:github/${owner}/${repo}@${ver}${sp ? "#" + sp : ""}`);
    if (i < 12) {
      purls.push(`pkg:GitHub/${owner}/${repo}@${ver}?vcs_url=git+https://github.com/${owner}/${repo}.git`);
    }
  }

  // 6. golang (25) — mixed-case multi-segment namespace, lowercase package name
  const goPkgs = [
    ["github.com/Google", "go-cmp", "v0.6.0", "cmp"],
    ["golang.org/X", "crypto", "v0.31.0", "ssh"],
    ["github.com/Prometheus", "client_golang", "v1.20.5", "prometheus"],
    ["k8s.io", "apimachinery", "v0.32.0", "pkg/apis"],
    ["github.com/Gin-Gonic", "gin", "v1.10.0", ""],
    ["github.com/Stretchr", "testify", "v1.10.0", "assert"],
    ["go.uber.org", "zap", "v1.27.0", ""],
    ["google.golang.org", "grpc", "v1.69.2", "credentials"],
    ["github.com/JackC", "pgx", "v5.7.2", "pgxpool"],
    ["github.com/Redis", "go-redis", "v9.7.0", ""],
    ["github.com/SPF13", "cobra", "v1.8.1", ""],
    ["golang.org/X", "net", "v0.33.0", "http2"],
    ["github.com/OpenTelemetry-Go", "otel", "v1.33.0", "trace"],
  ];
  for (let i = 0; i < goPkgs.length; i++) {
    const [ns, name, ver, sp] = goPkgs[i];
    purls.push(`pkg:golang/${ns}/${name}@${ver}${sp ? "#" + sp : ""}`);
    if (i < 12) {
      purls.push(`pkg:golang/${ns}/${name}@${ver}?repository_url=https://proxy.golang.org`);
    }
  }

  // 7. deb (25) — mixed-case distro/name, epoch versions with ':' and '+'
  const debPkgs = [
    ["Debian", "Curl", "7.88.1-10+deb12u8", "arch=amd64&distro=debian-12"],
    ["Ubuntu", "Gnome-Calculator", "1:41.1-2ubuntu2", "vcs_url=git+https://salsa.debian.org/gnome-team/gnome-calculator.git@debian/1%2541.1-2"],
    ["Debian", "OpenSSL", "3.0.15-1~deb12u1", "arch=arm64&distro=bookworm"],
    ["Ubuntu", "LibC6", "2.39-0ubuntu8.3", "arch=amd64&distro=noble"],
    ["Debian", "Nginx", "1.22.1-9+deb12u1", "arch=amd64&distro=bookworm"],
    ["Ubuntu", "OpenSSH-Server", "1:9.6p1-3ubuntu13.5", "arch=arm64&distro=ubuntu-24.04"],
    ["Debian", "LibXML2", "2.9.14+dfsg-1.3~deb12u1", "arch=amd64"],
    ["Debian", "Zlib1g", "1:1.2.13.dfsg-1", "arch=amd64&distro=bookworm"],
    ["Ubuntu", "Systemd", "255.4-1ubuntu8.4", "arch=amd64&distro=noble"],
    ["Debian", "SQLite3", "3.40.1-2+deb12u1", "arch=armhf&distro=bookworm"],
    ["Debian", "Git", "1:2.39.5-0+deb12u1", "arch=amd64"],
    ["Ubuntu", "Python3", "3.12.3-0ubuntu2", "arch=amd64&distro=noble"],
    ["Debian", "Ca-Certificates", "20230311", "arch=all&distro=bookworm"],
  ];
  for (let i = 0; i < debPkgs.length; i++) {
    const [ns, name, ver, q] = debPkgs[i];
    purls.push(`pkg:deb/${ns}/${name}@${ver}?${q}`);
    if (i < 12) {
      purls.push(`pkg:Deb/${ns}/${name}@${ver}?Distro=debian-12&Arch=arm64&Upstream=${name.toLowerCase()}`);
    }
  }

  // 8. rpm (20) — lowercase namespace, case-preserved name
  const rpmPkgs = [
    ["Fedora", "OpenSSL", "3.2.2-1.fc40", "arch=x86_64&epoch=1"],
    ["RedHat", "glibc", "2.34-125.el9_5.1", "arch=x86_64&distro=rhel-9.5"],
    ["CentOS", "systemd", "252-46.el9", "arch=aarch64&distro=centos-9"],
    ["Fedora", "Curl", "8.6.0-10.fc40", "arch=x86_64&upstream=curl-8.6.0-10.fc40.src.rpm"],
    ["RedHat", "Kernel", "5.14.0-503.14.1.el9_5", "arch=x86_64"],
    ["Rocky", "OpenSSH", "8.7p1-43.el9", "arch=x86_64&distro=rocky-9.5"],
    ["AlmaLinux", "Nginx", "1.24.0-4.el9", "arch=x86_64&epoch=2"],
    ["Fedora", "Python3", "3.12.8-1.fc40", "arch=aarch64"],
    ["RedHat", "Podman", "5.2.2-11.el9_5", "arch=x86_64"],
    ["OpenSUSE", "LibZ1", "1.3.1-1.2", "arch=x86_64&distro=tumbleweed"],
  ];
  for (let i = 0; i < rpmPkgs.length; i++) {
    const [ns, name, ver, q] = rpmPkgs[i];
    purls.push(`pkg:rpm/${ns}/${name}@${ver}?${q}`);
    purls.push(`pkg:RPM/${ns}/${name}@${ver}?Epoch=1&Arch=aarch64`);
  }

  // 9. oci (20) — no namespace, lowercase name & sha256 digest
  const ociPkgs = [
    ["debian", "sha256:244fd47e07d1004f0aed9c156aa09083c82bf8944eceb67c946ff7430510a77b", "repository_url=ghcr.io/library/debian&tag=bookworm-slim"],
    ["alpine", "sha256:b89d9c93e9ed3597455c90a0b88a8bbb5cb7188438f70953fede212a0c4394e0", "arch=arm64&repository_url=docker.io/library/alpine&tag=3.21"],
    ["nginx", "sha256:6b2e9b8f3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f", "tag=1.27-alpine"],
    ["postgres", "sha256:1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f809", "repository_url=docker.io/library/postgres&tag=17"],
    ["redis", "sha256:9f8e7d6c5b4a392817263544536271809f8e7d6c5b4a39281726354453627180", "arch=amd64&tag=7.4"],
    ["envoy", "sha256:0a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9", "repository_url=docker.io/envoyproxy/envoy&tag=v1.32"],
    ["node", "sha256:f0e1d2c3b4a5968778695a4b3c2d1e0ff0e1d2c3b4a5968778695a4b3c2d1e0f", "tag=22-bookworm"],
    ["python", "sha256:4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a", "tag=3.13-slim"],
    ["golang", "sha256:7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d", "tag=1.23-alpine"],
    ["distroless-static", "sha256:c0ffee0123456789abcdef0123456789c0ffee0123456789abcdef0123456789", "repository_url=gcr.io/distroless/static"],
  ];
  for (let i = 0; i < ociPkgs.length; i++) {
    const [name, ver, q] = ociPkgs[i];
    purls.push(`pkg:oci/${name}@${ver}?${q}`);
    purls.push(`pkg:oci/${name}@${ver}?Tag=latest&Arch=amd64`);
  }

  // 10. docker (15)
  const dockerPkgs = [
    "library/nginx@sha256:6b2e9b8f3c4d5e6f?repository_url=registry-1.docker.io",
    "gcr.io/distroless/static-debian12@sha256:a1b2c3d4e5f6",
    "postgres@17.2-alpine",
    "customer/dockerimage@sha256:244fd47e07d1004f0aed9c?repository_url=gcr.io",
    "cassandra@latest",
    "library/ubuntu@24.04",
    "ghcr.io/actions/runner@2.321.0",
    "quay.io/prometheus/node-exporter@v1.8.2",
    "library/redis@7.4.1-alpine",
    "mcr.microsoft.com/dotnet/aspnet@9.0",
    "public.ecr.aws/lambda/nodejs@22",
    "library/caddy@2.9.0",
    "traefik@v3.2.3",
    "grafana/grafana@11.4.0",
    "bitnami/kafka@3.9.0",
  ];
  for (const d of dockerPkgs) {
    purls.push(`pkg:docker/${d}`);
  }

  // 11. composer (15) — lowercase ns & name in both
  const composerPkgs = [
    "Symfony/Http-Foundation@7.2.1",
    "Laravel/Framework@11.36.1",
    "Monolog/Monolog@3.8.1",
    "GuzzleHttp/Guzzle@7.9.2",
    "Doctrine/ORM@3.3.1",
    "PHPUnit/PHPUnit@11.5.2",
    "Twig/Twig@3.17.1",
    "Psr/Log@3.0.2",
    "Carbon/Nesbot@3.8.4",
    "VLukas/PhpDotEnv@5.6.1",
    "Ramsey/Uuid@4.7.6",
    "League/Flysystem@3.29.1",
    "Nikic/PHP-Parser@5.3.1",
    "Seldaek/JsonLint@1.11.0",
    "Symfony/Console@7.2.1?vcs_url=git+https://github.com/symfony/console",
  ];
  for (const c of composerPkgs) {
    purls.push(`pkg:composer/${c}`);
  }

  // 12. gem (10)
  const gemPkgs = [
    "rails@7.2.2",
    "nokogiri@1.16.7?platform=x86_64-linux",
    "puma@6.5.0",
    "sidekiq@7.3.6",
    "rack@3.1.8",
    "jruby-launcher@1.1.19?Platform=java",
    "devise@4.9.4",
    "rspec-core@3.13.2",
    "faraday@2.12.2",
    "bundler@2.6.2#lib/bundler",
  ];
  for (const g of gemPkgs) purls.push(`pkg:gem/${g}`);

  // 13. nuget (10)
  const nugetPkgs = [
    "Newtonsoft.Json@13.0.3",
    "System.Text.Json@9.0.0",
    "Microsoft.EntityFrameworkCore@9.0.0",
    "Serilog@4.2.0",
    "Polly@8.5.0",
    "Dapper@2.1.35",
    "AutoMapper@13.0.1",
    "FluentValidation@11.11.0",
    "Grpc.Net.Client@2.67.0",
    "EnterpriseLibrary.Common@6.0.1304",
  ];
  for (const n of nugetPkgs) purls.push(`pkg:nuget/${n}`);

  // 14. huggingface (10) — case-sensitive ns/name, lowercase commit hash version in BOTH
  const hfPkgs = [
    "meta-llama/Llama-3.1-8B@A1B2C3D4E5F60718293A",
    "mistralai/Mistral-7B-v0.3@DEADBEEF0123456789AB",
    "google/gemma-2-9b@0F1E2D3C4B5A69788796",
    "Qwen/Qwen2.5-Coder-32B@CAFEBABE9876543210FE",
    "openai/whisper-large-v3@ABCDEF0123456789CDEF",
    "BAAI/bge-large-en-v1.5@1234ABCD5678EF901234",
    "sentence-transformers/all-MiniLM-L6-v2@FEDCBA9876543210ABCD",
    "stabilityai/stable-diffusion-xl-base-1.0@99AA88BB77CC66DD55EE",
    "deepseek-ai/DeepSeek-V3@AABBCCDD112233445566",
    "microsoft/Phi-3.5-mini-instruct@55AA44BB33CC22DD11EE",
  ];
  for (const h of hfPkgs) purls.push(`pkg:huggingface/${h}`);

  // 15. swift (5)
  const swiftPkgs = [
    "github.com/Alamofire/Alamofire@5.10.2",
    "github.com/apple/swift-nio@2.77.0",
    "github.com/vapor/vapor@4.110.1",
    "github.com/apple/swift-argument-parser@1.5.0",
    "github.com/grpc/grpc-swift@1.24.2",
  ];
  for (const sw of swiftPkgs) purls.push(`pkg:swift/${sw}`);

  // 16. generic, apk, hex, bitbucket, mlflow (15) — edge cases: UTF-8, %26, %20, %2B, databricks mlflow
  const miscPkgs = [
    "pkg:generic/openssl@1.1.1w?download_url=https://openssl.org/source/openssl-1.1.1w.tar.gz&checksum=sha256:cf3098950cb4d853",
    "pkg:generic/archive@2.0+build.4?file_name=a%26b&os=linux",
    "pkg:generic/caf%C3%A9@1.0%2Brc1?note=ol%C3%A1%20mundo#dir/sub%20path",
    "pkg://generic/my-org/tool%2Fname@3.1.4?vcs_url=git+https://example.com/org/tool.git#./src/../src/main.c/",
    "pkg:generic/lib-x@1.0.0?download_url=https://example.com/dl%3Fplatform=linux%26arch=arm64&arch=arm64",
    "pkg:apk/Alpine/musl@1.2.5-r0?arch=x86_64&distro=alpine-3.20",
    "pkg:apk/Alpine/busybox@1.36.1-r29?arch=aarch64&distro=alpine-3.20",
    "pkg:apk/Alpine/openssl@3.3.2-r4?arch=x86_64",
    "pkg:hex/Phoenix/Plug@1.16.1",
    "pkg:hex/Ecto_Sql@3.12.1",
    "pkg:hex/DashBit/Jason@1.4.4",
    "pkg:bitbucket/Atlassian/Stash@2.11.4#src/main",
    "pkg:bitbucket/Birkenfeld/Pygments-Main@244fd47e07d1",
    "pkg:mlflow/CreditRiskModel@3?repository_url=https://adb-123456.azuredatabricks.net/api/2.0/mlflow",
    "pkg:mlflow/CreditRiskModel@3?repository_url=https://mlflow.internal.example.com/api/2.0",
  ];
  for (const m of miscPkgs) purls.push(m);

  if (purls.length !== 330) {
    throw new Error(`expected 330 PURLs, got ${purls.length}`);
  }
  return purls;
}

// ============================================================================
// 2. CPE 2.3 Fixture Generation (260 FS strings + 240 match pairs)
// ============================================================================

function generateCpesAndPairs() {
  // 160 concrete asset CPEs (indices 0..160): ZERO wildcards inside string values
  // (only whole-field '*' = ANY or '-' = NA). All languages are valid RFC 5646 or '*'/'-'.
  const assets = [
    // Official NIST IR 7695 concrete vectors (including packed ~edition~sw_edition~target_sw~target_hw~other & escapes)
    "cpe:2.3:a:microsoft:internet_explorer:8.0.6001:beta:*:*:*:*:*:*",
    "cpe:2.3:a:hp:insight_diagnostics:7.4.0.1570:-:*:*:online:win2003:x64:*",
    "cpe:2.3:a:hp:openview_network_manager:7.51:*:*:*:*:linux:*:*",
    "cpe:2.3:a:foo\\\\bar:big\\$money_2010:*:*:*:*:special:ipod_touch:80gb:*",
    "cpe:2.3:a:microsoft:internet_explorer:8.0.6001:-:-:en-us:*:*:*:*",
    "cpe:2.3:a:microsoft:internet_explorer:8.0.6001:sp1:*:en-us:*:*:x64:*",
    "cpe:2.3:a:microsoft:internet_explorer:8.0.6001:sp12:*:en-us:*:*:x86:*",
    "cpe:2.3:a:Microsoft:Internet_Explorer:8.0.6001:beta:*:*:*:*:*:*",
    "cpe:2.3:a:microsoft:internet_explorer:8.\\*:sp\\?:*:*:*:*:*:*",
    "cpe:2.3:a:gnu:g\\+\\+:14.2.0:-:*:*:*:linux:x86-64:*",
    "cpe:2.3:a:micro\\:soft:edge_browser:131.0.2903:stable:*:en-us:enterprise:windows_11:x64:*",
    "cpe:2.3:a:vendor\\!1:app\\%2:1.0.0:alpha\\~1:*:pt-br:pro:linux:arm64:lts",
    "cpe:2.3:a:adobe:acrobat_reader:9.3.2:-:-:en-us:*:*:*:*",
    "cpe:2.3:a:adobe:acrobat_reader:9.4.0:sp2:palmos:en:*:*:*:*",
    "cpe:2.3:a:adobe:coldfusion:2023:update10:*:*:*:*:*:*",
    "cpe:2.3:a:apache:log4j:2.14.1:-:*:*:*:java:*:*",
    "cpe:2.3:a:apache:log4j:2.17.1:-:*:*:*:java:*:*",
    "cpe:2.3:a:apache:log4j:2.24.3:-:*:*:*:java:*:*",
    "cpe:2.3:a:apache:http_server:2.4.62:-:*:en:standard:linux:x64:*",
    "cpe:2.3:a:apache:http_server:2.4.58:rc1:*:*:minimal:linux:arm64:*",
  ];

  // Expand realistic enterprise software, OS, and hardware CPEs up to 160 concrete assets
  const appFamilies = [
    ["openssl", "openssl", ["1.1.1w", "3.0.15", "3.2.2", "3.3.2", "3.4.0"], ["-", "beta1"], ["linux", "windows"], ["x64", "arm64"]],
    ["nginx", "nginx", ["1.24.0", "1.26.2", "1.27.3"], ["-", "alpine"], ["linux", "*"], ["x64", "arm64"]],
    ["postgresql", "postgresql", ["14.15", "15.10", "16.6", "17.2"], ["-", "rc1"], ["linux", "macos"], ["x64", "arm64"]],
    ["apache", "tomcat", ["9.0.98", "10.1.34", "11.0.2"], ["-", "m1"], ["java", "*"], ["*", "x64"]],
    ["apache", "kafka", ["3.7.1", "3.8.1", "3.9.0"], ["-", "*"], ["java", "linux"], ["x64", "*"]],
    ["kubernetes", "kubernetes", ["1.29.12", "1.30.8", "1.31.4", "1.32.0"], ["-", "beta.0"], ["linux", "*"], ["x64", "arm64"]],
    ["docker", "docker", ["24.0.9", "26.1.4", "27.4.1"], ["-", "ce"], ["linux", "windows"], ["x64", "arm64"]],
    ["oracle", "jdk", ["11.0.25", "17.0.13", "21.0.5", "23.0.1"], ["-", "ea"], ["linux", "windows"], ["x64", "arm64"]],
    ["oracle", "mysql", ["8.0.40", "8.4.3", "9.1.0"], ["-", "*"], ["linux", "windows"], ["x64", "*"]],
    ["mozilla", "firefox", ["128.5.0", "132.0.2", "133.0.3"], ["esr", "-"], ["windows", "macos"], ["x64", "arm64"]],
    ["google", "chrome", ["130.0.6723.117", "131.0.6778.204", "132.0.6834.15"], ["-", "beta"], ["windows", "linux"], ["x64", "arm64"]],
    ["python", "python", ["3.10.16", "3.11.11", "3.12.8", "3.13.1"], ["-", "rc2"], ["linux", "windows"], ["x64", "arm64"]],
    ["nodejs", "node.js", ["18.20.5", "20.18.1", "22.12.0"], ["-", "lts"], ["linux", "macos"], ["x64", "arm64"]],
    ["redis", "redis", ["7.0.15", "7.2.6", "7.4.1"], ["-", "*"], ["linux", "*"], ["x64", "arm64"]],
    ["envoyproxy", "envoy", ["1.31.2", "1.32.3"], ["-", "*"], ["linux", "*"], ["x64", "arm64"]],
  ];
  const langs = ["*", "-", "en", "en-us", "pt-br", "de-de", "ja", "es-419"];
  const swEditions = ["*", "community", "enterprise", "standard", "pro"];

  let idx = 0;
  for (const [vendor, prod, vers, upds, tsws, thws] of appFamilies) {
    for (const ver of vers) {
      for (let k = 0; k < 2 && assets.length < 120; k++) {
        const upd = upds[(idx + k) % upds.length];
        const ed = idx % 7 === 0 ? "lts" : "*";
        const lang = langs[(idx + k) % langs.length];
        const swe = swEditions[(idx + k) % swEditions.length];
        const tsw = tsws[k % tsws.length];
        const thw = thws[(idx + k) % thws.length];
        const oth = idx % 9 === 0 ? "fips" : "*";
        const vCase = idx % 17 === 0 ? vendor[0].toUpperCase() + vendor.slice(1) : vendor;
        assets.push(`cpe:2.3:a:${vCase}:${prod}:${ver}:${upd}:${ed}:${lang}:${swe}:${tsw}:${thw}:${oth}`);
        idx++;
      }
    }
  }

  // OS CPEs (25)
  const osList = [
    ["linux", "linux_kernel", "5.15.174", "-", "*", "*", "*", "*", "x64", "*"],
    ["linux", "linux_kernel", "6.1.120", "-", "*", "*", "*", "*", "arm64", "*"],
    ["linux", "linux_kernel", "6.6.67", "rc1", "*", "*", "*", "*", "x64", "*"],
    ["linux", "linux_kernel", "6.12.6", "-", "*", "*", "*", "*", "x64", "lts"],
    ["redhat", "enterprise_linux", "8.10", "-", "*", "en-us", "server", "*", "x64", "*"],
    ["redhat", "enterprise_linux", "9.4", "-", "*", "en-us", "server", "*", "x64", "*"],
    ["redhat", "enterprise_linux", "9.5", "-", "*", "en-us", "server", "*", "arm64", "*"],
    ["debian", "debian_linux", "11.11", "-", "*", "*", "*", "*", "x64", "*"],
    ["debian", "debian_linux", "12.8", "-", "*", "*", "*", "*", "arm64", "*"],
    ["canonical", "ubuntu_linux", "22.04", "lts", "*", "*", "*", "*", "x64", "*"],
    ["canonical", "ubuntu_linux", "24.04", "lts", "*", "*", "server", "*", "arm64", "*"],
    ["microsoft", "windows_10", "22h2", "kb5048652", "*", "en-us", "pro", "*", "x64", "*"],
    ["microsoft", "windows_11", "24h2", "-", "*", "en-us", "enterprise", "*", "x64", "*"],
    ["microsoft", "windows_server_2022", "21h2", "-", "*", "en-us", "datacenter", "*", "x64", "*"],
    ["apple", "macos", "14.7.2", "-", "*", "*", "*", "*", "arm64", "*"],
    ["apple", "macos", "15.2", "-", "*", "*", "*", "*", "arm64", "*"],
    ["cisco", "ios_xe", "17.9.5", "-", "*", "*", "*", "*", "*", "*"],
    ["cisco", "ios_xe", "17.12.4", "-", "*", "*", "*", "*", "*", "*"],
    ["freebsd", "freebsd", "14.2", "p1", "*", "*", "*", "*", "x64", "*"],
    ["alpinelinux", "alpine_linux", "3.20.3", "-", "*", "*", "*", "*", "x64", "*"],
    ["alpinelinux", "alpine_linux", "3.21.0", "-", "*", "*", "*", "*", "arm64", "*"],
    ["suse", "linux_enterprise_server", "15", "sp6", "*", "*", "*", "*", "x64", "*"],
    ["vmware", "esxi", "8.0", "u3", "*", "*", "*", "*", "x64", "*"],
    ["juniper", "junos", "23.4", "r2", "*", "*", "*", "*", "*", "*"],
    ["fortinet", "fortios", "7.4.6", "-", "*", "*", "*", "*", "*", "*"],
  ];
  for (const row of osList) {
    assets.push(`cpe:2.3:o:${row.join(":")}`);
  }

  // Hardware CPEs (15)
  const hwList = [
    ["intel", "xeon_gold_6338", "-", "-", "*", "*", "*", "*", "x64", "*"],
    ["intel", "xeon_platinum_8480\\+", "-", "-", "*", "*", "*", "*", "x64", "*"],
    ["amd", "epyc_9654", "-", "-", "*", "*", "*", "*", "x64", "*"],
    ["arm", "cortex_a72", "r0p3", "-", "*", "*", "*", "*", "arm64", "*"],
    ["arm", "neoverse_n2", "r0p0", "-", "*", "*", "*", "*", "arm64", "*"],
    ["nvidia", "h100_pcie", "-", "-", "*", "*", "*", "*", "*", "*"],
    ["cisco", "catalyst_9300", "-", "-", "*", "*", "*", "*", "*", "*"],
    ["cisco", "asa_5506-x", "-", "-", "*", "*", "*", "*", "*", "*"],
    ["hp", "proliant_dl380_gen11", "-", "-", "*", "*", "*", "*", "x64", "*"],
    ["dell", "poweredge_r760", "-", "-", "*", "*", "*", "*", "x64", "*"],
    ["apple", "m3_max", "-", "-", "*", "*", "*", "*", "arm64", "*"],
    ["qualcomm", "snapdragon_8_gen3", "-", "-", "*", "*", "*", "*", "arm64", "*"],
    ["raspberrypi", "raspberry_pi_5", "rev1.0", "-", "*", "*", "*", "*", "arm64", "*"],
    ["yubico", "yubikey_5c_nfc", "5.7.1", "-", "*", "*", "*", "*", "*", "*"],
    ["mikrotik", "rb5009ug\\+s\\+in", "-", "-", "*", "*", "*", "*", "arm64", "*"],
  ];
  for (const row of hwList) {
    assets.push(`cpe:2.3:h:${row.join(":")}`);
  }

  if (assets.length !== 160) {
    throw new Error(`expected 160 concrete asset CPEs, got ${assets.length}`);
  }

  // 100 vulnerability / advisory pattern CPEs (indices 160..260) — with NIST IR 7695 wildcards & ANY/NA
  const patterns = [
    // Wildcard patterns matching NIST vectors & assets
    "cpe:2.3:a:microsoft:internet_explorer:8.*:*:*:*:*:*:*:*",
    "cpe:2.3:a:microsoft:internet_explorer:8.*:sp?:*:*:*:*:*:*",
    "cpe:2.3:a:microsoft:internet_explorer:8.*:sp??:*:*:*:*:*:*",
    "cpe:2.3:a:microsoft:internet_explorer:8.0.*:beta:*:*:*:*:*:*",
    "cpe:2.3:a:microsoft:*explorer*:8.*:*:*:*:*:*:*:*",
    "cpe:2.3:a:microsoft:internet_explorer:9.*:*:*:*:*:*:*:*",
    "cpe:2.3:a:hp:insight_diagnostics:7.4.*:-:*:*:online:win2003:*:*",
    "cpe:2.3:a:hp:openview*:7.5?:*:*:*:*:linux:*:*",
    "cpe:2.3:a:foo\\\\bar:big\\$money*:*:*:*:*:special:*:80gb:*",
    "cpe:2.3:a:gnu:g\\+\\+:14.*:-:*:*:*:linux:*:*",
    "cpe:2.3:a:micro\\:soft:edge*:131.*:stable:*:*:enterprise:*:*:*",
    "cpe:2.3:a:adobe:acrobat_reader:9.*:*:*:*:*:*:*:*",
    "cpe:2.3:a:adobe:acrobat_reader:9.3.?:*:*:*:*:*:*:*",
    "cpe:2.3:a:adobe:acrobat_reader:9.*:-:-:*:*:*:*:*",
    "cpe:2.3:a:adobe:coldfusion:202?:update??:*:*:*:*:*:*",
    "cpe:2.3:a:apache:log4j:2.1*:-:*:*:*:java:*:*",
    "cpe:2.3:a:apache:log4j:2.*:*:*:*:*:*:*:*",
    "cpe:2.3:a:apache:http_server:2.4.*:*:*:*:*:linux:*:*",
    "cpe:2.3:a:apache:*server:2.4.6?:*:*:*:*:*:*:*",
    "cpe:2.3:a:openssl:openssl:3.*:*:*:*:*:*:*:*",
    "cpe:2.3:a:openssl:openssl:3.0.*:-:*:*:*:*:*:*",
    "cpe:2.3:a:openssl:openssl:1.1.1?:*:*:*:*:*:*:*",
    "cpe:2.3:a:nginx:nginx:1.2*:*:*:*:*:*:*:*",
    "cpe:2.3:a:nginx:nginx:1.26.*:-:*:*:*:*:*:*",
    "cpe:2.3:a:postgresql:postgresql:1*:*:*:*:*:*:*:*",
    "cpe:2.3:a:postgresql:postgresql:16.*:*:*:*:*:linux:*:*",
    "cpe:2.3:a:apache:tomcat:10.*:*:*:*:*:java:*:*",
    "cpe:2.3:a:apache:tomcat:9.*:-:*:*:*:*:*:*",
    "cpe:2.3:a:apache:kafka:3.*:*:*:*:*:*:*:*",
    "cpe:2.3:a:kubernetes:kubernetes:1.3*:*:*:*:*:*:*:*",
    "cpe:2.3:a:kubernetes:kubernetes:1.31.*:-:*:*:*:*:*:*",
    "cpe:2.3:a:docker:docker:2*:*:*:*:*:linux:*:*",
    "cpe:2.3:a:oracle:jdk:17.*:*:*:*:*:*:*:*",
    "cpe:2.3:a:oracle:jdk:21.*:-:*:*:*:*:*:*",
    "cpe:2.3:a:oracle:mysql:8.*:*:*:*:*:*:*:*",
    "cpe:2.3:a:mozilla:firefox:13*:*:*:*:*:*:*:*",
    "cpe:2.3:a:mozilla:firefox:128.*:esr:*:*:*:*:*:*",
    "cpe:2.3:a:google:chrome:131.*:*:*:*:*:*:*:*",
    "cpe:2.3:a:python:python:3.1*:*:*:*:*:*:*:*",
    "cpe:2.3:a:python:python:3.12.*:-:*:*:*:*:*:*",
    "cpe:2.3:a:nodejs:node.js:20.*:*:*:*:*:*:*:*",
    "cpe:2.3:a:nodejs:node.js:22.*:*:*:*:*:linux:*:*",
    "cpe:2.3:a:redis:redis:7.*:*:*:*:*:*:*:*",
    "cpe:2.3:a:redis:redis:7.4.*:-:*:*:*:*:*:*",
    // OS wildcard patterns
    "cpe:2.3:o:linux:linux_kernel:6.*:*:*:*:*:*:*:*",
    "cpe:2.3:o:linux:linux_kernel:5.15.*:-:*:*:*:*:x64:*",
    "cpe:2.3:o:linux:linux_kernel:6.12.*:-:*:*:*:*:*:lts",
    "cpe:2.3:o:redhat:enterprise_linux:9.*:-:*:*:server:*:*:*",
    "cpe:2.3:o:redhat:*linux:8.??:-:*:*:*:*:*:*",
    "cpe:2.3:o:debian:debian_linux:12.*:-:*:*:*:*:*:*",
    "cpe:2.3:o:canonical:ubuntu_linux:22.*:lts:*:*:*:*:*:*",
    "cpe:2.3:o:microsoft:windows_1?:*h2:*:*:*:*:*:*:*",
    "cpe:2.3:o:microsoft:windows_server*:21h2:-:*:*:datacenter:*:*:*",
    "cpe:2.3:o:apple:macos:15.*:-:*:*:*:*:arm64:*",
    "cpe:2.3:o:cisco:ios_xe:17.*:-:*:*:*:*:*:*",
    "cpe:2.3:o:alpinelinux:alpine_linux:3.2?:*:*:*:*:*:*:*",
    "cpe:2.3:o:suse:*enterprise*:15:sp?:*:*:*:*:*:*",
    "cpe:2.3:o:vmware:esxi:8.0:u?:*:*:*:*:*:*",
    "cpe:2.3:o:fortinet:fortios:7.4.?:-:*:*:*:*:*:*",
    // Hardware wildcard patterns
    "cpe:2.3:h:intel:xeon*:-:-:*:*:*:*:x64:*",
    "cpe:2.3:h:amd:epyc*:-:-:*:*:*:*:x64:*",
    "cpe:2.3:h:arm:cortex*:r0p?:-:*:*:*:*:arm64:*",
    "cpe:2.3:h:cisco:*:-:-:*:*:*:*:*:*",
    "cpe:2.3:h:apple:m3*:-:-:*:*:*:*:arm64:*",
    "cpe:2.3:h:yubico:yubikey*:5.7.?:-:*:*:*:*:*:*",
    // Broad ANY-part & NA & mixed-relation patterns
    "cpe:2.3:*:*:*:*:*:*:*:*:*:*:*",
    "cpe:2.3:a:*:*:*:*:*:*:*:*:*:*",
    "cpe:2.3:o:*:*:*:*:*:*:*:*:*:*",
    "cpe:2.3:h:*:*:*:*:*:*:*:*:*:*",
    "cpe:2.3:*:microsoft:*:*:*:*:*:*:*:*:*",
    "cpe:2.3:*:apache:*:*:*:*:*:*:*:*:*",
    "cpe:2.3:*:cisco:*:*:*:*:*:*:*:*:*",
    "cpe:2.3:*:apple:*:*:*:*:*:*:*:*:*",
    "cpe:2.3:*:hp:*:*:*:*:*:*:*:*:*",
    "cpe:2.3:a:*:openssl:*:*:*:*:*:*:*:*",
    // Patterns specifically crafted to produce Subset or mixed-Subset+Superset Disjoint
    "cpe:2.3:a:microsoft:internet_explorer:8.0.6001:beta:sp1:en-us:pro:win10:x64:extra",
    "cpe:2.3:a:apache:log4j:2.14.1:-:std:en-us:enterprise:java:x64:patched",
    "cpe:2.3:a:adobe:acrobat_reader:9.*:*:palmos:*:*:*:*:*",
    "cpe:2.3:a:openssl:openssl:3.0.15:-:fips:en-us:enterprise:linux:x64:lts",
    "cpe:2.3:o:linux:linux_kernel:6.1.120:-:lts:en-us:server:gnu:arm64:custom",
    "cpe:2.3:a:nginx:nginx:1.24.0:-:plus:en:enterprise:linux:x64:v2",
    "cpe:2.3:a:kubernetes:kubernetes:1.31.4:-:eks:en-us:enterprise:linux:x64:r1",
    "cpe:2.3:a:oracle:jdk:21.0.5:-:lts:en:standard:linux:x64:u1",
    "cpe:2.3:a:python:python:3.12.8:-:std:en-us:standard:linux:x64:p1",
    "cpe:2.3:a:redis:redis:7.4.1:-:oss:en:community:linux:x64:c1",
    // Extra wildcard variety (leading ?, leading/trailing *, pure ??, escaped punctuation)
    "cpe:2.3:a:*soft:internet_explorer:8.*:*:*:*:*:*:*:*",
    "cpe:2.3:a:??soft:internet_explorer:8.*:*:*:*:*:*:*:*",
    "cpe:2.3:a:microsoft:internet_explorer:??:*:*:*:*:*:*:*",
    "cpe:2.3:a:microsoft:internet_explorer:8.\\*:sp\\?:*:*:*:*:*:*",
    "cpe:2.3:a:adobe:*reader:9.*:*:*:*:*:*:*:*",
    "cpe:2.3:a:apache:log4?:2.*:*:*:*:*:*:*:*",
    "cpe:2.3:a:apache:log4??:2.*:*:*:*:*:*:*:*",
    "cpe:2.3:a:docker:docker:27.*:*:*:*:*:*:*:*",
    "cpe:2.3:a:google:chrome:13*:*:*:*:*:*:*:*",
    "cpe:2.3:o:debian:debian*:12.*:-:*:*:*:*:*:*",
    "cpe:2.3:o:freebsd:freebsd:14.?:p?:*:*:*:*:*:*",
    "cpe:2.3:o:juniper:junos:23.?:r?:*:*:*:*:*:*",
    "cpe:2.3:h:hp:proliant*:-:-:*:*:*:*:x64:*",
    "cpe:2.3:h:dell:poweredge*:-:-:*:*:*:*:x64:*",
    "cpe:2.3:h:mikrotik:rb5009*:-:-:*:*:*:*:arm64:*",
  ];

  if (patterns.length !== 100) {
    throw new Error(`expected 100 pattern CPEs, got ${patterns.length}`);
  }

  const cpes = [...assets, ...patterns];
  if (cpes.length !== 260) {
    throw new Error(`expected 260 total CPEs, got ${cpes.length}`);
  }

  // Deterministic 240 (src_idx, tgt_idx) pairs where tgt_idx is ALWAYS in [0..160)
  // (concrete asset with zero string wildcards -> 100% NIST IR 7696 defined relations).
  const pairs = [];

  // 1. 40 exact Equal pairs (self-matches + case-insensitive Microsoft vs microsoft)
  pairs.push([0, 7]); // microsoft vs Microsoft (Equal!)
  pairs.push([7, 0]); // Microsoft vs microsoft (Equal!)
  pairs.push([8, 160 + 88]); // escaped 8.\*:sp\? -> wait tgt must be concrete < 160!
  pairs.pop();
  pairs.push([160 + 88, 8]); // escaped 8.\*:sp\? Equal!
  for (let i = 0; i < 37; i++) {
    const a = (i * 4) % 160;
    pairs.push([a, a]);
  }

  // 2. 100 pattern-vs-asset targeted pairs (mostly Superset + tricky Disjoint + Subset)
  const targeted = [
    [160, 0], [160, 4], [160, 5], [160, 6], [160, 7], // 8.* vs IE 8 assets -> Superset
    [161, 5], [161, 6], [161, 0], // sp? vs sp1 (Superset), sp12 (Disjoint), beta (Disjoint)
    [162, 5], [162, 6], // sp?? vs sp1 (Superset), sp12 (Superset)
    [163, 0], [163, 7], [163, 5], // 8.0.*:beta vs beta (Superset) & sp1 (Disjoint)
    [164, 0], [164, 10], // *explorer* vs IE (Superset) & edge (Disjoint)
    [165, 0], // 9.* vs 8.0.6001 (Disjoint)
    [166, 1], [167, 2], [168, 3], [169, 9], [170, 10], // HP, foo\\bar, g++, micro:soft -> Superset
    [171, 12], [171, 13], [172, 12], [173, 12], [173, 13], [174, 14], // Adobe
    [175, 15], [175, 16], [175, 17], [176, 15], [176, 17], // log4j
    [177, 18], [177, 19], [178, 18], [178, 19], // http_server
    [179, 20], [179, 22], [179, 24], [180, 22], [181, 20], // openssl
    [182, 30], [182, 32], [183, 32], // nginx
    [184, 36], [184, 40], [185, 40], // postgresql
    [186, 46], [187, 44], [188, 50], // tomcat & kafka
    [189, 58], [189, 60], [190, 60], // kubernetes
    [191, 64], [191, 68], // docker
    [192, 72], [193, 74], [194, 78], // oracle jdk & mysql
    [195, 86], [196, 84], [197, 92], // firefox & chrome
    [198, 98], [199, 100], [200, 106], [201, 108], [202, 110], [203, 114], // python, node, redis
    // OS matches (assets 120..145)
    [204, 121], [204, 122], [204, 123], [204, 120], // linux_kernel 6.* vs 6.x & 5.15
    [205, 120], [206, 123],
    [207, 125], [207, 126], [208, 124],
    [209, 128], [210, 129], [210, 130],
    [211, 131], [211, 132], [212, 133],
    [213, 135], [214, 136], [214, 137],
    [215, 139], [215, 140], [216, 141], [217, 142], [218, 144],
    // Hardware matches (assets 145..160)
    [219, 145], [219, 146], [220, 147], [221, 148], [222, 151], [222, 152], [223, 155], [224, 158],
    // Broad ANY supersets
    [225, 0], [226, 15], [227, 120], [228, 145],
  ];
  for (const pair of targeted) pairs.push(pair);

  // 3. 36 Subset pairs (concrete/more-specific source vs broader ANY-attribute target < 160)
  const subsetPairs = [
    [235, 0], [235, 4], [235, 7], // ultra-specific IE vs IE assets -> Subset/Disjoint
    [236, 15], [236, 16], // specific log4j 2.14.1 vs asset 15 (Subset!) & 16 (Disjoint)
    [237, 12], [237, 13], // mixed Superset+Subset! (9.* vs 9.3.2 & palmos vs -) -> Disjoint
    [238, 22], [238, 23],
    [239, 121], [239, 120],
    [240, 30], [240, 31],
    [241, 60], [241, 61],
    [242, 74], [242, 75],
    [243, 100], [243, 101],
    [244, 114], [244, 115],
    // Asset-vs-asset where one has more specific fields than another
    [5, 0], [4, 0], [1, 2], [11, 10], [18, 19],
    [20, 21], [22, 23], [30, 31], [36, 37], [44, 45],
    [58, 59], [64, 65], [72, 73], [123, 121], [131, 132],
  ];
  for (const pair of subsetPairs) pairs.push(pair);

  // 4. Fill remaining pairs up to 240 with diverse pattern-vs-asset & cross-part checks
  const extra = [
    [229, 0], [229, 131], [229, 15], // *:microsoft:* vs IE, Win10, log4j
    [230, 15], [230, 18], [230, 46], // *:apache:*
    [231, 136], [231, 151], // *:cisco:*
    [232, 134], [232, 155], // *:apple:*
    [233, 1], [233, 2], [233, 153], // *:hp:*
    [234, 20], [234, 24], // a:*:openssl
    [245, 0], [246, 0], [247, 0], // *soft, ??soft, ??
    [249, 12], [249, 13], // *reader
    [250, 15], [251, 15], // log4? vs log4j, log4?? vs log4j
    [252, 68], [253, 92], [254, 128], [255, 138], [256, 143], [257, 153], [258, 154], [259, 159],
    // Additional deterministic Subset + Disjoint pairs to reach exactly 240
    [235, 5], [236, 17], [238, 20], [239, 123], [240, 32],
    [241, 58], [242, 72], [243, 98], [244, 110], [225, 159],
    [226, 0], [227, 135], [228, 159], [160, 8], [161, 8],
    [164, 7], [166, 2], [167, 1], [168, 0], [169, 10],
    [175, 18], [177, 15], [179, 30], [182, 20], [189, 120],
    [204, 145], [219, 120], [225, 12], [229, 133], [230, 50],
    [0, 1], [15, 16], [120, 121], [145, 146],
  ];
  for (const pair of extra) {
    if (pairs.length < 240) pairs.push(pair);
  }

  if (pairs.length !== 240) {
    throw new Error(`expected 240 match pairs, got ${pairs.length}`);
  }
  for (let i = 0; i < pairs.length; i++) {
    const [s, t] = pairs[i];
    if (s < 0 || s >= cpes.length || t < 0 || t >= 160) {
      throw new Error(`pair #${i} out of bounds: (${s}, ${t})`);
    }
  }

  return { cpes, pairs };
}

// ============================================================================
// 3. Independent Pure-JS Oracle (PURL ECMA-427/packageurl + NIST IR 7695/7696)
// ============================================================================

const HEX_UPPER = "0123456789ABCDEF";
const HEX_LOWER = "0123456789abcdef";

function isPurlUnreserved(b) {
  return (
    (b >= 0x41 && b <= 0x5a) || // A-Z
    (b >= 0x61 && b <= 0x7a) || // a-z
    (b >= 0x30 && b <= 0x39) || // 0-9
    b === 0x2d || // -
    b === 0x2e || // .
    b === 0x5f || // _
    b === 0x7e || // ~
    b === 0x3a // :
  );
}

// Characters that differ in percent-encoding between Blood purl_cpe and Rust packageurl 0.7.1:
// Blood encodes ! $ ' ( ) * everywhere and , & / in version/subpath; packageurl leaves them raw.
const FORBIDDEN_PARITY_CHARS = /[!$'()*]/;

function pctDecode(str) {
  const bytes = [];
  for (let i = 0; i < str.length; i++) {
    if (str[i] === "%") {
      if (i + 2 >= str.length) throw new Error(`bad pct: ${str}`);
      const v = parseInt(str.slice(i + 1, i + 3), 16);
      if (Number.isNaN(v)) throw new Error(`bad hex: ${str}`);
      bytes.push(v);
      i += 2;
    } else {
      const buf = Buffer.from(str[i], "utf8");
      for (const b of buf) bytes.push(b);
    }
  }
  return Buffer.from(bytes).toString("utf8");
}

function pctEncodePurl(str) {
  const buf = Buffer.from(str, "utf8");
  let out = "";
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    if (isPurlUnreserved(b)) {
      out += String.fromCharCode(b);
    } else {
      out += "%" + HEX_UPPER[(b >> 4) & 0xf] + HEX_UPPER[b & 0xf];
    }
  }
  return out;
}

const PURL_RULES = {
  apk: { ns: "req", nsCi: true, nmCi: true, verCi: false },
  bitbucket: { ns: "req", nsCi: true, nmCi: true, verCi: false },
  cargo: { ns: "pro", nsCi: false, nmCi: false, verCi: false },
  composer: { ns: "req", nsCi: true, nmCi: true, verCi: false },
  deb: { ns: "req", nsCi: true, nmCi: true, verCi: false },
  docker: { ns: "opt", nsCi: false, nmCi: false, verCi: false },
  gem: { ns: "pro", nsCi: false, nmCi: false, verCi: false },
  generic: { ns: "opt", nsCi: false, nmCi: false, verCi: false },
  github: { ns: "req", nsCi: true, nmCi: true, verCi: false },
  golang: { ns: "req", nsCi: true, nmCi: true, verCi: false },
  hex: { ns: "opt", nsCi: true, nmCi: true, verCi: false },
  huggingface: { ns: "req", nsCi: false, nmCi: false, verCi: true },
  maven: { ns: "req", nsCi: false, nmCi: false, verCi: false },
  mlflow: { ns: "pro", nsCi: false, nmCi: false, verCi: false },
  npm: { ns: "opt", nsCi: false, nmCi: false, verCi: false },
  nuget: { ns: "pro", nsCi: false, nmCi: false, verCi: false },
  oci: { ns: "pro", nsCi: false, nmCi: true, verCi: true },
  pypi: { ns: "pro", nsCi: false, nmCi: true, verCi: true },
  rpm: { ns: "req", nsCi: true, nmCi: false, verCi: false },
  swift: { ns: "req", nsCi: false, nmCi: false, verCi: false },
};

function parsePurlOracle(raw) {
  let rem = raw;

  // 1. Subpath
  let subpath = null;
  const hashIdx = rem.lastIndexOf("#");
  if (hashIdx !== -1) {
    const segs = rem
      .slice(hashIdx + 1)
      .split("/")
      .filter((s) => s.length > 0)
      .map((s) => {
        const d = pctDecode(s);
        if (d.includes("/")) throw new Error(`slash in subpath: ${raw}`);
        return d;
      })
      .filter((d) => d.length > 0 && d !== "." && d !== "..");
    if (segs.length === 0) throw new Error(`empty subpath after #: ${raw}`);
    subpath = segs.join("/");
    rem = rem.slice(0, hashIdx);
  }

  // 2. Qualifiers
  const quals = [];
  const seenKeys = new Set();
  const qIdx = rem.lastIndexOf("?");
  if (qIdx !== -1) {
    for (const pair of rem.slice(qIdx + 1).split("&")) {
      if (!pair) continue;
      const eq = pair.indexOf("=");
      if (eq === -1) throw new Error(`missing = in qualifier: ${raw}`);
      const k = pair.slice(0, eq).toLowerCase();
      if (!/^[a-z][a-z0-9._-]*$/.test(k)) throw new Error(`bad qual key ${k} in ${raw}`);
      if (seenKeys.has(k)) throw new Error(`dup qual key ${k} in ${raw}`);
      seenKeys.add(k);
      const v = pctDecode(pair.slice(eq + 1));
      if (v.length > 0) quals.push([k, v]);
    }
    quals.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    rem = rem.slice(0, qIdx);
  }

  // 3. Scheme (must be lowercase 'pkg:' for packageurl 0.7.1)
  const colonIdx = rem.indexOf(":");
  if (colonIdx === -1 || rem.slice(0, colonIdx) !== "pkg") {
    throw new Error(`bad scheme in ${raw}`);
  }
  let pos = colonIdx + 1;
  while (pos < rem.length && rem[pos] === "/") pos++;
  rem = rem.slice(pos);

  // 4. Type
  const slashIdx = rem.indexOf("/");
  if (slashIdx === -1) throw new Error(`missing type slash in ${raw}`);
  const pkgType = rem.slice(0, slashIdx).toLowerCase();
  rem = rem.slice(slashIdx + 1);

  // 5. Version (@ after last /)
  let version = null;
  const lastAt = rem.lastIndexOf("@");
  const lastSlash = rem.lastIndexOf("/");
  if (lastAt !== -1 && (lastSlash === -1 || lastAt > lastSlash)) {
    version = pctDecode(rem.slice(lastAt + 1));
    if (!version) throw new Error(`empty version in ${raw}`);
    rem = rem.slice(0, lastAt);
  }
  if (rem.endsWith("/")) throw new Error(`trailing slash before version/end: ${raw}`);

  // 6. Namespace and name
  const nmSlash = rem.lastIndexOf("/");
  let ns = null;
  let name;
  if (nmSlash === -1) {
    name = pctDecode(rem);
  } else {
    name = pctDecode(rem.slice(nmSlash + 1));
    const nsSegs = rem
      .slice(0, nmSlash)
      .split("/")
      .filter((s) => s.length > 0)
      .map((s) => {
        const d = pctDecode(s);
        if (d.includes("/") || d === "." || d === "..") throw new Error(`bad ns seg in ${raw}`);
        return d;
      });
    if (nsSegs.length > 0) ns = nsSegs.join("/");
  }

  // Parity & type-rule checks
  const rule = PURL_RULES[pkgType];
  if (!rule) throw new Error(`unlisted PURL type ${pkgType} in ${raw}`);
  if (rule.ns === "req" && ns === null) throw new Error(`missing required ns for ${pkgType}: ${raw}`);
  if (rule.ns === "pro" && ns !== null) throw new Error(`prohibited ns for ${pkgType}: ${raw}`);

  if (pkgType === "npm" && name !== name.toLowerCase()) {
    throw new Error(`npm name must be lowercase for Blood/packageurl parity: ${raw}`);
  }
  if ((pkgType === "golang" || pkgType === "apk" || pkgType === "oci") && name !== name.toLowerCase()) {
    throw new Error(`${pkgType} name must be lowercase for Blood/packageurl parity: ${raw}`);
  }
  if ((pkgType === "oci" || pkgType === "pypi") && version && version !== version.toLowerCase()) {
    throw new Error(`${pkgType} version must be lowercase for Blood/packageurl parity: ${raw}`);
  }
  if (pkgType === "pypi" && (/[.]/.test(name) || /[_-]{2}/.test(name))) {
    throw new Error(`pypi name must avoid dots/consecutive seps for Blood/packageurl parity: ${raw}`);
  }

  if (rule.nsCi && ns !== null) ns = ns.toLowerCase();
  if (pkgType === "pypi") {
    name = name.toLowerCase().replace(/_/g, "-");
  } else if (pkgType === "mlflow") {
    const repoUrl = quals.find(([k]) => k === "repository_url")?.[1] ?? "";
    if (repoUrl.includes("databricks")) name = name.toLowerCase();
  } else if (rule.nmCi) {
    name = name.toLowerCase();
  }
  if (rule.verCi && version !== null) version = version.toLowerCase();

  // Enforce encoding parity invariants across all decoded strings
  for (const s of [ns ?? "", name, version ?? "", subpath ?? "", ...quals.map(([, v]) => v)]) {
    if (FORBIDDEN_PARITY_CHARS.test(s)) {
      throw new Error(`forbidden parity char in decoded component ${JSON.stringify(s)} of ${raw}`);
    }
  }
  if (version && /[,&/]/.test(version)) {
    throw new Error(`version contains ,&/ which differs in packageurl ENCODE_SET: ${raw}`);
  }
  if (subpath && /[,&]/.test(subpath)) {
    throw new Error(`subpath contains ,& which differs in packageurl ENCODE_SET: ${raw}`);
  }

  // Canonical string
  let canonical = `pkg:${pkgType}/`;
  if (ns !== null) {
    canonical += ns.split("/").map(pctEncodePurl).join("/") + "/";
  }
  canonical += pctEncodePurl(name);
  if (version !== null) {
    canonical += "@" + pctEncodePurl(version);
  }
  if (quals.length > 0) {
    canonical += "?" + quals.map(([k, v]) => `${k}=${pctEncodePurl(v)}`).join("&");
  }
  if (subpath !== null) {
    canonical += "#" + subpath.split("/").map(pctEncodePurl).join("/");
  }

  return { pkgType, ns, name, version, quals, subpath, canonical };
}

// --- CPE 2.3 NIST IR 7695 / 7696 Oracle ---

const CPE_ATTRS = [
  "part", "vendor", "product", "version", "update", "edition",
  "language", "sw_edition", "target_sw", "target_hw", "other",
];

function isAsciiAlnum(c) {
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
}

function isCpeQuotablePunct(c) {
  return c >= 0x21 && c <= 0x7e && !isAsciiAlnum(c) && c !== 95;
}

function parseCpeFsOracle(fsStr, mustBeConcrete) {
  if (!fsStr.startsWith("cpe:2.3:")) throw new Error(`bad CPE prefix: ${fsStr}`);
  const fields = [];
  let start = 8;
  let esc = false;
  for (let i = 8; i < fsStr.length; i++) {
    const ch = fsStr[i];
    if (esc) {
      esc = false;
    } else if (ch === "\\") {
      esc = true;
    } else if (ch === ":") {
      fields.push(fsStr.slice(start, i));
      start = i + 1;
    }
  }
  if (esc) throw new Error(`trailing backslash in CPE: ${fsStr}`);
  fields.push(fsStr.slice(start));
  if (fields.length !== 11) throw new Error(`expected 11 CPE fields, got ${fields.length}: ${fsStr}`);

  // Parse part
  const pRaw = fields[0].toLowerCase();
  let part;
  if (pRaw === "*") part = { kind: "ANY" };
  else if (pRaw === "-") part = { kind: "NA" };
  else if (pRaw === "a" || pRaw === "o" || pRaw === "h") part = { kind: "VAL", val: pRaw };
  else throw new Error(`bad part ${fields[0]} in ${fsStr}`);

  const vals = [part];
  for (let f = 1; f < 11; f++) {
    const s = fields[f];
    if (!s) throw new Error(`empty CPE field ${f} in ${fsStr}`);
    if (s === "*") {
      vals.push({ kind: "ANY" });
      continue;
    }
    if (s === "-") {
      vals.push({ kind: "NA" });
      continue;
    }
    if (s === "\\-") throw new Error(`standalone \\- rejected by cpe-nistir: ${fsStr}`);
    // Unbind FS -> WFN + validate 6-state wildcard DFA
    let out = "";
    let phase = 0; // 0=start, 1=lead?, 2=lead*, 3=core, 4=trail*, 5=trail?
    let hasWild = false;
    const step = (tok) => {
      if (phase === 0) return tok === 1 ? 2 : tok === 2 ? 1 : 3;
      if (phase === 1) return tok === 2 ? 1 : tok === 0 ? 3 : 255;
      if (phase === 2) return tok === 0 ? 3 : 255;
      if (phase === 3) return tok === 0 ? 3 : tok === 1 ? 4 : 5;
      if (phase === 4) return 255;
      return tok === 2 ? 5 : 255;
    };
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c === 92) {
        if (i + 1 >= s.length) throw new Error(`dangling \\ in ${fsStr}`);
        const nx = s.charCodeAt(i + 1);
        if (nx === 95) throw new Error(`escaped underscore \\_ differs in cpe-nistir: ${fsStr}`);
        if (!isCpeQuotablePunct(nx)) throw new Error(`invalid escape \\${s[i + 1]} in ${fsStr}`);
        phase = step(0);
        if (phase === 255) throw new Error(`invalid wildcard placement in ${fsStr}`);
        out += "\\" + s[i + 1];
        i++;
      } else if (c === 42) {
        hasWild = true;
        phase = step(1);
        if (phase === 255) throw new Error(`invalid * wildcard in ${fsStr}`);
        out += "*";
      } else if (c === 63) {
        hasWild = true;
        phase = step(2);
        if (phase === 255) throw new Error(`invalid ? wildcard in ${fsStr}`);
        out += "?";
      } else if (c === 45 || c === 46) {
        phase = step(0);
        if (phase === 255) throw new Error(`invalid wildcard placement in ${fsStr}`);
        out += "\\" + s[i];
      } else if (isAsciiAlnum(c) || c === 95) {
        phase = step(0);
        if (phase === 255) throw new Error(`invalid wildcard placement in ${fsStr}`);
        out += s[i];
      } else {
        throw new Error(`unquoted punct ${s[i]} in ${fsStr}`);
      }
    }
    if (phase === 2) throw new Error(`invalid lone * in ${fsStr}`);
    if (mustBeConcrete && hasWild) {
      throw new Error(`concrete asset CPE must not have wildcards: ${fsStr}`);
    }
    if (f === 6) {
      // Validate RFC 5646 subset required by cpe-nistir
      if (!/^[A-Za-z]{2,3}(?:-(?:[A-Za-z]{2}|[0-9]{3}))?$/.test(s)) {
        throw new Error(`language ${s} not valid for cpe-nistir in ${fsStr}`);
      }
    }
    vals.push({ kind: "VAL", val: out });
  }
  return vals;
}

function cpeToFs(wfn) {
  const bindVal = (v) => {
    if (v.kind === "ANY") return "*";
    if (v.kind === "NA") return "-";
    let out = "";
    const s = v.val;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === "\\" && i + 1 < s.length) {
        const nx = s[i + 1];
        if (nx === "-" || nx === ".") out += nx;
        else out += "\\" + nx;
        i++;
      } else {
        out += s[i];
      }
    }
    return out;
  };
  return "cpe:2.3:" + wfn.map(bindVal).join(":");
}

function cpeToUri(wfn) {
  const bindUri = (v) => {
    if (v.kind === "ANY") return "";
    if (v.kind === "NA") return "-";
    let out = "";
    const s = v.val;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === "\\" && i + 1 < s.length) {
        const nx = s.charCodeAt(i + 1);
        if (nx === 45 || nx === 46) out += s[i + 1];
        else out += "%" + HEX_LOWER[(nx >> 4) & 0xf] + HEX_LOWER[nx & 0xf];
        i++;
      } else if (s[i] === "?") {
        out += "%01";
      } else if (s[i] === "*") {
        out += "%02";
      } else {
        out += s[i];
      }
    }
    return out;
  };
  const parts = [0, 1, 2, 3, 4].map((i) => bindUri(wfn[i]));
  const needsPack = wfn[7].kind !== "ANY" || wfn[8].kind !== "ANY" || wfn[9].kind !== "ANY" || wfn[10].kind !== "ANY";
  if (needsPack) {
    parts.push(`~${bindUri(wfn[5])}~${bindUri(wfn[7])}~${bindUri(wfn[8])}~${bindUri(wfn[9])}~${bindUri(wfn[10])}`);
  } else {
    parts.push(bindUri(wfn[5]));
  }
  parts.push(bindUri(wfn[6]));
  let last = 0;
  for (let i = 0; i < 7; i++) if (parts[i].length > 0) last = i + 1;
  return "cpe:/" + parts.slice(0, last).join(":");
}

function cpeToWfn(wfn) {
  const items = [];
  for (let i = 0; i < 11; i++) {
    const v = wfn[i];
    if (v.kind === "ANY") continue;
    if (v.kind === "NA") items.push(`${CPE_ATTRS[i]}=NA`);
    else items.push(`${CPE_ATTRS[i]}="${v.val}"`);
  }
  return `wfn:[${items.join(",")}]`;
}

function literalAndWildcards(s) {
  const low = s.toLowerCase();
  const n = low.length;
  let start = 0;
  let begins;
  if (low[0] === "*") {
    start = 1;
    begins = null;
  } else {
    let q = 0;
    while (start < n && low[start] === "?") {
      start++;
      q++;
    }
    begins = q;
  }
  const unquoted = (idx) => {
    let cnt = 0;
    while (idx > start + cnt && low[idx - cnt - 1] === "\\") cnt++;
    return cnt % 2 === 0;
  };
  let end = n;
  let ends;
  if (end > start && low[end - 1] === "*" && unquoted(end - 1)) {
    end--;
    ends = null;
  } else {
    let q = 0;
    while (end > start && low[end - 1] === "?" && unquoted(end - 1)) {
      end--;
      q++;
    }
    ends = q;
  }
  const lit = [];
  let i = start;
  while (i < end) {
    if (low[i] === "\\" && i + 1 < end) {
      lit.push(low.charCodeAt(i + 1));
      i += 2;
    } else {
      lit.push(low.charCodeAt(i));
      i++;
    }
  }
  return { lit, begins, ends, hasWild: begins === null || ends === null || begins > 0 || ends > 0 };
}

function compareCpeVal(s, t) {
  if (t.kind === "VAL") {
    const td = literalAndWildcards(t.val);
    if (td.hasWild) throw new Error(`target has wildcard: ${t.val}`);
  }
  if (s.kind === "ANY" && t.kind === "ANY") return 0; // Equal
  if (s.kind === "ANY") return 1; // Superset
  if (t.kind === "ANY") return 2; // Subset
  if (s.kind === "NA" && t.kind === "NA") return 0;
  if (s.kind === "NA" || t.kind === "NA") return 3; // Disjoint
  if (s.val.toLowerCase() === t.val.toLowerCase()) return 0;
  const sd = literalAndWildcards(s.val);
  if (!sd.hasWild) return 3;
  const td = literalAndWildcards(t.val);
  if (sd.lit.length > td.lit.length) return 3;
  const total = td.lit.length - sd.lit.length;
  const lowest = sd.ends === null ? 0 : Math.max(0, total - sd.ends);
  const highest = sd.begins === null ? total : Math.min(total, sd.begins);
  if (lowest > highest) return 3;
  for (let off = lowest; off <= highest; off++) {
    let ok = true;
    for (let j = 0; j < sd.lit.length; j++) {
      if (td.lit[off + j] !== sd.lit[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return 1; // Superset
  }
  return 3; // Disjoint
}

function compareCpeOracle(src, tgt) {
  let hasSub = false;
  let hasSup = false;
  for (let i = 0; i < 11; i++) {
    const r = compareCpeVal(src[i], tgt[i]);
    if (r === 3) return 3;
    if (r === 1) hasSup = true;
    if (r === 2) hasSub = true;
  }
  if (hasSub && hasSup) return 3;
  if (hasSup) return 1;
  if (hasSub) return 2;
  return 0;
}

// ============================================================================
// 4. Generate, Cross-Validate, Serialize "PCPE", and Print Oracle Checksum
// ============================================================================

const purls = generatePurls();
const { cpes, pairs } = generateCpesAndPairs();

let h = mix64(mix64(mix64(FNV_OFFSET, BigInt(purls.length)), BigInt(cpes.length)), BigInt(pairs.length));

let totalPurlCanonBytes = 0;
for (const raw of purls) {
  const p = parsePurlOracle(raw);
  h = foldStr64(h, p.pkgType);
  h = foldOptStr64(h, p.ns);
  h = foldStr64(h, p.name);
  h = foldOptStr64(h, p.version);
  h = mix64(h, BigInt(p.quals.length));
  for (const [k, v] of p.quals) {
    h = foldStr64(h, k);
    h = foldStr64(h, v);
  }
  h = foldOptStr64(h, p.subpath);
  h = foldStr64(h, p.canonical);
  totalPurlCanonBytes += Buffer.byteLength(p.canonical, "utf8");
}

const parsedCpes = [];
let totalCpeOutBytes = 0;
for (let i = 0; i < cpes.length; i++) {
  const wfn = parseCpeFsOracle(cpes[i], i < 160);
  const fsOut = cpeToFs(wfn);
  const uriOut = cpeToUri(wfn);
  const wfnOut = cpeToWfn(wfn);
  h = foldStr64(h, fsOut);
  h = foldStr64(h, uriOut);
  h = foldStr64(h, wfnOut);
  totalCpeOutBytes += Buffer.byteLength(fsOut) + Buffer.byteLength(uriOut) + Buffer.byteLength(wfnOut);
  parsedCpes.push(wfn);
}

const relCounts = [0n, 0n, 0n, 0n];
for (const [si, ti] of pairs) {
  const rel = compareCpeOracle(parsedCpes[si], parsedCpes[ti]);
  relCounts[rel] += 1n;
  h = mix64(h, BigInt(rel));
}
for (let r = 0; r < 4; r++) {
  h = mix64(h, relCounts[r]);
}

// Serialize binary container "PCPE"
const chunks = [];
const hdr = Buffer.alloc(16);
hdr.write("PCPE", 0, "ascii");
hdr.writeUInt32LE(purls.length, 4);
hdr.writeUInt32LE(cpes.length, 8);
hdr.writeUInt32LE(pairs.length, 12);
chunks.push(hdr);

for (const raw of purls) {
  const b = Buffer.from(raw, "utf8");
  const rec = Buffer.alloc(2 + b.length);
  rec.writeUInt16LE(b.length, 0);
  b.copy(rec, 2);
  chunks.push(rec);
}

for (const raw of cpes) {
  const b = Buffer.from(raw, "utf8");
  const rec = Buffer.alloc(2 + b.length);
  rec.writeUInt16LE(b.length, 0);
  b.copy(rec, 2);
  chunks.push(rec);
}

for (const [si, ti] of pairs) {
  const rec = Buffer.alloc(4);
  rec.writeUInt16LE(si, 0);
  rec.writeUInt16LE(ti, 2);
  chunks.push(rec);
}

const payload = Buffer.concat(chunks);
const sha = createHash("sha256").update(payload).digest("hex");
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, payload);

console.log(
  `wrote ${outPath}: ${payload.length} bytes (purls=${purls.length} [canon=${totalPurlCanonBytes}B], cpes=${cpes.length} [bindings=${totalCpeOutBytes}B], pairs=${pairs.length} [eq=${relCounts[0]}, sup=${relCounts[1]}, sub=${relCounts[2]}, disj=${relCounts[3]}])`
);
console.log(`sha256=${sha}`);
console.log(`oracle_checksum=0x${h.toString(16).padStart(16, "0")} (${h.toString()})`);
