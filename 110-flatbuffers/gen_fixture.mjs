#!/usr/bin/env node
// Deterministic fixture generator for _bench/110-flatbuffers/fixture.bin.
// Uses Mulberry32 PRNG with fixed seed (zero Math.random(), zero wall-clock reads).
// Produces 360 structured Monster records (~53 KiB) exercising structs (Vec3),
// scalars with defaults (hp=100, mana=150, damage=0), UTF-8 strings (ASCII + multi-byte),
// byte vectors (inventory), vectors of nested tables (weapons), vectors of strings (tags),
// and unions (Equipment::Weapon / NONE).

import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, "fixture.bin");

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

const rng = mulberry32(0x110f_b261);

function pick(arr) {
  return arr[rng() % arr.length];
}

function range(lo, hi) {
  return lo + (rng() % (hi - lo + 1));
}

const NAME_PREFIXES = [
  "Orc", "Goblin", "Wyvern", "Golem", "Hydra", "Valkyrie", "Specter", "Titan",
  "Draco", "Phoenix", "Sentinel", "Warden", "Vanguard", "Colossus", "Kraken", "Basilisk",
];
const NAME_SUFFIXES = [
  "Prime", "Alpha", "Zero", "MK2", "MK4", "Elite", "Shadow", "Frost",
  "Blaze", "Storm", "Iron", "Aegis", "Nova", "Vortex", "Kestrel", "Ω",
];
const WEAPON_NAMES = [
  "Longsword", "Battleaxe", "Warhammer", "Halberd", "Crossbow", "Katana",
  "Dagger", "Spear", "Claymore", "Mace", "Scythe", "Trident",
  "PlasmaBlade", "RailLance", "PulseRifle", "ArcStaff",
];
const TAG_POOL = [
  "boss", "elite", "armored", "flying", "melee", "ranged", "stealth", "magic",
  "fire-resist", "ice-vuln", "undead", "construct", "raid-tier-3", "zone-north",
  "aggro-high", "loot-rare", "season-26", "patrol", "veteran", "mythic",
];

const NUM_RECORDS = 360;
const BATCH_ID = 0x2026_0110;

const chunks = [];

function pushU8(v) {
  const b = Buffer.allocUnsafe(1);
  b.writeUInt8(v & 0xff, 0);
  chunks.push(b);
}
function pushU16(v) {
  const b = Buffer.allocUnsafe(2);
  b.writeUInt16LE(v & 0xffff, 0);
  chunks.push(b);
}
function pushI16(v) {
  const b = Buffer.allocUnsafe(2);
  b.writeInt16LE(v, 0);
  chunks.push(b);
}
function pushU32(v) {
  const b = Buffer.allocUnsafe(4);
  b.writeUInt32LE(v >>> 0, 0);
  chunks.push(b);
}
function pushF32(v) {
  const b = Buffer.allocUnsafe(4);
  b.writeFloatLE(v, 0);
  chunks.push(b);
}
function pushBytes(buf) {
  chunks.push(buf);
}

// Header: magic "FBM1", batch_id, num_records
pushBytes(Buffer.from("FBM1", "ascii"));
pushU32(BATCH_ID);
pushU32(NUM_RECORDS);

for (let i = 0; i < NUM_RECORDS; i++) {
  const id = (i % 9 === 0) ? 0 : (10000 + i * 37 + (rng() % 31));
  const hasPos = (rng() % 10) !== 0; // 90% have inline Vec3 struct
  const numWeapons = range(1, 4);
  const hasEquipped = (rng() % 5) !== 0; // 80% have Equipment::Weapon union
  const equippedIdx = hasEquipped ? (rng() % numWeapons) : 0xff;
  const flags = (hasPos ? 1 : 0) | (hasEquipped ? 2 : 0);

  // Mix schema defaults (hp=100, mana=150) with non-defaults to exercise vtable dedup & default skipping
  const hp = (rng() % 4 === 0) ? 100 : (range(10, 950) - 50);
  const mana = (rng() % 4 === 0) ? 150 : (range(0, 600));

  pushU32(id);
  pushU8(flags);
  pushU8(equippedIdx);
  pushI16(hp);
  pushI16(mana);

  if (hasPos) {
    // Exact dyadic f32 values (multiples of 0.25) for bit-exact cross-platform IEEE-754 parity
    const x = (range(0, 4000) - 2000) * 0.25;
    const y = (range(0, 4000) - 2000) * 0.25;
    const z = (range(0, 2000) - 1000) * 0.25;
    pushF32(x);
    pushF32(y);
    pushF32(z);
  }

  // Name (mostly ASCII with occasional UTF-8 suffix)
  const nameStr = `${pick(NAME_PREFIXES)}_${pick(NAME_SUFFIXES)}_${i}`;
  const nameBuf = Buffer.from(nameStr, "utf8");
  pushU16(nameBuf.length);
  pushBytes(nameBuf);

  // Inventory [u8]
  const invLen = range(8, 36);
  const invBuf = Buffer.allocUnsafe(invLen);
  for (let j = 0; j < invLen; j++) {
    invBuf[j] = rng() & 0xff;
  }
  pushU16(invLen);
  pushBytes(invBuf);

  // Weapons [Weapon]
  pushU8(numWeapons);
  for (let w = 0; w < numWeapons; w++) {
    const wName = `${pick(WEAPON_NAMES)}_${(i + w) % 64}`;
    const wBuf = Buffer.from(wName, "utf8");
    const dmg = (rng() % 5 === 0) ? 0 : range(5, 250);
    pushU16(wBuf.length);
    pushBytes(wBuf);
    pushI16(dmg);
  }

  // Tags [string]
  const numTags = range(1, 4);
  pushU8(numTags);
  for (let t = 0; t < numTags; t++) {
    const tagStr = `${pick(TAG_POOL)}:${(i + t) % 16}`;
    const tBuf = Buffer.from(tagStr, "utf8");
    pushU16(tBuf.length);
    pushBytes(tBuf);
  }
}

const out = Buffer.concat(chunks);
writeFileSync(OUT_PATH, out);
console.log(`wrote ${OUT_PATH}: ${out.length} bytes (${NUM_RECORDS} records)`);
