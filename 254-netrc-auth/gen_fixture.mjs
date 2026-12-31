#!/usr/bin/env node
// Deterministic `.netrc` benchmark corpus generator (`fixture.bin`) and
// independent byte-level FNV-1a 64-bit parity oracle matching crates.io
// `netrc-rs 0.1.2` (`Netrc::parse(s, false)`).
//
// Format: sequence of length-prefixed records (`u32 LE byte_len` + UTF-8 `.netrc` payload).
// Zero Math.random(), zero Date/time — running twice produces the exact same SHA-256.
//
// Note on crates.io `netrc-rs 0.1.2` compatibility:
// - Crates.io `0.1.2` (VCS SHA `e1f5792a`) does NOT skip `#` comments under
//   `Netrc::parse(s, false)` (comment skipping was only added post-0.1.2 on GitHub HEAD).
// - Crates.io `0.1.2` `Tokens::next_commands()` advances `Chars` by byte length
//   (`0..=line.len()`), so `macdef` bodies in this corpus use pure ASCII lines and LF
//   (`\n`) terminated by `\n\n`, while entries outside `macdef` freely mix LF/CRLF,
//   tabs/spaces, varied field order, duplicate hosts, and UTF-8 tokens.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

function makeRng(seed) {
  let state = seed >>> 0;
  return function nextU32() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

const rng = makeRng(0x254b8d19);

function pick(arr) {
  return arr[rng() % arr.length];
}

function randRange(lo, hi) {
  return lo + (rng() % (hi - lo + 1));
}

function pad3(n) {
  return String(n).padStart(3, "0");
}

function pad4(n) {
  return String(n).padStart(4, "0");
}

function buildFixtureFiles() {
  const hosts = [
    "git.ci.example",
    "packages.registry.example",
    "artifacts.build.example",
    "ftp-eu.mirror.example",
    "ftp-us.mirror.example",
    "npm.pkg.example",
    "pypi.pkg.example",
    "cargo.pkg.example",
    "docker.hub.example",
    "releases.cdn.example",
    "api-staging.svc.example",
    "api-prod.svc.example",
    "maven.repo.example",
    "helm.charts.example",
    "backup.vault.example",
    "docs.static.example",
    "metrics.ingest.example",
    "tarballs.dist.example",
    "região.pkg.example",
    "s3-gw.storage.example",
  ];

  const userPrefixes = [
    "demo-user",
    "ci-bot",
    "release-bot",
    "pkg-sync",
    "build-agent",
    "mirror-svc",
    "deploy-demo",
    "reader-demo",
  ];

  const passPrefixes = [
    "synthetic-tok",
    "sample-pass",
    "demo-cred",
    "ci-fixture",
    "mock-secret",
  ];

  const acctPrefixes = [
    "acct-tier",
    "org-unit",
    "billing-demo",
    "team-ci",
  ];

  const macroTemplates = [
    {
      name: "init",
      cmds: [
        "cd /releases/stable",
        "binary",
        "prompt off",
        "ls -la",
        "quit",
      ],
    },
    {
      name: "deploy_tar",
      cmds: [
        "cd /incoming/builds",
        "binary",
        "put bundle-v1.tar.gz",
        "chmod 644 bundle-v1.tar.gz",
        "quit",
      ],
    },
    {
      name: "sync_mirror",
      cmds: [
        "cd /pub/mirrors/packages",
        "type image",
        "mget index-*.json",
        "quit",
      ],
    },
    {
      name: "fetch_checksums",
      cmds: [
        "cd /pub/sha256",
        "ascii",
        "get SHA256SUMS.txt",
        "quit",
      ],
    },
  ];

  const files = [];
  const TOTAL_FILES = 185;

  for (let f = 0; f < TOTAL_FILES; f++) {
    const chunks = [];
    const eol = (f % 5 === 0) ? "\r\n" : "\n";
    const machineCount = randRange(10, 17);
    const indentStyle = pick(["  ", "    ", "\t"]);
    const compactFile = (f % 4 === 1);

    for (let m = 0; m < machineCount; m++) {
      // Allow realistic duplicate host on ~25% of machines.
      const host = (m > 0 && (rng() % 5 === 0))
        ? hosts[(f + m - 1) % hosts.length]
        : hosts[(f * 3 + m) % hosts.length];
      const login = `${pick(userPrefixes)}-${pad3((f * 17 + m) % 999)}`;
      const pass = `${pick(passPrefixes)}-${pad4((f * 31 + m * 7) % 9999)}`;
      const hasPass = (rng() % 10) !== 0;
      const hasAcct = (rng() % 3) === 0;
      const acct = `${pick(acctPrefixes)}-${pad3((f + m * 5) % 500)}`;

      const orderMode = rng() % 4;
      const fields = [];
      if (orderMode === 0) {
        fields.push(["login", login]);
        if (hasPass) fields.push(["password", pass]);
        if (hasAcct) fields.push(["account", acct]);
      } else if (orderMode === 1) {
        if (hasPass) fields.push(["password", pass]);
        fields.push(["login", login]);
        if (hasAcct) fields.push(["account", acct]);
      } else if (orderMode === 2) {
        if (hasAcct) fields.push(["account", acct]);
        fields.push(["login", login]);
        if (hasPass) fields.push(["password", pass]);
      } else {
        fields.push(["login", login]);
        if (hasAcct) fields.push(["account", acct]);
        if (hasPass) fields.push(["password", pass]);
      }

      if (compactFile || (rng() % 3 === 0)) {
        const parts = [`machine ${host}`];
        for (const [k, v] of fields) {
          parts.push(`${k} ${v}`);
        }
        chunks.push(parts.join(" ") + eol);
      } else {
        chunks.push(`machine ${host}${eol}`);
        for (const [k, v] of fields) {
          chunks.push(`${indentStyle}${k} ${v}${eol}`);
        }
      }

      // Insert 1..2 realistic multi-line macdef blocks per file (LF + ASCII inside macdef).
      if (m === 2 || (m === 8 && f % 2 === 0)) {
        const tpl = macroTemplates[(f + m) % macroTemplates.length];
        const macName = `${tpl.name}_${f % 16}`;
        const cmdCount = randRange(2, tpl.cmds.length);
        const cmdIndent = (f % 2 === 0) ? "  " : "\t";
        // Always terminate with LF `\n\n` for crates.io netrc-rs 0.1.2 compatibility.
        let macBlock = `macdef ${macName}\n`;
        for (let ci = 0; ci < cmdCount; ci++) {
          macBlock += `${cmdIndent}${tpl.cmds[ci]}\n`;
        }
        macBlock += "\n";
        chunks.push(macBlock);
      }
    }

    // ~75% of files include a `default` fallback entry.
    if (f % 4 !== 3) {
      const defLogin = `anon-demo-${pad3(f % 100)}`;
      const defPass = `synthetic-anon-${pad4(f * 13 % 9999)}`;
      if (f % 2 === 0) {
        chunks.push(`default login ${defLogin} password ${defPass}${eol}`);
      } else {
        chunks.push(`default${eol}${indentStyle}login ${defLogin}${eol}${indentStyle}password ${defPass}${eol}`);
      }
    }

    files.push(chunks.join(""));
  }

  return files;
}

// ---------------------------------------------------------------------------
// Independent Literal `netrc-rs 0.1.2` Oracle + FNV-1a 64-bit Fold
// ---------------------------------------------------------------------------

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldOptStr(h, s) {
  if (s !== null) {
    const b = Buffer.from(s, "utf8");
    h = mix(h, 1n);
    h = mix(h, BigInt(b.length));
    h = foldBytes(h, b);
  } else {
    h = mix(h, 0n);
  }
  return h;
}

function isRustWhitespace(cp) {
  return (
    cp === 0x20 ||
    (cp >= 0x09 && cp <= 0x0d) ||
    cp === 0x85 ||
    cp === 0xa0 ||
    cp === 0x1680 ||
    (cp >= 0x2000 && cp <= 0x200a) ||
    cp === 0x2028 ||
    cp === 0x2029 ||
    cp === 0x202f ||
    cp === 0x205f ||
    cp === 0x3000
  );
}

// Exact JS translation of `/tmp/netrc-rs-0.1.2/src/lib.rs` `Netrc::parse(s, false)`.
function parseNetrcRs012(text) {
  const chars = Array.from(text);
  let idx = 0;

  function skipWs() {
    while (idx < chars.length && isRustWhitespace(chars[idx].codePointAt(0))) {
      idx++;
    }
  }

  function nextToken() {
    skipWs();
    if (idx >= chars.length) return null;
    let tok = "";
    while (idx < chars.length && !isRustWhitespace(chars[idx].codePointAt(0))) {
      tok += chars[idx];
      idx++;
    }
    return tok.length > 0 ? tok : null;
  }

  function nextCommands() {
    skipWs();
    const rest = chars.slice(idx).join("");
    // Match Rust str::lines(): split on \n or \r\n (dropping final empty after trailing newline).
    const lines = [];
    let p = 0;
    while (p < rest.length) {
      let nl = rest.indexOf("\n", p);
      if (nl === -1) {
        lines.push(rest.slice(p));
        break;
      }
      const lineEnd = (nl > p && rest.charCodeAt(nl - 1) === 0x0d) ? nl - 1 : nl;
      lines.push(rest.slice(p, lineEnd));
      p = nl + 1;
    }

    const cmds = [];
    for (const line of lines) {
      const byteLen = Buffer.byteLength(line, "utf8");
      idx += byteLen + 1; // literal `for _ in 0..=line.len() { self.buf.next(); }`
      if (line.length === 0 || line === "\n") {
        break;
      }
      cmds.push(line.trim());
    }
    return cmds;
  }

  const machines = [];
  const macdefs = [];
  let cMachine = 0;
  let cLogin = 0;
  let cPassword = 0;
  let cAccount = 0;

  while (true) {
    const tok = nextToken();
    if (tok === null) break;
    if (tok === "machine") {
      const host = nextToken();
      if (host === null) throw new Error("EOF after machine");
      machines.push({ name: host, login: null, password: null, account: null });
      cMachine++;
    } else if (tok === "default") {
      machines.push({ name: null, login: null, password: null, account: null });
      cMachine++;
    } else if (tok === "login") {
      const v = nextToken();
      if (v === null) throw new Error("EOF after login");
      cLogin++;
      if (cLogin > cMachine) throw new Error("login must follow machine");
      machines[machines.length - 1].login = v;
    } else if (tok === "password") {
      const v = nextToken();
      if (v === null) throw new Error("EOF after password");
      cPassword++;
      if (cPassword > cMachine) throw new Error("password must follow machine");
      machines[machines.length - 1].password = v;
    } else if (tok === "account") {
      const v = nextToken();
      if (v === null) throw new Error("EOF after account");
      cAccount++;
      if (cAccount > cMachine) throw new Error("account must follow machine");
      machines[machines.length - 1].account = v;
    } else if (tok === "macdef") {
      const name = nextToken();
      if (name === null) throw new Error("EOF after macdef");
      const cmds = nextCommands();
      macdefs.push([name, cmds]);
    } else {
      throw new Error(`IllegalFormat unexpected token: ${tok}`);
    }
  }

  return { machines, macdefs };
}

function main() {
  const files = buildFixtureFiles();
  const parts = [];
  let h = FNV_OFFSET;
  let totalMachines = 0;
  let totalDefaults = 0;
  let totalMacdefs = 0;
  let totalMacLines = 0;

  for (let i = 0; i < files.length; i++) {
    const text = files[i];
    const payload = Buffer.from(text, "utf8");
    const hdr = Buffer.allocUnsafe(4);
    hdr.writeUInt32LE(payload.length, 0);
    parts.push(hdr, payload);

    const parsed = parseNetrcRs012(text);
    let hM = FNV_OFFSET;
    for (const m of parsed.machines) {
      totalMachines++;
      if (m.name === null) totalDefaults++;
      hM = foldOptStr(hM, m.name);
      hM = foldOptStr(hM, m.login);
      hM = foldOptStr(hM, m.password);
      hM = foldOptStr(hM, m.account);
    }

    let hMac = FNV_OFFSET;
    for (const [name, cmds] of parsed.macdefs) {
      totalMacdefs++;
      const nb = Buffer.from(name, "utf8");
      hMac = mix(hMac, BigInt(nb.length));
      hMac = foldBytes(hMac, nb);
      for (const cmd of cmds) {
        totalMacLines++;
        const cb = Buffer.from(cmd, "utf8");
        hMac = mix(hMac, BigInt(cb.length));
        hMac = foldBytes(hMac, cb);
      }
      hMac = mix(hMac, BigInt(cmds.length));
    }

    h = mix(h, BigInt(parsed.machines.length));
    h = mix(h, hM);
    h = mix(h, BigInt(parsed.macdefs.length));
    h = mix(h, hMac);
  }

  h = mix(h, BigInt(files.length));
  if (h === REJECTED) {
    h ^= 1n;
  }

  const bundle = Buffer.concat(parts);
  fs.writeFileSync(OUT_PATH, bundle);
  const sha = crypto.createHash("sha256").update(bundle).digest("hex");

  console.log(`fixture_path=${OUT_PATH}`);
  console.log(`bytes=${bundle.length} (${(bundle.length / 1024).toFixed(2)} KiB)`);
  console.log(`files=${files.length} machines=${totalMachines} defaults=${totalDefaults} macdefs=${totalMacdefs} macdef_lines=${totalMacLines}`);
  console.log(`sha256=${sha}`);
  console.log(`fnv1a_hex=0x${h.toString(16).padStart(16, "0")}`);
  console.log(`fnv1a_dec=${h.toString(10)}`);
}

main();
