#!/usr/bin/env node
// Deterministic FictionBook 2.0 (.fb2) benchmark fixture generator & independent FNV-1a 64-bit oracle.
// Produces a u32 LE length-prefixed bundle of 8 realistic, complete FictionBook 2.0 e-books
// (~270 KiB total) targeting 100% bit-exact parity across Blood `fb2_ebook`, Rust `fb2 0.4.4`
// (`quick-xml 0.30`), and this independent JavaScript oracle.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// ---------------------------------------------------------------------------
// Deterministic PRNG (Mulberry32) — zero Math.random(), zero wall-clock time
// ---------------------------------------------------------------------------
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit Oracle Helpers (exact match with Blood & Rust kernels)
// ---------------------------------------------------------------------------
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ BigInt.asUintN(64, BigInt(v))) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  let acc = h;
  for (let i = 0; i < buf.length; i++) {
    acc = ((acc ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return acc;
}

function foldStr(h, s) {
  const buf = Buffer.from(s, "utf8");
  return foldBytes(mix(h, BigInt(buf.length)), buf);
}

function foldOptStr(h, opt) {
  if (opt === null || opt === undefined) {
    return mix(h, 0n);
  }
  return foldStr(mix(h, 1n), opt);
}

function foldOptI32(h, opt) {
  if (opt === null || opt === undefined) {
    return mix(h, 0n);
  }
  const u32 = BigInt(opt >>> 0);
  return mix(mix(h, 1n), u32);
}

function f64ToBits(v) {
  const ab = new ArrayBuffer(8);
  const dv = new DataView(ab);
  dv.setFloat64(0, v, true);
  return dv.getBigUint64(0, true);
}

function foldDate(h, d) {
  if (!d) return mix(h, 0n);
  let acc = mix(h, 1n);
  let code = 0n;
  if (d.iso) {
    const [y, m, day] = d.iso.split("-").map((x) => parseInt(x, 10));
    code = BigInt(y * 10000 + m * 100 + day);
  }
  acc = mix(acc, code);
  return foldOptStr(acc, d.display ?? null);
}

function foldAuthor(h, tag, a) {
  let acc = mix(h, tag);
  const isVerbose = Boolean(a.first || a.middle || a.last);
  acc = mix(acc, isVerbose ? 1n : 0n);
  if (isVerbose) {
    acc = foldOptStr(acc, a.first ?? "");
    acc = foldOptStr(acc, a.middle ?? null);
    acc = foldOptStr(acc, a.last ?? "");
  } else {
    acc = mix(acc, 0n);
    acc = mix(acc, 0n);
    acc = mix(acc, 0n);
  }
  acc = foldOptStr(acc, a.nick ?? null);
  const emails = a.emails ?? [];
  acc = mix(acc, BigInt(emails.length));
  for (const em of emails) {
    acc = foldStr(acc, em);
  }
  acc = foldOptStr(acc, a.id ?? null);
  return acc;
}

function foldSequenceTree(h, tag, seq, depth) {
  let acc = mix(mix(h, tag), BigInt(depth));
  acc = foldOptStr(acc, seq.name ?? null);
  acc = foldOptI32(acc, seq.number ?? null);
  for (const child of seq.children ?? []) {
    acc = foldSequenceTree(acc, tag, child, depth + 1);
  }
  return acc;
}

// ---------------------------------------------------------------------------
// Verify fb2 0.4.4 `quick-xml` trim + `fix_whitespaces` invariance!
// ---------------------------------------------------------------------------
function shouldPrependWs(s) {
  if (!s) return false;
  const first = s[0];
  if (s.trimStart() !== s) return false;
  return !":;.,?!) ]}".replace(" ", "").includes(first);
}

function shouldAppendWs(s) {
  if (!s) return false;
  const last = s[s.length - 1];
  if (s.trimEnd() !== s) return false;
  return !"([{".includes(last);
}

function verifyFb2WhitespaceParity(elems) {
  // Simulate quick-xml 0.30 trimming + fb2 0.4.4 fix_whitespaces on flat inline runs
  const trimmed = [];
  for (const el of elems) {
    if (el.kind === "text") {
      const t = el.text.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");
      if (t.length > 0) trimmed.push({ kind: "text", text: t });
    } else if (el.kind === "image") {
      trimmed.push({ ...el });
    } else {
      const inner = el.text.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");
      trimmed.push({ ...el, text: inner });
    }
  }
  if (trimmed.length !== elems.length) {
    throw new Error(`fb2 whitespace check failed: element count mismatch (${trimmed.length} vs ${elems.length})`);
  }
  const decisions = [];
  for (let i = 0; i + 1 < trimmed.length; i++) {
    const a = trimmed[i].kind;
    const b = trimmed[i + 1].kind;
    if (b === "sub" || b === "sup" || a === "image" || b === "image") decisions.push(0);
    else if (a === "sub" || a === "sup") decisions.push(2);
    else if (b === "link") decisions.push(1);
    else if (a === "link") decisions.push(2);
    else if (b === "strike") decisions.push(1);
    else if (a === "strike") decisions.push(2);
    else if (b === "code") decisions.push(1);
    else if (a === "code") decisions.push(2);
    else if (b === "strong") decisions.push(1);
    else if (a === "strong") decisions.push(2);
    else if (b === "em") decisions.push(1);
    else if (a === "em") decisions.push(2);
    else if (a === "text" && b === "text") decisions.push(1);
    else decisions.push(1);
  }
  for (let i = 0; i < decisions.length; i++) {
    const d = decisions[i];
    if (d === 1) {
      if (trimmed[i].kind === "text" && shouldAppendWs(trimmed[i].text)) {
        trimmed[i].text += " ";
      } else if (trimmed[i].kind !== "text" && trimmed[i].kind !== "image" && shouldAppendWs(trimmed[i].text)) {
        trimmed[i].text += " ";
      }
    } else if (d === 2) {
      if (trimmed[i + 1].kind === "text" && shouldPrependWs(trimmed[i + 1].text)) {
        trimmed[i + 1].text = " " + trimmed[i + 1].text;
      } else if (trimmed[i + 1].kind !== "text" && trimmed[i + 1].kind !== "image" && shouldPrependWs(trimmed[i + 1].text)) {
        trimmed[i + 1].text = " " + trimmed[i + 1].text;
      }
    }
  }
  for (let i = 0; i < elems.length; i++) {
    if (elems[i].kind !== "image" && trimmed[i].text !== elems[i].text) {
      throw new Error(
        `fb2 fix_whitespaces mismatch at idx ${i} (${elems[i].kind}): raw=${JSON.stringify(elems[i].text)} vs fb2=${JSON.stringify(trimmed[i].text)}`
      );
    }
  }
}

function foldInlineList(h, elems) {
  verifyFb2WhitespaceParity(elems);
  let acc = h;
  for (const el of elems) {
    if (el.kind === "text") {
      acc = foldStr(mix(acc, 0x0701n), el.text);
    } else if (el.kind === "strong") {
      acc = mix(acc, 0x0702n);
      acc = foldStr(mix(acc, 0x0701n), el.text);
      acc = mix(acc, 0x07f2n);
    } else if (el.kind === "em") {
      acc = mix(acc, 0x0703n);
      acc = foldStr(mix(acc, 0x0701n), el.text);
      acc = mix(acc, 0x07f3n);
    } else if (el.kind === "link") {
      acc = mix(acc, 0x0704n);
      acc = foldOptStr(acc, el.href ?? null);
      acc = foldOptStr(acc, el.linkType ?? null);
      acc = foldStr(mix(acc, 0x0701n), el.text);
      acc = mix(acc, 0x07f4n);
    } else if (el.kind === "strike") {
      acc = mix(acc, 0x0705n);
      acc = foldStr(mix(acc, 0x0701n), el.text);
      acc = mix(acc, 0x07f5n);
    } else if (el.kind === "code") {
      acc = mix(acc, 0x0706n);
      acc = foldStr(mix(acc, 0x0701n), el.text);
      acc = mix(acc, 0x07f6n);
    } else if (el.kind === "image") {
      acc = mix(acc, 0x0709n);
      acc = foldOptStr(acc, el.href ?? null);
      acc = foldOptStr(acc, el.alt ?? null);
    }
  }
  return acc;
}

function foldParagraph(h, tag, p) {
  let acc = mix(h, tag);
  if (tag === 0x0641n) {
    acc = foldOptStr(acc, p.id ?? null);
  }
  acc = foldInlineList(acc, p.elems);
  return mix(acc, 0x07ffn);
}

function foldTitle(h, title) {
  if (!title) return h;
  let acc = mix(h, 0x0610n);
  for (const item of title) {
    if (item.kind === "p") {
      acc = foldParagraph(acc, 0x0641n, item);
    } else {
      acc = mix(acc, 0x064dn);
    }
  }
  return mix(acc, 0x061fn);
}

function foldEpigraph(h, ep) {
  let acc = mix(h, 0x0620n);
  for (const item of ep.elems) {
    if (item.kind === "p") acc = foldParagraph(acc, 0x0641n, item);
    else if (item.kind === "empty") acc = mix(acc, 0x064dn);
  }
  for (const ta of ep.authors ?? []) {
    acc = foldParagraph(acc, 0x0645n, ta);
  }
  return mix(acc, 0x062fn);
}

function foldPoem(h, poem) {
  let acc = mix(h, 0x0642n);
  acc = foldTitle(acc, poem.title);
  for (const st of poem.stanzas) {
    acc = mix(acc, 0x0643n);
    if (st.subtitle) {
      acc = foldParagraph(acc, 0x0646n, st.subtitle);
    }
    for (const v of st.lines) {
      acc = foldParagraph(acc, 0x0644n, v);
    }
    acc = mix(acc, 0x0653n);
  }
  for (const ta of poem.authors ?? []) {
    acc = foldParagraph(acc, 0x0645n, ta);
  }
  if (poem.date) {
    acc = foldDate(mix(acc, 0x064en), poem.date);
  }
  return mix(acc, 0x0652n);
}

function foldCite(h, cite) {
  let acc = mix(h, 0x0647n);
  for (const item of cite.elems) {
    if (item.kind === "p") acc = foldParagraph(acc, 0x0641n, item);
    else if (item.kind === "subtitle") acc = foldParagraph(acc, 0x0646n, item);
    else if (item.kind === "empty") acc = mix(acc, 0x064dn);
  }
  for (const ta of cite.authors ?? []) {
    acc = foldParagraph(acc, 0x0645n, ta);
  }
  return mix(acc, 0x0657n);
}

function foldTable(h, tbl) {
  let acc = mix(h, 0x0649n);
  for (const row of tbl.rows) {
    acc = mix(acc, 0x064an);
    for (const cell of row.cells) {
      acc = mix(mix(acc, 0x064bn), cell.header ? 1n : 0n);
      acc = foldInlineList(acc, cell.elems);
      acc = mix(acc, 0x07ffn);
    }
    acc = mix(acc, 0x065an);
  }
  return mix(acc, 0x0659n);
}

function foldSection(h, sec, depth) {
  let acc = mix(mix(h, 0x0630n), BigInt(depth));
  acc = foldOptStr(acc, sec.id ?? null);
  acc = foldTitle(acc, sec.title);
  for (const ep of sec.epigraphs ?? []) {
    acc = foldEpigraph(acc, ep);
  }
  for (const part of sec.content ?? []) {
    if (part.kind === "p") acc = foldParagraph(acc, 0x0641n, part);
    else if (part.kind === "poem") acc = foldPoem(acc, part);
    else if (part.kind === "subtitle") acc = foldParagraph(acc, 0x0646n, part);
    else if (part.kind === "cite") acc = foldCite(acc, part);
    else if (part.kind === "table") acc = foldTable(acc, part);
    else if (part.kind === "image") {
      acc = mix(acc, 0x064cn);
      acc = foldOptStr(acc, part.href ?? null);
      acc = foldOptStr(acc, part.alt ?? null);
    } else if (part.kind === "empty") {
      acc = mix(acc, 0x064dn);
    }
  }
  for (const sub of sec.sections ?? []) {
    acc = foldSection(acc, sub, depth + 1);
  }
  return mix(mix(acc, 0x063fn), BigInt(depth));
}

function foldBookOracle(h, book, rawBytesLen) {
  let acc = mix(mix(h, 0xfb20n), BigInt(rawBytesLen));

  // 1. Stylesheets
  for (const ss of book.stylesheets) {
    acc = mix(acc, 0x0101n);
    acc = foldStr(acc, ss.type);
    acc = foldStr(acc, ss.content);
  }
  acc = mix(mix(acc, 0x01ffn), BigInt(book.stylesheets.length));

  // 2. TitleInfo (streamed lists/blocks first, then scalars at 0x02FF)
  const ti = book.titleInfo;
  for (const g of ti.genres) {
    acc = mix(acc, 0x0201n);
    acc = mix(acc, BigInt(g.match >>> 0));
    acc = foldStr(acc, g.value);
  }
  for (const a of ti.authors) {
    acc = foldAuthor(acc, 0x0202n, a);
  }
  if (ti.annotation) {
    acc = mix(acc, 0x0204n);
    for (const p of ti.annotation) {
      acc = foldParagraph(acc, 0x0641n, p);
    }
    acc = mix(acc, 0x0214n);
  }
  for (const cimg of ti.covers) {
    acc = mix(acc, 0x0207n);
    acc = foldOptStr(acc, cimg.href ?? null);
  }
  for (const tr of ti.translators) {
    acc = foldAuthor(acc, 0x020an, tr);
  }
  for (const seq of ti.sequences) {
    acc = foldSequenceTree(acc, 0x020bn, seq, 0);
  }
  acc = mix(acc, 0x02ffn);
  acc = foldStr(acc, ti.bookTitle);
  acc = foldOptStr(acc, ti.keywords ?? null);
  acc = foldDate(acc, ti.date ?? null);
  acc = foldStr(acc, ti.lang);
  acc = foldOptStr(acc, ti.srcLang ?? null);

  // 3. DocumentInfo
  const di = book.docInfo;
  if (di) {
    acc = mix(acc, 0x0301n);
    for (const a of di.authors) {
      acc = foldAuthor(acc, 0x0302n, a);
    }
    for (const u of di.srcUrls) {
      acc = foldStr(mix(acc, 0x0303n), u);
    }
    for (const pub of di.publishers) {
      acc = foldAuthor(acc, 0x0304n, pub);
    }
    acc = mix(acc, 0x03ffn);
    acc = foldOptStr(acc, di.programUsed ?? null);
    acc = foldDate(acc, di.date ?? null);
    acc = foldOptStr(acc, di.id ?? null);
    if (di.version !== null && di.version !== undefined) {
      acc = mix(mix(acc, 1n), f64ToBits(di.version));
    } else {
      acc = mix(acc, 0n);
    }
  } else {
    acc = mix(acc, 0x0300n);
  }

  // 4. PublishInfo
  const pi = book.pubInfo;
  if (pi) {
    acc = mix(acc, 0x0401n);
    for (const seq of pi.sequences ?? []) {
      acc = foldSequenceTree(acc, 0x0402n, seq, 0);
    }
    acc = mix(acc, 0x04ffn);
    acc = foldOptStr(acc, pi.bookName ?? null);
    acc = foldOptStr(acc, pi.publisher ?? null);
    acc = foldOptStr(acc, pi.city ?? null);
    acc = foldOptI32(acc, pi.year ?? null);
    acc = foldOptStr(acc, pi.isbn ?? null);
  } else {
    acc = mix(acc, 0x0400n);
  }

  // 5. CustomInfo
  for (const ci of book.customInfo) {
    acc = mix(acc, 0x0501n);
    acc = foldStr(acc, ci.infoType);
    acc = foldStr(acc, ci.content);
  }

  // 6. Bodies
  for (const body of book.bodies) {
    acc = mix(acc, 0x0601n);
    acc = foldOptStr(acc, body.name ?? null);
    acc = foldTitle(acc, body.title);
    for (const ep of body.epigraphs ?? []) {
      acc = foldEpigraph(acc, ep);
    }
    for (const sec of body.sections) {
      acc = foldSection(acc, sec, 0);
    }
    acc = mix(acc, 0x06ffn);
  }

  // 7. Binaries
  for (const bin of book.binaries) {
    acc = mix(acc, 0x0801n);
    acc = foldStr(acc, bin.id);
    acc = foldStr(acc, bin.contentType);
    acc = foldStr(acc, bin.base64);
  }
  acc = mix(mix(acc, 0x08ffn), BigInt(book.binaries.length));

  return acc;
}

// ---------------------------------------------------------------------------
// XML Serialization Helpers
// ---------------------------------------------------------------------------
function escText(s) {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function escAttr(s) {
  return escText(s).replaceAll("'", "&apos;");
}

function renderInlines(elems) {
  let out = "";
  for (const el of elems) {
    if (el.kind === "text") out += escText(el.text);
    else if (el.kind === "strong") out += `<strong>${escText(el.text)}</strong>`;
    else if (el.kind === "em") out += `<emphasis>${escText(el.text)}</emphasis>`;
    else if (el.kind === "strike") out += `<strikethrough>${escText(el.text)}</strikethrough>`;
    else if (el.kind === "code") out += `<code>${escText(el.text)}</code>`;
    else if (el.kind === "link") {
      const attrs = ` l:href="${escAttr(el.href)}"` + (el.linkType ? ` type="${escAttr(el.linkType)}"` : "");
      out += `<a${attrs}>${escText(el.text)}</a>`;
    } else if (el.kind === "image") {
      const attrs = ` l:href="${escAttr(el.href)}"` + (el.alt ? ` alt="${escAttr(el.alt)}"` : "");
      out += `<image${attrs}/>`;
    }
  }
  return out;
}

function renderParagraph(tag, p) {
  const idAttr = tag === "p" && p.id ? ` id="${escAttr(p.id)}"` : "";
  return `<${tag}${idAttr}>${renderInlines(p.elems)}</${tag}>`;
}

function renderTitle(title) {
  if (!title) return "";
  let s = "<title>";
  for (const item of title) {
    s += item.kind === "p" ? renderParagraph("p", item) : "<empty-line/>";
  }
  return s + "</title>";
}

function renderEpigraph(ep) {
  let s = "<epigraph>";
  for (const item of ep.elems) {
    s += item.kind === "p" ? renderParagraph("p", item) : "<empty-line/>";
  }
  for (const ta of ep.authors ?? []) {
    s += renderParagraph("text-author", ta);
  }
  return s + "</epigraph>";
}

function renderPoem(poem) {
  let s = "<poem>" + renderTitle(poem.title);
  for (const st of poem.stanzas) {
    s += "<stanza>";
    if (st.subtitle) s += renderParagraph("subtitle", st.subtitle);
    for (const v of st.lines) s += renderParagraph("v", v);
    s += "</stanza>";
  }
  for (const ta of poem.authors ?? []) {
    s += renderParagraph("text-author", ta);
  }
  if (poem.date) {
    const valAttr = poem.date.iso ? ` value="${escAttr(poem.date.iso)}"` : "";
    s += poem.date.display
      ? `<date${valAttr}>${escText(poem.date.display)}</date>`
      : `<date${valAttr}/>`;
  }
  return s + "</poem>";
}

function renderCite(cite) {
  let s = "<cite>";
  for (const item of cite.elems) {
    if (item.kind === "p") s += renderParagraph("p", item);
    else if (item.kind === "subtitle") s += renderParagraph("subtitle", item);
    else s += "<empty-line/>";
  }
  for (const ta of cite.authors ?? []) {
    s += renderParagraph("text-author", ta);
  }
  return s + "</cite>";
}

function renderTable(tbl) {
  let s = "<table>";
  for (const row of tbl.rows) {
    s += "<tr>";
    for (const cell of row.cells) {
      const ctag = cell.header ? "th" : "td";
      s += `<${ctag}>${renderInlines(cell.elems)}</${ctag}>`;
    }
    s += "</tr>";
  }
  return s + "</table>";
}

function renderSection(sec) {
  const idAttr = sec.id ? ` id="${escAttr(sec.id)}"` : "";
  let s = `<section${idAttr}>` + renderTitle(sec.title);
  for (const ep of sec.epigraphs ?? []) s += renderEpigraph(ep);
  for (const part of sec.content ?? []) {
    if (part.kind === "p") s += renderParagraph("p", part);
    else if (part.kind === "poem") s += renderPoem(part);
    else if (part.kind === "subtitle") s += renderParagraph("subtitle", part);
    else if (part.kind === "cite") s += renderCite(part);
    else if (part.kind === "table") s += renderTable(part);
    else if (part.kind === "image") {
      const attrs = ` l:href="${escAttr(part.href)}"` + (part.alt ? ` alt="${escAttr(part.alt)}"` : "");
      s += `<image${attrs}/>`;
    } else if (part.kind === "empty") s += "<empty-line/>";
  }
  for (const sub of sec.sections ?? []) s += renderSection(sub);
  return s + "</section>";
}

function renderAuthor(tag, a) {
  let s = `<${tag}>`;
  if (a.first) s += `<first-name>${escText(a.first)}</first-name>`;
  if (a.middle) s += `<middle-name>${escText(a.middle)}</middle-name>`;
  if (a.last) s += `<last-name>${escText(a.last)}</last-name>`;
  if (a.nick) s += `<nickname>${escText(a.nick)}</nickname>`;
  for (const em of a.emails ?? []) s += `<email>${escText(em)}</email>`;
  if (a.id) s += `<id>${escText(a.id)}</id>`;
  return s + `</${tag}>`;
}

function renderSequence(seq) {
  const nAttr = seq.name ? ` name="${escAttr(seq.name)}"` : "";
  const numAttr = seq.number !== null && seq.number !== undefined ? ` number="${seq.number}"` : "";
  if (!seq.children || seq.children.length === 0) {
    return `<sequence${nAttr}${numAttr}/>`;
  }
  return `<sequence${nAttr}${numAttr}>${seq.children.map(renderSequence).join("")}</sequence>`;
}

function renderBookXml(book) {
  const out = [];
  out.push('<?xml version="1.0" encoding="UTF-8"?>\n');
  out.push('<FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0" xmlns:l="http://www.w3.org/1999/xlink">\n');
  for (const ss of book.stylesheets) {
    out.push(`  <stylesheet type="${escAttr(ss.type)}">${escText(ss.content)}</stylesheet>\n`);
  }
  out.push("  <description>\n    <title-info>\n");
  const ti = book.titleInfo;
  for (const g of ti.genres) {
    const mAttr = g.match !== 100 ? ` match="${g.match}"` : "";
    out.push(`      <genre${mAttr}>${escText(g.value)}</genre>\n`);
  }
  for (const a of ti.authors) out.push(`      ${renderAuthor("author", a)}\n`);
  out.push(`      <book-title xml:lang="${escAttr(ti.lang)}">${escText(ti.bookTitle)}</book-title>\n`);
  if (ti.annotation) {
    out.push(`      <annotation>${ti.annotation.map((p) => renderParagraph("p", p)).join("")}</annotation>\n`);
  }
  if (ti.keywords) out.push(`      <keywords>${escText(ti.keywords)}</keywords>\n`);
  if (ti.date) {
    const vAttr = ti.date.iso ? ` value="${escAttr(ti.date.iso)}"` : "";
    out.push(`      <date${vAttr}>${escText(ti.date.display)}</date>\n`);
  }
  if (ti.covers.length > 0) {
    out.push("      <coverpage>");
    for (const c of ti.covers) out.push(`<image l:href="${escAttr(c.href)}"/>`);
    out.push("</coverpage>\n");
  }
  out.push(`      <lang>${escText(ti.lang)}</lang>\n`);
  if (ti.srcLang) out.push(`      <src-lang>${escText(ti.srcLang)}</src-lang>\n`);
  for (const tr of ti.translators) out.push(`      ${renderAuthor("translator", tr)}\n`);
  for (const seq of ti.sequences) out.push(`      ${renderSequence(seq)}\n`);
  out.push("    </title-info>\n");

  if (book.docInfo) {
    const di = book.docInfo;
    out.push("    <document-info>\n");
    for (const a of di.authors) out.push(`      ${renderAuthor("author", a)}\n`);
    if (di.programUsed) out.push(`      <program-used>${escText(di.programUsed)}</program-used>\n`);
    if (di.date) {
      const vAttr = di.date.iso ? ` value="${escAttr(di.date.iso)}"` : "";
      out.push(`      <date${vAttr}>${escText(di.date.display)}</date>\n`);
    }
    for (const u of di.srcUrls) out.push(`      <src-url>${escText(u)}</src-url>\n`);
    if (di.id) out.push(`      <id>${escText(di.id)}</id>\n`);
    if (di.version !== null && di.version !== undefined) {
      out.push(`      <version>${di.version.toFixed(1)}</version>\n`);
    }
    for (const pub of di.publishers) out.push(`      ${renderAuthor("publisher", pub)}\n`);
    out.push("    </document-info>\n");
  }

  if (book.pubInfo) {
    const pi = book.pubInfo;
    out.push("    <publish-info>\n");
    if (pi.bookName) out.push(`      <book-name>${escText(pi.bookName)}</book-name>\n`);
    if (pi.publisher) out.push(`      <publisher>${escText(pi.publisher)}</publisher>\n`);
    if (pi.city) out.push(`      <city>${escText(pi.city)}</city>\n`);
    if (pi.year !== null && pi.year !== undefined) out.push(`      <year>${pi.year}</year>\n`);
    if (pi.isbn) out.push(`      <isbn>${escText(pi.isbn)}</isbn>\n`);
    for (const seq of pi.sequences ?? []) out.push(`      ${renderSequence(seq)}\n`);
    out.push("    </publish-info>\n");
  }

  for (const ci of book.customInfo) {
    out.push(`    <custom-info info-type="${escAttr(ci.infoType)}">${escText(ci.content)}</custom-info>\n`);
  }
  out.push("  </description>\n");

  for (const body of book.bodies) {
    const nameAttr = body.name ? ` name="${escAttr(body.name)}"` : "";
    out.push(`  <body${nameAttr}>\n`);
    if (body.title) out.push(`    ${renderTitle(body.title)}\n`);
    for (const ep of body.epigraphs ?? []) out.push(`    ${renderEpigraph(ep)}\n`);
    for (const sec of body.sections) out.push(`    ${renderSection(sec)}\n`);
    out.push("  </body>\n");
  }

  for (const bin of book.binaries) {
    out.push(`  <binary id="${escAttr(bin.id)}" content-type="${escAttr(bin.contentType)}">${bin.base64}</binary>\n`);
  }
  out.push("</FictionBook>\n");
  return out.join("");
}

// ---------------------------------------------------------------------------
// Realistic 8-Book Multilingual FictionBook 2.0 Corpus Generator (~270 KiB)
// ---------------------------------------------------------------------------
const BOOK_SEEDS = [
  {
    title: "Orbital Cartography & Deep Transit",
    lang: "en",
    srcLang: null,
    genres: [{ value: "sf_space", match: 100 }, { value: "sci_cosmos", match: 85 }],
    authors: [
      { first: "Elena", middle: "Marie", last: "Voss", nick: "evoss", emails: ["elena@orbital.example"], id: "uuid-bk-01-a1" },
      { first: "Marcus", last: "Chen", emails: ["mchen@orbital.example"] },
    ],
    translators: [],
    sequences: [{ name: "Helios Archive", number: 1, children: [{ name: "Outer Belt", number: 1 }] }],
    city: "Boston",
    publisher: "Meridian Press",
    year: 2024,
    isbn: "978-0-9876-5401-2",
    date: { iso: "2024-03-15", display: "March 2024" },
    docVersion: 1.0,
    theme: "orbital telemetry, Lagrange relays, starship navigation, cryo-sensors, and spectral drift",
    accentWords: ["Lagrange", "Kepler-442", "perihelion", "telemetry", "delta-v", "heliosphere"],
  },
  {
    title: "Хроники Северного Моря и Зимнего Порта",
    lang: "ru",
    srcLang: "en",
    genres: [{ value: "prose_rus_classic", match: 100 }, { value: "prose_history", match: 75 }],
    authors: [
      { first: "Николай", middle: "Петрович", last: "Волков", emails: ["volkov@archive.example"], id: "uuid-bk-02-a1" },
    ],
    translators: [
      { first: "Анна", last: "Смирнова", emails: ["smirnova@trans.example"] },
    ],
    sequences: [{ name: "Северные Повести", number: 2 }],
    city: "Санкт-Петербург",
    publisher: "Невский Дом Книги",
    year: 2021,
    isbn: "978-5-9012-3452-8",
    date: { iso: "2021-11-04", display: "2021" },
    docVersion: 1.5,
    theme: "зимняя навигация, ледокольный караван, архивные судовые журналы и северные маяки",
    accentWords: ["Архангельск", "Мурманск", "компас", "штурман", "полярная ночь", "ледокол"],
  },
  {
    title: "Crônicas de São Paulo & Atlântico Sul",
    lang: "pt-BR",
    srcLang: null,
    genres: [{ value: "prose_contemporary", match: 100 }, { value: "adv_maritime", match: 80 }],
    authors: [
      { first: "Rafael", last: "Albuquerque", nick: "ralbuq", emails: ["rafael@sul.example"] },
      { nick: "coletivo_atlantica", emails: ["edicao@sul.example"] },
    ],
    translators: [],
    sequences: [{ name: "Cadernos do Litoral", number: 3 }],
    city: "São Paulo",
    publisher: "Editora Horizonte & Mar",
    year: 2023,
    isbn: "978-85-7654-321-0",
    date: { iso: "2023-07-22", display: "Julho de 2023" },
    docVersion: 2.0,
    theme: "travessias costeiras, cartografia histórica, faróis antigos, memórias portuárias e correntes marítimas",
    accentWords: ["São Paulo", "Florianópolis", "coração", "navegação", "açores", "baía"],
  },
  {
    title: "Systems Compilers & Deterministic Kernels",
    lang: "en",
    srcLang: null,
    genres: [{ value: "comp_programming", match: 100 }, { value: "comp_osnet", match: 90 }, { value: "computers", match: 60 }],
    authors: [
      { first: "Clara", last: "Lindqvist", emails: ["clara@systems.example", "editor@systems.example"], id: "uuid-bk-04-a1" },
    ],
    translators: [],
    sequences: [{ name: "Foundations of Code", number: 4, children: [{ name: "Runtime Engineering", number: 2 }] }],
    city: "Zürich",
    publisher: "Helvetia Technical Monographs",
    year: 2025,
    isbn: "978-3-8812-4090-1",
    date: { iso: "2025-02-10", display: "2025" },
    docVersion: 2.5,
    theme: "SSA register allocation, cache-line alignment, SIMD scanning, linear ownership, and zero-copy codecs",
    accentWords: ["Zürich", "München", "SIMD", "SSA-IR", "bitmask", "monomorphization"],
  },
  {
    title: "The Baker Street Cipher & Shadow Ledger",
    lang: "en",
    srcLang: "fr",
    genres: [{ value: "det_classic", match: 100 }, { value: "det_espionage", match: 85 }],
    authors: [
      { first: "Henri", last: "Beaumont", emails: ["henri@ledger.example"] },
    ],
    translators: [
      { first: "Claire", last: "Whitaker", emails: ["claire@trans.example"] },
    ],
    sequences: [{ name: "Inspector Moreau Mysteries", number: 5 }],
    city: "Montréal",
    publisher: "St. Laurent Editions",
    year: 2019,
    isbn: "978-1-5512-8871-4",
    date: { iso: "2019-09-30", display: "Autumn 2019" },
    docVersion: 1.0,
    theme: "telegraph intercepts, brass cipher wheels, maritime manifests, railway timetables, and witness dossiers",
    accentWords: ["Montréal", "Genève", "cipher", "telegraph", "dossier", "constable"],
  },
  {
    title: "Neon Grid & Synthetic Rain (東京プロトコル)",
    lang: "en",
    srcLang: "ja",
    genres: [{ value: "sf_cyberpunk", match: 100 }, { value: "sci_tech", match: 70 }],
    authors: [
      { first: "Kenji", last: "Takahashi", nick: "ktak", emails: ["kenji@grid.example"] },
    ],
    translators: [
      { first: "Naomi", last: "Sato", emails: ["naomi@grid.example"] },
    ],
    sequences: [{ name: "Kanto Circuits", number: 1 }],
    city: "Tokyo 東京",
    publisher: "Shibuya Digital Press",
    year: 2024,
    isbn: "978-4-7741-9912-3",
    date: { iso: "2024-08-18", display: "2024" },
    docVersion: 1.5,
    theme: "optical fiber backbones, rooftop relay drones, autonomous traffic lattices, and neural archives",
    accentWords: ["東京", "Shinjuku", "packet", "transceiver", "hologram", "firewall"],
  },
  {
    title: "Essays on Natural Philosophy & Optics",
    lang: "en",
    srcLang: null,
    genres: [{ value: "sci_philosophy", match: 100 }, { value: "sci_phys", match: 90 }, { value: "nonfiction", match: 80 }],
    authors: [
      { first: "Lukas", last: "Kowalski", emails: ["lukas@optics.example"] },
    ],
    translators: [],
    sequences: [{ name: "History of Science", number: 7 }],
    city: "Kraków",
    publisher: "Jagiellonian Academic Press",
    year: 2022,
    isbn: "978-83-6452-119-7",
    date: { iso: "2022-05-12", display: "May 2022" },
    docVersion: 2.0,
    theme: "refraction prisms, wave interference, astronomical lenses, spectroscopy, and empirical measurement",
    accentWords: ["Kraków", "Reykjavík", "diffraction", "spectrometer", "interferometer", "lambda λ"],
  },
  {
    title: "Songs of the Iron Citadel & Silver Coast",
    lang: "en",
    srcLang: null,
    genres: [{ value: "sf_fantasy", match: 100 }, { value: "poetry", match: 65 }, { value: "nonf_biography", match: 40 }],
    authors: [
      { first: "Freja", last: "Sigurdsson", emails: ["freja@citadel.example"] },
      { nick: "northern_bard", emails: ["bard@citadel.example"] },
    ],
    translators: [],
    sequences: [{ name: "Citadel Cycle", number: 3 }],
    city: "Reykjavík",
    publisher: "Fjord & Lantern Books",
    year: 2020,
    isbn: "978-9979-55-432-1",
    date: { iso: "2020-12-01", display: "Winter 2020" },
    docVersion: 2.5,
    theme: "basalt fortresses, winter beacons, highland ballads, ancient chronicles, and coastal watchtowers",
    accentWords: ["Reykjavík", "basalt", "watchtower", "chronicle", "lantern", "glacier"],
  },
];

function makeBase64Binary(rng, rawBytesCount) {
  const buf = Buffer.alloc(rawBytesCount);
  // Write a realistic PNG-like header signature + deterministic payload
  const hdr = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < Math.min(hdr.length, rawBytesCount); i++) buf[i] = hdr[i];
  for (let i = hdr.length; i < rawBytesCount; i++) buf[i] = rng() & 0xff;
  return buf.toString("base64");
}

function buildBook(idx, spec, rng) {
  const noteSections = [];
  let noteCounter = 0;

  function makeNote(topic) {
    noteCounter += 1;
    const nid = `b${idx + 1}_n${noteCounter}`;
    noteSections.push({
      id: nid,
      title: [{ kind: "p", elems: [{ kind: "text", text: `${noteCounter}` }] }],
      content: [
        {
          kind: "p",
          id: `${nid}_p1`,
          elems: [
            { kind: "text", text: `Archival note #${noteCounter} covering ` },
            { kind: "em", text: topic },
            { kind: "text", text: ` from edition ${spec.year} (${spec.city}) & reference catalog.` },
          ],
        },
      ],
    });
    return nid;
  }

  const chapters = [];
  for (let ch = 0; ch < 5; ch++) {
    const chId = `ch${ch + 1}`;
    const wordA = spec.accentWords[ch % spec.accentWords.length];
    const wordB = spec.accentWords[(ch + 2) % spec.accentWords.length];
    const subSections = [];

    for (let sub = 0; sub < 2; sub++) {
      const subId = `${chId}_s${sub + 1}`;
      const nid = makeNote(`${wordA} & ${wordB} — Section ${ch + 1}.${sub + 1}`);
      const content = [];

      // 6 rich paragraphs with XML entities, UTF-8, emphasis, strong, code, strikethrough, and note link
      for (let p = 0; p < 6; p++) {
        const w1 = spec.accentWords[(ch + sub + p) % spec.accentWords.length];
        const w2 = spec.accentWords[(ch + sub + p + 3) % spec.accentWords.length];
        const pid = `${subId}_p${p + 1}`;
        if (p === 0) {
          content.push({
            kind: "p",
            id: pid,
            elems: [
              { kind: "text", text: `In section ${ch + 1}.${sub + 1}, the record examines ` },
              { kind: "em", text: `${w1} & ${w2}` },
              { kind: "text", text: ` across ${spec.theme}, highlighting ` },
              { kind: "strong", text: `measurement <${(ch + 1) * 10 + sub}>` },
              { kind: "text", text: ` with cross-reference ` },
              { kind: "link", href: `#${nid}`, linkType: "note", text: `[${noteCounter}]` },
              { kind: "text", text: ` in the primary log.` },
            ],
          });
        } else if (p === 1) {
          content.push({
            kind: "p",
            id: pid,
            elems: [
              { kind: "text", text: `Field engineers compared "${w1}" against ` },
              { kind: "code", text: `cfg_${idx + 1}_${ch + 1}_${sub + 1}` },
              { kind: "text", text: ` while retiring ` },
              { kind: "strike", text: `legacy-v${ch}` },
              { kind: "text", text: `, ensuring deterministic verification across ${spec.city} & regional archives.` },
            ],
          });
        } else {
          content.push({
            kind: "p",
            id: pid,
            elems: [
              {
                kind: "text",
                text: `Observation ${p + 1} recorded steady calibration around ${w1} and ${w2}: every entry in the "${spec.title}" dossier passed boundary validation without loss of context or precision.`,
              },
            ],
          });
        }
      }

      content.push({ kind: "subtitle", elems: [{ kind: "text", text: "* * *" }] });
      content.push({ kind: "empty" });

      // Include a poem on sub === 0
      if (sub === 0) {
        content.push({
          kind: "poem",
          title: [{ kind: "p", elems: [{ kind: "text", text: `Verse ${ch + 1}: ${wordA}` }] }],
          stanzas: [
            {
              subtitle: { elems: [{ kind: "text", text: "Stanza I" }] },
              lines: [
                { elems: [{ kind: "text", text: `Across the ridge of ${wordA} and distant light,` }] },
                { elems: [{ kind: "text", text: `The instruments keep watch through silent night;` }] },
                { elems: [{ kind: "text", text: `From ${spec.city} to the far horizon line,` }] },
                { elems: [{ kind: "text", text: `Each measured signal holds a clear design.` }] },
              ],
            },
          ],
          authors: [{ elems: [{ kind: "text", text: spec.authors[0].last ?? spec.authors[0].nick }] }],
          date: { iso: spec.date.iso, display: `${spec.year}` },
        });
      } else {
        // Include a cite + table + image on sub === 1
        content.push({
          kind: "cite",
          elems: [
            {
              kind: "p",
              elems: [
                { kind: "text", text: `Primary source excerpt on ` },
                { kind: "em", text: wordB },
                { kind: "text", text: `: verify every checksum & archive header before publication.` },
              ],
            },
          ],
          authors: [{ elems: [{ kind: "text", text: `${spec.publisher} Archive` }] }],
        });
        content.push({
          kind: "table",
          rows: [
            {
              cells: [
                { header: true, elems: [{ kind: "text", text: "Metric" }] },
                { header: true, elems: [{ kind: "text", text: "Station" }] },
                { header: true, elems: [{ kind: "text", text: "Value" }] },
              ],
            },
            {
              cells: [
                { header: false, elems: [{ kind: "text", text: wordA }] },
                { header: false, elems: [{ kind: "text", text: spec.city }] },
                { header: false, elems: [{ kind: "code", text: `${(idx + 1) * 100 + ch * 10 + sub}` }] },
              ],
            },
          ],
        });
        content.push({
          kind: "image",
          href: `#fig_${idx + 1}_${ch + 1}.png`,
          alt: `Diagram ${ch + 1} (${wordA})`,
        });
      }

      subSections.push({
        id: subId,
        title: [{ kind: "p", elems: [{ kind: "text", text: `${ch + 1}.${sub + 1} ${wordA} & ${wordB}` }] }],
        content,
        sections: [],
      });
    }

    chapters.push({
      id: chId,
      title: [{ kind: "p", elems: [{ kind: "text", text: `Chapter ${ch + 1}: ${wordA}` }] }],
      epigraphs: [
        {
          elems: [
            {
              kind: "p",
              elems: [
                { kind: "text", text: `Precision in ` },
                { kind: "em", text: wordA },
                { kind: "text", text: ` reveals what haste overlooks.` },
              ],
            },
          ],
          authors: [{ elems: [{ kind: "text", text: spec.publisher }] }],
        },
      ],
      content: [],
      sections: subSections,
    });
  }

  const binaries = [
    { id: `cover_${idx + 1}.png`, contentType: "image/png", base64: makeBase64Binary(rng, 3072) },
    { id: `fig_${idx + 1}_1.png`, contentType: "image/png", base64: makeBase64Binary(rng, 1536) },
  ];

  return {
    stylesheets: idx % 2 === 0 ? [{ type: "text/css", content: "p { text-indent: 1.2em; } h1 { font-weight: bold; }" }] : [],
    titleInfo: {
      genres: spec.genres,
      authors: spec.authors,
      bookTitle: spec.title,
      annotation: [
        {
          elems: [
            { kind: "text", text: `Annotated edition of "${spec.title}" covering ${spec.theme} — published in ` },
            { kind: "strong", text: spec.city },
            { kind: "text", text: ` (${spec.year}).` },
          ],
        },
      ],
      keywords: `${spec.accentWords.join(",")},${spec.year}`,
      date: spec.date,
      covers: [{ href: `#cover_${idx + 1}.png` }],
      lang: spec.lang,
      srcLang: spec.srcLang,
      translators: spec.translators,
      sequences: spec.sequences,
    },
    docInfo: {
      authors: [{ nick: `fb2_builder_${idx + 1}`, emails: [`build${idx + 1}@archive.example`] }],
      programUsed: "FB2 Benchmark Corpus Generator 1.0",
      date: { iso: "2026-01-15", display: "15 January 2026" },
      srcUrls: [`https://catalog.example.org/book?id=${idx + 1}&format=fb2`],
      id: `fb2-bench-book-00${idx + 1}`,
      version: spec.docVersion,
      publishers: [{ first: "Editorial", last: spec.publisher }],
    },
    pubInfo: {
      bookName: `${spec.title} — Print Edition`,
      publisher: spec.publisher,
      city: spec.city,
      year: spec.year,
      isbn: spec.isbn,
      sequences: [{ name: `Print Series ${idx + 1}`, number: idx + 1 }],
    },
    customInfo: [
      { infoType: "catalog-ref", content: `FB2-BENCH-00${idx + 1}` },
    ],
    bodies: [
      {
        name: null,
        title: [{ kind: "p", elems: [{ kind: "text", text: spec.title }] }],
        epigraphs: [],
        sections: chapters,
      },
      {
        name: "notes",
        title: [{ kind: "p", elems: [{ kind: "text", text: "Notes" }] }],
        epigraphs: [],
        sections: noteSections,
      },
    ],
    binaries,
  };
}

function main() {
  const rng = makeRng(0x261fb201);
  const chunks = [];
  let h = FNV_OFFSET;
  let totalSections = 0;
  let totalParagraphs = 0;
  let totalBinaries = 0;

  for (let i = 0; i < BOOK_SEEDS.length; i++) {
    const book = buildBook(i, BOOK_SEEDS[i], rng);
    const xml = renderBookXml(book);
    const buf = Buffer.from(xml, "utf8");
    const hdr = Buffer.alloc(4);
    hdr.writeUInt32LE(buf.length, 0);
    chunks.push(hdr, buf);
    h = foldBookOracle(h, book, buf.length);

    totalBinaries += book.binaries.length;
    for (const b of book.bodies) {
      const walk = (s) => {
        totalSections += 1;
        for (const p of s.content ?? []) {
          if (p.kind === "p") totalParagraphs += 1;
        }
        for (const c of s.sections ?? []) walk(c);
      };
      for (const s of b.sections) walk(s);
    }
  }

  h = mix(h, BigInt(BOOK_SEEDS.length));
  if (h === REJECTED) h = h ^ 1n;

  const outBuf = Buffer.concat(chunks);
  fs.writeFileSync(OUT_PATH, outBuf);
  const sha256 = crypto.createHash("sha256").update(outBuf).digest("hex");

  console.log(`Generated ${OUT_PATH}`);
  console.log(`  books: ${BOOK_SEEDS.length}`);
  console.log(`  sections: ${totalSections}, body_paragraphs: ${totalParagraphs}, binaries: ${totalBinaries}`);
  console.log(`  bytes: ${outBuf.length} (${(outBuf.length / 1024).toFixed(2)} KiB)`);
  console.log(`  sha256: ${sha256}`);
  console.log(`  oracle_fnv1a_dec: ${h.toString(10)}`);
  console.log(`  oracle_fnv1a_hex: 0x${h.toString(16).padStart(16, "0")}`);
}

main();
