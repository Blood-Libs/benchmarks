#!/usr/bin/env node
// Deterministic fixture generator for 39-liquid benchmark.
// Emits 2 \0-delimited UTF-8 sections:
//   0: Shopify Liquid HTML catalog template exercising {% assign %}, {% for %}
//      (forloop.index / forloop.first / forloop.last), {% if %}/{% elsif %}/{% else %},
//      {% case %}/{% when %}/{% else %}, whitespace control ({{- ... -}} / {%- ... -%}),
//      and standard filters (upcase, downcase, escape, replace, join, plus, times, truncate, default).
//   1: JSON context with storefront metadata and 100 products (pure ASCII text, exact integers
//      and non-integer dyadic floats so Blood `liquid` and Rust `liquid` render byte-for-byte identically).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const template = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>{{- store.title | escape -}}</title></head>
<body>
{%- assign store_code = store.code | upcase -%}
{%- assign region_slug = store.region | downcase | replace: ' ', '-' -%}
<header data-code="{{ store_code }}" data-region="{{ region_slug }}">
  <h1>{{- store.title | escape -}}</h1>
  <p class="banner">{{ store.banner | default: 'Daily catalog snapshot' | escape }}</p>
  <span class="meta">Items: {{ products.size }} | Currency: {{ store.currency | upcase }}</span>
</header>
<table class="catalog">
<thead><tr><th>#</th><th>SKU</th><th>Product</th><th>Tier</th><th>Stock</th><th>TotalCents</th><th>WeightKg</th><th>Tags</th><th>Promo</th></tr></thead>
{%- for p in products -%}
{%- if forloop.first -%}<tbody>{%- endif -%}
{%- assign line_cents = p.price_cents | times: p.qty | plus: p.ship_cents -%}
{%- assign pack_weight = p.weight_kg | times: 3 | plus: 0.25 -%}
<tr data-row="{{ forloop.index }}" class="{%- if forloop.first -%}first{%- elsif forloop.last -%}last{%- else -%}mid{%- endif -%}">
<td>{{ forloop.index }}</td>
<td>{{ p.sku | upcase }}</td>
<td>{{ p.title | truncate: 34 | escape }}</td>
<td>{%- case p.tier -%}{%- when 'gold' -%}GOLD{%- when 'silver' -%}SILVER{%- when 'bronze' -%}BRONZE{%- else -%}BASIC{%- endcase -%}</td>
<td>{%- if p.stock == 0 -%}OUT{%- elsif p.stock < 10 -%}LOW({{ p.stock }}){%- else -%}IN({{ p.stock }}){%- endif -%}</td>
<td>{{ line_cents }}</td>
<td>{{ pack_weight }}</td>
<td>{{ p.tags | join: ', ' | downcase | escape }}</td>
<td>{{ p.promo | default: 'Standard offer' | replace: 'offer', 'shipping' | escape }}</td>
</tr>
{%- if forloop.last -%}</tbody>{%- endif -%}
{%- endfor -%}
</table>
<footer><p>{{- store.footer | default: 'End of digest' | escape -}}</p></footer>
</body>
</html>`;

const brands = ["Aether", "Boreal", "Cobalt", "Delta", "Helios", "Kestrel", "Nova", "Orion"];
const nouns = [
  "Audio Amplifier",
  "Docking Station",
  "Mechanical Keyboard",
  "Studio Monitor",
  "USB-C Power Adapter",
  "Managed Switch",
  "Mesh Router",
  "Thermal Sensor",
];
const tiers = ["gold", "silver", "bronze", "standard"];
const tagPool = ["Hi-Fi", "Pro", "Compact", "Wired", "Studio", "Edge", "Fast", "Desk"];
const weights = [0.5, 1.0, 1.5, 2.0];

const products = [];
for (let i = 0; i < 100; i++) {
  const brand = brands[i % brands.length];
  const noun = nouns[(i * 3) % nouns.length];
  const tier = tiers[i % tiers.length];
  const stock = i % 7 === 0 ? 0 : i % 3 === 0 ? 1 + (i % 8) : 12 + ((i * 5) % 80);
  const price_cents = 1490 + ((i * 373) % 24500);
  const qty = 1 + (i % 4);
  const ship_cents = i % 5 === 0 ? 0 : 450 + ((i * 50) % 750);
  const weight_kg = weights[i % weights.length];
  const suffix =
    i % 5 === 0
      ? " & <Pro> \"Edition\" Series X"
      : i % 5 === 2
        ? " 'Lite' Compact Desk Bundle"
        : " Mk2 Hardware Unit";
  const title = `${brand} ${noun} #${i + 1}${suffix}`;
  const tags = [
    tagPool[i % tagPool.length],
    tagPool[(i + 2) % tagPool.length],
    i % 4 === 0 ? "Q&A" : tagPool[(i + 5) % tagPool.length],
  ];
  const promo =
    i % 4 === 0
      ? ""
      : i % 4 === 1
        ? null
        : i % 2 === 0
          ? "Flash offer & <free> wrap"
          : "VIP 'member' offer";

  products.push({
    price_cents,
    promo,
    qty,
    ship_cents,
    sku: `sku-${1000 + i}`,
    stock,
    tags,
    tier,
    title,
    weight_kg,
  });
}

const context = {
  products,
  store: {
    banner: "",
    code: "br-sp-01",
    currency: "brl",
    footer: `Verified <catalog> & "digest" 'v1'`,
    region: "South America East",
    title: `Nerd & Tech <Hardware> "Catalog"`,
  },
};

const jsonCtx = JSON.stringify(context);
const payload = `${template}\0${jsonCtx}`;
const outBuf = Buffer.from(payload, "utf8");
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, outBuf);
console.log(
  `wrote ${outPath}: ${outBuf.length} bytes (tpl=${template.length} B, json=${jsonCtx.length} B, ${products.length} products)`
);
