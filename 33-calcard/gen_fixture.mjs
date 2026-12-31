#!/usr/bin/env node
// Deterministic fixture generator for 33-calcard benchmark.
// Emits 32 concatenated RFC 5545 iCalendar (16 VCALENDAR, 3 VEVENT + 1 VALARM each = 48 events)
// and RFC 6350 vCard 4.0 (16 VCARD) objects (~60 KiB total), with UTF-8-safe 75-octet line folding.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Fold a single content line to <= 75 UTF-8 octets per RFC 5545 §3.1 / RFC 6350 §3.2,
// never splitting a multi-byte UTF-8 character and never splitting immediately after '\'.
function foldLine75(line) {
  const maxBytes = 75;
  if (Buffer.byteLength(line, "utf8") <= maxBytes) {
    return line;
  }
  const chars = Array.from(line);
  const parts = [];
  let cur = "";
  let curBytes = 0;
  let limit = maxBytes;

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const chBytes = Buffer.byteLength(ch, "utf8");
    const nextIsEscapeSecond = ch === "\\" && i + 1 < chars.length;
    const needed = nextIsEscapeSecond ? chBytes + Buffer.byteLength(chars[i + 1], "utf8") : chBytes;
    if (cur.length > 0 && curBytes + needed > limit) {
      parts.push(cur);
      cur = " " + ch;
      curBytes = 1 + chBytes;
      limit = maxBytes;
    } else {
      cur += ch;
      curBytes += chBytes;
    }
  }
  if (cur.length > 0) {
    parts.push(cur);
  }
  return parts.join("\r\n");
}

function buildLines(lines) {
  return lines.map(foldLine75).join("\r\n") + "\r\n";
}

const cities = [
  { city: "São Paulo", region: "SP", postal: "01310-100", country: "Brasil", street: "1578 Av. Paulista" },
  { city: "Curitiba", region: "PR", postal: "80010-000", country: "Brasil", street: "420 Rua XV de Novembro" },
  { city: "Lisboa", region: "LX", postal: "1100-148", country: "Portugal", street: "92 Av. da Liberdade" },
  { city: "München", region: "BY", postal: "80331", country: "Deutschland", street: "18 Marienplatz" },
];

const people = [
  { family: "Silva", given: "Ana", middle: "Clara", prefix: "Dra.", suffix: "PhD", org: "Nerd Ofertas", unit: "Engenharia" },
  { family: "Almeida", given: "Bruno", middle: "Henrique", prefix: "Sr.", suffix: "Jr.", org: "Blood Labs", unit: "Compiladores" },
  { family: "Ferreira", given: "Camila", middle: "Beatriz", prefix: "Sra.", suffix: "MSc", org: "Nerd Ofertas", unit: "Infraestrutura" },
  { family: "Oliveira", given: "Diego", middle: "Rafael", prefix: "Eng.", suffix: "III", org: "Sniper Systems", unit: "Runtime" },
  { family: "Mendes", given: "Elena", middle: "Sofia", prefix: "Profa.", suffix: "PhD", org: "Blood Labs", unit: "WebAssembly" },
  { family: "Costa", given: "Fábio", middle: "Lucas", prefix: "Sr.", suffix: "MBA", org: "Nerd Ofertas", unit: "Produto" },
  { family: "Rocha", given: "Gabriela", middle: "Luísa", prefix: "Dra.", suffix: "MSc", org: "Sniper Systems", unit: "Segurança" },
  { family: "Pereira", given: "Hugo", middle: "André", prefix: "Sr.", suffix: "Sr.", org: "Blood Labs", unit: "Qualidade" },
];

const topics = [
  "Revisão de Arquitetura — Compilador & WASM",
  "Planejamento de Sprint — Métricas e Latência",
  "Auditoria de Segurança — Validação RFC 5545",
  "Workshop Técnico — Otimização Zero-Copy",
];

function makeCalendar(idx) {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Blood-Bench//CalCard Suite 1.0//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
  ];

  for (let e = 0; e < 3; e++) {
    const seq = idx * 3 + e;
    const day = String(1 + (seq % 28)).padStart(2, "0");
    const hour = String(9 + (e * 3)).padStart(2, "0");
    const endHour = String(10 + (e * 3)).padStart(2, "0");
    const topic = topics[seq % topics.length];
    const loc = cities[seq % cities.length];
    const p1 = people[seq % people.length];
    const p2 = people[(seq + 3) % people.length];
    const email1 = `${p1.given.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")}.${p1.family.toLowerCase()}@example.com`;
    const email2 = `${p2.given.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")}.${p2.family.toLowerCase()}@example.com`;

    lines.push("BEGIN:VEVENT");
    lines.push(`UID:evt-${String(idx).padStart(2, "0")}-${e}@bench.nerdofertas.local`);
    lines.push(`DTSTAMP:202612${day}T080000Z`);
    lines.push(`DTSTART:202612${day}T${hour}0000Z`);
    lines.push(`DTEND:202612${day}T${endHour}3000Z`);
    lines.push(`SUMMARY:${topic} #${seq + 1}`);
    lines.push(`LOCATION:Sala ${101 + (seq % 12)}\\, ${loc.street}\\; ${loc.city} (${loc.country})`);
    lines.push(
      `DESCRIPTION:Pauta da sessão #${seq + 1} (${loc.city}):\\n` +
      `1. Análise de desempenho em nativo e WebAssembly\\, cobrindo parsing e dobragem UTF-8 a 75 octetos\\;\\n` +
      `2. Revisão de caminhos críticos\\\\benchmarks e plano de lançamento com atenção especial à estabilidade.`
    );
    lines.push("STATUS:CONFIRMED");
    lines.push("TRANSP:OPAQUE");
    lines.push(`ORGANIZER;CN="${p1.given} ${p1.family}":mailto:${email1}`);
    lines.push(`ATTENDEE;CN="${p1.given} ${p1.family}";ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED;RSVP=TRUE:mailto:${email1}`);
    lines.push(`ATTENDEE;CN="${p2.given} ${p2.family}";ROLE=OPT-PARTICIPANT;PARTSTAT=TENTATIVE;RSVP=FALSE:mailto:${email2}`);
    lines.push("BEGIN:VALARM");
    lines.push("ACTION:DISPLAY");
    lines.push("TRIGGER:-PT15M");
    lines.push(`DESCRIPTION:Lembrete automático 15 min antes — ${topic} #${seq + 1}`);
    lines.push("END:VALARM");
    lines.push("END:VEVENT");
  }

  lines.push("END:VCALENDAR");
  return buildLines(lines);
}

function makeVCard(idx) {
  const p = people[idx % people.length];
  const loc = cities[idx % cities.length];
  const slug = `${p.given.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")}.${p.family.toLowerCase()}.${idx}`;
  const fullName = `${p.prefix} ${p.given} ${p.middle} ${p.family} #${idx + 1}`;

  const lines = [
    "BEGIN:VCARD",
    "VERSION:4.0",
    `UID:urn:uuid:10000000-0000-4000-8000-${String(idx + 1).padStart(12, "0")}`,
    `FN:${fullName}`,
    `N:${p.family};${p.given};${p.middle};${p.prefix};${p.suffix}`,
    `EMAIL;TYPE=work;PREF=1:${slug}@nerdofertas.example`,
    `EMAIL;TYPE=home:${slug}@personal.example`,
    `TEL;TYPE=work,voice:+55-11-3000-${String(1000 + idx)}`,
    `TEL;TYPE=cell:+55-11-99000-${String(2000 + idx)}`,
    `ADR;TYPE=work:CP-${100 + idx};Andar ${1 + (idx % 18)};${loc.street};${loc.city};${loc.region};${loc.postal};${loc.country}`,
    `ORG:${p.org};${p.unit};Squad-${1 + (idx % 4)}`,
    `TITLE:Engenheiro Principal de Sistemas — ${p.unit}`,
    `NOTE:Contato técnico #${idx + 1} em ${loc.city}\\, responsável por parsers RFC 5545/6350\\;\\n` +
      `Disponível em horário comercial\\\\plantão para validação de conformidade UTF-8 e folding.`,
    "END:VCARD",
  ];
  return buildLines(lines);
}

const chunks = [];
for (let i = 0; i < 16; i++) {
  chunks.push(makeCalendar(i));
  chunks.push(makeVCard(i));
}

const payload = Buffer.from(chunks.join(""), "utf8");
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, payload);
console.log(`wrote ${outPath}: ${payload.length} bytes (16 VCALENDAR + 16 VCARD, 48 VEVENTs)`);
