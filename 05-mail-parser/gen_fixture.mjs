#!/usr/bin/env node
// Deterministic fixture generator for 05-mail-parser benchmark.
// Produces 60 realistic RFC 5322 / MIME emails separated by NUL (\x00).
// Zero Math.random(), zero wall-clock timestamps.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// Deterministic PRNG (Mulberry32)
function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

function encodeBase64Lines(buf, lineLen = 76) {
  const b64 = Buffer.from(buf).toString('base64');
  const lines = [];
  for (let i = 0; i < b64.length; i += lineLen) {
    lines.push(b64.slice(i, i + lineLen));
  }
  return lines.join('\r\n');
}

function encodeRfc2047B(str) {
  const b64 = Buffer.from(str, 'utf8').toString('base64');
  return `=?UTF-8?B?${b64}?=`;
}

function encodeRfc2047Q(str) {
  const bytes = Buffer.from(str, 'utf8');
  let out = '';
  for (const b of bytes) {
    if (b === 0x20) {
      out += '_';
    } else if (
      (b >= 0x41 && b <= 0x5a) ||
      (b >= 0x61 && b <= 0x7a) ||
      (b >= 0x30 && b <= 0x39) ||
      b === 0x2d ||
      b === 0x2e ||
      b === 0x21 ||
      b === 0x2f
    ) {
      out += String.fromCharCode(b);
    } else {
      out += '=' + b.toString(16).toUpperCase().padStart(2, '0');
    }
  }
  return `=?UTF-8?Q?${out}?=`;
}

// Strict RFC 2045 Quoted-Printable encoder with soft line breaks (=\r\n)
// and NO trailing spaces/tabs before CRLF so Blood and Rust decode byte-for-byte identically.
function encodeQuotedPrintable(text) {
  const rawLines = text.split('\r\n');
  const encodedLines = [];
  for (const line of rawLines) {
    const bytes = Buffer.from(line, 'utf8');
    let cur = '';
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      const isLast = i === bytes.length - 1;
      let tok;
      if (b === 0x3d) {
        tok = '=3D';
      } else if ((b === 0x20 || b === 0x09) && isLast) {
        tok = '=' + b.toString(16).toUpperCase().padStart(2, '0');
      } else if (b === 0x09 || (b >= 0x20 && b <= 0x7e)) {
        tok = String.fromCharCode(b);
      } else {
        tok = '=' + b.toString(16).toUpperCase().padStart(2, '0');
      }
      if (cur.length + tok.length > 73) {
        encodedLines.push(cur + '=');
        cur = tok;
      } else {
        cur += tok;
      }
    }
    encodedLines.push(cur);
  }
  return encodedLines.join('\r\n');
}

const SENDERS = [
  { name: 'Ana Beatriz Silva', email: 'ana.silva@financeiro.example.com' },
  { name: 'João Pedro Costa', email: 'joao.costa@engenharia.example.org' },
  { name: 'Camila Ferreira', email: 'camila.ferreira@operacoes.example.net' },
  { name: 'Lucas Mendes', email: 'lucas.mendes@arquitetura.example.com' },
  { name: 'Mariana Oliveira', email: 'mariana.oliveira@produto.example.org' },
  { name: 'Rafael Souza', email: 'rafael.souza@seguranca.example.com' },
  { name: 'Fernanda Lima', email: 'fernanda.lima@suporte.example.net' },
  { name: 'Gustavo Rocha', email: 'gustavo.rocha@dados.example.org' },
];

const RECIPIENTS = [
  { name: 'Equipe Core', email: 'core@example.com' },
  { name: 'Diretoria Técnica', email: 'diretoria@example.com' },
  { name: 'Auditoria Interna', email: 'auditoria@example.org' },
  { name: 'Platô Infra', email: 'infra@example.net' },
  { name: 'Carlos Eduardo', email: 'carlos.eduardo@parceiros.example.com' },
  { name: 'Patrícia Alves', email: 'patricia.alves@clientes.example.org' },
  { name: 'Bruno Nogueira', email: 'bruno.nogueira@dev.example.com' },
  { name: 'Juliana Martins', email: 'juliana.martins@qa.example.net' },
];

const TOPICS = [
  'Relatório financeiro consolidado e conciliação bancária',
  'Atualização de infraestrutura: latência p99 e migração de cluster',
  'Confirmação de faturamento, notas fiscais e revisão contratual',
  'Auditoria de segurança — rotação de chaves e políticas SPF/DKIM',
  'Resumo semanal de métricas: conversão, retenção e custos',
  'Planejamento trimestral de entregas e capacidade operacional',
];

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function buildEmail(idx, rng) {
  const sender = SENDERS[idx % SENDERS.length];
  const recipCount = 2 + (rng() % 4); // 2..5 recipients
  const toList = [];
  for (let r = 0; r < recipCount; r++) {
    const rec = RECIPIENTS[(idx * 3 + r) % RECIPIENTS.length];
    if (r % 2 === 0) {
      toList.push(`"${rec.name}" <${rec.email}>`);
    } else {
      toList.push(`${encodeRfc2047B(rec.name)} <${rec.email}>`);
    }
  }
  const toHeader = toList.join(',\r\n ');

  const fromHeader =
    idx % 3 === 0
      ? `${encodeRfc2047Q(sender.name)} <${sender.email}>`
      : idx % 3 === 1
        ? `${encodeRfc2047B(sender.name)} <${sender.email}>`
        : `"${sender.name}" <${sender.email}>`;

  const topic = TOPICS[idx % TOPICS.length];
  let subjectHeader;
  if (idx % 3 === 0) {
    // Multi-line folded ASCII subject
    subjectHeader = `Quarterly Operations Digest #${String(idx + 1).padStart(3, '0')}\r\n Cluster Telemetry and Billing Reconciliation Batch ${100 + idx}`;
  } else if (idx % 3 === 1) {
    // RFC 2047 Base64 (adjacent encoded-words across folded line)
    const partA = `[Lote #${String(idx + 1).padStart(3, '0')}] `;
    subjectHeader = `${encodeRfc2047B(partA)}\r\n ${encodeRfc2047B(topic)}`;
  } else {
    // RFC 2047 Q-encoding mixed with ASCII suffix
    subjectHeader = `${encodeRfc2047Q(topic)} (Ref #${2000 + idx})`;
  }

  const dow = DAYS[idx % 7];
  const day = String(1 + (idx % 28)).padStart(2, '0');
  const mon = MONTHS[idx % 12];
  const hour = String(8 + (idx % 12)).padStart(2, '0');
  const min = String((idx * 7) % 60).padStart(2, '0');
  const sec = String((idx * 13) % 60).padStart(2, '0');
  const dateHeader = `${dow}, ${day} ${mon} 2026 ${hour}:${min}:${sec} -0300`;
  const msgId = `msg-2026-${String(idx + 1).padStart(4, '0')}-${(rng() >>> 0).toString(16).padStart(8, '0')}@mail.example.org`;

  const mixBoundary = `----=_Part_Mix_${String(idx).padStart(4, '0')}_${(rng() & 0xffff).toString(16)}`;
  const altBoundary = `----=_Part_Alt_${String(idx).padStart(4, '0')}_${(rng() & 0xffff).toString(16)}`;

  // Build rich plain-text body (16 lines with UTF-8 accents and '=' characters)
  const plainLines = [
    `Olá equipe,`,
    ``,
    `Segue o detalhamento do lote #${idx + 1} referente a: ${topic}.`,
    `Resumo numérico: taxa_conversao=4.85%, margem_liquida=31.20%, latencia_p99=14.3ms.`,
  ];
  for (let p = 0; p < 12; p++) {
    const val = 1000 + ((rng() % 9000) | 0);
    const pct = 10 + ((rng() % 85) | 0);
    plainLines.push(
      `Item ${String(p + 1).padStart(2, '0')}: validação automática concluída com saldo=R$ ${val},00 (${pct}% da meta prevista) — região São Paulo / América do Sul.`
    );
  }
  plainLines.push(``);
  plainLines.push(`Atenciosamente,`);
  plainLines.push(`${sender.name}`);
  const plainBodyRaw = plainLines.join('\r\n');
  const plainBodyEncoded = encodeQuotedPrintable(plainBodyRaw);

  // Build rich HTML body
  const htmlRows = [];
  for (let p = 0; p < 10; p++) {
    const code = `SKU-${String(idx * 10 + p).padStart(5, '0')}`;
    const qty = 1 + (rng() % 50);
    const total = 150 + (rng() % 4500);
    htmlRows.push(
      `<tr><td>${code}</td><td>Operação #${p + 1} — revisão técnica</td><td>${qty}</td><td>R$ ${total},00</td></tr>`
    );
  }
  const htmlBodyRaw = [
    `<!DOCTYPE html>`,
    `<html lang="pt-BR">`,
    `<head><meta charset="utf-8"><title>Lote #${idx + 1}</title></head>`,
    `<body>`,
    `<h1>${topic}</h1>`,
    `<p>Mensagem gerada automaticamente para conferência do lote <strong>#${idx + 1}</strong> (status=OK).</p>`,
    `<table border="1" cellpadding="4">`,
    `<thead><tr><th>Código</th><th>Descrição</th><th>Qtd</th><th>Valor</th></tr></thead>`,
    `<tbody>`,
    ...htmlRows,
    `</tbody>`,
    `</table>`,
    `<p>Assinado por <em>${sender.name}</em> &lt;${sender.email}&gt;.</p>`,
    `</body>`,
    `</html>`,
  ].join('\r\n');

  const htmlUseBase64 = idx % 2 === 1;
  const htmlCte = htmlUseBase64 ? 'base64' : 'quoted-printable';
  const htmlBodyEncoded = htmlUseBase64
    ? encodeBase64Lines(Buffer.from(htmlBodyRaw, 'utf8'))
    : encodeQuotedPrintable(htmlBodyRaw);

  // Build 1 or 2 Base64 binary attachments per email
  const attCount = idx % 2 === 0 ? 2 : 1;
  const attParts = [];
  for (let a = 0; a < attCount; a++) {
    const payloadLen = 1024 + ((rng() % 1536) | 0); // 1024..2559 bytes
    const payload = Buffer.alloc(payloadLen);
    const headerTag = a === 0 ? `%PDF-1.4\n%Lote-${idx}-Att-${a}\n` : `BIN_RECORD_${idx}_${a}:`;
    payload.write(headerTag, 0, 'ascii');
    for (let k = headerTag.length; k < payloadLen; k++) {
      payload[k] = (rng() ^ (k * 31 + idx * 17)) & 0xff;
    }
    const fname = a === 0 ? `relatorio_${String(idx + 1).padStart(3, '0')}.pdf` : `anexo_${String(idx + 1).padStart(3, '0')}_${a}.bin`;
    const ctype = a === 0 ? 'application/pdf' : 'application/octet-stream';
    attParts.push(
      [
        `--${mixBoundary}`,
        `Content-Type: ${ctype}; name="${fname}"`,
        `Content-Disposition: attachment; filename="${fname}"`,
        `Content-Transfer-Encoding: base64`,
        ``,
        encodeBase64Lines(payload),
      ].join('\r\n')
    );
  }

  const headers = [
    `Received: from smtp-out-${(idx % 4) + 1}.example.org ([198.51.100.${10 + (idx % 200)}])`,
    ` by mx.example.com with ESMTPS id q${String(idx).padStart(4, '0')}abc`,
    ` (version=TLS1_3 cipher=TLS_AES_256_GCM_SHA384); ${dateHeader}`,
    `From: ${fromHeader}`,
    `To: ${toHeader}`,
    `Date: ${dateHeader}`,
    `Message-ID: <${msgId}>`,
    `Subject: ${subjectHeader}`,
    `MIME-Version: 1.0`,
    `X-Mailer: BloodSniper-BenchGen/1.0`,
    `Content-Type: multipart/mixed; boundary="${mixBoundary}"`,
  ];

  const parts = [
    headers.join('\r\n'),
    ``,
    `This is a multi-part message in MIME format.`,
    `--${mixBoundary}`,
    `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
    ``,
    `--${altBoundary}`,
    `Content-Type: text/plain; charset="utf-8"`,
    `Content-Transfer-Encoding: quoted-printable`,
    ``,
    plainBodyEncoded,
    `--${altBoundary}`,
    `Content-Type: text/html; charset="utf-8"`,
    `Content-Transfer-Encoding: ${htmlCte}`,
    ``,
    htmlBodyEncoded,
    `--${altBoundary}--`,
    ...attParts,
    `--${mixBoundary}--`,
    ``,
  ];

  const raw = parts.join('\r\n');
  if (raw.includes('\x00')) {
    throw new Error(`Email ${idx} unexpectedly contains NUL byte`);
  }
  return Buffer.from(raw, 'utf8');
}

const rng = makeRng(0x05_4d41494c);
const EMAIL_COUNT = 60;
const chunks = [];
for (let i = 0; i < EMAIL_COUNT; i++) {
  if (i > 0) chunks.push(Buffer.from([0]));
  chunks.push(buildEmail(i, rng));
}

const fixture = Buffer.concat(chunks);
writeFileSync(OUT_PATH, fixture);
const sha = createHash('sha256').update(fixture).digest('hex');
console.log(`05-mail-parser fixture.bin: ${EMAIL_COUNT} emails, ${fixture.length} bytes, sha256=${sha}`);
