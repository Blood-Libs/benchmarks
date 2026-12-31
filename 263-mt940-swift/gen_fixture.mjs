#!/usr/bin/env node
// Deterministic SWIFT MT940 corporate bank statement fixture generator +
// independent mt940 1.1.1 grammar verifier & FNV-1a 64-bit wire oracle.
// Zero Math.random(), zero wall-clock timestamps, zero internal identifiers.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// Fixed-seed Mulberry32 PRNG
function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

const rng = makeRng(0x26394001);
const pick = (arr) => arr[rng() % arr.length];
const randInt = (lo, hi) => lo + (rng() % (hi - lo + 1));

// Strictly SWIFT MT101/MT940 X-charset safe synthetic names & identifiers
const ACCOUNTS = [
  {
    ccy: "EUR",
    funds: "R",
    bic: "COBADEFFXXX",
    iban: "DE89370400440532013000",
    accountId: "DE89370400440532013000",
    prefix: "EUCORP",
    style: "zka",
  },
  {
    ccy: "USD",
    funds: "D",
    bic: "EXMPUS33XXX",
    iban: "US001000200030004000",
    accountId: "EXMPUS33/100020003000",
    prefix: "USCORP",
    style: "plain",
  },
  {
    ccy: "CHF",
    funds: "F",
    bic: "EXMPCHZZXXX",
    iban: "CH9300762011623852957",
    accountId: "CH9300762011623852957",
    prefix: "CHCORP",
    style: "mixed",
  },
  {
    ccy: "GBP",
    funds: "P",
    bic: "EXMPGB2LXXX",
    iban: "GB29NWBK60161331926819",
    accountId: "GB29NWBK60161331926819",
    prefix: "GBCORP",
    style: "mixed",
  },
];

const COUNTERPARTIES = [
  { name: "Example Corp Treasury GmbH", bic: "DEUTDEFFXXX", iban: "DE44500105175407324931" },
  { name: "Northwind Trading AG", bic: "UBSWCHZH80A", iban: "CH5604835012345678009" },
  { name: "Meridian Cloud Services Ltd", bic: "BARCGB22XXX", iban: "GB82WEST12345698765432" },
  { name: "Solstice Logistics NV", bic: "ABNANL2AXXX", iban: "NL91ABNA0417164300" },
  { name: "Alpine Components SA", bic: "BNPAFRPPXXX", iban: "FR7630006000011234567890189" },
  { name: "Harbor Freight Partners LLC", bic: "EXMPUS33XXX", iban: "US009988776655443322" },
  { name: "Contoso Industrial GmbH", bic: "DRESDEFF508", iban: "DE14508800500194785000" },
  { name: "Fabrikam Supply Chain BV", bic: "INGBNL2AXXX", iban: "NL02INGB0001234567" },
];

const TX_CODES = [
  "TRF", "MSC", "DDT", "STO", "CHG", "INT", "CHK", "TAX",
  "FEX", "RTI", "COM", "DIV", "COL", "TRA", "024", "051",
];

const POSTING_TEXTS = [
  { gvc: "166", text: "SEPA GUTSCHRIFT", prima: "0399" },
  { gvc: "105", text: "SEPA LASTSCHRIFT", prima: "0410" },
  { gvc: "191", text: "SEPA UEBERWEISUNG", prima: "0512" },
  { gvc: "159", text: "SEPA RETOURE", prima: "0605" },
  { gvc: "051", text: "UEBERWEISUNG", prima: "0720" },
  { gvc: "008", text: "DAUERAUFTRAG", prima: "0815" },
];

const MEMO_TEMPLATES = [
  "Quarterly infrastructure invoice settlement",
  "Cross-border supplier wire batch",
  "Payroll clearing and treasury sweep",
  "Cloud compute and storage subscription",
  "Trade finance letter of credit fee",
  "Customs duty and logistics reimbursement",
  "Intercompany liquidity transfer",
  "Annual software maintenance renewal",
];

const pad2 = (n) => String(n).padStart(2, "0");
const pad3 = (n) => String(n).padStart(3, "0");
const pad5 = (n) => String(n).padStart(5, "0");

function formatAmountCents(cents, scaleMode) {
  // scaleMode: 2 -> always 2 decimals (e.g. "123,45");
  //            1 -> 1 decimal when divisible by 10;
  //            0 -> 0 decimals when divisible by 100.
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const rem = abs % 100;
  if (scaleMode === 0 && rem === 0) {
    return `${whole},`;
  }
  if (scaleMode === 1 && rem % 10 === 0) {
    return `${whole},${Math.floor(rem / 10)}`;
  }
  return `${whole},${pad2(rem)}`;
}

function wrapLines65(flat) {
  const lines = [];
  for (let i = 0; i < flat.length; i += 65) {
    lines.push(flat.slice(i, i + 65));
  }
  if (lines.length > 6) {
    throw new Error(`:86: exceeded 6 lines (${lines.length}): ${flat}`);
  }
  return lines.join("\r\n");
}

function buildZkaTag86(stmtIdx, txIdx, cp, cdWire) {
  const pt = POSTING_TEXTS[(stmtIdx + txIdx) % POSTING_TEXTS.length];
  const refId = `E2E-2026-${pad2(stmtIdx + 1)}-${pad3(txIdx + 1)}`;
  const mref = `MND-${pad3((stmtIdx * 17 + txIdx) % 999)}`;
  const cred = `DE98ZZZ0000${pad5(10000 + stmtIdx * 31 + txIdx)}`;
  const memo = pick(MEMO_TEMPLATES);
  const invNo = `INV-2026-${pad5(stmtIdx * 100 + txIdx + 1)}`;

  // Chunk purpose cleanly across ?20..?23 (all within mt940 1.1.1 allowed subfields!)
  const p20 = `EREF+${refId}`;
  const p21 = (txIdx % 3 === 0) ? ` MREF+${mref} CRED+${cred}` : ` SVWZ+${invNo}`;
  const p22 = (txIdx % 3 === 0) ? ` SVWZ+${invNo} ${memo.slice(0, 18)}` : ` ${memo.slice(0, 26)}`;

  let flat = `${pt.gvc}?00${pt.text}?10${pt.prima}?20${p20}?21${p21}?22${p22}`;
  flat += `?30${cp.bic}?31${cp.iban}`;
  // Split applicant name across ?32 and ?33 when > 20 chars
  if (cp.name.length > 18) {
    flat += `?32${cp.name.slice(0, 16)}?33${cp.name.slice(16)}`;
  } else {
    flat += `?32${cp.name}`;
  }
  if (cdWire === "RC" || cdWire === "RD") {
    flat += `?34914`;
  } else if (txIdx % 5 === 0) {
    flat += `?34000?60BATCH ${pad3(stmtIdx + 1)}?61TREASURY`;
  }
  return wrapLines65(flat);
}

function buildPlainTag86(stmtIdx, txIdx, cp, cdWire) {
  const memo = pick(MEMO_TEMPLATES);
  const invNo = `INV-2026-${pad5(stmtIdx * 100 + txIdx + 1)}`;
  const l1 = `${invNo} ${cp.name}`.slice(0, 62);
  const l2 = `${memo} (${cdWire})`.slice(0, 62);
  const l3 = `BIC ${cp.bic} IBAN ${cp.iban}`.slice(0, 62);
  if (txIdx % 3 === 0) {
    return `${l1}\r\n${l2}\r\n${l3}`;
  }
  return `${l1}\r\n${l2}`;
}

function generateFixture() {
  const STMT_COUNT = 60;
  const TXS_PER_STMT = 20;
  const chunks = [];

  // Maintain running balance per account across statements so consecutive statements link realistically
  const runningBalances = [
    48502315,   // EUR: +485,023.15
    125000000,  // USD: +1,250,000.00
    -8425050,   // CHF: -84,250.50 (overdraft!)
    31275080,   // GBP: +312,750.80
  ];

  for (let s = 0; s < STMT_COUNT; s++) {
    const accIdx = s % ACCOUNTS.length;
    const acc = ACCOUNTS[accIdx];
    const pageIndex = Math.floor(s / ACCOUNTS.length) + 1; // 1..15 per account
    const isInterOpen = (pageIndex % 3 === 2);
    const isInterClose = (pageIndex % 3 === 1);

    // Date progression across 2026 (valid calendar dates, days 1..28)
    const month = ((Math.floor(s / 5)) % 12) + 1;
    const openDay = ((s * 2) % 24) + 1;
    const closeDay = openDay + 2;
    const yy = "26";
    const openDate = `${yy}${pad2(month)}${pad2(openDay)}`;
    const closeDate = `${yy}${pad2(month)}${pad2(closeDay)}`;

    const openCents = runningBalances[accIdx];
    const openCd = openCents >= 0 ? "C" : "D";
    const openTag = isInterOpen ? "60M" : "60F";

    const lines = [];
    lines.push(`:20:${acc.prefix}-${yy}${pad2(month)}${pad2(openDay)}-${pad2(s + 1)}`);
    if (s % 3 === 0) {
      lines.push(`:21:REL-${acc.prefix}-${pad3(pageIndex)}`);
    }
    lines.push(`:25:${acc.accountId}`);
    if (s % 4 === 0) {
      lines.push(`:28C:${pad5(pageIndex)}`);
    } else {
      lines.push(`:28C:${pad5(pageIndex)}/${pad3((s % 3) + 1)}`);
    }
    lines.push(`:${openTag}:${openCd}${openDate}${acc.ccy}${formatAmountCents(openCents, 2)}`);

    let curCents = openCents;
    for (let t = 0; t < TXS_PER_STMT; t++) {
      const valDay = openDay + (t % 3);
      const entDay = openDay + (t % 2);
      const valDate = `${yy}${pad2(month)}${pad2(valDay)}`;
      const hasEntryDate = (t % 5 !== 4);
      const entryDate = hasEntryDate ? `${pad2(month)}${pad2(entDay)}` : "";

      // Mix of C, D, RC (debit effect -), RD (credit effect +)
      const r = rng() % 20;
      let cdWire;
      let sign;
      if (r < 9) {
        cdWire = "C";
        sign = 1;
      } else if (r < 17) {
        cdWire = "D";
        sign = -1;
      } else if (r === 17 || r === 18) {
        cdWire = "RC"; // Reversal of credit = debit effect (-amount)
        sign = -1;
      } else {
        cdWire = "RD"; // Reversal of debit = credit effect (+amount)
        sign = 1;
      }

      const hasFunds = (t % 4 !== 3);
      const funds = hasFunds ? acc.funds : "";

      // Mix of exact 2-decimal, 1-decimal, and 0-decimal SWIFT amounts
      let amtCents = randInt(50, 950000);
      let scaleMode = 2;
      if (t % 11 === 0) {
        amtCents = Math.floor(amtCents / 100) * 100;
        if (amtCents === 0) amtCents = 10000;
        scaleMode = 0;
      } else if (t % 7 === 0) {
        amtCents = Math.floor(amtCents / 10) * 10;
        if (amtCents === 0) amtCents = 250;
        scaleMode = 1;
      }
      curCents += sign * amtCents;

      const txPfx = (t % 6 === 0) ? "F" : "N";
      const txCode = TX_CODES[(s * 3 + t) % TX_CODES.length];
      const custRef = (t % 4 === 0) ? "NONREF" : `CR${pad2(s + 1)}T${pad2(t + 1)}R${pad3(rng() % 999)}`;
      const hasBankRef = (t % 3 !== 2);
      const bankRef = hasBankRef ? `//BK${yy}${pad2(month)}${pad2(valDay)}${pad3(s * 20 + t)}` : "";
      const hasSupp = (t % 5 === 0);
      const suppLine = hasSupp ? `\r\nBATCH ${pad2(s + 1)} LINE ${pad2(t + 1)} ${acc.ccy}` : "";

      lines.push(
        `:61:${valDate}${entryDate}${cdWire}${funds}${formatAmountCents(amtCents, scaleMode)}${txPfx}${txCode}${custRef}${bankRef}${suppLine}`
      );

      // Include :86: on 90% of transactions (mix of structured ZKA and plain multi-line)
      if (t % 10 !== 9) {
        const cp = COUNTERPARTIES[(s * 5 + t) % COUNTERPARTIES.length];
        const useZka =
          acc.style === "zka" ||
          (acc.style === "mixed" && ((s + t) % 2 === 0));
        const body86 = useZka
          ? buildZkaTag86(s, t, cp, cdWire)
          : buildPlainTag86(s, t, cp, cdWire);
        lines.push(`:86:${body86}`);
      }
    }

    runningBalances[accIdx] = curCents;
    const closeCd = curCents >= 0 ? "C" : "D";
    const closeTag = isInterClose ? "62M" : "62F";
    lines.push(`:${closeTag}:${closeCd}${closeDate}${acc.ccy}${formatAmountCents(curCents, 2)}`);

    // Optional :64: (Closing Available Balance)
    if (s % 5 !== 4) {
      const availCents = curCents - 50000;
      const availCd = availCents >= 0 ? "C" : "D";
      lines.push(`:64:${availCd}${closeDate}${acc.ccy}${formatAmountCents(availCents, 2)}`);
    }

    // Optional :65: (Forward Available Balance)
    if (s % 3 === 0) {
      const fwdDay = closeDay + 1;
      const fwdDate = `${yy}${pad2(month)}${pad2(fwdDay)}`;
      const fwdCents = curCents + 125000;
      const fwdCd = fwdCents >= 0 ? "C" : "D";
      lines.push(`:65:${fwdCd}${fwdDate}${acc.ccy}${formatAmountCents(fwdCents, 2)}`);
    }

    // Optional message-level :86:
    if (s % 6 === 5) {
      lines.push(`:86:Statement ${pad5(pageIndex)} for ${acc.prefix} (${acc.ccy})\r\nReconciled treasury cycle ${yy}-${pad2(month)}`);
    }

    chunks.push(lines.join("\r\n") + "\r\n");
  }

  return Buffer.from(chunks.join(""), "utf8");
}

// ---------------------------------------------------------------------------
// Independent Strict `mt940 1.1.1` JS Oracle + FNV-1a 64-bit Checksum
// ---------------------------------------------------------------------------

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

const mix = (h, v) => ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}
function foldLenStr(h, s) {
  const b = Buffer.from(s, "utf8");
  h = mix(h, b.length);
  return foldBytes(h, b);
}
function foldOptStr(h, opt) {
  if (opt === null || opt === undefined) return mix(h, 0);
  h = mix(h, 1);
  return foldLenStr(h, opt);
}

const SWIFT_CHAR_RE = /^[0-9A-Za-z/\-?:().,‘+{} \r\n]+$/;
const KNOWN_SUBFIELDS = new Set([
  "00", "10", "11",
  "20", "21", "22", "23", "24", "25", "26", "27", "28", "29",
  "30", "31", "32", "33", "34", "35", "38",
  "60", "61", "62",
  "70", "71", "72", "73", "74", "75", "76", "77", "78", "79",
]);

function parseAmountOracle(s) {
  const parts = s.split(",");
  if (parts.length !== 2) throw new Error(`Bad amount: ${s}`);
  const [intPart, fracPart] = parts;
  const mantissa = BigInt(`${intPart}${fracPart}`);
  const scale = fracPart.length;
  return { mantissa, scale };
}

function parseDateOracle(s) {
  if (!/^\d{6}$/.test(s)) throw new Error(`Bad date: ${s}`);
  const year = 2000 + parseInt(s.slice(0, 2), 10);
  const month = parseInt(s.slice(2, 4), 10);
  const day = parseInt(s.slice(4, 6), 10);
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() + 1 !== month || d.getUTCDate() !== day) {
    throw new Error(`Out of range date: ${s}`);
  }
  return { year, month, day };
}

function parseBalanceOracle(val, isIntermediate) {
  const m = val.match(/^([DC])(\d{6})([A-Za-z]{3})([0-9,]{1,15})$/);
  if (!m) throw new Error(`Bad balance: ${val}`);
  return {
    isIntermediate,
    dcId: m[1] === "C" ? 1 : 2,
    date: parseDateOracle(m[2]),
    ccy: m[3],
    amount: parseAmountOracle(m[4]),
  };
}

function parseTag86Oracle(val) {
  // Validate 1..=6 chunks of 65 chars per line
  const rawLines = val.split("\n");
  let slots = 0;
  for (const ln of rawLines) {
    if (ln.length === 0) throw new Error(`Empty line in :86:`);
    slots += Math.ceil(ln.length / 65);
  }
  if (slots > 6) throw new Error(`:86: exceeded 6 slots (${slots})`);

  const flat = val.replace(/\n/g, "");
  const hdr = flat.match(/^(\d{3})(\?\d{2}.+)$/);
  if (!hdr) return { kind: "plain", text: val };

  const txCode = hdr[1];
  const rest = hdr[2];
  const re = /\?(\d{2})([\s\S]*?)(?=\?\d{2}|$)/g;
  const fields = {
    transaction_code: txCode,
    posting_text: null,
    prima_nota: null,
    unknown11: null,
    purpose: null,
    applicant_bin: null,
    applicant_iban: null,
    applicant_name: null,
    return_debit_notes: null,
    recipient_name: null,
    unknown38: null,
    additional_purpose: null,
    unknown70: null,
  };
  let pos = 0;
  let count = 0;
  for (const m of rest.matchAll(re)) {
    if (m.index !== pos || m[2].length === 0) {
      return { kind: "plain", text: val };
    }
    pos = m.index + m[0].length;
    count++;
    const tag = m[1];
    const v = m[2];
    if (!KNOWN_SUBFIELDS.has(tag)) {
      throw new Error(`Unknown :86: subfield ?${tag} (rejected by mt940 1.1.1)`);
    }
    if (tag === "00") fields.posting_text = v;
    else if (tag === "10") fields.prima_nota = v;
    else if (tag === "11") fields.unknown11 = (fields.unknown11 ?? "") + v;
    else if (tag >= "20" && tag <= "29") fields.purpose = (fields.purpose ?? "") + v;
    else if (tag === "30") fields.applicant_bin = v;
    else if (tag === "31") fields.applicant_iban = v;
    else if (tag === "32" || tag === "33") fields.applicant_name = (fields.applicant_name ?? "") + v;
    else if (tag === "34") fields.return_debit_notes = v;
    else if (tag === "35") fields.recipient_name = v;
    else if (tag === "38") fields.unknown38 = (fields.unknown38 ?? "") + v;
    else if (tag >= "60" && tag <= "62") fields.additional_purpose = (fields.additional_purpose ?? "") + v;
    else if (tag >= "70" && tag <= "79") fields.unknown70 = (fields.unknown70 ?? "") + v;
  }
  if (pos !== rest.length || count === 0) {
    return { kind: "plain", text: val };
  }
  return { kind: "structured", fields };
}

function foldBalance(h, b) {
  h = mix(h, b.isIntermediate ? 1 : 0);
  h = mix(h, b.dcId);
  h = mix(h, b.date.year);
  h = mix(h, b.date.month);
  h = mix(h, b.date.day);
  h = foldBytes(h, Buffer.from(b.ccy, "ascii"));
  h = mix(h, b.amount.mantissa);
  h = mix(h, b.amount.scale);
  return h;
}

function foldAvailBalance(h, b) {
  h = mix(h, b.dcId);
  h = mix(h, b.date.year);
  h = mix(h, b.date.month);
  h = mix(h, b.date.day);
  h = foldBytes(h, Buffer.from(b.ccy, "ascii"));
  h = mix(h, b.amount.mantissa);
  h = mix(h, b.amount.scale);
  return h;
}

function foldInfo86(h, info) {
  if (!info) return mix(h, 0);
  if (info.kind === "plain") {
    h = mix(h, 1);
    return foldLenStr(h, info.text);
  }
  const f = info.fields;
  h = mix(h, 2);
  h = foldLenStr(h, f.transaction_code);
  h = foldOptStr(h, f.posting_text);
  h = foldOptStr(h, f.prima_nota);
  h = foldOptStr(h, f.unknown11);
  h = foldOptStr(h, f.purpose);
  h = foldOptStr(h, f.applicant_bin);
  h = foldOptStr(h, f.applicant_iban);
  h = foldOptStr(h, f.applicant_name);
  h = foldOptStr(h, f.return_debit_notes);
  h = foldOptStr(h, f.recipient_name);
  h = foldOptStr(h, f.unknown38);
  h = foldOptStr(h, f.additional_purpose);
  h = foldOptStr(h, f.unknown70);
  return h;
}

function verifyAndHashOracle(buf) {
  const text = buf.toString("utf8");
  if (!SWIFT_CHAR_RE.test(text)) {
    throw new Error("Fixture contains non-SWIFT characters!");
  }

  // First pass: extract :TAG:VALUE fields identically to mt940::parse_fields
  const rawLines = text.split(/\r?\n/);
  const fields = [];
  let curTag = null;
  let curLines = [];
  for (const line of rawLines) {
    const m = line.match(/^:([0-9A-Za-z]+):(.*)$/);
    if (m) {
      if (curTag !== null) {
        fields.push({ tag: curTag, value: curLines.join("\n").trim() });
      }
      curTag = m[1];
      curLines = [m[2]];
    } else if (curTag !== null) {
      curLines.push(line);
    }
  }
  if (curTag !== null) {
    fields.push({ tag: curTag, value: curLines.join("\n").trim() });
  }

  // Split into messages on tag "20"
  const msgsRaw = [];
  for (const f of fields) {
    if (f.tag === "20") msgsRaw.push([]);
    if (msgsRaw.length === 0) throw new Error("Missing leading :20:");
    msgsRaw[msgsRaw.length - 1].push(f);
  }

  let h = FNV_OFFSET;
  let totalTxs = 0;
  let structuredCount = 0;
  let plainCount = 0;
  let reconciledCount = 0;

  for (const mf of msgsRaw) {
    let txRef = null;
    let relRef = null;
    let accId = null;
    let stmtNo = null;
    let seqNo = null;
    let openBal = null;
    const txs = [];
    let closeBal = null;
    let avail64 = null;
    let fwd65 = null;
    let msgInfo = null;
    let lastTag = "";

    for (const f of mf) {
      if (f.tag === "20") {
        if (f.value.length < 1 || f.value.length > 16) throw new Error(`Bad :20: ${f.value}`);
        txRef = f.value;
      } else if (f.tag === "21") {
        if (f.value.length < 1 || f.value.length > 16) throw new Error(`Bad :21: ${f.value}`);
        relRef = f.value;
      } else if (f.tag === "25") {
        if (f.value.length < 1 || f.value.length > 35) throw new Error(`Bad :25: ${f.value}`);
        accId = f.value;
      } else if (f.tag === "28" || f.tag === "28C") {
        const m = f.value.match(/^(\d{1,5})(?:\/(\d{0,5}))?$/);
        if (!m) throw new Error(`Bad :28C: ${f.value}`);
        stmtNo = m[1];
        seqNo = m[2] !== undefined ? m[2] : null;
      } else if (f.tag === "60F" || f.tag === "60M") {
        openBal = parseBalanceOracle(f.value, f.tag === "60M");
      } else if (f.tag === "61") {
        const m = f.value.match(
          /^(\d{6})(\d{4})?(RD|RC|D|C)([A-Za-z])?([0-9,]{1,15})([NF])([0-9A-Za-z]{3})([^/\n](?:(?!\/\/)[^\n]){0,15})(?:\/\/([^\n]{1,16}))?(?:\n([^\n]{1,34}))?$/
        );
        if (!m) throw new Error(`Bad :61: ${JSON.stringify(f.value)}`);
        const vdate = parseDateOracle(m[1]);
        let edate = null;
        if (m[2]) {
          const em = parseInt(m[2].slice(0, 2), 10);
          const ed = parseInt(m[2].slice(2, 4), 10);
          parseDateOracle(`${m[1].slice(0, 2)}${m[2]}`);
          edate = { month: em, day: ed };
        }
        const dcMap = { C: 1, D: 2, RC: 3, RD: 4 };
        const amt = parseAmountOracle(m[5]);
        txs.push({
          valueDate: vdate,
          entryDate: edate,
          dcId: dcMap[m[3]],
          dcWire: m[3],
          fundsCode: m[4] ? m[4].charCodeAt(0) : null,
          amount: amt,
          txCode: m[7],
          customerRef: m[8],
          bankRef: m[9] ?? null,
          supplementary: m[10] ?? null,
          info86: null,
        });
      } else if (f.tag === "86") {
        const info = parseTag86Oracle(f.value);
        if (info.kind === "structured") structuredCount++;
        else plainCount++;
        if (lastTag === "61" || lastTag === "86") {
          txs[txs.length - 1].info86 = info;
        } else {
          msgInfo = info;
        }
      } else if (f.tag === "62F" || f.tag === "62M") {
        closeBal = parseBalanceOracle(f.value, f.tag === "62M");
      } else if (f.tag === "64") {
        avail64 = parseBalanceOracle(f.value, false);
      } else if (f.tag === "65") {
        fwd65 = parseBalanceOracle(f.value, false);
      } else {
        throw new Error(`Unexpected tag ${f.tag}`);
      }
      lastTag = f.tag;
    }

    // Verify exact cent reconciliation!
    const toCents = (amt) => {
      const mul = 10n ** BigInt(2 - amt.scale);
      return amt.mantissa * mul;
    };
    let bal = (openBal.dcId === 1 ? 1n : -1n) * toCents(openBal.amount);
    for (const tx of txs) {
      const sign = (tx.dcWire === "C" || tx.dcWire === "RD") ? 1n : -1n;
      bal += sign * toCents(tx.amount);
    }
    const closeExpected = (closeBal.dcId === 1 ? 1n : -1n) * toCents(closeBal.amount);
    if (bal !== closeExpected) {
      throw new Error(`Balance reconciliation mismatch in ${txRef}: expected ${bal}, got ${closeExpected}`);
    }
    reconciledCount++;

    // Fold into FNV-1a 64-bit
    h = foldLenStr(h, txRef);
    h = foldOptStr(h, relRef);
    h = foldLenStr(h, accId);
    h = foldLenStr(h, stmtNo);
    h = foldOptStr(h, seqNo);
    h = foldBalance(h, openBal);
    for (const tx of txs) {
      h = mix(h, tx.valueDate.year);
      h = mix(h, tx.valueDate.month);
      h = mix(h, tx.valueDate.day);
      if (tx.entryDate) {
        h = mix(h, 1);
        h = mix(h, tx.entryDate.month);
        h = mix(h, tx.entryDate.day);
      } else {
        h = mix(h, 0);
      }
      h = mix(h, tx.dcId);
      if (tx.fundsCode !== null) {
        h = mix(h, 1);
        h = mix(h, tx.fundsCode);
      } else {
        h = mix(h, 0);
      }
      h = mix(h, tx.amount.mantissa);
      h = mix(h, tx.amount.scale);
      h = foldBytes(h, Buffer.from(tx.txCode, "ascii"));
      h = foldLenStr(h, tx.customerRef);
      h = foldOptStr(h, tx.bankRef);
      h = foldOptStr(h, tx.supplementary);
      h = foldInfo86(h, tx.info86);
    }
    totalTxs += txs.length;
    h = mix(h, txs.length);
    h = foldBalance(h, closeBal);
    if (avail64) {
      h = mix(h, 1);
      h = foldAvailBalance(h, avail64);
    } else {
      h = mix(h, 0);
    }
    if (fwd65) {
      h = mix(h, 1);
      h = foldAvailBalance(h, fwd65);
    } else {
      h = mix(h, 0);
    }
    h = foldInfo86(h, msgInfo);
  }

  h = mix(h, msgsRaw.length);
  h = mix(h, totalTxs);
  if (h === REJECTED) h ^= 1n;

  return {
    checksum: h,
    statements: msgsRaw.length,
    transactions: totalTxs,
    structured86: structuredCount,
    plain86: plainCount,
    reconciled: reconciledCount,
  };
}

const data = generateFixture();
fs.writeFileSync(OUT_PATH, data);
const sha256 = crypto.createHash("sha256").update(data).digest("hex");
const oracle = verifyAndHashOracle(data);

console.log(`fixture.bin written: ${data.length} bytes (${(data.length / 1024).toFixed(2)} KiB)`);
console.log(`SHA-256: ${sha256}`);
console.log(`Statements: ${oracle.statements} (reconciled: ${oracle.reconciled}), Transactions: ${oracle.transactions}`);
console.log(`Tag :86: -> structured=${oracle.structured86}, plain=${oracle.plain86}`);
console.log(`Oracle FNV-1a 64-bit hex: 0x${oracle.checksum.toString(16).padStart(16, "0")}`);
console.log(`Oracle FNV-1a 64-bit dec: ${oracle.checksum.toString(10)}`);
