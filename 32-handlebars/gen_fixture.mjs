#!/usr/bin/env node
// Deterministic fixture generator for 32-handlebars benchmark.
// Emits 4 \0-delimited UTF-8 sections:
//   0: main HTML digest template (partials, #with, #each, #if/#else, @index/@first/@last,
//      {{{raw}}}, {{escaped}}, whitespace control {{~ ... ~}}, comments)
//   1: header partial
//   2: item_cells partial
//   3: JSON context (~120 catalog items, strictly alphabetical keys, exact non-integer floats)

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const mainTemplate = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>{{title}}</title></head>
<body>
{{! Main storefront catalog & dispatch digest }}
{{> header}}
{{#with store}}
<section class="store-card" data-code="{{code}}">
  <h2>
    {{~name~}}
  </h2>
  <p class="tagline">{{tagline}}</p>
  <div class="banner">{{{raw_banner}}}</div>
  <span class="meta">Region: {{region}} | Orders: {{total_orders}} | {{#if open}}OPEN{{else}}CLOSED{{/if}}</span>
</section>
{{/with}}
<table class="catalog">
<thead><tr><th>#</th><th>SKU</th><th>Product</th><th>Category</th><th>Price</th><th>Status</th><th>Badge</th></tr></thead>
{{#each items}}{{~#if @first~}}<tbody>{{~/if~}}
<tr data-idx="{{@index}}" class="{{#if featured}}feat{{else}}std{{/if}}"><td>{{@index}}</td>{{> item_cells}}</tr>
{{~#if @last~}}</tbody>{{~/if~}}{{/each}}
</table>
<footer><p>{{footer_note}}</p><small>Total: {{item_count}} | {{{raw_footer}}}</small></footer>
</body>
</html>`;

const headerPartial = `<header class="top" data-env="{{env}}"><h1>{{title}}</h1><p>{{subtitle}}</p></header>`;

const itemCellsPartial = `<td>{{sku}}</td><td>{{name}}</td><td>{{category}}</td><td>\${{price}}</td><td>{{#if in_stock}}In Stock ({{stock}}){{else}}Backorder{{/if}}</td><td>{{{badge}}}</td>`;

const categories = ["Audio & Hi-Fi", "Compute <Core>", "Display \"Pro\"", "Input 'Mech'", "Power `USB=C`"];
const brands = ["Aether", "Boreal", "Cobalt", "Delta", "Helios", "Kestrel", "Nova", "Orion"];
const nouns = ["Amplifier", "Controller", "Dock", "Monitor", "Adapter", "Switch", "Router", "Sensor"];
const fracCents = [0.25, 0.5, 0.75];

const items = [];
for (let i = 0; i < 120; i++) {
  const brand = brands[i % brands.length];
  const noun = nouns[(i * 3) % nouns.length];
  const category = categories[i % categories.length];
  const featured = i % 4 === 0;
  const inStock = i % 5 !== 0;
  const stock = inStock ? 3 + ((i * 7) % 95) : 0;
  const price = 15 + ((i * 11) % 220) + fracCents[i % fracCents.length];
  const sku = `SKU-${String(1000 + i)}`;
  const special = i % 6 === 0
    ? ` & <Gen ${1 + (i % 4)}> "Edition"`
    : i % 6 === 3
      ? ` 'Lite' \`v=${1 + (i % 3)}\``
      : "";
  const badge = featured
    ? `<span class="badge badge-hot">TOP #${i + 1}</span>`
    : `<span class="badge badge-std">STD</span>`;

  // Strictly alphabetical keys!
  items.push({
    badge,
    category,
    featured,
    in_stock: inStock,
    name: `${brand} ${noun} ${i + 1}${special}`,
    price,
    sku,
    stock,
  });
}

const context = {
  env: "production",
  footer_note: `Audit <ok> & verified "2026" — 'strict' \`mode=1\``,
  item_count: items.length,
  items,
  raw_footer: `<strong>Blood vs Rust</strong> <em>Handlebars</em>`,
  store: {
    code: "BR-SP-01",
    name: "  Nerd & Tech <Hardware> Store  ",
    open: true,
    raw_banner: `<div class="promo"><b>Flash Dispatch</b> &mdash; <i>120 SKUs</i></div>`,
    region: "sa-east-1",
    tagline: `Deals & "Drops" <daily> 'verified' \`rate=100%\``,
    total_orders: 4820,
  },
  subtitle: `Catalog Digest & Pricing <Snapshot> "Q4"`,
  title: `Nerd Ofertas — Daily Catalog & Dispatch`,
};

const jsonCtx = JSON.stringify(context);
const payload = [mainTemplate, headerPartial, itemCellsPartial, jsonCtx].join("\0");
const outBuf = Buffer.from(payload, "utf8");
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, outBuf);
console.log(
  `wrote ${outPath}: ${outBuf.length} bytes (main=${mainTemplate.length} B, partials=${headerPartial.length + itemCellsPartial.length} B, json=${jsonCtx.length} B, ${items.length} items)`
);
