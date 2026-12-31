#!/usr/bin/env node
// Deterministic generator + independent wire oracle for the 252-devicetree-fdt
// benchmark corpus ("FDT1" bundle of 16 authentic Devicetree v17 .dtb blobs).
// Zero Math.random(), zero wall-clock reads; 100% byte-identical across runs.

import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, "fixture.bin");

const FDT_MAGIC = 0xd00dfeed;
const FDT_VERSION = 17;
const FDT_LAST_COMP_VERSION = 16;
const FDT_BEGIN_NODE = 0x00000001;
const FDT_END_NODE = 0x00000002;
const FDT_PROP = 0x00000003;
const FDT_NOP = 0x00000004;
const FDT_END = 0x00000009;

// Deterministic Mulberry32 PRNG
function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

// Strict validator ensuring every generated board satisfies Devicetree Spec v0.4,
// vm-fdt 0.3.0, and fdt-rs 0.4.5 (node name len <= 29 bytes for nread_bstring0).
function assertNodeName(name) {
  if (name.length === 0) return;
  if (name.length > 29) {
    throw new Error(`node name too long for fdt-rs 0.4.5 (>29): "${name}" (${name.length})`);
  }
  const parts = name.split("@");
  if (parts.length > 2) throw new Error(`invalid node name: "${name}"`);
  const base = parts[0];
  if (base.length === 0 || base.length > 31) throw new Error(`invalid base name: "${name}"`);
  if (!/^[A-Za-z][A-Za-z0-9,._+-]*$/.test(base)) throw new Error(`invalid base chars: "${name}"`);
  if (parts.length === 2 && !/^[A-Za-z0-9,._+-]*$/.test(parts[1])) {
    throw new Error(`invalid unit addr chars: "${name}"`);
  }
}

function assertPropName(name) {
  if (name.length === 0 || name.length > 31 || !/^[0-9A-Za-z,._+?#-]+$/.test(name)) {
    throw new Error(`invalid prop name: "${name}"`);
  }
}

class DtbBuilder {
  constructor(bootCpuId = 0, memRsv = [], injectNops = false) {
    this.bootCpuId = bootCpuId >>> 0;
    this.memRsv = memRsv;
    this.injectNops = injectNops;
    this.structParts = [];
    this.structLen = 0;
    this.stringsParts = [];
    this.stringsLen = 0;
    this.stringOffsets = new Map();
    this.depth = 0;
    this.nodeEnded = false;
  }

  _pushU32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32BE(v >>> 0, 0);
    this.structParts.push(b);
    this.structLen += 4;
  }

  _pushBytesAligned4(buf) {
    this.structParts.push(buf);
    this.structLen += buf.length;
    const rem = this.structLen & 3;
    if (rem !== 0) {
      const pad = 4 - rem;
      this.structParts.push(Buffer.alloc(pad));
      this.structLen += pad;
    }
  }

  _intern(name) {
    assertPropName(name);
    const hit = this.stringOffsets.get(name);
    if (hit !== undefined) return hit;
    const off = this.stringsLen;
    const raw = Buffer.from(name + "\0", "utf8");
    this.stringsParts.push(raw);
    this.stringsLen += raw.length;
    this.stringOffsets.set(name, off);
    return off;
  }

  nop() {
    this._pushU32(FDT_NOP);
  }

  beginNode(name) {
    assertNodeName(name);
    if (this.injectNops && (this.structLen & 0x7f) === 0) {
      this.nop();
    }
    this._pushU32(FDT_BEGIN_NODE);
    this._pushBytesAligned4(Buffer.from(name + "\0", "utf8"));
    this.depth += 1;
    this.nodeEnded = false;
  }

  endNode() {
    if (this.depth <= 0) throw new Error("endNode underflow");
    this._pushU32(FDT_END_NODE);
    this.depth -= 1;
    this.nodeEnded = true;
  }

  prop(name, buf) {
    if (this.depth <= 0 || this.nodeEnded) {
      throw new Error(`prop "${name}" in invalid state (depth=${this.depth}, ended=${this.nodeEnded})`);
    }
    const nameoff = this._intern(name);
    this._pushU32(FDT_PROP);
    this._pushU32(buf.length);
    this._pushU32(nameoff);
    if (buf.length > 0) {
      this._pushBytesAligned4(buf);
    }
  }

  propNull(name) {
    this.prop(name, Buffer.alloc(0));
  }

  propU32(name, v) {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32BE(v >>> 0, 0);
    this.prop(name, b);
  }

  propU64(name, v) {
    const b = Buffer.allocUnsafe(8);
    b.writeBigUInt64BE(BigInt(v), 0);
    this.prop(name, b);
  }

  propStr(name, s) {
    this.prop(name, Buffer.from(s + "\0", "utf8"));
  }

  propStrList(name, arr) {
    this.prop(name, Buffer.from(arr.map((s) => s + "\0").join(""), "utf8"));
  }

  propU32Arr(name, arr) {
    const b = Buffer.allocUnsafe(arr.length * 4);
    for (let i = 0; i < arr.length; i++) b.writeUInt32BE(arr[i] >>> 0, i * 4);
    this.prop(name, b);
  }

  propU64Arr(name, arr) {
    const b = Buffer.allocUnsafe(arr.length * 8);
    for (let i = 0; i < arr.length; i++) b.writeBigUInt64BE(BigInt(arr[i]), i * 8);
    this.prop(name, b);
  }

  finish() {
    if (this.depth !== 0) throw new Error(`unclosed nodes: ${this.depth}`);
    if (this.injectNops) this.nop();
    this._pushU32(FDT_END);

    const offMemRsv = 40;
    const rsvLen = (this.memRsv.length + 1) * 16;
    const offDtStruct = offMemRsv + rsvLen;
    const sizeDtStruct = this.structLen;
    const offDtStrings = offDtStruct + sizeDtStruct;
    const sizeDtStrings = this.stringsLen;
    const totalsize = offDtStrings + sizeDtStrings;

    const hdr = Buffer.allocUnsafe(40);
    hdr.writeUInt32BE(FDT_MAGIC, 0);
    hdr.writeUInt32BE(totalsize, 4);
    hdr.writeUInt32BE(offDtStruct, 8);
    hdr.writeUInt32BE(offDtStrings, 12);
    hdr.writeUInt32BE(offMemRsv, 16);
    hdr.writeUInt32BE(FDT_VERSION, 20);
    hdr.writeUInt32BE(FDT_LAST_COMP_VERSION, 24);
    hdr.writeUInt32BE(this.bootCpuId, 28);
    hdr.writeUInt32BE(sizeDtStrings, 32);
    hdr.writeUInt32BE(sizeDtStruct, 36);

    const rsvBuf = Buffer.allocUnsafe(rsvLen);
    for (let i = 0; i < this.memRsv.length; i++) {
      rsvBuf.writeBigUInt64BE(BigInt(this.memRsv[i][0]), i * 16);
      rsvBuf.writeBigUInt64BE(BigInt(this.memRsv[i][1]), i * 16 + 8);
    }
    rsvBuf.writeBigUInt64BE(0n, this.memRsv.length * 16);
    rsvBuf.writeBigUInt64BE(0n, this.memRsv.length * 16 + 8);

    return Buffer.concat([hdr, rsvBuf, ...this.structParts, ...this.stringsParts]);
  }
}

// ---------------------------------------------------------------------------
// Board Family 1: ARM64 Virt / Cloud Server Boards (Boards 0..5)
// ---------------------------------------------------------------------------
function buildArm64VirtBoard(idx, rng) {
  const numCpus = 12 + (idx % 2) * 4; // 12 or 16 CPUs
  const numVirtio = 32;
  const rsvs = [
    [0x40000000n, 0x00100000n],
    [0x47000000n + BigInt(idx) * 0x100000n, 0x00080000n],
    [0x48000000n, 0x01000000n],
    [0x4a000000n, 0x00400000n],
  ];
  const injectNops = idx === 3;
  const b = new DtbBuilder(idx % 4, rsvs, injectNops);

  let ph = 0x8000;
  const nextPh = () => ph++;
  const gicPh = nextPh();
  const itsPh = nextPh();
  const clkPh = nextPh();
  const gpioPh = nextPh();
  const cpuPhs = [];
  for (let c = 0; c < numCpus; c++) cpuPhs.push(nextPh());

  b.beginNode("");
  b.propU32("#address-cells", 2);
  b.propU32("#size-cells", 2);
  b.propU32("interrupt-parent", gicPh);
  b.propStr("model", `arm64-cloud-virt-rev${idx}`);
  b.propStrList("compatible", ["linux,dummy-virt", `arm,virt-server-${idx}`]);

  b.beginNode("aliases");
  b.propStr("serial0", "/pl011@9000000");
  b.propStr("serial1", "/pl011@9010000");
  b.propStr("rtc0", "/pl031@9010000");
  b.propStr("gpio0", "/pl061@9030000");
  b.endNode();

  b.beginNode("chosen");
  b.propStr(
    "bootargs",
    `console=ttyAMA0,115200n8 earlycon=pl011,0x09000000 root=/dev/vda1 rw nohz_full=1-${numCpus - 1} board=${idx}`
  );
  b.propStr("stdout-path", "/pl011@9000000");
  b.propU64("kaslr-seed", (BigInt(rng()) << 32n) | BigInt(rng()));
  const rngSeed = Buffer.allocUnsafe(32);
  for (let k = 0; k < 8; k++) rngSeed.writeUInt32BE(rng(), k * 4);
  b.prop("rng-seed", rngSeed);
  b.endNode();

  b.beginNode("psci");
  b.propStrList("compatible", ["arm,psci-1.0", "arm,psci-0.2", "arm,psci"]);
  b.propStr("method", "hvc");
  b.propU32("migrate", 0x84000005);
  b.propU32("cpu_on", 0x84000003);
  b.propU32("cpu_off", 0x84000002);
  b.propU32("cpu_suspend", 0x84000001);
  b.endNode();

  b.beginNode("memory@40000000");
  b.propStr("device_type", "memory");
  b.propU64Arr("reg", [0x40000000n, 0x100000000n, 0x200000000n, 0x100000000n]);
  b.endNode();

  b.beginNode("cpus");
  b.propU32("#address-cells", 1);
  b.propU32("#size-cells", 0);
  for (let c = 0; c < numCpus; c++) {
    b.beginNode(`cpu@${c.toString(16)}`);
    b.propStr("device_type", "cpu");
    b.propStrList("compatible", ["arm,neoverse-n2", "arm,armv8"]);
    b.propStr("enable-method", "psci");
    b.propU32("reg", c);
    b.propU32("phandle", cpuPhs[c]);
    b.propU32("d-cache-size", 0x10000);
    b.propU32("d-cache-line-size", 64);
    b.propU32("i-cache-size", 0x10000);
    b.propU32("i-cache-line-size", 64);
    b.propU32("clock-frequency", 2800000000);
    b.endNode();
  }
  b.beginNode("cpu-map");
  const clusters = Math.ceil(numCpus / 8);
  for (let cl = 0; cl < clusters; cl++) {
    b.beginNode(`cluster${cl}`);
    for (let k = 0; k < 8 && cl * 8 + k < numCpus; k++) {
      const ci = cl * 8 + k;
      b.beginNode(`core${k}`);
      b.propU32("cpu", cpuPhs[ci]);
      b.endNode();
    }
    b.endNode();
  }
  b.endNode();
  b.endNode();

  b.beginNode("timer");
  b.propStr("compatible", "arm,armv8-timer");
  b.propNull("always-on");
  b.propU32Arr("interrupts", [1, 13, 0x104, 1, 14, 0x104, 1, 11, 0x104, 1, 10, 0x104]);
  b.endNode();

  b.beginNode("pmu");
  b.propStr("compatible", "arm,armv8-pmuv3");
  b.propU32Arr("interrupts", [1, 7, 0x104]);
  b.endNode();

  b.beginNode("apb-pclk");
  b.propStr("compatible", "fixed-clock");
  b.propU32("#clock-cells", 0);
  b.propU32("clock-frequency", 24000000);
  b.propStr("clock-output-names", "clk24mhz");
  b.propU32("phandle", clkPh);
  b.endNode();

  b.beginNode("intc@8000000");
  b.propStr("compatible", "arm,gic-v3");
  b.propU32("#interrupt-cells", 3);
  b.propU32("#address-cells", 2);
  b.propU32("#size-cells", 2);
  b.propNull("interrupt-controller");
  b.propNull("ranges");
  b.propU32("phandle", gicPh);
  b.propU64Arr("reg", [0x08000000n, 0x00010000n, 0x080a0000n, 0x00f60000n]);
  b.beginNode("its@8080000");
  b.propStr("compatible", "arm,gic-v3-its");
  b.propNull("msi-controller");
  b.propU32("#msi-cells", 1);
  b.propU32("phandle", itsPh);
  b.propU64Arr("reg", [0x08080000n, 0x00020000n]);
  b.endNode();
  b.endNode();

  // Quad PL011 UARTs
  for (let u = 0; u < 4; u++) {
    const base = 0x09000000n + BigInt(u) * 0x10000n;
    b.beginNode(`pl011@${base.toString(16)}`);
    b.propStrList("compatible", ["arm,pl011", "arm,primecell"]);
    b.propU64Arr("reg", [base, 0x1000n]);
    b.propU32Arr("interrupts", [0, 1 + u, 4]);
    b.propU32Arr("clocks", [clkPh, clkPh]);
    b.propStrList("clock-names", ["uartclk", "apb_pclk"]);
    b.propStr("status", "okay");
    b.endNode();
  }

  // Fixed clocks & cache topology
  for (let cl = 0; cl < 6; cl++) {
    b.beginNode(`clk-domain-${cl}`);
    b.propStr("compatible", "fixed-clock");
    b.propU32("#clock-cells", 0);
    b.propU32("clock-frequency", 100000000 * (cl + 1));
    b.propStr("clock-output-names", `sysclk_${cl}`);
    b.endNode();
  }
  for (let ch = 0; ch < 8; ch++) {
    const cxlBase = 0x8000000000n + BigInt(ch) * 0x10000000n;
    b.beginNode(`cxl-mem@${cxlBase.toString(16)}`);
    b.propStrList("compatible", ["cxl,type3-mem", "generic-cxl-mem"]);
    b.propU64Arr("reg", [cxlBase, 0x10000000n]);
    b.propU32("numa-node-id", ch % 2);
    b.propStr("status", "okay");
    b.endNode();
  }

  b.beginNode("pl031@9010000");
  b.propStrList("compatible", ["arm,pl031", "arm,primecell"]);
  b.propU64Arr("reg", [0x09010000n, 0x1000n]);
  b.propU32Arr("interrupts", [0, 2, 4]);
  b.propU32("clocks", clkPh);
  b.propStr("clock-names", "apb_pclk");
  b.endNode();

  b.beginNode("pl061@9030000");
  b.propStrList("compatible", ["arm,pl061", "arm,primecell"]);
  b.propU64Arr("reg", [0x09030000n, 0x1000n]);
  b.propU32Arr("interrupts", [0, 7, 4]);
  b.propNull("gpio-controller");
  b.propU32("#gpio-cells", 2);
  b.propU32("clocks", clkPh);
  b.propStr("clock-names", "apb_pclk");
  b.propU32("phandle", gpioPh);
  b.endNode();

  b.beginNode("gpio-keys");
  b.propStr("compatible", "gpio-keys");
  b.propU32("#address-cells", 1);
  b.propU32("#size-cells", 0);
  b.beginNode("poweroff");
  b.propStr("label", "GPIO Key Poweroff");
  b.propU32("linux,code", 116);
  b.propU32Arr("gpios", [gpioPh, 3, 0]);
  b.endNode();
  b.endNode();

  b.beginNode("flash@0");
  b.propStr("compatible", "cfi-flash");
  b.propU32("bank-width", 4);
  b.propU64Arr("reg", [0x00000000n, 0x04000000n, 0x04000000n, 0x04000000n]);
  b.endNode();

  b.beginNode("pcie@4010000000");
  b.propStr("compatible", "pci-host-ecam-generic");
  b.propStr("device_type", "pci");
  b.propU32("#address-cells", 3);
  b.propU32("#size-cells", 2);
  b.propU32("#interrupt-cells", 1);
  b.propNull("dma-coherent");
  b.propU32Arr("bus-range", [0, 255]);
  b.propU64Arr("reg", [0x4010000000n, 0x10000000n]);
  b.propU32Arr("msi-map", [0, itsPh, 0, 0x10000]);
  b.propU32Arr("ranges", [
    0x01000000, 0, 0, 0, 0x3eff0000, 0, 0x00010000,
    0x02000000, 0, 0x10000000, 0, 0x10000000, 0, 0x2eff0000,
    0x43000000, 0x80, 0x00000000, 0x80, 0x00000000, 0x80, 0x00000000,
  ]);
  b.propU32Arr("interrupt-map-mask", [0x1800, 0, 0, 7]);
  b.propU32Arr("interrupt-map", [
    0x0000, 0, 0, 1, gicPh, 0, 0, 0, 3, 4,
    0x0000, 0, 0, 2, gicPh, 0, 0, 0, 4, 4,
    0x0000, 0, 0, 3, gicPh, 0, 0, 0, 5, 4,
    0x0000, 0, 0, 4, gicPh, 0, 0, 0, 6, 4,
    0x0800, 0, 0, 1, gicPh, 0, 0, 0, 4, 4,
    0x0800, 0, 0, 2, gicPh, 0, 0, 0, 5, 4,
    0x0800, 0, 0, 3, gicPh, 0, 0, 0, 6, 4,
    0x0800, 0, 0, 4, gicPh, 0, 0, 0, 3, 4,
  ]);
  b.endNode();

  // 24 VirtIO MMIO devices
  for (let v = 0; v < numVirtio; v++) {
    const addr = 0x0a000000n + BigInt(v) * 0x200n;
    b.beginNode(`virtio_mmio@${addr.toString(16)}`);
    b.propStr("compatible", "virtio,mmio");
    b.propU64Arr("reg", [addr, 0x200n]);
    b.propU32Arr("interrupts", [0, 16 + v, 1]);
    b.propNull("dma-coherent");
    b.propStr("status", "okay");
    b.endNode();
  }

  // Thermal zones
  b.beginNode("thermal-zones");
  for (let z = 0; z < 2; z++) {
    b.beginNode(`zone${z}-thermal`);
    b.propU32("polling-delay-passive", 250);
    b.propU32("polling-delay", 1000);
    b.beginNode("trips");
    for (let t = 0; t < 4; t++) {
      b.beginNode(`trip${t}`);
      b.propU32("temperature", 60000 + t * 12000);
      b.propU32("hysteresis", 2000);
      b.propStr("type", t === 3 ? "critical" : "passive");
      b.endNode();
    }
    b.endNode();
    b.endNode();
  }
  b.endNode();

  b.endNode();
  return b.finish();
}

// ---------------------------------------------------------------------------
// Board Family 2: RISC-V 64-bit QEMU Virt / Server Boards (Boards 6..10)
// ---------------------------------------------------------------------------
function buildRiscv64VirtBoard(idx, rng) {
  const numHarts = 12 + (idx % 3) * 2; // 12, 14, 16 harts
  const numVirtio = 24;
  const rsvs = [
    [0x80000000n, 0x00040000n],
    [0x80200000n + BigInt(idx) * 0x10000n, 0x00020000n],
    [0x81000000n, 0x00100000n],
  ];
  const injectNops = idx === 8;
  const b = new DtbBuilder(0, rsvs, injectNops);

  let ph = 1;
  const nextPh = () => ph++;
  const plicPh = nextPh();
  const cpuPhs = [];
  const intcPhs = [];
  for (let h = 0; h < numHarts; h++) {
    cpuPhs.push(nextPh());
    intcPhs.push(nextPh());
  }

  b.beginNode("");
  b.propU32("#address-cells", 2);
  b.propU32("#size-cells", 2);
  b.propStr("compatible", "riscv-virtio");
  b.propStr("model", `riscv-virtio,qemu-board-${idx}`);

  b.beginNode("aliases");
  b.propStr("serial0", "/soc/serial@10000000");
  b.propStr("serial1", "/soc/serial@10000100");
  b.propStr("rtc0", "/soc/rtc@101000");
  b.endNode();

  b.beginNode("chosen");
  b.propStr("bootargs", `console=ttyS0,115200 earlycon=sbi root=/dev/vda2 ro rv_board=${idx}`);
  b.propStr("stdout-path", "/soc/serial@10000000");
  b.propU64("rng-seed", (BigInt(rng()) << 32n) | BigInt(rng()));
  b.endNode();

  b.beginNode("memory@80000000");
  b.propStr("device_type", "memory");
  b.propU64Arr("reg", [0x80000000n, 0x80000000n]);
  b.endNode();

  b.beginNode("cpus");
  b.propU32("#address-cells", 1);
  b.propU32("#size-cells", 0);
  b.propU32("timebase-frequency", 10000000);
  for (let h = 0; h < numHarts; h++) {
    b.beginNode(`cpu@${h}`);
    b.propU32("phandle", cpuPhs[h]);
    b.propStr("device_type", "cpu");
    b.propU32("reg", h);
    b.propStr("status", "okay");
    b.propStr("compatible", "riscv");
    b.propStr("riscv,isa", "rv64imafdc_zicsr_zifencei_zba_zbb_zbc_zbs");
    b.propStr("mmu-type", "riscv,sv48");
    b.beginNode("interrupt-controller");
    b.propU32("#interrupt-cells", 1);
    b.propNull("interrupt-controller");
    b.propStr("compatible", "riscv,cpu-intc");
    b.propU32("phandle", intcPhs[h]);
    b.endNode();
    b.endNode();
  }
  b.beginNode("cpu-map");
  b.beginNode("cluster0");
  for (let h = 0; h < numHarts; h++) {
    b.beginNode(`core${h}`);
    b.propU32("cpu", cpuPhs[h]);
    b.endNode();
  }
  b.endNode();
  b.endNode();
  b.endNode();

  b.beginNode("soc");
  b.propU32("#address-cells", 2);
  b.propU32("#size-cells", 2);
  b.propStr("compatible", "simple-bus");
  b.propNull("ranges");

  b.beginNode("clint@2000000");
  b.propStrList("compatible", ["sifive,clint0", "riscv,clint0"]);
  b.propU64Arr("reg", [0x02000000n, 0x10000n]);
  const clintExt = [];
  for (let h = 0; h < numHarts; h++) {
    clintExt.push(intcPhs[h], 3, intcPhs[h], 7);
  }
  b.propU32Arr("interrupts-extended", clintExt);
  b.endNode();

  b.beginNode("plic@c000000");
  b.propU32("phandle", plicPh);
  b.propU32("riscv,ndev", 96);
  b.propU64Arr("reg", [0x0c000000n, 0x00600000n]);
  b.propNull("interrupt-controller");
  b.propStrList("compatible", ["sifive,plic-1.0.0", "riscv,plic0"]);
  b.propU32("#interrupt-cells", 1);
  b.propU32("#address-cells", 0);
  const plicExt = [];
  for (let h = 0; h < numHarts; h++) {
    plicExt.push(intcPhs[h], 11, intcPhs[h], 9);
  }
  b.propU32Arr("interrupts-extended", plicExt);
  b.endNode();

  for (let u = 0; u < 2; u++) {
    const base = 0x10000000n + BigInt(u) * 0x100n;
    b.beginNode(`serial@${base.toString(16)}`);
    b.propU32("interrupts", 10 + u);
    b.propU32("interrupt-parent", plicPh);
    b.propU32("clock-frequency", 3686400);
    b.propU64Arr("reg", [base, 0x100n]);
    b.propStr("compatible", "ns16550a");
    b.propStr("status", "okay");
    b.endNode();
  }

  b.beginNode("rtc@101000");
  b.propU32("interrupts", 11);
  b.propU32("interrupt-parent", plicPh);
  b.propU64Arr("reg", [0x101000n, 0x1000n]);
  b.propStr("compatible", "google,goldfish-rtc");
  b.endNode();

  b.beginNode("test@100000");
  b.propStrList("compatible", ["sifive,test1", "sifive,test0", "syscon"]);
  b.propU64Arr("reg", [0x100000n, 0x1000n]);
  b.endNode();

  b.beginNode("pci@30000000");
  b.propStr("compatible", "pci-host-ecam-generic");
  b.propStr("device_type", "pci");
  b.propU32("#address-cells", 3);
  b.propU32("#size-cells", 2);
  b.propU32("#interrupt-cells", 1);
  b.propNull("dma-coherent");
  b.propU32Arr("bus-range", [0, 255]);
  b.propU64Arr("reg", [0x30000000n, 0x10000000n]);
  b.propU32Arr("ranges", [
    0x01000000, 0, 0, 0, 0x03000000, 0, 0x00010000,
    0x02000000, 0, 0x40000000, 0, 0x40000000, 0, 0x40000000,
  ]);
  b.endNode();

  for (let v = 0; v < numVirtio; v++) {
    const addr = 0x10001000n + BigInt(v) * 0x1000n;
    b.beginNode(`virtio_mmio@${addr.toString(16)}`);
    b.propU32("interrupts", 1 + v);
    b.propU32("interrupt-parent", plicPh);
    b.propU64Arr("reg", [addr, 0x1000n]);
    b.propStr("compatible", "virtio,mmio");
    b.endNode();
  }

  // SPI + I2C peripherals
  for (let sb = 0; sb < 3; sb++) {
    const sbase = 0x20000000n + BigInt(sb) * 0x2000n;
    b.beginNode(`spi@${sbase.toString(16)}`);
    b.propStr("compatible", "sifive,spi0");
    b.propU32("#address-cells", 1);
    b.propU32("#size-cells", 0);
    b.propU64Arr("reg", [sbase, 0x1000n]);
    for (let cs = 0; cs < 2; cs++) {
      b.beginNode(`flash@${cs}`);
      b.propStrList("compatible", ["jedec,spi-nor", "w25q256"]);
      b.propU32("reg", cs);
      b.propU32("spi-max-frequency", 50000000);
      b.endNode();
    }
    b.endNode();
  }

  b.beginNode("i2c@20010000");
  b.propStr("compatible", "opencores,i2c-ocores");
  b.propU32("#address-cells", 1);
  b.propU32("#size-cells", 0);
  b.propU64Arr("reg", [0x20010000n, 0x100n]);
  for (let s = 0; s < 8; s++) {
    const i2cAddr = 0x48 + s;
    b.beginNode(`sensor@${i2cAddr.toString(16)}`);
    b.propStrList("compatible", ["ti,tmp102", "lm75"]);
    b.propU32("reg", i2cAddr);
    b.propStr("label", `thermal-ch${s}`);
    b.endNode();
  }
  b.endNode();

  b.endNode(); // /soc

  b.beginNode("fw-cfg@10100000");
  b.propNull("dma-coherent");
  b.propU64Arr("reg", [0x10100000n, 0x18n]);
  b.propStr("compatible", "qemu,fw-cfg-mmio");
  b.endNode();

  b.endNode(); // /
  return b.finish();
}

// ---------------------------------------------------------------------------
// Board Family 3: Embedded Industrial / Automotive SoC Boards (Boards 11..15)
// ---------------------------------------------------------------------------
function buildIndustrialSocBoard(idx, rng) {
  const numCpus = 8; // 8 heterogeneous CPUs
  const rsvs = [
    [0x40000000n, 0x00200000n],
    [0x50000000n, 0x02000000n],
    [0x58000000n, 0x00800000n],
  ];
  const b = new DtbBuilder(0, rsvs, false);

  let ph = 0x100;
  const nextPh = () => ph++;
  const gicPh = nextPh();
  const clkPh = nextPh();
  const pinctrlPh = nextPh();
  const dmaPh = nextPh();
  const reg3v3Ph = nextPh();
  const pinGroupPhs = [];
  for (let p = 0; p < 24; p++) pinGroupPhs.push(nextPh());

  b.beginNode("");
  b.propU32("#address-cells", 2);
  b.propU32("#size-cells", 2);
  b.propU32("interrupt-parent", gicPh);
  b.propStr("model", `Industrial Gateway SoC Mk${idx - 10}`);
  b.propStrList("compatible", [`vendor,ind-gw-${idx - 10}`, "fsl,imx8mp"]);

  b.beginNode("aliases");
  b.propStr("serial0", "/soc/uart@30860000");
  b.propStr("serial1", "/soc/uart@30890000");
  b.propStr("ethernet0", "/soc/ethernet@30be0000");
  b.propStr("i2c0", "/soc/i2c@30a20000");
  b.propStr("spi0", "/soc/spi@30820000");
  b.propStr("mmc0", "/soc/mmc@30b40000");
  b.endNode();

  b.beginNode("chosen");
  b.propStr("bootargs", `console=ttymxc0,115200 root=/dev/mmcblk0p2 rootwait cma=256M soc=${idx}`);
  b.propStr("stdout-path", "serial0:115200n8");
  b.endNode();

  b.beginNode("memory@40000000");
  b.propStr("device_type", "memory");
  b.propU64Arr("reg", [0x40000000n, 0xc0000000n, 0x100000000n, 0x100000000n]);
  b.endNode();

  b.beginNode("reserved-memory");
  b.propU32("#address-cells", 2);
  b.propU32("#size-cells", 2);
  b.propNull("ranges");
  b.beginNode("cma@60000000");
  b.propStr("compatible", "shared-dma-pool");
  b.propNull("reusable");
  b.propU64Arr("reg", [0x60000000n, 0x10000000n]);
  b.endNode();
  b.beginNode("vdevbuffer@55400000");
  b.propStr("compatible", "shared-dma-pool");
  b.propNull("no-map");
  b.propU64Arr("reg", [0x55400000n, 0x00100000n]);
  b.endNode();
  b.endNode();

  b.beginNode("cpus");
  b.propU32("#address-cells", 1);
  b.propU32("#size-cells", 0);
  for (let c = 0; c < numCpus; c++) {
    b.beginNode(`cpu@${c}`);
    b.propStr("device_type", "cpu");
    b.propStr("compatible", c < 4 ? "arm,cortex-a53" : "arm,cortex-a72");
    b.propU32("reg", c);
    b.propStr("enable-method", "psci");
    b.propU32("clock-frequency", c < 4 ? 1800000000 : 2200000000);
    b.endNode();
  }
  b.endNode();

  b.beginNode("regulators");
  b.propStr("compatible", "simple-bus");
  b.beginNode("reg-3v3");
  b.propStr("compatible", "regulator-fixed");
  b.propStr("regulator-name", "vdd-3v3");
  b.propU32("regulator-min-microvolt", 3300000);
  b.propU32("regulator-max-microvolt", 3300000);
  b.propNull("regulator-always-on");
  b.propU32("phandle", reg3v3Ph);
  b.endNode();
  b.endNode();

  b.beginNode("leds");
  b.propStr("compatible", "gpio-leds");
  const ledNames = ["status-led", "fault-led", "eth-act", "can-tx"];
  for (let l = 0; l < ledNames.length; l++) {
    b.beginNode(ledNames[l]);
    b.propStr("label", `gw:${ledNames[l]}`);
    b.propStr("linux,default-trigger", l === 0 ? "heartbeat" : "none");
    b.endNode();
  }
  b.endNode();

  b.beginNode("soc");
  b.propU32("#address-cells", 1);
  b.propU32("#size-cells", 1);
  b.propStr("compatible", "simple-bus");
  b.propU32Arr("ranges", [0, 0, 0, 0x40000000]);

  b.beginNode("intc@38800000");
  b.propStr("compatible", "arm,gic-v3");
  b.propU32("#interrupt-cells", 3);
  b.propNull("interrupt-controller");
  b.propU32("phandle", gicPh);
  b.propU32Arr("reg", [0x38800000, 0x10000, 0x38880000, 0xc0000]);
  b.endNode();

  b.beginNode("clks@30380000");
  b.propStr("compatible", "fsl,imx8mp-ccm");
  b.propU32("reg", 0x30380000);
  b.propU32("#clock-cells", 1);
  b.propU32("phandle", clkPh);
  b.endNode();

  b.beginNode("dma@30bd0000");
  b.propStr("compatible", "fsl,imx8mp-sdma");
  b.propU32Arr("reg", [0x30bd0000, 0x10000]);
  b.propU32Arr("interrupts", [0, 2, 4]);
  b.propU32("#dma-cells", 3);
  b.propU32("phandle", dmaPh);
  b.endNode();

  b.beginNode("pinctrl@30330000");
  b.propStr("compatible", "fsl,imx8mp-iomuxc");
  b.propU32Arr("reg", [0x30330000, 0x10000]);
  b.propU32("phandle", pinctrlPh);
  for (let p = 0; p < 24; p++) {
    b.beginNode(`pinctrl-grp${p}`);
    b.propU32("phandle", pinGroupPhs[p]);
    const mux = [];
    for (let m = 0; m < 32; m++) mux.push(rng() & 0xffff);
    b.propU32Arr("fsl,pins", mux);
    b.endNode();
  }
  b.endNode();

  for (let u = 0; u < 4; u++) {
    const addr = 0x30860000 + u * 0x10000;
    b.beginNode(`uart@${addr.toString(16)}`);
    b.propStrList("compatible", ["fsl,imx8mp-uart", "fsl,imx6q-uart"]);
    b.propU32Arr("reg", [addr, 0x10000]);
    b.propU32Arr("interrupts", [0, 26 + u, 4]);
    b.propU32Arr("clocks", [clkPh, 20 + u, clkPh, 22 + u]);
    b.propStrList("clock-names", ["ipg", "per"]);
    b.propU32("pinctrl-0", pinGroupPhs[u]);
    b.propStr("status", "okay");
    b.endNode();
  }

  for (let bus = 0; bus < 6; bus++) {
    const addr = 0x30a20000 + bus * 0x10000;
    b.beginNode(`i2c@${addr.toString(16)}`);
    b.propStrList("compatible", ["fsl,imx8mp-i2c", "fsl,imx21-i2c"]);
    b.propU32("#address-cells", 1);
    b.propU32("#size-cells", 0);
    b.propU32Arr("reg", [addr, 0x10000]);
    b.propU32Arr("interrupts", [0, 35 + bus, 4]);
    b.propU32("clock-frequency", 400000);
    b.propU32("pinctrl-0", pinGroupPhs[4 + bus]);
    b.propStr("status", "okay");
    for (let dev = 0; dev < 5; dev++) {
      const da = 0x20 + bus * 8 + dev;
      b.beginNode(`dev@${da.toString(16)}`);
      b.propStrList("compatible", [dev === 0 ? "atmel,24c256" : dev === 1 ? "nxp,pcf85063" : "bosch,bmi160"]);
      b.propU32("reg", da);
      b.propU32("vcc-supply", reg3v3Ph);
      b.endNode();
    }
    b.endNode();
  }

  b.beginNode("spi@30820000");
  b.propStr("compatible", "fsl,imx51-ecspi");
  b.propU32("#address-cells", 1);
  b.propU32("#size-cells", 0);
  b.propU32Arr("reg", [0x30820000, 0x10000]);
  b.propU32Arr("interrupts", [0, 31, 4]);
  b.propU32Arr("dmas", [dmaPh, 0, 7, 1, dmaPh, 1, 7, 2]);
  b.propStrList("dma-names", ["rx", "tx"]);
  b.propU32("pinctrl-0", pinGroupPhs[6]);
  b.beginNode("nor@0");
  b.propStrList("compatible", ["micron,mt25qu512a", "jedec,spi-nor"]);
  b.propU32("reg", 0);
  b.propU32("spi-max-frequency", 80000000);
  b.endNode();
  b.endNode();

  b.beginNode("can@308c0000");
  b.propStr("compatible", "fsl,imx8mp-flexcan");
  b.propU32Arr("reg", [0x308c0000, 0x10000]);
  b.propU32Arr("interrupts", [0, 142, 4]);
  b.propU32("pinctrl-0", pinGroupPhs[7]);
  b.propStr("status", "okay");
  b.endNode();

  b.beginNode("ethernet@30be0000");
  b.propStr("compatible", "fsl,imx8mp-fec");
  b.propU32Arr("reg", [0x30be0000, 0x10000]);
  b.propU32Arr("interrupts", [0, 118, 4, 0, 119, 4, 0, 120, 4]);
  b.propStr("phy-mode", "rgmii-id");
  b.prop("local-mac-address", Buffer.from([0x02, 0x25, 0x20, idx, 0xaa, 0x55]));
  b.propU32("pinctrl-0", pinGroupPhs[8]);
  b.propStr("status", "okay");
  b.beginNode("mdio");
  b.propU32("#address-cells", 1);
  b.propU32("#size-cells", 0);
  b.beginNode("phy@1");
  b.propStr("compatible", "ethernet-phy-ieee802.3-c22");
  b.propU32("reg", 1);
  b.endNode();
  b.endNode();
  b.endNode();

  b.beginNode("mmc@30b40000");
  b.propStr("compatible", "fsl,imx8mp-usdhc");
  b.propU32Arr("reg", [0x30b40000, 0x10000]);
  b.propU32Arr("interrupts", [0, 22, 4]);
  b.propU32("bus-width", 8);
  b.propNull("non-removable");
  b.propU32("pinctrl-0", pinGroupPhs[9]);
  b.propStr("status", "okay");
  b.endNode();

  b.beginNode("usb@32e40000");
  b.propStr("compatible", "snps,dwc3");
  b.propU32Arr("reg", [0x32e40000, 0x10000]);
  b.propU32Arr("interrupts", [0, 40, 4]);
  b.propStr("dr_mode", "host");
  b.propU32("pinctrl-0", pinGroupPhs[10]);
  b.endNode();

  b.beginNode("watchdog@30280000");
  b.propStr("compatible", "fsl,imx21-wdt");
  b.propU32Arr("reg", [0x30280000, 0x10000]);
  b.propU32Arr("interrupts", [0, 78, 4]);
  b.propU32("timeout-sec", 60);
  b.endNode();

  b.beginNode("pwm@30660000");
  b.propStr("compatible", "fsl,imx27-pwm");
  b.propU32Arr("reg", [0x30660000, 0x10000]);
  b.propU32("#pwm-cells", 3);
  b.propU32("pinctrl-0", pinGroupPhs[11]);
  b.endNode();

  b.beginNode("adc@30610000");
  b.propStr("compatible", "nxp,sar-adc");
  b.propU32Arr("reg", [0x30610000, 0x10000]);
  b.propU32("#io-channel-cells", 1);
  b.propU32("vref-supply", reg3v3Ph);
  b.endNode();

  b.endNode(); // /soc
  b.endNode(); // /
  return b.finish();
}

// ---------------------------------------------------------------------------
// Build the 16-board "FDT1" Bundle (8-byte aligned per DTB!)
// ---------------------------------------------------------------------------
const rng = makeRng(0x252fd001 >>> 0);
const PHASE2_BOARDS = new Set([0, 1, 6, 7, 11, 12]); // 2 ARM64 + 2 RISC-V + 2 SoC

const dtbs = [];
for (let i = 0; i < 16; i++) {
  let blob;
  if (i < 6) blob = buildArm64VirtBoard(i, rng);
  else if (i < 11) blob = buildRiscv64VirtBoard(i, rng);
  else blob = buildIndustrialSocBoard(i, rng);
  dtbs.push({ blob, flags: PHASE2_BOARDS.has(i) ? 1 : 0 });
}

const chunks = [];
const bundleHdr = Buffer.allocUnsafe(8);
bundleHdr.write("FDT1", 0, 4, "ascii");
bundleHdr.writeUInt32LE(dtbs.length, 4);
chunks.push(bundleHdr);

for (const entry of dtbs) {
  const eh = Buffer.allocUnsafe(8);
  eh.writeUInt32LE(entry.blob.length, 0);
  eh.writeUInt32LE(entry.flags, 4);
  chunks.push(eh);
  chunks.push(entry.blob);
  const rem = entry.blob.length & 7;
  if (rem !== 0) {
    chunks.push(Buffer.alloc(8 - rem));
  }
}

const fixture = Buffer.concat(chunks);
writeFileSync(OUT_PATH, fixture);

// ---------------------------------------------------------------------------
// Independent JS Wire Oracle (exact mirror of kernel.blood & kernel.rs!)
// ---------------------------------------------------------------------------
const MASK64 = 0xffffffffffffffffn;
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ (BigInt(v) & MASK64)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldSlice(h, buf) {
  return foldBytes(mix(h, buf.length), buf);
}

function parseDtbOracle(blob) {
  const magic = blob.readUInt32BE(0);
  if (magic !== FDT_MAGIC) throw new Error("bad magic");
  const totalsize = blob.readUInt32BE(4);
  const offStruct = blob.readUInt32BE(8);
  const offStrings = blob.readUInt32BE(12);
  const offRsv = blob.readUInt32BE(16);
  const version = blob.readUInt32BE(20);
  const lastComp = blob.readUInt32BE(24);
  const bootCpu = blob.readUInt32BE(28);
  const szStrings = blob.readUInt32BE(32);
  const szStruct = blob.readUInt32BE(36);
  if (totalsize !== blob.length || version < 17 || lastComp > 17) throw new Error("bad hdr");

  const rsvs = [];
  let rp = offRsv;
  while (rp + 16 <= totalsize) {
    const a = blob.readBigUInt64BE(rp);
    const s = blob.readBigUInt64BE(rp + 8);
    rp += 16;
    if (a === 0n && s === 0n) break;
    rsvs.push([a, s]);
  }

  const getStr = (off) => {
    const start = offStrings + off;
    const end = blob.indexOf(0, start);
    if (end < 0 || end >= offStrings + szStrings) throw new Error("bad string");
    return blob.subarray(start, end);
  };

  const tokens = [];
  let p = offStruct;
  const endStruct = offStruct + szStruct;
  let depth = 0;
  while (p < endStruct) {
    const tok = blob.readUInt32BE(p);
    p += 4;
    if (tok === FDT_BEGIN_NODE) {
      const nul = blob.indexOf(0, p);
      const name = blob.subarray(p, nul);
      p = (nul + 1 + 3) & ~3;
      tokens.push({ kind: "begin", name, depth });
      depth++;
    } else if (tok === FDT_END_NODE) {
      depth--;
      tokens.push({ kind: "end", depth });
    } else if (tok === FDT_PROP) {
      const len = blob.readUInt32BE(p);
      const nameoff = blob.readUInt32BE(p + 4);
      p += 8;
      const val = blob.subarray(p, p + len);
      p = (p + len + 3) & ~3;
      tokens.push({ kind: "prop", name: getStr(nameoff), val, depth });
    } else if (tok === FDT_NOP) {
      // skip
    } else if (tok === FDT_END) {
      break;
    } else {
      throw new Error(`bad tok ${tok}`);
    }
  }
  if (depth !== 0) throw new Error("unbalanced");
  return { totalsize, version, lastComp, bootCpu, szStruct, szStrings, rsvs, tokens };
}

function oracleOneCall(data) {
  if (data.length < 8 || data.subarray(0, 4).toString("ascii") !== "FDT1") return REJECTED;
  const count = data.readUInt32LE(4);
  if (count === 0) return REJECTED;
  let h = mix(FNV_OFFSET, count);
  let pos = 8;
  let phase2Count = 0;
  let totalNodes = 0;
  let totalProps = 0;

  for (let bi = 0; bi < count; bi++) {
    const rawLen = data.readUInt32LE(pos);
    const flags = data.readUInt32LE(pos + 4);
    pos += 8;
    const blob = data.subarray(pos, pos + rawLen);
    pos = (pos + rawLen + 7) & ~7;

    const p1 = parseDtbOracle(blob);
    h = mix(h, p1.totalsize);
    h = mix(h, p1.version);
    h = mix(h, p1.lastComp);
    h = mix(h, p1.bootCpu);
    h = mix(h, p1.szStruct);
    h = mix(h, p1.szStrings);

    for (const [a, s] of p1.rsvs) {
      h = mix(mix(h, a), s);
    }
    h = mix(h, p1.rsvs.length);

    let nodeCount = 0;
    let propCount = 0;
    for (const tok of p1.tokens) {
      if (tok.kind === "begin") {
        nodeCount++;
        h = foldSlice(mix(mix(h, 1), tok.depth), tok.name);
      } else if (tok.kind === "prop") {
        propCount++;
        h = foldSlice(foldSlice(mix(mix(h, 2), tok.depth), tok.name), tok.val);
      } else if (tok.kind === "end") {
        h = mix(mix(h, 3), tok.depth);
      }
    }
    h = mix(mix(h, nodeCount), propCount);
    totalNodes += nodeCount;
    totalProps += propCount;

    // Query B: /chosen (bootargs, stdout-path), /cpus (#address-cells, cpu count), /aliases (serial0)
    let curPath = [];
    let bootargs = null;
    let stdoutPath = null;
    let cpusAddrCells = null;
    let cpuCount = 0;
    let serial0 = null;
    let virtioMatches = [];
    let curNodeName = null;
    let curIsVirtio = false;
    let curReg = null;
    let inPropsOfNode = false;

    const flushNodeVirtio = () => {
      if (inPropsOfNode && curIsVirtio) {
        virtioMatches.push({ name: curNodeName, reg: curReg });
      }
      inPropsOfNode = false;
      curIsVirtio = false;
      curReg = null;
    };

    for (const tok of p1.tokens) {
      if (tok.kind === "begin") {
        flushNodeVirtio();
        curPath.push(tok.name.toString("utf8"));
        curNodeName = tok.name;
        inPropsOfNode = true;
        if (curPath.length === 3 && curPath[1] === "cpus" && curPath[2].startsWith("cpu@")) {
          cpuCount++;
        }
      } else if (tok.kind === "prop") {
        const pn = tok.name.toString("utf8");
        if (curPath.length === 2 && curPath[1] === "chosen") {
          if (pn === "bootargs") bootargs = tok.val.subarray(0, tok.val.indexOf(0));
          else if (pn === "stdout-path") stdoutPath = tok.val.subarray(0, tok.val.indexOf(0));
        } else if (curPath.length === 2 && curPath[1] === "cpus") {
          if (pn === "#address-cells" && tok.val.length === 4) cpusAddrCells = tok.val.readUInt32BE(0);
        } else if (curPath.length === 2 && curPath[1] === "aliases") {
          if (pn === "serial0") serial0 = tok.val.subarray(0, tok.val.indexOf(0));
        }
        if (pn === "compatible") {
          const items = tok.val.toString("utf8").split("\0");
          if (items.includes("virtio,mmio")) curIsVirtio = true;
        } else if (pn === "reg") {
          curReg = tok.val;
        }
      } else if (tok.kind === "end") {
        flushNodeVirtio();
        curPath.pop();
      }
    }
    flushNodeVirtio();

    h = bootargs ? foldSlice(mix(h, 1), bootargs) : mix(h, 0);
    h = stdoutPath ? foldSlice(mix(h, 1), stdoutPath) : mix(h, 0);
    h = cpusAddrCells !== null ? mix(mix(h, 1), cpusAddrCells) : mix(h, 0);
    h = mix(h, cpuCount);
    h = serial0 ? foldSlice(mix(h, 1), serial0) : mix(h, 0);

    // Query C: compatible "virtio,mmio" nodes + their reg bytes (streaming order, count folded after)
    for (const vm of virtioMatches) {
      h = foldSlice(h, vm.name);
      h = vm.reg ? foldSlice(mix(h, 1), vm.reg) : mix(h, 0);
    }
    h = mix(h, virtioMatches.length);

    // Phase 2: Writer round-trip & re-parse
    if ((flags & 1) !== 0) {
      const w = new DtbBuilder(p1.bootCpu, p1.rsvs, false);
      for (const tok of p1.tokens) {
        if (tok.kind === "begin") w.beginNode(tok.name.toString("utf8"));
        else if (tok.kind === "prop") w.prop(tok.name.toString("utf8"), tok.val);
        else if (tok.kind === "end") w.endNode();
      }
      const rebuilt = w.finish();
      const p2 = parseDtbOracle(rebuilt);
      h = mix(h, 0x57);
      h = mix(h, p2.version);
      h = mix(h, p2.lastComp);
      h = mix(h, p2.bootCpu);
      for (const [a, s] of p2.rsvs) {
        h = mix(mix(h, a), s);
      }
      h = mix(h, p2.rsvs.length);
      let rn = 0;
      let rp2 = 0;
      for (const tok of p2.tokens) {
        if (tok.kind === "begin") {
          rn++;
          h = foldSlice(mix(mix(h, 1), tok.depth), tok.name);
        } else if (tok.kind === "prop") {
          rp2++;
          h = foldSlice(foldSlice(mix(mix(h, 2), tok.depth), tok.name), tok.val);
        } else if (tok.kind === "end") {
          h = mix(mix(h, 3), tok.depth);
        }
      }
      if (rn !== nodeCount || rp2 !== propCount) throw new Error("roundtrip mismatch");
      h = mix(mix(h, rn), rp2);
      phase2Count++;
    }
  }

  if (pos !== data.length || phase2Count === 0) return REJECTED;
  h = mix(h, phase2Count);
  if (h === REJECTED) h ^= 1n;
  return { h, totalNodes, totalProps, phase2Count };
}

const sha = createHash("sha256").update(fixture).digest("hex");
const res = oracleOneCall(fixture);
console.log(`fixture.bin: ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`boards: ${dtbs.length} (phase2 writers: ${res.phase2Count}), total nodes: ${res.totalNodes}, total props: ${res.totalProps}`);
console.log(`SHA-256: ${sha}`);
console.log(`FNV-1a hex: 0x${res.h.toString(16).padStart(16, "0")}`);
console.log(`FNV-1a dec: ${res.h.toString(10)}`);
