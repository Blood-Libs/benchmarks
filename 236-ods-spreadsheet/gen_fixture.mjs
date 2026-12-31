#!/usr/bin/env node
// Deterministic OASIS OpenDocument Spreadsheet (`.ods` v1.2) fixture generator
// and independent FNV-1a 64-bit parity oracle for `236-ods-spreadsheet`.
//
// Produces `fixture.bin` — a complete ODF 1.2 ZIP package (`mimetype` Stored first
// at offset 30, `META-INF/manifest.xml`, `meta.xml`, `styles.xml`, `content.xml`,
// fixed DOS timestamp 1980-01-01) 100% accepted by both Blood `ods_spreadsheet` v0.1.0
// and Rust `spreadsheet-ods` 1.0.4 (`spreadsheet_ods::read_ods_buf`).

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// ---------------------------------------------------------------------------
// Deterministic XML Escaping & PRNG
// ---------------------------------------------------------------------------
function xmlEsc(s) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function makeRng(seed) {
  let s = BigInt.asUintN(64, BigInt(seed));
  return () => {
    s = BigInt.asUintN(64, s + 0x9e3779b97f4a7c15n);
    let z = s;
    z = BigInt.asUintN(64, (z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n);
    z = BigInt.asUintN(64, (z ^ (z >> 27n)) * 0x94d049bb133111ebn);
    z = z ^ (z >> 31n);
    return Number(z & 0xffffffffn);
  };
}

function pad2(n) {
  return n < 10 ? `0${n}` : `${n}`;
}

function pad4(n) {
  return String(n).padStart(4, "0");
}

function makeIsoDate(idx) {
  const year = 2024 + (idx % 3);
  const month = 1 + (Math.floor(idx / 3) % 12);
  const day = 1 + (idx % 28);
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

// ---------------------------------------------------------------------------
// IEEE-754 Exact Binary Float Helpers & FNV-1a 64-bit Oracle
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

const f64Buf = new ArrayBuffer(8);
const f64View = new DataView(f64Buf);

function f64ToBits(v) {
  const norm = Object.is(v, -0) ? 0 : v;
  f64View.setFloat64(0, norm, true);
  return f64View.getBigUint64(0, true);
}

function mix(h, v) {
  return ((h ^ BigInt.asUintN(64, BigInt(v))) * FNV_PRIME) & MASK64;
}

function foldBytes(h0, bytes) {
  let h = h0;
  for (let i = 0; i < bytes.length; i++) {
    h = ((h ^ BigInt(bytes[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldStr(h0, s) {
  const b = Buffer.from(s, "utf8");
  return foldBytes(mix(h0, b.length), b);
}

function foldOptStr(h0, opt) {
  if (opt === null || opt === undefined) {
    return mix(h0, 0);
  }
  return foldStr(mix(h0, 1), opt);
}

// ---------------------------------------------------------------------------
// Deterministic 4-Sheet Workbook Model (~1,200 rows x 8 cols = ~9,600 cells)
// ---------------------------------------------------------------------------
const CURRENCIES = ["USD", "EUR", "BRL"];
const REGIONS = [
  "São Paulo — Café & B2B",
  "Zürich <Direct> Desk",
  "Montréal \"Pro\" & Co",
  "München — R&D Operations",
  "Bogotá & Andean Hub",
  "Lisboa — Atlântico",
  "Tokyo & APAC <Core>",
  "Austin \"Cloud\" Sales",
];
const ACCOUNTS = [
  "Açaí Logistics & Supply",
  "Nordic Precision GmbH",
  "Solstice Retail <Tier-1>",
  "Helios Energy & Grid",
  "Vértice Tech \"Prime\"",
  "Aurora Biotech S.A.",
];
const WAREHOUSES = [
  "WH-GRU-01 (São Paulo)",
  "WH-ZRH-02 (Zürich)",
  "WH-YUL-03 (Montréal)",
  "WH-MUC-04 (München)",
  "WH-LIS-05 (Lisboa)",
];
const CATEGORIES = [
  "Sensors & Optics",
  "Power <Modules>",
  "Enclosures \"IP67\"",
  "Cables & Harnesses",
  "Actuators — Servo",
];
const DEPARTMENTS = [
  "Platform & Infra",
  "Finance — EMEA",
  "Commerce & B2B",
  "Data & Analytics",
  "Security <Zero-Trust>",
  "Supply Chain \"Ops\"",
];
const ACTORS = [
  "André Nogueira <ops>",
  "Clémence Dubois",
  "Jürgen Weber & Team",
  "Sofía Martínez",
  "Kenji Takahashi",
  "Beatriz Oliveira \"QA\"",
];
const ACTIONS = [
  "Reconcile Ledger & Tax",
  "Approve PO <Threshold>",
  "Sync Inventory & Costs",
  "Verify Audit Trail",
  "Publish KPI \"Snapshot\"",
  "Close Fiscal Period",
];

// Cell representation: { type, val, currency?, formula?, repeatCols? }
// Row representation: { cells: Cell[], repeatRows?: number, trailingEmptyCols?: number }

function cellStr(val, formula = null, repeatCols = 1) {
  return { type: "string", val, formula, repeatCols };
}
function cellFloat(val, formula = null, repeatCols = 1) {
  return { type: "float", val, formula, repeatCols };
}
function cellPct(val, formula = null, repeatCols = 1) {
  return { type: "percentage", val, formula, repeatCols };
}
function cellCurr(val, currency, formula = null, repeatCols = 1) {
  return { type: "currency", val, currency, formula, repeatCols };
}
function cellBool(val, formula = null, repeatCols = 1) {
  return { type: "boolean", val, formula, repeatCols };
}
function cellDate(val, formula = null, repeatCols = 1) {
  return { type: "date", val, formula, repeatCols };
}

function makeToken(rng, len) {
  const alphabet = "0123456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  let s = "";
  for (let i = 0; i < len; i++) {
    s += alphabet[rng() % alphabet.length];
  }
  return s;
}

function buildWorkbook() {
  const rng = makeRng(0x2360_0d51_a7b3_c901n);
  const sheets = [];

  // -------------------------------------------------------------------------
  // Sheet 1: SalesLedger (300 logical rows x 8 cols = 2,400 cells)
  // -------------------------------------------------------------------------
  {
    const rows = [];
    rows.push({
      cells: [
        cellStr("OrderID"),
        cellStr("OrderDate"),
        cellStr("Region & Channel"),
        cellStr("Account"),
        cellStr("Units"),
        cellStr("UnitPrice"),
        cellStr("GrossTotal"),
        cellStr("Settled"),
      ],
      trailingEmptyCols: 16376,
    });
    let sumUnits = 0;
    let sumGross = 0;
    let logicalRow = 1;
    let orderIdx = 1;
    while (logicalRow <= 298) {
      const repeatRows = logicalRow % 4 === 0 && logicalRow + 1 <= 298 ? 2 : 1;
      const units = 1 + (rng() % 64); // exact integer
      const priceEighths = 40 + (rng() % 2400); // exact multiple of 0.125
      const price = priceEighths * 0.125;
      const gross = units * price; // exact multiple of 0.125
      const curr = CURRENCIES[orderIdx % CURRENCIES.length];
      const settled = (rng() & 1) === 1;
      sumUnits += units * repeatRows;
      sumGross += gross * repeatRows;
      const row1 = logicalRow + 1;
      const tok = makeToken(rng, 10);
      const acctTok = makeToken(rng, 10);
      rows.push({
        repeatRows,
        cells: [
          cellStr(`ORD-${pad4(orderIdx)}-${tok}`),
          cellDate(makeIsoDate(orderIdx * 5)),
          cellStr(`${REGIONS[orderIdx % REGIONS.length]} (${makeToken(rng, 8)})`),
          cellStr(`${ACCOUNTS[(orderIdx * 3) % ACCOUNTS.length]} [${acctTok}]`),
          cellFloat(units),
          cellCurr(price, curr),
          cellCurr(gross, curr, `of:=[.E${row1}]*[.F${row1}]`),
          cellBool(settled),
        ],
      });
      logicalRow += repeatRows;
      orderIdx += 1;
    }
    rows.push({
      cells: [
        cellStr("TOTAL"),
        cellStr("FY-2026", null, 2), // cols 1 & 2 via number-columns-repeated="2"
        cellStr("All Accounts & Regions"),
        cellFloat(sumUnits, "of:=SUM([.E2:.E299])"),
        cellFloat(0.125),
        cellCurr(sumGross, "USD", "of:=SUM([.G2:.G299])"),
        cellBool(true),
      ],
      trailingEmptyCols: 16376,
    });
    sheets.push({ name: "SalesLedger", rows });
  }

  // -------------------------------------------------------------------------
  // Sheet 2: Inventory (300 logical rows x 8 cols = 2,400 cells)
  // -------------------------------------------------------------------------
  {
    const rows = [];
    rows.push({
      cells: [
        cellStr("SKU"),
        cellStr("Warehouse"),
        cellStr("Category"),
        cellStr("OnHand"),
        cellStr("Reserved"),
        cellStr("UnitCost"),
        cellStr("MarginPct"),
        cellStr("LastAudit"),
      ],
      trailingEmptyCols: 16376,
    });
    let totalOnHand = 0;
    let totalCost = 0;
    let logicalRow = 1;
    let skuIdx = 1;
    while (logicalRow <= 298) {
      const repeatRows = logicalRow % 4 === 0 && logicalRow + 1 <= 298 ? 2 : 1;
      const onHand = (8 + (rng() % 800)) * 0.125;
      const cost = (16 + (rng() % 1600)) * 0.125;
      const margin = (4 + (rng() % 48)) * 0.015625; // exact multiple of 1/64
      const curr = CURRENCIES[(skuIdx + 1) % CURRENCIES.length];
      totalOnHand += onHand * repeatRows;
      totalCost += cost * repeatRows;
      const skuTok = makeToken(rng, 10);
      const lotTok = makeToken(rng, 10);
      const useRepeatCols = skuIdx % 3 === 0;
      if (useRepeatCols) {
        rows.push({
          repeatRows,
          cells: [
            cellStr(`SKU-${pad4(skuIdx)}-${skuTok}`),
            cellStr(`${WAREHOUSES[skuIdx % WAREHOUSES.length]} / ${makeToken(rng, 8)}`),
            cellStr(`${CATEGORIES[skuIdx % CATEGORIES.length]} Lot-${lotTok}`),
            cellFloat(onHand, null, 2),
            cellCurr(cost, curr),
            cellPct(margin),
            cellDate(makeIsoDate(skuIdx * 7 + 2)),
          ],
        });
      } else {
        const reserved = (rng() % 64) * 0.125;
        rows.push({
          repeatRows,
          cells: [
            cellStr(`SKU-${pad4(skuIdx)}-${skuTok}`),
            cellStr(`${WAREHOUSES[skuIdx % WAREHOUSES.length]} / ${makeToken(rng, 8)}`),
            cellStr(`${CATEGORIES[skuIdx % CATEGORIES.length]} Lot-${lotTok}`),
            cellFloat(onHand),
            cellFloat(reserved),
            cellCurr(cost, curr),
            cellPct(margin),
            cellDate(makeIsoDate(skuIdx * 7 + 2)),
          ],
        });
      }
      logicalRow += repeatRows;
      skuIdx += 1;
    }
    rows.push({
      cells: [
        cellStr("SUMMARY"),
        cellStr("Global Warehouses"),
        cellStr("All Categories"),
        cellFloat(totalOnHand, "of:=SUM([.D2:.D299])"),
        cellFloat(128.5),
        cellCurr(totalCost, "EUR", "of:=SUM([.F2:.F299])"),
        cellPct(0.375),
        cellDate("2026-12-31"),
      ],
      trailingEmptyCols: 16376,
    });
    sheets.push({ name: "Inventory", rows });
  }

  // -------------------------------------------------------------------------
  // Sheet 3: QuarterlyKPIs (300 logical rows x 8 cols = 2,400 cells)
  // -------------------------------------------------------------------------
  {
    const rows = [];
    rows.push({
      cells: [
        cellStr("MetricCode"),
        cellStr("Department"),
        cellStr("Quarter"),
        cellStr("Target"),
        cellStr("Actual"),
        cellStr("Attainment"),
        cellStr("Budget"),
        cellStr("OnTrack"),
      ],
      trailingEmptyCols: 16376,
    });
    let sumTarget = 0;
    let sumActual = 0;
    let sumBudget = 0;
    const quarters = ["2026-Q1", "2026-Q2", "2026-Q3", "2026-Q4"];
    let logicalRow = 1;
    let kpiIdx = 1;
    while (logicalRow <= 298) {
      const repeatRows = logicalRow % 4 === 0 && logicalRow + 1 <= 298 ? 2 : 1;
      const target = (16 + (rng() % 1000)) * 0.125;
      const actual = (12 + (rng() % 1100)) * 0.125;
      const attainment = (32 + (rng() % 48)) * 0.015625; // exact 1/64
      const budget = (80 + (rng() % 6400)) * 0.125;
      const curr = CURRENCIES[(kpiIdx + 2) % CURRENCIES.length];
      const onTrack = actual >= target;
      sumTarget += target * repeatRows;
      sumActual += actual * repeatRows;
      sumBudget += budget * repeatRows;
      const row1 = logicalRow + 1;
      const kTok = makeToken(rng, 10);
      const dTok = makeToken(rng, 10);
      rows.push({
        repeatRows,
        cells: [
          cellStr(`KPI-${pad4(kpiIdx)}-${kTok}`),
          cellStr(`${DEPARTMENTS[kpiIdx % DEPARTMENTS.length]} [${dTok}]`),
          cellStr(`${quarters[kpiIdx % 4]}-${makeToken(rng, 6)}`),
          cellFloat(target),
          cellFloat(actual),
          cellPct(attainment, `of:=IF([.D${row1}]>0;[.E${row1}]/[.D${row1}];0)`),
          cellCurr(budget, curr),
          cellBool(onTrack),
        ],
      });
      logicalRow += repeatRows;
      kpiIdx += 1;
    }
    rows.push({
      cells: [
        cellStr("KPI-TOTAL"),
        cellStr("Executive Rollup"),
        cellStr("FY-2026"),
        cellFloat(sumTarget, "of:=SUM([.D2:.D299])"),
        cellFloat(sumActual, "of:=SUM([.E2:.E299])"),
        cellPct(0.9375, "of:=[.E300]/[.D300]"),
        cellCurr(sumBudget, "BRL", "of:=SUM([.G2:.G299])"),
        cellBool(sumActual >= sumTarget),
      ],
      trailingEmptyCols: 16376,
    });
    sheets.push({ name: "QuarterlyKPIs", rows });
  }

  // -------------------------------------------------------------------------
  // Sheet 4: AuditLog (300 logical rows x 8 cols = 2,400 cells)
  // -------------------------------------------------------------------------
  {
    const rows = [];
    rows.push({
      cells: [
        cellStr("EventID"),
        cellStr("EventDate"),
        cellStr("Actor"),
        cellStr("Action"),
        cellStr("LatencyMs"),
        cellStr("SuccessRate"),
        cellStr("CostImpact"),
        cellStr("Verified"),
      ],
      trailingEmptyCols: 16376,
    });
    let logicalRow = 1;
    let sumLatency = 0;
    let sumCost = 0;
    let evIdx = 1;
    while (logicalRow <= 298) {
      const repeatRows = logicalRow % 4 === 0 && logicalRow + 1 <= 298 ? 2 : 1;
      const lat = (4 + (rng() % 512)) * 0.125;
      const rate = (48 + (rng() % 17)) * 0.015625;
      const cost = (8 + (rng() % 1200)) * 0.125;
      const curr = CURRENCIES[evIdx % CURRENCIES.length];
      const verified = (rng() % 5) !== 0;
      sumLatency += lat * repeatRows;
      sumCost += cost * repeatRows;
      const evTok = makeToken(rng, 12);
      const actTok = makeToken(rng, 10);
      rows.push({
        repeatRows,
        cells: [
          cellStr(`EVT-${pad4(evIdx)}-${evTok}`),
          cellDate(makeIsoDate(evIdx * 3 + 1)),
          cellStr(`${ACTORS[evIdx % ACTORS.length]} (${makeToken(rng, 8)})`),
          cellStr(`${ACTIONS[evIdx % ACTIONS.length]} #${actTok}`),
          cellFloat(lat),
          cellPct(rate),
          cellCurr(cost, curr),
          cellBool(verified),
        ],
      });
      logicalRow += repeatRows;
      evIdx += 1;
    }
    rows.push({
      cells: [
        cellStr("AUDIT-SUM"),
        cellDate("2026-12-31"),
        cellStr("Compliance Engine"),
        cellStr("Annual Integrity Check & Sign-off"),
        cellFloat(sumLatency, "of:=SUM([.E2:.E299])"),
        cellPct(0.984375),
        cellCurr(sumCost, "USD", "of:=SUM([.G2:.G299])"),
        cellBool(true),
      ],
      trailingEmptyCols: 16376,
    });
    sheets.push({ name: "AuditLog", rows });
  }

  return sheets;
}

// ---------------------------------------------------------------------------
// Independent JS Oracle Checksum (exact parity with Blood & Rust kernels)
// ---------------------------------------------------------------------------
function computeOracleChecksum(sheets) {
  let h = FNV_OFFSET;
  let totalSheets = 0;
  let totalCells = 0;

  for (const sheet of sheets) {
    totalSheets += 1;
    h = mix(h, 0x1001);
    h = foldStr(h, sheet.name);

    let r = 0;
    for (const row of sheet.rows) {
      const rRep = row.repeatRows ?? 1;
      for (let dr = 0; dr < rRep; dr++) {
        let c = 0;
        for (const cell of row.cells) {
          const cRep = cell.repeatCols ?? 1;
          for (let dc = 0; dc < cRep; dc++) {
            totalCells += 1;
            h = mix(h, r + dr);
            h = mix(h, c + dc);
            if (cell.type === "float") {
              h = mix(mix(h, 1), f64ToBits(cell.val));
            } else if (cell.type === "percentage") {
              h = mix(mix(h, 2), f64ToBits(cell.val));
            } else if (cell.type === "currency") {
              h = foldStr(mix(mix(h, 3), f64ToBits(cell.val)), cell.currency);
            } else if (cell.type === "date") {
              h = foldStr(mix(h, 4), cell.val);
            } else if (cell.type === "time") {
              h = foldStr(mix(h, 5), cell.val);
            } else if (cell.type === "boolean") {
              h = mix(mix(h, 6), cell.val ? 1 : 0);
            } else if (cell.type === "string") {
              h = foldStr(mix(h, 7), cell.val);
            } else {
              h = mix(h, 0);
            }
            h = foldOptStr(h, cell.formula);
            h = mix(h, 0xffff0001);
          }
          c += cRep;
        }
      }
      r += rRep;
    }
    h = mix(h, 0xffff0002);
  }

  h = mix(h, totalSheets);
  h = mix(h, totalCells);
  if (h === REJECTED) {
    h = h ^ 1n;
  }
  return { checksum: h, totalSheets, totalCells };
}

// ---------------------------------------------------------------------------
// ODF 1.2 XML Generators
// ---------------------------------------------------------------------------
const ODS_MIMETYPE = "application/vnd.oasis.opendocument.spreadsheet";

function renderManifestXml() {
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2">` +
    `<manifest:file-entry manifest:full-path="/" manifest:version="1.2" manifest:media-type="${ODS_MIMETYPE}"/>` +
    `<manifest:file-entry manifest:full-path="meta.xml" manifest:media-type="text/xml"/>` +
    `<manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/>` +
    `<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>` +
    `</manifest:manifest>`
  );
}

function renderMetaXml(sheetCount, cellCount) {
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ` +
    `xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" ` +
    `xmlns:dc="http://purl.org/dc/elements/1.1/" office:version="1.2">` +
    `<office:meta>` +
    `<meta:generator>Blood-Libs ODS Generator 1.0</meta:generator>` +
    `<dc:title>Enterprise Financial &amp; Operations Workbook</dc:title>` +
    `<dc:creator>Benchmark Corpus Team</dc:creator>` +
    `<dc:subject>Quarterly Ledger, Inventory, KPIs &amp; Audit</dc:subject>` +
    `<dc:description>Deterministic multi-sheet OASIS OpenDocument 1.2 spreadsheet</dc:description>` +
    `<meta:creation-date>2026-01-15T09:00:00</meta:creation-date>` +
    `<meta:document-statistic meta:table-count="${sheetCount}" meta:cell-count="${cellCount}"/>` +
    `</office:meta></office:document-meta>`
  );
}

function renderStylesXml() {
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<office:document-styles xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ` +
    `xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" ` +
    `xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" ` +
    `xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0" office:version="1.2">` +
    `<office:styles>` +
    `<style:default-style style:family="table-cell"><style:text-properties fo:font-size="10pt"/></style:default-style>` +
    `<style:style style:name="ce_hdr" style:family="table-cell"><style:text-properties fo:font-weight="bold"/></style:style>` +
    `</office:styles></office:document-styles>`
  );
}

function renderCellXml(cell) {
  let attrs = "";
  if (cell.repeatCols && cell.repeatCols > 1) {
    attrs += ` table:number-columns-repeated="${cell.repeatCols}"`;
  }
  if (cell.formula) {
    attrs += ` table:formula="${xmlEsc(cell.formula)}"`;
  }
  if (cell.type === "float") {
    return `<table:table-cell${attrs} office:value-type="float" office:value="${String(cell.val)}"/>`;
  }
  if (cell.type === "percentage") {
    return `<table:table-cell${attrs} office:value-type="percentage" office:value="${String(cell.val)}"/>`;
  }
  if (cell.type === "currency") {
    return `<table:table-cell${attrs} office:value-type="currency" office:currency="${xmlEsc(cell.currency)}" office:value="${String(cell.val)}"/>`;
  }
  if (cell.type === "date") {
    return `<table:table-cell${attrs} office:value-type="date" office:date-value="${xmlEsc(cell.val)}"/>`;
  }
  if (cell.type === "boolean") {
    return `<table:table-cell${attrs} office:value-type="boolean" office:boolean-value="${cell.val ? "true" : "false"}"/>`;
  }
  return `<table:table-cell${attrs} office:value-type="string"><text:p>${xmlEsc(cell.val)}</text:p></table:table-cell>`;
}

function renderContentXml(sheets) {
  const parts = [];
  parts.push(
    `<?xml version="1.0" encoding="UTF-8"?>` +
      `<office:document-content ` +
      `xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ` +
      `xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" ` +
      `xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" ` +
      `xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" ` +
      `xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" ` +
      `xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0" ` +
      `xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2" ` +
      `office:version="1.2">` +
      `<office:automatic-styles></office:automatic-styles>` +
      `<office:body><office:spreadsheet>`
  );

  for (const sheet of sheets) {
    parts.push(`<table:table table:name="${xmlEsc(sheet.name)}">`);
    parts.push(`<table:table-column table:number-columns-repeated="8"/>`);
    for (const row of sheet.rows) {
      const rRep = row.repeatRows ?? 1;
      if (rRep > 1) {
        parts.push(`<table:table-row table:number-rows-repeated="${rRep}">`);
      } else {
        parts.push(`<table:table-row>`);
      }
      for (const cell of row.cells) {
        parts.push(renderCellXml(cell));
      }
      if (row.trailingEmptyCols && row.trailingEmptyCols > 0) {
        parts.push(`<table:table-cell table:number-columns-repeated="${row.trailingEmptyCols}"/>`);
      }
      parts.push(`</table:table-row>`);
    }
    // Realistic Calc trailing empty rows padding (must be skipped in O(1) without memory explosion!)
    parts.push(
      `<table:table-row table:number-rows-repeated="1048276"><table:table-cell table:number-columns-repeated="16384"/></table:table-row>`
    );
    parts.push(`</table:table>`);
  }

  parts.push(`</office:spreadsheet></office:body></office:document-content>`);
  return parts.join("");
}

// ---------------------------------------------------------------------------
// Deterministic ZIP Builder (ODF 1.2 Part 3 §3.3: Stored `mimetype` at #0)
// ---------------------------------------------------------------------------
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const localChunks = [];
  const cdChunks = [];
  let offset = 0;

  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, "utf8");
    const plainBuf = Buffer.from(e.data, "utf8");
    const crc = crc32(plainBuf);
    const useDeflate = e.compress && plainBuf.length > 0;
    const compBuf = useDeflate ? zlib.deflateRawSync(plainBuf, { level: 6 }) : plainBuf;
    const method = useDeflate ? 8 : 0;
    const flags = e.isMimetype ? 0 : 0x0800;

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(flags, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0x0021, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(compBuf.length, 18);
    lh.writeUInt32LE(plainBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);

    localChunks.push(lh, nameBuf, compBuf);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(flags, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0x0021, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(compBuf.length, 20);
    cd.writeUInt32LE(plainBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);

    cdChunks.push(cd, nameBuf);
    offset += 30 + nameBuf.length + compBuf.length;
  }

  const cdBuf = Buffer.concat(cdChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, cdBuf, eocd]);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
const sheets = buildWorkbook();
const oracle = computeOracleChecksum(sheets);
const contentXml = renderContentXml(sheets);
const metaXml = renderMetaXml(oracle.totalSheets, oracle.totalCells);
const stylesXml = renderStylesXml();
const manifestXml = renderManifestXml();

const zipBytes = buildZip([
  { name: "mimetype", data: ODS_MIMETYPE, compress: false, isMimetype: true },
  { name: "META-INF/manifest.xml", data: manifestXml, compress: true },
  { name: "meta.xml", data: metaXml, compress: true },
  { name: "styles.xml", data: stylesXml, compress: true },
  { name: "content.xml", data: contentXml, compress: true },
]);

fs.writeFileSync(OUT_PATH, zipBytes);

const sha256 = crypto.createHash("sha256").update(zipBytes).digest("hex");
const contentBytes = Buffer.byteLength(contentXml, "utf8");
console.log(`fixture.bin written: ${zipBytes.length} bytes (${(zipBytes.length / 1024).toFixed(2)} KiB)`);
console.log(`content.xml uncompressed: ${contentBytes} bytes (${(contentBytes / 1024).toFixed(2)} KiB)`);
console.log(`sheets=${oracle.totalSheets} cells=${oracle.totalCells}`);
console.log(`sha256=${sha256}`);
console.log(`oracle_fnv1a_dec=${oracle.checksum.toString(10)}`);
console.log(`oracle_fnv1a_hex=0x${oracle.checksum.toString(16).padStart(16, "0")}`);
