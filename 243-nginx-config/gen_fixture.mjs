#!/usr/bin/env node
// Deterministic fixture generator for 243-nginx-config benchmark.
// Produces a realistic multi-tenant production nginx.conf (~245 KiB) that is
// 100% accepted by both Blood `nginx_config` v0.1.0 and Rust `nginx-config` 0.13.2
// (`nginx_config::parse_main`).

import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, "fixture.bin");

// Deterministic Mulberry32 PRNG (fixed seed, zero wall-clock/Math.random dependency)
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(0x2430_cafe);
const pick = (arr) => arr[Math.floor(rng() * arr.length)];
const pad2 = (n) => String(n).padStart(2, "0");

const REGIONS = ["us-east", "us-west", "eu-central", "eu-west", "ap-south"];
const TIERS = ["enterprise", "business", "growth", "standard"];
const METHODS_SETS = [
  ["GET", "HEAD"],
  ["GET", "HEAD", "OPTIONS"],
  ["GET", "POST"],
];
const ERROR_LEVELS = ["warn", "error", "notice"];
const CACHE_TIMES = ["5m", "10m", "15m", "30m", "1h"];
const READ_TIMEOUTS = ["30s", "45s", "60s", "90s"];
const CONNECT_TIMEOUTS = ["3s", "5s", "10s"];
const BODY_SIZES = ["8m", "16m", "32m", "64m"];
const BACKLOGS = [256, 512, 1024, 2048];
const EXPIRES_STATIC = ["7d", "14d", "30d", "90d"];

function generateNginxConf() {
  const lines = [];

  lines.push("# Multi-tenant edge proxy configuration (synthetic benchmark corpus)");
  lines.push("# Compatible with nginx.conf and tailhook/nginx-config 0.13.2 parse_main");
  lines.push("daemon off;");
  lines.push("master_process on;");
  lines.push("worker_processes auto;");
  lines.push("error_log /var/log/nginx/error.log warn;");
  lines.push("");
  lines.push("http {");
  lines.push("    # Global HTTP defaults");
  lines.push("    default_type application/octet-stream;");
  lines.push("    server_tokens off;");
  lines.push("    etag on;");
  lines.push("    recursive_error_pages on;");
  lines.push("    chunked_transfer_encoding on;");
  lines.push("    keepalive_timeout 65s 60s;");
  lines.push("    client_max_body_size 32m;");
  lines.push("    gzip on;");
  lines.push("    gzip_static on;");
  lines.push("    gzip_proxied expired no-cache no-store private auth;");
  lines.push("    access_log /var/log/nginx/access.log main buffer=64k flush=5s;");
  lines.push("    error_log /var/log/nginx/http-error.log warn;");
  lines.push("    real_ip_header X-Forwarded-For;");
  lines.push("    real_ip_recursive on;");
  lines.push("    set_real_ip_from 10.0.0.0/8;");
  lines.push("    set_real_ip_from 172.16.0.0/12;");
  lines.push("    set_real_ip_from 192.168.0.0/16;");
  lines.push("    include /etc/nginx/conf.d/shared.conf;");

  // 15 routing / classification map blocks (canonical directive order:
  // volatile -> hostnames -> default -> includes -> patterns)
  for (let m = 0; m < 15; m++) {
    const mid = pad2(m);
    const region = REGIONS[m % REGIONS.length];
    const isVolatile = m % 3 === 0;
    const isHostnames = m % 2 === 0;
    const srcVar = isHostnames ? "$host" : "$http_x_route_key";
    lines.push("");
    lines.push(`    # Routing map pool ${mid} (${region})`);
    lines.push(`    map ${srcVar} $pool_route_${mid} {`);
    if (isVolatile) {
      lines.push("        volatile;");
    }
    if (isHostnames) {
      lines.push("        hostnames;");
    }
    lines.push(`        default pool_${mid}_primary;`);
    if (m % 5 === 0) {
      lines.push(`        include /etc/nginx/maps/pool-${mid}.map;`);
    }
    for (let e = 0; e < 8; e++) {
      const eid = pad2(e);
      if (isHostnames) {
        if (e % 3 === 0) {
          lines.push(`        *.svc-${eid}.pool-${mid}.example.test pool_${mid}_node_${eid};`);
        } else if (e % 3 === 1) {
          lines.push(`        .cdn-${eid}.pool-${mid}.example.test pool_${mid}_edge_${eid};`);
        } else {
          lines.push(`        api-${eid}.pool-${mid}.example.test pool_${mid}_api_${eid};`);
        }
      } else {
        if (e % 2 === 0) {
          lines.push(`        ~^tier-${eid}-[a-z]+$ pool_${mid}_tier_${eid};`);
        } else {
          lines.push(`        shard-${mid}-${eid} pool_${mid}_shard_${eid};`);
        }
      }
    }
    lines.push("    }");
  }

  // 62 multi-tenant server virtual hosts (434 location blocks, 124 if blocks,
  // 62 limit_except blocks, full proxy/header/rewrite/return/gzip/ssl directives -> ~252 KiB)
  const NUM_SERVERS = 62;
  for (let s = 0; s < NUM_SERVERS; s++) {
    const sid = pad2(s);
    const region = REGIONS[s % REGIONS.length];
    const tier = TIERS[s % TIERS.length];
    const poolIdx = pad2(s % 15);
    const octetC = 10 + Math.floor(s / 10);
    const octetD = 10 + (s % 10);
    const backlog = pick(BACKLOGS);
    const errLevel = pick(ERROR_LEVELS);
    const bodySize = pick(BODY_SIZES);
    const cacheTime = pick(CACHE_TIMES);
    const readTo = pick(READ_TIMEOUTS);
    const connTo = pick(CONNECT_TIMEOUTS);
    const expStatic = pick(EXPIRES_STATIC);
    const methods = pick(METHODS_SETS);

    lines.push("");
    lines.push(`    # Virtual host tenant-${sid} (region=${region}, tier=${tier})`);
    lines.push("    server {");
    if (s === 0) {
      lines.push("        listen 80 default_server;");
      lines.push("        listen 443 default_server ssl http2 reuseport;");
    } else {
      lines.push("        listen 80;");
      lines.push("        listen 443 ssl http2;");
    }
    lines.push("        listen [::]:443 ssl http2;");
    if (s % 2 === 0) {
      lines.push(`        listen 10.40.${octetC}.${octetD}:8080 backlog=${backlog};`);
    } else {
      lines.push(`        listen *:${8400 + s} ssl http2 backlog=${backlog};`);
    }
    lines.push(`        server_name tenant-${sid}.example.test *.tenant-${sid}.example.test .assets-${sid}.example.test;`);
    lines.push(`        ssl_certificate /etc/nginx/certs/tenant-${sid}/fullchain.pem;`);
    lines.push(`        ssl_certificate_key /etc/nginx/certs/tenant-${sid}/privkey.pem;`);
    lines.push(`        root /var/www/tenant-${sid}/public;`);
    lines.push("        index index.html index.htm;");
    lines.push(`        client_max_body_size ${bodySize};`);
    lines.push('        add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;');
    lines.push("        add_header X-Frame-Options SAMEORIGIN always;");
    lines.push("        add_header X-Content-Type-Options nosniff always;");
    lines.push(`        add_header Content-Security-Policy "default-src 'self'; connect-src 'self' https://api.tenant-${sid}.example.test" always;`);
    lines.push(`        access_log /var/log/nginx/tenant-${sid}.log main buffer=32k flush=10s;`);
    lines.push(`        error_log /var/log/nginx/tenant-${sid}-error.log ${errLevel};`);
    lines.push("        error_page 404 /errors/404.html;");
    lines.push("        error_page 500 502 503 504 =502 /errors/50x.html;");
    lines.push("        gzip on;");
    lines.push("        gzip_static always;");
    lines.push("        gzip_proxied any;");
    lines.push("");

    // Location 1: exact health check
    lines.push("        location = /healthz {");
    lines.push("            access_log off;");
    lines.push('            add_header Cache-Control "no-cache, no-store, must-revalidate" always;');
    lines.push(`            return 200 "tenant-${sid} healthy";`);
    lines.push("        }");
    lines.push("");

    // Location 2: preferential prefix static assets
    lines.push("        location ^~ /static/ {");
    lines.push(`            alias /var/www/shared/tenant-${sid}/static/;`);
    lines.push(`            expires ${expStatic};`);
    lines.push("            etag on;");
    lines.push("            try_files $uri =404;");
    lines.push("        }");
    lines.push("");

    // Location 3: case-insensitive regex media assets
    lines.push("        location ~* \\.(js|css|png|jpg|webp|svg|woff2)$ {");
    lines.push("            expires modified 14d;");
    lines.push("            access_log off;");
    lines.push("            add_header Access-Control-Allow-Origin *;");
    lines.push("            add_header X-Asset-Cache hit always;");
    lines.push("        }");
    lines.push("");

    // Location 4: case-sensitive regex versioned API proxy
    lines.push("        location ~ ^/api/v[0-9]+/ {");
    lines.push(`            set $tenant_slug tenant-${sid};`);
    lines.push(`            set $route_pool $pool_route_${poolIdx};`);
    lines.push("            if ($request_method = OPTIONS) {");
    lines.push("                add_header Access-Control-Allow-Origin *;");
    lines.push('                add_header Access-Control-Allow-Methods "GET, POST, PUT, DELETE, OPTIONS";');
    lines.push("                return 204;");
    lines.push("            }");
    lines.push("            if ($http_user_agent ~* badbot) {");
    lines.push("                return 403;");
    lines.push("            }");
    lines.push("            rewrite ^/api/v1/(.*)$ /api/v2/$1 break;");
    lines.push(`            proxy_pass http://10.50.${octetC}.${octetD}:8080;`);
    lines.push("            proxy_http_version 1.1;");
    lines.push("            proxy_set_header Host $host;");
    lines.push("            proxy_set_header X-Real-IP $remote_addr;");
    lines.push("            proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;");
    lines.push("            proxy_set_header X-Forwarded-Proto $scheme;");
    lines.push(`            proxy_set_header X-Tenant-Id tenant-${sid};`);
    lines.push(`            proxy_connect_timeout ${connTo};`);
    lines.push(`            proxy_read_timeout ${readTo};`);
    lines.push("            proxy_buffering on;");
    lines.push("            proxy_intercept_errors on;");
    lines.push("            proxy_pass_request_headers on;");
    lines.push("            proxy_pass_request_body on;");
    lines.push("            proxy_cache edge_cache;");
    lines.push("            proxy_cache_key $scheme$host$request_uri;");
    lines.push(`            proxy_cache_valid 200 302 ${cacheTime};`);
    lines.push("            proxy_next_upstream error timeout http_502 http_503 http_504;");
    lines.push("            proxy_next_upstream_tries 3;");
    lines.push("            proxy_next_upstream_timeout 15s;");
    lines.push("            proxy_hide_header X-Powered-By;");
    lines.push("            proxy_ignore_headers Set-Cookie X-Accel-Expires;");
    lines.push("        }");
    lines.push("");

    // Location 5: admin with limit_except + access control
    lines.push("        location /admin/ {");
    lines.push(`            limit_except ${methods.join(" ")} {`);
    lines.push("                allow 10.0.0.0/8;");
    lines.push("                allow 192.168.0.0/16;");
    lines.push("                deny all;");
    lines.push("            }");
    lines.push(`            proxy_pass http://10.60.${octetC}.${octetD}:9000;`);
    lines.push("            proxy_http_version 1.1;");
    lines.push("            proxy_set_header Host $host;");
    lines.push("            proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;");
    lines.push("        }");
    lines.push("");

    // Location 6: SPA root + internal named fallback
    lines.push("        location / {");
    lines.push("            rewrite ^/legacy/(.*)$ /app/$1 permanent;");
    lines.push("            try_files $uri $uri/ @fallback;");
    lines.push("        }");
    lines.push("");
    lines.push("        location @fallback {");
    lines.push("            internal;");
    if (s % 4 === 0) {
      lines.push("            empty_gif;");
    } else {
      lines.push("            return 302 https://$host/maintenance.html;");
    }
    lines.push("        }");
    lines.push("    }");
  }

  lines.push("}");
  lines.push("");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Independent JS Oracle: FNV-1a 64-bit DFS pre-order checksum
// ---------------------------------------------------------------------------
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldStr(h, s) {
  const b = Buffer.from(s, "utf8");
  h = mix(h, b.length);
  return foldBytes(h, b);
}

// Lexer + DFS parser oracle independent of Blood and Rust
function oracleLex(text) {
  const toks = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i++;
      continue;
    }
    if (ch === "#") {
      while (i < n && text[i] !== "\n" && text[i] !== "\r") i++;
      continue;
    }
    if (ch === "{" || ch === "}" || ch === ";") {
      toks.push({ kind: ch, value: ch });
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const q = ch;
      i++;
      let val = "";
      while (i < n && text[i] !== q) {
        if (text[i] === "\\" && i + 1 < n) {
          const nxt = text[i + 1];
          if (nxt === q) { val += q; i += 2; }
          else if (nxt === "\\") { val += "\\"; i += 2; }
          else if (nxt === "n") { val += "\n"; i += 2; }
          else if (nxt === "r") { val += "\r"; i += 2; }
          else if (nxt === "t") { val += "\t"; i += 2; }
          else { val += "\\" + nxt; i += 2; }
        } else {
          val += text[i++];
        }
      }
      if (i >= n) throw new Error("unterminated string");
      i++;
      toks.push({ kind: "STR", value: val });
      continue;
    }
    let start = i;
    while (i < n) {
      const c = text[i];
      if (c === " " || c === "\t" || c === "\r" || c === "\n" || c === ";" || c === "{" || c === "}" || c === '"' || c === "'") {
        break;
      }
      if (c === "\\" && i + 1 < n) {
        i += 2;
        continue;
      }
      if (c === "$" && i + 1 < n && text[i + 1] === "{") {
        const close = text.indexOf("}", i + 2);
        if (close === -1) throw new Error("unterminated ${");
        i = close + 1;
        continue;
      }
      i++;
    }
    toks.push({ kind: "STR", value: text.slice(start, i) });
  }
  return toks;
}

function oracleComputeFnv(buf) {
  const text = buf.toString("utf8");
  const toks = oracleLex(text);
  let pos = 0;
  let h = FNV_OFFSET;
  let totalDirs = 0;
  let totalBlocks = 0;

  function parseBlock(depth, inBlock) {
    while (pos < toks.length) {
      const t = toks[pos];
      if (t.kind === "}") {
        if (!inBlock) throw new Error("unexpected }");
        pos++;
        return;
      }
      if (t.kind !== "STR") throw new Error(`unexpected token ${t.kind}`);
      const name = t.value;
      pos++;
      const args = [];
      let hasBlock = false;
      while (pos < toks.length) {
        const nt = toks[pos];
        if (nt.kind === ";") {
          pos++;
          break;
        }
        if (nt.kind === "{") {
          pos++;
          hasBlock = true;
          break;
        }
        if (nt.kind === "STR") {
          args.push(nt.value);
          pos++;
        } else {
          throw new Error(`unexpected ${nt.kind} inside directive ${name}`);
        }
      }
      totalDirs++;
      if (hasBlock) totalBlocks++;
      h = mix(h, 0x44);
      h = mix(h, depth);
      h = foldStr(h, name);
      h = mix(h, args.length);
      for (const a of args) {
        h = foldStr(h, a);
      }
      h = mix(h, hasBlock ? 1 : 0);
      if (hasBlock) {
        parseBlock(depth + 1, true);
      }
    }
    if (inBlock) throw new Error("unclosed block");
  }

  parseBlock(0, false);
  h = mix(h, 0x45);
  h = mix(h, totalDirs);
  h = mix(h, totalBlocks);
  h = mix(h, buf.length);
  if (h === REJECTED) h ^= 1n;
  return { hash: h, totalDirs, totalBlocks };
}

const confText = generateNginxConf();
const buf = Buffer.from(confText, "utf8");
writeFileSync(OUT_PATH, buf);

const sha256 = createHash("sha256").update(buf).digest("hex");
const { hash, totalDirs, totalBlocks } = oracleComputeFnv(buf);
const hex = "0x" + hash.toString(16).padStart(16, "0");

console.log(`fixture: ${OUT_PATH}`);
console.log(`bytes:   ${buf.length} (${(buf.length / 1024).toFixed(2)} KiB)`);
console.log(`sha256:  ${sha256}`);
console.log(`dirs:    ${totalDirs}, blocks: ${totalBlocks}`);
console.log(`fnv1a:   ${hex} (${hash.toString(10)})`);
