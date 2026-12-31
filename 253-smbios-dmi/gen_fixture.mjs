#!/usr/bin/env node
// Deterministic generator + independent wire oracle for 253-smbios-dmi benchmark fixture.
// Emits an "SMB1" binary bundle containing 120 complete DMTF SMBIOS 3.6 server/workstation
// firmware tables (each with a checksummed 24-byte _SM3_ 64-bit Entry Point + 27 SMBIOS
// structures: Type 0, 1, 2, 3, 2x Type 4, 3x Type 7, 2x Type 9, 11, 16, 8x Type 17,
// 19, 32, 2x Type 41, 43, and 127 End-of-Table = 3,240 structures total, ~240 KiB).

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ BigInt.asUintN(64, v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  let acc = h;
  for (let i = 0; i < buf.length; i++) {
    acc = ((acc ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return acc;
}

function foldStr(h, buf) {
  let acc = mix(h, BigInt(buf.length));
  return foldBytes(acc, buf);
}

class BufWriter {
  constructor() {
    this.chunks = [];
  }
  u8(v) {
    this.chunks.push(Buffer.from([v & 0xff]));
  }
  u16(v) {
    const b = Buffer.alloc(2);
    b.writeUInt16LE(v & 0xffff, 0);
    this.chunks.push(b);
  }
  u32(v) {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(v >>> 0, 0);
    this.chunks.push(b);
  }
  u64(v) {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(BigInt.asUintN(64, BigInt(v)), 0);
    this.chunks.push(b);
  }
  bytes(b) {
    this.chunks.push(Buffer.from(b));
  }
  finish() {
    return Buffer.concat(this.chunks);
  }
}

function emitStruct(out, type, handle, formattedBody, strings) {
  const flen = 4 + formattedBody.length;
  if (flen > 255) throw new Error(`formatted len > 255: ${flen}`);
  out.u8(type);
  out.u8(flen);
  out.u16(handle);
  out.bytes(formattedBody);
  if (strings.length === 0) {
    out.u8(0);
    out.u8(0);
  } else {
    for (const s of strings) {
      out.bytes(Buffer.from(s, 'utf8'));
      out.u8(0);
    }
    out.u8(0);
  }
}

function buildEntryPoint64(major, minor, docrev, tableMaxSize, tableAddr) {
  const ep = Buffer.alloc(24, 0);
  Buffer.from('_SM3_', 'ascii').copy(ep, 0);
  ep[5] = 0; // checksum placeholder
  ep[6] = 24; // entry point length
  ep[7] = major;
  ep[8] = minor;
  ep[9] = docrev;
  ep[10] = 1; // EPS revision 3.0+
  ep[11] = 0; // reserved
  ep.writeUInt32LE(tableMaxSize >>> 0, 12);
  ep.writeBigUInt64LE(BigInt.asUintN(64, tableAddr), 16);
  let sum = 0;
  for (let i = 0; i < 24; i++) {
    sum = (sum + ep[i]) & 0xff;
  }
  ep[5] = (256 - sum) & 0xff;
  return ep;
}

const BIOS_VENDORS = [
  'American Megatrends International, LLC.',
  'Insyde Corp.',
  'Dell Inc.',
  'HPE',
  'EDK II Firmware',
];
const SYS_MFGS = ['Supermicro', 'Dell Inc.', 'Hewlett Packard Enterprise', 'Lenovo', 'Gigabyte'];
const SYS_MODELS = ['AS-2125HS-TNR', 'PowerEdge R760', 'ProLiant DL380 Gen11', 'ThinkSystem SR650 V3', 'R283-Z96'];
const CPU_MFGS = ['Advanced Micro Devices, Inc.', 'Intel(R) Corporation', 'Ampere Computing'];
const CPU_MODELS = [
  'AMD EPYC 9654 96-Core Processor',
  'Intel(R) Xeon(R) Platinum 8592+',
  'AmpereOne A192-32X Processor',
  'AMD EPYC 9755 128-Core Processor',
  'Intel(R) Xeon(R) 6980P Processor',
];
const DIMM_MFGS = ['Samsung', 'SK Hynix', 'Micron Technology'];
const DIMM_PARTS = ['M321R8GA0BB0-CQK', 'HMCG94AGBRA181N', 'MTC40F2046S1RC48BA1'];
const TPM_VIDS = [
  [0x49, 0x46, 0x58, 0x00], // IFX\0
  [0x4e, 0x54, 0x43, 0x00], // NTC\0
  [0x53, 0x54, 0x4d, 0x20], // STM
];

function pad2(n) {
  return String(n).padStart(2, '0');
}
function pad4(n) {
  return String(n).padStart(4, '0');
}

function buildMachineTable(m) {
  const out = new BufWriter();
  const biosVendor = BIOS_VENDORS[m % BIOS_VENDORS.length];
  const sysMfg = SYS_MFGS[m % SYS_MFGS.length];
  const sysModel = SYS_MODELS[m % SYS_MODELS.length];
  const cpuMfg = CPU_MFGS[m % CPU_MFGS.length];
  const cpuModel = CPU_MODELS[m % CPU_MODELS.length];
  const manyCore = m % 5 === 0;
  const bigRom = m % 2 === 0;

  // 1. Type 0 — BIOS Information (26B formatted)
  {
    const b = new BufWriter();
    b.u8(1); // vendor
    b.u8(2); // version
    b.u16(m % 2 === 0 ? 0xf000 : 0x0000); // starting_address_segment
    b.u8(3); // release_date
    b.u8(bigRom ? 0xff : 0x7f); // rom_size (0xFF -> extended, else 8192 KiB)
    b.u64(0x0000_0000_0008_0890n | BigInt(m & 0xf)); // characteristics
    b.u8(0x03); // ext0
    b.u8(m % 4 === 0 ? 0x1d : 0x0d); // ext1 (UEFI, optionally VM)
    b.u8(3); // major release
    b.u8((m % 40) + 1); // minor release
    b.u8(1); // EC major
    b.u8((m % 15) + 1); // EC minor
    b.u16(bigRom ? (m % 4 === 0 ? 0x0040 : 0x0020) : 0x0000); // 64MB / 32MB
    emitStruct(out, 0, 0x0000, b.finish(), [
      biosVendor,
      `3.${(m % 9) + 1}.${pad2(m % 60)}`,
      `${pad2((m % 12) + 1)}/${pad2((m % 28) + 1)}/2026`,
    ]);
  }

  // 2. Type 1 — System Information (27B formatted)
  {
    const b = new BufWriter();
    b.u8(1); // manufacturer
    b.u8(2); // product_name
    b.u8(3); // version
    b.u8(4); // serial_number
    // Unique deterministic non-zero non-0xFF 16B UUID
    const uuid = Buffer.alloc(16);
    for (let k = 0; k < 16; k++) {
      uuid[k] = ((m * 37 + k * 19 + 0x11) & 0xff) || 0x42;
    }
    uuid[7] = (uuid[7] & 0x0f) | 0x40; // RFC 4122 v4 nibble
    uuid[8] = (uuid[8] & 0x3f) | 0x80; // RFC 4122 variant
    b.bytes(uuid);
    b.u8(m % 3 === 0 ? 0x06 : m % 3 === 1 ? 0x05 : 0x08); // wakeup_type
    b.u8(5); // sku_number
    b.u8(6); // family
    emitStruct(out, 1, 0x0001, b.finish(), [
      sysMfg,
      sysModel,
      `Rev ${1 + (m % 4)}.0`,
      `SN-DC${m % 4}-RACK${pad2(m % 24)}-${pad4(m + 1000)}`,
      `SKU-ENTERPRISE-2U-${pad4(m + 500)}`,
      'Enterprise-Rack-Compute-Gen5',
    ]);
  }

  // 3. Type 2 — Baseboard Information (15B formatted)
  {
    const b = new BufWriter();
    b.u8(1); // manufacturer
    b.u8(2); // product
    b.u8(3); // version
    b.u8(4); // serial
    b.u8(5); // asset_tag
    b.u8(0x09); // feature_flags
    b.u8(6); // location
    b.u16(0x0003); // chassis_handle
    b.u8(0x0a); // Motherboard
    b.u8(0); // 0 contained handles
    emitStruct(out, 2, 0x0002, b.finish(), [
      sysMfg,
      `MB-H13DSH-REV${pad2(m % 32)}`,
      '1.02A-PROD',
      `MB-SER-${pad4(m + 2000)}`,
      `AT-MAINBOARD-${pad4(m)}`,
      'Primary System Mainboard Bay',
    ]);
  }

  // 4. Type 3 — System Chassis Information (22B formatted)
  {
    const b = new BufWriter();
    b.u8(1); // manufacturer
    b.u8(m % 2 === 0 ? 0x97 : 0x17); // RackMount with/without lock
    b.u8(2); // version
    b.u8(3); // serial
    b.u8(4); // asset_tag
    b.u8(0x03); // bootup_state Safe
    b.u8(0x03); // power_supply_state Safe
    b.u8(0x03); // thermal_state Safe
    b.u8(0x03); // security_status None
    b.u32((0x10203000 + m) >>> 0); // oem_defined
    b.u8(m % 3 === 0 ? 1 : m % 3 === 1 ? 2 : 4); // height U
    b.u8(2); // power_cords
    b.u8(0); // contained_element_count
    b.u8(0); // contained_element_record_length
    b.u8(5); // sku_number
    emitStruct(out, 3, 0x0003, b.finish(), [
      sysMfg,
      'CSE-216BE1C-R2K',
      `CHASSIS-SN-${pad4(m + 3000)}`,
      `RACK-ASSET-${pad2(m % 24)}`,
      `CHASSIS-SKU-${pad4(m)}`,
    ]);
  }

  // 5 & 6. 2x Type 4 — Processor Information (50B formatted each)
  for (let sock = 0; sock < 2; sock++) {
    const cores = manyCore ? 288 : sock === 0 ? 96 : 64;
    const threads = cores * 2;
    const b = new BufWriter();
    b.u8(1); // socket_designation
    b.u8(0x03); // CentralProcessor
    b.u8(0xfe); // See family2
    b.u8(2); // manufacturer
    b.u64(0x178b_fbff_00a1_0f00n | BigInt((m << 2) | sock)); // processor_id
    b.u8(3); // version
    b.u8(0x8b); // 1.1V
    b.u16(100); // external_clock MHz
    b.u16(3700 + (m % 8) * 100); // max_speed MHz
    b.u16(2400 + (m % 6) * 150); // current_speed MHz
    b.u8(0x41); // populated + enabled
    b.u8(0x49); // Socket SP5
    b.u16(0x0007); // L1 handle
    b.u16(0x0008); // L2 handle
    b.u16(0x0009); // L3 handle
    b.u8(4); // serial
    b.u8(5); // asset_tag
    b.u8(6); // part_number
    b.u8(cores >= 256 ? 0xff : cores); // core_count
    b.u8(cores >= 256 ? 0xff : cores); // core_enabled
    b.u8(threads >= 256 ? 0xff : threads); // thread_count
    b.u16(0x00fc); // characteristics
    b.u16(0x006b + (m % 3)); // family2
    b.u16(cores); // core_count2
    b.u16(cores); // core_enabled2
    b.u16(threads); // thread_count2
    b.u16(threads); // thread_enabled
    emitStruct(out, 4, 0x0004 + sock, b.finish(), [
      `CPU${sock}`,
      cpuMfg,
      cpuModel,
      `CPUSN-${pad4(m)}-${sock}`,
      `CPUAT-${sock}`,
      `PN-${pad4(m + sock)}`,
    ]);
  }

  // 7, 8, 9. 3x Type 7 — Cache Information (L1, L2, L3, 27B formatted each)
  const caches = [
    { h: 0x0007, name: 'L1 - Cache', cfg: 0x0180, s1: 6144, s2: 6144, assoc: 0x07 },
    { h: 0x0008, name: 'L2 - Cache', cfg: 0x0181, s1: 0x8000 | 1536, s2: 0x80000000 | 1536, assoc: 0x07 },
    { h: 0x0009, name: 'L3 - Cache', cfg: 0x0182, s1: 0xffff, s2: 0x80000000 | (4096 + (m % 4) * 1024), assoc: 0x08 },
  ];
  for (const c of caches) {
    const b = new BufWriter();
    b.u8(1); // socket_designation
    b.u16(c.cfg);
    b.u16(c.s1); // max_size
    b.u16(c.s1); // installed_size
    b.u16(0x0020); // supported_sram
    b.u16(0x0020); // current_sram
    b.u8(0); // cache_speed
    b.u8(0x05); // Single-bit ECC
    b.u8(0x05); // Unified
    b.u8(c.assoc);
    b.u32(c.s2 >>> 0); // max_size2
    b.u32(c.s2 >>> 0); // installed_size2
    emitStruct(out, 7, c.h, b.finish(), [c.name]);
  }

  // 10 & 11. 2x Type 9 — System Slots (19B formatted each)
  for (let sl = 0; sl < 2; sl++) {
    const b = new BufWriter();
    b.u8(1); // designation
    b.u8(0xc6); // PCIe Gen 5 x16
    b.u8(0x0d); // 16x
    b.u8(0x04); // In use
    b.u8(0x04); // Long
    b.u16(sl + 1); // slot_id
    b.u8(0x0c); // chars1
    b.u8(0x07); // chars2
    b.u16(sl); // segment_group (0 or 1; avoids 0xFF/0xFFFF)
    b.u8(0x20 + sl * 0x40 + (m % 8)); // bus
    b.u8(((sl + 1) << 3) | (m & 0x03)); // device_function
    b.u8(0x0d); // data_bus_width base
    b.u8(0); // peer_group_count
    emitStruct(out, 9, 0x000a + sl, b.finish(), [`PCIE_SLOT_${sl + 1}`]);
  }

  // 12. Type 11 — OEM Strings (5B formatted)
  emitStruct(out, 11, 0x000c, Buffer.from([3]), [
    `DC_ZONE=US-EAST-${(m % 4) + 1}`,
    `BIOS_PROFILE=LOW_LATENCY_V${(m % 3) + 1}`,
    `NODE_ID=SRV-${pad4(m)}`,
  ]);

  // 13. Type 16 — Physical Memory Array (23B formatted)
  {
    const extBytes = m % 2 === 0 ? 4_398_046_511_104n : 2_199_023_255_552n; // 4 TiB / 2 TiB
    const b = new BufWriter();
    b.u8(0x03); // SystemBoardOrMotherboard
    b.u8(0x03); // SystemMemory
    b.u8(0x05); // SingleBitEcc
    b.u32(0x80000000); // See extended_maximum_capacity
    b.u16(0xfffe); // error_info_handle
    b.u16(8); // 8 DIMM slots
    b.u64(extBytes);
    emitStruct(out, 16, 0x0010, b.finish(), []);
  }

  // 14..21. 8x Type 17 — Memory Devices (40B formatted each)
  let totalMemBytes = 0n;
  for (let d = 0; d < 8; d++) {
    const dimmMfg = DIMM_MFGS[(m + d) % DIMM_MFGS.length];
    const dimmPart = DIMM_PARTS[(m + d) % DIMM_PARTS.length];
    const isExt = d < 6;
    const sizeMb = isExt ? (d % 2 === 0 ? 65536 : 131072) : 16384;
    totalMemBytes += BigInt(sizeMb) * 1048576n;
    const speed = isExt ? (d % 2 === 0 ? 5600 : 6400) : 4800;
    const b = new BufWriter();
    b.u16(0x0010); // array_handle
    b.u16(0xfffe); // error_handle
    b.u16(72); // total_width
    b.u16(64); // data_width
    b.u16(isExt ? 0x7fff : sizeMb); // size
    b.u8(0x09); // DIMM
    b.u8(0); // device_set
    b.u8(1); // device_locator
    b.u8(2); // bank_locator
    b.u8(isExt ? 0x22 : 0x1a); // DDR5 / DDR4
    b.u16(0x0080); // Synchronous
    b.u16(speed); // speed MT/s
    b.u8(3); // manufacturer
    b.u8(4); // serial
    b.u8(5); // asset_tag
    b.u8(6); // part_number
    b.u8(0x02); // dual-rank
    b.u32(isExt ? sizeMb : 0); // extended_size
    b.u16(speed === 6400 ? 5600 : speed); // configured_speed
    b.u16(1100); // min_voltage mV
    b.u16(1100); // max_voltage mV
    b.u16(1100); // configured_voltage mV
    emitStruct(out, 17, 0x0011 + d, b.finish(), [
      `P${Math.floor(d / 4)}_DIMM_${String.fromCharCode(65 + Math.floor(d / 2))}${(d % 2) + 1}`,
      `NODE${Math.floor(d / 4)}_CHANNEL${d % 4}_SLOT${d % 2}`,
      dimmMfg,
      `DIMM-SN-${pad4(m)}-${pad2(d)}`,
      `ASSET-DIMM-${pad2(d)}`,
      dimmPart,
    ]);
  }

  // 22. Type 19 — Memory Array Mapped Address (31B formatted)
  {
    const b = new BufWriter();
    b.u32(0xffffffff);
    b.u32(0xffffffff);
    b.u16(0x0010);
    b.u8(8);
    b.u64(0n);
    b.u64(totalMemBytes - 1n);
    emitStruct(out, 19, 0x0019, b.finish(), []);
  }

  // 23. Type 32 — System Boot Information (20B formatted: 6 reserved + 10 status)
  {
    const b = new BufWriter();
    for (let i = 0; i < 6; i++) b.u8(0);
    b.u8(m % 17 === 0 ? 0x05 : 0x00); // UserRequestedBoot or NoErrors
    for (let i = 1; i < 10; i++) b.u8(0);
    emitStruct(out, 32, 0x0020, b.finish(), []);
  }

  // 24 & 25. 2x Type 41 — Onboard Devices Extended (11B formatted each)
  const onboards = [
    { h: 0x0029, name: 'OCP3-NIC-25G', dtype: 0x85, inst: 1, seg: 0, bus: 0x81, df: 0x00 },
    { h: 0x002a, name: 'AST2600-VGA', dtype: 0x83, inst: 1, seg: 0, bus: 0x04, df: 0x08 },
  ];
  for (const ob of onboards) {
    const b = new BufWriter();
    b.u8(1); // reference_designation
    b.u8(ob.dtype);
    b.u8(ob.inst);
    b.u16(ob.seg);
    b.u8(ob.bus);
    b.u8(ob.df);
    emitStruct(out, 41, ob.h, b.finish(), [ob.name]);
  }

  // 26. Type 43 — TPM Device (31B formatted)
  {
    const vid = TPM_VIDS[m % TPM_VIDS.length];
    const b = new BufWriter();
    b.bytes(vid);
    b.u8(2); // major 2.0
    b.u8(0); // minor
    b.u32((0x00070055 + m) >>> 0);
    b.u32((0x00001200 + m * 3) >>> 0);
    b.u8(1); // description
    b.u64(0x0000_0000_0000_0008n); // family configurable via firmware
    b.u32((0x01020300 + m) >>> 0);
    emitStruct(out, 43, 0x002b, b.finish(), [`Discrete TPM 2.0 Rev ${m % 8}`]);
  }

  // 27. Type 127 — End-of-Table (4B formatted + \0\0)
  emitStruct(out, 127, 0x007f, Buffer.alloc(0), []);

  return out.finish();
}

function buildBundle(machineCount) {
  const out = new BufWriter();
  out.bytes(Buffer.from('SMB1', 'ascii'));
  out.u32(machineCount);
  for (let m = 0; m < machineCount; m++) {
    const table = buildMachineTable(m);
    const ep = buildEntryPoint64(3, 6, 0, table.length, 0x0000_0001_7e00_0000n + BigInt(m) * 0x10000n);
    out.u16(ep.length);
    out.u32(table.length);
    out.bytes(ep);
    out.bytes(table);
  }
  return out.finish();
}

// ---------------------------------------------------------------------------
// Independent Wire-Level JS Oracle (mirrors kernel.blood & kernel.rs 1:1)
// ---------------------------------------------------------------------------

function splitStrings(strArea) {
  if (strArea.length === 0) return [];
  const res = [];
  let start = 0;
  for (let i = 0; i < strArea.length; i++) {
    if (strArea[i] === 0) {
      res.push(strArea.subarray(start, i));
      start = i + 1;
    }
  }
  res.push(strArea.subarray(start));
  return res;
}

function getStr(strings, idx) {
  if (idx === 0) return Buffer.alloc(0);
  if (idx <= strings.length) return strings[idx - 1];
  return null;
}

function foldFieldStr(h, formatted, strings, off) {
  if (off >= formatted.length) return mix(h, 0xffffffffn);
  const s = getStr(strings, formatted[off]);
  if (s === null) return mix(h, 0xffffffffn);
  return foldStr(h, s);
}

function oracleOneCall(buf) {
  if (buf.length < 8) return REJECTED;
  if (buf.subarray(0, 4).toString('ascii') !== 'SMB1') return REJECTED;
  const machineCount = buf.readUInt32LE(4);
  let pos = 8;
  let h = FNV_OFFSET;
  h = mix(h, BigInt(machineCount));
  let totalStructs = 0n;

  for (let m = 0; m < machineCount; m++) {
    if (pos + 6 > buf.length) return REJECTED;
    const epLen = buf.readUInt16LE(pos);
    const tblLen = buf.readUInt32LE(pos + 2);
    pos += 6;
    if (pos + epLen + tblLen > buf.length) return REJECTED;
    const ep = buf.subarray(pos, pos + epLen);
    pos += epLen;
    const tbl = buf.subarray(pos, pos + tblLen);
    pos += tblLen;

    // Validate _SM3_ entry point
    if (ep.length < 24 || ep.subarray(0, 5).toString('ascii') !== '_SM3_') return REJECTED;
    const declLen = ep[6];
    if (declLen < 24 || declLen > ep.length) return REJECTED;
    let sum = 0;
    for (let i = 0; i < declLen; i++) sum = (sum + ep[i]) & 0xff;
    if (sum !== 0) return REJECTED;

    h = mix(h, BigInt(ep[7]));
    h = mix(h, BigInt(ep[8]));
    h = mix(h, BigInt(ep[9]));
    h = mix(h, BigInt(ep.readUInt32LE(12)));
    h = mix(h, ep.readBigUInt64LE(16));

    // Walk SMBIOS structure table
    let tp = 0;
    let mStructs = 0n;
    while (tp + 6 <= tbl.length) {
      const stype = tbl[tp];
      const slen = tbl[tp + 1];
      if (slen < 4 || tp + slen + 2 > tbl.length) break;
      const handle = tbl.readUInt16LE(tp + 2);
      // Find \0\0
      let dz = -1;
      for (let k = tp + slen; k + 1 < tbl.length; k++) {
        if (tbl[k] === 0 && tbl[k + 1] === 0) {
          dz = k;
          break;
        }
      }
      if (dz < 0) break;
      const formatted = tbl.subarray(tp, tp + slen);
      const strings = splitStrings(tbl.subarray(tp + slen, dz));
      tp = dz + 2;
      mStructs += 1n;

      h = mix(h, BigInt(stype));
      h = mix(h, BigInt(slen));
      h = mix(h, BigInt(handle));

      if (stype === 0) {
        h = foldFieldStr(h, formatted, strings, 0x04);
        h = foldFieldStr(h, formatted, strings, 0x05);
        h = foldFieldStr(h, formatted, strings, 0x08);
        h = mix(h, BigInt(formatted.readUInt16LE(0x06)));
        const r8 = formatted[0x09];
        let romKb = 0n;
        if (r8 === 0xff) {
          const ext = formatted.readUInt16LE(0x18);
          const unit = ext >>> 14;
          const val = BigInt(ext & 0x3fff);
          romKb = unit === 0 ? val * 1024n : unit === 1 ? val * 1024n * 1024n : 0n;
        } else {
          romKb = BigInt(64 * (r8 + 1));
        }
        h = mix(h, romKb);
        h = mix(h, BigInt(formatted.readUInt32LE(0x0a)));
        h = mix(h, BigInt(formatted[0x12]));
        h = mix(h, BigInt(formatted[0x13]));
        h = mix(h, BigInt(formatted[0x14]));
        h = mix(h, BigInt(formatted[0x15]));
        h = mix(h, BigInt(formatted[0x16]));
        h = mix(h, BigInt(formatted[0x17]));
      } else if (stype === 1) {
        h = foldFieldStr(h, formatted, strings, 0x04);
        h = foldFieldStr(h, formatted, strings, 0x05);
        h = foldFieldStr(h, formatted, strings, 0x06);
        h = foldFieldStr(h, formatted, strings, 0x07);
        h = foldFieldStr(h, formatted, strings, 0x19);
        h = foldFieldStr(h, formatted, strings, 0x1a);
        const u = formatted.subarray(0x08, 0x18);
        h = foldBytes(h, u);
        h = mix(h, BigInt(u.readUInt32LE(0)));
        h = mix(h, BigInt(u.readUInt16LE(4)));
        h = mix(h, BigInt(u.readUInt16LE(6)));
        h = mix(h, BigInt(formatted[0x18]));
      } else if (stype === 2) {
        h = foldFieldStr(h, formatted, strings, 0x04);
        h = foldFieldStr(h, formatted, strings, 0x05);
        h = foldFieldStr(h, formatted, strings, 0x06);
        h = foldFieldStr(h, formatted, strings, 0x07);
        h = foldFieldStr(h, formatted, strings, 0x08);
        h = foldFieldStr(h, formatted, strings, 0x0a);
        h = mix(h, BigInt(formatted[0x09]));
        h = mix(h, BigInt(formatted.readUInt16LE(0x0b)));
        h = mix(h, BigInt(formatted[0x0d]));
      } else if (stype === 3) {
        h = foldFieldStr(h, formatted, strings, 0x04);
        h = foldFieldStr(h, formatted, strings, 0x06);
        h = foldFieldStr(h, formatted, strings, 0x07);
        h = foldFieldStr(h, formatted, strings, 0x08);
        const skuOff = 0x15 + formatted[0x13] * formatted[0x14];
        h = foldFieldStr(h, formatted, strings, skuOff);
        h = mix(h, BigInt(formatted[0x05]));
        h = mix(h, BigInt(formatted[0x09]));
        h = mix(h, BigInt(formatted[0x0a]));
        h = mix(h, BigInt(formatted[0x0b]));
        h = mix(h, BigInt(formatted[0x0c]));
        h = mix(h, BigInt(formatted.readUInt32LE(0x0d)));
        h = mix(h, BigInt(formatted[0x11]));
        h = mix(h, BigInt(formatted[0x12]));
      } else if (stype === 4) {
        h = foldFieldStr(h, formatted, strings, 0x04);
        h = foldFieldStr(h, formatted, strings, 0x07);
        h = foldFieldStr(h, formatted, strings, 0x10);
        h = foldFieldStr(h, formatted, strings, 0x20);
        h = foldFieldStr(h, formatted, strings, 0x21);
        h = foldFieldStr(h, formatted, strings, 0x22);
        h = mix(h, BigInt(formatted[0x05]));
        h = mix(h, BigInt(formatted[0x06]));
        h = foldBytes(h, formatted.subarray(0x08, 0x10));
        h = mix(h, BigInt(formatted.readUInt16LE(0x12)));
        h = mix(h, BigInt(formatted.readUInt16LE(0x14)));
        h = mix(h, BigInt(formatted.readUInt16LE(0x16)));
        h = mix(h, BigInt(formatted[0x18]));
        h = mix(h, BigInt(formatted[0x19]));
        h = mix(h, BigInt(formatted.readUInt16LE(0x1a)));
        h = mix(h, BigInt(formatted.readUInt16LE(0x1c)));
        h = mix(h, BigInt(formatted.readUInt16LE(0x1e)));
        const cc = formatted[0x23] === 0xff ? formatted.readUInt16LE(0x2a) : formatted[0x23];
        const ce = formatted[0x24] === 0xff ? formatted.readUInt16LE(0x2c) : formatted[0x24];
        const tc = formatted[0x25] === 0xff ? formatted.readUInt16LE(0x2e) : formatted[0x25];
        h = mix(h, BigInt(cc));
        h = mix(h, BigInt(ce));
        h = mix(h, BigInt(tc));
        h = mix(h, BigInt(formatted.readUInt16LE(0x28)));
      } else if (stype === 7) {
        h = foldFieldStr(h, formatted, strings, 0x04);
        h = mix(h, BigInt(formatted.readUInt16LE(0x05)));
        const dec16 = (v, v2) => {
          if (v === 0xffff) return (v2 & 0x80000000) !== 0 ? BigInt(v2 & 0x7fffffff) * 64n : BigInt(v2);
          return (v & 0x8000) !== 0 ? BigInt(v & 0x7fff) * 64n : BigInt(v);
        };
        h = mix(h, dec16(formatted.readUInt16LE(0x07), formatted.readUInt32LE(0x13)));
        h = mix(h, dec16(formatted.readUInt16LE(0x09), formatted.readUInt32LE(0x17)));
        h = mix(h, BigInt(formatted[0x10]));
        h = mix(h, BigInt(formatted[0x11]));
        h = mix(h, BigInt(formatted[0x12]));
      } else if (stype === 9) {
        h = foldFieldStr(h, formatted, strings, 0x04);
        h = mix(h, BigInt(formatted[0x05]));
        h = mix(h, BigInt(formatted[0x06]));
        h = mix(h, BigInt(formatted[0x07]));
        h = mix(h, BigInt(formatted[0x08]));
        h = foldBytes(h, formatted.subarray(0x09, 0x0b));
        h = mix(h, BigInt(formatted.readUInt16LE(0x0d)));
        h = mix(h, BigInt(formatted[0x0f]));
        h = mix(h, BigInt(formatted[0x10]));
      } else if (stype === 11) {
        h = mix(h, BigInt(formatted[0x04]));
        for (const s of strings) {
          h = foldStr(h, s);
        }
      } else if (stype === 16) {
        h = mix(h, BigInt(formatted[0x04]));
        h = mix(h, BigInt(formatted[0x05]));
        h = mix(h, BigInt(formatted[0x06]));
        const mc = formatted.readUInt32LE(0x07);
        const capBytes = mc === 0x80000000 ? formatted.readBigUInt64LE(0x0f) : BigInt(mc) * 1024n;
        h = mix(h, capBytes);
        h = mix(h, BigInt(formatted.readUInt16LE(0x0d)));
      } else if (stype === 17) {
        h = foldFieldStr(h, formatted, strings, 0x10);
        h = foldFieldStr(h, formatted, strings, 0x11);
        h = foldFieldStr(h, formatted, strings, 0x17);
        h = foldFieldStr(h, formatted, strings, 0x18);
        h = foldFieldStr(h, formatted, strings, 0x19);
        h = foldFieldStr(h, formatted, strings, 0x1a);
        h = mix(h, BigInt(formatted.readUInt16LE(0x04)));
        h = mix(h, BigInt(formatted.readUInt16LE(0x08)));
        h = mix(h, BigInt(formatted.readUInt16LE(0x0a)));
        const sr = formatted.readUInt16LE(0x0c);
        const szMb = sr === 0x7fff ? BigInt(formatted.readUInt32LE(0x1c) & 0x7fffffff) : BigInt(sr);
        h = mix(h, szMb);
        h = mix(h, BigInt(formatted[0x0e]));
        h = mix(h, BigInt(formatted[0x12]));
        h = mix(h, BigInt(formatted.readUInt16LE(0x15)));
        h = mix(h, BigInt(formatted[0x1b]));
        h = mix(h, BigInt(formatted.readUInt16LE(0x20)));
        h = mix(h, BigInt(formatted.readUInt16LE(0x22)));
        h = mix(h, BigInt(formatted.readUInt16LE(0x24)));
        h = mix(h, BigInt(formatted.readUInt16LE(0x26)));
      } else if (stype === 19) {
        h = mix(h, BigInt(formatted.readUInt32LE(0x04)));
        h = mix(h, BigInt(formatted.readUInt32LE(0x08)));
        h = mix(h, BigInt(formatted.readUInt16LE(0x0c)));
        h = mix(h, BigInt(formatted[0x0e]));
        h = mix(h, formatted.readBigUInt64LE(0x0f));
        h = mix(h, formatted.readBigUInt64LE(0x17));
      } else if (stype === 32) {
        const end = Math.min(slen, 0x14);
        const bs = formatted.subarray(0x0a, end);
        h = foldStr(h, bs);
      } else if (stype === 41) {
        h = foldFieldStr(h, formatted, strings, 0x04);
        h = mix(h, BigInt(formatted[0x05]));
        h = mix(h, BigInt(formatted[0x06]));
        h = mix(h, BigInt(formatted.readUInt16LE(0x07)));
        h = mix(h, BigInt(formatted[0x09]));
        h = mix(h, BigInt(formatted[0x0a]));
      } else if (stype === 43) {
        h = foldBytes(h, formatted.subarray(0x04, 0x08));
        h = mix(h, BigInt(formatted[0x08]));
        h = mix(h, BigInt(formatted[0x09]));
        h = mix(h, BigInt(formatted.readUInt32LE(0x0a)));
        h = mix(h, BigInt(formatted.readUInt32LE(0x0e)));
        h = foldFieldStr(h, formatted, strings, 0x12);
        h = mix(h, formatted.readBigUInt64LE(0x13));
        h = mix(h, BigInt(formatted.readUInt32LE(0x1b)));
      } else if (stype === 127) {
        h = mix(h, 0x7fn);
        break;
      }
    }
    h = mix(h, mStructs);
    totalStructs += mStructs;
  }

  h = mix(h, totalStructs);
  return h === REJECTED ? (h ^ 1n) : h;
}

const bundle = buildBundle(120);
writeFileSync(OUT_PATH, bundle);
const sha256 = createHash('sha256').update(bundle).digest('hex');
const checksum = oracleOneCall(bundle);
console.log(`fixture=${OUT_PATH}`);
console.log(`bytes=${bundle.length} (${(bundle.length / 1024).toFixed(2)} KiB)`);
console.log(`sha256=${sha256}`);
console.log(`checksum_hex=0x${checksum.toString(16).padStart(16, '0')}`);
console.log(`checksum_dec=${checksum.toString(10)}`);
