#!/usr/bin/env node
// Deterministic W3C SPARQL 1.1 Query benchmark corpus generator for 104-sparql-parser.
// Generates length-prefixed (`u32 LE`) UTF-8 SPARQL 1.1 queries (~115 KiB, 128 queries).
// Zero Math.random(), zero wall-clock reads; bit-for-bit reproducible across runs.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

const rng = mulberry32(0x10459A71);
const pick = (arr) => arr[rng() % arr.length];
const randInt = (lo, hi) => lo + (rng() % (hi - lo + 1));

const ENTITIES = ['Q42', 'Q5', 'Q515', 'Q6256', 'Q11424', 'Q482994', 'Q3305213', 'Q7397', 'Q215627', 'Q8054', 'Q16521', 'Q3918'];
const PROPS = ['P31', 'P279', 'P17', 'P106', 'P19', 'P27', 'P569', 'P570', 'P1082', 'P625', 'P18', 'P361', 'P131', 'P50', 'P577'];
const LANGS = ['en', 'pt', 'fr', 'de', 'es', 'it', 'ja', 'nl'];
const DOMAINS = ['dbpedia.org', 'example.org', 'schema.org', 'linkeddata.net', 'kg.research.org'];
const CLASSES = ['Person', 'Organization', 'City', 'Country', 'Film', 'Book', 'University', 'Software', 'Scientist', 'River'];
const TAGS = ['science', 'history', 'music', 'technology', 'geography', 'literature', 'cinema', 'biology', 'physics', 'art'];

function genWikidataSelect(i) {
  const cls = pick(ENTITIES);
  const p1 = pick(PROPS);
  const p2 = pick(PROPS);
  const p3 = pick(PROPS);
  const lang1 = pick(LANGS);
  const lang2 = pick(LANGS);
  const lim = randInt(25, 250);
  const off = randInt(0, 100);
  const minPop = randInt(10000, 500000);
  return `# Wikidata-style taxonomy + multilingual labels query #${i}
PREFIX wd: <http://www.wikidata.org/entity/>
PREFIX wdt: <http://www.wikidata.org/prop/direct/>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
PREFIX schema: <http://schema.org/>
PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>

SELECT DISTINCT ?item ?label ?altLabel ?metric (COALESCE(?altLabel, ?label, "unknown") AS ?display)
WHERE {
  ?item wdt:P31/wdt:P279* wd:${cls} ;
        wdt:${p1} ?rel ;
        rdfs:label ?label .
  OPTIONAL {
    ?item wdt:${p2} ?metric .
    FILTER(?metric >= ${minPop} && ?metric < ${minPop * 10})
  }
  OPTIONAL {
    ?item schema:description ?altLabel .
    FILTER(LANG(?altLabel) = "${lang2}")
  }
  OPTIONAL {
    ?item wdt:${p3} ?extra .
  }
  FILTER(LANG(?label) = "${lang1}" && STRLEN(?label) > 2 && !STRSTARTS(LCASE(?label), "list of"))
}
ORDER BY DESC(?metric) ASC(?label)
LIMIT ${lim}
OFFSET ${off}
`;
}

function genDbpediaUnionFilterBind(i) {
  const c1 = pick(CLASSES);
  const c2 = pick(CLASSES);
  const dom = pick(DOMAINS);
  const t1 = pick(TAGS);
  const t2 = pick(TAGS);
  const t3 = pick(TAGS);
  const yr = randInt(1950, 2024);
  const lim = randInt(20, 150);
  return `# DBpedia-style UNION + FILTER + BIND query #${i}
PREFIX dbo: <http://dbpedia.org/ontology/>
PREFIX dbr: <http://dbpedia.org/resource/>
PREFIX foaf: <http://xmlns.com/foaf/0.1/>
PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>

SELECT ?entity ?name ?category ?score ?bucket
WHERE {
  {
    ?entity a dbo:${c1} ;
            foaf:name ?name ;
            dbo:abstract ?abs .
    BIND("${c1}" AS ?category)
  } UNION {
    ?entity a dbo:${c2} ;
            rdfs:label ?name ;
            dbo:abstract ?abs .
    BIND("${c2}" AS ?category)
  }
  OPTIONAL { ?entity dbo:rating ?rawScore . }
  BIND(IF(BOUND(?rawScore), ?rawScore * 1.5 + 10.0, 50.0) AS ?score)
  BIND(IF(?score >= 80.0, "high", IF(?score >= 40.0, "medium", "low")) AS ?bucket)
  FILTER(
    LANGMATCHES(LANG(?name), "en") &&
    REGEX(STR(?abs), "(^|\\\\s)(${t1}|${t2}|${t3})", "i") &&
    ?category IN ("${c1}", "${c2}", "Fallback") &&
    ?bucket NOT IN ("invalid", "deprecated") &&
    CONTAINS(LCASE(STR(?entity)), "${dom.split('.')[0]}") = false ||
    ?score > ${yr / 100}
  )
}
ORDER BY DESC(?score) ASC(?name)
LIMIT ${lim}
`;
}

function genAnalyticsGroupHaving(i) {
  const cls = pick(CLASSES);
  const lim = randInt(10, 100);
  const minCnt = randInt(2, 15);
  const minAvg = randInt(100, 5000);
  return `# Analytics GROUP BY + aggregates + HAVING query #${i}
PREFIX ex: <http://analytics.example.org/ns#>
PREFIX schema: <http://schema.org/>
PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>

SELECT ?region ?dept
       (COUNT(*) AS ?rows)
       (COUNT(DISTINCT ?item) AS ?uniqueItems)
       (SUM(?amount) AS ?totalAmount)
       (AVG(?amount) AS ?avgAmount)
       (MIN(?amount) AS ?minAmount)
       (MAX(?amount) AS ?maxAmount)
       (GROUP_CONCAT(DISTINCT ?tag; SEPARATOR = ", ") AS ?tagList)
WHERE {
  ?item a ex:${cls} ;
        ex:region ?region ;
        ex:department ?dept ;
        ex:amount ?amount ;
        ex:createdAt ?ts .
  OPTIONAL { ?item ex:tag ?tag . }
  FILTER(?amount > 0 && YEAR(?ts) >= 2020 && MONTH(?ts) <= 12)
}
GROUP BY ?region ?dept
HAVING (COUNT(DISTINCT ?item) >= ${minCnt} && AVG(?amount) > ${minAvg})
ORDER BY DESC(?totalAmount) ASC(?region)
LIMIT ${lim}
`;
}

function genValuesMinusExists(i) {
  const e1 = pick(ENTITIES);
  const e2 = pick(ENTITIES);
  const e3 = pick(ENTITIES);
  const e4 = pick(ENTITIES);
  const t1 = pick(TAGS);
  const t2 = pick(TAGS);
  return `# VALUES + MINUS + EXISTS/NOT EXISTS query #${i}
PREFIX wd: <http://www.wikidata.org/entity/>
PREFIX wdt: <http://www.wikidata.org/prop/direct/>
PREFIX ex: <http://kg.example.org/>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>

SELECT ?subject ?tier ?title ?normTitle
WHERE {
  VALUES (?subject ?tier) {
    (wd:${e1} "gold")
    (wd:${e2} "silver")
    (wd:${e3} "bronze")
    (wd:${e4} UNDEF)
  }
  VALUES ?lang { "en" "pt" "es" }
  ?subject rdfs:label ?title ;
           ex:topic ?topic .
  FILTER(LANG(?title) = ?lang)
  FILTER EXISTS { ?subject ex:verified true ; ex:score ?sc . FILTER(?sc >= 10) }
  FILTER NOT EXISTS { ?subject ex:archived true . }
  MINUS {
    ?subject ex:flag ?fl .
    FILTER(?fl IN ("spam", "duplicate", "${t1}"))
  }
  BIND(REPLACE(UCASE(STR(?title)), "[^A-Z0-9]+", "_") AS ?normTitle)
  FILTER(!CONTAINS(LCASE(?title), "${t2}"))
}
ORDER BY ASC(?tier) ASC(?normTitle)
LIMIT 50
`;
}

function genPropertyPaths(i) {
  const e1 = pick(ENTITIES);
  const p1 = pick(PROPS);
  const p2 = pick(PROPS);
  const p3 = pick(PROPS);
  const lim = randInt(15, 120);
  return `# Rich Property Paths query #${i}
PREFIX wd: <http://www.wikidata.org/entity/>
PREFIX wdt: <http://www.wikidata.org/prop/direct/>
PREFIX foaf: <http://xmlns.com/foaf/0.1/>
PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>

SELECT DISTINCT ?node ?ancestor ?peer ?other
WHERE {
  ?node wdt:P31/wdt:P279* wd:${e1} .
  ?node (rdf:type | rdfs:subClassOf)+ ?ancestor .
  ?node ^foaf:knows ?peer .
  ?node wdt:${p1}/wdt:${p2}?/wdt:${p3}* ?hop .
  ?hop !(rdf:type | rdfs:label | ^foaf:homepage) ?other .
  OPTIONAL {
    ?peer foaf:knows+ ?friendOfFriend .
    FILTER(?friendOfFriend != ?node && sameTerm(?peer, ?other) = false)
  }
  FILTER(isIRI(?node) && isIRI(?other) && !isBLANK(?ancestor))
}
ORDER BY ASC(?node)
LIMIT ${lim}
`;
}

function genGraphServiceFrom(i) {
  const dom = pick(DOMAINS);
  const cls = pick(CLASSES);
  const lim = randInt(10, 80);
  return `# Named graphs FROM/FROM NAMED + GRAPH + SERVICE SILENT query #${i}
PREFIX ex: <http://${dom}/vocab/>
PREFIX g: <http://${dom}/graphs/>
PREFIX dc: <http://purl.org/dc/elements/1.1/>
PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>

SELECT ?g ?doc ?title ?author ?extLabel
FROM g:default_${i % 5}
FROM NAMED g:catalog_${i % 7}
FROM NAMED g:archive_${(i + 1) % 7}
WHERE {
  GRAPH ?g {
    ?doc a ex:${cls} ;
         dc:title ?title ;
         dc:creator ?author ;
         ex:version ?ver .
    FILTER(?ver >= 2 && isLITERAL(?title) && isNUMERIC(?ver))
  }
  SERVICE SILENT <http://${dom}/sparql> {
    ?author ex:displayName ?extLabel .
    OPTIONAL { ?author ex:orcid ?orcid . }
  }
  FILTER(BOUND(?title) && STRENDS(STR(?g), "${i % 7}") || STRBEFORE(STR(?title), ":") != "")
}
ORDER BY ASC(?g) ASC(?title)
LIMIT ${lim}
OFFSET ${randInt(0, 20)}
`;
}

function genSubqueryNested(i) {
  const cls = pick(CLASSES);
  const innerLim = randInt(50, 300);
  const outerLim = randInt(10, 40);
  return `# Nested Subquery + outer enrichment query #${i}
PREFIX ex: <http://data.example.org/core/>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
PREFIX schema: <http://schema.org/>

SELECT ?org ?orgLabel ?topAuthor ?paperCount ?rankLabel
WHERE {
  {
    SELECT ?org ?topAuthor (COUNT(?paper) AS ?paperCount)
    WHERE {
      ?paper a ex:${cls} ;
             ex:author ?topAuthor ;
             ex:citations ?cit .
      ?topAuthor ex:affiliation ?org .
      FILTER(?cit >= ${randInt(5, 50)})
    }
    GROUP BY ?org ?topAuthor
    HAVING (COUNT(?paper) >= 2)
    ORDER BY DESC(?paperCount)
    LIMIT ${innerLim}
  }
  ?org rdfs:label ?orgLabel .
  OPTIONAL {
    ?topAuthor schema:email ?email .
    BIND(STRAFTER(STR(?email), "@") AS ?emailDomain)
  }
  BIND(CONCAT(STR(?orgLabel), " (", STR(?paperCount), ")") AS ?rankLabel)
  FILTER(LANG(?orgLabel) = "en" && STRLEN(?rankLabel) < 120)
}
ORDER BY DESC(?paperCount) ASC(?orgLabel)
LIMIT ${outerLim}
`;
}

function genConstructQuery(i) {
  const c1 = pick(CLASSES);
  const c2 = pick(CLASSES);
  const lim = randInt(20, 100);
  if (i % 2 === 0) {
    return `# CONSTRUCT explicit template with blank-node property list & collections #${i}
PREFIX ex: <http://graph.example.org/>
PREFIX schema: <http://schema.org/>
PREFIX foaf: <http://xmlns.com/foaf/0.1/>

CONSTRUCT {
  ?s a schema:${c1} ;
     schema:name ?name ;
     schema:summary ?summary ;
     ex:meta [ ex:source "pipeline" ; ex:rank ?rank ] ;
     ex:pair ( ?s ?rel ) .
}
WHERE {
  ?s a ex:${c1} ;
     foaf:name ?name ;
     ex:related ?rel .
  ?rel a ex:${c2} .
  OPTIONAL { ?s ex:rank ?rawRank . }
  BIND(COALESCE(?rawRank, 1) AS ?rank)
  BIND(SUBSTR(STR(?name), 1, 40) AS ?summary)
  FILTER(STRLEN(?name) > 0 && ?rank >= 1)
}
ORDER BY ASC(?rank)
LIMIT ${lim}
`;
  }
  return `# CONSTRUCT WHERE shorthand #${i}
PREFIX ex: <http://graph.example.org/>
PREFIX foaf: <http://xmlns.com/foaf/0.1/>

CONSTRUCT WHERE {
  ?person a ex:${c1} ;
          foaf:name ?name ;
          foaf:knows ?friend .
  ?friend a ex:${c2} ;
          foaf:name ?friendName .
}
ORDER BY ASC(?name)
LIMIT ${lim}
OFFSET ${randInt(0, 15)}
`;
}

function genAskDescribeBase(i) {
  const dom = pick(DOMAINS);
  const cls = pick(CLASSES);
  const e1 = pick(ENTITIES);
  if (i % 3 === 0) {
    return `# ASK with BASE, relative IRIs, and typed literals #${i}
BASE <http://${dom}/kb/v2/>
PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>
PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>

ASK FROM <graphs/main>
WHERE {
  <entity/${e1}> a <../vocab#${cls}> ;
                 <props/active> true ;
                 <props/score> ?sc ;
                 <props/updated> ?dt .
  OPTIONAL { <entity/${e1}> <props/note> ?note . }
  FILTER(?sc >= 0.75 && ?dt > "2024-01-01"^^xsd:date && (!BOUND(?note) || CONTAINS(?note, "ok")))
}
`;
  }
  if (i % 3 === 1) {
    return `# DESCRIBE explicit resource + variable #${i}
PREFIX wd: <http://www.wikidata.org/entity/>
PREFIX wdt: <http://www.wikidata.org/prop/direct/>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>

DESCRIBE wd:${e1} ?neighbor
WHERE {
  wd:${e1} wdt:P31/wdt:P279? ?type .
  ?neighbor wdt:P31 ?type ;
            rdfs:label ?lbl .
  FILTER(LANG(?lbl) = "en" && ?neighbor != wd:${e1})
}
ORDER BY ASC(?lbl)
LIMIT ${randInt(5, 30)}
`;
  }
  return `# DESCRIBE * with string escapes, hash builtins, and arithmetic #${i}
PREFIX ex: <http://${dom}/ns/>
PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>

DESCRIBE *
WHERE {
  ?item a ex:${cls} ;
        ex:code ?code ;
        ex:price ?price ;
        ex:tax ?tax ;
        ex:desc "Item \\"alpha\\"\\nline2\\tcol" .
  BIND(ROUND((?price + ?tax) * 100) / 100 AS ?total)
  BIND(SHA256(ENCODE_FOR_URI(STR(?code))) AS ?hash)
  FILTER(?total > 10.50 && ?total <= 9999.99 && STRLEN(?hash) = 64 && ABS(?price - ?tax) >= 0)
}
ORDER BY DESC(?total)
LIMIT ${randInt(10, 50)}
OFFSET ${randInt(0, 10)}
`;
}

const queries = [];
for (let i = 0; i < 128; i++) {
  const kind = i % 9;
  let q;
  if (kind === 0) q = genWikidataSelect(i);
  else if (kind === 1) q = genDbpediaUnionFilterBind(i);
  else if (kind === 2) q = genAnalyticsGroupHaving(i);
  else if (kind === 3) q = genValuesMinusExists(i);
  else if (kind === 4) q = genPropertyPaths(i);
  else if (kind === 5) q = genGraphServiceFrom(i);
  else if (kind === 6) q = genSubqueryNested(i);
  else if (kind === 7) q = genConstructQuery(i);
  else q = genAskDescribeBase(i);
  queries.push(q);
}

const chunks = [];
for (const q of queries) {
  const buf = Buffer.from(q, 'utf8');
  const hdr = Buffer.alloc(4);
  hdr.writeUInt32LE(buf.length, 0);
  chunks.push(hdr, buf);
}
const finalBuf = Buffer.concat(chunks);
writeFileSync(OUT_PATH, finalBuf);

const sha256 = createHash('sha256').update(finalBuf).digest('hex');
console.log(`Wrote ${OUT_PATH}: ${queries.length} queries, ${finalBuf.length} bytes, sha256=${sha256}`);
