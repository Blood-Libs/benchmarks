#!/usr/bin/env node
// Deterministic HL7 v2.5.1 clinical message benchmark fixture generator for 91-hl7-v2.
// Format: NUL-separated (0x00) UTF-8 HL7 v2.5.1 messages (no trailing NUL).
// Segments within each message are separated by canonical CR (\r), with no trailing CR.
// Covers ADT^A01, ORU^R01, and ORM^O01 with MSH, EVN, PID, PV1, ORC, OBR, OBX, DG1, NTE,
// repetitions (~), components (^), subcomponents (&), empty fields, and standard HL7 escapes.
// Pure deterministic Mulberry32 PRNG — zero Math.random(), zero wall-clock reads.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(0x91484c37);
const randInt = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
const pick = (arr) => arr[Math.floor(rng() * arr.length)];
const pad = (n, w) => String(n).padStart(w, '0');

const APPS = ['EPIC_EHR', 'CERNER_MILL', 'MEDITECH', 'LAB_LIS', 'RAD_RIS', 'PHARM_SYS'];
const FACILITIES = ['MAIN_HOSP', 'NORTH_CLINIC', 'CARDIO_CTR', 'TRAUMA_WEST', 'METRO_LAB'];
const LAST_NAMES = [
  'SILVA', 'SANTOS', 'OLIVEIRA', 'DOE', 'MILLER', 'CHEN', 'PATEL', 'KOVACS',
  'SATO', 'ALMEIDA', 'RODRIGUEZ', 'WEBER', 'DUBOIS', 'ROSSI', 'KIM', 'NOVAK',
];
const FIRST_NAMES = [
  'MARIA', 'JOAO', 'ANA', 'CARLOS', 'JANE', 'JOHN', 'PRIYA', 'LIAM',
  'SOFIA', 'LUCAS', 'ELENA', 'MARCUS', 'HANNA', 'YUKI', 'MATEO', 'CLAIRE',
];
const MIDDLE = ['A', 'B', 'C', 'D', 'E', 'J', 'L', 'M', 'R', 'S'];
const CITIES = ['SAO PAULO', 'BOSTON', 'AUSTIN', 'SEATTLE', 'CHICAGO', 'DENVER'];
const STATES = ['SP', 'MA', 'TX', 'WA', 'IL', 'CO'];
const DOCTORS = [
  '1042^HOUSE^GREGORY^M^^^DR',
  '2088^GREY^MEREDITH^E^^^DR',
  '3115^WILSON^JAMES^R^^^DR',
  '4290^SANTOS^CLARA^L^^^DR',
  '5012^TANAKA^KENJI^T^^^DR',
];
const WARDS = ['ICU^101^A', 'CARD^204^B', 'MED^312^A', 'ER^014^1', 'SURG^410^C'];

const LAB_TESTS = [
  { code: '718-7', name: 'Hemoglobin', unit: 'g/dL', lo: 12.0, hi: 16.0, ref: '12.0-16.0' },
  { code: '6690-2', name: 'Leukocytes', unit: '10*3/uL', lo: 4.5, hi: 11.0, ref: '4.5-11.0' },
  { code: '777-3', name: 'Platelets', unit: '10*3/uL', lo: 150, hi: 400, ref: '150-400' },
  { code: '2345-7', name: 'Glucose', unit: 'mg/dL', lo: 70, hi: 99, ref: '70-99' },
  { code: '2160-0', name: 'Creatinine', unit: 'mg/dL', lo: 0.7, hi: 1.3, ref: '0.7-1.3' },
  { code: '2951-2', name: 'Sodium', unit: 'mmol/L', lo: 136, hi: 145, ref: '136-145' },
  { code: '2823-3', name: 'Potassium', unit: 'mmol/L', lo: 3.5, hi: 5.1, ref: '3.5-5.1' },
  { code: '1742-6', name: 'ALT', unit: 'U/L', lo: 7, hi: 56, ref: '7-56' },
  { code: '1920-8', name: 'AST', unit: 'U/L', lo: 10, hi: 40, ref: '10-40' },
  { code: '4548-4', name: 'Hemoglobin A1c', unit: '%', lo: 4.0, hi: 5.6, ref: '4.0-5.6' },
];

const PANELS = [
  '58410-2^CBC Panel^LN',
  '24323-8^Comprehensive Metabolic Panel^LN',
  '24331-1^Lipid Panel^LN',
  '57021-8^CBC W Auto Differential^LN',
  '24356-8^Urinalysis Complete^LN',
];

const DIAGNOSES = [
  'I10^Essential hypertension^ICD10',
  'E11.9^Type 2 diabetes mellitus without complications^ICD10',
  'J18.9^Pneumonia unspecified organism^ICD10',
  'R07.9^Chest pain unspecified^ICD10',
  'N39.0^Urinary tract infection^ICD10',
];

// ASCII-only text notes exercising standard HL7 escape sequences (\F\, \S\, \T\, \R\, \E\, \X0A\).
const ESCAPED_NOTES = [
  'Verified A\\T\\B specimen \\F\\ ratio 2\\S\\1 \\R\\ repeat OK',
  'Ref path C:\\E\\LAB\\E\\2026 \\F\\ checked by tech\\X0A\\No hemolysis detected',
  'Delta check passed\\F\\ prior 12.4\\S\\current 13.8 \\T\\ stable',
  'Fasting sample confirmed \\R\\ note: A\\T\\B\\F\\C\\E\\D',
  'Critical callback logged\\X0A\\Attending notified \\F\\ action: repeat in 4h',
];

function makeTimestamp(idx) {
  const day = 1 + (idx % 28);
  const hour = (idx * 7) % 24;
  const min = (idx * 13) % 60;
  const sec = (idx * 19) % 60;
  return `202612${pad(day, 2)}${pad(hour, 2)}${pad(min, 2)}${pad(sec, 2)}`;
}

function makePid(idx) {
  const mrn = `MRN-${pad(10000 + idx * 17, 6)}`;
  const ssn = `${pad(100 + (idx % 899), 3)}-${pad(10 + (idx % 89), 2)}-${pad(1000 + (idx * 31) % 8999, 4)}`;
  const ext = `EXT${pad(idx, 5)}`;
  const last = pick(LAST_NAMES);
  const first = pick(FIRST_NAMES);
  const mid = pick(MIDDLE);
  const dob = `${randInt(1945, 2008)}${pad(randInt(1, 12), 2)}${pad(randInt(1, 28), 2)}`;
  const sex = idx % 2 === 0 ? 'F' : 'M';
  const cityIdx = idx % CITIES.length;
  const addr = `${100 + idx * 3} MAIN ST^APT ${1 + (idx % 40)}^${CITIES[cityIdx]}^${STATES[cityIdx]}^${pad(10001 + idx * 19, 5)}^USA`;
  const phone1 = `(555)200-${pad(1000 + idx, 4)}^PRN^PH`;
  const phone2 = `(555)900-${pad(2000 + idx, 4)}^ORN^CP`;
  return `PID|1||${mrn}^^^HOSP&2.16.840.1.113883&ISO^MR~${ssn}^^^SSA^SS~${ext}^^^REG&1.2.840.10008&ISO^PI||${last}^${first}^${mid}^${idx % 5 === 0 ? 'JR' : ''}||${dob}|${sex}||2106-3^White^HL70005|${addr}||${phone1}~${phone2}||EN|M||ACCT-${pad(50000 + idx, 6)}`;
}

function makeObx(seq, idx, isText) {
  if (isText) {
    const note = pick(ESCAPED_NOTES);
    return `OBX|${seq}|ST|8251-1^Clinical Interpretation^LN|1|${note}||N|||F|||${makeTimestamp(idx + seq)}`;
  }
  const t = pick(LAB_TESTS);
  const rawVal = t.lo + rng() * (t.hi - t.lo) * 1.35 - (t.hi - t.lo) * 0.15;
  const valStr = t.hi > 50 ? String(Math.round(rawVal)) : rawVal.toFixed(1);
  const numVal = Number(valStr);
  const flag = numVal > t.hi * 1.15 ? 'HH' : numVal > t.hi ? 'H' : numVal < t.lo ? 'L' : 'N';
  return `OBX|${seq}|NM|${t.code}^${t.name}^LN|1|${valStr}|${t.unit}^${t.unit}^UCUM|${t.ref}|${flag}|||F|||${makeTimestamp(idx + seq)}`;
}

const N_MSGS = 110;
const messages = [];
let totalSegments = 0;

for (let i = 0; i < N_MSGS; i++) {
  const kind = i % 3; // 0 = ORU^R01, 1 = ADT^A01, 2 = ORM^O01
  const sendApp = pick(APPS);
  const sendFac = pick(FACILITIES);
  const recvApp = pick(APPS);
  const recvFac = pick(FACILITIES);
  const ts = makeTimestamp(i);
  const ctrl = `CTRL-${pad(100001 + i, 6)}`;
  const segs = [];

  if (kind === 0) {
    segs.push(`MSH|^~\\&|${sendApp}|${sendFac}|${recvApp}|${recvFac}|${ts}||ORU^R01^ORU_R01|${ctrl}|P|2.5.1`);
    segs.push(makePid(i));
    segs.push(`PV1|1|O|${pick(WARDS)}||||${pick(DOCTORS)}|||||||||||V${pad(7000 + i, 6)}|||||||||||||||||||||||||${ts}`);
    const nPanels = i % 4 === 0 ? 2 : 1;
    for (let p = 1; p <= nPanels; p++) {
      segs.push(`OBR|${p}|PLC-${pad(i * 10 + p, 5)}|FIL-${pad(i * 10 + p, 5)}|${pick(PANELS)}||${ts}|${ts}|||||||||${pick(DOCTORS)}|||||||||F`);
      const nObx = randInt(5, 8);
      for (let o = 1; o <= nObx; o++) {
        segs.push(makeObx(o, i + p * 7, o === nObx));
      }
      segs.push(`NTE|${p}|L|${pick(ESCAPED_NOTES)}`);
    }
  } else if (kind === 1) {
    segs.push(`MSH|^~\\&|${sendApp}|${sendFac}|${recvApp}|${recvFac}|${ts}||ADT^A01^ADT_A01|${ctrl}|P|2.5.1`);
    segs.push(`EVN|A01|${ts}|||OP${pad(i % 99, 2)}^CLERK^INTAKE`);
    segs.push(makePid(i));
    segs.push(`PV1|1|I|${pick(WARDS)}|E|||${pick(DOCTORS)}|||MED||||ADM|||${pick(DOCTORS)}|INP|V${pad(8000 + i, 6)}|||||||||||||||||||||||||${ts}`);
    segs.push(`DG1|1|I10|${pick(DIAGNOSES)}||${ts}|A`);
    segs.push(`DG1|2|I10|${pick(DIAGNOSES)}||${ts}|W`);
    const nObx = randInt(2, 4);
    for (let o = 1; o <= nObx; o++) {
      segs.push(makeObx(o, i + 3, o === nObx));
    }
    segs.push(`NTE|1|P|${pick(ESCAPED_NOTES)}`);
  } else {
    segs.push(`MSH|^~\\&|${sendApp}|${sendFac}|${recvApp}|${recvFac}|${ts}||ORM^O01^ORM_O01|${ctrl}|P|2.5.1`);
    segs.push(makePid(i));
    segs.push(`PV1|1|O|${pick(WARDS)}||||${pick(DOCTORS)}|||||||||||V${pad(9000 + i, 6)}|||||||||||||||||||||||||${ts}`);
    segs.push(`ORC|NW|ORD-${pad(30000 + i, 6)}|FIL-${pad(40000 + i, 6)}||SC||1^Q8H^^${ts}||${ts}|||${pick(DOCTORS)}`);
    segs.push(`OBR|1|ORD-${pad(30000 + i, 6)}|FIL-${pad(40000 + i, 6)}|${pick(PANELS)}||${ts}|${ts}|||||||||${pick(DOCTORS)}|||||||||O`);
    const nObx = randInt(3, 5);
    for (let o = 1; o <= nObx; o++) {
      segs.push(makeObx(o, i + 11, o === nObx));
    }
    segs.push(`NTE|1|O|${pick(ESCAPED_NOTES)}`);
  }

  messages.push(segs.join('\r'));
  totalSegments += segs.length;
}

const out = Buffer.from(messages.join('\0'), 'utf8');
writeFileSync(OUT_PATH, out);
const sha = createHash('sha256').update(out).digest('hex');
console.log(
  `91-hl7-v2 fixture.bin: ${out.length} bytes (${messages.length} HL7 messages, ${totalSegments} segments), sha256=${sha}`
);
