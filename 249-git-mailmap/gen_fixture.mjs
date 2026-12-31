#!/usr/bin/env node
// Deterministic fixture generator + independent literal `gix-mailmap 0.36.2` parity oracle
// for `_bench/249-git-mailmap/fixture.bin`.
//
// Binary format ("GML1"):
//   [4B magic "GML1"]
//   [u32 LE mailmap_len][mailmap_bytes]
//   [u32 LE sig_count]
//   repeated sig_count times:
//     [u16 LE name_len][name_bytes][u16 LE email_len][email_bytes]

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

function randomMixedCase(rng, s) {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const code = ch.charCodeAt(0);
    if (code >= 0x41 && code <= 0x5A && rng() < 0.45) {
      out += String.fromCharCode(code + 32);
    } else if (code >= 0x61 && code <= 0x7A && rng() < 0.35) {
      out += String.fromCharCode(code - 32);
    } else {
      out += ch;
    }
  }
  return out;
}

function flipFirstAlpha(s) {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0x61 && c <= 0x7A) {
      return s.slice(0, i) + String.fromCharCode(c - 32) + s.slice(i + 1);
    }
    if (c >= 0x41 && c <= 0x5A) {
      return s.slice(0, i) + String.fromCharCode(c + 32) + s.slice(i + 1);
    }
  }
  return s;
}

// ---------------------------------------------------------------------------
// 1. Build Realistic Large `.mailmap` (~1,200 lines, ~70 KiB)
// ---------------------------------------------------------------------------

const FIRST_NAMES = [
  'Alice', 'Bob', 'Carol', 'Dave', 'Erin', 'Frank', 'Grace', 'Heidi',
  'Ivan', 'Judy', 'Karl', 'Liam', 'Mona', 'Nora', 'Omar', 'Paul',
  'Quinn', 'Rosa', 'Sam', 'Tara', 'Uma', 'Vera', 'Will', 'Yuki',
  'José', 'François', 'Łukasz', 'Renée', 'Søren', 'Katarína', 'Björn', 'Mónica',
];

const LAST_NAMES = [
  'Chen', 'Patel', 'Kim', 'Silva', 'Miller', 'Garcia', 'Novak', 'Sato',
  'Kowalski', 'Müller', 'Lefèvre', 'Lind', 'Åkesson', 'Núñez', 'Rossi', 'Park',
  'Weber', 'Bauer', 'Costa', 'Meyer', 'Adams', 'Baker', 'Clark', 'Diaz',
  'Evans', 'Frost', 'Green', 'Hayes', 'Ibarra', 'Jones', 'Klein', 'Lopez',
];

const CANON_DOMAINS = [
  'core.example',
  'dev.example',
  'eng.example',
  'sys.example',
  'lib.example',
  'net.example',
  'app.example',
  'io.example',
];

const OLD_DOMAINS = [
  'old.example',
  'prev.example',
  'box.example',
  'pc.example',
  'mail.example',
  'uni.example',
  'work.example',
  'Corp.Example',
  'OLD.EXAMPLE',
];

const SHARED_EMAILS = [
  'bugs@core.example',
  'dev@sys.example',
  'team@eng.example',
  'root@box.example',
  'ci@dev.example',
  'eng@lib.example',
  'patch@dev.example',
  'maint@eng.example',
  'git@app.example',
  'bot@io.example',
  'qa@dev.example',
  'ops@sys.example',
  'docs@lib.example',
  'sec@core.example',
  'net@net.example',
  'fs@sys.example',
  'vm@core.example',
  'jit@eng.example',
  'abi@lib.example',
  'drv@sys.example',
  'ui@app.example',
  'pkg@io.example',
  'cli@dev.example',
  'api@net.example',
];

function slugifyAscii(name) {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/Ł/g, 'L')
    .replace(/ł/g, 'l')
    .replace(/Ø/g, 'O')
    .replace(/ø/g, 'o')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

function buildMailmapAndCatalog(rng) {
  const lines = [];
  const form1Targets = [];
  const form2Targets = [];
  const form3Targets = [];
  const form4Targets = [];
  const form5Targets = [];
  const overrideTargets = [];
  const sharedNameOnlyEmails = [];

  lines.push('# ===========================================================================');
  lines.push('# Project .mailmap — Canonical Contributor Identity Mappings');
  lines.push('# Covers all gitmailmap(5) forms, overrides, mixed-case domains, and UTF-8.');
  lines.push('# ===========================================================================');
  lines.push('');

  // Section A: Form 1 — `Proper Name <commit@email>` (220 entries)
  lines.push('# --- Section 1: Proper Name fixes by commit email ---');
  for (let i = 0; i < 220; i++) {
    const fn = FIRST_NAMES[i % FIRST_NAMES.length];
    const ln = LAST_NAMES[(i * 7 + 3) % LAST_NAMES.length];
    const properName = `${fn} ${ln}`;
    const handle = `${slugifyAscii(fn)[0]}${slugifyAscii(ln)}${i}`;
    const dom = CANON_DOMAINS[i % CANON_DOMAINS.length];
    const email = (i % 7 === 0) ? `${handle}@${dom.toUpperCase()}` : `${handle}@${dom}`;
    const inline = (i % 13 === 0) ? ' # name typo fix' : '';
    const line = `${properName} <${email}>${inline}`;
    lines.push(line);
    form1Targets.push({ properName, email });
  }
  lines.push('');

  // Section B: Form 2 — `<proper@email> <commit@email>` (150 entries)
  lines.push('# --- Section 2: Email-only migrations ---');
  for (let i = 0; i < 150; i++) {
    const fn = FIRST_NAMES[(i * 3 + 1) % FIRST_NAMES.length];
    const ln = LAST_NAMES[(i * 5 + 2) % LAST_NAMES.length];
    const handle = `${slugifyAscii(fn)}.${slugifyAscii(ln)}${i}`;
    const properEmail = `${handle}@${CANON_DOMAINS[i % CANON_DOMAINS.length]}`;
    const oldEmail = `${slugifyAscii(fn)}${i}@${OLD_DOMAINS[i % OLD_DOMAINS.length]}`;
    lines.push(`<${properEmail}> <${oldEmail}>`);
    form2Targets.push({ properEmail, oldEmail });
  }
  lines.push('');

  // Section C: Form 3 — `Proper Name <proper@email> <commit@email>` (450 entries)
  lines.push('# --- Section 3: Full identity consolidation by commit email ---');
  for (let i = 0; i < 450; i++) {
    if (i > 0 && i % 90 === 0) {
      lines.push('');
      lines.push(`# Subsystem batch ${i / 90}`);
    }
    const fn = FIRST_NAMES[(i * 5 + 7) % FIRST_NAMES.length];
    const ln = LAST_NAMES[(i * 11 + 1) % LAST_NAMES.length];
    const properName = `${fn} ${ln}`;
    const handle = `${slugifyAscii(fn)}.${slugifyAscii(ln)}.c${i}`;
    const properEmail = `${handle}@${CANON_DOMAINS[i % CANON_DOMAINS.length]}`;
    const oldEmail = `old_${slugifyAscii(ln)}${i}@${OLD_DOMAINS[i % OLD_DOMAINS.length]}`;
    const inline = (i % 6 === 0) ? ` # migrated batch ${i % 12}` : '';
    const pad = (i % 11 === 0) ? '\t' : ' ';
    lines.push(`${properName}${pad}<${properEmail}> <${oldEmail}>${inline}`);
    form3Targets.push({ properName, properEmail, oldEmail });
  }
  lines.push('');

  // Section D: Form 4 & Form 5 — Shared emails with multiple distinct `old_name` aliases
  lines.push('# --- Section 4: Shared team/build addresses disambiguated by commit name ---');
  for (let si = 0; si < SHARED_EMAILS.length; si++) {
    const shared = SHARED_EMAILS[si];
    // Give half of shared emails an email-only fallback; leave the other half name-only!
    if (si % 2 === 0) {
      lines.push(`Team Fallback ${si} <fallback${si}@core.example> <${shared}>`);
    } else {
      sharedNameOnlyEmails.push(shared);
    }
    // 9 Form 4 entries + 3 Form 5 entries per shared email = 288 entries
    for (let k = 0; k < 9; k++) {
      const idx = si * 13 + k;
      const fn = FIRST_NAMES[idx % FIRST_NAMES.length];
      const ln = LAST_NAMES[(idx * 3 + 5) % LAST_NAMES.length];
      const properName = `${fn} ${ln}`;
      const properEmail = `${slugifyAscii(fn)}.${slugifyAscii(ln)}.s${si}_${k}@${CANON_DOMAINS[idx % CANON_DOMAINS.length]}`;
      const oldName = `${slugifyAscii(fn)}${k}`;
      const inline = (k % 4 === 0) ? ' # shared alias' : '';
      lines.push(`${properName} <${properEmail}> ${oldName} <${shared}>${inline}`);
      form4Targets.push({ properName, properEmail, oldName, oldEmail: shared });
    }
    for (let k = 0; k < 3; k++) {
      const idx = si * 17 + k + 50;
      const fn = FIRST_NAMES[idx % FIRST_NAMES.length];
      const ln = LAST_NAMES[(idx * 7 + 2) % LAST_NAMES.length];
      const properEmail = `${slugifyAscii(fn)}.${slugifyAscii(ln)}.e${si}_${k}@${CANON_DOMAINS[idx % CANON_DOMAINS.length]}`;
      const oldName = `alias_${si}_${k}`;
      lines.push(`<${properEmail}> ${oldName} <${shared}>`);
      form5Targets.push({ properEmail, oldName, oldEmail: shared });
    }
  }
  lines.push('');

  // Section E: Late Overrides (partial email-only updates + full name+email overwrites)
  lines.push('# --- Section 5: Late overrides & precedence rules ---');
  // 20 partial name-only updates over Form 3 entries (must keep prior new_email!)
  for (let i = 0; i < 20; i++) {
    const t = form3Targets[i * 5];
    const updName = `${t.properName} II`;
    const flippedOld = flipFirstAlpha(t.oldEmail);
    lines.push(`${updName} <${flippedOld}>`);
    overrideTargets.push({ name: 'Any Old', email: t.oldEmail });
  }
  // 20 partial email-only updates over Form 1 entries (must keep prior new_name!)
  for (let i = 0; i < 20; i++) {
    const t = form1Targets[i * 4];
    const updEmail = `moved${i}@core.example`;
    lines.push(`<${updEmail}> <${t.email.toUpperCase()}>`);
    overrideTargets.push({ name: 'Old Dev', email: t.email });
  }
  // 20 full overwrites on Form 4 entries (half replaced by Form 4, half by Form 5 clearing new_name)
  for (let i = 0; i < 20; i++) {
    const t = form4Targets[i * 7];
    if (i % 2 === 0) {
      lines.push(`Updated ${t.properName} <upd${i}@core.example> ${t.oldName.toUpperCase()} <${t.oldEmail.toUpperCase()}>`);
    } else {
      lines.push(`<onlymail${i}@core.example> ${t.oldName.toUpperCase()} <${t.oldEmail}>`);
    }
    overrideTargets.push({ name: t.oldName, email: t.oldEmail });
  }

  // A few harmless malformed lines exercising `parse_ignore_errors` parity
  lines.push('# Malformed lines below must be ignored identically by Blood and Rust');
  lines.push('<unclosed-entry@broken.example');
  lines.push('bare line without angle brackets');
  lines.push('<orphan-only@broken.example>');
  lines.push('Empty Email <   >');

  // Mix LF and CRLF line endings deterministically
  let mailmapText = '';
  for (let i = 0; i < lines.length; i++) {
    const eol = (i % 19 === 0) ? '\r\n' : '\n';
    mailmapText += lines[i] + eol;
  }

  return {
    mailmapBytes: Buffer.from(mailmapText, 'utf8'),
    lineCount: lines.length,
    form1Targets,
    form2Targets,
    form3Targets,
    form4Targets,
    form5Targets,
    overrideTargets,
    sharedNameOnlyEmails,
  };
}

// ---------------------------------------------------------------------------
// 2. Build 6,000 Realistic Commit Signatures (~65% Hits, ~35% Misses)
// ---------------------------------------------------------------------------

function buildSignatures(rng, cat) {
  const SIG_COUNT = 6000;
  const sigs = [];

  for (let i = 0; i < SIG_COUNT; i++) {
    const r = rng();
    if (r < 0.14) {
      // Form 1 hit (half exact-case, half mixed-case exercising email normalization)
      const t = pick(rng, cat.form1Targets);
      const email = rng() < 0.55 ? randomMixedCase(rng, t.email) : t.email;
      sigs.push({ name: `dev${i % 97}`, email });
    } else if (r < 0.23) {
      // Form 2 hit
      const t = pick(rng, cat.form2Targets);
      const email = rng() < 0.5 ? randomMixedCase(rng, t.oldEmail) : t.oldEmail;
      sigs.push({ name: `${pick(rng, FIRST_NAMES)} ${pick(rng, LAST_NAMES)}`, email });
    } else if (r < 0.43) {
      // Form 3 hit
      const t = pick(rng, cat.form3Targets);
      const email = rng() < 0.5 ? randomMixedCase(rng, t.oldEmail) : t.oldEmail;
      sigs.push({ name: `author_${i % 113}`, email });
    } else if (r < 0.54) {
      // Form 4 hit (name + email)
      const t = pick(rng, cat.form4Targets);
      const name = rng() < 0.55 ? randomMixedCase(rng, t.oldName) : t.oldName;
      const email = rng() < 0.5 ? randomMixedCase(rng, t.oldEmail) : t.oldEmail;
      sigs.push({ name, email });
    } else if (r < 0.59) {
      // Form 5 hit (email remap by name + email)
      const t = pick(rng, cat.form5Targets);
      const name = rng() < 0.5 ? randomMixedCase(rng, t.oldName) : t.oldName;
      const email = rng() < 0.5 ? randomMixedCase(rng, t.oldEmail) : t.oldEmail;
      sigs.push({ name, email });
    } else if (r < 0.625) {
      // Late override hit
      const t = pick(rng, cat.overrideTargets);
      const name = rng() < 0.5 ? randomMixedCase(rng, t.name) : t.name;
      const email = rng() < 0.5 ? randomMixedCase(rng, t.email) : t.email;
      sigs.push({ name, email });
    } else if (r < 0.65) {
      // Name-only shared email with unmatched name, DIFFERENT email case -> email normalization hit!
      const shared = pick(rng, cat.sharedNameOnlyEmails);
      sigs.push({ name: `unlisted_${i % 41}`, email: flipFirstAlpha(shared) });
    } else if (r < 0.71) {
      // Name-only shared email with unmatched name, EXACT email case -> miss!
      const shared = pick(rng, cat.sharedNameOnlyEmails);
      sigs.push({ name: `unlisted_${i % 41}`, email: shared });
    } else {
      // Unmapped contributor -> miss!
      const fn = pick(rng, FIRST_NAMES);
      const ln = pick(rng, LAST_NAMES);
      const dom = pick(rng, CANON_DOMAINS);
      sigs.push({
        name: `${fn} ${ln}`,
        email: `ext${i % 409}@${dom}`,
      });
    }
  }
  return sigs;
}

// ---------------------------------------------------------------------------
// 3. Literal Independent Oracle for `gix-mailmap 0.36.2` + FNV-1a 64-bit Fold
// ---------------------------------------------------------------------------

function cmpIgnoreAsciiCase(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const ca = (a[i] >= 0x41 && a[i] <= 0x5A) ? (a[i] + 32) : a[i];
    const cb = (b[i] >= 0x41 && b[i] <= 0x5A) ? (b[i] + 32) : b[i];
    if (ca !== cb) return ca < cb ? -1 : 1;
  }
  return a.length === b.length ? 0 : (a.length < b.length ? -1 : 1);
}

function trimUnicodeBytes(buf) {
  // Exact equivalent on UTF-8 bytes for `bstr::ByteSlice::trim()` (all fixture strings are UTF-8).
  const s = buf.toString('utf8').trim();
  return Buffer.from(s, 'utf8');
}

function parseNameAndEmailOracle(line, allowEmptyEmail) {
  const open = line.indexOf(0x3C);
  if (open === -1) return { ok: true, name: null, email: null, rest: line };
  const afterOpen = line.subarray(open + 1);
  const close = afterOpen.indexOf(0x3E);
  if (close === -1) return { ok: false };
  const email = trimUnicodeBytes(afterOpen.subarray(0, close));
  if (email.length === 0 && !allowEmptyEmail) return { ok: false };
  const nameRaw = trimUnicodeBytes(line.subarray(0, open));
  const name = nameRaw.length > 0 ? nameRaw : null;
  const rest = line.subarray(open + close + 2);
  return { ok: true, name, email, rest };
}

function oracleParseIgnoreErrors(buf) {
  const entries = [];
  let pos = 0;
  while (pos < buf.length) {
    const start = pos;
    const nl = buf.indexOf(0x0A, start);
    let end;
    if (nl === -1) {
      end = buf.length;
      pos = buf.length;
    } else {
      end = nl;
      if (end > start && buf[end - 1] === 0x0D) end--;
      pos = nl + 1;
    }
    if (start >= end) continue;
    if (buf[start] === 0x23) continue; // '#'
    const line = trimUnicodeBytes(buf.subarray(start, end));
    if (line.length === 0) continue;

    const p1 = parseNameAndEmailOracle(line, false);
    if (!p1.ok || p1.email === null) continue;
    const p2Raw = parseNameAndEmailOracle(p1.rest, true);
    const p2 = p2Raw.ok ? p2Raw : { name: null, email: null, rest: p1.rest };

    if (p1.name !== null && p2.name === null && p2.email === null) {
      entries.push({ newName: p1.name, newEmail: null, oldName: null, oldEmail: p1.email });
    } else if (p1.name === null && p2.name === null && p2.email !== null) {
      entries.push({ newName: null, newEmail: p1.email, oldName: null, oldEmail: p2.email });
    } else if (p1.name !== null && p2.name === null && p2.email !== null) {
      entries.push({ newName: p1.name, newEmail: p1.email, oldName: null, oldEmail: p2.email });
    } else if (p1.name !== null && p2.name !== null && p2.email !== null) {
      entries.push({ newName: p1.name, newEmail: p1.email, oldName: p2.name, oldEmail: p2.email });
    } else if (p1.name === null && p2.name !== null && p2.email !== null) {
      entries.push({ newName: null, newEmail: p1.email, oldName: p2.name, oldEmail: p2.email });
    }
  }
  return entries;
}

function oracleBuildSnapshot(mailmapBytes) {
  const entries = oracleParseIgnoreErrors(mailmapBytes);
  // Mirror `gix-mailmap::Snapshot::merge` literally: stable sort + dedup_by.
  const list = entries
    .filter(e => e.newName !== null || e.newEmail !== null)
    .map((e, seq) => ({
      seq,
      oldEmail: e.oldEmail,
      newName: e.oldName === null ? e.newName : null,
      newEmail: e.oldName === null ? e.newEmail : null,
      names: e.oldName !== null
        ? [{ oldName: e.oldName, newName: e.newName, newEmail: e.newEmail }]
        : [],
    }));

  // JS Array.prototype.sort is guaranteed stable (ES2019+)
  list.sort((a, b) => cmpIgnoreAsciiCase(a.oldEmail, b.oldEmail));
  const merged = [];
  for (const item of list) {
    if (merged.length > 0 && cmpIgnoreAsciiCase(merged[merged.length - 1].oldEmail, item.oldEmail) === 0) {
      const earlier = merged[merged.length - 1];
      if (item.newName !== null) earlier.newName = item.newName;
      if (item.newEmail !== null) earlier.newEmail = item.newEmail;
      for (const ne of item.names) earlier.names.push(ne);
    } else {
      merged.push(item);
    }
  }
  for (const entry of merged) {
    entry.names.sort((a, b) => cmpIgnoreAsciiCase(a.oldName, b.oldName));
    const dedupNames = [];
    for (const ne of entry.names) {
      if (dedupNames.length > 0 && cmpIgnoreAsciiCase(dedupNames[dedupNames.length - 1].oldName, ne.oldName) === 0) {
        const earlier = dedupNames[dedupNames.length - 1];
        earlier.newName = ne.newName;
        earlier.newEmail = ne.newEmail;
      } else {
        dedupNames.push(ne);
      }
    }
    entry.names = dedupNames;
  }
  return merged;
}

function binarySearch(arr, target, keyFn) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const c = cmpIgnoreAsciiCase(keyFn(arr[mid]), target);
    if (c < 0) lo = mid + 1;
    else if (c > 0) hi = mid;
    else return mid;
  }
  return -1;
}

function oracleTryResolve(snap, nameBuf, emailBuf) {
  const pos = binarySearch(snap, emailBuf, e => e.oldEmail);
  if (pos === -1) return null;
  const entry = snap[pos];
  const npos = binarySearch(entry.names, nameBuf, e => e.oldName);
  let candName, candEmail;
  if (npos !== -1) {
    candName = entry.names[npos].newName;
    candEmail = entry.names[npos].newEmail;
  } else {
    candName = entry.newName;
    candEmail = entry.newEmail;
  }
  const effEmail = candEmail !== null
    ? candEmail
    : (!entry.oldEmail.equals(emailBuf) ? entry.oldEmail : null);
  if (effEmail === null && candName === null) return null;
  return { name: candName, email: effEmail };
}

const MASK64 = (1n << 64n) - 1n;
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ v) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function oracleOneCall(fixture) {
  if (fixture.length < 12 || fixture.subarray(0, 4).toString('ascii') !== 'GML1') {
    throw new Error('bad magic');
  }
  let pos = 4;
  const mmLen = fixture.readUInt32LE(pos); pos += 4;
  const mmBytes = fixture.subarray(pos, pos + mmLen); pos += mmLen;
  const sigCount = fixture.readUInt32LE(pos); pos += 4;

  const snap = oracleBuildSnapshot(mmBytes);
  let h = FNV_OFFSET;
  let changedCount = 0n;

  for (let i = 0; i < sigCount; i++) {
    const nlen = fixture.readUInt16LE(pos); pos += 2;
    const name = fixture.subarray(pos, pos + nlen); pos += nlen;
    const elen = fixture.readUInt16LE(pos); pos += 2;
    const email = fixture.subarray(pos, pos + elen); pos += elen;

    const rv = oracleTryResolve(snap, name, email);
    if (rv !== null) {
      changedCount += 1n;
      const rname = rv.name !== null ? rv.name : name;
      const remail = rv.email !== null ? rv.email : email;
      h = mix(h, 1n);
      h = mix(h, BigInt(rname.length));
      h = foldBytes(h, rname);
      h = mix(h, BigInt(remail.length));
      h = foldBytes(h, remail);
    } else {
      h = mix(h, 0n);
      h = mix(h, BigInt(name.length));
      h = foldBytes(h, name);
      h = mix(h, BigInt(email.length));
      h = foldBytes(h, email);
    }
  }
  if (pos !== fixture.length) {
    throw new Error(`trailing bytes: ${pos} != ${fixture.length}`);
  }
  h = mix(h, BigInt(sigCount));
  h = mix(h, changedCount);
  if (h === REJECTED) h ^= 1n;

  let activeEntries = 0;
  for (const e of snap) {
    if (e.newName !== null || e.newEmail !== null) activeEntries++;
    activeEntries += e.names.length;
  }

  return {
    checksum: h,
    sigCount,
    changedCount: Number(changedCount),
    missCount: sigCount - Number(changedCount),
    emailBuckets: snap.length,
    activeEntries,
  };
}

// ---------------------------------------------------------------------------
// 4. Assemble Framed `fixture.bin` and Verify Oracle
// ---------------------------------------------------------------------------

const rng = mulberry32(0x24906A11);
const cat = buildMailmapAndCatalog(rng);
const sigs = buildSignatures(rng, cat);

const parts = [];
const hdr = Buffer.alloc(8);
hdr.write('GML1', 0, 'ascii');
hdr.writeUInt32LE(cat.mailmapBytes.length, 4);
parts.push(hdr, cat.mailmapBytes);

const scBuf = Buffer.alloc(4);
scBuf.writeUInt32LE(sigs.length, 0);
parts.push(scBuf);

for (const s of sigs) {
  const nb = Buffer.from(s.name, 'utf8');
  const eb = Buffer.from(s.email, 'utf8');
  const lb1 = Buffer.alloc(2);
  lb1.writeUInt16LE(nb.length, 0);
  const lb2 = Buffer.alloc(2);
  lb2.writeUInt16LE(eb.length, 0);
  parts.push(lb1, nb, lb2, eb);
}

const fixture = Buffer.concat(parts);
writeFileSync(OUT_PATH, fixture);

const sha256 = createHash('sha256').update(fixture).digest('hex');
const stats = oracleOneCall(fixture);
const hexCs = '0x' + stats.checksum.toString(16).padStart(16, '0');

console.log(`wrote ${OUT_PATH}`);
console.log(`fixture_bytes = ${fixture.length} (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`sha256        = ${sha256}`);
console.log(`mailmap_bytes = ${cat.mailmapBytes.length} (${(cat.mailmapBytes.length / 1024).toFixed(2)} KiB), lines = ${cat.lineCount}`);
console.log(`email_buckets = ${stats.emailBuckets}, active_entries = ${stats.activeEntries}`);
console.log(`signatures    = ${stats.sigCount} (changed = ${stats.changedCount} [${((100 * stats.changedCount) / stats.sigCount).toFixed(1)}%], unchanged = ${stats.missCount})`);
console.log(`fnv1a_hex     = ${hexCs}`);
console.log(`fnv1a_dec     = ${stats.checksum.toString(10)}`);
