#!/usr/bin/env node
// Deterministic RFC 4120 Kerberos v5 ASN.1/DER benchmark fixture generator & oracle.
// Zero Math.random(), zero wall-clock reads (Mulberry32 PRNG).
// Generates 504 Kerberos v5 wire messages (~220-250 KiB) covering:
//   AS-REQ (72), AS-REP (72), TGS-REQ (72), TGS-REP (72),
//   AP-REQ (72), AP-REP (72), KRB-ERROR (72)
// 100% canonical DER and 100% deserializable by picky-krb 0.14.0 + picky-asn1-der 0.5.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// ---------------------------------------------------------------------------
// Deterministic Mulberry32 PRNG
// ---------------------------------------------------------------------------

function makeRng(seed) {
  let state = seed >>> 0;
  return {
    nextU32() {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0);
    },
    pick(arr) {
      return arr[this.nextU32() % arr.length];
    },
    range(lo, hi) {
      return lo + (this.nextU32() % (hi - lo + 1));
    },
    bytes(len) {
      const out = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        out[i] = this.nextU32() & 0xff;
      }
      return out;
    },
  };
}

// ---------------------------------------------------------------------------
// Canonical ASN.1 DER Primitive Encoders
// ---------------------------------------------------------------------------

function derLen(n) {
  if (n < 0x80) return Uint8Array.of(n);
  const octets = [];
  let v = n;
  while (v > 0) {
    octets.push(v & 0xff);
    v = Math.floor(v / 256);
  }
  octets.reverse();
  return Uint8Array.of(0x80 | octets.length, ...octets);
}

function concatBytes(parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function derTlv(tag, payload) {
  return concatBytes([Uint8Array.of(tag), derLen(payload.length), payload]);
}

function derSeq(items) {
  return derTlv(0x30, concatBytes(items));
}

function derApp(num, inner) {
  return derTlv(0x60 | (num & 0x1f), inner);
}

function derCtx(num, inner) {
  return derTlv(0xa0 | (num & 0x1f), inner);
}

function derInt(val) {
  // Canonical two's-complement ASN.1 DER INTEGER for signed/unsigned 32-bit JS number.
  let v = BigInt(val);
  if (v === 0n) return derTlv(0x02, Uint8Array.of(0x00));
  const bytes = [];
  if (v > 0n) {
    while (v > 0n) {
      bytes.push(Number(v & 0xffn));
      v >>= 8n;
    }
    bytes.reverse();
    if ((bytes[0] & 0x80) !== 0) bytes.unshift(0x00);
  } else {
    while (true) {
      const b = Number(v & 0xffn);
      bytes.push(b);
      v >>= 8n;
      if (v === -1n && (b & 0x80) !== 0) break;
    }
    bytes.reverse();
  }
  return derTlv(0x02, Uint8Array.from(bytes));
}

function derBool(v) {
  return derTlv(0x01, Uint8Array.of(v ? 0xff : 0x00));
}

function derOctets(buf) {
  return derTlv(0x04, buf);
}

const encAscii = new TextEncoder();

function derGeneralString(str) {
  return derTlv(0x1b, encAscii.encode(str));
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function pad4(n) {
  return String(n).padStart(4, "0");
}

function derTime(t) {
  const s = `${pad4(t.year)}${pad2(t.month)}${pad2(t.day)}${pad2(t.hour)}${pad2(t.minute)}${pad2(t.second)}Z`;
  return derTlv(0x18, encAscii.encode(s));
}

function derFlags(u32) {
  return derTlv(
    0x03,
    Uint8Array.of(
      0x00,
      (u32 >>> 24) & 0xff,
      (u32 >>> 16) & 0xff,
      (u32 >>> 8) & 0xff,
      u32 & 0xff
    )
  );
}

// ---------------------------------------------------------------------------
// RFC 4120 Structure Encoders
// ---------------------------------------------------------------------------

function encPrincipal(p) {
  return derSeq([
    derCtx(0, derInt(p.nameType)),
    derCtx(1, derSeq(p.names.map((s) => derGeneralString(s)))),
  ]);
}

function encEncryptedData(ed) {
  const fields = [derCtx(0, derInt(ed.etype))];
  if (ed.kvno !== null) fields.push(derCtx(1, derInt(ed.kvno)));
  fields.push(derCtx(2, derOctets(ed.cipher)));
  return derSeq(fields);
}

function encHostAddress(a) {
  return derSeq([derCtx(0, derInt(a.addrType)), derCtx(1, derOctets(a.address))]);
}

function encPaData(pa) {
  return derSeq([derCtx(1, derInt(pa.type)), derCtx(2, derOctets(pa.value))]);
}

function encTicket(tkt) {
  return derApp(
    1,
    derSeq([
      derCtx(0, derInt(5)),
      derCtx(1, derGeneralString(tkt.realm)),
      derCtx(2, encPrincipal(tkt.sname)),
      derCtx(3, encEncryptedData(tkt.encPart)),
    ])
  );
}

function encKdcReqBody(b) {
  const fields = [derCtx(0, derFlags(b.kdcOptions))];
  if (b.cname !== null) fields.push(derCtx(1, encPrincipal(b.cname)));
  fields.push(derCtx(2, derGeneralString(b.realm)));
  if (b.sname !== null) fields.push(derCtx(3, encPrincipal(b.sname)));
  if (b.from !== null) fields.push(derCtx(4, derTime(b.from)));
  fields.push(derCtx(5, derTime(b.till)));
  if (b.rtime !== null) fields.push(derCtx(6, derTime(b.rtime)));
  fields.push(derCtx(7, derInt(b.nonce)));
  fields.push(derCtx(8, derSeq(b.etypes.map((e) => derInt(e)))));
  if (b.addresses.length > 0) {
    fields.push(derCtx(9, derSeq(b.addresses.map(encHostAddress))));
  }
  if (b.encAuthData !== null) {
    fields.push(derCtx(10, encEncryptedData(b.encAuthData)));
  }
  if (b.additionalTickets.length > 0) {
    fields.push(derCtx(11, derSeq(b.additionalTickets.map(encTicket))));
  }
  return derSeq(fields);
}

function encKdcReq(msg) {
  const fields = [derCtx(1, derInt(msg.pvno)), derCtx(2, derInt(msg.msgType))];
  if (msg.padata.length > 0) {
    fields.push(derCtx(3, derSeq(msg.padata.map(encPaData))));
  }
  fields.push(derCtx(4, encKdcReqBody(msg.reqBody)));
  return derApp(msg.msgType, derSeq(fields));
}

function encKdcRep(msg) {
  const fields = [derCtx(0, derInt(msg.pvno)), derCtx(1, derInt(msg.msgType))];
  if (msg.padata.length > 0) {
    fields.push(derCtx(2, derSeq(msg.padata.map(encPaData))));
  }
  fields.push(derCtx(3, derGeneralString(msg.crealm)));
  fields.push(derCtx(4, encPrincipal(msg.cname)));
  fields.push(derCtx(5, encTicket(msg.ticket)));
  fields.push(derCtx(6, encEncryptedData(msg.encPart)));
  return derApp(msg.msgType, derSeq(fields));
}

function encApReq(msg) {
  return derApp(
    14,
    derSeq([
      derCtx(0, derInt(msg.pvno)),
      derCtx(1, derInt(msg.msgType)),
      derCtx(2, derFlags(msg.apOptions)),
      derCtx(3, encTicket(msg.ticket)),
      derCtx(4, encEncryptedData(msg.authenticator)),
    ])
  );
}

function encApRep(msg) {
  return derApp(
    15,
    derSeq([
      derCtx(0, derInt(msg.pvno)),
      derCtx(1, derInt(msg.msgType)),
      derCtx(2, encEncryptedData(msg.encPart)),
    ])
  );
}

function encKrbError(msg) {
  const fields = [derCtx(0, derInt(msg.pvno)), derCtx(1, derInt(msg.msgType))];
  if (msg.ctime !== null) fields.push(derCtx(2, derTime(msg.ctime)));
  // cusec [3] is intentionally omitted for picky-krb 0.14.0 compatibility
  // (upstream KrbErrorInner::cusec is mistakenly typed as KerberosTime instead of Microseconds).
  fields.push(derCtx(4, derTime(msg.stime)));
  fields.push(derCtx(5, derInt(msg.susec)));
  fields.push(derCtx(6, derInt(msg.errorCode)));
  if (msg.crealm !== null) fields.push(derCtx(7, derGeneralString(msg.crealm)));
  if (msg.cname !== null) fields.push(derCtx(8, encPrincipal(msg.cname)));
  fields.push(derCtx(9, derGeneralString(msg.realm)));
  fields.push(derCtx(10, encPrincipal(msg.sname)));
  if (msg.eText !== null) fields.push(derCtx(11, derGeneralString(msg.eText)));
  if (msg.eData !== null) fields.push(derCtx(12, derOctets(msg.eData)));
  return derApp(30, derSeq(fields));
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit Reference Oracle (identical to Blood & Rust kernels)
// ---------------------------------------------------------------------------

const MASK64 = 0xffffffffffffffffn;
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ (BigInt(v) & MASK64)) * FNV_PRIME) & MASK64;
}

function foldBytes(h0, bytes) {
  let h = h0;
  for (let i = 0; i < bytes.length; i++) {
    h = ((h ^ BigInt(bytes[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldSlice(h, bytes) {
  return foldBytes(mix(h, BigInt(bytes.length)), bytes);
}

function foldStr(h, str) {
  return foldSlice(h, encAscii.encode(str));
}

function foldOptStr(h, str) {
  if (str === null) return mix(h, 0n);
  return foldStr(mix(h, 1n), str);
}

function foldOptBytes(h, bytes) {
  if (bytes === null) return mix(h, 0n);
  return foldSlice(mix(h, 1n), bytes);
}

function foldTime(h, t) {
  const packed =
    BigInt(t.year) * 10_000_000_000n +
    BigInt(t.month) * 100_000_000n +
    BigInt(t.day) * 1_000_000n +
    BigInt(t.hour) * 10_000n +
    BigInt(t.minute) * 100n +
    BigInt(t.second);
  return mix(h, packed);
}

function foldOptTime(h, t) {
  if (t === null) return mix(h, 0n);
  return foldTime(mix(h, 1n), t);
}

function foldPrincipal(h0, p) {
  let h = mix(h0, BigInt(p.nameType >>> 0));
  for (const comp of p.names) {
    h = foldStr(h, comp);
  }
  return mix(h, BigInt(p.names.length));
}

function foldOptPrincipal(h, p) {
  if (p === null) return mix(h, 0n);
  return foldPrincipal(mix(h, 1n), p);
}

function foldEncData(h0, ed) {
  let h = mix(h0, BigInt(ed.etype >>> 0));
  if (ed.kvno === null) {
    h = mix(h, 0n);
  } else {
    h = mix(mix(h, 1n), BigInt(ed.kvno >>> 0));
  }
  return foldSlice(h, ed.cipher);
}

function foldTicket(h0, tkt) {
  let h = mix(h0, 5n);
  h = foldStr(h, tkt.realm);
  h = foldPrincipal(h, tkt.sname);
  return foldEncData(h, tkt.encPart);
}

function foldPaDataList(h0, list) {
  let h = h0;
  for (const pa of list) {
    h = mix(h, BigInt(pa.type >>> 0));
    h = foldSlice(h, pa.value);
  }
  return mix(h, BigInt(list.length));
}

function foldKdcReq(h0, msg) {
  let h = mix(h0, BigInt(msg.pvno >>> 0));
  h = mix(h, BigInt(msg.msgType >>> 0));
  h = foldPaDataList(h, msg.padata);
  const b = msg.reqBody;
  h = mix(h, BigInt(b.kdcOptions >>> 0));
  h = foldOptPrincipal(h, b.cname);
  h = foldStr(h, b.realm);
  h = foldOptPrincipal(h, b.sname);
  h = foldOptTime(h, b.from);
  h = foldTime(h, b.till);
  h = foldOptTime(h, b.rtime);
  h = mix(h, BigInt(b.nonce >>> 0));
  for (const e of b.etypes) {
    h = mix(h, BigInt(e >>> 0));
  }
  h = mix(h, BigInt(b.etypes.length));
  for (const a of b.addresses) {
    h = mix(h, BigInt(a.addrType >>> 0));
    h = foldSlice(h, a.address);
  }
  h = mix(h, BigInt(b.addresses.length));
  if (b.encAuthData === null) {
    h = mix(h, 0n);
  } else {
    h = foldEncData(mix(h, 1n), b.encAuthData);
  }
  for (const tkt of b.additionalTickets) {
    h = foldTicket(h, tkt);
  }
  return mix(h, BigInt(b.additionalTickets.length));
}

function foldKdcRep(h0, msg) {
  let h = mix(h0, BigInt(msg.pvno >>> 0));
  h = mix(h, BigInt(msg.msgType >>> 0));
  h = foldPaDataList(h, msg.padata);
  h = foldStr(h, msg.crealm);
  h = foldPrincipal(h, msg.cname);
  h = foldTicket(h, msg.ticket);
  return foldEncData(h, msg.encPart);
}

function foldApReq(h0, msg) {
  let h = mix(h0, BigInt(msg.pvno >>> 0));
  h = mix(h, BigInt(msg.msgType >>> 0));
  h = mix(h, BigInt(msg.apOptions >>> 0));
  h = foldTicket(h, msg.ticket);
  return foldEncData(h, msg.authenticator);
}

function foldApRep(h0, msg) {
  let h = mix(h0, BigInt(msg.pvno >>> 0));
  h = mix(h, BigInt(msg.msgType >>> 0));
  return foldEncData(h, msg.encPart);
}

function foldKrbError(h0, msg) {
  let h = mix(h0, BigInt(msg.pvno >>> 0));
  h = mix(h, BigInt(msg.msgType >>> 0));
  h = foldOptTime(h, msg.ctime);
  h = foldTime(h, msg.stime);
  h = mix(h, BigInt(msg.susec >>> 0));
  h = mix(h, BigInt(msg.errorCode >>> 0));
  h = foldOptStr(h, msg.crealm);
  h = foldOptPrincipal(h, msg.cname);
  h = foldStr(h, msg.realm);
  h = foldPrincipal(h, msg.sname);
  h = foldOptStr(h, msg.eText);
  return foldOptBytes(h, msg.eData);
}

// ---------------------------------------------------------------------------
// Enterprise Kerberos v5 Corpus Synthesis (504 Messages, ~220-250 KiB)
// ---------------------------------------------------------------------------

const REALMS = [
  "CORP.EXAMPLE.COM",
  "AMER.CORP.EXAMPLE.COM",
  "EMEA.CORP.EXAMPLE.COM",
  "APAC.CORP.EXAMPLE.COM",
  "ENG.INTERNAL.NET",
  "FINANCE.INTERNAL.NET",
];

const USERS = [
  "alice.smith",
  "bob.jones",
  "carol.chen",
  "dave.silva",
  "erin.patel",
  "frank.weber",
  "grace.kim",
  "svc-api-gw",
  "svc-postgres",
  "svc-kafka",
  "svc-backup",
  "admin.kdc",
];

const SERVICES = ["HTTP", "ldap", "cifs", "host", "postgres", "imap", "MSSQLSvc", "TERMSRV"];
const HOSTS = [
  "dc01.corp.example.com",
  "dc02.corp.example.com",
  "web01.amer.corp.example.com",
  "db01.eng.internal.net",
  "files02.emea.corp.example.com",
  "app03.apac.corp.example.com",
  "vault01.finance.internal.net",
];

const ETYPE_LISTS = [
  [18, 17, 20, 23],
  [18, 17, 19, 20],
  [18, 17, 23],
  [20, 19, 18, 17, 16, 23],
];

const ERROR_SCENARIOS = [
  { code: 6, text: "CLIENT_NOT_FOUND" },
  { code: 7, text: "SERVER_NOT_FOUND" },
  { code: 14, text: "ETYPE_NOSUPP" },
  { code: 24, text: "PREAUTH_FAILED" },
  { code: 25, text: "NEEDED_PREAUTH" },
  { code: 31, text: "DECRYPT_INTEGRITY_CHECK_FAILED" },
  { code: 32, text: "TICKET_EXPIRED" },
  { code: 37, text: "CLOCK_SKEW_TOO_GREAT" },
  { code: 50, text: "PROCESS_TGS" },
  { code: 68, text: "WRONG_REALM" },
];

function makeTime(rng, yearBase) {
  const year = yearBase + rng.range(0, 4);
  const month = rng.range(1, 12);
  const maxDay = month === 2 ? 28 : [4, 6, 9, 11].includes(month) ? 30 : 31;
  return {
    year,
    month,
    day: rng.range(1, maxDay),
    hour: rng.range(0, 23),
    minute: rng.range(0, 59),
    second: rng.range(0, 59),
  };
}

function makeTicket(rng, realm, service, host, cipherLen) {
  const kvno = rng.nextU32() % 4 === 0 ? null : rng.range(1, 12);
  return {
    realm,
    sname: { nameType: service === "krbtgt" ? 2 : 3, names: [service, host] },
    encPart: {
      etype: rng.pick([18, 17, 20, 23]),
      kvno,
      cipher: rng.bytes(cipherLen),
    },
  };
}

function generate() {
  const rng = makeRng(0x2130_4b52);
  const frames = [];
  let h = FNV_OFFSET;
  const counts = {
    asReq: 0,
    asRep: 0,
    tgsReq: 0,
    tgsRep: 0,
    apReq: 0,
    apRep: 0,
    krbError: 0,
  };

  // 72 full enterprise authentication sequences x 7 message types = 504 messages
  for (let i = 0; i < 72; i++) {
    const realm = rng.pick(REALMS);
    const user = rng.pick(USERS);
    const svc = rng.pick(SERVICES);
    const host = rng.pick(HOSTS);
    const tFrom = makeTime(rng, 2026);
    const tTill = makeTime(rng, 2027);
    const tRtime = makeTime(rng, 2028);

    // 1. AS-REQ ([APPLICATION 10])
    const paEncTsDer = encEncryptedData({
      etype: 18,
      kvno: null,
      cipher: rng.bytes(rng.range(48, 64)),
    });
    const paPacReqDer = derSeq([derCtx(0, derBool(true))]);
    const addresses = [];
    if (i % 2 === 0) {
      addresses.push({
        addrType: 2,
        address: Uint8Array.of(10, (i * 3) & 0xff, (i * 7) & 0xff, (i % 250) + 1),
      });
    }
    if (i % 3 === 0) {
      addresses.push({
        addrType: 20,
        address: encAscii.encode(`WKSTN-${String(i).padStart(3, "0")}       `),
      });
    }
    if (i % 4 === 0) {
      addresses.push({
        addrType: 24,
        address: Uint8Array.of(0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, (i >> 8) & 0xff, i & 0xff),
      });
    }

    const asReq = {
      pvno: 5,
      msgType: 10,
      padata: [
        { type: 2, value: paEncTsDer },
        { type: 128, value: paPacReqDer },
      ],
      reqBody: {
        kdcOptions: (0x40810010 | ((i % 2) << 26)) >>> 0,
        cname: { nameType: i % 5 === 0 ? 10 : 1, names: [i % 5 === 0 ? `${user}@${realm.toLowerCase()}` : user] },
        realm,
        sname: { nameType: 2, names: ["krbtgt", realm] },
        from: i % 3 === 0 ? tFrom : null,
        till: tTill,
        rtime: i % 2 === 0 ? tRtime : null,
        nonce: rng.nextU32() & 0x7fffffff,
        etypes: rng.pick(ETYPE_LISTS),
        addresses,
        encAuthData: null,
        additionalTickets: [],
      },
    };
    frames.push(encKdcReq(asReq));
    h = foldKdcReq(h, asReq);
    counts.asReq++;

    // 2. AS-REP ([APPLICATION 11])
    const etypeInfo2Der = derSeq([
      derSeq([derCtx(0, derInt(18)), derCtx(1, derGeneralString(`${realm}${user}`))]),
    ]);
    const tgt = makeTicket(rng, realm, "krbtgt", realm, rng.range(180, 236));
    const asRep = {
      pvno: 5,
      msgType: 11,
      padata: [{ type: 19, value: etypeInfo2Der }],
      crealm: realm,
      cname: { nameType: 1, names: [user] },
      ticket: tgt,
      encPart: {
        etype: 18,
        kvno: i % 2 === 0 ? 2 : null,
        cipher: rng.bytes(rng.range(150, 210)),
      },
    };
    frames.push(encKdcRep(asRep));
    h = foldKdcRep(h, asRep);
    counts.asRep++;

    // 3. TGS-REQ ([APPLICATION 12]) with PA-TGS-REQ (embedded AP-REQ!) and optional additional-tickets
    const embeddedApReq = encApReq({
      pvno: 5,
      msgType: 14,
      apOptions: 0x00000000,
      ticket: makeTicket(rng, realm, "krbtgt", realm, rng.range(140, 180)),
      authenticator: {
        etype: 18,
        kvno: null,
        cipher: rng.bytes(rng.range(80, 112)),
      },
    });
    const addTkts = i % 3 === 0 ? [makeTicket(rng, realm, svc, host, rng.range(96, 128))] : [];
    const tgsReq = {
      pvno: 5,
      msgType: 12,
      padata: [{ type: 1, value: embeddedApReq }],
      reqBody: {
        kdcOptions: addTkts.length > 0 ? 0x40810018 : 0x40810010,
        cname: null,
        realm,
        sname: { nameType: 3, names: [svc, host] },
        from: null,
        till: tTill,
        rtime: i % 2 === 0 ? tRtime : null,
        nonce: rng.nextU32() & 0x7fffffff,
        etypes: [18, 17, 23],
        addresses: [],
        encAuthData:
          i % 4 === 0
            ? { etype: 18, kvno: null, cipher: rng.bytes(rng.range(32, 48)) }
            : null,
        additionalTickets: addTkts,
      },
    };
    frames.push(encKdcReq(tgsReq));
    h = foldKdcReq(h, tgsReq);
    counts.tgsReq++;

    // 4. TGS-REP ([APPLICATION 13])
    const svcTicket = makeTicket(rng, realm, svc, host, rng.range(180, 240));
    const tgsRep = {
      pvno: 5,
      msgType: 13,
      padata: i % 3 === 0 ? [{ type: 19, value: etypeInfo2Der }] : [],
      crealm: realm,
      cname: { nameType: 1, names: [user] },
      ticket: svcTicket,
      encPart: {
        etype: 18,
        kvno: null,
        cipher: rng.bytes(rng.range(140, 196)),
      },
    };
    frames.push(encKdcRep(tgsRep));
    h = foldKdcRep(h, tgsRep);
    counts.tgsRep++;

    // 5. AP-REQ ([APPLICATION 14])
    const apReq = {
      pvno: 5,
      msgType: 14,
      apOptions: i % 2 === 0 ? 0x20000000 : 0x60000000,
      ticket: makeTicket(rng, realm, svc, host, rng.range(180, 230)),
      authenticator: {
        etype: 18,
        kvno: null,
        cipher: rng.bytes(rng.range(96, 136)),
      },
    };
    frames.push(encApReq(apReq));
    h = foldApReq(h, apReq);
    counts.apReq++;

    // 6. AP-REP ([APPLICATION 15])
    const apRep = {
      pvno: 5,
      msgType: 15,
      encPart: {
        etype: 18,
        kvno: i % 3 === 0 ? 1 : null,
        cipher: rng.bytes(rng.range(64, 112)),
      },
    };
    frames.push(encApRep(apRep));
    h = foldApRep(h, apRep);
    counts.apRep++;

    // 7. KRB-ERROR ([APPLICATION 30])
    const scen = ERROR_SCENARIOS[i % ERROR_SCENARIOS.length];
    const krbErr = {
      pvno: 5,
      msgType: 30,
      ctime: i % 2 === 0 ? tFrom : null,
      stime: makeTime(rng, 2026),
      susec: rng.range(0, 999999),
      errorCode: scen.code,
      crealm: i % 3 === 0 ? null : realm,
      cname: i % 3 === 0 ? null : { nameType: 1, names: [user] },
      realm,
      sname: { nameType: 2, names: [svc, host] },
      eText: i % 4 === 0 ? null : scen.text,
      eData: i % 2 === 0 ? etypeInfo2Der : null,
    };
    frames.push(encKrbError(krbErr));
    h = foldKrbError(h, krbErr);
    counts.krbError++;
  }

  // Fold total message count & apply REJECTED guard.
  h = mix(h, BigInt(frames.length));
  if (h === REJECTED) h ^= 1n;

  // Serialize length-prefixed stream (u32 LE + DER message bytes).
  let totalBytes = 0;
  for (const f of frames) totalBytes += 4 + f.length;
  const out = Buffer.allocUnsafe(totalBytes);
  let off = 0;
  for (const f of frames) {
    out.writeUInt32LE(f.length, off);
    off += 4;
    out.set(f, off);
    off += f.length;
  }

  fs.writeFileSync(OUT_PATH, out);
  const sha256 = crypto.createHash("sha256").update(out).digest("hex");
  console.log(
    JSON.stringify(
      {
        path: OUT_PATH,
        bytes: out.length,
        kib: Number((out.length / 1024).toFixed(2)),
        messages: frames.length,
        counts,
        sha256,
        checksum_hex: "0x" + h.toString(16).padStart(16, "0"),
        checksum_dec: h.toString(10),
      },
      null,
      2
    )
  );
}

generate();
