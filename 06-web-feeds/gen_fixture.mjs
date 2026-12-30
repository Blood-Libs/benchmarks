#!/usr/bin/env node
// Deterministic fixture generator for 06-web-feeds benchmark.
// Produces 5 NUL-separated (\x00) blocks:
//   [0] RSS 2.0 feed with 100 items
//   [1] Atom 1.0 feed with 100 entries
//   [2] JSON Feed 1.1 with 80 items
//   [3] Complex robots.txt with 200 Allow/Disallow/wildcard rules across 3 user-agents
//   [4] 300 absolute URLs (1 per line, LF-terminated)
// Zero Math.random(), zero wall-clock timestamps.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

const CATEGORIES = [
  'engineering',
  'systems',
  'compilers',
  'databases',
  'security',
  'networking',
  'webassembly',
  'performance',
];

const AUTHORS = [
  { name: 'Alice Ferreira', email: 'alice@example.org' },
  { name: 'Bruno Cardoso', email: 'bruno@example.org' },
  { name: 'Carla Nogueira', email: 'carla@example.org' },
  { name: 'Daniel Ribeiro', email: 'daniel@example.org' },
  { name: 'Eduarda Lima', email: 'eduarda@example.org' },
  { name: 'Felipe Rocha', email: 'felipe@example.org' },
];

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function buildRss2(rng) {
  const items = [];
  for (let i = 0; i < 100; i++) {
    const cat1 = CATEGORIES[i % CATEGORIES.length];
    const cat2 = CATEGORIES[(i * 3 + 1) % CATEGORIES.length];
    const author = AUTHORS[i % AUTHORS.length];
    const dow = DAYS[i % 7];
    const day = String(1 + (i % 28)).padStart(2, '0');
    const mon = MONTHS[i % 12];
    const hh = String(6 + (i % 16)).padStart(2, '0');
    const mm = String((i * 11) % 60).padStart(2, '0');
    const ss = String((i * 17) % 60).padStart(2, '0');
    const id = `rss-2026-${String(i + 1).padStart(4, '0')}`;
    const score = 100 + (rng() % 900);
    items.push(
      `    <item>\n` +
      `      <title>RSS Engineering Dispatch #${String(i + 1).padStart(3, '0')}: ${cat1} and ${cat2} benchmark ${score}</title>\n` +
      `      <link>https://feeds.example.org/rss/${cat1}/post-${String(i + 1).padStart(4, '0')}</link>\n` +
      `      <guid isPermaLink="false">${id}</guid>\n` +
      `      <pubDate>${dow}, ${day} ${mon} 2026 ${hh}:${mm}:${ss} +0000</pubDate>\n` +
      `      <dc:creator>${author.name}</dc:creator>\n` +
      `      <category>${cat1}</category>\n` +
      `      <category>${cat2}</category>\n` +
      `      <description>Detailed technical analysis of ${cat1} throughput, memory residency, and tail latency in batch ${i + 1}.</description>\n` +
      `      <content:encoded><![CDATA[<p>Article #${i + 1} covering <strong>${cat1}</strong> and ${cat2} with measured score ${score}.</p><p>Reproducible benchmarks across native x86_64 and WebAssembly targets.</p>]]></content:encoded>\n` +
      `      <enclosure url="https://cdn.example.org/audio/ep-${String(i + 1).padStart(4, '0')}.mp3" length="${1048576 + i * 4096}" type="audio/mpeg" />\n` +
      `    </item>`
    );
  }
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">\n` +
    `  <channel>\n` +
    `    <title>Example Systems Engineering RSS 2.0 Feed</title>\n` +
    `    <link>https://feeds.example.org/rss</link>\n` +
    `    <description>Curated technical dispatches covering compilers, storage engines, and WebAssembly.</description>\n` +
    `    <language>en-us</language>\n` +
    `    <lastBuildDate>Mon, 15 Jun 2026 18:00:00 +0000</lastBuildDate>\n` +
    `    <ttl>30</ttl>\n` +
    items.join('\n') +
    `\n  </channel>\n</rss>\n`
  );
}

function buildAtom1(rng) {
  const entries = [];
  for (let i = 0; i < 100; i++) {
    const cat = CATEGORIES[(i * 5 + 2) % CATEGORIES.length];
    const author = AUTHORS[(i + 2) % AUTHORS.length];
    const mon = String(1 + (i % 12)).padStart(2, '0');
    const day = String(1 + (i % 28)).padStart(2, '0');
    const hh = String(i % 24).padStart(2, '0');
    const mm = String((i * 13) % 60).padStart(2, '0');
    const ts = `2026-${mon}-${day}T${hh}:${mm}:00Z`;
    const rev = 10 + (rng() % 90);
    const extraLinks = [];
    if (i % 2 === 0) {
      extraLinks.push(
        `    <link rel="related" type="text/html" href="https://feeds.example.org/docs/${cat}/spec-${i + 1}" />`
      );
    }
    if (i % 3 === 0) {
      extraLinks.push(
        `    <link rel="enclosure" type="application/pdf" length="${65536 + i * 512}" href="https://cdn.example.org/papers/paper-${String(i + 1).padStart(4, '0')}.pdf" />`
      );
    }
    entries.push(
      `  <entry>\n` +
      `    <id>urn:example:atom:2026:entry-${String(i + 1).padStart(4, '0')}</id>\n` +
      `    <title type="text">Atom Release Note #${String(i + 1).padStart(3, '0')}: ${cat} r${rev}</title>\n` +
      `    <updated>${ts}</updated>\n` +
      `    <published>${ts}</published>\n` +
      `    <link rel="alternate" type="text/html" href="https://feeds.example.org/atom/${cat}/entry-${String(i + 1).padStart(4, '0')}" />\n` +
      (extraLinks.length ? extraLinks.join('\n') + '\n' : '') +
      `    <author><name>${author.name}</name><email>${author.email}</email></author>\n` +
      `    <category term="${cat}" label="${cat.toUpperCase()}" />\n` +
      `    <summary type="text">Summary of ${cat} revision r${rev} covering parser stability and deterministic execution.</summary>\n` +
      `    <content type="html">&lt;p&gt;Full notes for &lt;code&gt;${cat}&lt;/code&gt; build r${rev} (entry ${i + 1}).&lt;/p&gt;</content>\n` +
      `  </entry>`
    );
  }
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="en">\n` +
    `  <id>urn:example:atom:2026:main-feed</id>\n` +
    `  <title type="text">Example Platform Atom 1.0 Stream</title>\n` +
    `  <subtitle type="text">Release notes and architecture RFCs</subtitle>\n` +
    `  <updated>2026-06-15T18:30:00Z</updated>\n` +
    `  <link rel="self" type="application/atom+xml" href="https://feeds.example.org/atom.xml" />\n` +
    `  <link rel="alternate" type="text/html" href="https://feeds.example.org/" />\n` +
    entries.join('\n') +
    `\n</feed>\n`
  );
}

function buildJsonFeed(rng) {
  const items = [];
  for (let i = 0; i < 80; i++) {
    const cat = CATEGORIES[(i * 7 + 3) % CATEGORIES.length];
    const author = AUTHORS[(i + 4) % AUTHORS.length];
    const mon = String(1 + (i % 12)).padStart(2, '0');
    const day = String(1 + (i % 28)).padStart(2, '0');
    const hh = String((i * 3) % 24).padStart(2, '0');
    const mm = String((i * 19) % 60).padStart(2, '0');
    const item = {
      id: `jf-2026-${String(i + 1).padStart(4, '0')}`,
      url: `https://feeds.example.org/json/${cat}/item-${String(i + 1).padStart(4, '0')}`,
      title: `JSON Feed Digest #${String(i + 1).padStart(3, '0')} (${cat}, metric ${200 + (rng() % 800)})`,
      content_html: `<article><p>JSON Feed item ${i + 1} analyzing <b>${cat}</b> workloads and runtime overhead.</p></article>`,
      summary: `Concise overview of ${cat} item #${i + 1}.`,
      date_published: `2026-${mon}-${day}T${hh}:${mm}:00Z`,
      date_modified: `2026-${mon}-${day}T${hh}:${mm}:30Z`,
      authors: [{ name: author.name, url: `https://feeds.example.org/authors/${i % AUTHORS.length}` }],
      tags: [cat, 'benchmark', `cohort-${i % 5}`],
    };
    if (i % 2 === 0) {
      item.external_url = `https://specs.example.org/${cat}/rfc-${100 + i}`;
    }
    if (i % 3 === 0) {
      item.attachments = [
        {
          url: `https://cdn.example.org/datasets/ds-${String(i + 1).padStart(4, '0')}.json`,
          mime_type: 'application/json',
          title: `Dataset #${i + 1}`,
          size_in_bytes: 4096 + i * 256,
        },
      ];
    }
    items.push(item);
  }
  const doc = {
    version: 'https://jsonfeed.org/version/1.1',
    title: 'Example JSON Feed 1.1 Stream',
    home_page_url: 'https://feeds.example.org/',
    feed_url: 'https://feeds.example.org/feed.json',
    description: 'Structured JSON Feed 1.1 stream for parser benchmarking.',
    language: 'en-US',
    authors: [{ name: 'Editorial Team', url: 'https://feeds.example.org/team' }],
    items,
  };
  return JSON.stringify(doc, null, 2) + '\n';
}

function buildRobotsAndUrls(rng) {
  // 200 Allow/Disallow rules across 3 exact User-agent groups:
  //   - Googlebot (70 rules)
  //   - Bingbot   (65 rules)
  //   - *         (65 rules; queried via "ArchiveBot")
  const sections = [
    'admin', 'api', 'app', 'archive', 'assets', 'auth', 'billing', 'blog',
    'cache', 'cart', 'catalog', 'checkout', 'cms', 'comments', 'console', 'data',
    'docs', 'downloads', 'events', 'export', 'feeds', 'files', 'forum', 'graphql',
    'health', 'help', 'images', 'import', 'internal', 'jobs', 'legal', 'login',
    'media', 'metrics', 'news', 'orders', 'partners', 'payments', 'portal', 'preview',
    'pricing', 'private', 'products', 'profile', 'public', 'reports', 'search', 'settings',
    'shop', 'static', 'stats', 'status', 'support', 'tags', 'temp', 'uploads',
    'users', 'v1', 'v2', 'webhooks',
  ];

  const lines = [
    '# Complex RFC 9309 robots.txt fixture (200 Allow/Disallow rules)',
    'Sitemap: https://www.example.org/sitemap-main.xml',
    'Sitemap: https://www.example.org/sitemap-news.xml',
    '',
    'User-agent: Googlebot',
    'Crawl-delay: 1',
  ];

  // Googlebot: 70 rules (mix of prefix, wildcard '*', and end-anchor '$')
  for (let i = 0; i < 35; i++) {
    const s = sections[i % sections.length];
    if (i % 5 === 0) {
      lines.push(`Disallow: /${s}/*/private/`);
      lines.push(`Allow: /${s}/*/private/public.html$`);
    } else if (i % 5 === 1) {
      lines.push(`Disallow: /${s}/*?session=*`);
      lines.push(`Allow: /${s}/index.html$`);
    } else if (i % 5 === 2) {
      lines.push(`Disallow: /${s}/drafts/`);
      lines.push(`Allow: /${s}/drafts/published/`);
    } else if (i % 5 === 3) {
      lines.push(`Disallow: /${s}/*.tmp$`);
      lines.push(`Allow: /${s}/release/*.json$`);
    } else {
      lines.push(`Disallow: /${s}/internal/`);
      lines.push(`Allow: /${s}/`);
    }
  }

  lines.push('');
  lines.push('User-agent: Bingbot');
  lines.push('Crawl-delay: 2');

  // Bingbot: 65 rules
  for (let i = 0; i < 32; i++) {
    const s = sections[(i + 10) % sections.length];
    if (i % 4 === 0) {
      lines.push(`Disallow: /${s}/`);
      lines.push(`Allow: /${s}/public/`);
    } else if (i % 4 === 1) {
      lines.push(`Disallow: /${s}/*?sort=*`);
      lines.push(`Allow: /${s}/overview$`);
    } else if (i % 4 === 2) {
      lines.push(`Disallow: /${s}/*/secret/`);
      lines.push(`Allow: /${s}/catalog/*.html$`);
    } else {
      lines.push(`Disallow: /${s}/export/`);
      lines.push(`Allow: /${s}/export/summary.csv$`);
    }
  }
  lines.push('Disallow: /*/debug/*.log$');

  lines.push('');
  lines.push('User-agent: *');
  lines.push('Crawl-delay: 5');

  // Wildcard '*': 65 rules
  for (let i = 0; i < 32; i++) {
    const s = sections[(i + 20) % sections.length];
    if (i % 4 === 0) {
      lines.push(`Disallow: /${s}/`);
      lines.push(`Allow: /${s}/about/`);
    } else if (i % 4 === 1) {
      lines.push(`Disallow: /${s}/*?token=*`);
      lines.push(`Allow: /${s}/docs/`);
    } else if (i % 4 === 2) {
      lines.push(`Disallow: /${s}/tmp/`);
      lines.push(`Allow: /${s}/tmp/shared.txt$`);
    } else {
      lines.push(`Disallow: /${s}/*.bak$`);
      lines.push(`Allow: /${s}/feed.xml$`);
    }
  }
  lines.push('Disallow: /private-root/');

  const robotsTxt = lines.join('\n') + '\n';

  // Generate 300 realistic URLs (clean ASCII, no #fragment)
  const urls = [];
  const patterns = [
    (s, k) => `https://www.example.org/${s}/`,
    (s, k) => `https://www.example.org/${s}/index.html`,
    (s, k) => `https://www.example.org/${s}/item-${k}/private/data`,
    (s, k) => `https://www.example.org/${s}/item-${k}/private/public.html`,
    (s, k) => `https://www.example.org/${s}/page?session=abc${k}&lang=en`,
    (s, k) => `https://www.example.org/${s}/drafts/v${k}.md`,
    (s, k) => `https://www.example.org/${s}/drafts/published/v${k}.html`,
    (s, k) => `https://www.example.org/${s}/build-${k}.tmp`,
    (s, k) => `https://www.example.org/${s}/release/manifest-${k}.json`,
    (s, k) => `https://www.example.org/${s}/internal/metrics`,
    (s, k) => `https://www.example.org/${s}/public/guide-${k}.html`,
    (s, k) => `https://www.example.org/${s}/list?sort=price&page=${k}`,
    (s, k) => `https://www.example.org/${s}/overview`,
    (s, k) => `https://www.example.org/${s}/sub-${k}/secret/key`,
    (s, k) => `https://www.example.org/${s}/catalog/item-${k}.html`,
    (s, k) => `https://www.example.org/${s}/export/full-${k}.csv`,
    (s, k) => `https://www.example.org/${s}/export/summary.csv`,
    (s, k) => `https://www.example.org/${s}/about/team`,
    (s, k) => `https://www.example.org/${s}/view?token=xyz${k}`,
    (s, k) => `https://www.example.org/${s}/docs/getting-started`,
    (s, k) => `https://www.example.org/${s}/tmp/work-${k}.dat`,
    (s, k) => `https://www.example.org/${s}/tmp/shared.txt`,
    (s, k) => `https://www.example.org/${s}/backup-${k}.bak`,
    (s, k) => `https://www.example.org/${s}/feed.xml`,
    (s, k) => `https://www.example.org/${s}/debug/trace-${k}.log`,
  ];

  for (let i = 0; i < 300; i++) {
    if (i === 299) {
      urls.push('https://www.example.org/robots.txt');
    } else if (i === 298) {
      urls.push('https://www.example.org/private-root/secret');
    } else {
      const sec = sections[(rng() + i) % sections.length];
      const pat = patterns[i % patterns.length];
      urls.push(pat(sec, i));
    }
  }

  return { robotsTxt, urlsTxt: urls.join('\n') + '\n' };
}

const rng = makeRng(0x06_46454544);
const rss = buildRss2(rng);
const atom = buildAtom1(rng);
const jsonFeed = buildJsonFeed(rng);
const { robotsTxt, urlsTxt } = buildRobotsAndUrls(rng);

const blocks = [rss, atom, jsonFeed, robotsTxt, urlsTxt];
for (let i = 0; i < blocks.length; i++) {
  if (blocks[i].includes('\x00')) {
    throw new Error(`Block ${i} unexpectedly contains NUL byte`);
  }
}

const parts = [];
for (let i = 0; i < blocks.length; i++) {
  if (i > 0) parts.push(Buffer.from([0]));
  parts.push(Buffer.from(blocks[i], 'utf8'));
}

const fixture = Buffer.concat(parts);
writeFileSync(OUT_PATH, fixture);
const sha = createHash('sha256').update(fixture).digest('hex');
console.log(
  `06-web-feeds fixture.bin: ${fixture.length} bytes (rss=${rss.length}, atom=${atom.length}, json=${jsonFeed.length}, robots=${robotsTxt.length}, urls=${urlsTxt.length}), sha256=${sha}`
);
