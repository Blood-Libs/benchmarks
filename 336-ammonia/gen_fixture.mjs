#!/usr/bin/env node
// Deterministic binary fixture generator for 336-ammonia benchmark (Blood vs Rust).
// Zero Math.random(), zero timestamps — bit-for-bit reproducible across runs.
import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, "fixture.bin");

// Deterministic SplitMix64 PRNG
let state = 0x336a_0000_2026_4281n;
const MASK64 = 0xffff_ffff_ffff_ffffn;
function nextU64() {
  state = (state + 0x9e37_79b9_7f4a_7c15n) & MASK64;
  let z = state;
  z = ((z ^ (z >> 30n)) * 0xbf58_476d_1ce4_e5b9n) & MASK64;
  z = ((z ^ (z >> 27n)) * 0x94d0_49bb_1331_11ebn) & MASK64;
  return (z ^ (z >> 31n)) & MASK64;
}
function pick(arr) {
  return arr[Number(nextU64() % BigInt(arr.length))];
}

const TOPICS = [
  "Compiler Pipelines",
  "HTML5 Sanitization",
  "Memory Safety & Arenas",
  "Zero-Copy Parsing",
  "WebAssembly Sandboxes",
  "Network Protocols",
  "Distributed Caching",
  "Deterministic Builds",
];

const XSS_PAYLOADS = [
  `<script>alert("xss-${1}")</script>`,
  `<script type="text/javascript">document.cookie="stolen=1";</script>`,
  `<style>.leak{display:none} body{background:url(javascript:alert(1))}</style>`,
  `<a href="javascript:alert(1)" title="blocked">Click</a>`,
  `<a href="JaVaScRiPt:void(0)">MixedCase</a>`,
  `<a href="&#106;&#97;&#118;&#97;&#115;&#99;&#114;&#105;&#112;&#116;:alert(1)">DecEntity</a>`,
  `<a href="&#x6a;ava&#x09;script&colon;alert(1)">HexEntity</a>`,
  `<a href="vbscript:msgbox(1)">VBScript</a>`,
  `<a href="data:text/html,<script>alert(1)</script>">DataUrl</a>`,
  `<img src="https://cdn.example.com/pic.png" alt="Diagram" onerror="alert(1)" onload="steal()">`,
  `<img src="javascript:alert(1)" alt="BlockedImg">`,
  `<a href="https://safe.example.com/ok" href="javascript:evil()">DupSafe</a>`,
  `<a href="javascript:evil()" href="https://safe.example.com/ok">DupBad</a>`,
  `<!-- hidden comment <script>evil()</script> -->`,
  `<blockquote cite="javascript:alert(1)">Quoted text</blockquote>`,
  `<iframe src="https://evil.example.com/embed">fallback</iframe>`,
];

const SAFE_LINKS = [
  `https://example.com/docs/v4/guide?lang=en&mode=strict#intro`,
  `http://archive.example.org:8080/releases/4.2.8`,
  `mailto:security@example.com`,
  `tel:+15550199`,
  `/articles/sanitization-notes?page=2&sort=asc#summary`,
  `#footnotes`,
];

function makeDefaultDoc(i) {
  const topic = TOPICS[i % TOPICS.length];
  const x1 = XSS_PAYLOADS[i % XSS_PAYLOADS.length];
  const x2 = XSS_PAYLOADS[(i * 3 + 5) % XSS_PAYLOADS.length];
  const x3 = pick(XSS_PAYLOADS);
  const link1 = SAFE_LINKS[i % SAFE_LINKS.length];
  const link2 = SAFE_LINKS[(i + 2) % SAFE_LINKS.length];
  return [
    `<article lang="en">`,
    `<header><h1>${topic} &mdash; Issue #${i + 1}</h1>`,
    `<p>Published by <strong>Engineering&nbsp;Team</strong> &copy; 2026.</p></header>`,
    `<p onclick="evil()" title="Intro &quot;${i}&quot; &amp; &nbsp;note">`,
    `Reviewing <em>allowlist</em> parsing where <code>1 &lt; 2 &amp; 3 &gt; 2</code> holds. `,
    `See <a href="${link1}" title="Primary Reference" rel="nofollow">documentation</a> `,
    `and <a href="${link2}" hreflang="en">mirror</a>.</p>`,
    x1,
    `<blockquote cite="https://example.com/spec/html5"><p>Always decode entities before scheme checks.</p></blockquote>`,
    `<ul><li>Tokenize attributes with <b>first-wins</b> deduplication</li>`,
    `<li>Drop <del cite="javascript:bad" datetime="2026-01-01">legacy</del> <ins datetime="2026-06-01">verified</ins> paths</li>`,
    `<li>Strip comments and raw <kbd>script</kbd> blocks<br>cleanly</li></ul>`,
    x2,
    `<table><thead><tr><th scope="col">Metric</th><th scope="col">Value</th></tr></thead>`,
    `<tbody><tr><td>Throughput</td><td align="right">${100 + i * 7} MB/s</td></tr>`,
    `<tr><td colspan="2">Validated &hellip; ok</td></tr></tbody></table>`,
    `<table><tr><td>Implicit</td><td>Tbody ${i}</td></tr></table>`,
    `<figure><img src="https://cdn.example.com/chart-${i}.png" alt="Chart ${i}" width="640" height="360" onmouseover="bad()">`,
    `<figcaption>Figure ${i + 1}: Deterministic output</figcaption></figure>`,
    `<details><summary>Details</summary><pre>\nfn sample_${i}() { let x = 1; }\n</pre></details>`,
    x3,
    `<hr><p>End of note ${i + 1}.<wbr></p>`,
    `</article>`,
  ].join("");
}

function makeCustomDoc(i) {
  const x = XSS_PAYLOADS[(i * 5 + 1) % XSS_PAYLOADS.length];
  return [
    `<div class="card evil-shadow callout" onclick="x()">`,
    `<span class="badge untrusted highlight" title="Item ${i}">Status #${i + 1}</span>`,
    `<span class="completely-disallowed">Muted</span>`,
    `<p>Compare <a href="/relative/local-${i}" title="Local">local link</a>, `,
    `<a href="../parent/doc.html">parent</a>, `,
    `<a href="//cdn.example.com/proto-rel">proto-rel</a>, and `,
    `<a href="https://trusted.example.com/item/${i}" title="External">external link</a>.</p>`,
    `<pre><code class="lang-rust lang-blood injected-cls">let v = ${i * 13};</code></pre>`,
    `<img src="/images/local-${i}.png" alt="LocalImg">`,
    `<img src="https://cdn.example.com/ok-${i}.png" alt="RemoteImg" onerror="boom()">`,
    x,
    `<div class="note-only"><p>Trailing summary &amp; verification ${i}.</p></div>`,
    `</div>`,
  ].join("");
}

function makePlainSnippet(i) {
  const topic = TOPICS[i % TOPICS.length];
  return (
    `Plain text entry #${i + 1} covering ${topic}: ` +
    `no angle brackets, no ampersands, no carriage returns, no NULs, and no NBSPs. ` +
    `Includes multi-byte UTF-8 such as Copyright © 2026 — Café naïve 日本語 — ` +
    `and repeated prose so SIMD u8x32 byte scanners traverse multiple 32-byte vectors cleanly (${1000 + i * 37}).`
  );
}

function makeCleanTextSample(i) {
  const templates = [
    `Hello <world> & "friends" / 'ok' = ${i} \`tick\`\tline1\nline2\r\f end`,
    `Vec::<u8>::new() with path /usr/local/bin?a=1&b=${i}`,
    `<!-- comment #${i} --> <script>alert('${i}')</script>`,
    `1 < 2 && 3 > 2 — plain comparison #${i} with café UTF-8`,
    `<!DOCTYPE html> title="Quote ${i}" &amp; 'single'`,
    `No tags here: key_${i} = value / ratio 'x' "y"`,
    `<b>bold ${i}</b> and <a href="javascript:alert(${i})">link</a>`,
    `Attribute break test: " onmouseover="alert(${i})" ' / \` = \t\n`,
  ];
  return templates[i % templates.length] + ` [sample-${i}]`;
}

const defaultDocs = Array.from({ length: 48 }, (_, i) => makeDefaultDoc(i));
const customDocs = Array.from({ length: 24 }, (_, i) => makeCustomDoc(i));
const plainDocs = Array.from({ length: 48 }, (_, i) => makePlainSnippet(i));
const textDocs = Array.from({ length: 32 }, (_, i) => makeCleanTextSample(i));

const parts = [];
const hdr = Buffer.alloc(20);
hdr.write("AMM1", 0, 4, "ascii");
hdr.writeUInt32LE(defaultDocs.length, 4);
hdr.writeUInt32LE(customDocs.length, 8);
hdr.writeUInt32LE(plainDocs.length, 12);
hdr.writeUInt32LE(textDocs.length, 16);
parts.push(hdr);

for (const list of [defaultDocs, customDocs, plainDocs, textDocs]) {
  for (const s of list) {
    const b = Buffer.from(s, "utf8");
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32LE(b.length, 0);
    parts.push(lenBuf, b);
  }
}

const finalBuf = Buffer.concat(parts);
writeFileSync(OUT_PATH, finalBuf);
const sha = createHash("sha256").update(finalBuf).digest("hex");
console.log(
  `Wrote ${OUT_PATH} (${finalBuf.length} bytes) default=${defaultDocs.length} custom=${customDocs.length} plain=${plainDocs.length} text=${textDocs.length} sha256=${sha}`
);
