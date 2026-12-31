#!/usr/bin/env node
// Deterministic EVTX benchmark fixture generator + independent wire oracle for 179-win-evtx.
//
// Produces `fixture.bin` = exactly 200,704 bytes:
//   - 4,096 B  EVTX File Header ("ElfFile\0", valid IEEE CRC-32 over bytes 0..120)
//   - 3 x 65,536 B EVTX Chunks ("ElfChnk\0", valid header & records IEEE CRC-32s,
//     populated 64-bucket common string table & 32-bucket template table)
//   - 240 realistic Windows Security/System event records (80 per chunk, IDs 1..=240)
//     cycling EventID 4624, 4625, 4688, and 7045 with shared TemplateInstances per chunk
//     and String, UInt8, UInt16, UInt32, UInt64, HexInt32, HexInt64, Guid, FileTime, Sid,
//     and OptionalSubstitution (Null vs populated) substitutions.
//
// Usage: node gen_fixture.mjs [output_path]

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = process.argv[2] || join(__dirname, 'fixture.bin');

const EVTX_FILE_HEADER_SIZE = 4096;
const EVTX_CHUNK_SIZE = 65536;
const EVTX_CHUNK_HEADER_SIZE = 512;
const NUM_CHUNKS = 3;
const RECORDS_PER_CHUNK = 80;
const TOTAL_RECORDS = NUM_CHUNKS * RECORDS_PER_CHUNK; // 240

// BinXml token constants (MS-EVEN6 §2.2.3.1)
const TOK_EOF = 0x00;
const TOK_OPEN_START = 0x01;
const TOK_OPEN_START_ATTR = 0x41;
const TOK_CLOSE_START = 0x02;
const TOK_CLOSE_EMPTY = 0x03;
const TOK_END_ELEMENT = 0x04;
const TOK_VALUE = 0x05;
const TOK_ATTR = 0x06;
const TOK_ATTR_MORE = 0x46;
const TOK_TEMPLATE_INSTANCE = 0x0c;
const TOK_NORMAL_SUBST = 0x0d;
const TOK_OPT_SUBST = 0x0e;
const TOK_FRAGMENT_HEADER = 0x0f;

// BinXml value types (MS-EVEN6 §2.2.4.1)
const VAL_NULL = 0x00;
const VAL_STRING = 0x01;
const VAL_UINT8 = 0x04;
const VAL_UINT16 = 0x06;
const VAL_UINT32 = 0x08;
const VAL_UINT64 = 0x0a;
const VAL_GUID = 0x0f;
const VAL_FILETIME = 0x11;
const VAL_SID = 0x13;
const VAL_HEX_INT32 = 0x14;
const VAL_HEX_INT64 = 0x15;

// FNV-1a 64-bit constants (exact parity with Blood & Rust)
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

// ---------------------------------------------------------------------------
// Deterministic PRNG (SplitMix64)
// ---------------------------------------------------------------------------

class Rng {
  constructor(seed) {
    this.state = BigInt(seed) & MASK64;
  }
  nextU64() {
    this.state = (this.state + 0x9e3779b97f4a7c15n) & MASK64;
    let z = this.state;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
    return (z ^ (z >> 31n)) & MASK64;
  }
  nextU32() {
    return Number(this.nextU64() & 0xffffffffn) >>> 0;
  }
  pick(arr) {
    return arr[this.nextU32() % arr.length];
  }
}

// ---------------------------------------------------------------------------
// IEEE CRC-32 (polynomial 0xEDB88320) & Windows 65599 Name Hash
// ---------------------------------------------------------------------------

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i >>> 0;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) >>> 0 : (c >>> 1);
  }
  CRC_TABLE[i] = c;
}

function crc32Update(crc, buf, start = 0, end = buf.length) {
  let c = crc >>> 0;
  for (let i = start; i < end; i++) {
    c = (CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)) >>> 0;
  }
  return c;
}

function crc32Ieee(buf, start = 0, end = buf.length) {
  return (crc32Update(0xffffffff, buf, start, end) ^ 0xffffffff) >>> 0;
}

function win65599Hash(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = (Math.imul(h, 65599) + str.charCodeAt(i)) >>> 0;
  }
  return h & 0xffff;
}

// ---------------------------------------------------------------------------
// Encoding Helpers (UTF-16LE, GUID, SID, FILETIME)
// ---------------------------------------------------------------------------

function encodeUtf16Le(str) {
  const b = Buffer.allocUnsafe(str.length * 2);
  for (let i = 0; i < str.length; i++) {
    b.writeUInt16LE(str.charCodeAt(i), i * 2);
  }
  return b;
}

function encodeGuid(hex) {
  const clean = hex.replace(/[{}-]/g, '');
  if (clean.length !== 32) throw new Error(`bad guid: ${hex}`);
  const b = Buffer.allocUnsafe(16);
  const d1 = parseInt(clean.slice(0, 8), 16) >>> 0;
  const d2 = parseInt(clean.slice(8, 12), 16) & 0xffff;
  const d3 = parseInt(clean.slice(12, 16), 16) & 0xffff;
  b.writeUInt32LE(d1, 0);
  b.writeUInt16LE(d2, 4);
  b.writeUInt16LE(d3, 6);
  for (let i = 0; i < 8; i++) {
    b[8 + i] = parseInt(clean.slice(16 + i * 2, 18 + i * 2), 16);
  }
  return b;
}

function encodeSid(rev, authority, subAuthorities) {
  const b = Buffer.allocUnsafe(8 + subAuthorities.length * 4);
  b[0] = rev & 0xff;
  b[1] = subAuthorities.length & 0xff;
  let a = BigInt(authority);
  for (let i = 5; i >= 0; i--) {
    b[2 + i] = Number(a & 0xffn);
    a >>= 8n;
  }
  for (let i = 0; i < subAuthorities.length; i++) {
    b.writeUInt32LE(subAuthorities[i] >>> 0, 8 + i * 4);
  }
  return b;
}

function fieldsToFiletime(year, month, day, hour, minute, second, ticks) {
  let y = BigInt(year);
  let m = BigInt(month);
  if (m <= 2n) y -= 1n;
  const era = y / 400n;
  const yoe = y - era * 400n;
  const mp = m > 2n ? m - 3n : m + 9n;
  const doy = (153n * mp + 2n) / 5n + BigInt(day) - 1n;
  const doe = yoe * 365n + yoe / 4n - yoe / 100n + doy;
  const daysSince0000 = era * 146097n + doe;
  const daysSince1601 = daysSince0000 - 584694n;
  const secs = daysSince1601 * 86400n + BigInt(hour) * 3600n + BigInt(minute) * 60n + BigInt(second);
  return secs * 10000000n + BigInt(ticks);
}

// ---------------------------------------------------------------------------
// Template Definitions (4 Windows Security / System Schemas)
// ---------------------------------------------------------------------------

function makeCommonSystemOps(t) {
  // <Event xmlns="http://schemas.microsoft.com/win/2004/08/events/event">
  t.push({ op: 'open', name: 'Event', hasAttrs: true, dep: 0xffff });
  t.push({ op: 'attr', name: 'xmlns', more: false });
  t.push({ op: 'valStr', text: 'http://schemas.microsoft.com/win/2004/08/events/event' });
  t.push({ op: 'closeStart' });

  // <System>
  t.push({ op: 'open', name: 'System', hasAttrs: false, dep: 0xffff });
  t.push({ op: 'closeStart' });

  // <Provider Name="%0" Guid="%1"/>
  t.push({ op: 'open', name: 'Provider', hasAttrs: true, dep: 0xffff });
  t.push({ op: 'attr', name: 'Name', more: true });
  t.push({ op: 'subst', id: 0, ty: VAL_STRING, opt: false });
  t.push({ op: 'attr', name: 'Guid', more: false });
  t.push({ op: 'subst', id: 1, ty: VAL_GUID, opt: false });
  t.push({ op: 'closeEmpty' });

  // <EventID>%2</EventID>
  elemSubst(t, 'EventID', 2, VAL_UINT16);
  // <Version>%3</Version>
  elemSubst(t, 'Version', 3, VAL_UINT8);
  // <Level>%4</Level>
  elemSubst(t, 'Level', 4, VAL_UINT8);
  // <Task>%5</Task>
  elemSubst(t, 'Task', 5, VAL_UINT16);
  // <Opcode>%6</Opcode>
  elemSubst(t, 'Opcode', 6, VAL_UINT8);
  // <Keywords>%7</Keywords>
  elemSubst(t, 'Keywords', 7, VAL_HEX_INT64);

  // <TimeCreated SystemTime="%8"/>
  t.push({ op: 'open', name: 'TimeCreated', hasAttrs: true, dep: 0xffff });
  t.push({ op: 'attr', name: 'SystemTime', more: false });
  t.push({ op: 'subst', id: 8, ty: VAL_FILETIME, opt: false });
  t.push({ op: 'closeEmpty' });

  // <EventRecordID>%9</EventRecordID>
  elemSubst(t, 'EventRecordID', 9, VAL_UINT64);

  // <Correlation ActivityID="%10"/> (optional -> omitted when Null)
  t.push({ op: 'open', name: 'Correlation', hasAttrs: true, dep: 0xffff });
  t.push({ op: 'attr', name: 'ActivityID', more: false });
  t.push({ op: 'subst', id: 10, ty: VAL_GUID, opt: true });
  t.push({ op: 'closeEmpty' });

  // <Execution ProcessID="%11" ThreadID="%12"/>
  t.push({ op: 'open', name: 'Execution', hasAttrs: true, dep: 0xffff });
  t.push({ op: 'attr', name: 'ProcessID', more: true });
  t.push({ op: 'subst', id: 11, ty: VAL_UINT32, opt: false });
  t.push({ op: 'attr', name: 'ThreadID', more: false });
  t.push({ op: 'subst', id: 12, ty: VAL_UINT32, opt: false });
  t.push({ op: 'closeEmpty' });

  // <Channel>%13</Channel>
  elemSubst(t, 'Channel', 13, VAL_STRING);
  // <Computer>%14</Computer>
  elemSubst(t, 'Computer', 14, VAL_STRING);

  // <Security UserID="%15"/> (optional -> omitted when Null)
  t.push({ op: 'open', name: 'Security', hasAttrs: true, dep: 0xffff });
  t.push({ op: 'attr', name: 'UserID', more: false });
  t.push({ op: 'subst', id: 15, ty: VAL_SID, opt: true });
  t.push({ op: 'closeEmpty' });

  t.push({ op: 'endElem' }); // </System>
}

function elemSubst(t, name, id, ty) {
  t.push({ op: 'open', name, hasAttrs: false, dep: 0xffff });
  t.push({ op: 'closeStart' });
  t.push({ op: 'subst', id, ty, opt: false });
  t.push({ op: 'endElem' });
}

function dataNamedSubst(t, dataName, id, ty) {
  t.push({ op: 'open', name: 'Data', hasAttrs: true, dep: 0xffff });
  t.push({ op: 'attr', name: 'Name', more: false });
  t.push({ op: 'valStr', text: dataName });
  t.push({ op: 'closeStart' });
  t.push({ op: 'subst', id, ty, opt: false });
  t.push({ op: 'endElem' });
}

function buildTemplate(guidHex, dataFields) {
  const ops = [];
  makeCommonSystemOps(ops);
  ops.push({ op: 'open', name: 'EventData', hasAttrs: false, dep: 0xffff });
  ops.push({ op: 'closeStart' });
  for (let i = 0; i < dataFields.length; i++) {
    const [fieldName, valType] = dataFields[i];
    dataNamedSubst(ops, fieldName, 16 + i, valType);
  }
  ops.push({ op: 'endElem' }); // </EventData>
  ops.push({ op: 'endElem' }); // </Event>
  const guidBytes = encodeGuid(guidHex);
  const templateId = guidBytes.readUInt32LE(0);
  return { guidHex, guidBytes, templateId, ops };
}

const TEMPLATES = [
  // 0: EventID 4624 — An account was successfully logged on
  buildTemplate('a718a910-4624-4a01-81a0-100000004624', [
    ['SubjectUserSid', VAL_SID],
    ['SubjectUserName', VAL_STRING],
    ['TargetUserSid', VAL_SID],
    ['TargetUserName', VAL_STRING],
    ['TargetDomainName', VAL_STRING],
    ['LogonType', VAL_UINT32],
    ['LogonGuid', VAL_GUID],
    ['IpAddress', VAL_STRING],
    ['IpPort', VAL_STRING],
    ['ElevatedToken', VAL_HEX_INT32],
  ]),
  // 1: EventID 4625 — An account failed to log on
  buildTemplate('b829b021-4625-4b02-92b1-200000004625', [
    ['TargetUserName', VAL_STRING],
    ['TargetDomainName', VAL_STRING],
    ['Status', VAL_HEX_INT32],
    ['FailureReason', VAL_STRING],
    ['SubStatus', VAL_HEX_INT32],
    ['LogonType', VAL_UINT32],
    ['WorkstationName', VAL_STRING],
    ['IpAddress', VAL_STRING],
    ['IpPort', VAL_UINT32],
  ]),
  // 2: EventID 4688 — A new process has been created
  buildTemplate('c93ac132-4688-4c03-a3c2-300000004688', [
    ['SubjectUserSid', VAL_SID],
    ['SubjectUserName', VAL_STRING],
    ['NewProcessId', VAL_HEX_INT32],
    ['NewProcessName', VAL_STRING],
    ['TokenElevationType', VAL_STRING],
    ['ProcessId', VAL_HEX_INT32],
    ['CommandLine', VAL_STRING],
    ['ParentProcessName', VAL_STRING],
  ]),
  // 3: EventID 7045 — A service was installed in the system
  buildTemplate('da4bd243-7045-4d04-b4d3-400000007045', [
    ['ServiceName', VAL_STRING],
    ['ImagePath', VAL_STRING],
    ['ServiceType', VAL_STRING],
    ['StartType', VAL_STRING],
    ['AccountName', VAL_STRING],
  ]),
];

// ---------------------------------------------------------------------------
// EVTX Chunk & File Writer
// ---------------------------------------------------------------------------

class ChunkWriter {
  constructor() {
    this.buf = Buffer.alloc(EVTX_CHUNK_SIZE, 0);
    this.pos = EVTX_CHUNK_HEADER_SIZE;
    this.stringBuckets = new Uint32Array(64);
    this.stringMap = new Map(); // name -> offset
    this.templateBuckets = new Uint32Array(32);
    this.templateMap = new Map(); // guidHex -> defOffset
    this.firstRecNum = 0n;
    this.lastRecNum = 0n;
    this.firstRecId = 0n;
    this.lastRecId = 0n;
    this.lastRecOffset = 0;
    this.count = 0;
  }

  writeU8(v) {
    this.buf[this.pos++] = v & 0xff;
  }
  writeU16(v) {
    this.buf.writeUInt16LE(v & 0xffff, this.pos);
    this.pos += 2;
  }
  writeU32(v) {
    this.buf.writeUInt32LE(v >>> 0, this.pos);
    this.pos += 4;
  }
  writeU64(v) {
    this.buf.writeBigUInt64LE(BigInt(v), this.pos);
    this.pos += 8;
  }
  writeBytes(b) {
    b.copy(this.buf, this.pos);
    this.pos += b.length;
  }

  writeNameRef(name) {
    const existing = this.stringMap.get(name);
    if (existing !== undefined) {
      this.writeU32(existing);
      return;
    }
    const nameOffset = this.pos + 4;
    const h = win65599Hash(name);
    const bucket = h & 63;
    const prevHead = this.stringBuckets[bucket];
    this.stringBuckets[bucket] = nameOffset;
    this.stringMap.set(name, nameOffset);

    this.writeU32(nameOffset);
    this.writeU32(prevHead);
    this.writeU16(h);
    this.writeU16(name.length);
    this.writeBytes(encodeUtf16Le(name));
    this.writeU16(0);
  }

  writeTemplateBody(tpl) {
    this.writeBytes(Buffer.from([TOK_FRAGMENT_HEADER, 0x01, 0x01, 0x00]));
    for (const step of tpl.ops) {
      switch (step.op) {
        case 'open': {
          this.writeU8(step.hasAttrs ? TOK_OPEN_START_ATTR : TOK_OPEN_START);
          this.writeU16(step.dep);
          this.writeU32(0); // element data_size (skipped by readers)
          this.writeNameRef(step.name);
          if (step.hasAttrs) {
            this.writeU32(0); // attr_list_size (skipped by readers)
          }
          break;
        }
        case 'attr': {
          this.writeU8(step.more ? TOK_ATTR_MORE : TOK_ATTR);
          this.writeNameRef(step.name);
          break;
        }
        case 'valStr': {
          this.writeU8(TOK_VALUE);
          this.writeU8(VAL_STRING);
          this.writeU16(step.text.length);
          this.writeBytes(encodeUtf16Le(step.text));
          break;
        }
        case 'subst': {
          this.writeU8(step.opt ? TOK_OPT_SUBST : TOK_NORMAL_SUBST);
          this.writeU16(step.id);
          this.writeU8(step.ty);
          break;
        }
        case 'closeStart':
          this.writeU8(TOK_CLOSE_START);
          break;
        case 'closeEmpty':
          this.writeU8(TOK_CLOSE_EMPTY);
          break;
        case 'endElem':
          this.writeU8(TOK_END_ELEMENT);
          break;
        default:
          throw new Error(`unknown template op ${step.op}`);
      }
    }
    this.writeU8(TOK_EOF);
  }

  writeRecord(recNum, recId, filetime, tpl, values) {
    const recStart = this.pos;
    // Record header (24 bytes): magic, size placeholder, event_record_id, filetime
    this.writeBytes(Buffer.from([0x2a, 0x2a, 0x00, 0x00]));
    const sizePatchPos = this.pos;
    this.writeU32(0);
    this.writeU64(recId);
    this.writeU64(filetime);

    // FragmentHeader + TemplateInstance
    this.writeBytes(Buffer.from([TOK_FRAGMENT_HEADER, 0x01, 0x01, 0x00]));
    this.writeU8(TOK_TEMPLATE_INSTANCE);
    this.writeU8(0x01); // unknown
    this.writeU32(tpl.templateId);

    const existingDef = this.templateMap.get(tpl.guidHex);
    if (existingDef !== undefined) {
      this.writeU32(existingDef);
    } else {
      const defOffset = this.pos + 4;
      const bucket = tpl.templateId & 31;
      const prevTpl = this.templateBuckets[bucket];
      this.templateBuckets[bucket] = defOffset;
      this.templateMap.set(tpl.guidHex, defOffset);

      this.writeU32(defOffset);
      // TemplateDefinitionHeader (24 bytes): next_template_offset, guid[16], data_size
      this.writeU32(prevTpl);
      this.writeBytes(tpl.guidBytes);
      const dataSizePos = this.pos;
      this.writeU32(0);
      const bodyStart = this.pos;
      this.writeTemplateBody(tpl);
      const bodySize = this.pos - bodyStart;
      this.buf.writeUInt32LE(bodySize >>> 0, dataSizePos);
    }

    // Substitution descriptors + payloads
    this.writeU32(values.length);
    for (const v of values) {
      this.writeU16(v.bytes.length);
      this.writeU8(v.ty);
      this.writeU8(0);
    }
    for (const v of values) {
      if (v.bytes.length > 0) {
        this.writeBytes(v.bytes);
      }
    }
    this.writeU8(TOK_EOF);

    // Trailing size_copy + patch header size
    const recSize = (this.pos + 4) - recStart;
    this.writeU32(recSize);
    this.buf.writeUInt32LE(recSize >>> 0, sizePatchPos);

    if (this.pos > EVTX_CHUNK_SIZE) {
      throw new Error(`chunk overflow at record ${recId}: pos=${this.pos}`);
    }
    if (this.count === 0) {
      this.firstRecNum = BigInt(recNum);
      this.firstRecId = BigInt(recId);
    }
    this.lastRecNum = BigInt(recNum);
    this.lastRecId = BigInt(recId);
    this.lastRecOffset = recStart;
    this.count += 1;
  }

  finalize() {
    const b = this.buf;
    b.write('ElfChnk\0', 0, 8, 'ascii');
    b.writeBigUInt64LE(this.firstRecNum, 8);
    b.writeBigUInt64LE(this.lastRecNum, 16);
    b.writeBigUInt64LE(this.firstRecId, 24);
    b.writeBigUInt64LE(this.lastRecId, 32);
    b.writeUInt32LE(128, 40); // header_size
    b.writeUInt32LE(this.lastRecOffset >>> 0, 44);
    b.writeUInt32LE(this.pos >>> 0, 48); // free_space_offset
    const eventsCrc = crc32Ieee(b, EVTX_CHUNK_HEADER_SIZE, this.pos);
    b.writeUInt32LE(eventsCrc, 52);
    b.writeUInt32LE(0, 120); // flags

    for (let i = 0; i < 64; i++) {
      b.writeUInt32LE(this.stringBuckets[i], 128 + i * 4);
    }
    for (let i = 0; i < 32; i++) {
      b.writeUInt32LE(this.templateBuckets[i], 384 + i * 4);
    }

    // Chunk header CRC-32 covers 0..120 + 128..512
    let hc = crc32Update(0xffffffff, b, 0, 120);
    hc = crc32Update(hc, b, 128, 512);
    const headerCrc = (hc ^ 0xffffffff) >>> 0;
    b.writeUInt32LE(headerCrc, 124);
    return b;
  }
}

function makeFileHeader(chunkCount, nextRecordId) {
  const b = Buffer.alloc(EVTX_FILE_HEADER_SIZE, 0);
  b.write('ElfFile\0', 0, 8, 'ascii');
  b.writeBigUInt64LE(0n, 8);
  b.writeBigUInt64LE(BigInt(chunkCount - 1), 16);
  b.writeBigUInt64LE(BigInt(nextRecordId), 24);
  b.writeUInt32LE(128, 32);
  b.writeUInt16LE(1, 36); // minor
  b.writeUInt16LE(3, 38); // major
  b.writeUInt16LE(EVTX_FILE_HEADER_SIZE, 40);
  b.writeUInt16LE(chunkCount, 42);
  b.writeUInt32LE(0, 120); // flags
  b.writeUInt32LE(crc32Ieee(b, 0, 120), 124);
  return b;
}

// Substitution value constructors
const vNull = () => ({ ty: VAL_NULL, bytes: Buffer.alloc(0) });
const vStr = (s) => ({ ty: VAL_STRING, bytes: encodeUtf16Le(s) });
const vU8 = (n) => { const b = Buffer.allocUnsafe(1); b[0] = n & 0xff; return { ty: VAL_UINT8, bytes: b }; };
const vU16 = (n) => { const b = Buffer.allocUnsafe(2); b.writeUInt16LE(n & 0xffff, 0); return { ty: VAL_UINT16, bytes: b }; };
const vU32 = (n) => { const b = Buffer.allocUnsafe(4); b.writeUInt32LE(n >>> 0, 0); return { ty: VAL_UINT32, bytes: b }; };
const vU64 = (n) => { const b = Buffer.allocUnsafe(8); b.writeBigUInt64LE(BigInt(n), 0); return { ty: VAL_UINT64, bytes: b }; };
const vHex32 = (n) => { const b = Buffer.allocUnsafe(4); b.writeUInt32LE(n >>> 0, 0); return { ty: VAL_HEX_INT32, bytes: b }; };
const vHex64 = (n) => { const b = Buffer.allocUnsafe(8); b.writeBigUInt64LE(BigInt(n), 0); return { ty: VAL_HEX_INT64, bytes: b }; };
const vGuid = (hex) => ({ ty: VAL_GUID, bytes: encodeGuid(hex) });
const vFt = (ft) => { const b = Buffer.allocUnsafe(8); b.writeBigUInt64LE(BigInt(ft), 0); return { ty: VAL_FILETIME, bytes: b }; };
const vSid = (rev, auth, subs) => ({ ty: VAL_SID, bytes: encodeSid(rev, auth, subs) });

// ---------------------------------------------------------------------------
// Realistic Dataset Pools
// ---------------------------------------------------------------------------

const COMPUTERS = [
  'DC01.corp.local',
  'DC02.corp.local',
  'APP-SRV04.corp.local',
  'SQL-PROD01.corp.local',
  'WKS-FIN-19.corp.local',
  'JUMP-BASTION.corp.local',
];
const USERS = [
  'Administrator',
  'svc_backup&restore',
  'alice.smith',
  'josé.silva',
  'bob<ops>',
  'krbtgt_audit',
  'SYSTEM',
  'sql_agent$',
];
const DOMAINS = ['CORP', 'NT AUTHORITY', 'WORKGROUP', 'CORP-EU'];
const IPS = ['10.20.4.18', '10.20.4.92', '172.16.88.14', '192.168.100.7', '::1', '-'];
const PROC_PATHS = [
  'C:\\Windows\\System32\\cmd.exe',
  'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
  'C:\\Windows\\System32\\svchost.exe',
  'C:\\Program Files\\CorpAgent\\agent.exe',
  'C:\\Windows\\System32\\wbem\\WmiPrvSE.exe',
];
const CMD_LINES = [
  '"C:\\Windows\\System32\\cmd.exe" /c "dir C:\\Logs & type status.txt > NUL"',
  'powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Get-EventLog -LogName Security -Newest 10"',
  'C:\\Windows\\System32\\svchost.exe -k netsvcs -p',
  '"C:\\Program Files\\CorpAgent\\agent.exe" --sync --tag="prod&eu<1>"',
  'C:\\Windows\\System32\\wbem\\WmiPrvSE.exe -secured -Embedding',
];
const SERVICES = [
  ['CorpTelemetrySvc', 'C:\\Program Files\\CorpAgent\\telemetry.exe --run', 'user mode service', 'auto start', 'LocalSystem'],
  ['BackupRelay & Sync', 'C:\\Ops\\backup_relay.exe -c "C:\\Ops\\cfg<prod>.toml"', 'user mode service', 'demand start', 'CORP\\svc_backup'],
  ['AuditForwarder', 'C:\\Program Files\\Audit\\evtx_fwd.exe --dest=siem.corp.local', 'user mode service', 'auto start', 'NT AUTHORITY\\NetworkService'],
  ['KrnFilterDrv', '\\SystemRoot\\System32\\drivers\\krnflt.sys', 'kernel mode driver', 'system start', ''],
];
const FAIL_REASONS = ['%%2313', '%%2307', '%%2308', '%%2310'];
const FAIL_STATUSES = [0xc000006d, 0xc000006a, 0xc0000064, 0xc0000234];
const SUB_STATUSES = [0xc000006a, 0xc0000064, 0x0, 0xc0000072];

const PROV_SECURITY_GUID = '54849625-5478-4994-a5ba-3e3b0328c30d';
const PROV_SCM_GUID = '555908d1-a6d7-4695-8e1e-26931d2012f4';

function randomGuidHex(rng) {
  const p = (n) => n.toString(16).padStart(8, '0');
  const a = p(rng.nextU32());
  const b = p(rng.nextU32());
  const c = p(rng.nextU32());
  const d = p(rng.nextU32());
  return `${a}-${b.slice(0, 4)}-${b.slice(4, 8)}-${c.slice(0, 4)}-${c.slice(4, 8)}${d}`;
}

function generateFixture() {
  const rng = new Rng(0x179e_7700_2026_0001n);
  const baseFt = fieldsToFiletime(2026, 10, 27, 8, 0, 0, 1234567);
  let curFt = baseFt;

  const chunks = [];
  let recId = 1;

  for (let c = 0; c < NUM_CHUNKS; c++) {
    const cw = new ChunkWriter();
    for (let r = 0; r < RECORDS_PER_CHUNK; r++) {
      const kind = (c * RECORDS_PER_CHUNK + r) % 4;
      const tpl = TEMPLATES[kind];
      // Advance timestamp deterministically by 0.25s..45s + sub-second 100ns ticks
      curFt += BigInt(2_500_000 + (rng.nextU32() % 450_000_000));

      const pid = 400 + (rng.nextU32() % 18000);
      const tid = 100 + (rng.nextU32() % 32000);
      const comp = rng.pick(COMPUTERS);
      const hasActivity = (recId % 3) === 0;
      const hasSecuritySid = (recId % 2) === 0;
      const ridTail = 1000 + (rng.nextU32() % 9000);

      const commonSystem = (provName, provGuid, eventId, ver, level, task, opcode, kw, channel) => [
        vStr(provName),
        vGuid(provGuid),
        vU16(eventId),
        vU8(ver),
        vU8(level),
        vU16(task),
        vU8(opcode),
        vHex64(kw),
        vFt(curFt),
        vU64(recId),
        hasActivity ? vGuid(randomGuidHex(rng)) : vNull(),
        vU32(pid),
        vU32(tid),
        vStr(channel),
        vStr(comp),
        hasSecuritySid ? vSid(1, 5, [21, 3776380004, 1005456608, 3524014338, ridTail]) : vNull(),
      ];

      let vals;
      if (kind === 0) {
        // 4624: Logon Success
        const user = rng.pick(USERS);
        const dom = rng.pick(DOMAINS);
        const logonType = rng.pick([2, 3, 5, 7, 10]);
        vals = [
          ...commonSystem('Microsoft-Windows-Security-Auditing', PROV_SECURITY_GUID, 4624, 2, 0, 12544, 0, 0x8020000000000000n, 'Security'),
          vSid(1, 5, [18]),
          vStr('DC01$'),
          vSid(1, 5, [21, 3776380004, 1005456608, 3524014338, 500 + (r % 50)]),
          vStr(user),
          vStr(dom),
          vU32(logonType),
          vGuid(randomGuidHex(rng)),
          vStr(rng.pick(IPS)),
          vStr(String(49152 + (rng.nextU32() % 16000))),
          vHex32(r % 2 === 0 ? 0x0 : 0x1),
        ];
      } else if (kind === 1) {
        // 4625: Logon Failure
        const idx = rng.nextU32() % FAIL_STATUSES.length;
        vals = [
          ...commonSystem('Microsoft-Windows-Security-Auditing', PROV_SECURITY_GUID, 4625, 0, 0, 12544, 0, 0x8010000000000000n, 'Security'),
          vStr(rng.pick(USERS)),
          vStr(rng.pick(DOMAINS)),
          vHex32(FAIL_STATUSES[idx]),
          vStr(FAIL_REASONS[idx]),
          vHex32(SUB_STATUSES[idx]),
          vU32(rng.pick([3, 8, 10])),
          vStr(`WKS-${100 + (r % 90)}`),
          vStr(rng.pick(IPS)),
          vU32(30000 + (rng.nextU32() % 30000)),
        ];
      } else if (kind === 2) {
        // 4688: Process Creation
        const pIdx = rng.nextU32() % PROC_PATHS.length;
        const parentIdx = rng.nextU32() % PROC_PATHS.length;
        vals = [
          ...commonSystem('Microsoft-Windows-Security-Auditing', PROV_SECURITY_GUID, 4688, 2, 0, 13312, 0, 0x8020000000000000n, 'Security'),
          vSid(1, 5, [21, 3776380004, 1005456608, 3524014338, ridTail]),
          vStr(rng.pick(USERS)),
          vHex32(0x400 + (rng.nextU32() % 0x8000)),
          vStr(PROC_PATHS[pIdx]),
          vStr(r % 2 === 0 ? '%%1937' : '%%1938'),
          vHex32(pid),
          vStr(CMD_LINES[pIdx]),
          vStr(PROC_PATHS[parentIdx]),
        ];
      } else {
        // 7045: Service Installed
        const [svcName, imgPath, svcType, startType, acct] = rng.pick(SERVICES);
        vals = [
          ...commonSystem('Service Control Manager', PROV_SCM_GUID, 7045, 0, 4, 0, 0, 0x8080000000000000n, 'System'),
          vStr(`${svcName}#${c}_${r}`),
          vStr(imgPath),
          vStr(svcType),
          vStr(startType),
          vStr(acct),
        ];
      }

      cw.writeRecord(recId, recId, curFt, tpl, vals);
      recId += 1;
    }
    chunks.push(cw.finalize());
  }

  const header = makeFileHeader(NUM_CHUNKS, recId);
  return Buffer.concat([header, ...chunks]);
}

// ---------------------------------------------------------------------------
// Independent JS Wire Oracle (Parses raw fixture.bin -> XML -> FNV-1a 64-bit)
// ---------------------------------------------------------------------------

function mix(h, v) {
  return ((h ^ (BigInt(v) & MASK64)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  let acc = h;
  for (let i = 0; i < buf.length; i++) {
    acc = ((acc ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return acc;
}

function escapeXml(str, inAttr) {
  let out = '';
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    if (ch === 0x26) out += '&amp;';
    else if (ch === 0x3c) out += '&lt;';
    else if (ch === 0x3e) out += '&gt;';
    else if (inAttr && ch === 0x22) out += '&quot;';
    else if (inAttr && ch === 0x27) out += '&apos;';
    else if ((ch < 0x20 && ch !== 9 && ch !== 10 && ch !== 13) || ch === 0xfffe || ch === 0xffff) out += '_';
    else out += str[i];
  }
  return out;
}

function decodeUtf16UntilNul(buf) {
  const n = buf.length & ~1;
  let end = n;
  for (let i = 0; i < n; i += 2) {
    if (buf[i] === 0 && buf[i + 1] === 0) {
      end = i;
      break;
    }
  }
  return buf.subarray(0, end).toString('utf16le');
}

function formatGuidBracedLower(b) {
  const order = [3, 2, 1, 0, 5, 4, 7, 6, 8, 9, 10, 11, 12, 13, 14, 15];
  let out = '{';
  for (let i = 0; i < 16; i++) {
    if (i === 4 || i === 6 || i === 8 || i === 10) out += '-';
    out += b[order[i]].toString(16).padStart(2, '0');
  }
  return out + '}';
}

function formatSid(b) {
  const rev = b[0];
  const cnt = b[1];
  let auth = 0n;
  for (let i = 0; i < 6; i++) auth = (auth << 8n) | BigInt(b[2 + i]);
  let out = `S-${rev}-${auth.toString()}`;
  for (let i = 0; i < cnt; i++) {
    out += `-${b.readUInt32LE(8 + i * 4)}`;
  }
  return out;
}

function filetimeToFields(ft) {
  const TICKS_PER_SEC = 10000000n;
  const TICKS_PER_DAY = 86400n * TICKS_PER_SEC;
  const days = ft / TICKS_PER_DAY;
  const rem = ft % TICKS_PER_DAY;
  const z = days + 584694n;
  const era = z / 146097n;
  const doe = z % 146097n;
  const yoe = (doe - doe / 1460n + doe / 36524n - doe / 146096n) / 365n;
  const doy = doe - (365n * yoe + yoe / 4n - yoe / 100n);
  const mp = (5n * doy + 2n) / 153n;
  const day = Number(doy - (153n * mp + 2n) / 5n + 1n);
  const month = Number(mp < 10n ? mp + 3n : mp - 9n);
  const year = Number(era * 400n + yoe + (month <= 2 ? 1n : 0n));
  const secs = Number(rem / TICKS_PER_SEC);
  const ticks = Number(rem % TICKS_PER_SEC);
  return {
    year: year % 10000,
    month,
    day,
    hour: Math.floor(secs / 3600),
    minute: Math.floor((secs % 3600) / 60),
    second: secs % 60,
    ticks,
  };
}

function formatFiletime(ft) {
  const f = filetimeToFields(ft);
  const p = (v, n) => String(v).padStart(n, '0');
  return `${p(f.year, 4)}-${p(f.month, 2)}-${p(f.day, 2)}T${p(f.hour, 2)}:${p(f.minute, 2)}:${p(f.second, 2)}.${p(f.ticks, 7)}Z`;
}

function formatValue(ty, bytes, inAttr) {
  switch (ty) {
    case VAL_NULL: return '';
    case VAL_STRING: return escapeXml(decodeUtf16UntilNul(bytes), inAttr);
    case VAL_UINT8: return String(bytes[0]);
    case VAL_UINT16: return String(bytes.readUInt16LE(0));
    case VAL_UINT32: return String(bytes.readUInt32LE(0));
    case VAL_UINT64: return bytes.readBigUInt64LE(0).toString();
    case VAL_GUID: return formatGuidBracedLower(bytes);
    case VAL_FILETIME: return formatFiletime(bytes.readBigUInt64LE(0));
    case VAL_SID: return formatSid(bytes);
    case VAL_HEX_INT32: return '0x' + bytes.readUInt32LE(0).toString(16);
    case VAL_HEX_INT64: return '0x' + bytes.readBigUInt64LE(0).toString(16);
    default: throw new Error(`oracle unsupported value type 0x${ty.toString(16)}`);
  }
}

function readChunkName(chunk, offset) {
  const len = chunk.readUInt16LE(offset + 6);
  return chunk.subarray(offset + 8, offset + 8 + len * 2).toString('utf16le');
}

function readNameRefOracle(chunk, posRef) {
  const nameOff = chunk.readUInt32LE(posRef.pos);
  posRef.pos += 4;
  if (posRef.pos === nameOff) {
    const len = chunk.readUInt16LE(nameOff + 6);
    posRef.pos = nameOff + 10 + len * 2;
  }
  return readChunkName(chunk, nameOff);
}

function oracleParseAndHash(buf) {
  if (buf.length < EVTX_FILE_HEADER_SIZE) throw new Error('truncated file');
  if (buf.subarray(0, 8).toString('ascii') !== 'ElfFile\0') throw new Error('bad file magic');
  const storedHdrCrc = buf.readUInt32LE(124);
  if (crc32Ieee(buf, 0, 120) !== storedHdrCrc) throw new Error('bad file header CRC');

  const chunkCount = Math.floor((buf.length - EVTX_FILE_HEADER_SIZE) / EVTX_CHUNK_SIZE);
  let h = FNV_OFFSET;
  let totalRecords = 0;
  let sampleXml0 = '';
  let sampleXml2 = '';

  for (let ci = 0; ci < chunkCount; ci++) {
    const chunk = buf.subarray(EVTX_FILE_HEADER_SIZE + ci * EVTX_CHUNK_SIZE, EVTX_FILE_HEADER_SIZE + (ci + 1) * EVTX_CHUNK_SIZE);
    if (chunk.subarray(0, 8).toString('ascii') !== 'ElfChnk\0') throw new Error(`bad chunk ${ci} magic`);
    const freeOff = chunk.readUInt32LE(48);
    const eventsCrc = chunk.readUInt32LE(52);
    const headerCrc = chunk.readUInt32LE(124);
    let hc = crc32Update(0xffffffff, chunk, 0, 120);
    hc = crc32Update(hc, chunk, 128, 512);
    if (((hc ^ 0xffffffff) >>> 0) !== headerCrc) throw new Error(`bad chunk ${ci} header CRC`);
    if (crc32Ieee(chunk, 512, freeOff) !== eventsCrc) throw new Error(`bad chunk ${ci} records CRC`);

    let rpos = 512;
    while (rpos < freeOff) {
      if (chunk.readUInt32LE(rpos) !== 0x00002a2a) throw new Error(`bad record magic @${rpos}`);
      const rsize = chunk.readUInt32LE(rpos + 4);
      const recId = chunk.readBigUInt64LE(rpos + 8);
      const ft = chunk.readBigUInt64LE(rpos + 16);
      if (chunk.readUInt32LE(rpos + rsize - 4) !== rsize) throw new Error(`record size_copy mismatch @${rpos}`);

      // Parse FragmentHeader + TemplateInstance
      const p = { pos: rpos + 24 };
      if (chunk[p.pos] === TOK_FRAGMENT_HEADER) p.pos += 4;
      if (chunk[p.pos++] !== TOK_TEMPLATE_INSTANCE) throw new Error('expected template instance');
      p.pos += 1; // unknown
      p.pos += 4; // template_id
      const defOff = chunk.readUInt32LE(p.pos);
      p.pos += 4;
      if (p.pos === defOff) {
        const dataSize = chunk.readUInt32LE(defOff + 20);
        p.pos = defOff + 24 + dataSize;
      }
      const numSubs = chunk.readUInt32LE(p.pos);
      p.pos += 4;
      const descs = [];
      for (let i = 0; i < numSubs; i++) {
        descs.push({ sz: chunk.readUInt16LE(p.pos), ty: chunk[p.pos + 2] });
        p.pos += 4;
      }
      const subs = [];
      for (let i = 0; i < numSubs; i++) {
        subs.push({ ty: descs[i].ty, bytes: chunk.subarray(p.pos, p.pos + descs[i].sz) });
        p.pos += descs[i].sz;
      }

      // Walk template definition at defOff and render indented XML
      const tplDataSize = chunk.readUInt32LE(defOff + 20);
      const tp = { pos: defOff + 24 };
      const tplEnd = defOff + 24 + tplDataSize;
      if (chunk[tp.pos] === TOK_FRAGMENT_HEADER) tp.pos += 4;

      const parseElement = () => {
        const tok = chunk[tp.pos++];
        const hasAttrs = (tok & 0x40) !== 0;
        tp.pos += 2; // dep_id
        tp.pos += 4; // data_size
        const name = readNameRefOracle(chunk, tp);
        if (hasAttrs) tp.pos += 4; // attr_list_size
        const attrs = [];
        while (tp.pos < tplEnd) {
          const b = chunk[tp.pos];
          if (b === TOK_ATTR || b === TOK_ATTR_MORE) {
            tp.pos++;
            const aname = readNameRefOracle(chunk, tp);
            let aval = '';
            const vt = chunk[tp.pos];
            if (vt === TOK_VALUE) {
              tp.pos++;
              const ty = chunk[tp.pos++];
              if (ty !== VAL_STRING) throw new Error('expected literal string attr');
              const clen = chunk.readUInt16LE(tp.pos);
              tp.pos += 2;
              aval = escapeXml(chunk.subarray(tp.pos, tp.pos + clen * 2).toString('utf16le'), true);
              tp.pos += clen * 2;
            } else if (vt === TOK_NORMAL_SUBST || vt === TOK_OPT_SUBST) {
              tp.pos++;
              const sid = chunk.readUInt16LE(tp.pos);
              tp.pos += 3; // u16 + u8
              const sv = subs[sid];
              aval = formatValue(sv.ty, sv.bytes, true);
            }
            if (aval.length > 0) attrs.push([aname, aval]);
          } else {
            break;
          }
        }
        const closeTok = chunk[tp.pos++];
        if (closeTok === TOK_CLOSE_EMPTY) {
          return { name, attrs, selfClosing: true, children: [] };
        }
        if (closeTok !== TOK_CLOSE_START) throw new Error(`unexpected close token 0x${closeTok.toString(16)}`);
        const children = [];
        while (tp.pos < tplEnd) {
          const b = chunk[tp.pos];
          if (b === TOK_END_ELEMENT) {
            tp.pos++;
            break;
          } else if (b === TOK_OPEN_START || b === TOK_OPEN_START_ATTR) {
            children.push({ kind: 'elem', node: parseElement() });
          } else if (b === TOK_NORMAL_SUBST || b === TOK_OPT_SUBST) {
            tp.pos++;
            const sid = chunk.readUInt16LE(tp.pos);
            tp.pos += 3;
            const sv = subs[sid];
            const txt = formatValue(sv.ty, sv.bytes, false);
            if (txt.length > 0) children.push({ kind: 'text', text: txt });
          } else {
            throw new Error(`unexpected child token 0x${b.toString(16)}`);
          }
        }
        return { name, attrs, selfClosing: false, children };
      };

      const root = parseElement();
      const renderNode = (node, indent) => {
        const pad = ' '.repeat(indent);
        let s = `${pad}<${node.name}`;
        for (const [k, v] of node.attrs) s += ` ${k}="${v}"`;
        if (node.selfClosing) {
          return s + '/>\n';
        }
        const hasElemChild = node.children.some((ch) => ch.kind === 'elem');
        if (!hasElemChild) {
          s += '>';
          for (const ch of node.children) s += ch.text;
          return `${s}</${node.name}>\n`;
        }
        s += '>\n';
        for (const ch of node.children) {
          s += renderNode(ch.node, indent + 2);
        }
        return `${s}${pad}</${node.name}>\n`;
      };

      const xmlStr = '<?xml version="1.0" encoding="utf-8"?>\n' + renderNode(root, 0);
      if (totalRecords === 0) sampleXml0 = xmlStr;
      if (totalRecords === 2) sampleXml2 = xmlStr;
      const xmlBytes = Buffer.from(xmlStr, 'utf8');

      // Exact parity folding with Blood win_evtx & Rust evtx 0.18.0:
      //   unix_secs = (ft / 10_000_000) - 11_644_473_600
      //   subsec_nanos = (ft % 10_000_000) * 100
      const unixSecs = (ft / 10000000n) - 11644473600n;
      const subsecNanos = (ft % 10000000n) * 100n;
      h = mix(h, recId);
      h = mix(h, unixSecs);
      h = mix(h, subsecNanos);
      h = mix(h, xmlBytes.length);
      h = foldBytes(h, xmlBytes);

      totalRecords += 1;
      rpos += rsize;
    }
  }

  if (totalRecords === 0) return { checksum: REJECTED, totalRecords: 0, sampleXml0, sampleXml2 };
  h = mix(h, totalRecords);
  if (h === REJECTED) h ^= 1n;
  return { checksum: h, totalRecords, sampleXml0, sampleXml2 };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const fixture = generateFixture();
writeFileSync(OUT_PATH, fixture);
const sha256 = createHash('sha256').update(fixture).digest('hex');
const oracle = oracleParseAndHash(fixture);

console.log(`fixture_path: ${OUT_PATH}`);
console.log(`bytes:        ${fixture.length} (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`chunks:       ${NUM_CHUNKS}`);
console.log(`records:      ${oracle.totalRecords}`);
console.log(`sha256:       ${sha256}`);
console.log(`fnv1a_hex:    0x${oracle.checksum.toString(16).padStart(16, '0')}`);
console.log(`fnv1a_dec:    ${oracle.checksum.toString(10)}`);
if (process.env.PRINT_SAMPLE === '1') {
  console.log('\n--- Sample Record #1 ---\n' + oracle.sampleXml0);
  console.log('--- Sample Record #3 ---\n' + oracle.sampleXml2);
}
