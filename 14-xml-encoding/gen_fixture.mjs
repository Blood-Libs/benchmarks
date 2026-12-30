#!/usr/bin/env node
// Deterministic generator for 14-xml-encoding benchmark fixture:
// 5 blocks separated by 0x00:
//   (0) ~60 KB Windows-1252 (PT-BR / European accents)
//   (1) ~60 KB Shift_JIS (valid Japanese text)
//   (2) ~60 KB GB18030 (valid Chinese text, 2-byte + 4-byte sequences)
//   (3) ~60 KB UTF-16LE (varied Unicode BMP + astral surrogate pairs, zero-byte free)
//   (4) ~220 KB complex XML 1.0 document (namespaces, attrs, CDATA, entities, ~2,000 elements)
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// (0) Windows-1252 encoder for our controlled PT-BR / European corpus
const WIN1252_EXTRA = new Map([
  ['€', 0x80], ['‚', 0x82], ['„', 0x84], ['…', 0x85], ['†', 0x86],
  ['“', 0x93], ['”', 0x94], ['•', 0x95], ['–', 0x96], ['—', 0x97], ['™', 0x99],
]);

function encodeWin1252(str) {
  const out = [];
  for (const ch of str) {
    const cp = ch.codePointAt(0);
    if (cp >= 0x01 && cp <= 0x7f) {
      out.push(cp);
    } else if (cp >= 0xa0 && cp <= 0xff) {
      out.push(cp);
    } else if (WIN1252_EXTRA.has(ch)) {
      out.push(WIN1252_EXTRA.get(ch));
    } else {
      throw new Error(`Unencodable Windows-1252 char: ${ch} (U+${cp.toString(16)})`);
    }
  }
  return Buffer.from(out);
}

function buildWin1252(targetBytes) {
  const lines = [
    'Relatório técnico nº 01 — São Paulo, coração da operação de comércio eletrônico: € 1.250,90 em promoções.\n',
    'Atenção à configuração: catálogo de ofertas rápidas, verificação automática e proteção contra falha!\n',
    'Résumé européen: café crème à Paris, über München, España mañana — «Qualité & Précision» (© 2026).\n',
    'Integração de notas fiscais: emissão síncrona, validação de alíquotas e conciliação de repasses.\n',
    'Métricas diárias: latência média reduzida em 38%, taxa de conversão estável e memória controlada.\n',
  ];
  const chunks = [];
  let len = 0;
  let idx = 0;
  while (len < targetBytes) {
    const s = `[${String(idx).padStart(4, '0')}] ${lines[idx % lines.length]}`;
    const b = encodeWin1252(s);
    chunks.push(b);
    len += b.length;
    idx++;
  }
  const buf = Buffer.concat(chunks);
  // Verify with WHATWG fatal TextDecoder
  new TextDecoder('windows-1252', { fatal: true }).decode(buf);
  return buf;
}

// (1) Shift_JIS real Japanese phrases (strict JIS X 0208 + halfwidth katakana + ASCII)
function buildShiftJis(targetBytes) {
  const phrases = [
    // 「東京の高速テキスト解析と文字コード変換テスト。」
    Buffer.from([
      0x81, 0x75, 0x93, 0x8c, 0x8b, 0x9e, 0x82, 0xcc, 0x8d, 0x82, 0x91, 0xac,
      0x83, 0x65, 0x83, 0x4c, 0x83, 0x58, 0x83, 0x67, 0x89, 0xf0, 0x90, 0xcd,
      0x82, 0xc6, 0x95, 0xb6, 0x8e, 0x9a, 0x83, 0x52, 0x81, 0x5b, 0x83, 0x68,
      0x95, 0xcf, 0x8a, 0xb7, 0x83, 0x65, 0x83, 0x58, 0x83, 0x67, 0x81, 0x42,
      0x81, 0x76, 0x0a,
    ]),
    // 日本語データ処理システム：速度測定と品質検証を実行します。
    Buffer.from([
      0x93, 0xfa, 0x96, 0x7b, 0x8c, 0xea, 0x83, 0x66, 0x81, 0x5b, 0x83, 0x5e,
      0x8f, 0x88, 0x97, 0x9d, 0x83, 0x56, 0x83, 0x58, 0x83, 0x65, 0x83, 0x80,
      0x81, 0x46, 0x91, 0xac, 0x93, 0x78, 0x91, 0xaa, 0x92, 0xe8, 0x82, 0xc6,
      0x95, 0x69, 0x8e, 0xbf, 0x8c, 0x9f, 0x8f, 0xd8, 0x82, 0xf0, 0x8e, 0xc0,
      0x8d, 0x73, 0x82, 0xb5, 0x82, 0xdc, 0x82, 0xb7, 0x81, 0x42, 0x0a,
    ]),
    // 技術開発と経済指標の分析、半角ｶﾀｶﾅﾃｽﾄも確認済。
    Buffer.from([
      0x8b, 0x5a, 0x8f, 0x70, 0x8a, 0x4a, 0x94, 0xad, 0x82, 0xc6, 0x8c, 0x6f,
      0x8d, 0xcf, 0x8e, 0x77, 0x95, 0x57, 0x82, 0xcc, 0x95, 0xaa, 0x90, 0xcd,
      0x81, 0x41, 0x94, 0xbc, 0x8a, 0x70, 0xb6, 0xc0, 0xb6, 0xc5, 0xc3, 0xbd,
      0xc4, 0x82, 0xe0, 0x8a, 0x6d, 0x94, 0x46, 0x8d, 0xcf, 0x81, 0x42, 0x0a,
    ]),
    // ひらがな・カタカナ・漢字の混在した長い文章を正確に変換する。
    Buffer.from([
      0x82, 0xd0, 0x82, 0xe7, 0x82, 0xaa, 0x82, 0xc8, 0x81, 0x45, 0x83, 0x4a,
      0x83, 0x5e, 0x83, 0x4a, 0x83, 0x69, 0x81, 0x45, 0x8a, 0xbf, 0x8e, 0x9a,
      0x82, 0xcc, 0x8d, 0xac, 0x8d, 0xdd, 0x82, 0xb5, 0x82, 0xbd, 0x92, 0xb7,
      0x82, 0xa2, 0x95, 0xb6, 0x8f, 0xcd, 0x82, 0xf0, 0x90, 0xb3, 0x8a, 0x6d,
      0x82, 0xc9, 0x95, 0xcf, 0x8a, 0xb7, 0x82, 0xb7, 0x82, 0xe9, 0x81, 0x42,
      0x0a,
    ]),
  ];
  const chunks = [];
  let len = 0;
  let idx = 0;
  while (len < targetBytes) {
    const tag = Buffer.from(`JP-${String(idx).padStart(4, '0')}: `, 'ascii');
    const body = phrases[idx % phrases.length];
    chunks.push(tag, body);
    len += tag.length + body.length;
    idx++;
  }
  const buf = Buffer.concat(chunks);
  new TextDecoder('shift_jis', { fatal: true }).decode(buf);
  return buf;
}

// (2) GB18030 real Chinese phrases (2-byte GBK/GB2312 + canonical 4-byte Unicode sequences)
function buildGb18030(targetBytes) {
  // 4-byte GB18030 for U+1F680 (🚀) = pointer 0x1F680 - 0x10000 + 189000 = 252088
  // Encode any astral U+10000..U+10FFFF to 4-byte GB18030 per WHATWG spec
  function gb18030Astral(cp) {
    let ptr = cp - 0x10000 + 189000;
    const b1 = Math.floor(ptr / 12600);
    ptr %= 12600;
    const b2 = Math.floor(ptr / 1260);
    ptr %= 1260;
    const b3 = Math.floor(ptr / 10);
    const b4 = ptr % 10;
    return Buffer.from([b1 + 0x81, b2 + 0x30, b3 + 0x81, b4 + 0x30]);
  }
  const rocket = gb18030Astral(0x1f680);
  const star = gb18030Astral(0x1f31f);

  const phrases = [
    // 中国北京上海高性能文本编码解码基准测试系统。
    Buffer.from([
      0xd6, 0xd0, 0xb9, 0xfa, 0xb1, 0xb1, 0xbe, 0xa9, 0xc9, 0xcf, 0xba, 0xa3,
      0xb8, 0xdf, 0xd0, 0xd4, 0xc4, 0xdc, 0xce, 0xc4, 0xb1, 0xbe, 0xb1, 0xe0,
      0xc2, 0xeb, 0xbd, 0xe2, 0xc2, 0xeb, 0xbb, 0xf9, 0xd7, 0xbc, 0xb2, 0xe2,
      0xca, 0xd4, 0xcf, 0xb5, 0xcd, 0xb3, 0xa1, 0xa3, 0x0a,
    ]),
    // 数据处理引擎解析复杂文档，保证算法稳定与精确！
    Buffer.from([
      0xca, 0xfd, 0xbe, 0xdd, 0xb4, 0xa6, 0xc0, 0xed, 0xd2, 0xfd, 0xc7, 0xe6,
      0xbd, 0xe2, 0xce, 0xf6, 0xb8, 0xb4, 0xd4, 0xd3, 0xce, 0xc4, 0xb5, 0xb5,
      0xa3, 0xac, 0xb1, 0xa3, 0xd6, 0xa4, 0xcb, 0xe3, 0xb7, 0xa8, 0xce, 0xc8,
      0xb6, 0xa8, 0xd3, 0xeb, 0xbe, 0xab, 0xc8, 0xb7, 0xa3, 0xa1, 0x0a,
    ]),
    // 技术架构优化内存占用，全面兼容国际字符集标准。
    Buffer.from([
      0xbc, 0xbc, 0xca, 0xf5, 0xbc, 0xdc, 0xb9, 0xb9, 0xd3, 0xc5, 0xbb, 0xaf,
      0xc4, 0xda, 0xb4, 0xe6, 0xd5, 0xbc, 0xd3, 0xc3, 0xa3, 0xac, 0xc8, 0xab,
      0xc3, 0xe6, 0xbc, 0xe6, 0xc8, 0xdd, 0xb9, 0xfa, 0xbc, 0xca, 0xd7, 0xd6,
      0xb7, 0xfb, 0xbc, 0xaf, 0xb1, 0xea, 0xd7, 0xbc, 0xa1, 0xa3, 0x0a,
    ]),
    // 扩展四字节序列验证：🚀🌟 性能持续提升。
    Buffer.concat([
      Buffer.from([
        0xc0, 0xa9, 0xd5, 0xb9, 0xcb, 0xc4, 0xd7, 0xd6, 0xbd, 0xda, 0xd0, 0xf2,
        0xc1, 0xd0, 0xd1, 0xe9, 0xd6, 0xa4, 0xa3, 0xba,
      ]),
      rocket,
      star,
      Buffer.from([
        0x20, 0xd0, 0xd4, 0xc4, 0xdc, 0xb3, 0xd6, 0xd0, 0xf8, 0xcc, 0xe1, 0xc9,
        0xfd, 0xa1, 0xa3, 0x0a,
      ]),
    ]),
  ];
  const chunks = [];
  let len = 0;
  let idx = 0;
  while (len < targetBytes) {
    const tag = Buffer.from(`CN-${String(idx).padStart(4, '0')}: `, 'ascii');
    const body = phrases[idx % phrases.length];
    chunks.push(tag, body);
    len += tag.length + body.length;
    idx++;
  }
  const buf = Buffer.concat(chunks);
  new TextDecoder('gb18030', { fatal: true }).decode(buf);
  return buf;
}

// (3) UTF-16LE varied Unicode (multi-script BMP + astral surrogate pairs), strictly zero-byte free
function buildUtf16Le(targetBytes) {
  // Collect valid code points whose UTF-16LE encoding contains NO 0x00 byte
  // (so 0x00 remains an unambiguous block delimiter in fixture.bin).
  const ranges = [
    [0x0101, 0x017e], // Latin Extended-A
    [0x0391, 0x03c9], // Greek
    [0x0410, 0x044f], // Cyrillic
    [0x2191, 0x2199], // Arrows
    [0x2201, 0x224f], // Mathematical Operators
    [0x3041, 0x3093], // Hiragana
    [0x30a1, 0x30f4], // Katakana
    [0x4e01, 0x4e9f], // CJK Unified Ideographs
    [0xac01, 0xac7f], // Hangul Syllables
    [0x1f601, 0x1f64f], // Emoticons (UTF-16 surrogate pairs)
    [0x1f681, 0x1f6af], // Transport & Map Symbols (surrogate pairs)
  ];

  const units = [];
  for (const [lo, hi] of ranges) {
    for (let cp = lo; cp <= hi; cp++) {
      if (cp <= 0xffff) {
        const b0 = cp & 0xff;
        const b1 = (cp >> 8) & 0xff;
        if (b0 !== 0 && b1 !== 0) {
          units.push(cp);
        }
      } else {
        const u = cp - 0x10000;
        const hiS = 0xd800 + (u >> 10);
        const loS = 0xdc00 + (u & 0x3ff);
        if ((hiS & 0xff) !== 0 && (hiS >> 8) !== 0 && (loS & 0xff) !== 0 && (loS >> 8) !== 0) {
          units.push(hiS, loS);
        }
      }
    }
  }

  // Deterministic repetition with slight stride variation up to ~60 KB
  const outUnits = [];
  let idx = 0;
  while (outUnits.length * 2 < targetBytes) {
    // Emit a chunk of valid BMP + astral pairs without breaking surrogate pairs
    const base = (idx * 37) % units.length;
    for (let k = 0; k < units.length && outUnits.length * 2 < targetBytes; k++) {
      const pos = (base + k) % units.length;
      const u = units[pos];
      if (u >= 0xd800 && u <= 0xdbff) {
        if (pos + 1 < units.length) {
          outUnits.push(u, units[pos + 1]);
          k++;
        }
      } else if (u >= 0xdc00 && u <= 0xdfff) {
        // skip stray low surrogate if base landed mid-pair
        continue;
      } else {
        outUnits.push(u);
      }
    }
    idx++;
  }

  const buf = Buffer.alloc(outUnits.length * 2);
  for (let i = 0; i < outUnits.length; i++) {
    buf.writeUInt16LE(outUnits[i], i * 2);
  }
  if (buf.includes(0)) {
    throw new Error('UTF-16LE block unexpectedly contains 0x00 byte');
  }
  new TextDecoder('utf-16le', { fatal: true }).decode(buf);
  return buf;
}

// (4) ~220 KB complex XML 1.0 document (~2,000 elements) with namespaces, attrs, CDATA, entities, comments, PI
function buildXml() {
  const parts = [];
  parts.push('<?xml version="1.0" encoding="UTF-8"?>\n');
  parts.push('<?etl-batch version="2.4" profile="bench-lote-d"?>\n');
  parts.push('<!-- Synthetic multi-namespace catalog document for XML 1.0 DOM parity benchmark -->\n');
  parts.push(
    '<catalog xmlns="urn:bench:catalog:v1" xmlns:meta="urn:bench:meta:v1" xmlns:fin="urn:bench:finance:v1" version="1.0" region="BR">\n',
  );

  // 250 items * 8 elements/item + 1 root = 2,001 elements (~225 KB)
  const N_ITEMS = 250;
  const stores = ['mercadolivre', 'amazon-br', 'shopee', 'magalu', 'aliexpress'];
  const cats = ['eletronicos', 'hardware', 'casa-cozinha', 'audio-video', 'perifericos'];

  for (let i = 0; i < N_ITEMS; i++) {
    const sku = `SKU-${String(i + 1).padStart(5, '0')}`;
    const store = stores[i % stores.length];
    const cat = cats[(i * 3) % cats.length];
    const price = (49 + ((i * 73) % 2400)).toFixed(2);
    const disc = 5 + ((i * 11) % 45);
    const stock = 1 + ((i * 17) % 120);
    const rating = (3.5 + ((i * 7) % 15) * 0.1).toFixed(1);
    parts.push(
      `  <item id="${sku}" meta:store="${store}" meta:category="${cat}" active="${i % 9 === 0 ? 'false' : 'true'}">\n` +
        `    <title xml:lang="pt-BR">Produto #${i + 1} &amp; Oferta Especial &quot;Série ${cat}&quot; &#x20AC;/${store} — Edição Limitada</title>\n` +
        `    <fin:pricing fin:currency="BRL" discount="${disc}" listPrice="${(Number(price) * 1.25).toFixed(2)}">\n` +
        `      <fin:amount tax="included" installment="12x">${price}</fin:amount>\n` +
        `      <fin:coupon code="NERD${10 + (i % 89)}" minOrder="100.00" channel="telegram">Desconto &lt;${disc}%&gt; válido hoje &#169; Nerd Ofertas &amp; Parceiros Oficiais</fin:coupon>\n` +
        `    </fin:pricing>\n` +
        `    <meta:payload format="raw" encoding="utf-8">prefix &amp; <![CDATA[raw <xml-like attr="${sku}" store="${store}"> & payload [idx=${i}, cat=${cat}] -> verified-ok]]> suffix</meta:payload>\n` +
        `    <metrics stock="${stock}" rating="${rating}" verified="yes"><tag name="hot" weight="${i % 5}" /><tag name="promo-${i % 7}" weight="1" /></metrics>\n` +
        `  </item>\n`,
    );
    if (i % 50 === 49) {
      parts.push(`  <!-- checkpoint batch ${(i + 1) / 50} -->\n`);
    }
  }

  parts.push('</catalog>\n');
  const xmlStr = parts.join('');
  return Buffer.from(xmlStr, 'utf8');
}

const blk0 = buildWin1252(61440);
const blk1 = buildShiftJis(61440);
const blk2 = buildGb18030(61440);
const blk3 = buildUtf16Le(61440);
const blk4 = buildXml();

for (const [idx, b] of [blk0, blk1, blk2, blk3, blk4].entries()) {
  if (b.includes(0)) {
    throw new Error(`Block ${idx} contains 0x00 byte!`);
  }
}

const sep = Buffer.from([0x00]);
const full = Buffer.concat([blk0, sep, blk1, sep, blk2, sep, blk3, sep, blk4]);
writeFileSync(OUT_PATH, full);

const sha = createHash('sha256').update(full).digest('hex');
console.log(
  `14-xml-encoding fixture written: ${full.length} bytes ` +
    `(win1252=${blk0.length}, sjis=${blk1.length}, gb18030=${blk2.length}, utf16le=${blk3.length}, xml=${blk4.length}), ` +
    `sha256=${sha}`,
);
