#!/usr/bin/env node
// Deterministic fixture generator for 45-html5 benchmark.
// Emits 15 realistic complete HTML5 documents separated by \x00 (~135-150 KB total),
// cycling across 5 realistic web archetypes (3 distinct pages each):
//   0. Tech Engineering Blog / Documentation Portal
//   1. E-Commerce Product Catalog & Specification Comparison
//   2. Financial / Telemetry Operations Dashboard Report
//   3. Editorial / News Portal Frontpage
//   4. API Reference & Release Changelog
//
// Exercises full WHATWG HTML5 tokenization & tree construction:
//   - <!DOCTYPE html>, <head> (<meta>, <title>, <link>, <style> RAWTEXT)
//   - <header>, <nav>, <main>, <article>, <section>, <aside>, <footer>
//   - Lists <ul>/<li>, <ol>/<li>, <dl>/<dt>/<dd> (both explicit and implicit closing)
//   - Tables <table>/<thead>/<tbody>/<tfoot>/<tr>/<th>/<td> (including implicit <tbody>/</td>/</tr>)
//   - Forms <form>/<fieldset>/<label>/<input>/<select>/<option>/<textarea>/<button>
//   - Named entities (&amp; &lt; &gt; &quot; &copy; &mdash; &nbsp; &ndash; &hellip; &euro; &reg; &ldquo; &rdquo; &times; &deg;)
//   - Numeric entities (&#x1F680; &#x2713; &#x2192; &#8364; &#169; &#8212;)
//   - <script> with `if (a < b && c > d)` and raw JS comparisons/loops
//   - HTML comments <!-- ... --> across head, nav, main, table, and footer
//   - Implicit closing (<p>a<p>b, <li>1<li>2, <dt>k<dd>v, <td>x<td>y)
//   - Adoption Agency misnested formatting (<b><i>bold-italic</b></i>,
//     <b><i>bold-italic</b> still-italic</i>, <b class="hi">lead<p>inner</b>after</p>)
//
// Zero Math.random(), zero timestamps: byte-for-byte deterministic.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(arr, rng) {
  return arr[Math.floor(rng() * arr.length)];
}

const REGIONS = [
  "sa-east-1", "us-east-1", "eu-west-1", "ap-northeast-1",
  "us-west-2", "eu-central-1", "ca-central-1", "sa-west-2",
];

const SERVICES = [
  "edge-gateway", "catalog-indexer", "price-tracker", "coupon-matcher",
  "telemetry-ingest", "search-ranker", "checkout-ledger", "session-router",
  "feed-aggregator", "dispatch-worker", "alert-correlator", "media-pipeline",
];

const AUTHORS = [
  "Marina Oliveira", "Carlos Eduardo", "Fernanda Lima", "Rafael Mendes",
  "Beatriz Souza", "Thiago Almeida", "Juliana Rocha", "Lucas Ferreira",
];

const CATEGORIES = [
  "Hardware &amp; Peripherals", "Cloud &amp; Edge Systems", "Storage &amp; Databases",
  "Networking &amp; Security", "Compilers &amp; WebAssembly", "Observability &amp; SRE",
];

const PRODUCTS = [
  { sku: "NVME-4T", name: "NVMe Gen5 SSD 4TB", brand: "Kioxia", price: "1.899,00", score: "9.6" },
  { sku: "MON-32K", name: "Monitor OLED 32&quot; 4K 240Hz", brand: "LG UltraGear", price: "5.490,00", score: "9.5" },
  { sku: "KBD-75M", name: "Teclado Mec&acirc;nico 75% Hot-Swap", brand: "Keychron", price: "649,90", score: "9.2" },
  { sku: "NIC-10G", name: "Adaptador Ethernet 10GbE PCIe", brand: "Intel", price: "489,00", score: "9.4" },
  { sku: "UPS-1500", name: "Nobreak Senoidal 1500VA", brand: "APC", price: "1.290,00", score: "9.1" },
  { sku: "CPU-9950", name: "Processador 16-Core 5.7GHz", brand: "AMD Ryzen", price: "3.799,00", score: "9.8" },
  { sku: "RAM-64E", name: "Mem&oacute;ria DDR5 64GB ECC", brand: "Kingston", price: "1.420,00", score: "9.3" },
  { sku: "RTR-WIFI7", name: "Roteador Wi-Fi 7 Tri-Band", brand: "TP-Link", price: "1.650,00", score: "9.0" },
];

const METRICS_ROWS = [
  "parse_html_doc", "tokenize_fast_scan", "decode_named_entity", "tree_adoption_agency",
  "foster_parent_table", "dom_arena_alloc", "attr_slice_lookup", "css_selector_match",
  "serialize_escape", "utf8_validate_run", "cache_hit_ratio", "worker_p99_ms",
];

function renderHead(pageIdx, title, desc, canonical, lang) {
  const accent = ["#0b63ce", "#146c43", "#6f42c1", "#b02a37", "#0d6efd"][pageIdx % 5];
  return `<!DOCTYPE html>
<html lang="${lang}" data-page="${pageIdx + 1}" data-build="2026.12.${10 + pageIdx}">
<head>
  <!-- Head metadata for page #${pageIdx + 1} -->
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="description" content="${desc}">
  <meta name="robots" content="index, follow">
  <meta property="og:title" content="${title}">
  <meta property="og:type" content="article">
  <title>${title}</title>
  <link rel="canonical" href="${canonical}">
  <link rel="stylesheet" href="/assets/main-v${pageIdx + 1}.css" media="screen">
  <link rel="preconnect" href="https://cdn.example.org" crossorigin="anonymous">
  <style>
    :root { --accent: ${accent}; --bg: #ffffff; --fg: #111827; }
    body > header { border-bottom: 1px solid #e5e7eb; background: #f9fafb; }
    main > article[data-featured="true"] { border-left: 4px solid var(--accent); padding-left: 1rem; }
    table.metrics > tbody > tr:nth-child(even) { background: #f3f4f6; }
    .badge::after { content: " > "; color: var(--accent); }
    a[href*="ref="]:hover { text-decoration: underline; }
  </style>
</head>`;
}

function renderHeaderNav(pageIdx, siteName, activeSlug) {
  const links = [
    ["home", "In&iacute;cio", "/"],
    ["articles", "Artigos &amp; Guias", "/artigos?sort=recent&amp;page=1"],
    ["catalog", "Cat&aacute;logo", "/catalogo?view=grid&amp;currency=BRL"],
    ["telemetry", "Telemetria", "/telemetria/relatorios"],
    ["api", "API &amp; Docs", "/docs/v2/html5"],
    ["changelog", "Changelog", "/changelog#v2026"],
  ];
  const items = links
    .map(([slug, label, href], idx) => {
      const cls = slug === activeSlug ? "nav-link active" : "nav-link";
      const aria = slug === activeSlug ? ' aria-current="page"' : "";
      return `      <li data-idx="${idx}"><a href="${href}" class="${cls}"${aria}>${label}</a></li>`;
    })
    .join("\n");

  return `<body>
  <!-- Primary navigation header -->
  <header id="top-${pageIdx}" class="site-header" role="banner">
    <div class="brand-row">
      <a href="/" class="brand" title="Portal &quot;${siteName}&quot; &mdash; Home">${siteName} &#x1F680;</a>
      <span class="tagline">An&aacute;lise t&eacute;cnica &amp; desempenho &mdash; Edi&ccedil;&atilde;o #${pageIdx + 1}</span>
    </div>
    <nav aria-label="Navega&ccedil;&atilde;o principal" class="main-nav">
      <ul class="nav-list">
${items}
      </ul>
    </nav>
  </header>`;
}

function renderArticleCard(pageIdx, artIdx, rng) {
  const svc = pick(SERVICES, rng);
  const reg = pick(REGIONS, rng);
  const author = pick(AUTHORS, rng);
  const cat = pick(CATEGORIES, rng);
  const p50 = (1.2 + ((pageIdx * 7 + artIdx * 3) % 19) * 0.25).toFixed(2);
  const p99 = (4.8 + ((pageIdx * 11 + artIdx * 5) % 27) * 0.4).toFixed(2);
  const budget = 1000 + ((pageIdx + artIdx) % 5) * 500;

  return `    <!-- Article block ${pageIdx + 1}.${artIdx + 1} -->
    <article id="art-${pageIdx}-${artIdx}" class="post-card" data-category="${svc}" data-region="${reg}" data-featured="${artIdx === 0 ? "true" : "false"}">
      <header class="post-header">
        <h2 class="post-title">${cat} &mdash; ${svc} em ${reg}</h2>
        <p class="post-meta">Por <span class="author">${author}</span> &bull; <time datetime="2026-12-${String(10 + (pageIdx % 18)).padStart(2, "0")}">Dez 2026</time> &nbsp;|&nbsp; Or&ccedil;amento: ${budget}</p>
      </header>
      <div class="post-body">
        <p>Na valida&ccedil;&atilde;o de <code>${svc}</code>, p50=${p50}&nbsp;ms e p99=${p99}&nbsp;ms com entidades &amp;, &lt;, &gt;, &quot;aspas&quot;, &copy; 2026, &mdash; e &#x1F680; &#x2713; &#8364;.
        <p>Fechamento impl&iacute;cito de par&aacute;grafo com formata&ccedil;&atilde;o <b><i>bold-italic</b></i> e <b><i>bold-italic</b> ainda-italico</i> no mesmo fluxo.
        <div class="adoption-sample"><b class="hl">Nota ${artIdx + 1}:<p>Detalhe interno</b> seguido de texto.</p></div>
        <ul class="highlights" data-count="3">
          <li>Item 1 (${svc}): ganho de ${14 + ((pageIdx + artIdx) % 21)}% &mdash; varredura r&aacute;pida
          <li>Item 2 (${reg}): atributos ordenados &amp; coalesc&ecirc;ncia de texto
          <li>Item 3: entidades (&copy;, &nbsp;, &ldquo;cit&rdquo;) e &#x1F680; &#x2713;
        </ul>
      </div>
    </article>`;
}

function renderMetricsTable(pageIdx, rowCount, rng) {
  const rows = [];
  for (let r = 0; r < rowCount; r++) {
    const metric = METRICS_ROWS[(pageIdx * 3 + r) % METRICS_ROWS.length];
    const svc = SERVICES[(pageIdx + r * 2) % SERVICES.length];
    const reg = REGIONS[(pageIdx + r) % REGIONS.length];
    const samples = 500 + ((pageIdx * 97 + r * 43) % 4500);
    const p50Us = 120 + ((pageIdx * 31 + r * 71) % 880);
    const p99Us = p50Us * 2 + 45 + (r * 13);
    const status = r % 3 === 0 ? "PASS &#x2713;" : r % 3 === 1 ? "OK &nbsp;100%" : "WARN &mdash; check";
    if (r % 2 === 0) {
      rows.push(
        `          <tr data-row="${r}" data-svc="${svc}"><td>${metric}<td>${reg}<td>${samples}<td>${p50Us}&nbsp;&mu;s<td>${p99Us}&nbsp;&mu;s<td><b><i>${status}</b></i>`
      );
    } else {
      rows.push(
        `          <tr data-row="${r}" data-svc="${svc}"><td><code>${metric}</code></td><td>${reg}</td><td class="num">${samples}</td><td class="num">${p50Us}&nbsp;&mu;s</td><td class="num">${p99Us}&nbsp;&mu;s</td><td>${status}</td></tr>`
      );
    }
  }

  return `    <!-- Telemetry comparison table -->
    <section class="table-section" id="metrics-${pageIdx}">
      <h3>M&eacute;tricas &mdash; Lote #${pageIdx + 1}</h3>
      <table class="metrics" data-sortable="true">
        <thead>
          <tr><th scope="col">M&eacute;trica</th><th scope="col">Regi&atilde;o</th><th scope="col">Amostras</th><th scope="col">p50</th><th scope="col">p99</th><th scope="col">Status</th></tr>
        </thead>
        <tbody>
${rows.join("\n")}
        </tbody>
        <tfoot>
          <tr><td colspan="4">Total: ${rowCount} linhas &mdash; Painel &amp; Monitor</td><td colspan="2">&euro;0,00 &copy; 2026</td></tr>
        </tfoot>
      </table>
      <table class="compact-summary"><tr><th>Chave<th>Valor<tr><td>Vers&atilde;o<td>v2.${pageIdx}.0<tr><td>Alvo<td>Native &amp; WASM32 &#x1F680;</table>
    </section>`;
}

function renderCatalogSection(pageIdx, rng) {
  const cards = [];
  for (let k = 0; k < 3; k++) {
    const prod = PRODUCTS[(pageIdx + k) % PRODUCTS.length];
    const discount = 8 + ((pageIdx * 5 + k * 7) % 35);
    const stock = 3 + ((pageIdx * 3 + k * 11) % 40);
    cards.push(`        <article class="product-card" data-sku="${prod.sku}" data-stock="${stock}">
          <h4>${prod.name} &mdash; ${prod.brand}</h4>
          <p class="price">R$&nbsp;${prod.price} <span class="badge">-${discount}%</span> (${prod.score}/10)
          <p class="shipping"><b><i>Envio imediato</b></i> para ${pick(REGIONS, rng)} &mdash; &ldquo;Garantia&rdquo; &copy;
          <a href="/oferta/${prod.sku.toLowerCase()}?ref=bench&amp;slot=${k}" title="Ver ${prod.name}" rel="noopener">Ver oferta &#x2192;</a>
        </article>`);
  }
  return `    <!-- Product showcase -->
    <section class="catalog-grid" id="catalog-${pageIdx}">
      <h3>Vitrine &mdash; Ofertas &amp; Comparativos</h3>
      <div class="cards">
${cards.join("\n")}
      </div>
    </section>`;
}

function renderFormSection(pageIdx) {
  const reg = REGIONS[pageIdx % REGIONS.length];
  return `    <!-- Filter & subscription form -->
    <section class="form-section" id="form-sec-${pageIdx}">
      <h3>Alerta &amp; filtro</h3>
      <form id="alert-form-${pageIdx}" action="/api/v2/alerts?page=${pageIdx + 1}&amp;mode=sync" method="post">
        <fieldset>
          <legend>Par&acirc;metros (${reg})</legend>
          <input type="hidden" name="csrf_token" value="tok-${pageIdx}-a9f4">
          <label for="email-${pageIdx}">E-mail:</label>
          <input id="email-${pageIdx}" type="email" name="email" value="ops-${pageIdx}@example.org" required>
          <label for="query-${pageIdx}">Filtro:</label>
          <input id="query-${pageIdx}" type="search" name="q" value="latency &lt; 250ms &amp; region=${reg}">
          <label for="env-${pageIdx}">Ambiente:</label>
          <select id="env-${pageIdx}" name="env">
            <option value="prod" selected>Produ&ccedil;&atilde;o</option>
            <option value="stage">Homologa&ccedil;&atilde;o</option>
            <option value="canary">Can&aacute;rio &mdash; 5%</option>
          </select>
          <label><input type="checkbox" name="digest" value="1" checked> Resumo di&aacute;rio</label>
          <textarea id="notes-${pageIdx}" name="notes" rows="2">Limite a &lt; b &amp;&amp; c &gt; d &mdash; build #${pageIdx + 1}.</textarea>
          <button type="submit" class="btn-primary">Salvar &#x1F680;</button>
        </fieldset>
      </form>
    </section>`;
}

function renderGlossaryAndCode(pageIdx) {
  return `    <!-- Glossary & snippet -->
    <aside class="sidebar-notes" id="notes-${pageIdx}">
      <dl class="glossary">
        <dt>FNV-1a<dd>Hash em pr&eacute;-ordem sobre o DOM.
        <dt>Adoption Agency<dd>WHATWG &sect;13.2.6.4.7 para <b><i>bold-italic</b></i>.
      </dl>
      <pre class="code-sample"><code>&lt;p&gt;a&lt;p&gt;b &amp;amp; &amp;mdash; &#x1F680;</code></pre>
    </aside>`;
}

function renderFooterAndScript(pageIdx, siteName) {
  return `  <!-- Footer & script -->
  <footer id="footer-${pageIdx}" class="site-footer">
    <p>&copy; 2026 ${siteName} &mdash; 24&deg;C &nbsp;&middot;&nbsp; 10&times; mais r&aacute;pido &#x1F680;</p>
  </footer>
  <script type="text/javascript" data-page="${pageIdx + 1}">
    (function () {
      var a = ${10 + pageIdx}, b = ${25 + pageIdx * 2}, c = ${40 + pageIdx * 3}, d = ${15 + pageIdx};
      var rows = [${pageIdx + 1}, ${pageIdx + 2}, ${pageIdx + 3}];
      var sum = 0;
      if (a < b && c > d) {
        for (var i = 0; i < rows.length; i++) {
          if (rows[i] <= c && rows[i] >= 1) { sum += rows[i]; }
        }
      }
      var marker = "<!-- <script></script> --> <span>" + sum + "</span>";
      if (marker.length > 0 && a < c) { window.__benchPage${pageIdx} = sum; }
    })();
  </script>
</body>
</html>`;
}

function buildPage(pageIdx) {
  const seed = (0x4568_746d ^ Math.imul(pageIdx + 1, 0x9e37_79b1)) >>> 0;
  const rng = makeRng(seed);
  const archetype = pageIdx % 5;

  const configs = [
    {
      site: "Nerd Engineering Docs",
      slug: "articles",
      lang: "pt-BR",
      title: `Arquitetura HTML5 &amp; Arena DOM #${pageIdx + 1} &mdash; Nerd Docs`,
      desc: `Guia de parsing HTML5, entidades &amp; performance (edi&ccedil;&atilde;o ${pageIdx + 1}).`,
      canonical: `https://docs.example.org/html5/page-${pageIdx + 1}`,
      articles: 2,
      tableRows: 5,
      includeCatalog: false,
    },
    {
      site: "Nerd Ofertas Vitrine",
      slug: "catalog",
      lang: "pt-BR",
      title: `Comparativo Hardware &amp; Ofertas #${pageIdx + 1} &mdash; Nerd Ofertas`,
      desc: `Melhores pre&ccedil;os em NVMe, monitores 4K &amp; perif&eacute;ricos #${pageIdx + 1}.`,
      canonical: `https://ofertas.example.org/catalogo/lote-${pageIdx + 1}`,
      articles: 1,
      tableRows: 4,
      includeCatalog: true,
    },
    {
      site: "CorpPane Telemetria",
      slug: "telemetry",
      lang: "pt-BR",
      title: `Relat&oacute;rio de Lat&ecirc;ncia p50/p99 #${pageIdx + 1} &mdash; Telemetria`,
      desc: `Auditoria di&aacute;ria de servi&ccedil;os &amp; bancos D1/Postgres #${pageIdx + 1}.`,
      canonical: `https://painel.example.org/telemetria/relatorio-${pageIdx + 1}`,
      articles: 1,
      tableRows: 7,
      includeCatalog: false,
    },
    {
      site: "Tech Radar Brasil",
      slug: "home",
      lang: "pt-BR",
      title: `Edi&ccedil;&atilde;o Compiladores &amp; Web #${pageIdx + 1} &mdash; Tech Radar`,
      desc: `Not&iacute;cias de engenharia, WebAssembly &amp; WHATWG #${pageIdx + 1}.`,
      canonical: `https://radar.example.org/edicao/${pageIdx + 1}`,
      articles: 2,
      tableRows: 4,
      includeCatalog: false,
    },
    {
      site: "API Hub Reference",
      slug: "api",
      lang: "en",
      title: `HTML5 Parser API &amp; Changelog v2.${pageIdx} &mdash; Reference`,
      desc: `Endpoint specs, DOM tree-builder guarantees &amp; release v2.${pageIdx}.`,
      canonical: `https://api.example.org/reference/v2-${pageIdx}`,
      articles: 1,
      tableRows: 5,
      includeCatalog: true,
    },
  ];

  const cfg = configs[archetype];
  const parts = [];
  parts.push(renderHead(pageIdx, cfg.title, cfg.desc, cfg.canonical, cfg.lang));
  parts.push(renderHeaderNav(pageIdx, cfg.site, cfg.slug));
  parts.push(`  <main id="main-${pageIdx}" class="content-shell" role="main">`);
  parts.push(
    `    <section class="hero"><h1>${cfg.title}</h1><p class="lead">Documento realista #${pageIdx + 1} com <b><i>bold-italic</b></i>, entidades (&amp;, &lt;, &gt;, &quot;, &copy;, &mdash;, &nbsp;, &#x1F680;) e fechamento impl&iacute;cito.<p>Segundo par&aacute;grafo impl&iacute;cito para validar a m&aacute;quina de estados WHATWG.</section>`
  );
  for (let a = 0; a < cfg.articles; a++) {
    parts.push(renderArticleCard(pageIdx, a, rng));
  }
  if (cfg.includeCatalog) {
    parts.push(renderCatalogSection(pageIdx, rng));
  }
  parts.push(renderMetricsTable(pageIdx, cfg.tableRows, rng));
  parts.push(renderFormSection(pageIdx));
  parts.push(renderGlossaryAndCode(pageIdx));
  parts.push(`  </main>`);
  parts.push(renderFooterAndScript(pageIdx, cfg.site));

  const html = parts.join("\n");
  if (html.includes("\0")) {
    throw new Error(`page ${pageIdx} contains embedded NUL byte`);
  }
  if (html.toLowerCase().includes("<template")) {
    throw new Error(`page ${pageIdx} must not use <template>`);
  }
  return html;
}

const PAGE_COUNT = 15;
const pages = [];
for (let i = 0; i < PAGE_COUNT; i++) {
  pages.push(buildPage(i));
}

const payload = Buffer.from(pages.join("\0"), "utf8");
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, payload);
console.log(
  `wrote ${outPath}: ${payload.length} bytes (${pages.length} HTML5 documents, avg ${Math.round(payload.length / pages.length)} B/doc)`
);
