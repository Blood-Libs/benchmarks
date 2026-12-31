#!/usr/bin/env node
// Deterministic BIP-0039 benchmark fixture generator & independent FNV-1a oracle.
// Generates compact "B391" binary bundle containing:
//   - Phase 1: 1,500 entropies across all 5 BIP-39 sizes (128/160/192/224/256 bits)
//              for entropy -> mnemonic -> format -> parse -> validate -> round-trip,
//              plus 150 corrupted-checksum phrases (10%) to exercise checksum rejection.
//   - Phase 2: 8 mnemonics (12/15/18/21/24 words) x varied passphrases (empty, short,
//              104B pad-boundary, 140B multi-block) for full 2,048-round PBKDF2-HMAC-SHA512.
// Zero Math.random(), zero wall-clock timestamps -> 100% bit-identical across runs.

import { createHash, pbkdf2Sync } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const PHASE1_COUNT = 1500;
const PHASE2_COUNT = 8;
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

// Official Bitcoin BIP-0039 English 2,048-word list
const WORD_CHUNKS = [
  'abandon ability able about above absent absorb abstract absurd abuse access accident account accuse achieve acid',
  'acoustic acquire across act action actor actress actual adapt add addict address adjust admit adult advance',
  'advice aerobic affair afford afraid again age agent agree ahead aim air airport aisle alarm album',
  'alcohol alert alien all alley allow almost alone alpha already also alter always amateur amazing among',
  'amount amused analyst anchor ancient anger angle angry animal ankle announce annual another answer antenna antique',
  'anxiety any apart apology appear apple approve april arch arctic area arena argue arm armed armor',
  'army around arrange arrest arrive arrow art artefact artist artwork ask aspect assault asset assist assume',
  'asthma athlete atom attack attend attitude attract auction audit august aunt author auto autumn average avocado',
  'avoid awake aware away awesome awful awkward axis baby bachelor bacon badge bag balance balcony ball',
  'bamboo banana banner bar barely bargain barrel base basic basket battle beach bean beauty because become',
  'beef before begin behave behind believe below belt bench benefit best betray better between beyond bicycle',
  'bid bike bind biology bird birth bitter black blade blame blanket blast bleak bless blind blood',
  'blossom blouse blue blur blush board boat body boil bomb bone bonus book boost border boring',
  'borrow boss bottom bounce box boy bracket brain brand brass brave bread breeze brick bridge brief',
  'bright bring brisk broccoli broken bronze broom brother brown brush bubble buddy budget buffalo build bulb',
  'bulk bullet bundle bunker burden burger burst bus business busy butter buyer buzz cabbage cabin cable',
  'cactus cage cake call calm camera camp can canal cancel candy cannon canoe canvas canyon capable',
  'capital captain car carbon card cargo carpet carry cart case cash casino castle casual cat catalog',
  'catch category cattle caught cause caution cave ceiling celery cement census century cereal certain chair chalk',
  'champion change chaos chapter charge chase chat cheap check cheese chef cherry chest chicken chief child',
  'chimney choice choose chronic chuckle chunk churn cigar cinnamon circle citizen city civil claim clap clarify',
  'claw clay clean clerk clever click client cliff climb clinic clip clock clog close cloth cloud',
  'clown club clump cluster clutch coach coast coconut code coffee coil coin collect color column combine',
  'come comfort comic common company concert conduct confirm congress connect consider control convince cook cool copper',
  'copy coral core corn correct cost cotton couch country couple course cousin cover coyote crack cradle',
  'craft cram crane crash crater crawl crazy cream credit creek crew cricket crime crisp critic crop',
  'cross crouch crowd crucial cruel cruise crumble crunch crush cry crystal cube culture cup cupboard curious',
  'current curtain curve cushion custom cute cycle dad damage damp dance danger daring dash daughter dawn',
  'day deal debate debris decade december decide decline decorate decrease deer defense define defy degree delay',
  'deliver demand demise denial dentist deny depart depend deposit depth deputy derive describe desert design desk',
  'despair destroy detail detect develop device devote diagram dial diamond diary dice diesel diet differ digital',
  'dignity dilemma dinner dinosaur direct dirt disagree discover disease dish dismiss disorder display distance divert divide',
  'divorce dizzy doctor document dog doll dolphin domain donate donkey donor door dose double dove draft',
  'dragon drama drastic draw dream dress drift drill drink drip drive drop drum dry duck dumb',
  'dune during dust dutch duty dwarf dynamic eager eagle early earn earth easily east easy echo',
  'ecology economy edge edit educate effort egg eight either elbow elder electric elegant element elephant elevator',
  'elite else embark embody embrace emerge emotion employ empower empty enable enact end endless endorse enemy',
  'energy enforce engage engine enhance enjoy enlist enough enrich enroll ensure enter entire entry envelope episode',
  'equal equip era erase erode erosion error erupt escape essay essence estate eternal ethics evidence evil',
  'evoke evolve exact example excess exchange excite exclude excuse execute exercise exhaust exhibit exile exist exit',
  'exotic expand expect expire explain expose express extend extra eye eyebrow fabric face faculty fade faint',
  'faith fall false fame family famous fan fancy fantasy farm fashion fat fatal father fatigue fault',
  'favorite feature february federal fee feed feel female fence festival fetch fever few fiber fiction field',
  'figure file film filter final find fine finger finish fire firm first fiscal fish fit fitness',
  'fix flag flame flash flat flavor flee flight flip float flock floor flower fluid flush fly',
  'foam focus fog foil fold follow food foot force forest forget fork fortune forum forward fossil',
  'foster found fox fragile frame frequent fresh friend fringe frog front frost frown frozen fruit fuel',
  'fun funny furnace fury future gadget gain galaxy gallery game gap garage garbage garden garlic garment',
  'gas gasp gate gather gauge gaze general genius genre gentle genuine gesture ghost giant gift giggle',
  'ginger giraffe girl give glad glance glare glass glide glimpse globe gloom glory glove glow glue',
  'goat goddess gold good goose gorilla gospel gossip govern gown grab grace grain grant grape grass',
  'gravity great green grid grief grit grocery group grow grunt guard guess guide guilt guitar gun',
  'gym habit hair half hammer hamster hand happy harbor hard harsh harvest hat have hawk hazard',
  'head health heart heavy hedgehog height hello helmet help hen hero hidden high hill hint hip',
  'hire history hobby hockey hold hole holiday hollow home honey hood hope horn horror horse hospital',
  'host hotel hour hover hub huge human humble humor hundred hungry hunt hurdle hurry hurt husband',
  'hybrid ice icon idea identify idle ignore ill illegal illness image imitate immense immune impact impose',
  'improve impulse inch include income increase index indicate indoor industry infant inflict inform inhale inherit initial',
  'inject injury inmate inner innocent input inquiry insane insect inside inspire install intact interest into invest',
  'invite involve iron island isolate issue item ivory jacket jaguar jar jazz jealous jeans jelly jewel',
  'job join joke journey joy judge juice jump jungle junior junk just kangaroo keen keep ketchup',
  'key kick kid kidney kind kingdom kiss kit kitchen kite kitten kiwi knee knife knock know',
  'lab label labor ladder lady lake lamp language laptop large later latin laugh laundry lava law',
  'lawn lawsuit layer lazy leader leaf learn leave lecture left leg legal legend leisure lemon lend',
  'length lens leopard lesson letter level liar liberty library license life lift light like limb limit',
  'link lion liquid list little live lizard load loan lobster local lock logic lonely long loop',
  'lottery loud lounge love loyal lucky luggage lumber lunar lunch luxury lyrics machine mad magic magnet',
  'maid mail main major make mammal man manage mandate mango mansion manual maple marble march margin',
  'marine market marriage mask mass master match material math matrix matter maximum maze meadow mean measure',
  'meat mechanic medal media melody melt member memory mention menu mercy merge merit merry mesh message',
  'metal method middle midnight milk million mimic mind minimum minor minute miracle mirror misery miss mistake',
  'mix mixed mixture mobile model modify mom moment monitor monkey monster month moon moral more morning',
  'mosquito mother motion motor mountain mouse move movie much muffin mule multiply muscle museum mushroom music',
  'must mutual myself mystery myth naive name napkin narrow nasty nation nature near neck need negative',
  'neglect neither nephew nerve nest net network neutral never news next nice night noble noise nominee',
  'noodle normal north nose notable note nothing notice novel now nuclear number nurse nut oak obey',
  'object oblige obscure observe obtain obvious occur ocean october odor off offer office often oil okay',
  'old olive olympic omit once one onion online only open opera opinion oppose option orange orbit',
  'orchard order ordinary organ orient original orphan ostrich other outdoor outer output outside oval oven over',
  'own owner oxygen oyster ozone pact paddle page pair palace palm panda panel panic panther paper',
  'parade parent park parrot party pass patch path patient patrol pattern pause pave payment peace peanut',
  'pear peasant pelican pen penalty pencil people pepper perfect permit person pet phone photo phrase physical',
  'piano picnic picture piece pig pigeon pill pilot pink pioneer pipe pistol pitch pizza place planet',
  'plastic plate play please pledge pluck plug plunge poem poet point polar pole police pond pony',
  'pool popular portion position possible post potato pottery poverty powder power practice praise predict prefer prepare',
  'present pretty prevent price pride primary print priority prison private prize problem process produce profit program',
  'project promote proof property prosper protect proud provide public pudding pull pulp pulse pumpkin punch pupil',
  'puppy purchase purity purpose purse push put puzzle pyramid quality quantum quarter question quick quit quiz',
  'quote rabbit raccoon race rack radar radio rail rain raise rally ramp ranch random range rapid',
  'rare rate rather raven raw razor ready real reason rebel rebuild recall receive recipe record recycle',
  'reduce reflect reform refuse region regret regular reject relax release relief rely remain remember remind remove',
  'render renew rent reopen repair repeat replace report require rescue resemble resist resource response result retire',
  'retreat return reunion reveal review reward rhythm rib ribbon rice rich ride ridge rifle right rigid',
  'ring riot ripple risk ritual rival river road roast robot robust rocket romance roof rookie room',
  'rose rotate rough round route royal rubber rude rug rule run runway rural sad saddle sadness',
  'safe sail salad salmon salon salt salute same sample sand satisfy satoshi sauce sausage save say',
  'scale scan scare scatter scene scheme school science scissors scorpion scout scrap screen script scrub sea',
  'search season seat second secret section security seed seek segment select sell seminar senior sense sentence',
  'series service session settle setup seven shadow shaft shallow share shed shell sheriff shield shift shine',
  'ship shiver shock shoe shoot shop short shoulder shove shrimp shrug shuffle shy sibling sick side',
  'siege sight sign silent silk silly silver similar simple since sing siren sister situate six size',
  'skate sketch ski skill skin skirt skull slab slam sleep slender slice slide slight slim slogan',
  'slot slow slush small smart smile smoke smooth snack snake snap sniff snow soap soccer social',
  'sock soda soft solar soldier solid solution solve someone song soon sorry sort soul sound soup',
  'source south space spare spatial spawn speak special speed spell spend sphere spice spider spike spin',
  'spirit split spoil sponsor spoon sport spot spray spread spring spy square squeeze squirrel stable stadium',
  'staff stage stairs stamp stand start state stay steak steel stem step stereo stick still sting',
  'stock stomach stone stool story stove strategy street strike strong struggle student stuff stumble style subject',
  'submit subway success such sudden suffer sugar suggest suit summer sun sunny sunset super supply supreme',
  'sure surface surge surprise surround survey suspect sustain swallow swamp swap swarm swear sweet swift swim',
  'swing switch sword symbol symptom syrup system table tackle tag tail talent talk tank tape target',
  'task taste tattoo taxi teach team tell ten tenant tennis tent term test text thank that',
  'theme then theory there they thing this thought three thrive throw thumb thunder ticket tide tiger',
  'tilt timber time tiny tip tired tissue title toast tobacco today toddler toe together toilet token',
  'tomato tomorrow tone tongue tonight tool tooth top topic topple torch tornado tortoise toss total tourist',
  'toward tower town toy track trade traffic tragic train transfer trap trash travel tray treat tree',
  'trend trial tribe trick trigger trim trip trophy trouble truck true truly trumpet trust truth try',
  'tube tuition tumble tuna tunnel turkey turn turtle twelve twenty twice twin twist two type typical',
  'ugly umbrella unable unaware uncle uncover under undo unfair unfold unhappy uniform unique unit universe unknown',
  'unlock until unusual unveil update upgrade uphold upon upper upset urban urge usage use used useful',
  'useless usual utility vacant vacuum vague valid valley valve van vanish vapor various vast vault vehicle',
  'velvet vendor venture venue verb verify version very vessel veteran viable vibrant vicious victory video view',
  'village vintage violin virtual virus visa visit visual vital vivid vocal voice void volcano volume vote',
  'voyage wage wagon wait walk wall walnut want warfare warm warrior wash wasp waste water wave',
  'way wealth weapon wear weasel weather web wedding weekend weird welcome west wet whale what wheat',
  'wheel when where whip whisper wide width wife wild will win window wine wing wink winner',
  'winter wire wisdom wise wish witness wolf woman wonder wood wool word work world worry worth',
  'wrap wreck wrestle wrist write wrong yard year yellow you young youth zebra zero zone zoo',
];
const WORDS = WORD_CHUNKS.join(' ').split(' ');
if (WORDS.length !== 2048) throw new Error('invalid wordlist length: ' + WORDS.length);
const wlSha = createHash('sha256').update(WORDS.join('\n') + '\n').digest('hex');
if (wlSha !== '2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda') {
  throw new Error('wordlist sha256 mismatch: ' + wlSha);
}
const WORD_MAP = new Map(WORDS.map((w, i) => [w, i]));

// Deterministic SplitMix64 PRNG (fixed seed)
let rngState = 0x2720_b139_4eed_c0den;
function nextU64() {
  rngState = (rngState + 0x9e3779b97f4a7c15n) & MASK64;
  let z = rngState;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
  return (z ^ (z >> 31n)) & MASK64;
}

function randomBytesDet(len) {
  const buf = Buffer.allocUnsafe(len);
  let i = 0;
  while (i < len) {
    let v = nextU64();
    for (let k = 0; k < 8 && i < len; k++, i++) {
      buf[i] = Number((v >> BigInt(k * 8)) & 0xffn);
    }
  }
  return buf;
}

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, bytes) {
  let acc = h;
  for (let i = 0; i < bytes.length; i++) {
    acc = ((acc ^ BigInt(bytes[i])) * FNV_PRIME) & MASK64;
  }
  return acc;
}

function entropyToIndices(ent) {
  const digest = createHash('sha256').update(ent).digest();
  const csBits = ent.length / 4;
  const csVal = digest[0] >> (8 - csBits);
  const indices = [];
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < ent.length; i++) {
    acc = (acc << 8) | ent[i];
    bits += 8;
    while (bits >= 11) {
      bits -= 11;
      indices.push((acc >> bits) & 0x7ff);
    }
  }
  indices.push(((acc << csBits) | csVal) & 0x7ff);
  return { indices, checksum: csVal };
}

function parseAndVerify(phraseBuf) {
  const parts = phraseBuf.toString('utf8').trim().split(/\s+/);
  const count = parts.length;
  if (![12, 15, 18, 21, 24].includes(count)) return { ok: false, err: 'bad_count' };
  const indices = [];
  for (let i = 0; i < count; i++) {
    const idx = WORD_MAP.get(parts[i]);
    if (idx === undefined) return { ok: false, err: 'unknown' };
    indices.push(idx);
  }
  const entLen = (count / 3) * 4;
  const csBits = count / 3;
  const ent = Buffer.allocUnsafe(entLen);
  let acc = 0;
  let bits = 0;
  let ei = 0;
  for (let i = 0; i < count; i++) {
    acc = (acc << 11) | indices[i];
    bits += 11;
    while (bits >= 8 && ei < entLen) {
      bits -= 8;
      ent[ei++] = (acc >> bits) & 0xff;
    }
  }
  const gotCs = acc & ((1 << bits) - 1);
  const digest = createHash('sha256').update(ent).digest();
  const expectedCs = digest[0] >> (8 - csBits);
  if (gotCs !== expectedCs) return { ok: false, err: 'invalid_checksum' };
  return { ok: true, count, checksum: gotCs, ent };
}

// Build "B391" binary bundle
const chunks = [];
const header = Buffer.alloc(12);
header.write('B391', 0, 4, 'ascii');
header.writeUInt32LE(PHASE1_COUNT, 4);
header.writeUInt32LE(PHASE2_COUNT, 8);
chunks.push(header);

const ENT_SIZES = [16, 20, 24, 28, 32];

// Phase 1: 1,500 entropies (300 per BIP-39 width), 10% also paired with corrupted-checksum phrase
const phase1Items = [];
for (let i = 0; i < PHASE1_COUNT; i++) {
  const entLen = ENT_SIZES[i % ENT_SIZES.length];
  const ent = randomBytesDet(entLen);
  const corrupt = (i % 10 === 9) ? 1 : 0;
  let badPhraseBuf = null;
  if (corrupt === 1) {
    const { indices } = entropyToIndices(ent);
    const badIndices = indices.slice();
    badIndices[badIndices.length - 1] ^= 1; // guaranteed checksum bit flip, still valid word
    badPhraseBuf = Buffer.from(badIndices.map(idx => WORDS[idx]).join(' '), 'ascii');
  }
  const meta = Buffer.from([entLen, corrupt]);
  chunks.push(meta, ent);
  if (corrupt === 1) {
    const blen = Buffer.alloc(2);
    blen.writeUInt16LE(badPhraseBuf.length, 0);
    chunks.push(blen, badPhraseBuf);
  }
  phase1Items.push({ ent, corrupt, badPhraseBuf });
}

// Phase 2: 8 diverse mnemonics (12..24 words) x varied passphrases for PBKDF2-HMAC-SHA512
const PHASE2_CASES = [
  {
    phrase: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
    pass: 'TREZOR',
  },
  {
    phrase: 'legal winner thank year wave sausage worth useful legal winner thank yellow',
    pass: '',
  },
  {
    phrase: 'idea broom neck address bench neck under melody item mercy hand trick you thing airport',
    pass: 'satoshi-nakamoto-2009',
  },
  {
    phrase: 'gravity machine north sort system female filter attitude volume fold club stay feature office ecology stable narrow fog',
    pass: 'bip39-bench-pass-42',
  },
  {
    phrase: 'nephew direct record mask endorse hobby city burger reject window thought infant coil plate armed all thrive fragile nation account someone',
    pass: 'x'.repeat(104), // 8 + 104 + 4 = 116B -> 2-block SHA-512 pad boundary
  },
  {
    phrase: 'hamster diagram private dutch cause delay private meat slide toddler razor book happy fancy gospel tennis maple dilemma loan word shrug inflict delay length',
    pass: 'TREZOR',
  },
  {
    phrase: 'void come effort suffer camp survey warrior heavy shoot primary clutch crush open amazing screen patrol group space point ten exist slush involve unfold',
    pass: 'p'.repeat(140), // > 128B multi-block salt + > 128B HMAC key
  },
  {
    phrase: 'panda eyebrow bullet gorilla call smoke muffin taste mesh discover soft ostrich alcohol speed nation flash devote level hobby quick inner drive ghost inside',
    pass: 'cold-storage-multisig-v2',
  },
];
if (PHASE2_CASES.length !== PHASE2_COUNT) throw new Error('phase2 count mismatch');

for (const c of PHASE2_CASES) {
  const pb = Buffer.from(c.phrase, 'ascii');
  const ps = Buffer.from(c.pass, 'utf8');
  const l1 = Buffer.alloc(2);
  l1.writeUInt16LE(pb.length, 0);
  const l2 = Buffer.alloc(2);
  l2.writeUInt16LE(ps.length, 0);
  chunks.push(l1, pb, l2, ps);
}

const fixture = Buffer.concat(chunks);
writeFileSync(OUT_PATH, fixture);

// Independent JS reference oracle reproducing one_call(fixture) bit-for-bit
function oracleOneCall(data) {
  if (data.length < 12 || data.subarray(0, 4).toString('ascii') !== 'B391') return REJECTED;
  const p1Count = data.readUInt32LE(4);
  const p2Count = data.readUInt32LE(8);
  let pos = 12;
  let h = FNV_OFFSET;
  let corruptRejected = 0n;

  for (let i = 0; i < p1Count; i++) {
    if (pos + 2 > data.length) return REJECTED;
    const entLen = data[pos];
    const corrupt = data[pos + 1];
    pos += 2;
    if (pos + entLen > data.length) return REJECTED;
    const ent = data.subarray(pos, pos + entLen);
    pos += entLen;

    const { indices, checksum } = entropyToIndices(ent);
    const phraseBuf = Buffer.from(indices.map(idx => WORDS[idx]).join(' '), 'ascii');
    h = mix(h, indices.length);
    h = mix(h, checksum);
    h = mix(h, phraseBuf.length);
    h = foldBytes(h, phraseBuf);

    const parsed = parseAndVerify(phraseBuf);
    if (!parsed.ok || parsed.ent.length !== ent.length || !parsed.ent.equals(ent)) {
      return REJECTED;
    }
    h = mix(h, parsed.checksum);
    h = foldBytes(h, parsed.ent);

    if (corrupt === 1) {
      if (pos + 2 > data.length) return REJECTED;
      const badLen = data.readUInt16LE(pos);
      pos += 2;
      if (pos + badLen > data.length) return REJECTED;
      const badBuf = data.subarray(pos, pos + badLen);
      pos += badLen;
      const badRes = parseAndVerify(badBuf);
      if (badRes.ok || badRes.err !== 'invalid_checksum') return REJECTED;
      corruptRejected += 1n;
      h = mix(h, 0xc5e1n);
      h = mix(h, badLen);
    } else if (corrupt !== 0) {
      return REJECTED;
    }
  }

  for (let j = 0; j < p2Count; j++) {
    if (pos + 2 > data.length) return REJECTED;
    const plen = data.readUInt16LE(pos);
    pos += 2;
    if (pos + plen > data.length) return REJECTED;
    const pbuf = data.subarray(pos, pos + plen);
    pos += plen;
    if (pos + 2 > data.length) return REJECTED;
    const passLen = data.readUInt16LE(pos);
    pos += 2;
    if (pos + passLen > data.length) return REJECTED;
    const passBuf = data.subarray(pos, pos + passLen);
    pos += passLen;

    const parsed = parseAndVerify(pbuf);
    if (!parsed.ok) return REJECTED;
    const salt = Buffer.concat([Buffer.from('mnemonic', 'ascii'), passBuf]);
    const seed = pbkdf2Sync(pbuf, salt, 2048, 64, 'sha512');
    h = mix(h, parsed.count);
    h = mix(h, parsed.checksum);
    h = mix(h, passLen);
    h = foldBytes(h, seed);
  }

  if (pos !== data.length) return REJECTED;
  h = mix(h, p1Count);
  h = mix(h, p2Count);
  h = mix(h, corruptRejected);
  return h === REJECTED ? (h ^ 1n) : h;
}

const sha256 = createHash('sha256').update(fixture).digest('hex');
const oracle = oracleOneCall(fixture);
if (oracle === REJECTED) throw new Error('oracle returned REJECTED!');
console.log(`fixture.bin: ${fixture.length} bytes  sha256=${sha256}`);
console.log(`oracle FNV-1a: hex=0x${oracle.toString(16).padStart(16, '0')}  dec=${oracle.toString(10)}`);
