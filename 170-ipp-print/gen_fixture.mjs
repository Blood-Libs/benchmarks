#!/usr/bin/env node
// Deterministic fixture generator + independent wire oracle for 170-ipp-print.
// Produces _bench/170-ipp-print/fixture.bin (~220 KiB) containing 120 real IPP 2.0
// messages framed as (len: u32_be, msg_bytes[len]):
//
//   - 30x Print-Job requests (with JobAttributes, nested media-col, multi-valued attrs,
//     NameWithLanguage, and binary PDF/PWG-raster trailing document payloads)
//   - 20x Get-Printer-Attributes requests (multi-valued requested-attributes)
//   - 20x Create-Job requests (OperationAttributes + JobAttributes + media-col)
//   - 10x Get-Jobs requests + 10x Get-Jobs responses (repeated JobAttributes groups, DateTime)
//   - 30x Large Get-Printer-Attributes responses (72 attributes each: multi-valued Keywords,
//     Enums, Integers, Resolutions [dpi & dpcm], RangeOfInteger, RFC 2579 DateTime,
//     nested & multi-valued media-col collections, TextWithLanguage, NameWithLanguage,
//     OctetString, and out-of-band NoValue/Unknown/Unsupported)

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// Deterministic Mulberry32 PRNG (no Math.random, no Date.now).
function makeRng(seed) {
  let state = seed >>> 0;
  return function nextU32() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

function makePayload(rng, len, tagByte) {
  const buf = Buffer.allocUnsafe(len);
  const magic = Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n');
  for (let i = 0; i < len; i++) {
    if (i < magic.length) {
      buf[i] = magic[i];
    } else {
      const r = rng();
      buf[i] = ((r ^ (i * 131) ^ tagByte) & 0xff);
    }
  }
  return buf;
}

// ---------------------------------------------------------------------------
// IPP 2.0 Canonical Wire Builder (RFC 8010 / RFC 8011)
// ---------------------------------------------------------------------------

const DELIM = {
  OperationAttributes: 0x01,
  JobAttributes: 0x02,
  EndOfAttributes: 0x03,
  PrinterAttributes: 0x04,
  UnsupportedAttributes: 0x05,
};

const TAG = {
  Unsupported: 0x10,
  Unknown: 0x12,
  NoValue: 0x13,
  Integer: 0x21,
  Boolean: 0x22,
  Enum: 0x23,
  OctetString: 0x30,
  DateTime: 0x31,
  Resolution: 0x32,
  RangeOfInteger: 0x33,
  BegCollection: 0x34,
  TextWithLanguage: 0x35,
  NameWithLanguage: 0x36,
  EndCollection: 0x37,
  TextWithoutLanguage: 0x41,
  NameWithoutLanguage: 0x42,
  Keyword: 0x44,
  Uri: 0x45,
  UriScheme: 0x46,
  Charset: 0x47,
  NaturalLanguage: 0x48,
  MimeMediaType: 0x49,
  MemberAttrName: 0x4a,
};

class IppBuilder {
  constructor(verMajor, verMinor, opOrStatus, reqId) {
    this.parts = [];
    const hdr = Buffer.alloc(8);
    hdr[0] = verMajor;
    hdr[1] = verMinor;
    hdr.writeUInt16BE(opOrStatus & 0xffff, 2);
    hdr.writeUInt32BE(reqId >>> 0, 4);
    this.parts.push(hdr);
  }

  group(delimTag) {
    this.parts.push(Buffer.from([delimTag]));
  }

  rawEntry(tag, nameStr, valBuf) {
    const nameBuf = nameStr ? Buffer.from(nameStr, 'utf8') : Buffer.alloc(0);
    const rec = Buffer.alloc(1 + 2 + nameBuf.length + 2 + valBuf.length);
    rec[0] = tag;
    rec.writeUInt16BE(nameBuf.length, 1);
    nameBuf.copy(rec, 3);
    rec.writeUInt16BE(valBuf.length, 3 + nameBuf.length);
    valBuf.copy(rec, 5 + nameBuf.length);
    this.parts.push(rec);
  }

  oob(tag, name) {
    this.rawEntry(tag, name, Buffer.alloc(0));
  }

  int(name, val) {
    const b = Buffer.alloc(4);
    b.writeInt32BE(val, 0);
    this.rawEntry(TAG.Integer, name, b);
  }

  bool(name, val) {
    this.rawEntry(TAG.Boolean, name, Buffer.from([val ? 1 : 0]));
  }

  enumVal(name, val) {
    const b = Buffer.alloc(4);
    b.writeInt32BE(val, 0);
    this.rawEntry(TAG.Enum, name, b);
  }

  octetString(name, buf) {
    this.rawEntry(TAG.OctetString, name, buf);
  }

  dateTime(name, dt) {
    const b = Buffer.alloc(11);
    b.writeUInt16BE(dt.year, 0);
    b[2] = dt.month;
    b[3] = dt.day;
    b[4] = dt.hour;
    b[5] = dt.minutes;
    b[6] = dt.seconds;
    b[7] = dt.deci;
    b[8] = dt.tzDir.charCodeAt(0);
    b[9] = dt.tzHours;
    b[10] = dt.tzMinutes;
    this.rawEntry(TAG.DateTime, name, b);
  }

  resolution(name, crossFeed, feed, units) {
    const b = Buffer.alloc(9);
    b.writeInt32BE(crossFeed, 0);
    b.writeInt32BE(feed, 4);
    b[8] = units;
    this.rawEntry(TAG.Resolution, name, b);
  }

  range(name, lower, upper) {
    const b = Buffer.alloc(8);
    b.writeInt32BE(lower, 0);
    b.writeInt32BE(upper, 4);
    this.rawEntry(TAG.RangeOfInteger, name, b);
  }

  langStr(tag, name, lang, str) {
    const lb = Buffer.from(lang, 'utf8');
    const sb = Buffer.from(str, 'utf8');
    const b = Buffer.alloc(4 + lb.length + sb.length);
    b.writeUInt16BE(lb.length, 0);
    lb.copy(b, 2);
    b.writeUInt16BE(sb.length, 2 + lb.length);
    sb.copy(b, 4 + lb.length);
    this.rawEntry(tag, name, b);
  }

  textWithLang(name, lang, text) {
    this.langStr(TAG.TextWithLanguage, name, lang, text);
  }

  nameWithLang(name, lang, val) {
    this.langStr(TAG.NameWithLanguage, name, lang, val);
  }

  str(tag, name, val) {
    this.rawEntry(tag, name, Buffer.from(val, 'utf8'));
  }

  // Emit a collection with members sorted lexicographically by key (exact BTreeMap parity)
  collection(name, membersObj) {
    this.rawEntry(TAG.BegCollection, name, Buffer.alloc(0));
    const keys = Object.keys(membersObj).sort((a, b) =>
      Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'))
    );
    for (const k of keys) {
      this.str(TAG.MemberAttrName, '', k);
      const spec = membersObj[k];
      if (spec.kind === 'int') this.int('', spec.v);
      else if (spec.kind === 'kw') this.str(TAG.Keyword, '', spec.v);
      else if (spec.kind === 'text') this.str(TAG.TextWithoutLanguage, '', spec.v);
      else if (spec.kind === 'col') this.collection('', spec.v);
      else throw new Error(`unsupported collection member kind ${spec.kind}`);
    }
    this.rawEntry(TAG.EndCollection, '', Buffer.alloc(0));
  }

  finish(payload = Buffer.alloc(0)) {
    this.parts.push(Buffer.from([DELIM.EndOfAttributes]));
    if (payload.length > 0) this.parts.push(payload);
    return Buffer.concat(this.parts);
  }
}

function makeMediaCol(xDim, yDim, source, mediaType, margin) {
  return {
    'media-bottom-margin': { kind: 'int', v: margin },
    'media-left-margin': { kind: 'int', v: margin },
    'media-right-margin': { kind: 'int', v: margin },
    'media-size': {
      kind: 'col',
      v: {
        'x-dimension': { kind: 'int', v: xDim },
        'y-dimension': { kind: 'int', v: yDim },
      },
    },
    'media-source': { kind: 'kw', v: source },
    'media-top-margin': { kind: 'int', v: margin },
    'media-type': { kind: 'kw', v: mediaType },
  };
}

// ---------------------------------------------------------------------------
// Message Builders (120 real IPP 2.0 messages)
// ---------------------------------------------------------------------------

const PRINTER_URIS = [
  'ipps://laser-floor2.corp.example:631/ipp/print',
  'ipps://color-mfp-01.corp.example:631/ipp/print',
  'ipp://label-zebra-04.warehouse.example:631/ipp/print',
  'ipps://plotter-a0.design.example:631/ipp/print',
];

const USERS = ['alice', 'bob', 'carol', 'david', 'elena', 'frank'];
const LANGS = ['en-us', 'pt-br', 'de-de', 'fr-fr', 'es-es'];
const MEDIA_ALL = [
  'na_letter_8.5x11in',
  'na_legal_8.5x14in',
  'na_executive_7.25x10.5in',
  'na_number-10_4.125x9.5in',
  'iso_a3_297x420mm',
  'iso_a4_210x297mm',
  'iso_a5_148x210mm',
  'iso_a6_105x148mm',
  'iso_b5_176x250mm',
  'iso_dl_110x220mm',
  'jis_b5_182x257mm',
  'oe_photo-l_3.5x5in',
];

function buildPrintJobReq(idx, rng) {
  const b = new IppBuilder(2, 0, 0x0002, 1000 + idx);
  const uri = PRINTER_URIS[idx % PRINTER_URIS.length];
  const user = USERS[idx % USERS.length];
  const lang = LANGS[idx % LANGS.length];

  b.group(DELIM.OperationAttributes);
  b.str(TAG.Charset, 'attributes-charset', 'utf-8');
  b.str(TAG.NaturalLanguage, 'attributes-natural-language', lang);
  b.str(TAG.Uri, 'printer-uri', uri);
  b.str(TAG.NameWithoutLanguage, 'requesting-user-name', user);
  b.nameWithLang('job-name', lang, `report-${String(idx).padStart(3, '0')}.pdf`);
  b.bool('ipp-attribute-fidelity', (idx & 1) === 0);
  b.str(TAG.MimeMediaType, 'document-format', idx % 3 === 0 ? 'image/pwg-raster' : 'application/pdf');
  b.str(TAG.Keyword, 'compression', idx % 4 === 0 ? 'gzip' : 'none');

  b.group(DELIM.JobAttributes);
  b.int('copies', 1 + (idx % 5));
  b.str(TAG.Keyword, 'sides', idx % 2 === 0 ? 'two-sided-long-edge' : 'one-sided');
  b.enumVal('orientation-requested', 3 + (idx % 4));
  b.enumVal('print-quality', 3 + (idx % 3));
  b.enumVal('finishings', 3);
  b.enumVal('', 20);
  b.range('page-ranges', 1, 4 + (idx % 12));
  b.range('', 20, 25 + (idx % 5));
  b.resolution('printer-resolution', 600, 600, idx % 3 === 0 ? 4 : 3);
  b.collection(
    'media-col',
    makeMediaCol(
      idx % 2 === 0 ? 21590 : 21000,
      idx % 2 === 0 ? 27940 : 29700,
      `tray-${1 + (idx % 3)}`,
      'stationery',
      423,
    ),
  );

  const payloadLen = 384 + (rng() % 384);
  return b.finish(makePayload(rng, payloadLen, (idx * 17) & 0xff));
}

function buildGetPrinterAttrsReq(idx) {
  const b = new IppBuilder(2, 0, 0x000b, 2000 + idx);
  b.group(DELIM.OperationAttributes);
  b.str(TAG.Charset, 'attributes-charset', 'utf-8');
  b.str(TAG.NaturalLanguage, 'attributes-natural-language', 'en-us');
  b.str(TAG.Uri, 'printer-uri', PRINTER_URIS[idx % PRINTER_URIS.length]);
  b.str(TAG.NameWithoutLanguage, 'requesting-user-name', USERS[idx % USERS.length]);
  b.str(TAG.MimeMediaType, 'document-format', 'application/pdf');
  const reqAttrs = [
    'printer-description',
    'job-template',
    'media-col-database',
    'media-col-ready',
    'printer-state',
    'printer-state-reasons',
    'operations-supported',
    'document-format-supported',
    'printer-resolution-supported',
    'copies-supported',
    'finishings-supported',
    'sides-supported',
  ];
  reqAttrs.forEach((a, i) => b.str(TAG.Keyword, i === 0 ? 'requested-attributes' : '', a));
  return b.finish();
}

function buildCreateJobReq(idx) {
  const b = new IppBuilder(2, 0, 0x0005, 3000 + idx);
  const lang = LANGS[idx % LANGS.length];
  b.group(DELIM.OperationAttributes);
  b.str(TAG.Charset, 'attributes-charset', 'utf-8');
  b.str(TAG.NaturalLanguage, 'attributes-natural-language', lang);
  b.str(TAG.Uri, 'printer-uri', PRINTER_URIS[idx % PRINTER_URIS.length]);
  b.str(TAG.NameWithoutLanguage, 'requesting-user-name', USERS[idx % USERS.length]);
  b.nameWithLang('job-name', lang, `batch-job-${idx}`);
  b.bool('ipp-attribute-fidelity', true);

  b.group(DELIM.JobAttributes);
  b.int('copies', 1 + (idx % 4));
  b.int('job-priority', 50 + (idx % 40));
  b.str(TAG.Keyword, 'job-hold-until', idx % 3 === 0 ? 'night' : 'no-hold');
  b.str(TAG.Keyword, 'job-sheets', 'none');
  b.str(TAG.Keyword, 'media', MEDIA_ALL[idx % MEDIA_ALL.length]);
  b.str(TAG.Keyword, 'sides', 'two-sided-long-edge');
  b.enumVal('orientation-requested', 3);
  b.enumVal('print-quality', 4);
  b.collection('media-col', makeMediaCol(21000, 29700, 'auto', 'stationery-coated', 318));
  return b.finish();
}

function buildGetJobsReq(idx) {
  const b = new IppBuilder(2, 0, 0x000a, 4000 + idx);
  b.group(DELIM.OperationAttributes);
  b.str(TAG.Charset, 'attributes-charset', 'utf-8');
  b.str(TAG.NaturalLanguage, 'attributes-natural-language', 'en-us');
  b.str(TAG.Uri, 'printer-uri', PRINTER_URIS[idx % PRINTER_URIS.length]);
  b.str(TAG.NameWithoutLanguage, 'requesting-user-name', USERS[idx % USERS.length]);
  b.int('limit', 25);
  b.str(TAG.Keyword, 'which-jobs', idx % 2 === 0 ? 'not-completed' : 'completed');
  b.bool('my-jobs', false);
  const req = ['job-id', 'job-uri', 'job-name', 'job-state', 'job-state-reasons', 'date-time-at-creation'];
  req.forEach((a, i) => b.str(TAG.Keyword, i === 0 ? 'requested-attributes' : '', a));
  return b.finish();
}

function buildGetJobsResp(idx) {
  const b = new IppBuilder(2, 0, 0x0000, 4500 + idx);
  const uri = PRINTER_URIS[idx % PRINTER_URIS.length];
  b.group(DELIM.OperationAttributes);
  b.str(TAG.Charset, 'attributes-charset', 'utf-8');
  b.str(TAG.NaturalLanguage, 'attributes-natural-language', 'en-us');
  b.textWithLang('status-message', 'en-us', 'successful-ok');

  const jobCount = 4 + (idx % 3);
  for (let j = 0; j < jobCount; j++) {
    const jid = 500 + idx * 10 + j;
    b.group(DELIM.JobAttributes);
    b.int('job-id', jid);
    b.str(TAG.Uri, 'job-uri', `${uri}/jobs/${jid}`);
    b.str(TAG.Uri, 'job-printer-uri', uri);
    b.nameWithLang('job-name', 'en-us', `invoice-${jid}.pdf`);
    b.str(TAG.NameWithoutLanguage, 'job-originating-user-name', USERS[(idx + j) % USERS.length]);
    b.enumVal('job-state', 3 + ((idx + j) % 7));
    b.str(TAG.Keyword, 'job-state-reasons', j % 2 === 0 ? 'job-completed-successfully' : 'job-printing');
    b.str(TAG.Keyword, '', 'none');
    b.int('job-impressions', 12 + j * 3);
    b.int('job-impressions-completed', 10 + j * 3);
    b.int('job-k-octets', 256 + j * 64);
    b.dateTime('date-time-at-creation', {
      year: 2026, month: 12, day: 1 + ((idx + j) % 28),
      hour: (8 + j) % 24, minutes: (idx * 5 + j * 7) % 60, seconds: 15, deci: 0,
      tzDir: '-', tzHours: 3, tzMinutes: 0,
    });
    b.dateTime('date-time-at-processing', {
      year: 2026, month: 12, day: 1 + ((idx + j) % 28),
      hour: (8 + j) % 24, minutes: (idx * 5 + j * 7) % 60, seconds: 18, deci: 4,
      tzDir: '-', tzHours: 3, tzMinutes: 0,
    });
    b.dateTime('date-time-at-completed', {
      year: 2026, month: 12, day: 1 + ((idx + j) % 28),
      hour: (8 + j) % 24, minutes: (idx * 5 + j * 7) % 60, seconds: 42, deci: 9,
      tzDir: '+', tzHours: 0, tzMinutes: 0,
    });
  }
  return b.finish();
}

function buildLargeGetPrinterAttrsResp(idx, rng) {
  const hasUnsupported = idx % 5 === 0;
  const status = hasUnsupported ? 0x0001 : 0x0000;
  const b = new IppBuilder(2, 0, status, 5000 + idx);
  const uri = PRINTER_URIS[idx % PRINTER_URIS.length];
  const lang = LANGS[idx % LANGS.length];

  // OperationAttributes (4 attributes)
  b.group(DELIM.OperationAttributes);
  b.str(TAG.Charset, 'attributes-charset', 'utf-8');
  b.str(TAG.NaturalLanguage, 'attributes-natural-language', lang);
  b.textWithLang(
    'status-message',
    lang,
    hasUnsupported ? 'successful-ok-ignored-or-substituted-attributes' : 'successful-ok',
  );
  b.str(TAG.TextWithoutLanguage, 'detailed-status-message', `Printer ${idx} ready for IPP 2.0 jobs`);

  if (hasUnsupported) {
    b.group(DELIM.UnsupportedAttributes);
    b.oob(TAG.Unsupported, 'vendor-custom-staple-mode');
  }

  // PrinterAttributes (72 real RFC 8011 / IPP Everywhere attributes)
  b.group(DELIM.PrinterAttributes);
  b.str(TAG.Uri, 'printer-uri-supported', uri);
  b.str(TAG.Uri, '', uri.replace('ipps://', 'ipp://'));
  b.str(TAG.Keyword, 'uri-security-supported', 'tls');
  b.str(TAG.Keyword, '', 'none');
  b.str(TAG.Keyword, 'uri-authentication-supported', 'requesting-user-name');
  b.str(TAG.Keyword, '', 'basic');
  b.str(TAG.NameWithoutLanguage, 'printer-name', `enterprise-mfp-${String(idx).padStart(2, '0')}`);
  b.textWithLang('printer-location', lang, `Building ${1 + (idx % 4)}, Floor ${2 + (idx % 6)}, Print Room`);
  b.textWithLang('printer-info', lang, `High-Speed Duplex Color Laser MFP #${idx}`);
  b.str(TAG.Uri, 'printer-more-info', `https://printer-${idx}.corp.example/status`);
  b.str(TAG.Uri, 'printer-driver-installer', `https://printer-${idx}.corp.example/drivers`);
  b.str(TAG.TextWithoutLanguage, 'printer-make-and-model', 'Acme LaserPro 6500dn IPP Everywhere');
  b.str(TAG.Uri, 'printer-more-info-manufacturer', 'https://acme-print.example/laserpro-6500dn');
  b.enumVal('printer-state', 3 + (idx % 3));
  b.str(TAG.Keyword, 'printer-state-reasons', idx % 4 === 0 ? 'toner-low-report' : 'none');
  b.str(TAG.Keyword, '', 'media-needed-report');
  b.textWithLang('printer-state-message', lang, 'Ready to accept IPP Everywhere jobs');
  ['1.0', '1.1', '2.0', '2.1', '2.2'].forEach((v, i) =>
    b.str(TAG.Keyword, i === 0 ? 'ipp-versions-supported' : '', v)
  );
  const ops = [
    0x0002, 0x0003, 0x0004, 0x0005, 0x0006, 0x0007, 0x0008, 0x0009, 0x000a,
    0x000b, 0x000c, 0x000d, 0x000e, 0x0010, 0x0011, 0x0012, 0x0038, 0x003c,
  ];
  ops.forEach((op, i) => b.enumVal(i === 0 ? 'operations-supported' : '', op));
  b.bool('multiple-document-jobs-supported', true);
  b.str(TAG.Charset, 'charset-configured', 'utf-8');
  ['utf-8', 'us-ascii', 'iso-8859-1'].forEach((cs, i) =>
    b.str(TAG.Charset, i === 0 ? 'charset-supported' : '', cs)
  );
  b.str(TAG.NaturalLanguage, 'natural-language-configured', lang);
  ['en-us', 'pt-br', 'de-de', 'fr-fr', 'es-es'].forEach((l, i) =>
    b.str(TAG.NaturalLanguage, i === 0 ? 'generated-natural-language-supported' : '', l)
  );
  b.str(TAG.MimeMediaType, 'document-format-default', 'application/pdf');
  [
    'application/pdf',
    'image/pwg-raster',
    'image/urf',
    'image/jpeg',
    'image/png',
    'application/postscript',
    'application/octet-stream',
  ].forEach((m, i) => b.str(TAG.MimeMediaType, i === 0 ? 'document-format-supported' : '', m));
  b.bool('printer-is-accepting-jobs', true);
  b.int('queued-job-count', idx % 9);
  b.str(TAG.TextWithoutLanguage, 'printer-message-from-operator', 'Scheduled maintenance Sunday 02:00 UTC');
  b.bool('color-supported', (idx % 3) !== 2);
  ['ipp', 'ipps', 'http', 'https'].forEach((s, i) =>
    b.str(TAG.UriScheme, i === 0 ? 'reference-uri-schemes-supported' : '', s)
  );
  b.str(TAG.Keyword, 'pdl-override-supported', 'attempted');
  b.int('printer-up-time', 86400 + idx * 3600);
  b.dateTime('printer-current-time', {
    year: 2026, month: 12, day: 1 + (idx % 31),
    hour: idx % 24, minutes: (idx * 11) % 60, seconds: (idx * 7) % 60, deci: idx % 10,
    tzDir: idx % 2 === 0 ? '+' : '-', tzHours: idx % 6, tzMinutes: (idx % 2) * 30,
  });
  b.int('multiple-operation-time-out', 120);
  ['none', 'gzip', 'deflate'].forEach((c, i) =>
    b.str(TAG.Keyword, i === 0 ? 'compression-supported' : '', c)
  );
  b.range('job-k-octets-supported', 0, 1048576);
  b.range('job-impressions-supported', 1, 9999);
  b.range('job-media-sheets-supported', 1, 5000);
  b.int('pages-per-minute', 45 + (idx % 20));
  b.int('pages-per-minute-color', 35 + (idx % 15));
  b.int('copies-default', 1);
  b.range('copies-supported', 1, 999);
  b.enumVal('finishings-default', 3);
  [3, 4, 5, 6, 7, 8, 20, 21, 28, 70].forEach((f, i) =>
    b.enumVal(i === 0 ? 'finishings-supported' : '', f)
  );
  b.str(TAG.Keyword, 'job-hold-until-default', 'no-hold');
  ['no-hold', 'indefinite', 'day-time', 'evening', 'night'].forEach((h, i) =>
    b.str(TAG.Keyword, i === 0 ? 'job-hold-until-supported' : '', h)
  );
  b.int('job-priority-default', 50);
  b.int('job-priority-supported', 100);
  b.str(TAG.Keyword, 'job-sheets-default', 'none');
  ['none', 'standard', 'confidential'].forEach((s, i) =>
    b.str(TAG.Keyword, i === 0 ? 'job-sheets-supported' : '', s)
  );
  b.str(TAG.Keyword, 'media-default', 'na_letter_8.5x11in');
  ['na_letter_8.5x11in', 'iso_a4_210x297mm', 'na_legal_8.5x14in', 'iso_a3_297x420mm'].forEach((m, i) =>
    b.str(TAG.Keyword, i === 0 ? 'media-ready' : '', m)
  );
  MEDIA_ALL.forEach((m, i) => b.str(TAG.Keyword, i === 0 ? 'media-supported' : '', m));

  // Nested collection media-col-default (sorted keys)
  b.collection('media-col-default', makeMediaCol(21590, 27940, 'tray-1', 'stationery', 423));
  // Multi-valued nested collection media-col-ready (2 collections, sorted keys)
  b.collection('media-col-ready', makeMediaCol(21590, 27940, 'tray-1', 'stationery', 423));
  b.collection('', makeMediaCol(21000, 29700, 'tray-2', 'stationery-recycled', 423));
  [
    'media-bottom-margin',
    'media-left-margin',
    'media-right-margin',
    'media-size',
    'media-source',
    'media-top-margin',
    'media-type',
    'media-weight-metric',
  ].forEach((k, i) => b.str(TAG.Keyword, i === 0 ? 'media-col-supported' : '', k));

  b.str(TAG.Keyword, 'multiple-document-handling-default', 'separate-documents-uncollated-copies');
  [
    'single-document',
    'separate-documents-uncollated-copies',
    'separate-documents-collated-copies',
    'single-document-new-sheet',
  ].forEach((k, i) => b.str(TAG.Keyword, i === 0 ? 'multiple-document-handling-supported' : '', k));
  b.int('number-up-default', 1);
  [1, 2, 4, 6, 9, 16].forEach((n, i) => b.int(i === 0 ? 'number-up-supported' : '', n));
  b.enumVal('orientation-requested-default', 3);
  [3, 4, 5, 6].forEach((o, i) => b.enumVal(i === 0 ? 'orientation-requested-supported' : '', o));
  b.bool('page-ranges-supported', true);
  b.enumVal('print-quality-default', 4);
  [3, 4, 5].forEach((q, i) => b.enumVal(i === 0 ? 'print-quality-supported' : '', q));
  b.resolution('printer-resolution-default', 600, 600, 3);
  b.resolution('printer-resolution-supported', 300, 300, 3);
  b.resolution('', 600, 600, 3);
  b.resolution('', 1200, 1200, 3);
  b.resolution('', 236, 236, 4);
  b.str(TAG.Keyword, 'sides-default', 'two-sided-long-edge');
  ['one-sided', 'two-sided-long-edge', 'two-sided-short-edge'].forEach((s, i) =>
    b.str(TAG.Keyword, i === 0 ? 'sides-supported' : '', s)
  );
  b.str(TAG.Uri, 'printer-uuid', `urn:uuid:17000000-0000-4000-8000-${String(idx).padStart(12, '0')}`);
  b.str(TAG.TextWithoutLanguage, 'printer-device-id', 'MFG:Acme;MDL:LaserPro 6500dn;CMD:PDF,PWG,URF,PCLXL;');
  b.nameWithLang('printer-dns-sd-name', lang, `Acme LaserPro #${idx}`);
  b.str(TAG.Uri, 'printer-icons', `https://printer-${idx}.corp.example/icon-128.png`);
  b.str(TAG.Uri, '', `https://printer-${idx}.corp.example/icon-512.png`);
  b.octetString('printer-x509-thumbprint', makePayload(rng, 32, (idx * 23) & 0xff));
  b.oob(idx % 2 === 0 ? TAG.NoValue : TAG.Unknown, 'printer-alert-description');

  return b.finish();
}

function generateAll() {
  const rng = makeRng(0x170b100d);
  const messages = [];
  const counts = {
    printJobReq: 0,
    getPrinterAttrsReq: 0,
    createJobReq: 0,
    getJobsReq: 0,
    getJobsResp: 0,
    getPrinterAttrsResp: 0,
  };

  for (let i = 0; i < 30; i++) {
    messages.push(buildPrintJobReq(i, rng));
    counts.printJobReq++;
  }
  for (let i = 0; i < 20; i++) {
    messages.push(buildGetPrinterAttrsReq(i));
    counts.getPrinterAttrsReq++;
  }
  for (let i = 0; i < 20; i++) {
    messages.push(buildCreateJobReq(i));
    counts.createJobReq++;
  }
  for (let i = 0; i < 10; i++) {
    messages.push(buildGetJobsReq(i));
    counts.getJobsReq++;
  }
  for (let i = 0; i < 10; i++) {
    messages.push(buildGetJobsResp(i));
    counts.getJobsResp++;
  }
  for (let i = 0; i < 30; i++) {
    messages.push(buildLargeGetPrinterAttrsResp(i, rng));
    counts.getPrinterAttrsResp++;
  }

  // Frame as (len: u32_be, bytes[len])
  const framed = [];
  for (const msg of messages) {
    const hdr = Buffer.alloc(4);
    hdr.writeUInt32BE(msg.length, 0);
    framed.push(hdr, msg);
  }
  return { messages, counts, stream: Buffer.concat(framed) };
}

// ---------------------------------------------------------------------------
// Independent JS Wire Oracle (FNV-1a 64-bit, exact bit-for-bit parity w/ Blood & Rust)
// ---------------------------------------------------------------------------

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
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

function oracleIppMessage(h, buf) {
  if (buf.length < 9) throw new Error('oracle: short IPP message');
  const major = buf[0];
  const minor = buf[1];
  const opStatus = buf.readUInt16BE(2);
  const reqId = buf.readUInt32BE(4);

  h = mix(h, major);
  h = mix(h, minor);
  h = mix(h, opStatus);
  h = mix(h, reqId);

  let pos = 8;
  let groupCount = 0;
  let depth = 0;
  let foundEnd = false;

  while (pos < buf.length) {
    const tag = buf[pos++];
    if (tag >= 0x01 && tag <= 0x0a) {
      if (depth !== 0) throw new Error('oracle: unclosed collection');
      if (tag === 0x03) {
        foundEnd = true;
        break;
      }
      h = mix(h, 0xff01);
      h = mix(h, tag);
      groupCount++;
      continue;
    }

    const nameLen = buf.readUInt16BE(pos);
    pos += 2;
    const name = buf.subarray(pos, pos + nameLen);
    pos += nameLen;
    const valLen = buf.readUInt16BE(pos);
    pos += 2;
    const val = buf.subarray(pos, pos + valLen);
    pos += valLen;

    if (depth === 0 && nameLen > 0) {
      h = mix(h, 0xff02);
      h = mix(h, nameLen);
      h = foldBytes(h, name);
    }

    if (tag === 0x10 || tag === 0x11 || tag === 0x12 || tag === 0x13 || tag === 0x15 || tag === 0x16 || tag === 0x17) {
      h = mix(h, tag);
      h = mix(h, valLen);
      h = foldBytes(h, val);
    } else if (tag === 0x21 || tag === 0x23) {
      h = mix(h, tag);
      h = mix(h, val.readUInt32BE(0));
    } else if (tag === 0x22) {
      h = mix(h, tag);
      h = mix(h, val[0] !== 0 ? 1 : 0);
    } else if (tag === 0x30) {
      h = mix(h, tag);
      h = mix(h, valLen);
      h = foldBytes(h, val);
    } else if (tag === 0x31) {
      h = mix(h, tag);
      h = mix(h, val.readUInt16BE(0));
      for (let i = 2; i < 11; i++) h = mix(h, val[i]);
    } else if (tag === 0x32) {
      h = mix(h, tag);
      h = mix(h, val.readUInt32BE(0));
      h = mix(h, val.readUInt32BE(4));
      h = mix(h, val[8]);
    } else if (tag === 0x33) {
      h = mix(h, tag);
      h = mix(h, val.readUInt32BE(0));
      h = mix(h, val.readUInt32BE(4));
    } else if (tag === 0x34) {
      h = mix(h, 0x34);
      depth++;
    } else if (tag === 0x37) {
      h = mix(h, 0x37);
      depth--;
    } else if (tag === 0x35 || tag === 0x36) {
      const lLen = val.readUInt16BE(0);
      const lSlice = val.subarray(2, 2 + lLen);
      const tLen = val.readUInt16BE(2 + lLen);
      const tSlice = val.subarray(4 + lLen, 4 + lLen + tLen);
      h = mix(h, tag);
      h = mix(h, lLen);
      h = foldBytes(h, lSlice);
      h = mix(h, tLen);
      h = foldBytes(h, tSlice);
    } else if (
      tag === 0x41 || tag === 0x42 || tag === 0x44 || tag === 0x45 ||
      tag === 0x46 || tag === 0x47 || tag === 0x48 || tag === 0x49 || tag === 0x4a
    ) {
      h = mix(h, tag);
      h = mix(h, valLen);
      h = foldBytes(h, val);
    } else {
      throw new Error(`oracle: unknown tag 0x${tag.toString(16)}`);
    }
  }

  if (!foundEnd) throw new Error('oracle: missing EndOfAttributes');
  const payload = buf.subarray(pos);
  h = mix(h, 0xff03);
  h = mix(h, groupCount);
  h = mix(h, payload.length);
  h = foldBytes(h, payload);
  return h;
}

function oracleOneCall(stream) {
  let h = FNV_OFFSET;
  let pos = 0;
  let count = 0;
  while (pos < stream.length) {
    const len = stream.readUInt32BE(pos);
    pos += 4;
    const msg = stream.subarray(pos, pos + len);
    pos += len;
    h = mix(h, len);
    h = oracleIppMessage(h, msg);
    count++;
  }
  h = mix(h, count);
  return h === REJECTED ? (h ^ 1n) : h;
}

const { messages, counts, stream } = generateAll();
writeFileSync(OUT_PATH, stream);

const sha256 = createHash('sha256').update(stream).digest('hex');
const checksum = oracleOneCall(stream);
console.log(JSON.stringify({
  outPath: OUT_PATH,
  messageCount: messages.length,
  counts,
  bytes: stream.length,
  kib: Number((stream.length / 1024).toFixed(2)),
  sha256,
  checksumHex: `0x${checksum.toString(16).padStart(16, '0')}`,
  checksumDec: checksum.toString(10),
}, null, 2));
