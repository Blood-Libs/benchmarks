#!/usr/bin/env node
// Deterministic W3C RDF 1.1 Turtle benchmark fixture generator for 103-rdf-turtle.
// Produces ~150 KiB of length-prefixed (`u32 LE`) UTF-8 Turtle 1.1 documents.
// Zero Math.random(), zero Date.now(), 100% bit-for-bit reproducible across runs.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(HERE, 'fixture.bin');

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

const rng = mulberry32(0x103_7027);
const pick = (arr) => arr[rng() % arr.length];

const FIRST_NAMES = [
  'Ada', 'Alan', 'Grace', 'Donald', 'Barbara', 'Leslie', 'Edsger', 'Margaret',
  'Ken', 'Dennis', 'Tim', 'Linus', 'Guido', 'Bjarne', 'Niklaus', 'Tony',
  'Frances', 'Radia', 'Shafi', 'Silvio', 'Whitfield', 'Martin', 'Sophie', 'Clara',
];
const LAST_NAMES = [
  'Lovelace', 'Turing', 'Hopper', 'Knuth', 'Liskov', 'Lamport', 'Dijkstra', 'Hamilton',
  'Thompson', 'Ritchie', 'Berners-Lee', 'Torvalds', 'Rossum', 'Stroustrup', 'Wirth', 'Hoare',
  'Allen', 'Perlman', 'Goldwasser', 'Micali', 'Diffie', 'Hellman', 'Wilson', 'Almeida',
];
const CITIES = [
  { q: 'Q84', en: 'London', pt: 'Londres', fr: 'Londres', code: 'SW1A-1AA' },
  { q: 'Q60', en: 'New York City', pt: 'Nova Iorque', fr: 'New York', code: '10001' },
  { q: 'Q90', en: 'Paris', pt: 'Paris', fr: 'Paris', code: '75001' },
  { q: 'Q174', en: 'Sao Paulo', pt: 'São Paulo', fr: 'São Paulo', code: '01310-100' },
  { q: 'Q64', en: 'Berlin', pt: 'Berlim', fr: 'Berlin', code: '10115' },
  { q: 'Q1490', en: 'Tokyo', pt: 'Tóquio', fr: 'Tokyo', code: '100-0001' },
  { q: 'Q350', en: 'Cambridge', pt: 'Cambridge', fr: 'Cambridge', code: 'CB2-1TN' },
  { q: 'Q72', en: 'Zurich', pt: 'Zurique', fr: 'Zurich', code: '8001' },
];
const FIELDS = [
  'Q21198', 'Q395', 'Q413', 'Q8078', 'Q11660', 'Q82580', 'Q193424', 'Q47506',
];
const ROLES = [
  'schema:Person', 'foaf:Person', ':Researcher', ':Engineer', ':Author', ':Educator',
];
const TAGS = [
  'rdf\\_turtle', 'sparql\\-1\\.1', 'semantic\\_web', 'graph\\-db', 'linked\\_data', 'w3c\\-rec',
];

function buildDocument(docIdx, entityCount) {
  const lines = [];
  lines.push(`# W3C RDF 1.1 Turtle benchmark document #${docIdx}`);
  if (docIdx % 2 === 0) {
    lines.push(`@base <https://kb.example.org/data/doc${docIdx}/> .`);
  } else {
    lines.push(`BASE <https://kb.example.org/data/doc${docIdx}/>`);
  }
  lines.push('@prefix wd: <http://www.wikidata.org/entity/> .');
  lines.push('@prefix wdt: <http://www.wikidata.org/prop/direct/> .');
  lines.push('@prefix schema: <http://schema.org/> .');
  lines.push('@prefix foaf: <http://xmlns.com/foaf/0.1/> .');
  lines.push('@prefix dcterms: <http://purl.org/dc/terms/> .');
  lines.push('@prefix skos: <http://www.w3.org/2004/02/skos/core#> .');
  lines.push('@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .');
  lines.push('@prefix : <https://kb.example.org/ns#> .');
  lines.push('PREFIX geo: <http://www.opengis.net/ont/geosparql#>');
  lines.push('');

  // Document metadata statement with relative IRI, collection, and long string
  lines.push(`<> a schema:Dataset, :KnowledgeGraph ;`);
  lines.push(`    dcterms:identifier "kb-doc-${docIdx}" ;`);
  lines.push(`    dcterms:created "2026-0${1 + (docIdx % 9)}-${10 + (docIdx % 18)}"^^xsd:date ;`);
  lines.push(`    schema:description """Knowledge graph shard #${docIdx} containing`);
  lines.push(`Wikidata, Schema.org, and FOAF entities with \\"escaped\\" quotes and \\t tabs.""" ;`);
  lines.push(`    :featured ( wd:Q42 wd:Q7251 <entity/E0> ) ;`);
  lines.push(`    :emptyList () ;`);
  lines.push(`    :revision ${100 + docIdx} ;`);
  lines.push(`    :published true .`);
  lines.push('');

  for (let i = 0; i < entityCount; i++) {
    const fn = pick(FIRST_NAMES);
    const ln = pick(LAST_NAMES);
    const city = pick(CITIES);
    const field1 = pick(FIELDS);
    const field2 = pick(FIELDS);
    const role1 = pick(ROLES);
    const role2 = pick(ROLES);
    const tag = pick(TAGS);
    const qnum = 1000 + docIdx * 200 + i;
    const birthYear = 1910 + (rng() % 95);
    const score = ((rng() % 990) + 10) / 100;
    const citations = 50 + (rng() % 25000);
    const verified = (rng() % 2) === 0 ? 'true' : 'false';
    const bnodeId = `addr_${docIdx}_${i}`;

    // Explicit blank node defined first, then referenced from entity
    lines.push(`_:${bnodeId} a schema:PostalAddress ;`);
    lines.push(`    schema:addressLocality "${city.en}"@en-US, "${city.pt}"@pt-BR, '${city.fr}'@FR ;`);
    lines.push(`    schema:postalCode "${city.code}" ;`);
    lines.push(`    :cityRef wd:${city.q} .`);

    // Main entity block exercising relative IRIs, `a`, `;`, `,`, escapes, numbers, typed literals,
    // nested `[ ... ]` blank node property lists, and `( ... )` collections.
    lines.push(`<entity/E${i}> a ${role1}, ${role2} ;`);
    lines.push(`    wdt:P31 wd:Q5 ;`);
    lines.push(`    schema:sameAs wd:Q${qnum}, <../shared/id_${qnum % 47}>, <./ref#item-${i}> ;`);
    lines.push(`    foaf:name "${fn} ${ln}" ;`);
    lines.push(`    skos:prefLabel "${fn} ${ln}"@en, "${fn} ${ln} (\\u00E9d. ${i})"@fr-FR ;`);
    lines.push(`    schema:birthDate "${birthYear}-0${1 + (i % 9)}-${10 + (i % 19)}"^^xsd:date ;`);
    lines.push(`    schema:dateModified "2026-12-30T10:${String(i % 60).padStart(2, '0')}:00Z"^^xsd:dateTime ;`);
    lines.push(`    :citationCount ${citations} ;`);
    lines.push(`    :hIndex ${1 + (i % 85)} ;`);
    lines.push(`    :impactScore ${score.toFixed(2)} ;`);
    lines.push(`    :rankWeight ${(1.0 + (i % 9) * 0.25).toFixed(2)}e-1 ;`);
    lines.push(`    :verified ${verified} ;`);
    lines.push(`    :tag :${tag}, :item%20${i} ;`);
    lines.push(`    schema:address _:${bnodeId} ;`);
    lines.push(`    :affiliation [`);
    lines.push(`        a schema:Organization ;`);
    lines.push(`        schema:name "Institute of ${city.en} #${i}"@en ;`);
    lines.push(`        :founded ${1850 + ((docIdx * 17 + i * 7) % 160)} ;`);
    lines.push(`        :geoPoint [ a geo:Geometry ; geo:asWKT "POINT(${(i % 180) - 90}.5 ${(docIdx * 3) % 90}.25)"^^geo:wktLiteral ; :precision 4 ]`);
    lines.push(`    ] ;`);
    lines.push(`    :topics ( wd:${field1} wd:${field2} [ a :TopicWeight ; :weight ${((i % 9) + 1) * 10} ] ) ;`);
    lines.push(`    :plainNote "Line 1 for ${fn}\\nTab:\\tQuote:\\"${ln}\\"\\\\end"^^xsd:string ; .`);
    lines.push('');
  }

  return lines.join('\n');
}

const DOC_COUNT = 10;
const ENTITIES_PER_DOC = 14;
const docs = [];
for (let d = 0; d < DOC_COUNT; d++) {
  docs.push(Buffer.from(buildDocument(d, ENTITIES_PER_DOC), 'utf8'));
}

let totalBytes = 0;
for (const b of docs) totalBytes += 4 + b.length;
const out = Buffer.alloc(totalBytes);
let off = 0;
for (const b of docs) {
  out.writeUInt32LE(b.length, off);
  off += 4;
  b.copy(out, off);
  off += b.length;
}

writeFileSync(OUT_PATH, out);
const sha = createHash('sha256').update(out).digest('hex');
console.log(`wrote ${OUT_PATH}: ${out.length} bytes (${docs.length} Turtle docs), sha256=${sha}`);
