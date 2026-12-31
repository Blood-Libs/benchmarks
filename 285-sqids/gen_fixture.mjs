#!/usr/bin/env node
// Deterministic generator for 285-sqids benchmark fixture ("SQD1")
// + independent JS BigInt oracle matching sqids 0.4.2 bit-for-bit on both x86_64 and wasm32.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const TOTAL_TUPLES = 4_000;
const DEFAULT_ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const CUSTOM_ALPHA64 = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-_';
const DEFAULT_BLOCKLIST = ["0rgasm","1d10t","1d1ot","1di0t","1diot","1eccacu10","1eccacu1o","1eccacul0","1eccaculo","1mbec11e","1mbec1le","1mbeci1e","1mbecile","a11upat0","a11upato","a1lupat0","a1lupato","aand","ah01e","ah0le","aho1e","ahole","al1upat0","al1upato","allupat0","allupato","ana1","ana1e","anal","anale","anus","arrapat0","arrapato","arsch","arse","ass","b00b","b00be","b01ata","b0ceta","b0iata","b0ob","b0obe","b0sta","b1tch","b1te","b1tte","ba1atkar","balatkar","bastard0","bastardo","batt0na","battona","bitch","bite","bitte","bo0b","bo0be","bo1ata","boceta","boiata","boob","boobe","bosta","bran1age","bran1er","bran1ette","bran1eur","bran1euse","branlage","branler","branlette","branleur","branleuse","c0ck","c0g110ne","c0g11one","c0g1i0ne","c0g1ione","c0gl10ne","c0gl1one","c0gli0ne","c0glione","c0na","c0nnard","c0nnasse","c0nne","c0u111es","c0u11les","c0u1l1es","c0u1lles","c0ui11es","c0ui1les","c0uil1es","c0uilles","c11t","c11t0","c11to","c1it","c1it0","c1ito","cabr0n","cabra0","cabrao","cabron","caca","cacca","cacete","cagante","cagar","cagare","cagna","cara1h0","cara1ho","caracu10","caracu1o","caracul0","caraculo","caralh0","caralho","cazz0","cazz1mma","cazzata","cazzimma","cazzo","ch00t1a","ch00t1ya","ch00tia","ch00tiya","ch0d","ch0ot1a","ch0ot1ya","ch0otia","ch0otiya","ch1asse","ch1avata","ch1er","ch1ng0","ch1ngadaz0s","ch1ngadazos","ch1ngader1ta","ch1ngaderita","ch1ngar","ch1ngo","ch1ngues","ch1nk","chatte","chiasse","chiavata","chier","ching0","chingadaz0s","chingadazos","chingader1ta","chingaderita","chingar","chingo","chingues","chink","cho0t1a","cho0t1ya","cho0tia","cho0tiya","chod","choot1a","choot1ya","chootia","chootiya","cl1t","cl1t0","cl1to","clit","clit0","clito","cock","cog110ne","cog11one","cog1i0ne","cog1ione","cogl10ne","cogl1one","cogli0ne","coglione","cona","connard","connasse","conne","cou111es","cou11les","cou1l1es","cou1lles","coui11es","coui1les","couil1es","couilles","cracker","crap","cu10","cu1att0ne","cu1attone","cu1er0","cu1ero","cu1o","cul0","culatt0ne","culattone","culer0","culero","culo","cum","cunt","d11d0","d11do","d1ck","d1ld0","d1ldo","damn","de1ch","deich","depp","di1d0","di1do","dick","dild0","dildo","dyke","encu1e","encule","enema","enf01re","enf0ire","enfo1re","enfoire","estup1d0","estup1do","estupid0","estupido","etr0n","etron","f0da","f0der","f0ttere","f0tters1","f0ttersi","f0tze","f0utre","f1ca","f1cker","f1ga","fag","fica","ficker","figa","foda","foder","fottere","fotters1","fottersi","fotze","foutre","fr0c10","fr0c1o","fr0ci0","fr0cio","fr0sc10","fr0sc1o","fr0sci0","fr0scio","froc10","froc1o","froci0","frocio","frosc10","frosc1o","frosci0","froscio","fuck","g00","g0o","g0u1ne","g0uine","gandu","go0","goo","gou1ne","gouine","gr0gnasse","grognasse","haram1","harami","haramzade","hund1n","hundin","id10t","id1ot","idi0t","idiot","imbec11e","imbec1le","imbeci1e","imbecile","j1zz","jerk","jizz","k1ke","kam1ne","kamine","kike","leccacu10","leccacu1o","leccacul0","leccaculo","m1erda","m1gn0tta","m1gnotta","m1nch1a","m1nchia","m1st","mam0n","mamahuev0","mamahuevo","mamon","masturbat10n","masturbat1on","masturbate","masturbati0n","masturbation","merd0s0","merd0so","merda","merde","merdos0","merdoso","mierda","mign0tta","mignotta","minch1a","minchia","mist","musch1","muschi","n1gger","neger","negr0","negre","negro","nerch1a","nerchia","nigger","orgasm","p00p","p011a","p01la","p0l1a","p0lla","p0mp1n0","p0mp1no","p0mpin0","p0mpino","p0op","p0rca","p0rn","p0rra","p0uff1asse","p0uffiasse","p1p1","p1pi","p1r1a","p1rla","p1sc10","p1sc1o","p1sci0","p1scio","p1sser","pa11e","pa1le","pal1e","palle","pane1e1r0","pane1e1ro","pane1eir0","pane1eiro","panele1r0","panele1ro","paneleir0","paneleiro","patakha","pec0r1na","pec0rina","pecor1na","pecorina","pen1s","pendej0","pendejo","penis","pip1","pipi","pir1a","pirla","pisc10","pisc1o","pisci0","piscio","pisser","po0p","po11a","po1la","pol1a","polla","pomp1n0","pomp1no","pompin0","pompino","poop","porca","porn","porra","pouff1asse","pouffiasse","pr1ck","prick","pussy","put1za","puta","puta1n","putain","pute","putiza","puttana","queca","r0mp1ba11e","r0mp1ba1le","r0mp1bal1e","r0mp1balle","r0mpiba11e","r0mpiba1le","r0mpibal1e","r0mpiballe","rand1","randi","rape","recch10ne","recch1one","recchi0ne","recchione","retard","romp1ba11e","romp1ba1le","romp1bal1e","romp1balle","rompiba11e","rompiba1le","rompibal1e","rompiballe","ruff1an0","ruff1ano","ruffian0","ruffiano","s1ut","sa10pe","sa1aud","sa1ope","sacanagem","sal0pe","salaud","salope","saugnapf","sb0rr0ne","sb0rra","sb0rrone","sbattere","sbatters1","sbattersi","sborr0ne","sborra","sborrone","sc0pare","sc0pata","sch1ampe","sche1se","sche1sse","scheise","scheisse","schlampe","schwachs1nn1g","schwachs1nnig","schwachsinn1g","schwachsinnig","schwanz","scopare","scopata","sexy","sh1t","shit","slut","sp0mp1nare","sp0mpinare","spomp1nare","spompinare","str0nz0","str0nza","str0nzo","stronz0","stronza","stronzo","stup1d","stupid","succh1am1","succh1ami","succhiam1","succhiami","sucker","t0pa","tapette","test1c1e","test1cle","testic1e","testicle","tette","topa","tr01a","tr0ia","tr0mbare","tr1ng1er","tr1ngler","tring1er","tringler","tro1a","troia","trombare","turd","twat","vaffancu10","vaffancu1o","vaffancul0","vaffanculo","vag1na","vagina","verdammt","verga","w1chsen","wank","wichsen","x0ch0ta","x0chota","xana","xoch0ta","xochota","z0cc01a","z0cc0la","z0cco1a","z0ccola","z1z1","z1zi","ziz1","zizi","zocc01a","zocc0la","zocco1a","zoccola"];

const U64_MAX = (1n << 64n) - 1n;
const U32_MASK = 0xffffffffn;
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;

// Deterministic Mulberry32 PRNG (no Math.random, no clock).
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

// ---------------------------------------------------------------------------
// Independent Oracle matching sqids 0.4.2 (src/lib.rs)
// ---------------------------------------------------------------------------
function shuffle(chars) {
  const a = chars.slice();
  const len = a.length;
  for (let i = 0; i < len - 1; i++) {
    const j = len - 1 - i;
    const r = (i * j + a[i].charCodeAt(0) + a[j].charCodeAt(0)) % len;
    const tmp = a[i];
    a[i] = a[r];
    a[r] = tmp;
  }
  return a;
}

function makeSqids(alphabetStr, minLength) {
  const chars = [...alphabetStr];
  const lowerSet = new Set(chars.map((c) => c.toLowerCase()));
  const blocklist = DEFAULT_BLOCKLIST.filter(
    (w) => w.length >= 3 && [...w].every((c) => lowerSet.has(c)),
  );
  const shuffled = shuffle(chars);
  const alphaSet = new Set(shuffled);
  const alphaPos = new Map(shuffled.map((c, i) => [c, i]));

  function isBlocked(id) {
    const low = id.toLowerCase();
    for (const word of blocklist) {
      if (word.length <= low.length) {
        if (low.length <= 3 || word.length <= 3) {
          if (low === word) return true;
        } else if (/[0-9]/.test(word)) {
          if (low.startsWith(word) || low.endsWith(word)) return true;
        } else if (low.includes(word)) {
          return true;
        }
      }
    }
    return false;
  }

  function toId(num, alpha) {
    const base = BigInt(alpha.length);
    const out = [];
    let rem = num;
    while (true) {
      out.push(alpha[Number(rem % base)]);
      rem /= base;
      if (rem === 0n) break;
    }
    out.reverse();
    return out.join('');
  }

  function toNumber(chunk, alpha) {
    const base = BigInt(alpha.length);
    let acc = 0n;
    for (const ch of chunk) {
      const idx = BigInt(alpha.indexOf(ch));
      acc = acc * base + idx;
      if (acc > U64_MAX) return null;
    }
    return acc;
  }

  function encodeImpl(numbers, mask32Offset) {
    if (numbers.length === 0) return '';
    const L = shuffled.length;
    const Lbig = BigInt(L);
    let acc = numbers.length;
    for (let i = 0; i < numbers.length; i++) {
      const v = mask32Offset ? (numbers[i] & U32_MASK) : numbers[i];
      acc += shuffled[Number(v % Lbig)].charCodeAt(0) + i;
    }
    const baseOffset = acc % L;

    for (let increment = 0; increment <= L; increment++) {
      const offset = (baseOffset + increment) % L;
      let alpha = shuffled.slice(offset).concat(shuffled.slice(0, offset));
      const prefix = alpha[0];
      alpha.reverse();
      let id = prefix;
      for (let i = 0; i < numbers.length; i++) {
        id += toId(numbers[i], alpha.slice(1));
        if (i < numbers.length - 1) {
          id += alpha[0];
          alpha = shuffle(alpha);
        }
      }
      if (minLength > id.length) {
        id += alpha[0];
        while (minLength - id.length > 0) {
          alpha = shuffle(alpha);
          const take = Math.min(minLength - id.length, alpha.length);
          id += alpha.slice(0, take).join('');
        }
      }
      if (!isBlocked(id)) return id;
    }
    throw new Error('BlocklistMaxAttempts');
  }

  function decode(id) {
    const ret = [];
    if (id.length === 0) return ret;
    for (const ch of id) {
      if (!alphaSet.has(ch)) return ret;
    }
    const offset = alphaPos.get(id[0]);
    let alpha = shuffled.slice(offset).concat(shuffled.slice(0, offset));
    alpha.reverse();
    let rest = id.slice(1);
    while (rest.length > 0) {
      const sep = alpha[0];
      const parts = rest.split(sep);
      if (parts[0].length === 0) return ret;
      const val = toNumber(parts[0], alpha.slice(1));
      if (val !== null) ret.push(val);
      if (parts.length > 1) alpha = shuffle(alpha);
      rest = parts.slice(1).join(sep);
    }
    return ret;
  }

  return {
    encode64: (nums) => encodeImpl(nums, false),
    encode32: (nums) => encodeImpl(nums, true),
    decode,
    isBlocked,
  };
}

const profiles = [
  makeSqids(DEFAULT_ALPHABET, 0),
  makeSqids(DEFAULT_ALPHABET, 8),
  makeSqids(CUSTOM_ALPHA64, 0),
];

// Verify golden vectors against upstream sqids 0.4.2
if (profiles[0].encode64([1n, 2n, 3n]) !== '86Rf07') throw new Error('golden mismatch 1');
if (profiles[0].encode64([4572721n]) !== 'JExTR') throw new Error('golden mismatch 2');
if (profiles[1].encode64([1n, 2n, 3n]) !== '86Rf07xd') throw new Error('golden mismatch 3');

// Helper: generate u64 compatible with both 64-bit and 32-bit Rust usize in sqids 0.4.2.
// For L=62 profiles (0 and 1), (v >> 32) % 31 === 0 guarantees v % 62 === (v as u32) % 62.
// For L=64 profile (2), 2^32 % 64 === 0, so EVERY u64 (incl. u64::MAX) is identical on 32/64-bit!
function makeU64ForProfile(profile, kind, rng) {
  if (kind === 0) {
    // Small IDs 0..1000
    return BigInt(rng() % 1001);
  }
  if (kind === 1) {
    // Medium 32-bit IDs (incl. Unix second timestamps ~1.7e9)
    return 1_700_000_000n + BigInt(rng() % 100_000_000);
  }
  if (kind === 2) {
    // Realistic Unix millisecond timestamps (~1.60e12..1.86e12)
    if (profile === 2) {
      return 1_700_000_000_000n + (BigInt(rng()) * 1000n) % 100_000_000_000n;
    }
    const hiChoices = [372n, 403n, 434n]; // all multiples of 31 -> 1.60e12, 1.73e12, 1.86e12
    const hi = hiChoices[rng() % hiChoices.length];
    return (hi << 32n) | BigInt(rng());
  }
  if (kind === 3) {
    // 64-bit random hashes / snowflakes
    const lo = BigInt(rng());
    if (profile === 2) {
      const hi = BigInt(rng());
      return (hi << 32n) | lo;
    }
    // hi = 31 * k in 0..u32::MAX -> full 64-bit range up to 0xFFFF_FFFC_FFFF_FFFF
    const maxK = 138_547_332; // floor(0xFFFFFFFF / 31)
    const hi = BigInt((rng() % (maxK + 1)) * 31);
    return (hi << 32n) | lo;
  }
  // Edge values: 0, 1, u32::MAX, 2^53-1 (profile 2), u64::MAX (profile 2), near-u64::MAX (profiles 0/1)
  if (profile === 2) {
    const edges = [0n, 1n, 4_294_967_295n, 9_007_199_254_740_991n, (1n << 63n) - 1n, U64_MAX - 1n, U64_MAX];
    return edges[rng() % edges.length];
  }
  const hiMax = BigInt(138_547_332 * 31); // 0xFFFF_FFFC
  const edges = [
    0n,
    1n,
    4_572_721n, // triggers default blocklist ("aho1e" -> "JExTR")
    4_294_967_295n,
    (31n << 32n) | 0xffffffffn,
    (hiMax << 32n) | 0xfffffffen,
    (hiMax << 32n) | 0xffffffffn,
  ];
  return edges[rng() % edges.length];
}

// Discover concrete tuples that actually collide with DEFAULT_BLOCKLIST on profile 0!
const blocklistHits = [
  [4_572_721n], // "aho1e" -> "JExTR"
];
// Also add known words from DEFAULT_BLOCKLIST decoded by profile 0 so encode triggers re-generation!
for (const word of ['aho1e', '0rgasm', 'b00b', 'c0ck', 'd1ck', 'f0da', 'fuck', 'p0rn', 'sh1t', 's1ut', 'cunt', 'anal', 'ass', 'cum', 'fag', 'g00', 'goo', 'boob', 'poop', 'porn', 'sexy', 'shit', 'slut', 'turd', 'wank', 'puta', 'merda', 'bosta', 'caralho', 'idiot', 'retard', 'stupid']) {
  const dec = profiles[0].decode(word);
  if (dec.length >= 1 && dec.length <= 6) {
    // Check 32-bit compatibility
    if (dec.every((v) => ((v >> 32n) % 31n) === 0n)) {
      blocklistHits.push(dec);
    }
  }
}

const rng = mulberry32(0x2855_91d5);
const records = [];

// 1. Seed curated blocklist collision tuples + boundary tuples first
for (const tup of blocklistHits) {
  records.push({ profile: 0, nums: tup });
  records.push({ profile: 1, nums: tup });
}
// Curated u64::MAX + multi-number tuples on profile 2 (64-char alphabet)
records.push({ profile: 2, nums: [U64_MAX] });
records.push({ profile: 2, nums: [0n, 1n, 2n, 3n, 9_007_199_254_740_991n, U64_MAX] });
records.push({ profile: 2, nums: [U64_MAX, U64_MAX - 1n, (1n << 63n), 1_735_689_600_000n, 42n, 0n] });
records.push({ profile: 0, nums: [1n, 2n, 3n] });
records.push({ profile: 1, nums: [1n, 2n, 3n] });

// Weighted arity table (1..=6) targeting ~170 KiB total fixture size for 4,000 tuples
// Avg arity = (1+2+3+4+4+5+5+5+5+6+6+6+6+6+6+6+6+6+6+6) / 20 = 5.05 -> ~170 KiB
const ARITY_TABLE = [1, 2, 3, 4, 4, 5, 5, 5, 5, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6];

// Profile distribution: 45% profile 0 (default), 30% profile 1 (min_length=8), 25% profile 2 (custom 64-char)
function pickProfile() {
  const r = rng() % 20;
  if (r < 9) return 0;
  if (r < 15) return 1;
  return 2;
}

while (records.length < TOTAL_TUPLES) {
  const profile = pickProfile();
  const arity = ARITY_TABLE[rng() % ARITY_TABLE.length];
  const nums = [];
  for (let j = 0; j < arity; j++) {
    const kind = rng() % 5;
    nums.push(makeU64ForProfile(profile, kind, rng));
  }
  records.push({ profile, nums });
}

// Deterministic Fisher-Yates shuffle
for (let i = records.length - 1; i > 0; i--) {
  const j = rng() % (i + 1);
  const tmp = records[i];
  records[i] = records[j];
  records[j] = tmp;
}

// Serialize "SQD1" binary fixture
let totalNumbers = 0;
for (const r of records) totalNumbers += r.nums.length;
const totalBytes = 16 + records.length * 2 + totalNumbers * 8;
const buf = Buffer.alloc(totalBytes);
buf.write('SQD1', 0, 4, 'ascii');
buf.writeUInt32LE(records.length, 4);
buf.writeUInt32LE(totalNumbers, 8);
buf.writeUInt32LE(0, 12);

let off = 16;
for (const r of records) {
  buf[off++] = r.profile;
  buf[off++] = r.nums.length;
  for (const v of r.nums) {
    buf.writeBigUInt64LE(v, off);
    off += 8;
  }
}
if (off !== totalBytes) throw new Error('serialization offset mismatch');

// Compute independent FNV-1a 64-bit checksum and prove 64-bit == 32-bit parity on EVERY record!
const MASK64 = 0xffffffffffffffffn;
const mix = (h, v) => ((h ^ v) * FNV_PRIME) & MASK64;
function foldBytes(h, str) {
  for (let i = 0; i < str.length; i++) {
    h = ((h ^ BigInt(str.charCodeAt(i))) * FNV_PRIME) & MASK64;
  }
  return h;
}

let h = FNV_OFFSET;
let pCounts = [0, 0, 0];
let blCollisions = 0;
for (let idx = 0; idx < records.length; idx++) {
  const { profile, nums } = records[idx];
  pCounts[profile]++;
  const sq = profiles[profile];
  const id64 = sq.encode64(nums);
  const id32 = sq.encode32(nums);
  if (id64 !== id32) {
    throw new Error(`32/64-bit Rust parity mismatch at record ${idx} (profile ${profile}): ${id64} vs ${id32}`);
  }
  if (sq.isBlocked(id64)) {
    throw new Error(`blocked output at record ${idx}: ${id64}`);
  }
  // Check if default blocklist re-generated the ID (increment > 0)
  const dec = sq.decode(id64);
  if (dec.length !== nums.length) throw new Error(`decode len mismatch at ${idx}`);
  for (let j = 0; j < nums.length; j++) {
    if (dec[j] !== nums[j]) throw new Error(`decode value mismatch at ${idx}[${j}]`);
  }
  if (idx < 60 && nums.length === 1 && nums[0] === 4572721n) blCollisions++;

  h = mix(h, BigInt(profile));
  h = mix(h, BigInt(id64.length));
  h = foldBytes(h, id64);
  h = mix(h, BigInt(dec.length));
  for (const v of dec) {
    h = mix(h, v);
  }
}
h = mix(h, BigInt(records.length));
h = mix(h, BigInt(totalNumbers));
if (h === REJECTED) h ^= 1n;

writeFileSync(OUT_PATH, buf);
const sha = createHash('sha256').update(buf).digest('hex');
console.log(`Wrote ${OUT_PATH}: ${buf.length} bytes (${(buf.length / 1024).toFixed(2)} KiB)`);
console.log(`SHA-256: ${sha}`);
console.log(`Tuples: ${records.length} (profiles: p0=${pCounts[0]}, p1=${pCounts[1]}, p2=${pCounts[2]}), total u64s: ${totalNumbers}`);
console.log(`Blocklist collision triggers seeded: ${blocklistHits.length} unique tuples (x2 profiles = ${blocklistHits.length * 2} records)`);
console.log(`Oracle FNV-1a checksum: 0x${h.toString(16).padStart(16, '0')} (${h.toString()})`);
