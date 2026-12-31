#!/usr/bin/env node
// Deterministic generator for 278-deunicode benchmark fixture ("DUN1")
// with multilingual titles/names/sentences across 5 realistic buckets:
//   35% pure ASCII, 25% European accented Latin (PT/ES/FR/DE/PL/TR/VN),
//   15% Cyrillic + Greek, 15% CJK (Chinese/Japanese/Korean),
//   10% emojis/symbols/PUA/unmapped/combining marks.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const TOTAL_COUNT = 2_400;
const COUNT_ASCII = 840;       // 35%
const COUNT_LATIN = 600;       // 25%
const COUNT_CYR_GRK = 360;     // 15%
const COUNT_CJK = 360;         // 15%
const COUNT_EMOJI_MISC = 240;  // 10%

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

const rng = mulberry32(0x278d_e001);
const pick = (arr) => arr[rng() % arr.length];

// ---------------------------------------------------------------------------
// Curated Multilingual Vocabulary Pools
// ---------------------------------------------------------------------------

const ASCII_PREFIXES = [
  'Release notes for service',
  'Quarterly infrastructure report',
  'Benchmark workload record',
  'Distributed storage snapshot',
  'Compiler optimization pass',
  'Telemetry pipeline summary',
  'Database index migration',
  'HTTP gateway routing table',
  'Zero-allocation parser audit',
  'WebAssembly runtime profile',
  'Container deployment manifest',
  'Observability metrics digest',
];

const ASCII_MIDDLES = [
  'core-engine-v2',
  'edge-router-west-04',
  'auth-token-verifier',
  'search-index-shard-19',
  'billing-ledger-sync',
  'stream-ingest-worker',
  'cache-eviction-policy',
  'event-bus-dispatcher',
  'batch-etl-scheduler',
  'metrics-rollup-hourly',
];

const ASCII_SUFFIXES = [
  'status=OK latency=1.42ms',
  'region=us-east-1 rev=2026.12',
  'priority=high owner=platform',
  'build=release target=x86_64',
  'verified=true checksum=valid',
  'tier=production replicas=3',
  'window=24h samples=10000',
  'mode=strict encoding=utf8',
];

const LATIN_TEMPLATES = [
  // PT-BR
  'Café com Pão de Queijo — São Paulo, Ação & Coração',
  'Relatório de Produção: Avaliação Técnica de Segurança',
  'Promoção Relâmpago em Florianópolis e João Pessoa',
  'Soluções em Computação Distribuída: Estação Central',
  // ES
  'Diseño de Arquitecturas en España: Año Nuevo, Pingüino',
  'Información de Envíos Rápidos — Málaga, Coruña y León',
  '¿Qué pasó con el niño en la montaña de Córdoba?',
  // FR
  'Crème brûlée à la française — Naïve façade & résumé',
  'Château de Versailles: œuvre complète, garçon et théâtre',
  'Événement spécial à Montréal: café, pâtisserie et cinéma',
  // DE
  'Über die Straße in München, Düsseldorf und Köln (Größe)',
  'Fußball-Meisterschaft: Frühlingsgefühle & Äpfel aus Österreich',
  'Prüfung der Geschäftsführung für öffentliche Behörden',
  // PL
  'Łódź & Gdańsk — Żółć, Kraków, Wrocław i Świętokrzyskie',
  'Zażółć gęślą jaźń: Przegląd rozwiązań sieciowych',
  // TR
  'İstanbul Şehir Rehberi: Ğüneş, Çankaya, İzmir ve Eskişehir',
  'Türkiye Öğrenci Bülteni: Çağdaş Eğitim ve Kültür',
  // VN
  'Tiếng Việt Nam: Hà Nội, Đà Nẵng, Phở bò & Bánh mì Sài Gòn',
  'Hướng dẫn cấu hình hệ thống mạng tốc độ cao tại Huế',
  // Nordic / Central EU
  'Æneid — København, Göteborg, Malmö, Århus & Reykjavík',
  'Příliš žluťoučký kůň úpěl ďábelské ódy — Árvíztűrő tükörfúrógép',
  'Ștefan Țepeș — București, Chișinău & Vilnius ĄČĘĖĮŠŲŪŽ',
];

const CYR_GRK_TEMPLATES = [
  // Russian
  'Привет, мир! Москва и Санкт-Петербург — Новости технологий',
  'Быстрая транслитерация текста: Новосибирск, Екатеринбург, Казань',
  'Съешь ещё этих мягких французских булок, да выпей чаю',
  'Анализ производительности серверов в реальном времени',
  // Ukrainian / Serbian
  'Київ Україна — Львів, Одеса, Харків, Їжачок і Євген',
  'Београд Љубљана Њујорк Џез — Балкански фестивал музике',
  // Greek
  'Ελλάδα Αθήνα Θεσσαλονίκη — Μεσόγειος και Αιγαίο',
  'Φιλοσοφία, Μαθηματικά και Πληροφορική στο Πανεπιστήμιο',
  'Καλώς ήρθατε στην Κρήτη, Ρόδο και Σαντορίνη!',
  'Αλγόριθμοι επεξεργασίας φυσικής γλώσσας και δεδομένων',
];

const CJK_TEMPLATES = [
  // Chinese
  '北亰与東京 — 中华人民共和国高速铁路网发展报告',
  '北京上海深圳杭州：新一代人工智能与云计算架构实践',
  '高性能搜索引擎索引压缩与实时检索技术解析',
  '国际贸易物流追踪系统：香港台北新加坡合作峰会',
  // Japanese
  'げんまい茶と東京タワー — 大阪・京都・札幌の観光ガイド',
  'カタカナ・ひらがな・漢字の高速テキスト正規化処理',
  '次世代分散データベース設計：性能評価と運用事例',
  // Korean
  '한국어 자연어 처리 — 서울특별시 부산광역시 인천공항',
  '클라우드 네이티브 아키텍처와 고성능 메모리 관리 기법',
  '제주특별자치도 여행 안내: 한라산과 성산일출봉',
  // Mixed CJK + ASCII
  '東京 Shibuya Station 2026 / 北亰 Express / 한국어 API v3',
];

const EMOJI_MISC_TEMPLATES = [
  '🦄☣ Launch checklist 🚀🔥💯✨ — status: 🆗🆕🆓',
  '☃中 国 🄏中国 中国x🅶 — 🐶🐱🦊🐼',
  'Price ①②③ ½ ¾ €199 £49 ¥5000 © ® ™ — “Quote” …',
  'Mixed Arabic مرحبا بالعالم + Hebrew שלום עולם + ประเทศไทย',
  'Devanagari हिन्दी भारत + Canadian ᔕᓇᓇ + Fullwidth Ｈｅｌｌｏ！',
  'Math 𝐀𝐁𝐂 𝑎𝑏𝑐 𝟢𝟣𝟤 ± × ÷ ≈ ≠ ≤ ≥ ∞ — 🅰🅱🅾🅿',
  'Private use a\uE000b and end \uF8FF plus high \u{222DE} \u{30000}',
  'Trailing CJK + unmapped 北\uE000 and space 北\u00A0 and sep \u0964\u0964',
  'Zalgo h\u0335\u0321\u0322\u031B\u033Be\u0337\u0321\u0327l\u0336\u0320lo w\u0337o\u0328r\u0335ld! \u{10FFFF}',
  'Control after unicode é\nb\tc and DEL a\x7Fb + line\u2028break\u2029end',
  'Emoji parade 🎉🎊🎈🎁🏆🥇🌍🌎🌏⚡🌈☀️❄️🌊🍕🍔🍣☕',
  'Unmapped cluster \uE001\uE002\uE003 -> café -> \u{30001} -> 東京 🗼',
];

const records = [];

// 1. 35% Pure ASCII (1,400 records, 24..105 bytes)
for (let i = 0; i < COUNT_ASCII; i++) {
  if (i % 7 === 0) {
    // Shorter 16..31 byte ASCII
    records.push(`${pick(ASCII_MIDDLES)} #${i + 1}`);
  } else {
    records.push(`${pick(ASCII_PREFIXES)}: ${pick(ASCII_MIDDLES)} [${i}] ${pick(ASCII_SUFFIXES)}`);
  }
}

// 2. 25% European Accented Latin (1,000 records)
for (let i = 0; i < COUNT_LATIN; i++) {
  const base = LATIN_TEMPLATES[i % LATIN_TEMPLATES.length];
  const tag = i % 3 === 0 ? ` #${1000 + i}` : i % 3 === 1 ? ` (${pick(ASCII_MIDDLES)})` : ` — ${2020 + (i % 7)}`;
  records.push(base + tag);
}

// 3. 15% Cyrillic + Greek (600 records)
for (let i = 0; i < COUNT_CYR_GRK; i++) {
  const base = CYR_GRK_TEMPLATES[i % CYR_GRK_TEMPLATES.length];
  const tag = i % 2 === 0 ? ` [${i + 1}]` : ` — v${(i % 9) + 1}.${i % 10}`;
  records.push(base + tag);
}

// 4. 15% CJK (600 records)
for (let i = 0; i < COUNT_CJK; i++) {
  const base = CJK_TEMPLATES[i % CJK_TEMPLATES.length];
  const tag = i % 2 === 0 ? ` #${i + 1}` : ` (${2024 + (i % 3)})`;
  records.push(base + tag);
}

// 5. 10% Emojis, Symbols, Unmapped & Combining Marks (400 records)
for (let i = 0; i < COUNT_EMOJI_MISC; i++) {
  const base = EMOJI_MISC_TEMPLATES[i % EMOJI_MISC_TEMPLATES.length];
  records.push(`${base} [${i}]`);
}

if (records.length !== TOTAL_COUNT) {
  throw new Error(`Expected ${TOTAL_COUNT} records, got ${records.length}`);
}

// Deterministic Fisher-Yates shuffle
for (let i = records.length - 1; i > 0; i--) {
  const j = rng() % (i + 1);
  const tmp = records[i];
  records[i] = records[j];
  records[j] = tmp;
}

// Encode binary fixture ("DUN1")
const encoded = records.map((s) => Buffer.from(s, 'utf8'));
let maxRecLen = 0;
let payloadBytes = 0;
for (const b of encoded) {
  if (b.length > 0xffff) throw new Error(`Record too large: ${b.length}`);
  if (b.length > maxRecLen) maxRecLen = b.length;
  payloadBytes += 2 + b.length;
}

const out = Buffer.alloc(16 + payloadBytes);
out.write('DUN1', 0, 4, 'ascii');
out.writeUInt32LE(TOTAL_COUNT, 4);
out.writeUInt32LE(maxRecLen, 8);
out.writeUInt32LE(0, 12);

let off = 16;
for (const b of encoded) {
  out.writeUInt16LE(b.length, off);
  off += 2;
  b.copy(out, off);
  off += b.length;
}
if (off !== out.length) throw new Error(`Offset mismatch: ${off} vs ${out.length}`);

writeFileSync(OUT_PATH, out);
const sha256 = createHash('sha256').update(out).digest('hex');

// Optional independent oracle verification against deunicode 1.6.2 data if present
let oracleInfo = '';
const upstreamSrc = join(__dirname, '..', '..', '278-deunicode', '_upstream', 'deunicode-1.6.2', 'src');
const mapPath = join(upstreamSrc, 'mapping.txt');
const ptrsPath = join(upstreamSrc, 'pointers.bin');
if (existsSync(mapPath) && existsSync(ptrsPath)) {
  const mapBuf = readFileSync(mapPath);
  const ptrsBuf = readFileSync(ptrsPath);
  const totalPtrs = ptrsBuf.length / 3;
  const FNV_PRIME = 0x0100000001b3n;
  const FNV_OFFSET = 0xcbf29ce484222325n;
  const MASK64 = 0xffffffffffffffffn;
  const REJECTED = 0xdeadbeefdeadbeefn;

  const mix = (h, v) => ((h ^ v) * FNV_PRIME) & MASK64;
  const foldBytes = (h0, buf) => {
    let h = h0;
    for (let i = 0; i < buf.length; i++) {
      h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
    }
    return h;
  };
  const deunicodeChar = (cp) => {
    if (cp >= totalPtrs) return null;
    const b0 = ptrsBuf[cp * 3];
    const b1 = ptrsBuf[cp * 3 + 1];
    const len = ptrsBuf[cp * 3 + 2];
    if (len <= 2) {
      if (len === 0) return '';
      if (len === 1) return String.fromCharCode(b0);
      return String.fromCharCode(b0, b1);
    }
    const pos = b0 | (b1 << 8);
    if (pos + len > mapBuf.length) return null;
    return mapBuf.subarray(pos, pos + len).toString('ascii');
  };
  const deunicodeWithTofu = (s, tofu) => {
    const bytes = Buffer.from(s, 'utf8');
    let a = 0;
    while (a < bytes.length && bytes[a] < 0x7f) a++;
    if (a >= bytes.length) return bytes;
    let res = bytes.subarray(0, a).toString('utf8');
    const rest = bytes.subarray(a).toString('utf8');
    const mapped = [...rest].map((c) => deunicodeChar(c.codePointAt(0)));
    for (let i = 0; i < mapped.length; i++) {
      const d = mapped[i];
      if (d === null) {
        res += tofu;
        continue;
      }
      const nx = i + 1 < mapped.length ? mapped[i + 1] : undefined;
      const trim = d.length > 1 && d.endsWith(' ') && (nx === undefined || (nx !== null && nx.startsWith(' ')));
      res += trim ? d.slice(0, -1) : d;
    }
    return Buffer.from(res, 'utf8');
  };

  let h = FNV_OFFSET;
  let totalOutDefault = 0n;
  let totalOutEmpty = 0n;
  let maxOutLen = 0;
  for (const s of records) {
    const b1 = deunicodeWithTofu(s, '[?]');
    if (b1.length > maxOutLen) maxOutLen = b1.length;
    totalOutDefault += BigInt(b1.length);
    h = foldBytes(mix(h, BigInt(b1.length)), b1);

    const b2 = deunicodeWithTofu(s, '');
    if (b2.length > maxOutLen) maxOutLen = b2.length;
    totalOutEmpty += BigInt(b2.length);
    h = foldBytes(mix(h, BigInt(b2.length)), b2);
  }
  h = mix(h, totalOutDefault);
  h = mix(h, totalOutEmpty);
  if (h === REJECTED) h ^= 1n;
  oracleInfo = ` oracle_fnv1a=0x${h.toString(16).padStart(16, '0')} (${h.toString(10)}) max_out=${maxOutLen} out_default=${totalOutDefault} out_empty=${totalOutEmpty}`;
}

console.log(
  `generated fixture.bin bytes=${out.length} records=${TOTAL_COUNT} max_rec=${maxRecLen} sha256=${sha256}${oracleInfo}`
);
