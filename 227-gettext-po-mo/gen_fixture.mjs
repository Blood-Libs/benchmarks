#!/usr/bin/env node
// Deterministic GNU gettext .po + .mo benchmark fixture generator & independent FNV-1a oracle.
// Framing: [u32 LE po_len][po_bytes (UTF-8 .po)][u32 LE mo_len][mo_bytes (LE .mo with PJW hash table)]

import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(HERE, "fixture.bin");

// Deterministic Mulberry32 PRNG
function makeRng(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}

function escapePo(s) {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "\\") out += "\\\\";
    else if (ch === '"') out += '\\"';
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else out += ch;
  }
  return out;
}

function formatPoField(prefix, keyword, value, forceMultiline) {
  if (!forceMultiline && !value.includes("\n") && value.length <= 68) {
    return `${prefix}${keyword} "${escapePo(value)}"\n`;
  }
  const parts = [];
  if (value.includes("\n")) {
    let start = 0;
    while (start < value.length) {
      const nl = value.indexOf("\n", start);
      if (nl === -1) {
        parts.push(value.slice(start));
        break;
      }
      parts.push(value.slice(start, nl + 1));
      start = nl + 1;
    }
  } else {
    const step = 48;
    for (let i = 0; i < value.length; i += step) {
      parts.push(value.slice(i, i + step));
    }
  }
  let res = `${prefix}${keyword} ""\n`;
  for (const p of parts) {
    res += `${prefix}"${escapePo(p)}"\n`;
  }
  return res;
}

function pjwHash(buf) {
  let h = 0;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0) break;
    h = ((h << 4) + buf[i]) >>> 0;
    const g = (h & 0xf0000000) >>> 0;
    if (g !== 0) {
      h = (h ^ (g >>> 24)) >>> 0;
      h = (h ^ g) >>> 0;
    }
  }
  return h >>> 0;
}

function isPrime(n) {
  if (n < 2) return false;
  if (n === 2 || n === 3) return true;
  if (n % 2 === 0 || n % 3 === 0) return false;
  for (let d = 5; d * d <= n; d += 6) {
    if (n % d === 0 || n % (d + 2) === 0) return false;
  }
  return true;
}

function nextPrime(start) {
  let n = start < 3 ? 3 : start % 2 === 0 ? start + 1 : start;
  while (!isPrime(n)) n += 2;
  return n;
}

function compileMoLe(metadataPairs, entries) {
  const pairs = [];
  if (metadataPairs.length > 0) {
    const metaStr = metadataPairs.map(([k, v]) => `${k}: ${v}\n`).join("");
    pairs.push({ orig: Buffer.alloc(0), trans: Buffer.from(metaStr, "utf8") });
  }
  for (const e of entries) {
    if (e.obsolete || e.flags.includes("fuzzy")) continue;
    if (e.msgid_plural !== null) {
      if (e.msgstr_plural.length === 0 || e.msgstr_plural.some((s) => s.length === 0)) continue;
      const keyPrefix = e.msgctxt !== null ? `${e.msgctxt}\x04` : "";
      const orig = Buffer.from(`${keyPrefix}${e.msgid}\x00${e.msgid_plural}`, "utf8");
      const trans = Buffer.from(e.msgstr_plural.join("\x00"), "utf8");
      pairs.push({ orig, trans });
    } else {
      if (!e.msgstr || e.msgstr.length === 0) continue;
      const keyPrefix = e.msgctxt !== null ? `${e.msgctxt}\x04` : "";
      const orig = Buffer.from(`${keyPrefix}${e.msgid}`, "utf8");
      const trans = Buffer.from(e.msgstr, "utf8");
      pairs.push({ orig, trans });
    }
  }

  pairs.sort((a, b) => Buffer.compare(a.orig, b.orig));

  const n = pairs.length;
  const origTableOff = 28;
  const transTableOff = origTableOff + n * 8;
  const hashTableOff = transTableOff + n * 8;
  const hashSize = n > 0 ? nextPrime(Math.floor((n * 4) / 3) + 1) : 0;
  const origStringsOff = hashTableOff + hashSize * 4;

  let origPoolLen = 0;
  let transPoolLen = 0;
  for (const p of pairs) {
    origPoolLen += p.orig.length + 1;
    transPoolLen += p.trans.length + 1;
  }
  const transStringsOff = origStringsOff + origPoolLen;
  const totalBytes = transStringsOff + transPoolLen;

  const out = Buffer.alloc(totalBytes);
  out.writeUInt32LE(0x950412de >>> 0, 0);
  out.writeUInt32LE(0, 4);
  out.writeUInt32LE(n >>> 0, 8);
  out.writeUInt32LE(origTableOff >>> 0, 12);
  out.writeUInt32LE(transTableOff >>> 0, 16);
  out.writeUInt32LE(hashSize >>> 0, 20);
  out.writeUInt32LE(hashTableOff >>> 0, 24);

  let curO = origStringsOff;
  for (let i = 0; i < n; i++) {
    out.writeUInt32LE(pairs[i].orig.length >>> 0, origTableOff + i * 8);
    out.writeUInt32LE(curO >>> 0, origTableOff + i * 8 + 4);
    curO += pairs[i].orig.length + 1;
  }
  let curT = transStringsOff;
  for (let i = 0; i < n; i++) {
    out.writeUInt32LE(pairs[i].trans.length >>> 0, transTableOff + i * 8);
    out.writeUInt32LE(curT >>> 0, transTableOff + i * 8 + 4);
    curT += pairs[i].trans.length + 1;
  }

  if (hashSize > 0) {
    const htab = new Uint32Array(hashSize);
    for (let i = 0; i < n; i++) {
      const hv = pjwHash(pairs[i].orig);
      let idx = hv % hashSize;
      const incr = 1 + (hv % (hashSize - 2));
      while (htab[idx] !== 0) {
        idx = (idx + incr) % hashSize;
      }
      htab[idx] = (i + 1) >>> 0;
    }
    for (let s = 0; s < hashSize; s++) {
      out.writeUInt32LE(htab[s] >>> 0, hashTableOff + s * 4);
    }
  }

  curO = origStringsOff;
  for (let i = 0; i < n; i++) {
    pairs[i].orig.copy(out, curO);
    out[curO + pairs[i].orig.length] = 0;
    curO += pairs[i].orig.length + 1;
  }
  curT = transStringsOff;
  for (let i = 0; i < n; i++) {
    pairs[i].trans.copy(out, curT);
    out[curT + pairs[i].trans.length] = 0;
    curT += pairs[i].trans.length + 1;
  }

  return out;
}

function generateCatalog() {
  const rng = makeRng(0x2270_cafe);
  const metadata = [
    ["Project-Id-Version", "atlas-suite 4.2.0"],
    ["Report-Msgid-Bugs-To", "i18n@atlas-suite.example"],
    ["POT-Creation-Date", "2026-08-14 09:30+0000"],
    ["PO-Revision-Date", "2026-11-22 18:45+0000"],
    ["Last-Translator", "Localization Team <l10n@atlas-suite.example>"],
    ["Language-Team", "Multilingual QA <qa@atlas-suite.example>"],
    ["Language", "ru"],
    ["MIME-Version", "1.0"],
    ["Content-Type", "text/plain; charset=UTF-8"],
    ["Content-Transfer-Encoding", "8bit"],
    [
      "Plural-Forms",
      "nplurals=3; plural=(n%10==1 && n%100!=11 ? 0 : n%10>=2 && n%10<=4 && (n%100<12 || n%100>14) ? 1 : 2);",
    ],
  ];

  const modules = [
    "src/auth/session.c",
    "src/billing/invoice.c",
    "src/storage/volume.c",
    "src/network/socket.c",
    "src/scheduler/queue.c",
    "src/reports/export.c",
    "src/editor/buffer.c",
    "src/cli/options.c",
    "src/notify/mailer.c",
    "src/ui/dashboard.c",
  ];
  const contexts = ["menu", "dialog", "button", "status", "error", "toolbar", "tooltip"];
  const nouns = [
    ["snapshot", "snapshots", "instantâneo", "instantâneos", "de instantâneos"],
    ["certificate", "certificates", "certificado", "certificados", "de certificados"],
    ["replica", "replicas", "réplica", "réplicas", "de réplicas"],
    ["pipeline", "pipelines", "fluxo", "fluxos", "de fluxos"],
    ["cluster", "clusters", "agrupamento", "agrupamentos", "de agrupamentos"],
    ["workspace", "workspaces", "espaço", "espaços", "de espaços"],
    ["endpoint", "endpoints", "ponto final", "pontos finais", "de pontos finais"],
    ["artifact", "artifacts", "artefato", "artefatos", "de artefatos"],
    ["checkpoint", "checkpoints", "ponto de controle", "pontos de controle", "de pontos de controle"],
    ["webhook", "webhooks", "gancho web", "ganchos web", "de ganchos web"],
  ];
  const verbs = [
    ["Synchronize", "Sincronizar"],
    ["Archive", "Arquivar"],
    ["Verify", "Verificar"],
    ["Inspect", "Inspecionar"],
    ["Export", "Exportar"],
    ["Restore", "Restaurar"],
    ["Compress", "Comprimir"],
    ["Validate", "Validar"],
    ["Schedule", "Agendar"],
    ["Rotate", "Rotacionar"],
  ];
  const accents = [
    "Configuração concluída — prontidão 100%",
    "Atenção: verifique o parâmetro \"%s\" antes de continuar",
    "Relatório gerado em\t%s\nCaminho: C:\\data\\exports\\%s",
    "Operação concluída com êxito… custo estimado: €%d",
    "Falha na conexão com o servidor \"%s\" (tentativa %d de %d)",
    "Resumo:\n\t• Itens verificados: %d\n\t• Avisos registrados: %d",
  ];

  const entries = [];
  const totalEntries = 820;

  for (let i = 0; i < totalEntries; i++) {
    const modA = pick(rng, modules);
    const modB = pick(rng, modules);
    const lineA = String(12 + Math.floor(rng() * 980));
    const lineB = String(12 + Math.floor(rng() * 980));
    const [verbEn, verbPt] = pick(rng, verbs);
    const [singEn, plurEn, form0, form1, form2] = pick(rng, nouns);

    const isObsolete = i >= totalEntries - 42;
    const isFuzzy = !isObsolete && i % 19 === 0;
    const isPlural = !isObsolete && i % 4 === 1;
    const hasCtxt = i % 3 === 0;
    const msgctxt = hasCtxt ? pick(rng, contexts) : null;

    const flags = [];
    if (isFuzzy) flags.push("fuzzy");
    if (isPlural || i % 2 === 0) flags.push("c-format");
    if (i % 11 === 0) flags.push("no-wrap");

    const occurrences = isObsolete
      ? []
      : i % 5 === 0
      ? [
          [modA, lineA],
          [modB, lineB],
        ]
      : [[modA, lineA]];

    const tcomment = i % 7 === 0 ? `Translator note #${i}: keep placeholder order` : null;
    const comment = i % 5 === 0 ? `Extracted: UI label for ${singEn} workflow` : null;
    const prevMsgid = isFuzzy ? `Legacy ${verbEn} ${singEn} #${i}` : null;

    if (isPlural) {
      const msgid = `[#${i}] %d ${singEn} queued for "${verbEn}"`;
      const msgid_plural = `[#${i}] %d ${plurEn} queued for "${verbEn}"`;
      const msgstr_plural = [
        `[#${i}] %d ${form0} na fila para "${verbPt}"`,
        `[#${i}] %d ${form1} na fila para "${verbPt}"`,
        `[#${i}] %d ${form2} na fila para "${verbPt}"`,
      ];
      entries.push({
        msgctxt,
        msgid,
        msgid_plural,
        msgstr: null,
        msgstr_plural,
        tcomment,
        comment,
        occurrences,
        flags,
        prevMsgid,
        obsolete: false,
        multiline: i % 3 === 1,
      });
    } else if (i % 6 === 0) {
      const detail = pick(rng, accents);
      const msgid = `[#${i}] ${verbEn} ${singEn}:\n\tStatus: "ready"\n\tPath: C:\\var\\${singEn}\\item_${i}`;
      const msgstr = `[#${i}] ${verbPt} ${form0}:\n\t${detail}`;
      entries.push({
        msgctxt,
        msgid,
        msgid_plural: null,
        msgstr,
        msgstr_plural: [],
        tcomment,
        comment,
        occurrences,
        flags,
        prevMsgid,
        obsolete: isObsolete,
        multiline: true,
      });
    } else {
      const msgid = `[#${i}] ${verbEn} active ${singEn} "%s" (code=%d)`;
      const msgstr = `[#${i}] ${verbPt} ${form0} ativo "%s" (código=%d)`;
      entries.push({
        msgctxt,
        msgid,
        msgid_plural: null,
        msgstr,
        msgstr_plural: [],
        tcomment,
        comment,
        occurrences,
        flags,
        prevMsgid,
        obsolete: isObsolete,
        multiline: i % 7 === 3,
      });
    }
  }

  // Emit .po text
  let po = "";
  po += "# Atlas Suite translation catalog\n";
  po += "# Distributed under the MIT License.\n\n";
  po += 'msgid ""\nmsgstr ""\n';
  for (const [k, v] of metadata) {
    po += `"${escapePo(k)}: ${escapePo(v)}\\n"\n`;
  }

  for (const e of entries) {
    po += "\n";
    if (e.tcomment) po += `# ${e.tcomment}\n`;
    if (e.comment) po += `#. ${e.comment}\n`;
    if (!e.obsolete && e.occurrences.length > 0) {
      po += `#: ${e.occurrences.map(([f, l]) => (l ? `${f}:${l}` : f)).join(" ")}\n`;
    }
    if (e.flags.length > 0) {
      po += `#, ${e.flags.join(", ")}\n`;
    }
    if (e.prevMsgid && !e.obsolete) {
      po += formatPoField("#| ", "msgid", e.prevMsgid, false);
    }
    const pfx = e.obsolete ? "#~ " : "";
    if (e.msgctxt !== null) {
      po += formatPoField(pfx, "msgctxt", e.msgctxt, false);
    }
    po += formatPoField(pfx, "msgid", e.msgid, e.multiline);
    if (e.msgid_plural !== null) {
      po += formatPoField(pfx, "msgid_plural", e.msgid_plural, e.multiline);
      for (let k = 0; k < e.msgstr_plural.length; k++) {
        po += formatPoField(pfx, `msgstr[${k}]`, e.msgstr_plural[k], e.multiline);
      }
    } else {
      po += formatPoField(pfx, "msgstr", e.msgstr ?? "", e.multiline);
    }
  }

  const poBytes = Buffer.from(po, "utf8");
  const moBytes = compileMoLe(metadata, entries);
  return { metadata, entries, poBytes, moBytes };
}

// --- Independent FNV-1a 64-bit Parity Oracle ---
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

const TAG_PO = 0x10n;
const TAG_META = 0x11n;
const TAG_PO_ENTRY = 0x12n;
const TAG_OCC = 0x13n;
const TAG_FLAG = 0x14n;
const TAG_PLURAL = 0x15n;
const TAG_MO = 0x20n;
const TAG_MO_ENTRY = 0x22n;

function mix(h, v) {
  return ((h ^ v) * FNV_PRIME) & MASK64;
}

function foldBytes(h0, buf) {
  let h = h0;
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldMetaPair(keyBuf, valBuf) {
  let mh = mix(FNV_OFFSET, TAG_META);
  mh = foldBytes(mh, keyBuf);
  mh = mix(mh, BigInt(keyBuf.length));
  mh = foldBytes(mh, valBuf);
  mh = mix(mh, BigInt(valBuf.length));
  mh = mix(mh, mh >> 32n);
  return mh;
}

function foldStringField(s) {
  const b = Buffer.from(s, "utf8");
  return [foldBytes(FNV_OFFSET, b), BigInt(b.length)];
}

function oracleOneCall(framed) {
  if (framed.length < 8) return REJECTED;
  const poLen = framed.readUInt32LE(0);
  if (poLen === 0 || 4 + poLen + 4 > framed.length) return REJECTED;
  const poBuf = framed.subarray(4, 4 + poLen);
  const moLen = framed.readUInt32LE(4 + poLen);
  if (moLen < 28 || 8 + poLen + moLen !== framed.length) return REJECTED;
  const moBuf = framed.subarray(8 + poLen, 8 + poLen + moLen);

  // 1. Parse .po independently from bytes
  const poText = poBuf.toString("utf8");
  const poParsed = parsePoIndependent(poText);

  let poMetaCnt = 0n;
  let poMetaSum = 0n;
  let poMetaXor = 0n;
  for (const [k, v] of poParsed.metadata) {
    const mh = foldMetaPair(Buffer.from(k, "utf8"), Buffer.from(v, "utf8"));
    poMetaSum = (poMetaSum + mh) & MASK64;
    poMetaXor ^= mh;
    poMetaCnt += 1n;
  }

  let hPo = FNV_OFFSET;
  let poEntryCount = 0n;
  for (const e of poParsed.entries) {
    let he = mix(FNV_OFFSET, TAG_PO_ENTRY);
    he = mix(he, e.obsolete ? 1n : 0n);

    const hasCtxt = e.msgctxt !== null ? 1n : 0n;
    const [hCtxt, lenCtxt] = e.msgctxt !== null ? foldStringField(e.msgctxt) : [FNV_OFFSET, 0n];
    he = mix(mix(mix(he, hasCtxt), hCtxt), lenCtxt);

    const [hId, lenId] = foldStringField(e.msgid);
    he = mix(mix(he, hId), lenId);

    const hasPl = e.msgid_plural !== null ? 1n : 0n;
    const [hPl, lenPl] = e.msgid_plural !== null ? foldStringField(e.msgid_plural) : [FNV_OFFSET, 0n];
    he = mix(mix(mix(he, hasPl), hPl), lenPl);

    if (e.msgid_plural === null) {
      const hasStr = e.msgstr !== null ? 1n : 0n;
      const [hStr, lenStr] = e.msgstr !== null ? foldStringField(e.msgstr) : [FNV_OFFSET, 0n];
      he = mix(mix(mix(he, hasStr), hStr), lenStr);
    } else {
      let hPforms = FNV_OFFSET;
      for (let k = 0; k < e.msgstr_plural.length; k++) {
        const b = Buffer.from(e.msgstr_plural[k], "utf8");
        const fh = foldBytes(FNV_OFFSET, b);
        hPforms = mix(mix(hPforms, TAG_PLURAL), BigInt(k));
        hPforms = mix(mix(hPforms, fh), BigInt(b.length));
      }
      he = mix(mix(he, BigInt(e.msgstr_plural.length)), hPforms);
    }

    let hFlags = FNV_OFFSET;
    for (const fl of e.flags) {
      const b = Buffer.from(fl, "utf8");
      hFlags = mix(hFlags, TAG_FLAG);
      hFlags = foldBytes(hFlags, b);
      hFlags = mix(hFlags, BigInt(b.length));
    }
    he = mix(mix(he, BigInt(e.flags.length)), hFlags);

    let hOccs = FNV_OFFSET;
    for (const [f, l] of e.occurrences) {
      const fb = Buffer.from(f, "utf8");
      const lb = Buffer.from(l, "utf8");
      hOccs = mix(hOccs, TAG_OCC);
      hOccs = foldBytes(hOccs, fb);
      hOccs = mix(hOccs, BigInt(fb.length));
      hOccs = foldBytes(hOccs, lb);
      hOccs = mix(hOccs, BigInt(lb.length));
    }
    he = mix(mix(he, BigInt(e.occurrences.length)), hOccs);

    hPo = mix(hPo, he);
    poEntryCount += 1n;
  }

  // 2. Parse .mo independently from bytes
  const magic = moBuf.readUInt32LE(0);
  const isLe = magic === 0x950412de;
  if (!isLe && magic !== 0xde120495) return REJECTED;
  const r32 = (off) => (isLe ? moBuf.readUInt32LE(off) : moBuf.readUInt32BE(off));
  const nstrings = r32(8);
  const origOff = r32(12);
  const transOff = r32(16);

  let moMetaCnt = 0n;
  let moMetaSum = 0n;
  let moMetaXor = 0n;
  let hMo = FNV_OFFSET;
  let moEntryCount = 0n;

  for (let i = 0; i < nstrings; i++) {
    const olen = r32(origOff + i * 8);
    const ooff = r32(origOff + i * 8 + 4);
    const tlen = r32(transOff + i * 8);
    const toff = r32(transOff + i * 8 + 4);
    const origSlice = moBuf.subarray(ooff, ooff + olen);
    const transSlice = moBuf.subarray(toff, toff + tlen);

    if (i === 0 && olen === 0) {
      for (const line of transSlice.toString("utf8").split("\n")) {
        const c = line.indexOf(":");
        if (c > 0) {
          const k = line.slice(0, c).trim();
          const v = line.slice(c + 1).trim();
          if (k.length > 0) {
            const mh = foldMetaPair(Buffer.from(k, "utf8"), Buffer.from(v, "utf8"));
            moMetaSum = (moMetaSum + mh) & MASK64;
            moMetaXor ^= mh;
            moMetaCnt += 1n;
          }
        }
      }
      continue;
    }

    const nulIdx = origSlice.indexOf(0);
    const hasPlural = nulIdx !== -1;
    const head = hasPlural ? origSlice.subarray(0, nulIdx) : origSlice;
    const pluralSlice = hasPlural ? origSlice.subarray(nulIdx + 1) : Buffer.alloc(0);

    const eotIdx = head.indexOf(4);
    const hasCtxt = eotIdx !== -1;
    const ctxtSlice = hasCtxt ? head.subarray(0, eotIdx) : Buffer.alloc(0);
    const msgidSlice = hasCtxt ? head.subarray(eotIdx + 1) : head;

    let he = mix(FNV_OFFSET, TAG_MO_ENTRY);
    he = mix(mix(mix(he, hasCtxt ? 1n : 0n), foldBytes(FNV_OFFSET, ctxtSlice)), BigInt(ctxtSlice.length));
    he = mix(mix(he, foldBytes(FNV_OFFSET, msgidSlice)), BigInt(msgidSlice.length));
    he = mix(mix(mix(he, hasPlural ? 1n : 0n), foldBytes(FNV_OFFSET, pluralSlice)), BigInt(pluralSlice.length));

    if (!hasPlural) {
      he = mix(mix(he, foldBytes(FNV_OFFSET, transSlice)), BigInt(transSlice.length));
    } else {
      let hPforms = FNV_OFFSET;
      let start = 0;
      let k = 0n;
      while (true) {
        const pnul = transSlice.indexOf(0, start);
        const seg = pnul === -1 ? transSlice.subarray(start) : transSlice.subarray(start, pnul);
        const fh = foldBytes(FNV_OFFSET, seg);
        hPforms = mix(mix(hPforms, TAG_PLURAL), k);
        hPforms = mix(mix(hPforms, fh), BigInt(seg.length));
        k += 1n;
        if (pnul === -1) break;
        start = pnul + 1;
      }
      he = mix(mix(he, k), hPforms);
    }

    hMo = mix(hMo, he);
    moEntryCount += 1n;
  }

  let hPoSec = mix(FNV_OFFSET, TAG_PO);
  hPoSec = mix(mix(mix(hPoSec, poMetaCnt), poMetaSum), poMetaXor);
  hPoSec = mix(mix(hPoSec, poEntryCount), hPo);

  let hMoSec = mix(FNV_OFFSET, TAG_MO);
  hMoSec = mix(mix(mix(hMoSec, moMetaCnt), moMetaSum), moMetaXor);
  hMoSec = mix(mix(hMoSec, moEntryCount), hMo);

  let h = mix(mix(FNV_OFFSET, hPoSec), hMoSec);
  if (h === REJECTED) h ^= 1n;
  return {
    checksum: h,
    poMetaCnt: Number(poMetaCnt),
    poEntryCount: Number(poEntryCount),
    moMetaCnt: Number(moMetaCnt),
    moEntryCount: Number(moEntryCount),
  };
}

function unescapePoJs(raw) {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === "\\" && i + 1 < raw.length) {
      i++;
      const c = raw[i];
      if (c === "n") out += "\n";
      else if (c === "r") out += "\r";
      else if (c === "t") out += "\t";
      else if (c === '"') out += '"';
      else if (c === "\\") out += "\\";
      else throw new Error("unexpected escape: " + c);
    } else {
      out += raw[i];
    }
  }
  return out;
}

function parsePoIndependent(text) {
  const lines = text.split(/\r?\n/);
  const entries = [];
  let metadata = [];
  let cur = null;
  let field = null;
  let pidx = 0;
  let seenHeader = false;

  const flush = () => {
    if (!cur) return;
    if (!seenHeader && !cur.obsolete && cur.msgctxt === null && cur.msgid === "" && cur.msgstr !== null) {
      seenHeader = true;
      for (const ml of cur.msgstr.split("\n")) {
        const sep = ml.indexOf(": ");
        if (sep > 0) {
          metadata.push([ml.slice(0, sep), ml.slice(sep + 2).trim()]);
        }
      }
    } else {
      entries.push(cur);
    }
    cur = null;
    field = null;
  };

  const ensureEntry = (obs) => {
    if (!cur) {
      cur = {
        msgctxt: null,
        msgid: "",
        msgid_plural: null,
        msgstr: null,
        msgstr_plural: [],
        flags: [],
        occurrences: [],
        obsolete: obs,
        hasMsgstr: false,
      };
    }
  };

  let pastHeader = false;
  for (const rawLine of lines) {
    let line = rawLine.trim();
    if (!line) continue;
    let obs = false;
    if (line.startsWith("#~ ")) {
      obs = true;
      line = line.slice(3).trim();
    } else if (line.startsWith("#~|")) {
      continue;
    }

    if (line.startsWith('"')) {
      const inner = unescapePoJs(line.slice(1, -1));
      if (field === "msgctxt") cur.msgctxt += inner;
      else if (field === "msgid") cur.msgid += inner;
      else if (field === "msgid_plural") cur.msgid_plural += inner;
      else if (field === "msgstr") cur.msgstr += inner;
      else if (field === "msgstr_plural") cur.msgstr_plural[pidx] += inner;
      continue;
    }

    if (!obs && line.startsWith("#")) {
      if (!pastHeader && (line === "#" || line.startsWith("# "))) continue;
      if (cur && cur.hasMsgstr) flush();
      pastHeader = true;
      ensureEntry(false);
      if (line.startsWith("#: ")) {
        for (const tok of line.slice(3).trim().split(/\s+/)) {
          if (!tok) continue;
          const ci = tok.indexOf(":");
          if (ci !== -1 && /^\d*$/.test(tok.slice(ci + 1))) {
            cur.occurrences.push([tok.slice(0, ci), tok.slice(ci + 1)]);
          } else {
            cur.occurrences.push([tok, ""]);
          }
        }
      } else if (line.startsWith("#, ")) {
        for (const f of line.slice(3).split(",")) {
          const tf = f.trim();
          if (tf) cur.flags.push(tf);
        }
      } else if (line.startsWith("#| ")) {
        field = "prev";
      }
      continue;
    }

    pastHeader = true;
    if (line.startsWith("msgctxt ")) {
      if (cur && cur.hasMsgstr) flush();
      ensureEntry(obs);
      if (obs) cur.obsolete = true;
      cur.msgctxt = unescapePoJs(line.slice(8).trim().slice(1, -1));
      field = "msgctxt";
    } else if (line.startsWith("msgid_plural ")) {
      cur.msgid_plural = unescapePoJs(line.slice(13).trim().slice(1, -1));
      field = "msgid_plural";
    } else if (line.startsWith("msgid ")) {
      if (cur && cur.hasMsgstr) flush();
      ensureEntry(obs);
      cur.obsolete = obs;
      cur.msgid = unescapePoJs(line.slice(6).trim().slice(1, -1));
      field = "msgid";
    } else if (line.startsWith("msgstr[")) {
      const rb = line.indexOf("]");
      pidx = Number(line.slice(7, rb));
      const lit = line.slice(rb + 1).trim();
      while (cur.msgstr_plural.length <= pidx) cur.msgstr_plural.push("");
      cur.msgstr_plural[pidx] = unescapePoJs(lit.slice(1, -1));
      cur.hasMsgstr = true;
      field = "msgstr_plural";
    } else if (line.startsWith("msgstr ")) {
      cur.msgstr = unescapePoJs(line.slice(7).trim().slice(1, -1));
      cur.hasMsgstr = true;
      field = "msgstr";
    }
  }
  flush();
  return { metadata, entries };
}

const { poBytes, moBytes } = generateCatalog();
const headerPo = Buffer.alloc(4);
headerPo.writeUInt32LE(poBytes.length >>> 0, 0);
const headerMo = Buffer.alloc(4);
headerMo.writeUInt32LE(moBytes.length >>> 0, 0);
const framed = Buffer.concat([headerPo, poBytes, headerMo, moBytes]);

writeFileSync(OUT_PATH, framed);
const sha256 = createHash("sha256").update(framed).digest("hex");
const oracle = oracleOneCall(framed);

console.log(`fixture.bin: ${framed.length} bytes (${(framed.length / 1024).toFixed(2)} KiB)`);
console.log(`  po_bytes:  ${poBytes.length} bytes (${oracle.poEntryCount} entries, ${oracle.poMetaCnt} metadata)`);
console.log(`  mo_bytes:  ${moBytes.length} bytes (${oracle.moEntryCount} entries, ${oracle.moMetaCnt} metadata)`);
console.log(`  sha256:    ${sha256}`);
console.log(`  fnv1a hex: 0x${oracle.checksum.toString(16).padStart(16, "0")}`);
console.log(`  fnv1a dec: ${oracle.checksum.toString(10)}`);
