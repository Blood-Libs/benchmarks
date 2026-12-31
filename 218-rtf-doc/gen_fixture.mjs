#!/usr/bin/env node
// Deterministic fixture generator + independent literal `rtf-parser 0.5.0` JS oracle
// for benchmark 218-rtf-doc.
// Generates _bench/218-rtf-doc/fixture.bin (~230 KiB): a length-prefixed (`u32 LE`)
// stream of 16 rich realistic RTF 1.9 documents (technical reports, commercial
// contracts, formatted invoices, and research papers) 100% parseable without error
// by BOTH `rtf_doc` (Blood v0.1.0) and `rtf-parser 0.5.0` (Rust).

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// Deterministic Mulberry32 PRNG (no Math.random, no Date.now).
function makeRng(seed) {
  let state = seed >>> 0;
  return function nextU32() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

function pick(rng, arr) {
  return arr[rng() % arr.length];
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit Canonical Fold (exact parity with Blood & Rust)
// ---------------------------------------------------------------------------

const MASK64 = 0xffffffffffffffffn;
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;

const TAG_DOC = 0x10n;
const TAG_FONT = 0x21n;
const TAG_COLOR = 0x22n;
const TAG_BLOCK = 0x31n;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldPainter(h, p) {
  h = mix(h, p.font_ref);
  h = mix(h, p.font_size);
  h = mix(h, p.color_ref);
  const flags =
    (p.bold ? 1 : 0) |
    (p.italic ? 2 : 0) |
    (p.underline ? 4 : 0) |
    (p.strike ? 8 : 0) |
    (p.superscript ? 16 : 0) |
    (p.subscript ? 32 : 0) |
    (p.smallcaps ? 64 : 0);
  return mix(h, flags);
}

function foldParagraph(h, para) {
  h = mix(h, para.alignment);
  h = mix(h, para.spacing.before >>> 0);
  h = mix(h, para.spacing.after >>> 0);
  if (para.spacing.between_line.kind === 'auto') {
    h = mix(h, 0);
  } else if (para.spacing.between_line.kind === 'value') {
    h = mix(mix(h, 1), para.spacing.between_line.twips >>> 0);
  } else {
    h = mix(h, 2);
  }
  h = mix(h, para.tab_width >>> 0);
  return h;
}

// ---------------------------------------------------------------------------
// Literal JS Port of Rust `rtf-parser 0.5.0` (Lexer::scan + Parser::parse)
// Used as an independent wire oracle to verify 100% parity with Rust upstream.
// ---------------------------------------------------------------------------

const CW_MAP = {
  '\\rtf': 'Rtf',
  '\\ansi': 'Ansi',
  '\\mac': 'Mac',
  '\\pc': 'Pc',
  '\\pca': 'Pca',
  '\\ansicpg': 'AnsiCpg',
  '\\u': 'Unicode',
  '\\uc': 'UnicodeIgnoreCount',
  '\\fonttbl': 'FontTable',
  '\\colortbl': 'ColorTable',
  '\\filetbl': 'FileTable',
  '\\stylesheet': 'StyleSheet',
  '\\fcharset': 'FontCharset',
  '\\f': 'FontNumber',
  '\\fs': 'FontSize',
  '\\cf': 'ColorNumber',
  '\\i': 'Italic',
  '\\b': 'Bold',
  '\\ul': 'Underline',
  '\\ulnone': 'UnderlineNone',
  '\\super': 'Superscript',
  '\\sub': 'Subscript',
  '\\scaps': 'Smallcaps',
  '\\strike': 'Strikethrough',
  '\\par': 'Par',
  '\\pard': 'Pard',
  '\\sectd': 'Sectd',
  '\\plain': 'Plain',
  '\\s': 'ParStyle',
  '\\pardeftab': 'ParDefTab',
  '\\fi': 'FirstLineIdent',
  '\\ri': 'RightIndent',
  '\\li': 'LeftIndent',
  '\\ql': 'LeftAligned',
  '\\qr': 'RightAligned',
  '\\qj': 'Justify',
  '\\qc': 'Center',
  '\\sb': 'SpaceBefore',
  '\\sa': 'SpaceAfter',
  '\\sl': 'SpaceBetweenLine',
  '\\slmul': 'SpaceLineMul',
  '\\red': 'ColorRed',
  '\\green': 'ColorGreen',
  '\\blue': 'ColorBlue',
  '\\emdash': 'Emdash',
  '\\endash': 'Endash',
  '\\bullet': 'Bullet',
  '\\lquote': 'LeftSingleQuote',
  '\\rquote': 'RightSingleQuote',
  '\\ldblquote': 'LeftDoubleQuote',
  '\\rdblquote': 'RightDoubleQuote',
  '\\tab': 'Tab',
  '\\line': 'Line',
};

const FONT_FAMILY_CODE = {
  '\\fnil': 0,
  '\\froman': 1,
  '\\fswiss': 2,
  '\\fmodern': 3,
  '\\fscript': 4,
  '\\fdecor': 5,
  '\\ftech': 6,
  '\\fbidi': 7,
};

function isAsciiWs(ch) {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\x0c';
}

function splitFirstWs(s) {
  for (let i = 0; i < s.length; i++) {
    if (isAsciiWs(s[i])) {
      return [s.slice(0, i), s.slice(i + 1)];
    }
  }
  return [s, ''];
}

function isOnlyAsciiWs(s) {
  for (let i = 0; i < s.length; i++) {
    if (!isAsciiWs(s[i])) return false;
  }
  return true;
}

function splitControlWord(slice) {
  let [ident, tail] = splitFirstWs(slice);
  if (ident.endsWith(';')) ident = ident.slice(0, -1);
  let nameEnd = 1;
  while (nameEnd < ident.length && /[A-Za-z]/.test(ident[nameEnd])) nameEnd++;
  const param = ident.slice(nameEnd);
  const hasMinus = param.startsWith('-');
  const rest = hasMinus ? param.slice(1) : param;
  let digits = 0;
  while (digits < rest.length && /[0-9]/.test(rest[digits])) digits++;
  const paramEnd = nameEnd + (hasMinus ? 1 : 0) + digits;
  if (digits > 0 && paramEnd < ident.length) {
    ident = slice.slice(0, paramEnd);
    tail = slice.slice(paramEnd);
  }
  return [ident, tail];
}

function parseControlWord(input) {
  let suffixLen = 0;
  for (let i = input.length - 1; i >= 0; i--) {
    const c = input[i];
    if ((c >= '0' && c <= '9') || c === '-') suffixLen++;
    else break;
  }
  const idx = input.length - suffixLen;
  const prefix = input.slice(0, idx);
  const suffix = input.slice(idx);
  let prop = { kind: 'None', value: 0 };
  if (suffix !== '') {
    const v = Number.parseInt(suffix, 10);
    if (Number.isNaN(v)) throw new Error(`Bad int param ${suffix}`);
    prop = { kind: 'Value', value: v };
  }
  const cw = CW_MAP[prefix] ?? `Unknown:${prefix}`;
  return { cw, prop };
}

function rustTokenize(slice) {
  const trimmedSpaces = slice.replace(/^ +| +$/g, '');
  const c0 = trimmedSpaces[0];
  const c1 = trimmedSpaces[1];
  if (c0 === '\\' && c1 !== undefined) {
    if (c1 === '{' || c1 === '}' || c1 === '\\') {
      return [{ type: 'PlainText', text: slice.slice(1) }];
    }
    if (c1 === "'") {
      const tail = slice.slice(1);
      const hex = tail.slice(1, 3);
      if (hex.length < 2) throw new Error('Invalid hex');
      const byte = Number.parseInt(hex, 16);
      if (Number.isNaN(byte)) throw new Error('Invalid hex');
      const ret = [{ type: 'ControlSymbol', cw: 'Unicode', prop: { kind: 'Value', value: byte } }];
      const rem = tail.slice(3);
      if (rem.length > 0) ret.push(...rustTokenize(rem));
      return ret;
    }
    if (c1 === '\n') {
      const ret = [{ type: 'CRLF' }];
      const rem = slice.slice(2);
      if (rem.length > 0) ret.push(...rustTokenize(rem));
      return ret;
    }
    if (c1 >= 'a' && c1 <= 'z') {
      const [ident, tail] = splitControlWord(slice);
      const { cw, prop } = parseControlWord(ident);
      const ret = [{ type: 'ControlSymbol', cw, prop }];
      if (tail.length > 0) {
        ret.push(...rustTokenize(tail));
        if (isOnlyAsciiWs(tail)) ret.push({ type: 'PlainText', text: tail });
      }
      return ret;
    }
    if (c1 === '*') return [{ type: 'IgnorableDestination' }];
    return [];
  }
  if (c0 === '\n' && c1 !== undefined) {
    return rustTokenize(slice.slice(1));
  }
  if (c0 === '{') {
    const ret = [{ type: 'OpeningBracket' }];
    const rem = slice.slice(1);
    if (rem.length > 0) ret.push(...rustTokenize(rem));
    return ret;
  }
  if (c0 === '}') {
    const ret = [{ type: 'ClosingBracket' }];
    const rem = slice.slice(1);
    if (rem.length > 0) ret.push(...rustTokenize(rem));
    return ret;
  }
  if (c0 === undefined) throw new Error('Empty token');
  if (slice.trim() === '') return [];
  return [{ type: 'PlainText', text: slice }];
}

function rustLexerScan(srcRaw) {
  const src = srcRaw.trim();
  const tokens = [];
  let sliceStart = 0;
  let escaping = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if ((c === '{' || c === '}' || c === '\\' || c === '\n') && !escaping) {
      if (sliceStart < i) {
        tokens.push(...rustTokenize(src.slice(sliceStart, i)));
        sliceStart = i;
      }
    }
    escaping = c === '\\' && !escaping;
  }
  if (sliceStart < src.length) {
    const tail = src.slice(sliceStart);
    if (tail !== '}') throw new Error('InvalidLastChar');
    tokens.push({ type: 'ClosingBracket' });
  }
  return tokens;
}

function defaultPainter() {
  return {
    color_ref: 0,
    font_ref: 0,
    font_size: 12,
    bold: false,
    italic: false,
    underline: false,
    superscript: false,
    subscript: false,
    smallcaps: false,
    strike: false,
  };
}

function defaultParagraph() {
  return {
    alignment: 0,
    spacing: { before: 0, after: 0, between_line: { kind: 'auto', twips: 0 }, line_multiplier: 0 },
    indent: { left: 0, right: 0, first_line: 0 },
    tab_width: 0,
  };
}

function cloneState(s) {
  return {
    painter: { ...s.painter },
    paragraph: {
      alignment: s.paragraph.alignment,
      spacing: { ...s.paragraph.spacing, between_line: { ...s.paragraph.spacing.between_line } },
      indent: { ...s.paragraph.indent },
      tab_width: s.paragraph.tab_width,
    },
    unicode_ignore_count: s.unicode_ignore_count,
  };
}

function painterEq(a, b) {
  return (
    a.color_ref === b.color_ref &&
    a.font_ref === b.font_ref &&
    a.font_size === b.font_size &&
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.superscript === b.superscript &&
    a.subscript === b.subscript &&
    a.smallcaps === b.smallcaps &&
    a.strike === b.strike
  );
}

function paraEq(a, b) {
  return (
    a.alignment === b.alignment &&
    a.spacing.before === b.spacing.before &&
    a.spacing.after === b.spacing.after &&
    a.spacing.between_line.kind === b.spacing.between_line.kind &&
    a.spacing.between_line.twips === b.spacing.between_line.twips &&
    a.spacing.line_multiplier === b.spacing.line_multiplier &&
    a.indent.left === b.indent.left &&
    a.indent.right === b.indent.right &&
    a.indent.first_line === b.indent.first_line &&
    a.tab_width === b.tab_width
  );
}

function propAsBool(prop) {
  if (prop.kind === 'None') return true;
  return prop.value === 1;
}

function propVal(prop) {
  return prop.kind === 'Value' ? prop.value : 0;
}

function rustParseDocument(src) {
  const tokens = rustLexerScan(src);
  if (tokens.length === 0 || tokens[0].type !== 'OpeningBracket' || tokens[tokens.length - 1].type !== 'ClosingBracket') {
    throw new Error('Invalid document boundaries');
  }
  const parsed = new Array(tokens.length).fill(false);
  let cursor = 0;

  function consumeAt(idx) {
    cursor += 1;
    parsed[idx] = true;
    const t = tokens[idx];
    tokens[idx] = { type: 'Empty' };
    return t;
  }

  function consumeGroup() {
    consumeAt(cursor);
    const ret = [];
    let count = 0;
    while (cursor < tokens.length) {
      const t = consumeAt(cursor);
      if (t.type === 'OpeningBracket') count++;
      else if (t.type === 'ClosingBracket') count--;
      ret.push(t);
      if (count < 0) break;
    }
    return ret;
  }

  const header = {
    character_set: 0,
    code_page: null,
    font_table: new Map(),
    color_table: new Map(),
  };

  while (cursor + 1 < tokens.length) {
    const tok = tokens[cursor];
    let nextTok = tokens[cursor + 1];
    let off = 0;
    while (nextTok && nextTok.type === 'CRLF') {
      off++;
      if (cursor + 1 + off < tokens.length) nextTok = tokens[cursor + 1 + off];
      else break;
    }
    if (tok.type === 'OpeningBracket' && nextTok.type === 'IgnorableDestination') {
      consumeGroup();
    } else if (tok.type === 'OpeningBracket' && nextTok.type === 'ControlSymbol' && nextTok.cw === 'FontTable' && nextTok.prop.kind === 'None') {
      const g = consumeGroup();
      let curKey = 0;
      let curFont = { name: '', character_set: 0, font_family: 0 };
      for (const ft of g) {
        if (ft.type === 'ControlSymbol') {
          if (ft.cw === 'FontNumber') {
            header.font_table.set(curKey, { ...curFont });
            if (ft.prop.kind !== 'Value') throw new Error('InvalidFontId');
            curKey = ft.prop.value;
          } else if (ft.cw.startsWith('Unknown:')) {
            const raw = ft.cw.slice('Unknown:'.length);
            if (FONT_FAMILY_CODE[raw] !== undefined) curFont.font_family = FONT_FAMILY_CODE[raw];
          }
        } else if (ft.type === 'PlainText') {
          curFont.name = ft.text.replace(/;+$/, '');
        } else if (ft.type === 'ClosingBracket') {
          header.font_table.set(curKey, { ...curFont });
        }
      }
    } else if (tok.type === 'OpeningBracket' && nextTok.type === 'ControlSymbol' && nextTok.cw === 'ColorTable' && nextTok.prop.kind === 'None') {
      const g = consumeGroup();
      let curKey = 1;
      let curCol = { red: 0, green: 0, blue: 0 };
      for (const ct of g) {
        if (ct.type === 'ControlSymbol') {
          if (ct.cw === 'ColorRed') curCol.red = propVal(ct.prop);
          else if (ct.cw === 'ColorGreen') curCol.green = propVal(ct.prop);
          else if (ct.cw === 'ColorBlue') {
            curCol.blue = propVal(ct.prop);
            header.color_table.set(curKey, { ...curCol });
            curKey++;
          }
        }
      }
    } else if (tok.type === 'OpeningBracket' && nextTok.type === 'ControlSymbol' && nextTok.cw === 'StyleSheet' && nextTok.prop.kind === 'None') {
      consumeGroup();
    } else {
      if (tok.type === 'ControlSymbol') {
        if (tok.cw === 'AnsiCpg') header.code_page = propVal(tok.prop);
        else if (tok.cw === 'Ansi') header.character_set = 0;
        else if (tok.cw === 'Mac') header.character_set = 1;
        else if (tok.cw === 'Pc') header.character_set = 2;
        else if (tok.cw === 'Pca') header.character_set = 3;
      }
      cursor++;
    }
  }

  const body = [];
  const stateStack = [{ painter: defaultPainter(), paragraph: defaultParagraph(), unicode_ignore_count: 1 }];

  function addText(text) {
    const cur = stateStack[stateStack.length - 1];
    if (body.length > 0) {
      const last = body[body.length - 1];
      if (painterEq(last.painter, cur.painter) && paraEq(last.paragraph, cur.paragraph)) {
        last.text += text;
        return;
      }
    }
    body.push({
      painter: { ...cur.painter },
      paragraph: cloneState(cur).paragraph,
      text,
    });
  }

  let i = 0;
  while (i < tokens.length) {
    if (parsed[i]) { i++; continue; }
    const tok = tokens[i];
    if (tok.type === 'OpeningBracket') {
      stateStack.push(cloneState(stateStack[stateStack.length - 1]));
    } else if (tok.type === 'ClosingBracket') {
      if (stateStack.length === 0) throw new Error('MalformedPainterStack');
      stateStack.pop();
    } else if (tok.type === 'ControlSymbol') {
      const st = stateStack[stateStack.length - 1];
      const p = st.painter;
      const para = st.paragraph;
      switch (tok.cw) {
        case 'ColorNumber': p.color_ref = propVal(tok.prop); break;
        case 'FontNumber': p.font_ref = propVal(tok.prop); break;
        case 'FontSize': p.font_size = propVal(tok.prop); break;
        case 'Bold': p.bold = propAsBool(tok.prop); break;
        case 'Italic': p.italic = propAsBool(tok.prop); break;
        case 'Underline': p.underline = propAsBool(tok.prop); break;
        case 'UnderlineNone': p.underline = false; break;
        case 'Superscript': p.superscript = propAsBool(tok.prop); break;
        case 'Subscript': p.subscript = propAsBool(tok.prop); break;
        case 'Smallcaps': p.smallcaps = propAsBool(tok.prop); break;
        case 'Strikethrough': p.strike = propAsBool(tok.prop); break;
        case 'Pard': st.paragraph = defaultParagraph(); break;
        case 'Plain': st.painter = defaultPainter(); break;
        case 'ParDefTab': para.tab_width = propVal(tok.prop); break;
        case 'LeftAligned': para.alignment = 0; break;
        case 'RightAligned': para.alignment = 1; break;
        case 'Center': para.alignment = 2; break;
        case 'Justify': para.alignment = 3; break;
        case 'SpaceBefore': para.spacing.before = propVal(tok.prop); break;
        case 'SpaceAfter': para.spacing.after = propVal(tok.prop); break;
        case 'SpaceBetweenLine': {
          const v = propVal(tok.prop);
          para.spacing.between_line = v === 1000 ? { kind: 'auto', twips: 0 } : { kind: 'value', twips: Math.abs(v) };
          break;
        }
        case 'SpaceLineMul': para.spacing.line_multiplier = propVal(tok.prop); break;
        case 'UnicodeIgnoreCount': st.unicode_ignore_count = propVal(tok.prop); break;
        case 'Unicode': {
          const units = [];
          const pushU = (prop) => {
            if (prop.kind !== 'Value') return;
            const v = prop.value < 0 ? prop.value + 65536 : prop.value;
            if (v >= 0 && v <= 65535) units.push(v);
          };
          pushU(tok.prop);
          while (i + 1 < tokens.length && tokens[i + 1].type === 'ControlSymbol' && tokens[i + 1].cw === 'Unicode') {
            pushU(tokens[i + 1].prop);
            i++;
          }
          if (units.length > 0) {
            const kept = [units[0]];
            let ign = 0;
            for (let k = 1; k < units.length; k++) {
              if (units[k] <= 255 && ign < st.unicode_ignore_count) {
                ign++;
              } else {
                ign = 0;
                kept.push(units[k]);
              }
            }
            const buf = Buffer.alloc(kept.length * 2);
            for (let k = 0; k < kept.length; k++) buf.writeUInt16LE(kept[k], k * 2);
            addText(buf.toString('utf16le'));
          }
          break;
        }
        case 'Emdash': addText('\u2014'); break;
        case 'Endash': addText('\u2013'); break;
        case 'Bullet': addText('\u2022'); break;
        case 'LeftSingleQuote': addText('\u2018'); break;
        case 'RightSingleQuote': addText('\u2019'); break;
        case 'LeftDoubleQuote': addText('\u201C'); break;
        case 'RightDoubleQuote': addText('\u201D'); break;
        case 'Tab': addText('\t'); break;
        case 'Line': addText('\n'); break;
        default: break;
      }
    } else if (tok.type === 'PlainText') {
      addText(tok.text);
    } else if (tok.type === 'CRLF') {
      addText('\n');
    } else {
      throw new Error(`Unexpected token ${tok.type}`);
    }
    i++;
  }

  return { header, body };
}

function hashParsedDoc(doc) {
  let fontCnt = 0n, fontSum = 0n, fontXor = 0n;
  for (const [id, font] of doc.header.font_table.entries()) {
    const nb = Buffer.from(font.name, 'utf8');
    let fh = mix(mix(mix(FNV_OFFSET, TAG_FONT), id), font.font_family);
    fh = foldBytes(fh, nb);
    fh = mix(fh, nb.length);
    fh = mix(fh, fh >> 32n);
    fontSum = (fontSum + fh) & MASK64;
    fontXor = (fontXor ^ fh) & MASK64;
    fontCnt += 1n;
  }

  let colCnt = 0n, colSum = 0n, colXor = 0n;
  for (const [id, col] of doc.header.color_table.entries()) {
    let ch = mix(mix(mix(mix(mix(FNV_OFFSET, TAG_COLOR), id), col.red), col.green), col.blue);
    ch = mix(ch, ch >> 32n);
    colSum = (colSum + ch) & MASK64;
    colXor = (colXor ^ ch) & MASK64;
    colCnt += 1n;
  }

  let hBody = FNV_OFFSET;
  let blockCount = 0n;
  let totalTextBytes = 0n;
  for (const blk of doc.body) {
    hBody = mix(hBody, TAG_BLOCK);
    hBody = foldPainter(hBody, blk.painter);
    hBody = foldParagraph(hBody, blk.paragraph);
    const tb = Buffer.from(blk.text, 'utf8');
    hBody = foldBytes(hBody, tb);
    hBody = mix(hBody, tb.length);
    blockCount += 1n;
    totalTextBytes += BigInt(tb.length);
  }
  if (blockCount === 0n) throw new Error('Empty document body');

  let hd = mix(FNV_OFFSET, TAG_DOC);
  hd = mix(hd, doc.header.character_set);
  hd = mix(hd, doc.header.code_page ?? 0);
  hd = mix(mix(mix(hd, fontCnt), fontSum), fontXor);
  hd = mix(mix(mix(hd, colCnt), colSum), colXor);
  hd = mix(hd, hBody);
  hd = mix(hd, blockCount);
  hd = mix(hd, totalTextBytes);
  return { hd, blockCount, totalTextBytes, fontCnt, colCnt };
}

// ---------------------------------------------------------------------------
// Deterministic Rich RTF 1.9 Document Generator (16 Documents, ~230 KiB total)
// ---------------------------------------------------------------------------

const FONTS = [
  { id: 0, fam: 'froman', name: 'Georgia' },
  { id: 1, fam: 'fswiss', name: 'Helvetica' },
  { id: 2, fam: 'fmodern', name: 'Courier New' },
  { id: 3, fam: 'fswiss', name: 'Inter' },
  { id: 4, fam: 'froman', name: 'Times New Roman' },
  { id: 5, fam: 'fmodern', name: 'JetBrains Mono' },
];

const COLORS = [
  [24, 24, 27],     // 1: charcoal
  [30, 64, 175],    // 2: navy
  [185, 28, 28],    // 3: crimson
  [21, 128, 61],    // 4: emerald
  [71, 85, 105],    // 5: slate
  [180, 83, 9],     // 6: amber
  [67, 56, 202],    // 7: indigo
  [113, 113, 122],  // 8: muted
];

function makeHeader(docIdx) {
  let s = '{\\rtf1\\ansi\\ansicpg1252\\deff0\\uc0\n{\\fonttbl';
  for (const f of FONTS) {
    s += `{\\f${f.id}\\${f.fam}\\fcharset0 ${f.name};}`;
  }
  s += '}\n{\\colortbl;';
  for (const [r, g, b] of COLORS) {
    s += `\\red${r}\\green${g}\\blue${b};`;
  }
  s += '}\n';
  s += `{\\*\\generator BloodBench RTF Suite 1.9 Doc-${docIdx + 1};}\n`;
  s += `{\\*\\expandedcolortbl;;\\cssrgb\\c11765\\c25098\\c68627;}\n`;
  return s;
}

const SUBSYSTEMS = [
  'Storage Engine', 'Query Planner', 'TLS Transport', 'Snapshot Compactor',
  'Telemetry Collector', 'Consensus Raft', 'Billing Ledger', 'Edge Gateway',
];
const TERMS = [
  'zero-copy streaming', 'deterministic replay', 'bounded-depth validation',
  'SIMD delimiter scanning', 'idempotent serialization', 'strict isolation',
  'lock-free batching', 'write-ahead durability', 'cryptographic auditability',
];
const COMPANIES = [
  'Meridian Cloud Systems Inc.', 'Northstar Industrial Holdings LLC',
  'Aurelia Financial Infrastructure SA', 'Kestrel Aerospace Analytics Corp.',
];
const CITIES = ['S\\\'e3o Paulo', 'Z\\\'fcrich', 'Montr\\\'e9al', 'M\\\'fcnchen', 'Bogot\\\'e1'];
const SKUS = [
  'CLD-NVME-4TB', 'NET-EDGE-10G', 'DB-REPL-HA', 'SEC-HSM-KEY',
  'OBS-TRACE-1M', 'WASM-EXEC-PRO', 'BKP-COLD-10TB', 'SUP-ENT-24X7',
];

function generateTechReport(rng, docIdx) {
  let out = makeHeader(docIdx);
  const sub = SUBSYSTEMS[docIdx % SUBSYSTEMS.length];
  out += `\\pard\\qc\\sb240\\sa160\\f1\\fs36\\b\\cf2 Technical Architecture Review ${docIdx + 1}\\emdash ${sub}\\par\\line\n`;
  out += `\\pard\\qc\\sb0\\sa200\\f3\\fs20\\i\\cf5 Revision 1.${docIdx + 4} \\bullet  Prepared in ${pick(rng, CITIES)} \\bullet  Classification: Internal Engineering\\par\\line\n`;

  for (let sec = 1; sec <= 15; sec++) {
    const topic = pick(rng, SUBSYSTEMS);
    const term1 = pick(rng, TERMS);
    const term2 = pick(rng, TERMS);
    out += `\\pard\\ql\\sb180\\sa90\\li180\\f1\\fs28\\b\\cf7 Section ${sec}. ${topic} Specification\\par\\line\n`;
    out += `\\pard\\qj\\sb60\\sa120\\li360\\ri180\\fi240\\sl280\\pardeftab720\\plain\\f0\\fs24\\cf1 `;
    out += `The ${topic} pipeline enforces {\\b ${term1} }and {\\i ${term2}} across all ingress shards. `;
    out += `Under peak load (p99 \\endash  ${12 + (rng() % 45)}ms, throughput ${220 + (rng() % 680)}k ops/s), `;
    out += `the runtime guarantees {\\b\\ul\\cf4 zero heap drift}\\ulnone  and deterministic state transitions. `;
    out += `Operators configure {\\f2\\fs20\\cf5 \\{max_depth: 64, mode: \\ldblquote strict\\rdblquote\\}} inside `;
    out += `{\\f5\\fs20\\cf6 /etc/cluster\\\\node-${sec}.conf} before rolling upgrades.\\par\\line\n`;

    // Formatted metric table row using \tab
    out += `\\pard\\ql\\sb40\\sa80\\li540\\pardeftab1440\\f2\\fs20\\cf1 `;
    out += `{\\b Metric}\\tab{\\b Baseline}\\tab{\\b Target}\\tab{\\b Delta}\\line\n`;
    for (let r = 0; r < 3; r++) {
      const base = 100 + (rng() % 900);
      const tgt = Math.floor(base / 2) + (rng() % 80);
      out += `stage_${sec}_${r}\\tab ${base} us\\tab{\\cf4 ${tgt} us}\\tab{\\b\\cf2 -${base - tgt} us}\\line\n`;
    }
    out += `\\plain\\f0\\fs22\\cf8 Note: legacy path {\\strike v1-compat}\\strike0  remains deprecated; see {\\i Appendix ${sec}} for O(n\\super 2\\super0 ) bounds and H\\sub 2\\sub0  cooling metrics.\\par\\line\n`;
  }
  out += '}';
  return out;
}

function generateContract(rng, docIdx) {
  let out = makeHeader(docIdx);
  const partyA = COMPANIES[docIdx % COMPANIES.length];
  const partyB = COMPANIES[(docIdx + 1) % COMPANIES.length];
  out += `\\pard\\qc\\sb260\\sa180\\f4\\fs34\\b\\scaps\\cf1 Master Services Agreement \\endash  Contract #MSA-2026-${100 + docIdx}\\par\\line\n`;
  out += `\\pard\\qj\\sb80\\sa140\\li360\\ri360\\plain\\f4\\fs24\\cf1 `;
  out += `This Master Services Agreement (\\ldblquote{\\b Agreement}\\rdblquote ) is entered into between `;
  out += `{\\b\\cf2 ${partyA}} (\\lquote Provider\\rquote ) and {\\b\\cf2 ${partyB}} (\\lquote Client\\rquote ) `;
  out += `for services delivered in ${pick(rng, CITIES)} under governan\\\'e7a and opera\\\'e7\\\'e3o standards.\\par\\line\n`;

  for (let cl = 1; cl <= 17; cl++) {
    out += `\\pard\\ql\\sb160\\sa80\\li360\\fi-360\\f1\\fs26\\b\\cf1 Article ${cl}. {\\ul Obligations and Service Levels}\\ulnone\\par\\line\n`;
    out += `\\pard\\qj\\sb60\\sa120\\li720\\ri360\\fi-180\\pardeftab720\\plain\\f4\\fs22\\cf1 `;
    out += `{\\b ${cl}.1 Scope. }Provider shall deliver {\\i ${pick(rng, TERMS)}} with availability >= 99.${90 + (rng() % 9)}% `;
    out += `measured monthly across production clusters. Any notice of breach must cite section `;
    out += `{\\f2\\fs20\\cf3 \\{clause=${cl}.1, ref=\\\\legal\\\\msa-${docIdx}\\}} in writing within ${10 + (rng() % 20)} business days.\\par\\line\n`;
    out += `{\\b ${cl}.2 Compensation. }Fees denominated in \\u8364 ${1500 + (rng() % 8500)} per billing cycle\\emdash `;
    out += `subject to annual indexation\\emdash are payable net-${30 + (rng() % 15)} days. `;
    out += `{\\cf3\\b Liability Cap: }aggregate damages shall not exceed twelve (12) months of fees paid `;
    out += `(\\bullet  excludes willful misconduct \\bullet  excludes IP indemnification).\\par\\line\n`;
  }
  out += '}';
  return out;
}

function generateInvoice(rng, docIdx) {
  let out = makeHeader(docIdx);
  const vendor = COMPANIES[docIdx % COMPANIES.length];
  const buyer = COMPANIES[(docIdx + 2) % COMPANIES.length];
  const invNum = 42000 + docIdx * 137;
  out += `\\pard\\qr\\sb120\\sa60\\f1\\fs32\\b\\cf2 COMMERCIAL INVOICE #${invNum}\\par\\line\n`;
  out += `\\pard\\ql\\sb60\\sa140\\f3\\fs22\\cf5 Vendor: {\\b\\cf1 ${vendor}}\\line Bill To: {\\b\\cf1 ${buyer}}\\line Currency: EUR (\\u8364 ) \\endash  Location: ${pick(rng, CITIES)}\\par\\line\n`;

  out += `\\pard\\ql\\sb100\\sa60\\li180\\pardeftab1440\\f1\\fs22\\b\\cf2 SKU\\tab Description\\tab Qty\\tab Unit\\tab Total\\par\\line\n`;
  let grandTotal = 0;
  for (let row = 1; row <= 46; row++) {
    const sku = SKUS[(row + docIdx) % SKUS.length];
    const qty = 1 + (rng() % 25);
    const unit = 45 + (rng() % 420);
    const total = qty * unit;
    grandTotal += total;
    const altColor = row % 2 === 0 ? 1 : 5;
    out += `\\pard\\ql\\sb20\\sa40\\li180\\pardeftab1440\\plain\\f2\\fs20\\cf${altColor} `;
    out += `${sku}-${row}\\tab{\\f3\\fs20\\cf1 ${pick(rng, SUBSYSTEMS)} (${pick(rng, TERMS)})}\\tab `;
    out += `${qty}\\tab \\u8364 ${unit}.00\\tab{\\b\\cf4 \\u8364 ${total}.00}\\par\\line\n`;
  }
  const tax = Math.round(grandTotal * 0.12);
  out += `\\pard\\qr\\sb140\\sa60\\ri360\\f1\\fs24\\cf5 Subtotal:\\tab{\\b\\cf1 \\u8364 ${grandTotal}.00}\\line\n`;
  out += `Tax (12%):\\tab{\\i\\cf6 \\u8364 ${tax}.00}\\line\n`;
  out += `{\\b\\ul\\fs28\\cf2 TOTAL DUE:}\\ulnone\\tab{\\b\\fs28\\cf4 \\u8364 ${grandTotal + tax}.00}\\par\\line\n`;
  out += `\\pard\\ql\\sb120\\sa80\\plain\\f0\\fs20\\cf8 Payment memo: include {\\f2 \\{INV:${invNum}\\}} and retain receipt caf\\\'e9/\\\'e0/\\\'e7a\\\'ed archive at \\\\billing\\\\2026.\\par\\line\n`;
  out += '}';
  return out;
}

function generateResearchPaper(rng, docIdx) {
  let out = makeHeader(docIdx);
  out += `\\pard\\qc\\sb240\\sa140\\f0\\fs36\\b\\cf1 Deterministic Parsing of Rich Text Streams (Paper #${docIdx + 1})\\par\\line\n`;
  out += `\\pard\\qj\\sb80\\sa160\\li540\\ri540\\f0\\fs22\\i\\cf5 Abstract\\emdash We evaluate {\\b zero-allocation streaming lexers} and `;
  out += `bounded graphic-state stacks for Microsoft RTF 1.9.1 documents. Across synthetic and production corpora, `;
  out += `nibble-table SIMD scanning reduces branch mispredictions by ${35 + (rng() % 30)}% while maintaining exact UTF-16 surrogate parity.\\par\\line\n`;

  for (let s = 1; s <= 17; s++) {
    out += `\\pard\\ql\\sb160\\sa80\\f1\\fs26\\b\\cf7 ${s}. Experimental Finding on ${pick(rng, SUBSYSTEMS)}\\par\\line\n`;
    out += `\\pard\\qj\\sb40\\sa100\\li240\\ri240\\sl260\\plain\\f0\\fs24\\cf1 `;
    out += `In experiment E\\sub ${s}\\sub0 , the throughput scales as O(N) rather than O(N\\super 2\\super0 ) when `;
    out += `{\\b ${pick(rng, TERMS)}} is paired with {\\i ${pick(rng, TERMS)}}. `;
    out += `Inline code snippet: {\\f5\\fs20\\cf2 fn scan(b: [u8]) -> u64 \\{ if b[0] == \\\\x5c \\{ return 1 \\} 0 \\}}. `;
    out += `Unicode validation confirms BMP \\u9731  and CJK \\u21834  plus Latin accents (\\\'e1, \\\'e9, \\\'ed, \\\'f3, \\\'fa, \\\'e7, \\\'e3, \\\'ea). `;
    out += `Old heuristic {\\strike token-vec-copy}\\strike0  was superseded by single-pass streaming.\\par\\line\n`;
    out += `\\pard\\ql\\sb20\\sa60\\li540\\f3\\fs22\\cf4 \\bullet  Finding ${s}.a: latency ${200 + (rng() % 400)}ns/KiB\\tab{\\cf5 (WASM32 freestanding)}\\line\n`;
    out += `\\bullet  Finding ${s}.b: peak RSS ${1400 + (rng() % 600)} KiB\\tab{\\cf2 (0 heap allocs)}\\par\\line\n`;
  }
  out += '}';
  return out;
}

function main() {
  const rng = makeRng(0x2180cafe);
  const docs = [];
  for (let i = 0; i < 16; i++) {
    const kind = i % 4;
    let rtf;
    if (kind === 0) rtf = generateTechReport(rng, i);
    else if (kind === 1) rtf = generateContract(rng, i);
    else if (kind === 2) rtf = generateInvoice(rng, i);
    else rtf = generateResearchPaper(rng, i);
    docs.push(rtf);
  }

  // Pack length-prefixed (`u32 LE`) binary fixture stream
  const parts = [];
  let totalBytes = 0;
  for (const rtf of docs) {
    const b = Buffer.from(rtf, 'utf8');
    const hdr = Buffer.alloc(4);
    hdr.writeUInt32LE(b.length, 0);
    parts.push(hdr, b);
    totalBytes += 4 + b.length;
  }
  const fixture = Buffer.concat(parts, totalBytes);
  writeFileSync(OUT_PATH, fixture);

  // Independently parse ALL 16 docs using the literal `rtf-parser 0.5.0` JS port
  let hAll = FNV_OFFSET;
  let docCount = 0n;
  let allBlocks = 0n;
  let allTextBytes = 0n;
  let pos = 0;
  while (pos < fixture.length) {
    const docLen = fixture.readUInt32LE(pos);
    pos += 4;
    const slice = fixture.subarray(pos, pos + docLen).toString('utf8');
    pos += docLen;
    const parsed = rustParseDocument(slice);
    const { hd, blockCount, totalTextBytes, fontCnt, colCnt } = hashParsedDoc(parsed);
    if (fontCnt !== 6n || colCnt !== 8n) {
      throw new Error(`Unexpected header counts: fonts=${fontCnt} colors=${colCnt}`);
    }
    hAll = mix(hAll, hd);
    docCount += 1n;
    allBlocks += blockCount;
    allTextBytes += totalTextBytes;
  }
  if (pos !== fixture.length || docCount !== 16n) {
    throw new Error(`Stream framing error pos=${pos}/${fixture.length} docs=${docCount}`);
  }
  let finalHash = mix(mix(mix(hAll, docCount), allBlocks), allTextBytes);
  if (finalHash === REJECTED) finalHash ^= 1n;

  const sha256 = createHash('sha256').update(fixture).digest('hex');
  console.log(`fixture: ${OUT_PATH}`);
  console.log(`bytes:   ${fixture.length} (${(fixture.length / 1024).toFixed(2)} KiB)`);
  console.log(`docs:    ${docCount}`);
  console.log(`blocks:  ${allBlocks}`);
  console.log(`text_b:  ${allTextBytes}`);
  console.log(`sha256:  ${sha256}`);
  console.log(`oracle:  0x${finalHash.toString(16).padStart(16, '0')} (${finalHash.toString(10)})`);
}

main();
