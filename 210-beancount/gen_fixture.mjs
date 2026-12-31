#!/usr/bin/env node
// Deterministic fixture generator + independent wire oracle for 210-beancount.
// Generates _bench/210-beancount/fixture.bin (~230 KiB) — a realistic 1-year
// personal + SaaS company Beancount ledger (~1,400 directives) 100% compatible
// with BOTH `beancount` (Blood v0.1.0) and `beancount-parser 2.6.0` + `rust_decimal 1` (Rust).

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
// Exact BigInt Fixed-Scale Decimal (matching rust_decimal::Decimal & beancount.Decimal)
// ---------------------------------------------------------------------------

function normDec(mantissa, scale) {
  let m = BigInt(mantissa);
  let s = Number(scale);
  if (m === 0n) return { neg: false, scale: 0, lo: 0n, hi: 0n };
  const neg = m < 0n;
  let mag = neg ? -m : m;
  while (s > 0 && mag % 10n === 0n) {
    mag /= 10n;
    s -= 1;
  }
  const MASK64 = 0xffffffffffffffffn;
  return {
    neg,
    scale: s,
    lo: mag & MASK64,
    hi: mag >> 64n,
  };
}

function decFromCents(cents) {
  return normDec(BigInt(cents), 2);
}

function decFromScaled(val, scale) {
  return normDec(BigInt(val), scale);
}

function fmtCents(cents, useComma = false) {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  let wStr = String(whole);
  if (useComma && wStr.length > 3) {
    wStr = wStr.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }
  return `${neg ? '-' : ''}${wStr}.${frac}`;
}

function fmtDate(y, m, d) {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function escapeBeanStr(s) {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit Canonical Fold (exact parity with Blood & Rust)
// ---------------------------------------------------------------------------

const MASK64 = 0xffffffffffffffffn;
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;

const TAG_OPT = 0x11n;
const TAG_INC = 0x12n;
const TAG_TXN = 0x21n;
const TAG_OPEN = 0x22n;
const TAG_CLOSE = 0x23n;
const TAG_COMMODITY = 0x24n;
const TAG_BALANCE = 0x25n;
const TAG_PAD = 0x26n;
const TAG_PRICE = 0x27n;
const TAG_EVENT = 0x28n;
const TAG_POSTING = 0x30n;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldStr(h, s) {
  const b = Buffer.from(s, 'utf8');
  return foldBytes(mix(h, b.length), b);
}

function foldOptStr(h, s) {
  if (s === null || s === undefined) return mix(h, 0n);
  return foldStr(mix(h, 1n), s);
}

function foldDate(h, d) {
  h = mix(h, d.y);
  h = mix(h, d.m);
  return mix(h, d.d);
}

function foldDecimal(h, dec) {
  h = mix(h, dec.neg ? 1n : 0n);
  h = mix(h, dec.scale);
  h = mix(h, dec.lo);
  return mix(h, dec.hi);
}

function foldAmount(h, amt) {
  h = foldDecimal(h, amt.dec);
  return foldStr(h, amt.cur);
}

function hashSetItem(tagConst, s) {
  const p = foldStr(mix(FNV_OFFSET, tagConst), s);
  return mix(p, p >> 32n);
}

function foldStrSet(h, tagConst, set) {
  let cnt = 0n;
  let sum = 0n;
  let xor = 0n;
  for (const s of set) {
    const ih = hashSetItem(tagConst, s);
    sum = (sum + ih) & MASK64;
    xor ^= ih;
    cnt += 1n;
  }
  h = mix(h, cnt);
  h = mix(h, sum);
  return mix(h, xor);
}

function foldMetaMap(h, metaMap) {
  let cnt = 0n;
  let sum = 0n;
  let xor = 0n;
  for (const [k, v] of metaMap.entries()) {
    const kh = foldStr(mix(FNV_OFFSET, 0x6bn), k);
    let vh;
    if (v.kind === 'str') {
      vh = foldStr(mix(FNV_OFFSET, 1n), v.val);
    } else if (v.kind === 'num') {
      vh = foldDecimal(mix(FNV_OFFSET, 2n), v.val);
    } else if (v.kind === 'cur') {
      vh = foldStr(mix(FNV_OFFSET, 3n), v.val);
    } else {
      throw new Error(`Unsupported meta kind: ${v.kind}`);
    }
    const p = mix(mix(FNV_OFFSET, kh), vh);
    const eh = mix(p, p >> 32n);
    sum = (sum + eh) & MASK64;
    xor ^= eh;
    cnt += 1n;
  }
  h = mix(h, cnt);
  h = mix(h, sum);
  return { h: mix(h, xor), count: cnt };
}

// ---------------------------------------------------------------------------
// Realistic 1-Year Personal + SaaS Ledger Generator (~1,400 directives, ~230 KiB)
// ---------------------------------------------------------------------------

const DAYS_IN_MONTH = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

const ACCOUNTS_OPEN = [
  ['Assets:Bank:Checking', ['USD', 'BRL'], 'STRICT'],
  ['Assets:Bank:Savings', ['USD'], 'STRICT'],
  ['Assets:Bank:Wise', ['USD', 'EUR', 'BRL'], 'STRICT'],
  ['Assets:Brokerage:Vanguard', ['VTI', 'VXUS', 'BND', 'USD'], 'FIFO'],
  ['Assets:Brokerage:Crypto', ['BTC', 'ETH', 'USD'], 'FIFO'],
  ['Assets:AccountsReceivable:Stripe', ['USD'], null],
  ['Assets:Cash:Wallet', ['BRL', 'USD'], null],
  ['Liabilities:CreditCard:Sapphire', ['USD'], null],
  ['Liabilities:CreditCard:Nubank', ['BRL'], null],
  ['Liabilities:Taxes:Estimated', ['USD'], null],
  ['Equity:Opening-Balances', [], null],
  ['Equity:Retained-Earnings', [], null],
  ['Income:SaaS:Subscriptions', ['USD'], null],
  ['Income:Affiliate:Amazon', ['USD'], null],
  ['Income:Affiliate:Shopee', ['BRL'], null],
  ['Income:Affiliate:MercadoLivre', ['BRL'], null],
  ['Income:Dividends:Vanguard', ['USD'], null],
  ['Income:Interest:Savings', ['USD'], null],
  ['Expenses:Cloud:Cloudflare', ['USD'], null],
  ['Expenses:Cloud:AWS', ['USD'], null],
  ['Expenses:Cloud:Hetzner', ['EUR'], null],
  ['Expenses:Marketing:MetaAds', ['USD'], null],
  ['Expenses:Marketing:GoogleAds', ['USD'], null],
  ['Expenses:Software:Tools', ['USD'], null],
  ['Expenses:Food:Groceries', ['USD', 'BRL'], null],
  ['Expenses:Food:Restaurants', ['USD', 'BRL'], null],
  ['Expenses:Housing:Rent', ['BRL'], null],
  ['Expenses:Housing:Utilities', ['BRL'], null],
  ['Expenses:Travel:Flights', ['USD', 'BRL'], null],
  ['Expenses:Travel:Hotels', ['USD', 'BRL'], null],
  ['Expenses:Fees:Bank', ['USD', 'BRL'], null],
  ['Expenses:Fees:Stripe', ['USD'], null],
  ['Expenses:Taxes:Federal', ['USD'], null],
  ['Expenses:Taxes:State', ['BRL'], null],
  ['Expenses:Equipment:Hardware', ['USD'], null],
  ['Expenses:Temp:CampaignQ1', ['USD'], null],
];

const COMMODITIES = [
  ['USD', 'US Dollar', 'CASH'],
  ['BRL', 'Brazilian Real', 'CASH'],
  ['EUR', 'Euro', 'CASH'],
  ['VTI', 'Vanguard Total Stock Market ETF', 'ETF'],
  ['VXUS', 'Vanguard Total Intl Stock ETF', 'ETF'],
  ['BND', 'Vanguard Total Bond Market ETF', 'ETF'],
  ['BTC', 'Bitcoin', 'CRYPTO'],
  ['ETH', 'Ethereum', 'CRYPTO'],
];

const PAYEES_EXPENSE = [
  ['Cloudflare Inc', 'Workers & D1 usage', 'Expenses:Cloud:Cloudflare', 'USD', 'infra'],
  ['Amazon Web Services', 'Compute & S3 storage', 'Expenses:Cloud:AWS', 'USD', 'infra'],
  ['Meta Platforms', 'Lead campaign spend', 'Expenses:Marketing:MetaAds', 'USD', 'ads'],
  ['Google Ads', 'Search acquisition', 'Expenses:Marketing:GoogleAds', 'USD', 'ads'],
  ['GitHub "Enterprise"', 'CI minutes & seats', 'Expenses:Software:Tools', 'USD', 'saas'],
  ['Linear App', 'Issue tracking plan', 'Expenses:Software:Tools', 'USD', 'saas'],
  ['Whole Foods Market', 'Weekly groceries', 'Expenses:Food:Groceries', 'USD', 'living'],
  ['Pao de Acucar', 'Supermercado semanal', 'Expenses:Food:Groceries', 'BRL', 'living'],
  ['Outback Steakhouse', 'Team dinner', 'Expenses:Food:Restaurants', 'BRL', 'dining'],
  ['Blue Bottle Coffee', 'Morning espresso', 'Expenses:Food:Restaurants', 'USD', 'dining'],
  ['LATAM Airlines', 'Flight booking', 'Expenses:Travel:Flights', 'BRL', 'travel'],
  ['Apple Store', 'Workstation accessories', 'Expenses:Equipment:Hardware', 'USD', 'gear'],
];

const PAYEES_INCOME = [
  ['Stripe Payouts', 'SaaS MRR settlement', 'Income:SaaS:Subscriptions', 'USD', 'saas-rev'],
  ['Amazon Associates', 'Affiliate commission batch', 'Income:Affiliate:Amazon', 'USD', 'aff-rev'],
  ['Shopee Brasil', 'Comissao afiliado mensal', 'Income:Affiliate:Shopee', 'BRL', 'aff-rev'],
  ['Mercado Livre', 'Repasse programa afiliados', 'Income:Affiliate:MercadoLivre', 'BRL', 'aff-rev'],
];

function buildFixtureAndOracle() {
  const rng = makeRng(0x210b_ea4c);
  const lines = [];
  const options = [];
  const includes = [];
  const directives = [];
  const tagStack = new Set();

  // Track running balances in integer cents for Assets:Bank:Checking (USD) and Assets:Bank:Wise (BRL)
  // so balance assertions in fixture.bin are genuinely accurate!
  let checkingUsdCents = 0;
  let wiseBrlCents = 0;
  let vtiShares = 0;

  function addOption(name, value) {
    lines.push(`option "${escapeBeanStr(name)}" "${escapeBeanStr(value)}"`);
    options.push({ name, value });
  }

  function addInclude(path) {
    lines.push(`include "${escapeBeanStr(path)}"`);
    includes.push(path);
  }

  function addPlugin(name, cfg = null) {
    if (cfg !== null) {
      lines.push(`plugin "${escapeBeanStr(name)}" "${escapeBeanStr(cfg)}"`);
    } else {
      lines.push(`plugin "${escapeBeanStr(name)}"`);
    }
  }

  function addPushTag(tag) {
    lines.push(`pushtag #${tag}`);
    tagStack.add(tag);
  }

  function addPopTag(tag) {
    lines.push(`poptag #${tag}`);
    tagStack.delete(tag);
  }

  function emitMetaLines(metaMap, indent) {
    for (const [k, v] of metaMap.entries()) {
      if (v.kind === 'str') {
        lines.push(`${indent}${k}: "${escapeBeanStr(v.val)}"`);
      } else if (v.kind === 'num') {
        lines.push(`${indent}${k}: ${v.raw}`);
      } else if (v.kind === 'cur') {
        lines.push(`${indent}${k}: ${v.val}`);
      }
    }
  }

  // Header
  lines.push(';; -*- mode: org; mode: beancount; -*-');
  lines.push(';; Deterministic 1-Year Personal & SaaS Accounting Ledger (FY 2026)');
  lines.push('* Options & Plugins');
  addOption('title', 'Nerd SaaS & Personal Ledger "2026"');
  addOption('operating_currency', 'USD');
  addOption('operating_currency', 'BRL');
  addOption('operating_currency', 'EUR');
  addOption('booking_method', 'STRICT');
  addPlugin('beancount.plugins.auto_accounts');
  addPlugin('beancount.plugins.leafonly');
  addInclude('ledgers/2026/chart.beancount');
  addInclude('ledgers/2026/prices-archive.beancount');
  lines.push('');

  // Commodities (8)
  lines.push('* Commodities');
  for (const [sym, title, cls] of COMMODITIES) {
    const date = { y: 2026, m: 1, d: 1 };
    const meta = new Map([
      ['name', { kind: 'str', val: title }],
      ['asset-class', { kind: 'str', val: cls }],
    ]);
    lines.push(`${fmtDate(date.y, date.m, date.d)} commodity ${sym}`);
    emitMetaLines(meta, '  ');
    directives.push({ kind: 'commodity', date, currency: sym, meta });
  }
  lines.push('');

  // Account Opens (36)
  lines.push('* Chart of Accounts');
  for (let i = 0; i < ACCOUNTS_OPEN.length; i++) {
    const [acc, curs, booking] = ACCOUNTS_OPEN[i];
    const date = { y: 2026, m: 1, d: 1 };
    const parts = [`${fmtDate(date.y, date.m, date.d)} open ${acc}`];
    if (curs.length > 0) parts.push(curs.join(', '));
    if (booking !== null) parts.push(`"${booking}"`);
    lines.push(parts.join(' '));
    const meta = new Map();
    if (i % 4 === 0) {
      meta.set('owner', { kind: 'str', val: 'corp-treasury' });
      meta.set('tier', { kind: 'num', raw: String(1 + (i % 3)), val: decFromScaled(1 + (i % 3), 0) });
      emitMetaLines(meta, '  ');
    }
    directives.push({
      kind: 'open',
      date,
      account: acc,
      currencies: new Set(curs),
      booking,
      meta,
    });
  }
  lines.push('');

  // Initial Pad & Opening Balance Assertions
  lines.push('* Opening Balances');
  {
    const d1 = { y: 2026, m: 1, d: 1 };
    lines.push(`${fmtDate(d1.y, d1.m, d1.d)} pad Assets:Bank:Checking Equity:Opening-Balances`);
    directives.push({
      kind: 'pad',
      date: d1,
      account: 'Assets:Bank:Checking',
      source: 'Equity:Opening-Balances',
      meta: new Map(),
    });
    lines.push(`${fmtDate(d1.y, d1.m, d1.d)} pad Assets:Bank:Wise Equity:Opening-Balances`);
    directives.push({
      kind: 'pad',
      date: d1,
      account: 'Assets:Bank:Wise',
      source: 'Equity:Opening-Balances',
      meta: new Map(),
    });

    const d2 = { y: 2026, m: 1, d: 2 };
    checkingUsdCents = 5000000; // 50,000.00 USD
    wiseBrlCents = 12000000;    // 120,000.00 BRL
    lines.push(`${fmtDate(d2.y, d2.m, d2.d)} balance Assets:Bank:Checking  50,000.00 USD`);
    directives.push({
      kind: 'balance',
      date: d2,
      account: 'Assets:Bank:Checking',
      amount: { dec: decFromCents(checkingUsdCents), cur: 'USD' },
      tolerance: null,
      meta: new Map(),
    });
    lines.push(`${fmtDate(d2.y, d2.m, d2.d)} balance Assets:Bank:Wise  120,000.00 ~ 0.01 BRL`);
    directives.push({
      kind: 'balance',
      date: d2,
      account: 'Assets:Bank:Wise',
      amount: { dec: decFromCents(wiseBrlCents), cur: 'BRL' },
      tolerance: decFromCents(1),
      meta: new Map(),
    });
  }
  lines.push('');

  // Quarterly & Monthly Ledger Entries across 12 months (2026-01 to 2026-12)
  let txnSeq = 0;
  let vtiPriceCents = 26500;
  let usdBrlCents = 515;
  let eurUsdCents = 109;
  let btcUsdCents = 6400000;

  for (let month = 1; month <= 12; month++) {
    const quarter = Math.ceil(month / 3);
    const qTag = `q${quarter}-2026`;
    const mTag = `m${String(month).padStart(2, '0')}`;
    lines.push(`* 2026-${String(month).padStart(2, '0')} Ledger`);

    if (month === 1 || month === 4 || month === 7 || month === 10) {
      addPushTag(qTag);
    }
    addPushTag(mTag);

    const maxDay = DAYS_IN_MONTH[month];

    // Monthly Location/Milestone Event
    {
      const evDate = { y: 2026, m: month, d: 1 };
      const cities = ['Sao Paulo', 'Florianopolis', 'Curitiba', 'Austin, "TX"'];
      const city = cities[(month - 1) % cities.length];
      lines.push(`${fmtDate(evDate.y, evDate.m, evDate.d)} event "location" "${escapeBeanStr(city)}"`);
      directives.push({ kind: 'event', date: evDate, name: 'location', value: city, meta: new Map() });
    }

    // Weekly market price updates (4 per month * 3 assets = 12/month -> 144 price directives)
    for (let w = 0; w < 4; w++) {
      const pDay = Math.min(maxDay, 3 + w * 7);
      const pDate = { y: 2026, m: month, d: pDay };
      vtiPriceCents += ((rng() % 501) - 240);
      usdBrlCents += ((rng() % 15) - 7);
      btcUsdCents += ((rng() % 200001) - 95000);
      eurUsdCents += ((rng() % 5) - 2);

      const priceEntries = [
        ['VTI', vtiPriceCents, 'USD'],
        ['USD', usdBrlCents, 'BRL'],
        ['BTC', btcUsdCents, 'USD'],
      ];
      for (const [sym, pCents, qCur] of priceEntries) {
        lines.push(`${fmtDate(pDate.y, pDate.m, pDate.d)} price ${sym}  ${fmtCents(pCents, true)} ${qCur}`);
        directives.push({
          kind: 'price',
          date: pDate,
          currency: sym,
          amount: { dec: decFromCents(pCents), cur: qCur },
          meta: new Map(),
        });
      }
    }

    // 100 diverse transactions per month (1,200 total transactions across the year, ~1,429 directives!)
    for (let k = 0; k < 100; k++) {
      txnSeq += 1;
      const day = 2 + (k % (maxDay - 2));
      const date = { y: 2026, m: month, d: day };
      const kindRoll = k % 12;

      const tags = new Set(tagStack);
      const links = new Set();
      const dirMeta = new Map();
      const postings = [];

      let flag = '*';
      let payee = null;
      let narration = '';

      if (kindRoll === 0) {
        // SaaS / Affiliate Income with split fees (3 postings)
        const [pName, pDesc, incAcc, cur, tName] = pick(rng, PAYEES_INCOME);
        payee = pName;
        narration = `${pDesc} #${txnSeq}`;
        tags.add(tName);
        links.add(`payout-2026-${txnSeq}`);
        const gross = 50000 + (rng() % 450000);
        const fee = Math.floor(gross * 3 / 100);
        const net = gross - fee;
        const bankAcc = cur === 'USD' ? 'Assets:Bank:Checking' : 'Assets:Bank:Wise';
        const feeAcc = cur === 'USD' ? 'Expenses:Fees:Stripe' : 'Expenses:Fees:Bank';
        if (cur === 'USD') checkingUsdCents += net;
        else wiseBrlCents += net;

        dirMeta.set('batch', { kind: 'str', val: `B-${month}-${txnSeq}` });
        dirMeta.set('settlement-currency', { kind: 'cur', val: cur });

        postings.push({
          flag: null,
          account: bankAcc,
          amount: { dec: decFromCents(net), cur, raw: `${fmtCents(net, true)} ${cur}` },
          cost: null,
          price: null,
          meta: new Map([['cleared-id', { kind: 'num', raw: String(txnSeq), val: decFromScaled(txnSeq, 0) }]]),
        });
        postings.push({
          flag: null,
          account: feeAcc,
          amount: { dec: decFromCents(fee), cur, raw: `${fmtCents(fee, false)} ${cur}` },
          cost: null,
          price: null,
          meta: new Map(),
        });
        postings.push({
          flag: null,
          account: incAcc,
          amount: { dec: decFromCents(-gross), cur, raw: `${fmtCents(-gross, true)} ${cur}` },
          cost: null,
          price: null,
          meta: new Map(),
        });
      } else if (kindRoll === 1) {
        // ETF Investment purchase with CostSpec `{amount, date}` + unit price `@`
        payee = 'Vanguard Brokerage';
        narration = `ETF lot purchase ${txnSeq}`;
        tags.add('investing');
        links.add(`trade.${txnSeq}`);
        const shares = 2 + (rng() % 18);
        const unitCostCents = vtiPriceCents;
        const totalCostCents = shares * unitCostCents;
        const marketPriceCents = unitCostCents + 125;
        checkingUsdCents -= totalCostCents;
        vtiShares += shares;

        const costObj = (k % 24 === 1)
          ? { amount: { dec: decFromCents(unitCostCents), cur: 'USD', raw: `${fmtCents(unitCostCents, false)} USD` }, date, order: 'amt_date' }
          : { amount: { dec: decFromCents(unitCostCents), cur: 'USD', raw: `${fmtCents(unitCostCents, false)} USD` }, date, order: 'date_amt' };

        postings.push({
          flag: null,
          account: 'Assets:Brokerage:Vanguard',
          amount: { dec: decFromScaled(shares, 0), cur: 'VTI', raw: `${shares} VTI` },
          cost: costObj,
          price: { kind: 'unit', amount: { dec: decFromCents(marketPriceCents), cur: 'USD', raw: `${fmtCents(marketPriceCents, false)} USD` } },
          meta: new Map([['lot-strategy', { kind: 'str', val: 'FIFO' }]]),
        });
        postings.push({
          flag: null,
          account: 'Assets:Bank:Checking',
          amount: { dec: decFromCents(-totalCostCents), cur: 'USD', raw: `${fmtCents(-totalCostCents, true)} USD` },
          cost: null,
          price: null,
          meta: new Map(),
        });
      } else if (kindRoll === 2) {
        // FX Conversion with `@` unit price OR `@@` total price + elided leg
        payee = 'Wise Transfer';
        narration = `FX conversion USD/BRL #${txnSeq}`;
        tags.add('fx');
        const usdCents = (100 + (rng() % 900)) * 100; // whole USD * 100
        const rateCents = 500 + (rng() % 40);          // e.g. 5.15
        const brlCents = Math.floor((usdCents * rateCents) / 100);
        checkingUsdCents -= usdCents;
        wiseBrlCents += brlCents;

        const useTotal = (txnSeq % 2 === 0);
        postings.push({
          flag: null,
          account: 'Assets:Bank:Wise',
          amount: { dec: decFromCents(brlCents), cur: 'BRL', raw: `${fmtCents(brlCents, true)} BRL` },
          cost: null,
          price: useTotal
            ? { kind: 'total', amount: { dec: decFromCents(usdCents), cur: 'USD', raw: `${fmtCents(usdCents, true)} USD` } }
            : { kind: 'unit', amount: { dec: decFromScaled(20, 2), cur: 'USD', raw: '0.20 USD' } },
          meta: new Map(),
        });
        if (useTotal) {
          postings.push({
            flag: null,
            account: 'Assets:Bank:Checking',
            amount: { dec: decFromCents(-usdCents), cur: 'USD', raw: `${fmtCents(-usdCents, true)} USD` },
            cost: null,
            price: null,
            meta: new Map(),
          });
        } else {
          // Adjust checkingUsdCents to match exact 0.20 USD * brlCents / 100
          checkingUsdCents += usdCents;
          const exactUsdScaled = BigInt(brlCents) * 20n; // scale 4
          // Keep checkingUsdCents clean by making brlCents divisible by 5 (exact cents)
          const cleanBrl = brlCents - (brlCents % 5);
          wiseBrlCents += (cleanBrl - brlCents);
          const cleanUsd = cleanBrl / 5;
          checkingUsdCents -= cleanUsd;
          postings[0].amount = { dec: decFromCents(cleanBrl), cur: 'BRL', raw: `${fmtCents(cleanBrl, true)} BRL` };
          postings.push({
            flag: null,
            account: 'Assets:Bank:Checking',
            amount: { dec: decFromCents(-cleanUsd), cur: 'USD', raw: `${fmtCents(-cleanUsd, true)} USD` },
            cost: null,
            price: null,
            meta: new Map(),
          });
          void exactUsdScaled;
        }
      } else if (kindRoll === 3) {
        // Arithmetic expression transaction with parentheses, commas, *, /, +, -
        const [pName, pDesc, expAcc, cur, tName] = pick(rng, PAYEES_EXPENSE);
        flag = (txnSeq % 5 === 0) ? '!' : '*';
        payee = pName;
        narration = `${pDesc} split ${txnSeq}`;
        tags.add(tName);
        const baseA = (20 + (rng() % 180)) * 100; // exact dollars in cents
        const baseB = (10 + (rng() % 90)) * 100;
        const mult = 2 + (rng() % 3);
        const divBy = pick(rng, [2, 4, 5]);
        // Ensure exact integer cents: ((baseA + baseB) * mult) divisible by divBy
        const adjBaseA = baseA - ((baseA + baseB) % (divBy * 100));
        const finalCents = ((adjBaseA + baseB) * mult) / divBy;
        const rawExpr = `(${fmtCents(adjBaseA, true)} + ${fmtCents(baseB, false)}) * ${mult} / ${divBy} ${cur}`;

        const bankAcc = cur === 'USD' ? 'Assets:Bank:Checking' : 'Assets:Bank:Wise';
        if (cur === 'USD') checkingUsdCents -= finalCents;
        else wiseBrlCents -= finalCents;

        dirMeta.set('formula', { kind: 'str', val: 'split-allocation' });
        dirMeta.set('divisor', { kind: 'num', raw: String(divBy), val: decFromScaled(divBy, 0) });

        postings.push({
          flag: '*',
          account: expAcc,
          amount: { dec: decFromCents(finalCents), cur, raw: rawExpr },
          cost: null,
          price: null,
          meta: new Map(),
        });
        postings.push({
          flag: null,
          account: bankAcc,
          amount: null, // auto-elided!
          cost: null,
          price: null,
          meta: new Map(),
        });
      } else if (kindRoll === 4) {
        // Multi-posting split expense (4-5 postings: cloud + software + marketing + tax + card)
        flag = (txnSeq % 3 === 0) ? null : '*'; // exercises `txn` keyword!
        payee = null; // narration-only!
        narration = `Monthly operating bundle #${txnSeq}`;
        tags.add('ops');
        links.add(`bundle-${txnSeq}`);
        const c1 = 1500 + (rng() % 12000);
        const c2 = 1200 + (rng() % 8000);
        const c3 = 2000 + (rng() % 15000);
        const c4 = 500 + (rng() % 4000);
        const total = c1 + c2 + c3 + c4;
        checkingUsdCents -= total;

        postings.push({
          flag: null,
          account: 'Expenses:Cloud:Cloudflare',
          amount: { dec: decFromCents(c1), cur: 'USD', raw: `${fmtCents(c1, false)} USD` },
          cost: null,
          price: null,
          meta: new Map(),
        });
        postings.push({
          flag: null,
          account: 'Expenses:Software:Tools',
          amount: { dec: decFromCents(c2), cur: 'USD', raw: `${fmtCents(c2, false)} USD` },
          cost: null,
          price: null,
          meta: new Map(),
        });
        postings.push({
          flag: null,
          account: 'Expenses:Marketing:MetaAds',
          amount: { dec: decFromCents(c3), cur: 'USD', raw: `${fmtCents(c3, false)} USD` },
          cost: null,
          price: null,
          meta: new Map(),
        });
        postings.push({
          flag: null,
          account: 'Expenses:Taxes:Federal',
          amount: { dec: decFromCents(c4), cur: 'USD', raw: `${fmtCents(c4, false)} USD` },
          cost: null,
          price: null,
          meta: new Map(),
        });
        postings.push({
          flag: null,
          account: 'Assets:Bank:Checking',
          amount: { dec: decFromCents(-total), cur: 'USD', raw: `${fmtCents(-total, true)} USD` },
          cost: null,
          price: null,
          meta: new Map(),
        });
      } else {
        // Standard 2- or 3-posting everyday expense/transfer
        const [pName, pDesc, expAcc, cur, tName] = pick(rng, PAYEES_EXPENSE);
        payee = pName;
        narration = `${pDesc} (${txnSeq})`;
        if (txnSeq % 2 === 0) tags.add(tName);
        if (txnSeq % 3 === 0) links.add(`rcpt-${month}-${txnSeq}`);
        const amtCents = 450 + (rng() % 45000);
        const bankAcc = cur === 'USD' ? 'Assets:Bank:Checking' : 'Assets:Bank:Wise';
        if (cur === 'USD') checkingUsdCents -= amtCents;
        else wiseBrlCents -= amtCents;

        if (txnSeq % 7 === 0) {
          dirMeta.set('receipt', { kind: 'str', val: `docs/2026/${month}/r-${txnSeq}.pdf` });
        }
        const elideSecond = (txnSeq % 2 === 1);
        postings.push({
          flag: (txnSeq % 11 === 0) ? '!' : null,
          account: expAcc,
          amount: { dec: decFromCents(amtCents), cur, raw: `${fmtCents(amtCents, amtCents >= 100000)} ${cur}` },
          cost: null,
          price: null,
          meta: (txnSeq % 9 === 0) ? new Map([['category', { kind: 'str', val: tName }]]) : new Map(),
        });
        postings.push({
          flag: null,
          account: bankAcc,
          amount: elideSecond ? null : { dec: decFromCents(-amtCents), cur, raw: `${fmtCents(-amtCents, amtCents >= 100000)} ${cur}` },
          cost: null,
          price: null,
          meta: new Map(),
        });
      }

      // Emit transaction text
      const hdr = [fmtDate(date.y, date.m, date.d), flag === null ? 'txn' : flag];
      if (payee !== null) {
        hdr.push(`"${escapeBeanStr(payee)}"`, `"${escapeBeanStr(narration)}"`);
      } else {
        hdr.push(`"${escapeBeanStr(narration)}"`);
      }
      // Emit only inline tags (not already in tagStack, to test both stack + inline union!)
      for (const tg of tags) {
        if (!tagStack.has(tg)) hdr.push(`#${tg}`);
      }
      for (const lk of links) {
        hdr.push(`^${lk}`);
      }
      lines.push(hdr.join(' '));
      emitMetaLines(dirMeta, '  ');

      for (const p of postings) {
        const pf = p.flag ? `${p.flag} ` : '';
        let pline = `  ${pf}${p.account}`;
        if (p.amount !== null) {
          pline += `  ${p.amount.raw}`;
          if (p.cost !== null) {
            if (p.cost.order === 'amt_date') {
              pline += ` {${p.cost.amount.raw}, ${fmtDate(p.cost.date.y, p.cost.date.m, p.cost.date.d)}}`;
            } else {
              pline += ` {${fmtDate(p.cost.date.y, p.cost.date.m, p.cost.date.d)}, ${p.cost.amount.raw}}`;
            }
          }
          if (p.price !== null) {
            const sym = p.price.kind === 'unit' ? '@' : '@@';
            pline += ` ${sym} ${p.price.amount.raw}`;
          }
        }
        lines.push(pline);
        emitMetaLines(p.meta, '    ');
      }

      directives.push({
        kind: 'transaction',
        date,
        flag,
        payee,
        narration,
        tags,
        links,
        meta: dirMeta,
        postings,
      });
    }

    // End-of-month balance assertions (2 per month -> 24)
    {
      const bDate = { y: 2026, m: month, d: maxDay };
      lines.push(`${fmtDate(bDate.y, bDate.m, bDate.d)} balance Assets:Bank:Checking  ${fmtCents(checkingUsdCents, true)} USD`);
      directives.push({
        kind: 'balance',
        date: bDate,
        account: 'Assets:Bank:Checking',
        amount: { dec: decFromCents(checkingUsdCents), cur: 'USD' },
        tolerance: null,
        meta: new Map(),
      });
      lines.push(`${fmtDate(bDate.y, bDate.m, bDate.d)} balance Assets:Brokerage:Vanguard  ${vtiShares} VTI`);
      directives.push({
        kind: 'balance',
        date: bDate,
        account: 'Assets:Brokerage:Vanguard',
        amount: { dec: decFromScaled(vtiShares, 0), cur: 'VTI' },
        tolerance: null,
        meta: new Map(),
      });
    }

    addPopTag(mTag);
    if (month === 3 || month === 6 || month === 9 || month === 12) {
      addPopTag(qTag);
    }
    lines.push('');
  }

  // Close temporary Q1 campaign account at year-end
  {
    const cDate = { y: 2026, m: 12, d: 31 };
    const cMeta = new Map([['reason', { kind: 'str', val: 'campaign-completed' }]]);
    lines.push(`${fmtDate(cDate.y, cDate.m, cDate.d)} close Expenses:Temp:CampaignQ1`);
    emitMetaLines(cMeta, '  ');
    directives.push({ kind: 'close', date: cDate, account: 'Expenses:Temp:CampaignQ1', meta: cMeta });
  }

  const text = lines.join('\n') + '\n';
  const buf = Buffer.from(text, 'utf8');

  // Compute canonical FNV-1a 64-bit oracle checksum
  let hOpts = FNV_OFFSET;
  let optCount = 0n;
  for (const o of options) {
    hOpts = mix(hOpts, TAG_OPT);
    hOpts = foldStr(hOpts, o.name);
    hOpts = foldStr(hOpts, o.value);
    optCount += 1n;
  }

  let hIncs = FNV_OFFSET;
  let incCount = 0n;
  for (const p of includes) {
    hIncs = mix(hIncs, TAG_INC);
    hIncs = foldStr(hIncs, p);
    incCount += 1n;
  }

  let hDirs = FNV_OFFSET;
  let dirCount = 0n;
  let totalPostings = 0n;
  let totalMetas = 0n;

  for (const d of directives) {
    dirCount += 1n;
    if (d.kind === 'transaction') {
      hDirs = mix(hDirs, TAG_TXN);
      hDirs = foldDate(hDirs, d.date);
      hDirs = mix(hDirs, d.flag ? d.flag.charCodeAt(0) : 0);
      hDirs = foldOptStr(hDirs, d.payee);
      hDirs = foldOptStr(hDirs, d.narration);
      hDirs = foldStrSet(hDirs, 0x54n, d.tags);
      hDirs = foldStrSet(hDirs, 0x4cn, d.links);
      const dm = foldMetaMap(hDirs, d.meta);
      hDirs = dm.h;
      totalMetas += dm.count;

      for (const p of d.postings) {
        totalPostings += 1n;
        hDirs = mix(hDirs, TAG_POSTING);
        hDirs = mix(hDirs, p.flag ? p.flag.charCodeAt(0) : 0);
        hDirs = foldStr(hDirs, p.account);
        if (p.amount !== null) {
          hDirs = mix(hDirs, 1n);
          hDirs = foldAmount(hDirs, p.amount);
        } else {
          hDirs = mix(hDirs, 0n);
        }
        if (p.cost !== null) {
          hDirs = mix(hDirs, 1n);
          if (p.cost.amount !== null) {
            hDirs = mix(hDirs, 1n);
            hDirs = foldAmount(hDirs, p.cost.amount);
          } else {
            hDirs = mix(hDirs, 0n);
          }
          if (p.cost.date !== null) {
            hDirs = mix(hDirs, 1n);
            hDirs = foldDate(hDirs, p.cost.date);
          } else {
            hDirs = mix(hDirs, 0n);
          }
        } else {
          hDirs = mix(hDirs, 0n);
        }
        if (p.price !== null) {
          hDirs = mix(hDirs, 1n);
          hDirs = mix(hDirs, p.price.kind === 'unit' ? 1n : 2n);
          hDirs = foldAmount(hDirs, p.price.amount);
        } else {
          hDirs = mix(hDirs, 0n);
        }
        const pm = foldMetaMap(hDirs, p.meta);
        hDirs = pm.h;
        totalMetas += pm.count;
      }
      hDirs = mix(hDirs, d.postings.length);
    } else if (d.kind === 'open') {
      hDirs = mix(hDirs, TAG_OPEN);
      hDirs = foldDate(hDirs, d.date);
      hDirs = foldStr(hDirs, d.account);
      hDirs = foldStrSet(hDirs, 0x43n, d.currencies);
      hDirs = foldOptStr(hDirs, d.booking);
      const dm = foldMetaMap(hDirs, d.meta);
      hDirs = dm.h;
      totalMetas += dm.count;
    } else if (d.kind === 'close') {
      hDirs = mix(hDirs, TAG_CLOSE);
      hDirs = foldDate(hDirs, d.date);
      hDirs = foldStr(hDirs, d.account);
      const dm = foldMetaMap(hDirs, d.meta);
      hDirs = dm.h;
      totalMetas += dm.count;
    } else if (d.kind === 'commodity') {
      hDirs = mix(hDirs, TAG_COMMODITY);
      hDirs = foldDate(hDirs, d.date);
      hDirs = foldStr(hDirs, d.currency);
      const dm = foldMetaMap(hDirs, d.meta);
      hDirs = dm.h;
      totalMetas += dm.count;
    } else if (d.kind === 'balance') {
      hDirs = mix(hDirs, TAG_BALANCE);
      hDirs = foldDate(hDirs, d.date);
      hDirs = foldStr(hDirs, d.account);
      hDirs = foldAmount(hDirs, d.amount);
      if (d.tolerance !== null) {
        hDirs = mix(hDirs, 1n);
        hDirs = foldDecimal(hDirs, d.tolerance);
      } else {
        hDirs = mix(hDirs, 0n);
      }
      const dm = foldMetaMap(hDirs, d.meta);
      hDirs = dm.h;
      totalMetas += dm.count;
    } else if (d.kind === 'pad') {
      hDirs = mix(hDirs, TAG_PAD);
      hDirs = foldDate(hDirs, d.date);
      hDirs = foldStr(hDirs, d.account);
      hDirs = foldStr(hDirs, d.source);
      const dm = foldMetaMap(hDirs, d.meta);
      hDirs = dm.h;
      totalMetas += dm.count;
    } else if (d.kind === 'price') {
      hDirs = mix(hDirs, TAG_PRICE);
      hDirs = foldDate(hDirs, d.date);
      hDirs = foldStr(hDirs, d.currency);
      hDirs = foldAmount(hDirs, d.amount);
      const dm = foldMetaMap(hDirs, d.meta);
      hDirs = dm.h;
      totalMetas += dm.count;
    } else if (d.kind === 'event') {
      hDirs = mix(hDirs, TAG_EVENT);
      hDirs = foldDate(hDirs, d.date);
      hDirs = foldStr(hDirs, d.name);
      hDirs = foldStr(hDirs, d.value);
      const dm = foldMetaMap(hDirs, d.meta);
      hDirs = dm.h;
      totalMetas += dm.count;
    }
  }

  let h = mix(FNV_OFFSET, hOpts);
  h = mix(h, optCount);
  h = mix(h, hIncs);
  h = mix(h, incCount);
  h = mix(h, hDirs);
  h = mix(h, dirCount);
  h = mix(h, totalPostings);
  h = mix(h, totalMetas);
  if (h === REJECTED) h ^= 1n;

  const counts = {};
  for (const d of directives) {
    counts[d.kind] = (counts[d.kind] || 0) + 1;
  }

  return {
    buf,
    checksum: h,
    stats: {
      bytes: buf.length,
      options: Number(optCount),
      includes: Number(incCount),
      directives: Number(dirCount),
      postings: Number(totalPostings),
      metas: Number(totalMetas),
      counts,
    },
  };
}

const r1 = buildFixtureAndOracle();
const r2 = buildFixtureAndOracle();
const sha1 = createHash('sha256').update(r1.buf).digest('hex');
const sha2 = createHash('sha256').update(r2.buf).digest('hex');
if (sha1 !== sha2 || r1.checksum !== r2.checksum) {
  throw new Error('Determinism check FAILED!');
}

writeFileSync(OUT_PATH, r1.buf);
console.log(JSON.stringify({
  out: OUT_PATH,
  bytes: r1.stats.bytes,
  kib: Number((r1.stats.bytes / 1024).toFixed(2)),
  sha256: sha1,
  checksum_hex: `0x${r1.checksum.toString(16).padStart(16, '0')}`,
  checksum_dec: r1.checksum.toString(10),
  stats: r1.stats,
}, null, 2));
