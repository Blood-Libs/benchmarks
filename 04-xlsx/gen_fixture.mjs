#!/usr/bin/env node
// Deterministic fixture generator for 04-xlsx benchmark.
// Produces a real OOXML .xlsx ZIP archive: 3 sheets x 300 rows x 6 columns
// (strings, integers, 1-decimal floats, booleans) with fixed DOS timestamps and deflate level 6.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));

let state = 0x31415927;
function nextU32() {
  state ^= (state << 13) >>> 0;
  state ^= state >>> 17;
  state ^= (state << 5) >>> 0;
  return state >>> 0;
}

// IEEE 802.3 CRC-32 table
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, content } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const rawBuf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const crc = crc32(rawBuf);
    const compBuf = deflateRawSync(rawBuf, { level: 6 });

    // Local file header (30 bytes + name)
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0); // signature
    lfh.writeUInt16LE(20, 4);         // version needed (2.0)
    lfh.writeUInt16LE(0, 6);          // flags
    lfh.writeUInt16LE(8, 8);          // method: deflate
    lfh.writeUInt16LE(0, 10);         // mod time: 00:00:00
    lfh.writeUInt16LE(0x0021, 12);    // mod date: 1980-01-01
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(compBuf.length, 18);
    lfh.writeUInt32LE(rawBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);         // extra len

    localParts.push(lfh, nameBuf, compBuf);

    // Central directory header (46 bytes + name)
    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0); // signature
    cdh.writeUInt16LE(20, 4);         // version made by
    cdh.writeUInt16LE(20, 6);         // version needed
    cdh.writeUInt16LE(0, 8);          // flags
    cdh.writeUInt16LE(8, 10);         // method: deflate
    cdh.writeUInt16LE(0, 12);         // mod time
    cdh.writeUInt16LE(0x0021, 14);    // mod date
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(compBuf.length, 20);
    cdh.writeUInt32LE(rawBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);         // extra len
    cdh.writeUInt16LE(0, 32);         // comment len
    cdh.writeUInt16LE(0, 34);         // disk start
    cdh.writeUInt16LE(0, 36);         // internal attrs
    cdh.writeUInt32LE(0, 38);         // external attrs
    cdh.writeUInt32LE(offset, 42);    // relative offset

    centralParts.push(cdh, nameBuf);
    offset += 30 + nameBuf.length + compBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function xmlEscape(s) {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// Shared string table (deduplicated)
const sstList = [];
const sstMap = new Map();
let sstCount = 0;

function internStr(s) {
  sstCount++;
  let idx = sstMap.get(s);
  if (idx === undefined) {
    idx = sstList.length;
    sstMap.set(s, idx);
    sstList.push(s);
  }
  return idx;
}

const SHEET_NAMES = ['Sales', 'Inventory', 'Metrics'];
const CATEGORIES = ['Hardware', 'Audio & Studio', 'Storage <NVMe>', 'Displays', 'Networking', 'Peripherals'];
const HEADERS = ['ID', 'SKU', 'Category', 'Qty', 'Price', 'Active'];
const COL_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

function buildSheetXml(sheetIdx) {
  const parts = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    '<dimension ref="A1:F300"/>',
    '<sheetData>',
  ];

  // Row 1: header
  const hCells = HEADERS.map((h, c) => `<c r="${COL_LETTERS[c]}1" t="s"><v>${internStr(h)}</v></c>`).join('');
  parts.push(`<row r="1">${hCells}</row>`);

  // Rows 2..300 (299 data rows -> 300 rows total x 6 cols)
  for (let r = 2; r <= 300; r++) {
    const idVal = (sheetIdx + 1) * 10000 + r;
    const sku = `SKU-S${sheetIdx + 1}-${String(r).padStart(4, '0')}`;
    const cat = CATEGORIES[(r + sheetIdx + (nextU32() % 3)) % CATEGORIES.length];
    const qty = 1 + (nextU32() % 450);
    const priceTenths = 55 + (nextU32() % 24000); // exact 1 decimal place
    const priceStr = (priceTenths / 10).toFixed(1);
    const activeBit = (nextU32() % 4 !== 0) ? '1' : '0';

    const skuIdx = internStr(sku);
    const catIdx = internStr(cat);

    parts.push(
      `<row r="${r}">` +
        `<c r="A${r}"><v>${idVal}</v></c>` +
        `<c r="B${r}" t="s"><v>${skuIdx}</v></c>` +
        `<c r="C${r}" t="s"><v>${catIdx}</v></c>` +
        `<c r="D${r}"><v>${qty}</v></c>` +
        `<c r="E${r}"><v>${priceStr}</v></c>` +
        `<c r="F${r}" t="b"><v>${activeBit}</v></c>` +
      `</row>`,
    );
  }

  parts.push('</sheetData></worksheet>');
  return parts.join('');
}

const sheetXmls = SHEET_NAMES.map((_, i) => buildSheetXml(i));

const sharedStringsXml =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sstCount}" uniqueCount="${sstList.length}">` +
  sstList.map((s) => `<si><t>${xmlEscape(s)}</t></si>`).join('') +
  '</sst>';

const contentTypesXml =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
  '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
  '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
  '<Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
  '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
  '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>' +
  '</Types>';

const rootRelsXml =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
  '</Relationships>';

const workbookXml =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
  '<sheets>' +
  SHEET_NAMES.map((name, i) => `<sheet name="${xmlEscape(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') +
  '</sheets></workbook>';

const workbookRelsXml =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
  '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>' +
  '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>' +
  '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
  '<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>' +
  '</Relationships>';

const stylesXml =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  '<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>' +
  '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>' +
  '</styleSheet>';

const zipBuf = buildZip([
  { name: '[Content_Types].xml', content: contentTypesXml },
  { name: '_rels/.rels', content: rootRelsXml },
  { name: 'xl/workbook.xml', content: workbookXml },
  { name: 'xl/_rels/workbook.xml.rels', content: workbookRelsXml },
  { name: 'xl/styles.xml', content: stylesXml },
  { name: 'xl/sharedStrings.xml', content: sharedStringsXml },
  { name: 'xl/worksheets/sheet1.xml', content: sheetXmls[0] },
  { name: 'xl/worksheets/sheet2.xml', content: sheetXmls[1] },
  { name: 'xl/worksheets/sheet3.xml', content: sheetXmls[2] },
]);

const outPath = join(__dirname, 'fixture.bin');
writeFileSync(outPath, zipBuf);
const sha = createHash('sha256').update(zipBuf).digest('hex');
console.log(`04-xlsx fixture.bin: ${zipBuf.length} bytes, sha256=${sha}`);
