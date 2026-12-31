#!/usr/bin/env node
// Deterministic fixture generator for 314-form-urlencoded benchmark
// (Blood `form_urlencoded v0.1.0` vs Rust `form_urlencoded 1.2.3`).
// Produces _bench/314-form-urlencoded/fixture.bin with identical SHA-256 on every run
// and computes an independent JS BigInt FNV-1a 64-bit oracle checksum matching
// WHATWG URL Standard §5 / `form_urlencoded 1.2.3` bit-for-bit.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

const UTF8_ENC = new TextEncoder();
// CRITICAL: ignoreBOM: true matches Rust String::from_utf8_lossy & WHATWG urlencoded (keeps U+FEFF).
const UTF8_DEC = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true });

// Deterministic Mulberry32 PRNG (no Math.random(), no Date/time)
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(0x3140_cafe);
const pick = (arr) => arr[Math.floor(rng() * arr.length)];
const randInt = (n) => Math.floor(rng() * n);

function hexToken(len) {
  const chars = "0123456789abcdefABCDEFGHIJKLMNOPQRSTUVWXYZ_-";
  let out = "";
  for (let i = 0; i < len; i++) out += chars[randInt(chars.length)];
  return out;
}

// --- Curated Realistic HTTP Query String & POST Form Body Pools ---

const OAUTH_SCOPES = [
  "openid+profile+email+offline_access",
  "read%3Auser+user%3Aemail+repo+workflow",
  "https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fuserinfo.email+profile",
  "payments.read+payments.write+webhooks.manage+analytics",
  "api+read_repository+write_registry+openid",
];

const REDIRECT_URIS = [
  "https%3A%2F%2Fapp.example.com%2Foauth2%2Fcallback%3Ftenant%3Dacme%26env%3Dprod",
  "https%3A%2F%2Fdashboard.cloud-service.io%2Fauth%2Fcomplete%3Fnext%3D%2Fbilling%2Finvoices",
  "http%3A%2F%2Flocalhost%3A8080%2Fauth%2Fcb%3Fmode%3Dpkce",
  "myapp%3A%2F%2Fcallback%2Fsession%3Fv%3D2%26platform%3Dios",
];

const SEARCH_QUERIES = [
  "wireless+noise+cancelling+headphones+%26+travel+case",
  "mechanical+keyboard+65%25+hot+swap+rgb+switches",
  "4k+oled+gaming+monitor+240hz+usb-c+power+delivery",
  "ergonomic+standing+desk+160x80+solid+oak+frame",
  "stainless+steel+espresso+machine+15+bar+pid+control",
  "lightweight+waterproof+trail+running+shoes+men+size+10.5",
  "smart+home+air+purifier+hepa+h13+filter+replacement",
  "portable+nvme+ssd+2tb+usb4+40gbps+aluminum+enclosure",
];

const BRANDS = [
  "Sony", "Bose", "Apple", "Samsung", "Logitech", "Keychron",
  "Dell", "LG", "Anker", "Sennheiser", "Garmin", "Corsair",
];

const CATEGORIES = [
  "electronics%2Faudio%2Fheadphones",
  "computers%2Fperipherals%2Fkeyboards",
  "home+%26+kitchen%2Fappliances%2Fcoffee",
  "sports+%26+outdoors%2Frunning%2Ffootwear",
  "storage%2Fexternal-ssd%2Fnvme-usb4",
];

const UTM_SOURCES = [
  "google_ads_search_network",
  "meta_instagram_reels_campaign",
  "newsletter_weekly_digest_subscribers",
  "affiliate_partner_comparison_portal",
  "youtube_creator_sponsorship_integration",
];

const UTM_CAMPAIGNS = [
  "summer_flash_sale_2026_global_launch_wave_01",
  "black_friday_early_access_vip_members_tier_a",
  "q4_enterprise_annual_plan_upgrade_promotion",
  "product_launch_v3_retargeting_lookalike_audience",
  "holiday_gift_guide_high_intent_checkout_recovery",
];

const UTM_CONTENTS = [
  "hero_banner_desktop_1920x1080_variant_b_cta_blue",
  "carousel_card_03_price_drop_badge_mobile_vertical",
  "sidebar_sticky_widget_comparison_table_dark_mode",
  "email_footer_text_link_personalized_recommendation",
];

const I18N_NAMES = [
  "Jos%C3%A9+da+Silva+J%C3%BAnior",
  "%C3%89t%C3%A9%2Bhiver+Fran%C3%A7ois+M%C3%BCller",
  "S%C3%A3o+Paulo+%E2%80%94+Avenida+Paulista+1578",
  "%E6%9D%B1%E4%BA%AC%E9%83%BD%E6%B8%8B%E8%B0%B7%E5%8C%BA%E9%81%93%E7%8E%84%E5%9D%82",
  "%E6%97%A0%E7%BA%BF%E9%99%8D%E5%99%AA%E8%80%B3%E6%9C%BA+%E8%93%9D%E7%89%995.4",
  "%EC%84%9C%EC%9A%B8%ED%8A%B9%EB%B3%84%EC%8B%9C+%EA%B0%95%EB%82%A8%EA%B5%AC+%ED%85%8C%ED%97%A4%EB%9E%80%EB%A1%9C",
  "%D0%9C%D0%BE%D1%81%D0%BA%D0%B2%D0%B0+%D0%A2%D0%B2%D0%B5%D1%80%D1%81%D0%BA%D0%B0%D1%8F+%D1%83%D0%BB%D0%B8%D1%86%D0%B0",
  "%F0%9F%94%A5Flash+Deal%F0%9F%9A%80+50%25+OFF+%F0%9F%8E%89%F0%9F%98%80",
];

const I18N_RAW_UTF8 = [
  "São+Paulo+—+Centro+Histórico",
  "Été+hiver+café+crème+naïve",
  "東京都新宿区西新宿2-8-1",
  "促销活动+限时折扣+🔥🚀😀",
  "Ελλάδα+Αθήνα+Κέντρο",
];

const MALFORMED_SNIPPETS = [
  "bad1=%FF&bad2=%FE%FF&ok=valid+value",
  "overlong=%C0%AF%C1%BF&trunc=%E0%A0A&surr=%ED%A0%80",
  "four=%F0%90%80&oob=%F4%90%80%80&mix=%C2%C2%A0",
  "pct=%&pct2=%2&hex=%GG&dbl=%%20&mix2=%2%20&pl=%+0&pl2=%2+",
  "&&&empty_key==val&&flag_only&a=b=c&=%25try%25&",
  "%EF%BB%BFbom=%EF%BB%BFvalue&%C2x=%F0%90%C2%A0&plain=ascii_123",
];

function makeRecord(idx) {
  const bucket = idx % 20;
  if (bucket < 5) {
    // Category 0 (25%): OAuth 2.0 / OIDC callback & token POST body
    const s =
      `grant_type=authorization_code` +
      `&client_id=client_${hexToken(24)}` +
      `&redirect_uri=${pick(REDIRECT_URIS)}` +
      `&scope=${pick(OAUTH_SCOPES)}` +
      `&code=${hexToken(44)}` +
      `&state=${hexToken(32)}` +
      `&code_verifier=${hexToken(48)}` +
      `&nonce=${hexToken(16)}`;
    return UTF8_ENC.encode(s);
  } else if (bucket < 10) {
    // Category 1 (25%): E-commerce search & filter query string
    const b1 = pick(BRANDS);
    const b2 = pick(BRANDS);
    const minP = 20 + randInt(300);
    const maxP = minP + 50 + randInt(800);
    const page = 1 + randInt(50);
    const s =
      `q=${pick(SEARCH_QUERIES)}` +
      `&category=${pick(CATEGORIES)}` +
      `&brand=${b1}&brand=${b2}` +
      `&price_min=${minP}.00&price_max=${maxP}.99` +
      `&sort=relevance_desc&page=${page}&per_page=48` +
      `&in_stock&free_shipping` +
      `&filters=rating%3E%3D4.5%2Cwarranty%3A2y%2Ccolor%3Amatte+black`;
    return UTF8_ENC.encode(s);
  } else if (bucket < 14) {
    // Category 2 (20%): Long UTM & analytics tracking params (heavy SIMD unreserved runs)
    const s =
      `utm_source=${pick(UTM_SOURCES)}` +
      `&utm_medium=cpc_automated_bidding` +
      `&utm_campaign=${pick(UTM_CAMPAIGNS)}` +
      `&utm_content=${pick(UTM_CONTENTS)}` +
      `&utm_term=${pick(SEARCH_QUERIES)}` +
      `&gclid=EAIaIQobChMI${hexToken(38)}` +
      `&fbclid=IwAR${hexToken(40)}` +
      `&session_id=sess_${hexToken(28)}&experiment_group=checkout_v4_fast_lane`;
    return UTF8_ENC.encode(s);
  } else if (bucket < 18) {
    // Category 3 (20%): International multi-byte UTF-8 form bodies (percent + raw UTF-8)
    const s =
      `customer_name=${pick(I18N_NAMES)}` +
      `&shipping_address=${pick(I18N_NAMES)}` +
      `&note=${pick(I18N_RAW_UTF8)}` +
      `&city=${pick(I18N_RAW_UTF8)}` +
      `&coupon=SAVE_${10 + randInt(40)}%25&currency=BRL&locale=pt-BR` +
      `&extra_tags=vip%2Bpriority%2Fexpress+%E2%9C%93`;
    return UTF8_ENC.encode(s);
  } else {
    // Category 4 (10%): Edge cases, malformed percent escapes & raw invalid UTF-8 lossy sequences
    const base = UTF8_ENC.encode(
      `${pick(MALFORMED_SNIPPETS)}&id=${idx}&long_tail=${hexToken(36)}&ref=${pick(I18N_NAMES)}`
    );
    if (idx % 40 === 19) {
      // Inject raw invalid UTF-8 bytes directly inside a key/value segment!
      const rawExtra = Uint8Array.from([
        0x26, // '&'
        0x72, 0x61, 0x77, // "raw"
        0x3d, // '='
        0x41, 0x2b, // "A+"
        0xc2, 0xff, // truncated 2-byte + 0xFF
        0xe0, 0xa0, 0x42, // truncated 3-byte + 'B'
        0xf0, 0x90, 0x80, // truncated 4-byte at end
        0x26, // '&'
        0xed, 0xa0, 0x80, // UTF-16 surrogate
        0x3d, // '='
        0xf4, 0x8f, 0xbf, 0xbf, // valid U+10FFFF
      ]);
      const combined = new Uint8Array(base.length + rawExtra.length);
      combined.set(base, 0);
      combined.set(rawExtra, base.length);
      return combined;
    }
    return base;
  }
}

// --- Independent JS BigInt Oracle Matching WHATWG §5 / `form_urlencoded 1.2.3` ---

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, bytes) {
  for (let i = 0; i < bytes.length; i++) {
    h = ((h ^ BigInt(bytes[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldLenBytes(h, bytes) {
  return foldBytes(mix(h, bytes.length), bytes);
}

function hexVal(b) {
  if (b >= 0x30 && b <= 0x39) return b - 0x30;
  if (b >= 0x41 && b <= 0x46) return b - 0x41 + 10;
  if (b >= 0x61 && b <= 0x66) return b - 0x61 + 10;
  return -1;
}

function oracleDecodeComponent(bytes) {
  // 1. Replace '+' (0x2B) with ' ' (0x20), then percent_decode valid %XX
  const out = [];
  for (let i = 0; i < bytes.length; ) {
    const b = bytes[i];
    if (b === 0x2b) {
      out.push(0x20);
      i += 1;
    } else if (b === 0x25 && i + 2 < bytes.length) {
      const hi = hexVal(bytes[i + 1]);
      const lo = hexVal(bytes[i + 2]);
      if (hi >= 0 && lo >= 0) {
        out.push((hi << 4) | lo);
        i += 3;
        continue;
      }
      out.push(0x25);
      i += 1;
    } else {
      out.push(b);
      i += 1;
    }
  }
  // 2. Exact WHATWG UTF-8 lossy decoding (ignoreBOM: true -> matches Rust from_utf8_lossy)
  const decodedStr = UTF8_DEC.decode(Uint8Array.from(out));
  return UTF8_ENC.encode(decodedStr);
}

function oracleParse(raw) {
  const pairs = [];
  let pos = 0;
  const n = raw.length;
  while (pos < n) {
    let amp = raw.indexOf(0x26, pos);
    if (amp === -1) amp = n;
    const seg = raw.subarray(pos, amp);
    pos = amp < n ? amp + 1 : n;
    if (seg.length === 0) continue;
    const eq = seg.indexOf(0x3d);
    const rawK = eq === -1 ? seg : seg.subarray(0, eq);
    const rawV = eq === -1 ? raw.subarray(0, 0) : seg.subarray(eq + 1);
    pairs.push([oracleDecodeComponent(rawK), oracleDecodeComponent(rawV)]);
  }
  return pairs;
}

const HEX = "0123456789ABCDEF";
function isFormUnchanged(b) {
  return (
    (b >= 0x30 && b <= 0x39) ||
    (b >= 0x41 && b <= 0x5a) ||
    (b >= 0x61 && b <= 0x7a) ||
    b === 0x2a || // '*'
    b === 0x2d || // '-'
    b === 0x2e || // '.'
    b === 0x5f    // '_'
  );
}

function oracleByteSerialize(bytes, out) {
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (isFormUnchanged(b)) {
      out.push(b);
    } else if (b === 0x20) {
      out.push(0x2b); // '+'
    } else {
      out.push(0x25, HEX.charCodeAt(b >> 4), HEX.charCodeAt(b & 15));
    }
  }
}

function oracleSerializePairs(pairs) {
  const out = [];
  for (let i = 0; i < pairs.length; i++) {
    if (out.length > 0) out.push(0x26); // '&'
    oracleByteSerialize(pairs[i][0], out);
    out.push(0x3d); // '='
    oracleByteSerialize(pairs[i][1], out);
  }
  return Uint8Array.from(out);
}

// --- Generate 1,500 Records & Compute Oracle Totals + Checksum ---

const COUNT = 1500;
const records = [];
let maxRecLen = 0;
let maxDecodedPart = 0;
let maxSerLen = 0;

let h = FNV_OFFSET;
let totalPairs = 0;
let totalOutBytes = 0;

for (let i = 0; i < COUNT; i++) {
  const rec = makeRecord(i);
  records.push(rec);
  if (rec.length > maxRecLen) maxRecLen = rec.length;

  const pairs = oracleParse(rec);
  for (const [k, v] of pairs) {
    totalPairs += 1;
    if (k.length > maxDecodedPart) maxDecodedPart = k.length;
    if (v.length > maxDecodedPart) maxDecodedPart = v.length;
    h = foldLenBytes(h, k);
    h = foldLenBytes(h, v);
  }
  const ser = oracleSerializePairs(pairs);
  if (ser.length > maxSerLen) maxSerLen = ser.length;
  totalOutBytes += ser.length;
  h = mix(h, pairs.length);
  h = foldLenBytes(h, ser);
}

h = mix(h, totalPairs);
h = mix(h, totalOutBytes);
if (h === REJECTED) h = (h ^ 1n) & MASK64;

// Assemble compact binary fixture ("FURL" magic + 3×u32 LE + COUNT × (u16 LE + bytes))
let totalSize = 16;
for (const r of records) totalSize += 2 + r.length;

const buf = Buffer.alloc(totalSize);
buf.write("FURL", 0, "ascii");
buf.writeUInt32LE(COUNT, 4);
buf.writeUInt32LE(totalPairs, 8);
buf.writeUInt32LE(totalOutBytes, 12);

let off = 16;
for (const r of records) {
  buf.writeUInt16LE(r.length, off);
  off += 2;
  buf.set(r, off);
  off += r.length;
}

fs.writeFileSync(OUT_PATH, buf);
const sha256 = crypto.createHash("sha256").update(buf).digest("hex");

console.log(`Generated ${OUT_PATH}`);
console.log(`  bytes:          ${buf.length} (${(buf.length / 1024).toFixed(2)} KiB)`);
console.log(`  records:        ${COUNT}`);
console.log(`  total_pairs:    ${totalPairs}`);
console.log(`  total_ser_out:  ${totalOutBytes}`);
console.log(`  max_rec_len:    ${maxRecLen}`);
console.log(`  max_part_len:   ${maxDecodedPart}`);
console.log(`  max_ser_len:    ${maxSerLen}`);
console.log(`  sha256:         ${sha256}`);
console.log(`  oracle_hex:     0x${h.toString(16).padStart(16, "0")}`);
console.log(`  oracle_dec:     ${h.toString(10)}`);
