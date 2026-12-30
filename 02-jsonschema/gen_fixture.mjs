#!/usr/bin/env node
// Deterministic fixture generator for 02-jsonschema benchmark.
// Format: <SCHEMA_JSON>\x00<DOC_0>\n<DOC_1>\n...<DOC_499>
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

let state = 0x5f3759df;
function nextU32() {
  state ^= (state << 13) >>> 0;
  state ^= state >>> 17;
  state ^= (state << 5) >>> 0;
  return state >>> 0;
}

const SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  additionalProperties: false,
  required: ['order_id', 'created_at', 'customer', 'items', 'tags', 'payment', 'total_cents'],
  properties: {
    order_id: { type: 'string', format: 'uuid' },
    created_at: { type: 'string', format: 'date-time' },
    customer: { $ref: '#/$defs/contact' },
    items: {
      type: 'array',
      minItems: 1,
      maxItems: 12,
      items: { $ref: '#/$defs/lineItem' },
    },
    tags: {
      type: 'array',
      minItems: 1,
      maxItems: 8,
      uniqueItems: true,
      items: { type: 'string', pattern: '^[a-z][a-z0-9-]{1,15}$' },
    },
    payment: {
      oneOf: [
        { $ref: '#/$defs/paymentCard' },
        { $ref: '#/$defs/paymentPix' },
        { $ref: '#/$defs/paymentWire' },
      ],
    },
    total_cents: { type: 'integer', minimum: 100, maximum: 50000000 },
    coupon_code: { type: 'string', pattern: '^[A-Z0-9]{4,12}$' },
    discount_cents: { type: 'integer', minimum: 1 },
    priority: { type: 'string', enum: ['low', 'normal', 'high', 'urgent'] },
    notes: { type: 'string', maxLength: 120 },
  },
  dependentRequired: {
    coupon_code: ['discount_cents'],
  },
  allOf: [
    {
      anyOf: [
        {
          required: ['priority'],
          properties: {
            priority: { const: 'urgent' },
            total_cents: { minimum: 5000 },
          },
        },
        {
          required: ['priority'],
          properties: {
            priority: { enum: ['low', 'normal', 'high'] },
          },
        },
        {
          not: { required: ['priority'] },
        },
      ],
    },
  ],
  $defs: {
    contact: {
      type: 'object',
      additionalProperties: false,
      required: ['email', 'ip', 'handle'],
      properties: {
        email: { type: 'string', format: 'email' },
        ip: { type: 'string', format: 'ipv4' },
        handle: { type: 'string', pattern: '^[a-z][a-z0-9_-]{2,23}$' },
      },
    },
    lineItem: {
      type: 'object',
      additionalProperties: false,
      required: ['sku', 'qty', 'unit_price'],
      properties: {
        sku: { type: 'string', pattern: '^[A-Z]{2,4}-[0-9]{4,6}$' },
        qty: { type: 'integer', minimum: 1, maximum: 999 },
        unit_price: { type: 'number', exclusiveMinimum: 0 },
      },
    },
    paymentCard: {
      type: 'object',
      additionalProperties: false,
      required: ['method', 'last4', 'exp_year'],
      properties: {
        method: { const: 'card' },
        last4: { type: 'string', pattern: '^[0-9]{4}$' },
        exp_year: { type: 'integer', minimum: 2026, maximum: 2040 },
      },
    },
    paymentPix: {
      type: 'object',
      additionalProperties: false,
      required: ['method', 'pix_key'],
      properties: {
        method: { const: 'pix' },
        pix_key: { type: 'string', minLength: 6, maxLength: 64 },
      },
    },
    paymentWire: {
      type: 'object',
      additionalProperties: false,
      required: ['method', 'iban'],
      properties: {
        method: { const: 'wire' },
        iban: { type: 'string', pattern: '^[A-Z]{2}[0-9]{2}[A-Z0-9]{8,20}$' },
      },
    },
  },
};

const DOMAINS = ['example.com', 'nerdofertas.io', 'shop.corp.org', 'mail.acme.net'];
const TAG_POOL = ['vip', 'express', 'promo', 'gift', 'bulk', 'retail', 'b2b', 'mobile', 'web', 'repeat'];
const SKU_PREFIXES = ['HW', 'AUD', 'PER', 'DISP', 'STG', 'NET'];
const PRIORITIES = ['low', 'normal', 'high', 'urgent'];

function hexN(n) {
  let out = '';
  for (let i = 0; i < n; i++) {
    out += (nextU32() & 0xf).toString(16);
  }
  return out;
}

function makeUuid() {
  return `${hexN(8)}-${hexN(4)}-4${hexN(3)}-a${hexN(3)}-${hexN(12)}`;
}

function makeDateTime(idx) {
  const month = 1 + (idx % 12);
  const day = 1 + (idx % 28);
  const hour = idx % 24;
  const min = (idx * 7) % 60;
  const sec = (idx * 13) % 60;
  const pad = (v) => String(v).padStart(2, '0');
  const tz = idx % 3 === 0 ? 'Z' : idx % 3 === 1 ? '-03:00' : '+02:00';
  return `2026-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(min)}:${pad(sec)}${tz}`;
}

function makeValidDoc(idx) {
  const itemCount = 1 + (nextU32() % 4);
  const items = [];
  let sumCents = 0;
  for (let j = 0; j < itemCount; j++) {
    const pfx = SKU_PREFIXES[(idx + j) % SKU_PREFIXES.length];
    const num = 1000 + ((idx * 37 + j * 131 + nextU32()) % 90000);
    const qty = 1 + (nextU32() % 5);
    const unitCents = 500 + (nextU32() % 25000);
    sumCents += qty * unitCents;
    items.push({
      sku: `${pfx}-${num}`,
      qty,
      unit_price: Number((unitCents / 100).toFixed(2)),
    });
  }

  const tagCount = 1 + (nextU32() % 4);
  const tags = [];
  const startTag = nextU32() % TAG_POOL.length;
  for (let j = 0; j < tagCount; j++) {
    tags.push(TAG_POOL[(startTag + j) % TAG_POOL.length]);
  }

  const payKind = idx % 3;
  let payment;
  if (payKind === 0) {
    payment = {
      method: 'card',
      last4: String(1000 + (nextU32() % 9000)),
      exp_year: 2026 + (nextU32() % 10),
    };
  } else if (payKind === 1) {
    payment = {
      method: 'pix',
      pix_key: `pix-key-${String(idx).padStart(5, '0')}`,
    };
  } else {
    payment = {
      method: 'wire',
      iban: `BR18${String(10000000 + idx * 17)}ABCD`,
    };
  }

  const doc = {
    order_id: makeUuid(),
    created_at: makeDateTime(idx),
    customer: {
      email: `buyer${idx}@${DOMAINS[idx % DOMAINS.length]}`,
      ip: `${10 + (idx % 180)}.${(idx * 3) % 255}.${(idx * 7) % 255}.${1 + (idx % 250)}`,
      handle: `usr_${String(idx).padStart(4, '0')}`,
    },
    items,
    tags,
    payment,
    total_cents: Math.max(5000, sumCents),
  };

  if (idx % 5 === 0) {
    doc.coupon_code = `SAVE${String(10 + (idx % 89))}`;
    doc.discount_cents = 150 + (idx % 500);
  }
  if (idx % 4 !== 0) {
    doc.priority = PRIORITIES[idx % PRIORITIES.length];
  }
  if (idx % 6 === 0) {
    doc.notes = `Deterministic order note #${idx}`;
  }
  return doc;
}

function makeInvalidDoc(idx) {
  const doc = makeValidDoc(idx);
  const mode = Math.floor(idx / 2) % 12;
  switch (mode) {
    case 0:
      doc.order_id = '550e8400-e29b-41d4-a716-44665544zzzz'; // invalid uuid
      break;
    case 1:
      doc.created_at = '2026-02-30T10:15:00Z'; // invalid calendar date in date-time
      break;
    case 2:
      doc.customer.email = 'not-an-email-address'; // invalid email
      break;
    case 3:
      doc.customer.ip = '256.10.20.30'; // invalid ipv4
      break;
    case 4:
      doc.customer.handle = '9Bad_Handle'; // fails pattern
      break;
    case 5:
      doc.tags = ['vip', 'express', 'vip']; // fails uniqueItems
      break;
    case 6:
      doc.items = []; // fails minItems: 1
      break;
    case 7:
      doc.payment = { method: 'crypto', wallet: '0xdeadbeef' }; // fails oneOf
      break;
    case 8:
      doc.rogue_extra_field = true; // fails additionalProperties: false
      break;
    case 9:
      doc.coupon_code = 'PROMO2026';
      delete doc.discount_cents; // fails dependentRequired
      break;
    case 10:
      doc.priority = 'urgent';
      doc.total_cents = 500; // fails allOf/anyOf (urgent requires >= 5000)
      break;
    case 11:
      doc.items[0].sku = 'invalid_sku'; // fails $ref lineItem pattern
      break;
  }
  return doc;
}

const docs = [];
for (let i = 0; i < 500; i++) {
  const doc = i % 2 === 0 ? makeValidDoc(i) : makeInvalidDoc(i);
  docs.push(JSON.stringify(doc));
}

const payload = Buffer.concat([
  Buffer.from(JSON.stringify(SCHEMA), 'utf8'),
  Buffer.from([0]),
  Buffer.from(docs.join('\n'), 'utf8'),
]);

const outPath = join(__dirname, 'fixture.bin');
writeFileSync(outPath, payload);
const sha = createHash('sha256').update(payload).digest('hex');
console.log(`02-jsonschema fixture.bin: ${payload.length} bytes, sha256=${sha}`);
