#!/usr/bin/env node
// Deterministic fixture generator for 320-mustache benchmark.
// Emits 3 \0-delimited UTF-8 sections:
//   0: main HTML invoice/dashboard Mustache template (~3.2 KiB; nested sections,
//      inverted sections, dotted names, implicit `.`, HTML escaping of & < > " ',
//      unescaped {{{...}}} and {{& ...}}, comments, custom delimiters {{=<% %>=}})
//   1: 40 smaller notification/receipt/alert Mustache templates delimited by 0x1F
//   2: Rich JSON context with 150 tabular line items, nested company/customer/summary
//      objects, alerts, tags, nulls, booleans, integers, and exact decimal floats.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Note: Every standalone tag follows a literal text line ending with `\n` (never directly
// after a closing section `{{/x}}` or another indented standalone tag) so Rust `mustache 0.9.0`
// and Mustache v1.4 produce 100% byte-for-byte identical output.
const mainTemplate = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>{{invoice_id}} — {{company.name}}</title>
</head>
<body>
{{! Standalone invoice dashboard header comment }}
<header class="brand" data-env="{{env}}">
  <h1>{{company.name}}</h1>
  <p>{{company.address.street}}, {{company.address.city}} — {{company.address.country}} | Tax: {{company.billing.tax_id}}</p>
  <div class="banner">{{{company.raw_banner}}}</div>
</header>
{{#customer}}
<section class="customer" data-id="{{id}}">
  <h2>Bill To: {{name}} &lt;{{email}}&gt;</h2>
  <p>Ship: {{shipping.city}}, {{shipping.country}}{{shipping.missing_field}} | Phone: {{phone}}{{secondary_phone}}</p>
  <div class="tier-row">
  {{#vip}}
    <span class="tier tier-vip">VIP Account ({{company.region}})</span>
  {{/vip}}
  </div>
  <div class="tier-fallback">
  {{^vip}}
    <span class="tier tier-std">Standard Account</span>
  {{/vip}}
  </div>
  <div class="tax-row">
  {{#tax_exempt}}
    <span class="tax">Tax Exempt</span>
  {{/tax_exempt}}
  </div>
  <div class="tax-std">
  {{^tax_exempt}}
    <span class="tax">Standard Tax Applied</span>
  {{/tax_exempt}}
  </div>
  <div class="tags">{{#tags}}<span class="tag">{{.}}</span>{{/tags}}</div>
</section>
{{/customer}}
<section class="alerts">
  <h3>Compliance &amp; Dispatch Alerts</h3>
{{#alerts}}
  <div class="alert alert-{{level}}" data-code="{{code}}">[{{code}}] {{message}} ({{& raw_link}})</div>
{{/alerts}}
  <div class="warnings-box">
{{^warnings}}
    <p class="ok-banner">No compliance warnings on {{invoice_id}}.</p>
{{/warnings}}
  </div>
</section>
<table class="line-items">
<thead><tr><th>SKU</th><th>Product</th><th>Category</th><th>Warehouse</th><th>Qty</th><th>Unit</th><th>Total</th><th>Status</th><th>Badge</th><th>Note</th></tr></thead>
<tbody>
{{#items}}
<tr data-sku="{{sku}}" class="row-{{tier}}"><td class="col-sku">{{sku}}</td><td class="col-name">{{name}}</td><td class="col-cat">{{category}}</td><td class="col-wh">{{warehouse}}</td><td class="col-qty">{{qty}}</td><td class="col-unit">{{company.currency}} {{unit_price}}</td><td class="col-total">{{company.currency}} {{line_total}}</td><td class="col-status">{{#in_stock}}Ready ({{stock}} in {{warehouse}}){{/in_stock}}{{^in_stock}}Backorder (ETA {{eta}}){{/in_stock}}{{#discount}} -{{discount}}%{{/discount}}</td><td class="col-badge">{{{badge_html}}}</td><td class="col-note">{{& raw_note}}</td></tr>
{{/items}}
</tbody>
</table>
{{!
  Multi-line standalone comment before custom delimiter footer section
}}
<div class="divider"></div>
{{=<% %>=}}
<footer class="summary" data-currency="<%company.currency%>">
  <p>Items: <%summary.item_count%> | Subtotal: <%company.currency%> <%summary.subtotal%> | Tax: <%summary.tax_rate%>% | Grand Total: <%company.currency%> <%summary.grand_total%></p>
  <div class="approval">
<%#summary.approved%>
    <p class="approved">Approved by <%summary.approver%> — <%summary.footer_note%></p>
<%/summary.approved%>
  </div>
  <div class="lifecycle">
<%^archived%>
    <small>Status: ACTIVE | <%{summary.raw_footer}%> | <%& summary.raw_stamp%></small>
<%/archived%>
  </div>
</footer>
<%={{ }}=%>
</body>
</html>
`;

// 40 distinct smaller notification/receipt/webhook/digest Mustache templates
const notifTemplates = [];
const notifPatterns = [
  (k) => `[N${k}] {{! header }}Invoice {{invoice_id}} for {{customer.name}} ({{customer.email}}): {{company.currency}} {{summary.grand_total}} {{#customer.vip}}[VIP {{company.region}}]{{/customer.vip}}{{^customer.vip}}[STD]{{/customer.vip}} — {{summary.footer_note}}`,
  (k) => `<div class="notice" data-k="${k}"><h3>{{company.name}}</h3><p>{{company.address.street}}, {{company.address.city}}/{{company.address.country}}</p><p>{{summary.footer_note}}</p><div>{{{summary.raw_footer}}}</div><span>Total: {{company.currency}} {{summary.grand_total}}</span></div>`,
  (k) => `{{=<% %>=}}[ALERT-${k}] <%company.name%> (<%company.region%> / <%company.billing.tax_id%>): <%#alerts%>[<%code%>:<%level%>] <%message%> (<%& raw_link%>); <%/alerts%><%^warnings%>CLEAN<%/warnings%><%={{ }}=%>`,
  (k) => `Receipt #${k}: {{customer.name}} ({{customer.id}}) | Ship: {{customer.shipping.city}}, {{customer.shipping.country}} | Tags: {{#customer.tags}}({{.}}){{/customer.tags}} | Raw: {{& summary.raw_stamp}} | Missing: [{{customer.shipping.missing_field}}{{customer.secondary_phone}}]`,
  (k) => `<article data-tpl="${k}">\n{{! standalone comment inside small template }}\n<div class="hdr">\n{{#company}}\n<p>{{name}} — {{billing.tax_id}} ({{address.city}}, {{address.country}})</p>\n{{/company}}\n</div>\n<div class="st">\n{{^archived}}\n<em>Active {{invoice_id}} — {{summary.item_count}} lines ({{company.currency}} {{summary.grand_total}})</em>\n{{/archived}}\n</div>\n</article>`,
];

for (let i = 0; i < 40; i++) {
  notifTemplates.push(notifPatterns[i % notifPatterns.length](i + 1));
}

const categories = [
  "Audio & Hi-Fi",
  "Compute <Core>",
  'Display "Pro"',
  "Input 'Mech'",
  "Power USB/C `v=2`",
];
const brands = ["Aether", "Boreal", "Cobalt", "Delta", "Helios", "Kestrel", "Nova", "Orion"];
const nouns = ["Amplifier", "Controller", "Dock", "Monitor", "Adapter", "Switch", "Router", "Sensor"];
const warehouses = ["BR-SP-01", "BR-RJ-02", "BR-PR-03", "US-VA-01"];
const fracCents = [0.25, 0.5, 0.75];

const items = [];
let subtotalCents = 0;
for (let i = 0; i < 150; i++) {
  const brand = brands[i % brands.length];
  const noun = nouns[(i * 3) % nouns.length];
  const category = categories[i % categories.length];
  const warehouse = warehouses[i % warehouses.length];
  const inStock = i % 5 !== 0;
  const stock = inStock ? 4 + ((i * 7) % 92) : 0;
  const qty = 1 + (i % 4);
  const unitPrice = 15 + ((i * 11) % 210) + fracCents[i % fracCents.length];
  const lineTotal = Math.round(unitPrice * qty * 100) / 100;
  subtotalCents += Math.round(lineTotal * 100);
  const sku = `SKU-${String(1000 + i)}`;
  const special =
    i % 6 === 0
      ? ` & <Gen ${1 + (i % 4)}> "Edition"`
      : i % 6 === 3
        ? ` 'Lite' / rev=${1 + (i % 3)}`
        : "";
  const featured = i % 4 === 0;
  const discount = i % 7 === 0 ? 10 : null;
  const badgeHtml = featured
    ? `<span class="b-hot">TOP #${i + 1}</span>`
    : `<span class="b-std">STD</span>`;
  const rawNote = inStock
    ? `<em>Ships from ${warehouse}</em>`
    : `<strong>ETA ${3 + (i % 5)}d</strong>`;

  items.push({
    badge_html: badgeHtml,
    category,
    discount,
    eta: `${3 + (i % 5)}d`,
    in_stock: inStock,
    line_total: lineTotal,
    name: `${brand} ${noun} ${i + 1}${special}`,
    qty,
    raw_note: rawNote,
    sku,
    stock,
    tier: featured ? "hot" : "std",
    unit_price: unitPrice,
    warehouse,
  });
}

const subtotal = Math.round(subtotalCents) / 100;
const grandTotal = Math.round(subtotalCents * 108 / 100) / 100;

const context = {
  alerts: [
    {
      code: "CHK-01",
      level: "info",
      message: `Verified pricing & <tax> rules for "Q4" 'audit'`,
      raw_link: `<a href="/audit/1">view</a>`,
    },
    {
      code: "CHK-02",
      level: "ok",
      message: `All 150 SKUs reconciled (rate=100% / batch #9)`,
      raw_link: `<a href="/audit/2">log</a>`,
    },
    {
      code: "CHK-03",
      level: "warn",
      message: `Backorder items flagged for <dispatch> & 'retry'`,
      raw_link: `<a href="/audit/3">queue</a>`,
    },
  ],
  archived: false,
  company: {
    address: {
      city: "Sao Paulo",
      country: "BR",
      street: `Av. Paulista 1000 & "Suite" <4B>`,
    },
    billing: {
      tax_id: "BR-99.123.456/0001-00",
    },
    currency: "USD",
    name: `Nerd & Tech <Hardware> 'Direct'`,
    raw_banner: `<div class="promo"><b>Flash Dispatch</b> &mdash; <i>150 SKUs</i></div>`,
    region: "sa-east-1",
  },
  customer: {
    email: "ops+billing@example.com",
    id: "CUST-8841",
    name: `Alice "A" & Bob <Engineering> 'Team'`,
    phone: "+55-11-5555-0199",
    secondary_phone: null,
    shipping: {
      city: "Curitiba",
      country: "BR",
    },
    tags: ["priority & vip", "net-30 <ok>", 'tax "std"', "tier='gold'", "region/br"],
    tax_exempt: false,
    vip: true,
  },
  env: "production",
  invoice_id: "INV-2026-009142",
  items,
  summary: {
    approved: true,
    approver: `M. Silva <Finance> & 'Audit'`,
    footer_note: `Audit <ok> & verified "2026" — 'strict' / mode=1`,
    grand_total: grandTotal,
    item_count: items.length,
    raw_footer: `<strong>Blood vs Rust</strong> <em>Mustache v1.4</em>`,
    raw_stamp: `<span class="stamp">SEAL-2026</span>`,
    subtotal,
    tax_rate: 8.25,
  },
  warnings: [],
};

const notifSection = notifTemplates.join("\x1f");
const jsonSection = JSON.stringify(context);

if (mainTemplate.includes("\0") || notifSection.includes("\0") || jsonSection.includes("\0")) {
  throw new Error("NUL byte found inside fixture section");
}

const payload = [mainTemplate, notifSection, jsonSection].join("\0");
const outBuf = Buffer.from(payload, "utf8");
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, outBuf);
console.log(
  `wrote ${outPath}: ${outBuf.length} bytes (main=${mainTemplate.length} B, notifs=${notifSection.length} B [${notifTemplates.length} templates], json=${jsonSection.length} B, ${items.length} items)`
);
