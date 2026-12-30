#!/usr/bin/env node
// Deterministic fixture generator for 01-minijinja benchmark.
// Format: <TEMPLATE_UTF8>\x00<120_TSV_RECORDS>
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

// Deterministic xorshift32 PRNG (no Math.random, no Date)
let state = 0x1a2b3c4d;
function nextU32() {
  state ^= (state << 13) >>> 0;
  state ^= state >>> 17;
  state ^= (state << 5) >>> 0;
  return state >>> 0;
}

const TEMPLATE = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>{{ title }}</title></head>
<body>
{%- macro badge(label, tone) -%}<span class="badge badge-{{ tone|lower }}">{{ label|upper }}</span>{%- endmacro -%}
{%- set ns = namespace(in_stock=0, featured=0, total_cents=0, low_stock=0) -%}
<header>
  <h1>{{ title }}</h1>
  <p class="meta">Catalog items: {{ items|length }} | Categories: {{ categories|length }}</p>
</header>
<section id="featured">
  <h2>Featured Picks</h2>
  <ul class="cards">
{%- for item in items -%}
  {%- if item.stock > 0 %}{% set ns.in_stock = ns.in_stock + 1 %}{% endif -%}
  {%- if item.stock > 0 and item.stock <= 8 %}{% set ns.low_stock = ns.low_stock + 1 %}{% endif -%}
  {%- if item.featured %}{% set ns.featured = ns.featured + 1 %}{% endif -%}
  {%- set ns.total_cents = ns.total_cents + item.price_cents -%}
  {%- if item.featured %}
    <li data-id="{{ item.id }}" data-sku="{{ item.sku|replace('_', '-')|lower }}">
      <strong>{{ item.name }}</strong>
      {{ badge(item.category, item.category) }}
      <span class="price">\${{ item.price_cents // 100 }}.{{ item.price_cents % 100 }}</span>
      <span class="len">({{ item.name|length }} chars)</span>
    </li>
  {%- endif -%}
{%- endfor %}
  </ul>
</section>
<section id="inventory">
  <h2>Full Inventory ({{ items|length }})</h2>
  <table>
    <thead><tr><th>#</th><th>SKU</th><th>Name</th><th>Category</th><th>Price</th><th>Status</th></tr></thead>
    <tbody>
{%- for item in items %}
      <tr class="{% if loop.first %}first {% endif %}{% if loop.last %}last {% endif %}{% if item.featured %}featured{% else %}std{% endif %}">
        <td>{{ loop.index }}</td>
        <td><code>{{ item.sku|replace('_', '-')|upper }}</code></td>
        <td>{{ item.name|escape }}</td>
        <td>{{ item.category|lower }}</td>
        <td>\${{ item.price_cents // 100 }}.{{ item.price_cents % 100 }}</td>
        <td>{% if item.stock == 0 %}{{ badge("out", "danger") }}{% elif item.stock <= 8 %}{{ badge("low", "warn") }} ({{ item.stock }}){% else %}{{ badge("ok", "success") }} ({{ item.stock }}){% endif %}</td>
      </tr>
{%- endfor %}
    </tbody>
  </table>
</section>
<section id="categories">
  <h2>Category Summary</h2>
  <dl>
{%- for cat in categories %}
  {%- set cns = namespace(count=0, units=0) -%}
  {%- for item in items -%}
    {%- if item.category == cat -%}
      {%- set cns.count = cns.count + 1 -%}
      {%- set cns.units = cns.units + item.stock -%}
    {%- endif -%}
  {%- endfor %}
    <dt>{{ cat|upper }}</dt>
    <dd>{{ cns.count }} items / {{ cns.units }} units</dd>
{%- endfor %}
  </dl>
</section>
<footer>
  <p>In stock: {{ ns.in_stock }} | Low stock: {{ ns.low_stock }} | Featured: {{ ns.featured }} | Catalog sum: \${{ ns.total_cents // 100 }}.{{ ns.total_cents % 100 }}</p>
</footer>
</body>
</html>`;

const CATEGORIES = ['hardware', 'audio', 'peripherals', 'displays', 'storage', 'networking'];
const CAT_CODES = ['HW', 'AU', 'PR', 'DP', 'ST', 'NW'];
const ADJECTIVES = ['Pro', 'Ultra', 'Core', 'Silent', 'Hyper', 'Studio', 'Apex', 'Compact'];
const NOUNS = [
  'Key "Alpha" & Pad',
  'DAC <Gen2>/Mini',
  'Mouse \'Zero\' X',
  'Monitor 27" QHD/IPS',
  'NVMe <PCIe5> & Sink',
  'Router Wi-Fi 7/Mesh',
  'Headset "Air" & Mic',
  'Dock USB-C <12-in-1>',
];

const rows = [];
for (let i = 1; i <= 120; i++) {
  const catIdx = (i - 1 + (nextU32() % 3)) % CATEGORIES.length;
  const adj = ADJECTIVES[nextU32() % ADJECTIVES.length];
  const noun = NOUNS[(i + nextU32()) % NOUNS.length];
  const name = `${adj} ${noun} #${String(i).padStart(3, '0')}`;
  const sku = `SKU_${String(i).padStart(4, '0')}_${CAT_CODES[catIdx]}_${String(10 + (nextU32() % 90))}`;
  const priceCents = 1990 + (nextU32() % 450) * 100 + (nextU32() % 99);
  const stockRoll = nextU32() % 10;
  const stock = stockRoll === 0 ? 0 : stockRoll <= 2 ? 1 + (nextU32() % 7) : 10 + (nextU32() % 75);
  const featured = (i % 4 === 0 || nextU32() % 5 === 0) ? '1' : '0';
  rows.push(`${i}\t${name}\t${CATEGORIES[catIdx]}\t${sku}\t${priceCents}\t${stock}\t${featured}`);
}

const payload = Buffer.concat([
  Buffer.from(TEMPLATE, 'utf8'),
  Buffer.from([0]),
  Buffer.from(rows.join('\n'), 'utf8'),
]);

const outPath = join(__dirname, 'fixture.bin');
writeFileSync(outPath, payload);
const sha = createHash('sha256').update(payload).digest('hex');
console.log(`01-minijinja fixture.bin: ${payload.length} bytes, sha256=${sha}`);
