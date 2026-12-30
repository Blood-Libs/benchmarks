#!/usr/bin/env node
// Deterministic fixture generator for 23-jsonpath benchmark (RFC 9535 + 9485 + 6901 + 6902 + 7396).
// Sections separated by \0:
//   0: JSON catalog document (strictly sorted object keys for deterministic descendant order)
//   1: 12 RFC 9535 JSONPath queries (newline-separated)
//   2: RFC 6902 JSON Patch document (16 ops)
//   3: RFC 7396 JSON Merge Patch document

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s ^= (s << 13) >>> 0;
    s ^= s >>> 17;
    s ^= (s << 5) >>> 0;
    return s >>> 0;
  };
}

const rng = makeRng(0x9535_6902);
const authors = [
  "Ana Silva",
  "Bruno Souza",
  "Carla Almeida",
  "Diego Costa",
  "Elena Rocha",
  "Fabio Lima",
  "Gabi Mendes",
  "Hugo Ferreira",
];
const adjectives = ["Modern", "Distributed", "Pure", "Compact", "Practical", "Reliable", "Fast", "Zero-Copy"];
const nouns = ["Compilers", "Parsers", "Protocols", "Systems", "Databases", "Networks", "Engines", "Algorithms"];
const bookTags = ["systems", "compiler", "rust", "blood", "wasm", "network", "storage", "security"];
const categories = ["audio", "compute", "display", "input", "power"];

const books = [];
for (let i = 0; i < 120; i++) {
  const r1 = rng();
  const r2 = rng();
  const author = authors[r1 % authors.length];
  const adj = adjectives[(r1 >>> 4) % adjectives.length];
  const noun = nouns[(r1 >>> 8) % nouns.length];
  const priceQuarters = 24 + (r2 % 180); // 6.00 .. 50.75 in exact 0.25 increments
  const price = priceQuarters / 4;
  const inStock = (r2 & 3) !== 0;
  const t1 = bookTags[(r2 >>> 4) % bookTags.length];
  const t2 = bookTags[(r2 >>> 8) % bookTags.length];
  // Strictly alphabetical keys!
  books.push({
    author,
    id: `bk-${String(i).padStart(4, "0")}`,
    in_stock: inStock,
    price,
    sku: `SKU-B-${String(1000 + i)}`,
    tags: [t1, t2],
    title: `${adj} ${noun} Vol ${i + 1}`,
  });
}

const gadgets = [];
for (let i = 0; i < 60; i++) {
  const r1 = rng();
  const r2 = rng();
  const category = categories[r1 % categories.length];
  const priceQuarters = 80 + (r2 % 400); // 20.00 .. 119.75
  const ratingQuarters = 10 + (r1 % 11); // 2.50 .. 5.00
  gadgets.push({
    category,
    id: `gd-${String(i).padStart(4, "0")}`,
    name: `${category.toUpperCase()} Unit ${i + 1}`,
    price: priceQuarters / 4,
    rating: ratingQuarters / 4,
    tags: [category, i % 2 === 0 ? "featured" : "standard"],
  });
}

const orders = [];
for (let i = 0; i < 40; i++) {
  const r = rng();
  const itemCount = 1 + (r % 5);
  const items = [];
  let totalQuarters = 0;
  for (let j = 0; j < itemCount; j++) {
    const rj = rng();
    const qty = 1 + (rj % 4);
    const unitQ = 40 + ((rj >>> 4) % 120);
    totalQuarters += qty * unitQ;
    items.push({
      qty,
      sku: `SKU-B-${String(1000 + ((i * 7 + j * 13) % 120))}`,
    });
  }
  orders.push({
    id: `ord-${String(i).padStart(4, "0")}`,
    items,
    total: totalQuarters / 4,
  });
}

const doc = {
  meta: {
    currency: "USD",
    region: "global",
    revision: 1,
    status: "open",
  },
  store: {
    books,
    gadgets,
    orders,
  },
};

const queries = [
  "$.store.books[*].author",
  "$.store.books[?@.price < 20 && @.in_stock == true].title",
  "$.store..price",
  "$.store.books[0:40:2].sku",
  "$.store.books[-5:].title",
  "$.store.orders[?@.total >= 150 || count(@.items[*]) > 3].id",
  "$.store.books[?length(@.title) > 22].sku",
  "$.store.gadgets[?@.rating > 4.25 && @.category == 'audio'].name",
  "$.store.books[?search(@.author, 'Silva|Souza|Almeida')].title",
  "$.store.orders[*].items[?@.qty >= 3].sku",
  "$..tags[0]",
  "$.store['books','gadgets'][0,1].id",
];

const patchOps = [
  { op: "test", path: "/meta/revision", value: 1 },
  { op: "replace", path: "/meta/revision", value: 2 },
  { op: "replace", path: "/meta/status", value: "synced" },
  { op: "add", path: "/meta/tag", value: "bench-v1" },
  { op: "replace", path: "/store/books/0/price", value: 19.5 },
  { op: "replace", path: "/store/books/1/in_stock", value: false },
  { op: "add", path: "/store/books/0/tags/-", value: "patched" },
  { op: "copy", from: "/store/books/0/sku", path: "/meta/featured_sku" },
  { op: "add", path: "/store/gadgets/-", value: { category: "audio", id: "gd-9999", name: "DAC Pro", price: 99.75, rating: 5, tags: ["audio", "new"] } },
  { op: "replace", path: "/store/orders/0/total", value: 250.25 },
  { op: "add", path: "/meta/temp_key", value: "ephemeral" },
  { op: "move", from: "/meta/temp_key", path: "/meta/moved_key" },
  { op: "remove", path: "/meta/moved_key" },
  { op: "remove", path: "/store/books/2/tags/1" },
  { op: "test", path: "/meta/revision", value: 2 },
  { op: "replace", path: "/meta/currency", value: "EUR" },
];

const mergePatch = {
  meta: {
    region: "eu-central",
    status: null,
    tag: "merged-v2",
    verified: true,
  },
};

const payload = [
  JSON.stringify(doc),
  queries.join("\n"),
  JSON.stringify(patchOps),
  JSON.stringify(mergePatch),
].join("\0");

const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, Buffer.from(payload, "utf8"));
console.log(
  `wrote ${outPath}: ${Buffer.byteLength(payload, "utf8")} bytes (doc=${JSON.stringify(doc).length} B, ${queries.length} queries, ${patchOps.length} patch ops)`
);
