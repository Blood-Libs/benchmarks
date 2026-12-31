#!/usr/bin/env node
// Deterministic generator + independent JS byte-level oracle for the 226-java-properties
// benchmark fixture (`fixture.bin`).
// Zero external dependencies; outputs identical SHA-256 on every run.

import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(HERE, "fixture.bin");

// Mulberry32 deterministic PRNG
function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}

function randInt(rng, lo, hi) {
  return lo + Math.floor(rng() * (hi - lo + 1));
}

// Convert a string containing ASCII + Latin-1 (U+00A0..U+00FF) to raw ISO-8859-1 bytes.
function toLatin1Bytes(str) {
  const out = Buffer.alloc(str.length);
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code > 0xff || (code >= 0x80 && code <= 0x9f)) {
      throw new Error(`Non-ISO-8859-1 printable code point U+${code.toString(16)} in fixture`);
    }
    out[i] = code;
  }
  return out;
}

function buildFixture() {
  const rng = makeRng(0x226a7072);
  const chunks = [];
  const expectedEntries = [];
  let expectedComments = 0;

  const pushRaw = (s) => chunks.push(toLatin1Bytes(s));
  const addComment = (prefix, body, eol = "\n") => {
    pushRaw(`${prefix}${body}${eol}`);
    expectedComments += 1;
  };
  const addBlank = (ws = "", eol = "\n") => {
    pushRaw(`${ws}${eol}`);
  };
  const addEntry = (rawLine, expKey, expVal, eol = "\n") => {
    pushRaw(`${rawLine}${eol}`);
    expectedEntries.push([expKey, expVal]);
  };

  // =========================================================================
  // Section 1: Spring Boot application.properties & microservices profiles
  // =========================================================================
  addComment("# ", "========================================================================");
  addComment("# ", "Spring Boot Production & Multi-Region Microservice Configuration Bundle");
  addComment("! ", "Standard java.util.Properties (ISO-8859-1 + Unicode escapes + continuations)");
  addComment("# ", "========================================================================");
  addBlank();

  const services = [
    "orders", "payments", "billing", "catalog", "inventory", "shipping",
    "identity", "notifications", "analytics", "search", "ledger", "webhooks",
    "checkout", "pricing", "recommendations", "audit",
  ];
  const envs = ["prod", "staging", "canary", "eu-west", "us-east", "sa-east"];
  const hosts = [
    "db-primary.internal", "db-replica-01.internal", "db-replica-02.internal",
    "cache-cluster.internal", "kafka-broker-01.internal", "kafka-broker-02.internal",
    "grpc-gateway.internal", "otel-collector.internal",
  ];
  const logLevels = ["INFO", "WARN", "ERROR", "DEBUG", "TRACE"];
  const dialects = [
    "org.hibernate.dialect.PostgreSQLDialect",
    "org.hibernate.dialect.MySQL8Dialect",
    "org.hibernate.dialect.H2Dialect",
  ];
  const seps = ["=", " = ", ": ", ":", " ", "\t"];

  // Core realistic Spring Boot entries (mixed separators, URLs, templates, pools)
  for (let si = 0; si < services.length; si++) {
    const svc = services[si];
    const eol = si % 5 === 0 ? "\r\n" : "\n";
    addComment(si % 2 === 0 ? "# " : "! ", `Service module: ${svc} (cluster configuration)`, eol);
    if (si % 4 === 0) {
      // Comment ending with a literal backslash: MUST NOT continue onto the next line!
      addComment("# ", `Note: Windows-style path prefix C:/srv/${svc}\\`, eol);
    }

    const base = `spring.cloud.${svc}`;
    const port = 8080 + si * 10;
    const host = hosts[si % hosts.length];
    const env = envs[si % envs.length];

    addEntry(`${base}.server.port=${port}`, `${base}.server.port`, `${port}`, eol);
    addEntry(
      `${base}.server.servlet.context-path = /api/v${1 + (si % 3)}/${svc}`,
      `${base}.server.servlet.context-path`,
      `/api/v${1 + (si % 3)}/${svc}`,
      eol,
    );
    addEntry(
      `${base}.datasource.url=jdbc:postgresql://${host}:5432/${svc}_${env}?sslmode=require&prepareThreshold=5&tcpKeepAlive=true`,
      `${base}.datasource.url`,
      `jdbc:postgresql://${host}:5432/${svc}_${env}?sslmode=require&prepareThreshold=5&tcpKeepAlive=true`,
      eol,
    );
    addEntry(
      `${base}.datasource.hikari.maximum-pool-size: ${16 + (si % 4) * 8}`,
      `${base}.datasource.hikari.maximum-pool-size`,
      `${16 + (si % 4) * 8}`,
      eol,
    );
    addEntry(
      `${base}.datasource.hikari.minimum-idle ${4 + (si % 4) * 2}`,
      `${base}.datasource.hikari.minimum-idle`,
      `${4 + (si % 4) * 2}`,
      eol,
    );
    addEntry(
      `${base}.datasource.hikari.connection-timeout\t${3000 + si * 250}`,
      `${base}.datasource.hikari.connection-timeout`,
      `${3000 + si * 250}`,
      eol,
    );
    addEntry(
      `${base}.jpa.properties.hibernate.dialect = ${dialects[si % dialects.length]}`,
      `${base}.jpa.properties.hibernate.dialect`,
      dialects[si % dialects.length],
      eol,
    );
    addEntry(
      `${base}.kafka.bootstrap-servers: kafka-01.internal:9092,kafka-02.internal:9092,kafka-03.internal:9092`,
      `${base}.kafka.bootstrap-servers`,
      `kafka-01.internal:9092,kafka-02.internal:9092,kafka-03.internal:9092`,
      eol,
    );
    addEntry(
      `${base}.logging.level.root=${logLevels[si % logLevels.length]}`,
      `${base}.logging.level.root`,
      logLevels[si % logLevels.length],
      eol,
    );

    // Multi-line SQL continuation with leading spaces & tabs
    const sqlLine1 = `SELECT e.id, e.tenant_id, e.status, e.updated_at `;
    const sqlLine2 = `FROM ${svc}_events e `;
    const sqlLine3 = `WHERE e.env = '${env}' AND e.archived = false `;
    const sqlLine4 = `ORDER BY e.updated_at DESC LIMIT ${50 + si * 10}`;
    addEntry(
      `${base}.query.active = ${sqlLine1}\\${eol}    ${sqlLine2}\\${eol}\t\t${sqlLine3}\\${eol}  ${sqlLine4}`,
      `${base}.query.active`,
      sqlLine1 + sqlLine2 + sqlLine3 + sqlLine4,
      eol,
    );

    // Additional realistic feature flags, circuit breakers, timeouts, headers, and endpoints
    for (let k = 0; k < 58; k++) {
      const sep = seps[(si * 7 + k) % seps.length];
      const subkind = k % 10;
      const idx = `${si}_${k}`;
      if (subkind === 0) {
        const key = `${base}.feature.flag_${k}.enabled`;
        const val = (si + k) % 2 === 0 ? "true" : "false";
        addEntry(`${key}${sep}${val}`, key, val, eol);
      } else if (subkind === 1) {
        const key = `${base}.resilience4j.circuitbreaker.instances.op_${k}.failure-rate-threshold`;
        const val = `${25 + ((si * 13 + k * 7) % 50)}`;
        addEntry(`${key}${sep}${val}`, key, val, eol);
      } else if (subkind === 2) {
        const key = `${base}.cache.region_${k}.ttl-seconds`;
        const val = `${60 + ((k * 45 + si * 30) % 3600)}`;
        addEntry(`${key}${sep}${val}`, key, val, eol);
      } else if (subkind === 3) {
        const key = `${base}.http.client.pool_${k}.base-url`;
        const val = `https://api-${env}.example.org/v2/${svc}/resource/${k}?retry=3&format=json`;
        addEntry(`${key}${sep}${val}`, key, val, eol);
      } else if (subkind === 4) {
        // Empty value forms (`key=`, `key:`, `key`)
        const key = `${base}.override.optional_${idx}`;
        const form = k % 3;
        if (form === 0) addEntry(`${key}=`, key, "", eol);
        else if (form === 1) addEntry(`${key}:`, key, "", eol);
        else addEntry(`${key}`, key, "", eol);
      } else if (subkind === 5) {
        // Escaped key with `\ `, `\:`, `\=`, `\\`
        const rawKey = `${base}.route\\ path\\:${k}\\=v${si}`;
        const expKey = `${base}.route path:${k}=v${si}`;
        const val = `/internal/${svc}/route/${k}`;
        addEntry(`${rawKey} = ${val}`, expKey, val, eol);
      } else if (subkind === 6) {
        // Value with standard escapes (`\t`, `\n`, `\r`, `\f`, `\\`)
        const key = `${base}.template.log_${k}`;
        const rawVal = `ts=%d\\tsvc=${svc}\\tidx=${k}\\npath=C:\\\\var\\\\log\\\\${svc}.log\\r\\f`;
        const expVal = `ts=%d\tsvc=${svc}\tidx=${k}\npath=C:\\var\\log\\${svc}.log\r\x0c`;
        addEntry(`${key}=${rawVal}`, key, expVal, eol);
      } else if (subkind === 7) {
        // Value preserving trailing spaces and/or escaped leading space
        const key = `${base}.format.pad_${k}`;
        const rawVal = `\\  prefix_${svc}_${k}  `;
        const expVal = `  prefix_${svc}_${k}  `;
        addEntry(`${key} = ${rawVal}`, key, expVal, eol);
      } else if (subkind === 8) {
        // Value with odd/even backslash continuation edge cases
        const key = `${base}.regex.pattern_${k}`;
        if (k % 2 === 0) {
          // 3 backslashes before EOL -> literal `\` + continuation!
          addEntry(`${key}=prefix\\\\\\${eol}   tail_${k}`, key, `prefix\\tail_${k}`, eol);
        } else {
          // Continuation joining a `#`-prefixed token into the value (NOT a comment!)
          addEntry(`${key}=items_${svc}\\${eol}   #tag_${k},#env_${env}`, key, `items_${svc}#tag_${k},#env_${env}`, eol);
        }
      } else {
        // Plain fast-path ASCII metrics / actuator / cron properties
        const key = `${base}.metrics.export.step_${k}`;
        const val = `${randInt(rng, 5, 120)}s;tags=env:${env},svc:${svc},shard:${k % 8}`;
        addEntry(`${key}${sep}${val}`, key, val, eol);
      }
    }
    addBlank("   ", eol);
  }

  // =========================================================================
  // Section 2: i18n ResourceBundles (PT-BR, DE, JP, ES) with \uXXXX & Latin-1
  // Note: Strictly BMP \uXXXX (0x0000..0xD7FF, 0xE000..0xFFFF) and Latin-1
  // printable 0xA0..0xFF so ISO-8859-1 and upstream `java-properties 2.0.0`
  // (`WINDOWS_1252`, char::from_u32) match bit-for-bit on every single entry.
  // =========================================================================
  addComment("# ", "========================================================================");
  addComment("# ", "i18n ResourceBundle Catalog: PT-BR, DE, JP, ES (Unicode escapes + ISO-8859-1)");
  addComment("! ", "Exercises Unicode escapes, BMP symbols, raw Latin-1 0xA0..0xFF, and wrapping");
  addComment("# ", "========================================================================");

  const ptEscapedTemplates = [
    ["A\\u00E7\\u00E3o conclu\\u00EDda com sucesso \\u2705", "Ação concluída com sucesso ✅"],
    ["Configura\\u00E7\\u00E3o inv\\u00E1lida no m\\u00F3dulo de cobran\\u00E7a \\u26A0", "Configuração inválida no módulo de cobrança ⚠"],
    ["Conex\\u00E3o segura estabelecida (lat\\u00EAncia m\\u00E9dia: 12ms) \\u26A1", "Conexão segura estabelecida (latência média: 12ms) ⚡"],
    ["N\\u00E3o foi poss\\u00EDvel validar o certificado do usu\\u00E1rio \\u274C", "Não foi possível validar o certificado do usuário ❌"],
    ["Relat\\u00F3rio di\\u00E1rio dispon\\u00EDvel para exporta\\u00E7\\u00E3o em PDF \\u2728", "Relatório diario disponível para exportação em PDF ✨".replace("diario", "diário")],
    ["Opera\\u00E7\\u00E3o agendada: pr\\u00F3xima execu\\u00E7\\u00E3o \\u00E0s 03h00 \\u23F0", "Operação agendada: próxima execução às 03h00 ⏰"],
  ];

  const ptLatin1Templates = [
    // Raw ISO-8859-1 printable bytes (0xA0..0xFF)
    "Atenção: operação concluída em São Paulo — versão 4.2 © 2026".replace("—", "-"),
    "Relatório de faturamento: cálculo automático de juros e descontos válidos",
    "Usuário autenticado com permissão de leitura e gravação no catálogo",
    "Endereço de entrega atualizado: número, complemento e código postal",
    "Notificação enviada por e-mail com confirmação de recebimento rápido",
    "Índice de disponibilidade acima de 99,9% no último trimestre fiscal",
  ];

  const deEscapedTemplates = [
    ["\\u00DCbersicht der Bestellungen: Betrag in \\u20AC best\\u00E4tigt \\u2713", "Übersicht der Bestellungen: Betrag in € bestätigt ✓"],
    ["Ung\\u00FCltige Eingabe f\\u00FCr Stra\\u00DFe und Hausnummer \\u26A0", "Ungültige Eingabe für Straße und Hausnummer ⚠"],
    ["Passwort erfolgreich ge\\u00E4ndert \\u2014 Sitzung bleibt aktiv \\u2705", "Passwort erfolgreich geändert — Sitzung bleibt aktiv ✅"],
    ["Verbindung zum Server fehlgeschlagen; bitte sp\\u00E4ter erneut pr\\u00FCfen \\u274C", "Verbindung zum Server fehlgeschlagen; bitte später erneut prüfen ❌"],
  ];

  const deLatin1Templates = [
    "Größe und Gewicht müssen größer als Null sein (§ 14 Abs. 2)",
    "Änderungen wurden vollständig gespeichert für alle Benutzerkonten",
    "Prüfung der Zahlungsmethode abgeschlossen: Rückerstattung möglich",
    "Öffnungszeiten: Montag bis Freitag, 08:00 bis 18:00 Uhr (20° C)",
  ];

  const jpEscapedTemplates = [
    ["\\u65E5\\u672C\\u8A9E\\u30ED\\u30B1\\u30FC\\u30EB\\u8A2D\\u5B9A\\u304C\\u5B8C\\u4E86\\u3057\\u307E\\u3057\\u305F \\u2705", "日本語ロケール設定が完了しました ✅"],
    ["\\u30B7\\u30B9\\u30C6\\u30E0\\u30A8\\u30E9\\u30FC\\uFF1A\\u518D\\u8A66\\u884C\\u3057\\u3066\\u304F\\u3060\\u3055\\u3044 \\u26A0", "システムエラー：再試行してください ⚠"],
    ["\\u691C\\u7D22\\u7D50\\u679C\\uFF1A100\\u4EF6\\u306E\\u30EC\\u30B3\\u30FC\\u30C9\\u304C\\u898B\\u3064\\u304B\\u308A\\u307E\\u3057\\u305F \\u2605", "検索結果：100件のレコードが見つかりました ★"],
    ["\\u30ED\\u30B0\\u30A4\\u30F3\\u6210\\u529F\\uFF1A\\u30C0\\u30C3\\u30B7\\u30E5\\u30DC\\u30FC\\u30C9\\u3078\\u79FB\\u52D5\\u3057\\u307E\\u3059 \\u2728", "ログイン成功：ダッシュボードへ移動します ✨"],
  ];

  const domains = [
    "auth", "billing", "cart", "checkout", "dashboard", "email", "errors",
    "forms", "invoices", "notifications", "orders", "profile", "reports",
    "search", "settings", "shipping", "support", "webhooks",
  ];

  for (let i = 0; i < 420; i++) {
    const dom = domains[i % domains.length];
    const eol = i % 11 === 0 ? "\r\n" : (i % 23 === 0 ? "\r" : "\n");
    if (i % 15 === 0) {
      addComment(i % 30 === 0 ? "# " : "  ! ", `i18n bundle block ${i / 15}: domain=${dom}`, eol);
    }

    // 1. PT-BR with \uXXXX
    const ptE = ptEscapedTemplates[i % ptEscapedTemplates.length];
    addEntry(`i18n.pt_BR.${dom}.msg_${i} = ${ptE[0]} [#${i}]`, `i18n.pt_BR.${dom}.msg_${i}`, `${ptE[1]} [#${i}]`, eol);

    // 2. PT-BR raw ISO-8859-1 bytes (0xA0..0xFF)
    const ptL = ptLatin1Templates[i % ptLatin1Templates.length];
    addEntry(`i18n.pt_BR.${dom}.latin1_${i}: ${ptL} (${i})`, `i18n.pt_BR.${dom}.latin1_${i}`, `${ptL} (${i})`, eol);

    // 3. DE alternating \uXXXX and raw ISO-8859-1
    if (i % 2 === 0) {
      const deE = deEscapedTemplates[(i >> 1) % deEscapedTemplates.length];
      addEntry(`i18n.de_DE.${dom}.msg_${i}=${deE[0]} [${i}]`, `i18n.de_DE.${dom}.msg_${i}`, `${deE[1]} [${i}]`, eol);
    } else {
      const deL = deLatin1Templates[(i >> 1) % deLatin1Templates.length];
      addEntry(`i18n.de_DE.${dom}.latin1_${i} = ${deL} [${i}]`, `i18n.de_DE.${dom}.latin1_${i}`, `${deL} [${i}]`, eol);
    }

    // 4. JP \uXXXX (every 2nd iteration) + multi-line wrapped i18n help text (every 3rd)
    if (i % 2 === 0) {
      const jpE = jpEscapedTemplates[(i >> 1) % jpEscapedTemplates.length];
      addEntry(`i18n.ja_JP.${dom}.msg_${i}=${jpE[0]}`, `i18n.ja_JP.${dom}.msg_${i}`, jpE[1], eol);
    }
    if (i % 3 === 0) {
      const k = `i18n.help.${dom}.guide_${i}`;
      const p1 = `Step 1: Verify credentials for ${dom} service; `;
      const p2 = `Step 2: Configure timeout >= ${100 + (i % 50)}ms; `;
      const p3 = `Step 3: Confirm status \\u2713 (${i}).`;
      const p3Exp = `Step 3: Confirm status ✓ (${i}).`;
      addEntry(`${k} = ${p1}\\${eol}   ${p2}\\${eol}\t${p3}`, k, p1 + p2 + p3Exp, eol);
    }
  }

  // =========================================================================
  // Section 3: Explicit Edge Cases (empty keys, :=, =:, key continuations, etc.)
  // =========================================================================
  addComment("# ", "Edge-case parity block");
  addEntry("=empty_key_value", "", "empty_key_value");
  addEntry("=", "", "");
  addEntry("edge.colon_eq:=rhs_starts_with_eq", "edge.colon_eq", "=rhs_starts_with_eq");
  addEntry("edge.eq_colon=:rhs_starts_with_colon", "edge.eq_colon", ":rhs_starts_with_colon");
  addEntry("edge.key_cont\\\n   _suffix = joined_key_value", "edge.key_cont_suffix", "joined_key_value");
  addEntry("edge.key_cont_before_sep\\\n   =sep_on_next_line", "edge.key_cont_before_sep", "sep_on_next_line");
  addEntry("edge.escaped_non_special = \\b\\a\\q\\z\\/", "edge.escaped_non_special", "baqz/");
  addEntry("edge.even_backslashes = path\\\\", "edge.even_backslashes", "path\\");
  addEntry("edge.cont_into_blank = finished\\\n   ", "edge.cont_into_blank", "finished");
  addEntry("edge.final.marker = ok", "edge.final.marker", "ok");

  const data = Buffer.concat(chunks);
  return { data, expectedEntries, expectedComments };
}

// ===========================================================================
// Independent Byte-Level JS Oracle (implements java.util.Properties from scratch
// directly over raw bytes — verifies BOTH generator table & Blood VM checksum!)
// ===========================================================================
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

function fnvMix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function fnvFoldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function isPropWs(b) {
  return b === 0x20 || b === 0x09 || b === 0x0c;
}

function oracleParse(buf) {
  // Step 1: Decode ISO-8859-1 bytes to natural lines (exact Java Properties / java-properties semantics)
  const naturalLines = [];
  let lineStart = 0;
  let i = 0;
  while (i < buf.length) {
    const b = buf[i];
    if (b === 0x0d) {
      naturalLines.push(buf.subarray(lineStart, i).toString("latin1"));
      i += (i + 1 < buf.length && buf[i + 1] === 0x0a) ? 2 : 1;
      lineStart = i;
    } else if (b === 0x0a) {
      naturalLines.push(buf.subarray(lineStart, i).toString("latin1"));
      i += 1;
      lineStart = i;
    } else {
      i += 1;
    }
  }
  naturalLines.push(buf.subarray(lineStart, buf.length).toString("latin1"));

  // Step 2: Join logical lines
  const logicalLines = [];
  let idx = 0;
  while (idx < naturalLines.length) {
    let first = true;
    let acc = "";
    while (idx < naturalLines.length) {
      const nl = naturalLines[idx++];
      if (first) {
        acc = nl;
        if (/^[ \t\x0c]*[#!]/.test(nl)) {
          logicalLines.push({ isComment: true, text: nl });
          break;
        }
      } else {
        acc += nl.replace(/^[ \t\x0c]+/, "");
      }
      // Count trailing backslashes on `nl`
      let bs = 0;
      for (let k = nl.length - 1; k >= 0 && nl[k] === "\\"; k--) bs++;
      if (bs % 2 === 1) {
        acc = acc.slice(0, -1);
        first = false;
      } else {
        logicalLines.push({ isComment: false, text: acc });
        break;
      }
    }
  }

  // Step 3: Split & unescape
  const unescape = (s) => {
    let out = "";
    for (let p = 0; p < s.length; p++) {
      const ch = s[p];
      if (ch === "\\") {
        if (p + 1 >= s.length) {
          out += "\x00";
          break;
        }
        const nx = s[++p];
        if (nx === "t") out += "\t";
        else if (nx === "n") out += "\n";
        else if (nx === "r") out += "\r";
        else if (nx === "f") out += "\x0c";
        else if (nx === "u") {
          const hex = s.slice(p + 1, p + 5);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
            throw new Error(`Oracle invalid \\u escape: ${hex}`);
          }
          const code = parseInt(hex, 16);
          if (code >= 0xd800 && code <= 0xdfff) {
            throw new Error(`Oracle surrogate U+${code.toString(16)} not allowed in parity fixture`);
          }
          out += String.fromCharCode(code);
          p += 4;
        } else {
          out += nx;
        }
      } else {
        out += ch;
      }
    }
    return out;
  };

  let h = FNV_OFFSET;
  let entryCount = 0;
  let commentCount = 0;
  const parsedEntries = [];

  for (const ll of logicalLines) {
    if (ll.isComment) {
      commentCount += 1;
      continue;
    }
    const line = ll.text;
    let p = 0;
    while (p < line.length && isPropWs(line.charCodeAt(p))) p++;
    if (p >= line.length) continue;

    // Scan key
    const kStart = p;
    while (p < line.length) {
      const c = line[p];
      if (c === "\\") {
        p += (p + 1 < line.length) ? 2 : 1;
      } else if (c === "=" || c === ":" || isPropWs(line.charCodeAt(p))) {
        break;
      } else {
        p++;
      }
    }
    const rawKey = line.slice(kStart, p);
    while (p < line.length && isPropWs(line.charCodeAt(p))) p++;
    let hasSep = false;
    if (p < line.length && (line[p] === "=" || line[p] === ":")) {
      hasSep = true;
      p++;
      while (p < line.length && isPropWs(line.charCodeAt(p))) p++;
    }
    if (rawKey.length === 0 && !hasSep) continue;
    const rawVal = line.slice(p);

    const k = unescape(rawKey);
    const v = unescape(rawVal);
    parsedEntries.push([k, v]);
    entryCount += 1;

    const kb = Buffer.from(k, "utf8");
    const vb = Buffer.from(v, "utf8");
    h = fnvMix(h, kb.length);
    h = fnvFoldBytes(h, kb);
    h = fnvMix(h, vb.length);
    h = fnvFoldBytes(h, vb);
  }

  h = fnvMix(h, entryCount);
  h = fnvMix(h, commentCount);
  if (h === REJECTED) h ^= 1n;
  return { checksum: h, entryCount, commentCount, parsedEntries };
}

const { data, expectedEntries, expectedComments } = buildFixture();
writeFileSync(OUT_PATH, data);

const sha256 = createHash("sha256").update(data).digest("hex");
const oracle = oracleParse(data);

// Cross-check oracle against generator expected table entry-by-entry
if (oracle.commentCount !== expectedComments) {
  throw new Error(`Comment count mismatch: oracle=${oracle.commentCount} expected=${expectedComments}`);
}
if (oracle.entryCount !== expectedEntries.length) {
  throw new Error(`Entry count mismatch: oracle=${oracle.entryCount} expected=${expectedEntries.length}`);
}
let maxKeyLen = 0;
let maxValLen = 0;
for (let i = 0; i < expectedEntries.length; i++) {
  const [ek, ev] = expectedEntries[i];
  const [ok, ov] = oracle.parsedEntries[i];
  if (ek !== ok || ev !== ov) {
    throw new Error(`Entry #${i} mismatch:\n  expected: ${JSON.stringify([ek, ev])}\n  oracle:   ${JSON.stringify([ok, ov])}`);
  }
  const kb = Buffer.byteLength(ok, "utf8");
  const vb = Buffer.byteLength(ov, "utf8");
  if (kb > maxKeyLen) maxKeyLen = kb;
  if (vb > maxValLen) maxValLen = vb;
}

console.log(`fixture.bin written: ${data.length} bytes (${(data.length / 1024).toFixed(2)} KiB)`);
console.log(`sha256:       ${sha256}`);
console.log(`entries:      ${oracle.entryCount}`);
console.log(`comments:     ${oracle.commentCount}`);
console.log(`max_key_utf8: ${maxKeyLen} bytes`);
console.log(`max_val_utf8: ${maxValLen} bytes`);
console.log(`fnv1a_hex:    0x${oracle.checksum.toString(16).padStart(16, "0")}`);
console.log(`fnv1a_dec:    ${oracle.checksum.toString(10)}`);
