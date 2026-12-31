#!/usr/bin/env node
// Deterministic generator for 276-email-address benchmark fixture ("EML1")
// + independent JS parity oracle matching `email_address 0.3.1` (RFC 5321/5322/6531).
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const TOTAL_COUNT = 7_000;
const VALID_TARGET = 4_550;   // 65%
const INVALID_TARGET = 2_450; // 35%

// Mulberry32 deterministic PRNG (no Math.random, no clock).
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

// ---------------------------------------------------------------------------
// Independent Oracle matching `email_address 0.3.1` (`src/lib.rs`)
// ---------------------------------------------------------------------------
const ERR = {
  InvalidCharacter: 0n,
  MissingSeparator: 1n,
  LocalPartEmpty: 2n,
  LocalPartTooLong: 3n,
  DomainEmpty: 4n,
  DomainTooLong: 5n,
  SubDomainEmpty: 6n,
  SubDomainTooLong: 7n,
  DomainTooFew: 8n,
  DomainInvalidSeparator: 9n,
  UnbalancedQuotes: 10n,
  InvalidComment: 11n,
  InvalidIPAddress: 12n,
  UnsupportedDomainLiteral: 13n,
  UnsupportedDisplayName: 14n,
  MissingDisplayName: 15n,
  MissingEndBracket: 16n,
};

const RE_ALNUM = /^[\p{Alphabetic}\p{Number}]$/u;

function isAlnumChar(ch) {
  const cp = ch.codePointAt(0);
  if (cp < 0x80) {
    return (cp >= 0x30 && cp <= 0x39) || (cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a);
  }
  return RE_ALNUM.test(ch);
}

function isAtextChar(ch) {
  const cp = ch.codePointAt(0);
  if (cp >= 0x80) return true;
  if ((cp >= 0x30 && cp <= 0x39) || (cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a)) return true;
  return "!#$%&'*+-/=?^_`{|}~".includes(ch);
}

function isVchar(ch) {
  const cp = ch.codePointAt(0);
  return cp >= 0x21 && cp <= 0x7e;
}

function isWsp(ch) {
  return ch === ' ' || ch === '\t';
}

function isQtextChar(ch) {
  const cp = ch.codePointAt(0);
  return cp === 0x21 || (cp >= 0x23 && cp <= 0x5b) || (cp >= 0x5d && cp <= 0x7e) || cp >= 0x80;
}

function isDtextChar(ch) {
  const cp = ch.codePointAt(0);
  return (cp >= 0x21 && cp <= 0x5a) || (cp >= 0x5e && cp <= 0x7e) || cp >= 0x80;
}

function isDomainLabelChar(ch) {
  const cp = ch.codePointAt(0);
  if (cp >= 0x80) return true;
  return (cp >= 0x30 && cp <= 0x39) || (cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a) || cp === 0x2d;
}

function isValidIpv4(s) {
  const parts = s.split('.');
  if (parts.length !== 4) return false;
  for (const p of parts) {
    if (p.length < 1 || p.length > 3) return false;
    if (p.length > 1 && p[0] === '0') return false;
    for (let i = 0; i < p.length; i++) {
      const c = p.charCodeAt(i);
      if (c < 0x30 || c > 0x39) return false;
    }
    const v = Number(p);
    if (v > 255) return false;
  }
  return true;
}

function isValidIpv6(s) {
  if (s.length === 0) return false;
  let i = 0;
  let groups = 0;
  let seenDC = false;
  if (s[0] === ':') {
    if (s.length < 2 || s[1] !== ':') return false;
    seenDC = true;
    i = 2;
    if (i === s.length) return true;
  }
  while (i < s.length) {
    if (groups >= 8) return false;
    const segStart = i;
    let digits = 0;
    let isV4 = false;
    while (i < s.length) {
      const c = s.charCodeAt(i);
      const isHex = (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);
      if (isHex) {
        digits++;
        i++;
        if (digits > 4) return false;
      } else if (c === 0x2e) {
        isV4 = true;
        break;
      } else {
        break;
      }
    }
    if (isV4) {
      if (!isValidIpv4(s.slice(segStart))) return false;
      groups += 2;
      i = s.length;
      break;
    }
    if (digits === 0) return false;
    groups++;
    if (i === s.length) break;
    if (s[i] !== ':') return false;
    i++;
    if (i === s.length) return false;
    if (s[i] === ':') {
      if (seenDC) return false;
      seenDC = true;
      i++;
      if (i === s.length) break;
    }
  }
  return seenDC ? groups <= 7 : groups === 8;
}

function findDisplaySep(text) {
  let inQuote = false;
  let escaped = false;
  let sep = -1;
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i);
    const step = cp > 0xffff ? 2 : 1;
    if (!inQuote && text.startsWith(' <', i)) {
      sep = i;
    }
    if (escaped) {
      escaped = false;
    } else if (inQuote && cp === 0x5c) {
      escaped = true;
    } else if (cp === 0x22) {
      inQuote = !inQuote;
    }
    i += step;
  }
  return sep;
}

function utf8Len(s) {
  return Buffer.byteLength(s, 'utf8');
}

function oracleParse(address, minSubDomains) {
  const sep = findDisplaySep(address);
  let display = '';
  let email = address;
  if (sep !== -1) {
    const left = address.slice(0, sep);
    const right = address.slice(sep + 2).trim();
    if (!right.endsWith('>')) {
      return { ok: false, err: ERR.MissingEndBracket };
    }
    email = right.slice(0, -1);
    display = left.trim();
  }

  const at = email.lastIndexOf('@');
  if (at === -1) {
    return { ok: false, err: ERR.MissingSeparator };
  }
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);

  if (display.length === 0 && local.startsWith('<')) {
    return { ok: false, err: ERR.MissingDisplayName };
  }

  // Local part
  const localBytes = utf8Len(local);
  if (localBytes === 0) return { ok: false, err: ERR.LocalPartEmpty };
  if (localBytes > 64) return { ok: false, err: ERR.LocalPartTooLong };
  if (local.startsWith('"') && local.endsWith('"')) {
    if (localBytes <= 2) return { ok: false, err: ERR.LocalPartEmpty };
    const inner = Array.from(local.slice(1, -1));
    for (let i = 0; i < inner.length; i++) {
      const c = inner[i];
      if (c === '\\') {
        if (i + 1 >= inner.length || !isVchar(inner[i + 1])) {
          return { ok: false, err: ERR.InvalidCharacter };
        }
        i++;
      } else if (!(isWsp(c) || isQtextChar(c))) {
        return { ok: false, err: ERR.InvalidCharacter };
      }
    }
  } else {
    for (const atom of local.split('.')) {
      if (atom.length === 0) return { ok: false, err: ERR.InvalidCharacter };
      for (const c of atom) {
        if (!isAtextChar(c)) return { ok: false, err: ERR.InvalidCharacter };
      }
    }
  }

  // Domain
  const domainBytes = utf8Len(domain);
  if (domainBytes === 0) return { ok: false, err: ERR.DomainEmpty };
  if (domainBytes > 254) return { ok: false, err: ERR.DomainTooLong };
  if (domain.startsWith('[') && domain.endsWith(']')) {
    const inner = domain.slice(1, -1);
    for (const c of inner) {
      if (!isDtextChar(c)) return { ok: false, err: ERR.InvalidCharacter };
    }
    const validIp = inner.slice(0, 5).toLowerCase() === 'ipv6:'
      ? isValidIpv6(inner.slice(5))
      : (isValidIpv4(inner) || isValidIpv6(inner));
    if (!validIp) return { ok: false, err: ERR.InvalidIPAddress };
  } else {
    let subCount = 0;
    for (const sub of domain.split('.')) {
      if (sub.length === 0) return { ok: false, err: ERR.SubDomainEmpty };
      const chars = Array.from(sub);
      if (!isAlnumChar(chars[0])) return { ok: false, err: ERR.InvalidCharacter };
      if (!isAlnumChar(chars[chars.length - 1])) return { ok: false, err: ERR.InvalidCharacter };
      if (utf8Len(sub) > 63) return { ok: false, err: ERR.SubDomainTooLong };
      for (const c of chars) {
        if (!isDomainLabelChar(c)) return { ok: false, err: ERR.InvalidCharacter };
      }
      subCount++;
    }
    if (subCount < minSubDomains) {
      return { ok: false, err: ERR.DomainTooFew };
    }
  }

  return { ok: true, localLen: BigInt(localBytes), domainLen: BigInt(domainBytes) };
}

// ---------------------------------------------------------------------------
// Candidate Generation (4,550 valid + 2,450 invalid = 7,000 candidates)
// ---------------------------------------------------------------------------
const rng = mulberry32(0x276e_a110);
const pick = (arr) => arr[rng() % arr.length];
const randInt = (lo, hi) => lo + (rng() % (hi - lo + 1));

const FIRST_NAMES = [
  'alice', 'bob', 'carol', 'dave', 'erin', 'frank', 'grace', 'heidi',
  'ivan', 'judy', 'karl', 'laura', 'mallory', 'niaj', 'oscar', 'peggy',
  'quinn', 'rupert', 'sybil', 'trent', 'uma', 'victor', 'wendy', 'xavier',
  'yuki', 'zara', 'dev', 'ops', 'billing', 'support', 'security', 'noreply',
];
const LAST_NAMES = [
  'smith', 'johnson', 'williams', 'brown', 'jones', 'garcia', 'miller',
  'davis', 'rodriguez', 'martinez', 'wilson', 'anderson', 'thomas', 'taylor',
  'moore', 'jackson', 'martin', 'lee', 'perez', 'thompson', 'white', 'harris',
  'clark', 'lewis', 'robinson', 'walker', 'young', 'allen', 'king', 'wright',
];
const TAGS = [
  'news', 'ci', 'alerts', '2026', 'prod-eu', 'vip', 'billing', 'receipts',
  'v2', 'sre', 'qa', 'signup', 'oauth', 'webhooks', 'canary', 'batch-7',
];
const SUBS = [
  'mail', 'mx1', 'smtp', 'us-east-1', 'eu-west-2', 'eng', 'corp', 'edge',
  'app', 'cdn', 'relay', 'dept-42', 'cloud', 'api', 'internal', 'stage',
];
const DOMAINS = [
  'example', 'acme-corp', 'contoso', 'globex', 'initech', 'umbrella',
  'northwind', 'fabrikam', 'tailspin', 'woodgrove', 'litware', 'adatum',
  'blueyonder', 'proseware', 'wideworld', 'adventure-works', 'cloud9', 'zenith',
];
const TLDS = [
  'com', 'org', 'net', 'io', 'dev', 'app', 'co.uk', 'com.br', 'de', 'jp',
  'fr', 'ca', 'au', 'cloud', 'tech', 'ai', 'edu', 'gov', 'info', 'eu',
];
const DOTLESS_HOSTS = [
  'localhost', 'mailserver1', 'intranet', 'mx-local', 'bastion01', 'relay', 'smtp0',
];
const DISPLAY_FIRST = [
  'Jane', 'John', 'Alice', 'Robert', 'Maria', 'Kenji', 'Elena', 'Lucas',
  'Support Team', 'Billing Dept', 'Security Alerts', 'Operations',
];
const DISPLAY_LAST = [
  'Doe', 'Smith', 'Tanaka', 'Silva', 'Rossi', 'Muller', 'Chen', 'Patel',
];
const UNICODE_VALID_PAIRS = [
  ['用户', '例子.广告'],
  ['अजय', 'डाटा.भारत'],
  ['квіточка', 'пошта.укр'],
  ['θσερ', 'εχαμπλε.ψομ'],
  ['Dörte', 'Sörensen.example.com'],
  ['коля', 'пример.рф'],
  ['müller', 'büro.example.de'],
  ['josé.garcía', 'correo.españa.es'],
  ['françois', 'société.example.fr'],
  ['テスト', '日本語.jp'],
  ['test', 'domain.with.idn.tld.उदाहरण.परीक्षा'],
  ['åke', 'malmö.example.se'],
];

const validEntries = [];
const invalidEntries = [];

// 1. Curated valid seeds from `email_address 0.3.1` core_tests + validator_tests
const curatedValid = [
  'simple@example.com',
  'very.common@example.com',
  'disposable.style.email.with+symbol@example.com',
  'other.email-with-hyphen@example.com',
  'fully-qualified-domain@example.com',
  'user.name+tag+sorting@example.com',
  'x@example.com',
  'example-indeed@strange-example.com',
  'admin@mailserver1',
  'example@s.example',
  '" "@example.org',
  '"john..doe"@example.org',
  'mailhost!username@example.org',
  'user%example.com@example.org',
  'jsmith@[192.168.2.1]',
  'jsmith@[IPv6:2001:db8::1]',
  'user+mailbox/department=shipping@example.com',
  "!#$%&'*+-/=?^_`.{|}~@example.com",
  '"Abc@def"@example.com',
  '"Joe.\\\\Blow"@example.com',
  '用户@例子.广告',
  'अजय@डाटा.भारत',
  'квіточка@пошта.укр',
  'θσερ@εχαμπλε.ψομ',
  'Dörte@Sörensen.example.com',
  'коля@пример.рф',
  'email@[127.0.0.1]',
  'email@[2001:db8::1]',
  'email@[2001:dB8:0:0:0:0:0:1]',
  'email@[::fffF:127.0.0.1]',
  'email@[ipv6:::1]',
  'Simons Email <simon@example.com>',
  '  Simons Email    <simon@example.com> ',
  '"User <user@example.com>"@example.com',
  'simon@localhost',
  'email@127.0.0.1',
  'example@valid-----hyphens.com',
  'test@domain.with.idn.tld.उदाहरण.परीक्षा',
  `a@atm.${'a'.repeat(63)}`,
  `a@${'a'.repeat(63)}.atm`,
  `"test@test"@example.com`,
  `"\\\\\\011"@here.com`,
  `"Jane <Doe>" <jane@example.com>`,
  `${'a'.repeat(64)}@example.com`,
  `u@${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(62)}`,
];

for (const s of curatedValid) {
  const r = oracleParse(s, 0);
  if (!r.ok) throw new Error(`Curated valid entry rejected by oracle: ${s} -> err=${r.err}`);
  validEntries.push(s);
}

// 2. Curated invalid seeds covering every invalid category & error variant
const curatedInvalid = [
  '',
  'Abc.example.com',
  'A@b@c@example.com',
  'a"b(c)d,e:f;g<h>i[j\\k]l@example.com',
  'just"not"right@example.com',
  'this is"not\\allowed@example.com',
  'this\\ still"not\\allowed@example.com',
  '1234567890123456789012345678901234567890123456789012345678901234+x@example.com',
  'foo@example.v1234567890123456789012345678901234567890123456789012345678901234v.com',
  '@example.com',
  '""@example.com',
  '"@example.com',
  'simon@',
  'example@invalid-.com',
  'example@-invalid.com',
  'example@invalid.com-',
  'example@inv-.alid-.com',
  'example@inv-.-alid.com',
  'example@-.com',
  'example@-',
  'example@-abc',
  'example@abc-',
  'example@.com',
  'trailingdot@shouldfail.com.',
  'foo@exam_ple.com',
  'foo@exa!mple.com',
  'foo@example.c$m',
  'email@[127.0.0.256]',
  'email@[01.2.3.4]',
  'email@[2001:db8::12345]',
  'email@[2001:db8:0:0:0:0:1]',
  'email@[::ffff:127.0.0.256]',
  'email@[2001:dg8::1]',
  'email@[IPv6:127.0.0.1]',
  'email@[example.com]',
  'email@[]',
  'email@[ 127.0.0.1]',
  '<simon@example.com>',
  'Jane <jane@example.com',
  'Jane <jane@example.com> trailing',
  'Jane <no_at_sign>',
  'a @x.cz',
  'something@@somewhere.com',
  'a@b.com\n',
  'a\n@b.com',
  '"test@test"\n@example.com',
  'a@[127.0.0.1]\n',
  'test@example.com\n\n<script src="x.js">',
  '.leading@example.com',
  'trailing.@example.com',
  'double..dot@example.com',
  'u@—dash.com',
  'u@😀.com',
  '"bad\\ "@example.com',
  `a@${'a'.repeat(252)}.com`,
];

for (const s of curatedInvalid) {
  const r = oracleParse(s, 0);
  if (r.ok) throw new Error(`Curated invalid entry accepted by oracle: ${s}`);
  invalidEntries.push(s);
}

// 3. Synthetic diverse valid candidates up to VALID_TARGET
while (validEntries.length < VALID_TARGET) {
  const kind = rng() % 100;
  let s;
  if (kind < 44) {
    // Standard corporate / multi-subdomain ASCII email
    const f = pick(FIRST_NAMES);
    const l = pick(LAST_NAMES);
    const sep = pick(['.', '-', '_', '']);
    const num = rng() % 3 === 0 ? String(randInt(1, 999)) : '';
    const sub = rng() % 2 === 0 ? `${pick(SUBS)}.` : (rng() % 3 === 0 ? `${pick(SUBS)}.${pick(SUBS)}.` : '');
    s = `${f}${sep}${l}${num}@${sub}${pick(DOMAINS)}.${pick(TLDS)}`;
  } else if (kind < 62) {
    // Plus-addressed & RFC 5322 atext symbols
    const f = pick(FIRST_NAMES);
    const t1 = pick(TAGS);
    const extra = rng() % 3 === 0 ? `+${pick(TAGS)}` : (rng() % 2 === 0 ? `/dept=${randInt(1, 99)}` : '');
    const sym = pick(['+', '+', '+', '!', '%', '=']);
    s = `${f}${sym}${t1}${extra}@${pick(DOMAINS)}.${pick(TLDS)}`;
  } else if (kind < 71) {
    // Display name + angle-bracket email
    const df = pick(DISPLAY_FIRST);
    const dl = pick(DISPLAY_LAST);
    const addr = `${pick(FIRST_NAMES)}.${pick(LAST_NAMES)}@${pick(DOMAINS)}.${pick(TLDS)}`;
    if (rng() % 4 === 0) {
      s = `"${df} ${dl}" <${addr}>`;
    } else if (rng() % 4 === 0) {
      s = `  ${df} ${dl}  <${addr}> `;
    } else {
      s = `${df} ${dl} <${addr}>`;
    }
  } else if (kind < 79) {
    // Quoted local-part with spaces, double dots, @, or escapes
    const qmode = rng() % 4;
    const dom = `${pick(DOMAINS)}.${pick(TLDS)}`;
    if (qmode === 0) s = `"${pick(FIRST_NAMES)}..${pick(LAST_NAMES)}"@${dom}`;
    else if (qmode === 1) s = `"${pick(FIRST_NAMES)} ${pick(LAST_NAMES)}"@${dom}`;
    else if (qmode === 2) s = `"${pick(FIRST_NAMES)}\\"${pick(LAST_NAMES)}\\\\${randInt(1, 9)}"@${dom}`;
    else s = `"${pick(FIRST_NAMES)}@${pick(SUBS)}"@${dom}`;
  } else if (kind < 86) {
    // Domain literals: IPv4 and IPv6
    const u = pick(FIRST_NAMES);
    const ipMode = rng() % 4;
    if (ipMode === 0) {
      s = `${u}@[${randInt(1, 223)}.${randInt(0, 255)}.${randInt(0, 255)}.${randInt(1, 254)}]`;
    } else if (ipMode === 1) {
      const h1 = randInt(1, 0xffff).toString(16);
      const h2 = randInt(1, 0xffff).toString(16);
      s = `${u}@[IPv6:2001:db8:${h1}::${h2}]`;
    } else if (ipMode === 2) {
      const h1 = randInt(1, 0xffff).toString(16);
      s = `${u}@[fe80::${h1}:1]`;
    } else {
      s = `${u}@[::ffff:${randInt(10, 192)}.${randInt(0, 255)}.${randInt(0, 255)}.${randInt(1, 254)}]`;
    }
  } else if (kind < 93) {
    // Dotless internal host (valid under default Options, DomainTooFew under min_sub_domains=2!)
    s = `${pick(FIRST_NAMES)}.${pick(TAGS)}@${pick(DOTLESS_HOSTS)}`;
  } else {
    // RFC 6531 internationalized UTF-8
    const [uloc, udom] = pick(UNICODE_VALID_PAIRS);
    const tag = rng() % 3 === 0 ? `+${randInt(1, 99)}` : '';
    s = `${uloc}${tag}@${udom}`;
  }

  const r = oracleParse(s, 0);
  if (!r.ok) throw new Error(`Generated valid entry rejected: ${s} -> err=${r.err}`);
  validEntries.push(s);
}

// 4. Synthetic diverse invalid candidates up to INVALID_TARGET
while (invalidEntries.length < INVALID_TARGET) {
  const kind = rng() % 14;
  const f = pick(FIRST_NAMES);
  const l = pick(LAST_NAMES);
  const d = pick(DOMAINS);
  const tld = pick(TLDS);
  let s;
  switch (kind) {
    case 0: // Consecutive dots in local or domain
      s = rng() % 2 === 0 ? `${f}..${l}@${d}.${tld}` : `${f}@${d}..${tld}`;
      break;
    case 1: // Leading or trailing dot in local or domain
      s = pick([`.${f}@${d}.${tld}`, `${f}.@${d}.${tld}`, `${f}@.${d}.${tld}`, `${f}@${d}.${tld}.`]);
      break;
    case 2: // Missing '@'
      s = pick([`${f}.${l}.${d}.${tld}`, `${f}_${randInt(1, 999)}`, `${f} <${d}.${tld}>`]);
      break;
    case 3: // Multiple '@'
      s = `${f}@${l}@${d}.${tld}`;
      break;
    case 4: // Leading/trailing hyphen or underscore in domain
      s = pick([`${f}@-${d}.${tld}`, `${f}@${d}-.${tld}`, `${f}@${d}_${l}.${tld}`, `${f}@${d}.${tld}-`]);
      break;
    case 5: // Local-part > 64 bytes
      s = `${f}.${'x'.repeat(65 - f.length)}@${d}.${tld}`;
      break;
    case 6: // Unquoted whitespace or special chars
      s = pick([`${f} ${l}@${d}.${tld}`, `${f}(cmt)@${d}.${tld}`, `${f};${l}@${d}.${tld}`, `${f}"${l}@${d}.${tld}`]);
      break;
    case 7: // ASCII control chars
      s = pick([`${f}\n@${d}.${tld}`, `${f}@${d}.${tld}\r`, `"${f}\x00"@${d}.${tld}`, `${f}\x7f@${d}.${tld}`]);
      break;
    case 8: // Invalid IP literal
      s = pick([
        `${f}@[${randInt(256, 999)}.0.0.1]`,
        `${f}@[01.${randInt(1, 250)}.0.1]`,
        `${f}@[2001:db8::${randInt(10000, 99999).toString(16)}a]`,
        `${f}@[IPv6:127.0.0.1]`,
        `${f}@[ 127.0.0.1]`,
        `${f}@[1:2:3:4:5:6:7::8]`,
      ]);
      break;
    case 9: // Empty local or empty domain
      s = pick([`@${d}.${tld}`, `""@${d}.${tld}`, `"@${d}.${tld}`, `${f}@`]);
      break;
    case 10: // Display name errors
      s = pick([`<${f}@${d}.${tld}>`, `${f} <${f}@${d}.${tld}`, `${f} <${f}@${d}.${tld}> extra`]);
      break;
    case 11: // Subdomain > 63 bytes or Domain > 254 bytes
      s = rng() % 2 === 0
        ? `${f}@${'a'.repeat(64)}.${tld}`
        : `${f}@${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(63)}`;
      break;
    case 12: // Invalid Unicode domain edge
      s = pick([`${f}@—${d}.${tld}`, `${f}@${d}—.${tld}`, `${f}@😀.${tld}`]);
      break;
    default: // Invalid quoted escape
      s = pick([`"${f}\\ "@${d}.${tld}`, `"${f}\\"@${d}.${tld}`, `"${f}"extra@${d}.${tld}`]);
      break;
  }

  const r = oracleParse(s, 0);
  if (r.ok) throw new Error(`Generated invalid entry accepted: ${s}`);
  invalidEntries.push(s);
}

// 5. Combine & deterministic Fisher-Yates shuffle
const all = [...validEntries, ...invalidEntries];
for (let i = all.length - 1; i > 0; i--) {
  const j = rng() % (i + 1);
  const tmp = all[i];
  all[i] = all[j];
  all[j] = tmp;
}

// 6. Compute independent FNV-1a 64-bit checksum + counts
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = (1n << 64n) - 1n;
const REJECTED = 0xdeadbeefdeadbeefn;

const mix = (h, v) => ((h ^ v) * FNV_PRIME) & MASK64;

let h = FNV_OFFSET;
let okDef = 0;
let errDef = 0;
let okTld = 0;
let errTld = 0;

for (const s of all) {
  const r1 = oracleParse(s, 0);
  if (r1.ok) {
    okDef++;
    h = mix(h, 1n);
    h = mix(h, r1.localLen);
    h = mix(h, r1.domainLen);
  } else {
    errDef++;
    h = mix(h, 0n);
    h = mix(h, r1.err);
  }

  const r2 = oracleParse(s, 2);
  if (r2.ok) {
    okTld++;
    h = mix(h, 1n);
    h = mix(h, r2.localLen);
    h = mix(h, r2.domainLen);
  } else {
    errTld++;
    h = mix(h, 0n);
    h = mix(h, r2.err);
  }
}

h = mix(h, BigInt(okDef));
h = mix(h, BigInt(errDef));
h = mix(h, BigInt(okTld));
h = mix(h, BigInt(errTld));
if (h === REJECTED) h ^= 1n;

if (okDef !== VALID_TARGET || errDef !== INVALID_TARGET) {
  throw new Error(`Unexpected counts: okDef=${okDef}, errDef=${errDef}`);
}

// 7. Pack "EML1" binary bundle: [magic(4), count(u32), ok_def(u32), ok_tld(u32)] + [u16 len, bytes]*
const encoded = all.map((s) => Buffer.from(s, 'utf8'));
const totalBytes = 16 + encoded.reduce((acc, b) => acc + 2 + b.length, 0);
const out = Buffer.allocUnsafe(totalBytes);
out.write('EML1', 0, 4, 'ascii');
out.writeUInt32LE(all.length, 4);
out.writeUInt32LE(okDef, 8);
out.writeUInt32LE(okTld, 12);

let off = 16;
for (const b of encoded) {
  if (b.length > 0xffff) throw new Error(`Record exceeds u16 length: ${b.length}`);
  out.writeUInt16LE(b.length, off);
  off += 2;
  b.copy(out, off);
  off += b.length;
}
if (off !== totalBytes) throw new Error('Size accounting mismatch');

writeFileSync(OUT_PATH, out);
const sha256 = createHash('sha256').update(out).digest('hex');

console.log(`Generated ${OUT_PATH}`);
console.log(`  size_bytes: ${out.length} (${(out.length / 1024).toFixed(2)} KiB)`);
console.log(`  records:    ${all.length} (ok_default=${okDef}, err_default=${errDef}, ok_tld=${okTld}, err_tld=${errTld})`);
console.log(`  sha256:     ${sha256}`);
console.log(`  oracle_fnv: 0x${h.toString(16).padStart(16, '0')} (${h.toString(10)})`);
