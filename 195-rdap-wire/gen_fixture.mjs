#!/usr/bin/env node
// Deterministic RFC 9083 ICANN RDAP benchmark fixture generator + independent
// FNV-1a 64-bit parity checksum oracle for 195-rdap-wire.
//
// Zero Math.random(), zero wall-clock reads (Mulberry32 PRNG, seed 0x1950da91).
// Framing: [n_docs: u32_le (48)] followed by 48 × ([doc_len: u32_le][json_utf8[doc_len]]).

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// Deterministic Mulberry32 PRNG
function makePrng(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = makePrng(0x1950da91);
const pick = (arr) => arr[Math.floor(rng() * arr.length)];
const randInt = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
const randHex = (len) => {
  const hex = '0123456789ABCDEF';
  let s = '';
  for (let i = 0; i < len; i++) s += hex[Math.floor(rng() * 16)];
  return s;
};
const randB64 = (len) => {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let s = '';
  for (let i = 0; i < len; i++) s += chars[Math.floor(rng() * 64)];
  return s + '==';
};

function isoDate(year, month, day, hour, min, sec, tz = 'Z') {
  const p2 = (n) => String(n).padStart(2, '0');
  return `${year}-${p2(month)}-${p2(day)}T${p2(hour)}:${p2(min)}:${p2(sec)}${tz}`;
}

function makeJCard({ fn, kind, org, email, tel, street, city, region, postal, country, cc, uri }) {
  const label = `${street}\n${city}, ${region} ${postal}\n${country}`;
  const props = [
    ['version', {}, 'text', '4.0'],
    ['fn', {}, 'text', fn],
    ['kind', {}, 'text', kind],
  ];
  if (org) props.push(['org', { type: 'work' }, 'text', org]);
  if (email) props.push(['email', { type: 'work' }, 'text', email]);
  if (tel) props.push(['tel', { type: ['work', 'voice'], pref: '1' }, 'uri', tel]);
  props.push([
    'adr',
    { type: 'work', cc, label },
    'text',
    ['', `Suite ${randInt(100, 950)}`, street, city, region, postal, country],
  ]);
  if (uri) props.push(['contact-uri', {}, 'uri', uri]);
  return ['vcard', props];
}

const REGISTRARS = [
  { id: '292', name: 'MarkMonitor Inc.', domain: 'markmonitor.com', email: 'abusecomplaints@markmonitor.com', tel: 'tel:+1-208-685-1750', city: 'Boise', st: 'ID', zip: '83702', cc: 'US', country: 'United States', street: '3540 East Longwing Lane' },
  { id: '1910', name: 'Cloudflare, Inc.', domain: 'cloudflare.com', email: 'registrar-abuse@cloudflare.com', tel: 'tel:+1-650-319-8930', city: 'San Francisco', st: 'CA', zip: '94107', cc: 'US', country: 'United States', street: '101 Townsend Street' },
  { id: '146', name: 'GoDaddy.com, LLC', domain: 'godaddy.com', email: 'abuse@godaddy.com', tel: 'tel:+1-480-624-2505', city: 'Tempe', st: 'AZ', zip: '85284', cc: 'US', country: 'United States', street: '2155 E GoDaddy Way' },
  { id: '895', name: 'Google LLC', domain: 'domains.google', email: 'registrar-abuse@google.com', tel: 'tel:+1-877-237-6466', city: 'Mountain View', st: 'CA', zip: '94043', cc: 'US', country: 'United States', street: '1600 Amphitheatre Parkway' },
  { id: '376', name: 'NIC.br Registro.br', domain: 'registro.br', email: 'abuse@registro.br', tel: 'tel:+55-11-5509-3500', city: 'Sao Paulo', st: 'SP', zip: '04578-000', cc: 'BR', country: 'Brazil', street: 'Av. das Nacoes Unidas 11541' },
];

const EPP_STATUSES = [
  'client delete prohibited',
  'client transfer prohibited',
  'client update prohibited',
  'server delete prohibited',
  'server transfer prohibited',
  'server update prohibited',
  'active',
];

const RIR_PROFILES = [
  { name: 'ARIN', host: 'rdap.arin.net/registry', port43: 'whois.arin.net', cc: 'US', city: 'Chantilly', st: 'VA', zip: '20151', street: '3635 Concorde Parkway', country: 'United States', org: 'American Registry for Internet Numbers', email: 'hostmaster@arin.net' },
  { name: 'RIPE', host: 'rdap.db.ripe.net', port43: 'whois.ripe.net', cc: 'NL', city: 'Amsterdam', st: 'NH', zip: '1017', street: 'Stationsplein 11', country: 'Netherlands', org: 'RIPE Network Coordination Centre', email: 'ripe-dbm@ripe.net' },
  { name: 'LACNIC', host: 'rdap.lacnic.net/rdap', port43: 'whois.lacnic.net', cc: 'UY', city: 'Montevideo', st: 'MO', zip: '11400', street: 'Rambla Republica de Mexico 6125', country: 'Uruguay', org: 'Latin American and Caribbean IP Registry', email: 'hostmaster@lacnic.net' },
  { name: 'APNIC', host: 'rdap.apnic.net', port43: 'whois.apnic.net', cc: 'AU', city: 'Brisbane', st: 'QLD', zip: '4101', street: '6 Cordelia Street', country: 'Australia', org: 'Asia Pacific Network Information Centre', email: 'helpdesk@apnic.net' },
];

function makeCommonNotices(baseUrl, operator) {
  return [
    {
      title: 'Terms of Use',
      type: 'result set truncated due to authorization',
      description: [
        `Service subject to ${operator} RDAP Terms of Use and acceptable query rate limits.`,
        `Copyright 2026 ${operator}. All registration data is provided for lawful operational purposes.`,
      ],
      links: [
        {
          value: baseUrl,
          rel: 'terms-of-service',
          href: `https://${operator.toLowerCase().replace(/[^a-z0-9]/g, '')}.example/rdap-terms`,
          hreflang: ['en'],
          title: 'RDAP Terms of Service',
          type: 'text/html',
        },
      ],
    },
    {
      title: 'Status Codes',
      description: [
        'For more information on domain and resource status codes, please visit https://icann.org/epp.',
      ],
      links: [
        {
          value: baseUrl,
          rel: 'glossary',
          href: 'https://icann.org/epp',
          hreflang: ['en'],
          type: 'text/html',
        },
      ],
    },
    {
      title: 'RDAP Inaccuracy Complaint Form',
      description: [
        'URL of the ICANN RDAP Inaccuracy Complaint Form: https://www.icann.org/wicf.',
      ],
      links: [
        {
          value: baseUrl,
          rel: 'help',
          href: 'https://www.icann.org/wicf',
          type: 'text/html',
        },
      ],
    },
  ];
}

// ---------------------------------------------------------------------------
// 20 Diverse Domain Responses (Verisign / Registro.br / Cloudflare / IDN)
// ---------------------------------------------------------------------------
function buildDomainDoc(idx) {
  const reg = REGISTRARS[idx % REGISTRARS.length];
  const isBr = idx % 4 === 1;
  const isIdn = idx % 5 === 4;
  const tld = isBr ? 'com.br' : (idx % 3 === 0 ? 'com' : 'net');
  const label = isIdn ? `xn--caf-${idx}oa` : `service-${String(idx + 1).padStart(2, '0')}-corp`;
  const ldhName = `${label}.${tld}`.toUpperCase();
  const unicodeName = isIdn ? `café-${idx}.${tld}` : undefined;
  const baseHost = isBr ? 'rdap.registro.br' : 'rdap.verisign.com/com/v1';
  const selfHref = `https://${baseHost}/domain/${ldhName}`;
  const handle = `${1000000 + idx * 7919}_DOMAIN_${isBr ? 'BR-NICBR' : 'COM-VRSN'}`;

  const nsCount = 3 + (idx % 3); // 3..5 nameservers
  const nameservers = [];
  for (let ni = 0; ni < nsCount; ni++) {
    const nsName = `NS${ni + 1}.${label}.${tld}`.toUpperCase();
    nameservers.push({
      objectClassName: 'nameserver',
      handle: `NS-${idx}-${ni}-H`,
      ldhName: nsName,
      status: ['active'],
      ipAddresses: {
        v4: [`198.51.${100 + idx}.${10 + ni}`, `203.0.${113 + (idx % 10)}.${20 + ni}`],
        v6: [`2001:db8:${(idx + 1).toString(16)}::${ni + 1}`],
      },
      events: [
        { eventAction: 'registration', eventDate: isoDate(2016 + (ni % 5), 1 + (idx % 12), 10 + ni, 8, 15, 0) },
      ],
      links: [
        { value: selfHref, rel: 'self', href: `https://${baseHost}/nameserver/${nsName}`, type: 'application/rdap+json' },
      ],
    });
  }

  const dsCount = 1 + (idx % 2);
  const dsData = [];
  for (let di = 0; di < dsCount; di++) {
    dsData.push({
      keyTag: 10000 + idx * 313 + di * 17,
      algorithm: di === 0 ? 13 : 8,
      digestType: 2,
      digest: randHex(64),
    });
  }
  const keyData = [
    {
      flags: 257,
      protocol: 3,
      algorithm: 13,
      publicKey: randB64(86),
    },
  ];

  const registrarEntity = {
    objectClassName: 'entity',
    handle: reg.id,
    roles: ['registrar'],
    publicIds: [{ type: 'IANA Registrar ID', identifier: reg.id }],
    vcardArray: makeJCard({
      fn: reg.name,
      kind: 'org',
      org: reg.name,
      email: reg.email,
      tel: reg.tel,
      street: reg.street,
      city: reg.city,
      region: reg.st,
      postal: reg.zip,
      country: reg.country,
      cc: reg.cc,
      uri: `https://${reg.domain}/rdap-contact`,
    }),
    entities: [
      {
        objectClassName: 'entity',
        handle: `ABUSE-${reg.id}`,
        roles: ['abuse'],
        vcardArray: makeJCard({
          fn: `${reg.name} Abuse Department`,
          kind: 'group',
          org: reg.name,
          email: reg.email,
          tel: reg.tel,
          street: reg.street,
          city: reg.city,
          region: reg.st,
          postal: reg.zip,
          country: reg.country,
          cc: reg.cc,
          uri: `https://${reg.domain}/abuse`,
        }),
      },
    ],
    links: [
      { value: selfHref, rel: 'about', href: `https://${reg.domain}`, type: 'text/html' },
    ],
  };

  const registrantEntity = {
    objectClassName: 'entity',
    handle: `REGISTRANT-${idx + 100}`,
    roles: ['registrant', 'administrative'],
    status: ['validated'],
    vcardArray: makeJCard({
      fn: `Domain Holder ${idx + 1} Operations`,
      kind: 'org',
      org: `Global Service Corp ${idx + 1}`,
      email: `dns-admin-${idx + 1}@example-${idx + 1}.org`,
      tel: `tel:+1-415-555-${String(1000 + idx).padStart(4, '0')}`,
      street: `${200 + idx * 10} Market Street`,
      city: isBr ? 'Curitiba' : 'Austin',
      region: isBr ? 'PR' : 'TX',
      postal: isBr ? '80010-000' : `787${String(10 + idx).padStart(2, '0')}`,
      country: isBr ? 'Brazil' : 'United States',
      cc: isBr ? 'BR' : 'US',
      uri: `https://example-${idx + 1}.org/contact`,
    }),
    events: [
      { eventAction: 'registration', eventDate: isoDate(2015 + (idx % 6), 3, 14, 10, 0, 0) },
      { eventAction: 'last changed', eventDate: isoDate(2025, 11, 1 + (idx % 20), 16, 45, 30) },
    ],
  };

  const techEntity = {
    objectClassName: 'entity',
    handle: `TECH-${idx + 500}`,
    roles: ['technical'],
    vcardArray: makeJCard({
      fn: `NOC Engineering Team ${idx + 1}`,
      kind: 'group',
      org: `Edge DNS Infrastructure ${idx + 1}`,
      email: `noc-${idx + 1}@edge-dns.example`,
      tel: `tel:+1-650-555-${String(2000 + idx).padStart(4, '0')}`,
      street: `${500 + idx} Cloud Way`,
      city: 'Seattle',
      region: 'WA',
      postal: '98101',
      country: 'United States',
      cc: 'US',
      uri: 'https://edge-dns.example/noc',
    }),
  };

  const doc = {
    rdapConformance: [
      'rdap_level_0',
      'icann_rdap_technical_implementation_guide_1',
      'icann_rdap_response_profile_1',
    ],
    objectClassName: 'domain',
    handle,
    ldhName,
    status: [
      EPP_STATUSES[0],
      EPP_STATUSES[1],
      EPP_STATUSES[2],
      EPP_STATUSES[3 + (idx % 4)],
    ],
    port43: isBr ? 'whois.registro.br' : 'whois.verisign-grs.com',
    links: [
      { value: selfHref, rel: 'self', href: selfHref, hreflang: ['en'], title: 'Domain RDAP Record', type: 'application/rdap+json' },
      { value: selfHref, rel: 'related', href: `https://rdap.${reg.domain}/domain/${ldhName}`, type: 'application/rdap+json' },
    ],
    events: [
      { eventAction: 'registration', eventDate: isoDate(2012 + (idx % 8), 1 + (idx % 12), 5 + (idx % 20), 12, 30, 0) },
      { eventAction: 'expiration', eventDate: isoDate(2028 + (idx % 4), 1 + (idx % 12), 5 + (idx % 20), 12, 30, 0) },
      { eventAction: 'last changed', eventActor: `REG-${reg.id}`, eventDate: isoDate(2026, 6, 1 + (idx % 25), 9, 15, 22) },
      { eventAction: 'last update of RDAP database', eventDate: isoDate(2026, 12, 30, 23, 59, 0) },
    ],
    secureDNS: {
      zoneSigned: true,
      delegationSigned: true,
      maxSigLife: 604800,
      dsData,
      keyData,
    },
    nameservers,
    entities: [registrarEntity, registrantEntity, techEntity],
    remarks: [
      {
        title: 'DNSSEC Policy',
        description: [
          `Signed with ECDSA P-256 (Algorithm 13) and SHA-256 DS digest for ${ldhName}.`,
          'Automated key rollover enabled via CDS/CDNSKEY.',
        ],
      },
    ],
    notices: makeCommonNotices(selfHref, isBr ? 'NIC.br' : 'Verisign'),
  };

  if (unicodeName) {
    doc.unicodeName = unicodeName;
    doc.variants = [
      {
        relation: ['registered', 'conjoined'],
        idnTable: 'Latin Extended Table v2',
        variantNames: [
          { ldhName, unicodeName },
          { ldhName: `cafe-${idx}.${tld}`, unicodeName: `cafe-${idx}.${tld}` },
        ],
      },
    ];
  }
  return doc;
}

// ---------------------------------------------------------------------------
// 10 IpNetwork Responses (6 IPv4 + 4 IPv6, ARIN / RIPE / LACNIC / APNIC)
// ---------------------------------------------------------------------------
function buildIpNetworkDoc(idx) {
  const rir = RIR_PROFILES[idx % RIR_PROFILES.length];
  const isV6 = idx >= 6;
  let handle, startAddress, endAddress, ipVersion, cidr0_cidrs, parentHandle;
  if (!isV6) {
    const o1 = 192 + (idx % 3);
    const o2 = 16 + idx * 11;
    handle = `NET-${o1}-${o2}-0-0-1`;
    startAddress = `${o1}.${o2}.0.0`;
    endAddress = `${o1}.${o2}.15.255`;
    ipVersion = 'v4';
    parentHandle = `NET-${o1}-0-0-0-0`;
    cidr0_cidrs = [
      { v4prefix: `${o1}.${o2}.0.0`, length: 20 },
      { v4prefix: `${o1}.${o2}.8.0`, length: 21 },
    ];
  } else {
    const blockHex = (0x2000 + idx * 17).toString(16);
    handle = `NET6-2001-DB8-${blockHex.toUpperCase()}-1`;
    startAddress = `2001:db8:${blockHex}::`;
    endAddress = `2001:db8:${blockHex}:ffff:ffff:ffff:ffff:ffff`;
    ipVersion = 'v6';
    parentHandle = 'NET6-2001-DB8-0';
    cidr0_cidrs = [
      { v6prefix: `2001:db8:${blockHex}::`, length: 48 },
    ];
  }
  const selfHref = `https://${rir.host}/ip/${startAddress}`;
  return {
    rdapConformance: ['rdap_level_0', 'cidr0', 'nro_rdap_profile_0'],
    objectClassName: 'ip network',
    handle,
    startAddress,
    endAddress,
    ipVersion,
    name: `${rir.name}-CLOUD-BLOCK-${idx + 1}`,
    type: isV6 ? 'ALLOCATED-BY-RIR' : 'DIRECT ALLOCATION',
    country: rir.cc,
    parentHandle,
    cidr0_cidrs,
    status: ['active'],
    port43: rir.port43,
    links: [
      { value: selfHref, rel: 'self', href: selfHref, type: 'application/rdap+json' },
      { value: selfHref, rel: 'up', href: `https://${rir.host}/ip/${parentHandle}`, type: 'application/rdap+json' },
    ],
    events: [
      { eventAction: 'registration', eventDate: isoDate(2014 + (idx % 7), 4, 1 + idx, 10, 0, 0, '-04:00') },
      { eventAction: 'last changed', eventDate: isoDate(2026, 9, 10 + idx, 14, 22, 11, '+00:00') },
    ],
    entities: [
      {
        objectClassName: 'entity',
        handle: `ORG-${rir.name}-${idx + 10}`,
        roles: ['registrant'],
        status: ['validated'],
        vcardArray: makeJCard({
          fn: `${rir.org} Customer ${idx + 1}`,
          kind: 'org',
          org: `${rir.org} Network Ops`,
          email: rir.email,
          tel: `tel:+1-703-227-${String(1000 + idx).padStart(4, '0')}`,
          street: rir.street,
          city: rir.city,
          region: rir.st,
          postal: rir.zip,
          country: rir.country,
          cc: rir.cc,
          uri: `https://${rir.host}/entity/ORG-${rir.name}-${idx + 10}`,
        }),
        entities: [
          {
            objectClassName: 'entity',
            handle: `ABUSE-${rir.name}-${idx + 10}`,
            roles: ['abuse', 'noc'],
            vcardArray: makeJCard({
              fn: `${rir.name} Abuse & Routing Desk`,
              kind: 'group',
              org: rir.org,
              email: `abuse-${idx}@${rir.name.toLowerCase()}.example`,
              tel: `tel:+1-703-227-${String(2000 + idx).padStart(4, '0')}`,
              street: rir.street,
              city: rir.city,
              region: rir.st,
              postal: rir.zip,
              country: rir.country,
              cc: rir.cc,
            }),
          },
        ],
      },
    ],
    remarks: [
      {
        title: 'Routing Policy',
        description: [
          `RPKI ROA published for ${handle} under ${rir.name} TAL.`,
          'BGP prefix length enforcement active on upstream IXPs.',
        ],
      },
    ],
    notices: makeCommonNotices(selfHref, rir.name),
  };
}

// ---------------------------------------------------------------------------
// 8 Autnum Responses
// ---------------------------------------------------------------------------
function buildAutnumDoc(idx) {
  const rir = RIR_PROFILES[idx % RIR_PROFILES.length];
  const asn = 13335 + idx * 4096;
  const endAsn = idx % 3 === 0 ? asn + 3 : asn;
  const handle = `AS${asn}`;
  const selfHref = `https://${rir.host}/autnum/${asn}`;
  return {
    rdapConformance: ['rdap_level_0', 'nro_rdap_profile_0'],
    objectClassName: 'autnum',
    handle,
    startAutnum: asn,
    endAutnum: endAsn,
    name: `${rir.name}-BACKBONE-AS${idx + 1}`,
    type: 'DIRECT ALLOCATION',
    country: rir.cc,
    status: ['active'],
    port43: rir.port43,
    links: [
      { value: selfHref, rel: 'self', href: selfHref, hreflang: ['en'], type: 'application/rdap+json' },
    ],
    events: [
      { eventAction: 'registration', eventDate: isoDate(2010 + (idx % 10), 7, 14 + idx, 18, 35, 57, '-04:00') },
      { eventAction: 'last changed', eventDate: isoDate(2026, 8, 2 + idx, 11, 20, 5, 'Z') },
    ],
    entities: [
      {
        objectClassName: 'entity',
        handle: `NOC-AS${asn}`,
        roles: ['registrant', 'technical', 'abuse'],
        vcardArray: makeJCard({
          fn: `AS${asn} Peering & NOC`,
          kind: 'group',
          org: `${rir.name} Transit Backbone ${idx + 1}`,
          email: `peering-as${asn}@example.net`,
          tel: `tel:+1-800-555-${String(3000 + idx).padStart(4, '0')}`,
          street: rir.street,
          city: rir.city,
          region: rir.st,
          postal: rir.zip,
          country: rir.country,
          cc: rir.cc,
          uri: `https://peering.example.net/as${asn}`,
        }),
      },
    ],
    remarks: [
      {
        title: 'Peering Policy',
        description: [
          `AS${asn} operates an open peering policy at major Internet Exchanges.`,
          'Please maintain current IRR and RPKI route objects.',
        ],
      },
    ],
    notices: makeCommonNotices(selfHref, rir.name),
  };
}

// ---------------------------------------------------------------------------
// 6 Nameserver Responses
// ---------------------------------------------------------------------------
function buildNameserverDoc(idx) {
  const host = `ns${idx + 1}.anycast-root.example.net`;
  const selfHref = `https://rdap.verisign.com/net/v1/nameserver/${host}`;
  return {
    rdapConformance: ['rdap_level_0', 'icann_rdap_response_profile_1'],
    objectClassName: 'nameserver',
    handle: `NS-ANYCAST-${idx + 1}`,
    ldhName: host,
    status: ['active', 'associated'],
    port43: 'whois.verisign-grs.com',
    ipAddresses: {
      v4: [`199.43.${130 + idx}.53`, `199.43.${140 + idx}.53`, `199.43.${150 + idx}.53`],
      v6: [`2001:500:${(0x80 + idx).toString(16)}::53`, `2001:500:${(0x90 + idx).toString(16)}::53`],
    },
    links: [
      { value: selfHref, rel: 'self', href: selfHref, type: 'application/rdap+json' },
    ],
    events: [
      { eventAction: 'registration', eventDate: isoDate(2015 + (idx % 5), 2, 10 + idx, 6, 0, 0) },
      { eventAction: 'last changed', eventDate: isoDate(2026, 10, 5 + idx, 12, 0, 0) },
    ],
    entities: [
      {
        objectClassName: 'entity',
        handle: `OPS-NS-${idx + 1}`,
        roles: ['technical', 'registrar'],
        vcardArray: makeJCard({
          fn: `Anycast DNS Cluster ${idx + 1}`,
          kind: 'group',
          org: 'Global Anycast DNS Operators',
          email: `dns-ops-${idx + 1}@anycast-root.example.net`,
          tel: `tel:+1-310-555-${String(4000 + idx).padStart(4, '0')}`,
          street: '12025 Waterfront Drive',
          city: 'Los Angeles',
          region: 'CA',
          postal: '90094',
          country: 'United States',
          cc: 'US',
        }),
      },
    ],
    remarks: [
      { title: 'Anycast Deployment', description: [`Node group ${idx + 1} deployed across 42 PoPs with DNSSEC validation.`] },
    ],
    notices: makeCommonNotices(selfHref, 'Verisign'),
  };
}

// ---------------------------------------------------------------------------
// 2 Entity + 1 ErrorResponse + 1 Help Responses
// ---------------------------------------------------------------------------
function buildEntityDoc(idx) {
  const rir = RIR_PROFILES[idx % RIR_PROFILES.length];
  const handle = idx === 0 ? 'ARIN-HOSTMASTER' : 'NICBR-REGISTRAR-376';
  const selfHref = `https://${rir.host}/entity/${handle}`;
  // Put objectClassName LAST on idx === 0 to exercise trailing-key single-pass parsing
  const doc = {
    rdapConformance: ['rdap_level_0', 'nro_rdap_profile_0'],
    notices: makeCommonNotices(selfHref, rir.name),
    handle,
    roles: idx === 0 ? ['noc', 'technical', 'abuse'] : ['registrar'],
    publicIds: [{ type: 'IANA Registrar ID', identifier: idx === 0 ? '1' : '376' }],
    status: ['validated'],
    port43: rir.port43,
    vcardArray: makeJCard({
      fn: idx === 0 ? 'Registration Services Department' : 'NIC.br Registrar Desk',
      kind: 'group',
      org: rir.org,
      email: rir.email,
      tel: 'tel:+1-703-227-0660',
      street: rir.street,
      city: rir.city,
      region: rir.st,
      postal: rir.zip,
      country: rir.country,
      cc: rir.cc,
      uri: `https://${rir.host}/contact`,
    }),
    links: [
      { value: selfHref, rel: 'self', href: selfHref, type: 'application/rdap+json' },
    ],
    events: [
      { eventAction: 'registration', eventDate: '2003-04-30T12:32:56-04:00' },
      { eventAction: 'last changed', eventDate: '2026-11-15T15:17:32-05:00' },
    ],
    asEventActor: [
      { eventAction: 'last changed', eventDate: '2026-12-01T08:00:00Z' },
    ],
    objectClassName: 'entity',
  };
  return doc;
}

function buildErrorDoc() {
  return {
    rdapConformance: ['rdap_level_0', 'nro_rdap_profile_0'],
    lang: 'en',
    errorCode: 404,
    title: 'Object Not Found',
    description: [
      'The requested domain, IP network, or autonomous system number was not found in this RDAP server.',
      'Check the IANA RDAP bootstrap registry to locate the authoritative service.',
    ],
    notices: makeCommonNotices('https://rdap.example/error', 'ExampleNIC'),
  };
}

function buildHelpDoc() {
  return {
    rdapConformance: ['rdap_level_0', 'cidr0', 'icann_rdap_response_profile_1'],
    lang: 'en',
    notices: [
      {
        title: 'Supported RDAP Queries',
        description: [
          'domain/{name} — Domain registration lookup',
          'ip/{address}[/{prefix}] — IPv4/IPv6 network lookup',
          'autnum/{number} — Autonomous System Number lookup',
          'entity/{handle} — Contact or registrar entity lookup',
          'nameserver/{name} — Delegated nameserver lookup',
          'domains?name={pattern} — Domain search',
          'help — Server help and conformance information',
        ],
        links: [
          {
            value: 'https://rdap.example/help',
            rel: 'self',
            href: 'https://rdap.example/help',
            hreflang: ['en'],
            title: 'RDAP Help Endpoint',
            type: 'application/rdap+json',
          },
        ],
      },
      ...makeCommonNotices('https://rdap.example/help', 'ExampleNIC'),
    ],
  };
}

// Assemble all 48 RFC 9083 documents: 20 Domain + 10 IpNetwork + 8 Autnum + 6 Nameserver + 2 Entity + 1 Error + 1 Help
const docs = [];
for (let i = 0; i < 20; i++) docs.push(buildDomainDoc(i));
for (let i = 0; i < 10; i++) docs.push(buildIpNetworkDoc(i));
for (let i = 0; i < 8; i++) docs.push(buildAutnumDoc(i));
for (let i = 0; i < 6; i++) docs.push(buildNameserverDoc(i));
for (let i = 0; i < 2; i++) docs.push(buildEntityDoc(i));
docs.push(buildErrorDoc());
docs.push(buildHelpDoc());

if (docs.length !== 48) {
  throw new Error(`Expected 48 docs, got ${docs.length}`);
}

const jsonBuffers = docs.map((d) => Buffer.from(JSON.stringify(d), 'utf8'));
const totalPayload = jsonBuffers.reduce((acc, b) => acc + b.length, 0);
const stream = Buffer.alloc(4 + docs.length * 4 + totalPayload);
stream.writeUInt32LE(docs.length, 0);
let off = 4;
for (const jb of jsonBuffers) {
  stream.writeUInt32LE(jb.length, off);
  off += 4;
  jb.copy(stream, off);
  off += jb.length;
}

writeFileSync(OUT_PATH, stream);

// ---------------------------------------------------------------------------
// Independent FNV-1a 64-bit Parity Checksum Oracle
// ---------------------------------------------------------------------------
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

const mix = (h, v) => ((h ^ (BigInt(v) & MASK64)) * FNV_PRIME) & MASK64;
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
function foldOptStr(h, opt) {
  if (opt === undefined || opt === null) return mix(h, 0n);
  return foldStr(mix(h, 1n), opt);
}
function foldOptU64(h, opt) {
  if (opt === undefined || opt === null) return mix(h, 0n);
  return mix(mix(h, 1n), BigInt(opt));
}
function foldOptBool(h, opt) {
  if (opt === undefined || opt === null) return mix(h, 0n);
  return mix(mix(h, 1n), opt ? 1n : 0n);
}
function foldStrList(h, list) {
  const arr = list || [];
  h = mix(h, arr.length);
  for (const s of arr) h = foldStr(h, s);
  return h;
}
function foldLinks(h, list) {
  const arr = list || [];
  h = mix(h, arr.length);
  for (const l of arr) {
    h = foldOptStr(h, l.value);
    h = foldOptStr(h, l.rel);
    h = foldOptStr(h, l.href);
    const langs = l.hreflang === undefined ? [] : (Array.isArray(l.hreflang) ? l.hreflang : [l.hreflang]);
    h = foldStrList(h, langs);
    h = foldOptStr(h, l.title);
    h = foldOptStr(h, l.media);
    h = foldOptStr(h, l.type);
  }
  return h;
}
function foldNotices(h, list) {
  const arr = list || [];
  h = mix(h, arr.length);
  for (const nr of arr) {
    h = foldOptStr(h, nr.title);
    h = foldOptStr(h, nr.type);
    h = foldStrList(h, nr.description);
    h = foldLinks(h, nr.links);
  }
  return h;
}
function foldEvents(h, list) {
  const arr = list || [];
  h = mix(h, arr.length);
  for (const ev of arr) {
    h = foldOptStr(h, ev.eventAction);
    h = foldOptStr(h, ev.eventActor);
    h = foldOptStr(h, ev.eventDate);
    h = foldLinks(h, ev.links);
  }
  return h;
}
function foldPublicIds(h, list) {
  const arr = list || [];
  h = mix(h, arr.length);
  for (const pid of arr) {
    h = foldOptStr(h, pid.type);
    h = foldOptStr(h, pid.identifier);
  }
  return h;
}
function foldJCard(h, vcard) {
  if (!vcard || !Array.isArray(vcard) || vcard.length < 2 || !Array.isArray(vcard[1])) {
    return mix(h, 0n);
  }
  const props = vcard[1];
  const findFirst = (name) => {
    for (const p of props) {
      if (Array.isArray(p) && typeof p[0] === 'string' && p[0].toLowerCase() === name && typeof p[3] === 'string') {
        return p[3];
      }
    }
    return undefined;
  };
  const findAll = (name) => {
    const out = [];
    for (const p of props) {
      if (Array.isArray(p) && typeof p[0] === 'string' && p[0].toLowerCase() === name && typeof p[3] === 'string') {
        out.push(p[3]);
      }
    }
    return out;
  };
  const adrs = [];
  for (const p of props) {
    if (Array.isArray(p) && typeof p[0] === 'string' && p[0].toLowerCase() === 'adr') {
      const params = p[1] && typeof p[1] === 'object' ? p[1] : {};
      const arr = Array.isArray(p[3]) ? p[3] : [];
      adrs.push({
        label: typeof params.label === 'string' ? params.label : undefined,
        locality: typeof arr[3] === 'string' && arr[3].length > 0 ? arr[3] : undefined,
        postal: typeof arr[5] === 'string' && arr[5].length > 0 ? arr[5] : undefined,
      });
    }
  }
  h = mix(h, 1n);
  h = foldOptStr(h, findFirst('fn'));
  h = foldOptStr(h, findFirst('kind'));
  h = foldStrList(h, findAll('org'));
  h = foldStrList(h, findAll('email'));
  h = foldStrList(h, findAll('tel'));
  h = foldStrList(h, findAll('contact-uri'));
  h = mix(h, adrs.length);
  for (const a of adrs) {
    h = foldOptStr(h, a.label);
    h = foldOptStr(h, a.locality);
    h = foldOptStr(h, a.postal);
  }
  return h;
}
function foldCommon(h, obj) {
  h = foldStrList(h, obj.rdapConformance);
  h = foldNotices(h, obj.notices);
  return h;
}
function foldObjectCommon(h, obj) {
  h = foldOptStr(h, obj.handle);
  h = foldStrList(h, obj.status);
  h = foldOptStr(h, obj.port43);
  h = foldEvents(h, obj.events);
  h = foldLinks(h, obj.links);
  h = foldNotices(h, obj.remarks);
  const ents = obj.entities || [];
  h = mix(h, ents.length);
  for (const e of ents) h = foldEntity(h, e);
  return h;
}
function foldEntity(h, e) {
  h = foldCommon(h, e);
  h = foldObjectCommon(h, e);
  h = foldStrList(h, e.roles);
  h = foldPublicIds(h, e.publicIds);
  h = foldEvents(h, e.asEventActor);
  h = foldJCard(h, e.vcardArray);
  return h;
}
function foldNameserver(h, ns) {
  h = foldCommon(h, ns);
  h = foldObjectCommon(h, ns);
  h = foldOptStr(h, ns.ldhName);
  h = foldOptStr(h, ns.unicodeName);
  if (ns.ipAddresses) {
    h = mix(h, 1n);
    h = foldStrList(h, ns.ipAddresses.v4);
    h = foldStrList(h, ns.ipAddresses.v6);
  } else {
    h = mix(h, 0n);
  }
  return h;
}
function foldSecureDns(h, sd) {
  if (!sd) return mix(h, 0n);
  h = mix(h, 1n);
  h = foldOptBool(h, sd.zoneSigned);
  h = foldOptBool(h, sd.delegationSigned);
  h = foldOptU64(h, sd.maxSigLife);
  const ds = sd.dsData || [];
  h = mix(h, ds.length);
  for (const d of ds) {
    h = foldOptU64(h, d.keyTag);
    h = foldOptU64(h, d.algorithm);
    h = foldOptU64(h, d.digestType);
    h = foldOptStr(h, d.digest);
  }
  const kd = sd.keyData || [];
  h = mix(h, kd.length);
  for (const k of kd) {
    h = foldOptU64(h, k.flags);
    h = foldOptU64(h, k.protocol);
    h = foldOptU64(h, k.algorithm);
    h = foldOptStr(h, k.publicKey);
  }
  return h;
}
function foldDomain(h, d) {
  h = foldCommon(h, d);
  h = foldObjectCommon(h, d);
  h = foldOptStr(h, d.ldhName);
  h = foldOptStr(h, d.unicodeName);
  const vars = d.variants || [];
  h = mix(h, vars.length);
  for (const v of vars) {
    h = foldStrList(h, v.relation);
    h = foldOptStr(h, v.idnTable);
    const vns = v.variantNames || [];
    h = mix(h, vns.length);
    for (const vn of vns) {
      h = foldOptStr(h, vn.ldhName);
      h = foldOptStr(h, vn.unicodeName);
    }
  }
  const nss = d.nameservers || [];
  h = mix(h, nss.length);
  for (const ns of nss) h = foldNameserver(h, ns);
  h = foldSecureDns(h, d.secureDNS);
  h = foldPublicIds(h, d.publicIds);
  return h;
}
function foldAutnum(h, a) {
  h = foldCommon(h, a);
  h = foldObjectCommon(h, a);
  h = foldOptU64(h, a.startAutnum);
  h = foldOptU64(h, a.endAutnum);
  h = foldOptStr(h, a.name);
  h = foldOptStr(h, a.type);
  h = foldOptStr(h, a.country);
  return h;
}
function foldIpNetwork(h, net) {
  h = foldCommon(h, net);
  h = foldObjectCommon(h, net);
  h = foldOptStr(h, net.startAddress);
  h = foldOptStr(h, net.endAddress);
  h = foldOptStr(h, net.ipVersion);
  h = foldOptStr(h, net.name);
  h = foldOptStr(h, net.type);
  h = foldOptStr(h, net.country);
  h = foldOptStr(h, net.parentHandle);
  const cidrs = net.cidr0_cidrs || [];
  h = mix(h, cidrs.length);
  for (const c of cidrs) {
    if (c.v4prefix !== undefined) {
      h = mix(h, 4n);
      h = foldStr(h, c.v4prefix);
    } else if (c.v6prefix !== undefined) {
      h = mix(h, 6n);
      h = foldStr(h, c.v6prefix);
    } else {
      h = mix(h, 0n);
    }
    h = foldOptU64(h, c.length);
  }
  return h;
}
function foldResponse(h, obj) {
  if (obj.objectClassName === 'domain') return foldDomain(mix(h, 1n), obj);
  if (obj.objectClassName === 'entity') return foldEntity(mix(h, 2n), obj);
  if (obj.objectClassName === 'nameserver') return foldNameserver(mix(h, 3n), obj);
  if (obj.objectClassName === 'autnum') return foldAutnum(mix(h, 4n), obj);
  if (obj.objectClassName === 'ip network') return foldIpNetwork(mix(h, 5n), obj);
  if (obj.errorCode !== undefined) {
    h = mix(h, 9n);
    h = foldCommon(h, obj);
    h = mix(h, BigInt(obj.errorCode));
    h = foldOptStr(h, obj.title);
    h = foldStrList(h, obj.description);
    return h;
  }
  if (Array.isArray(obj.notices)) {
    h = mix(h, 10n);
    return foldCommon(h, obj);
  }
  throw new Error('Unknown response class in oracle');
}

function oracleOneCall(buf) {
  const nDocs = buf.readUInt32LE(0);
  let pos = 4;
  let h = mix(FNV_OFFSET, nDocs);
  for (let i = 0; i < nDocs; i++) {
    const dlen = buf.readUInt32LE(pos);
    pos += 4;
    const slice = buf.subarray(pos, pos + dlen);
    pos += dlen;
    h = mix(h, dlen);
    const parsed = JSON.parse(slice.toString('utf8'));
    h = foldResponse(h, parsed);
  }
  if (pos !== buf.length) throw new Error('Trailing bytes');
  h = mix(h, nDocs);
  return h === REJECTED ? (h ^ 1n) : h;
}

const sha256 = createHash('sha256').update(stream).digest('hex');
const cs = oracleOneCall(stream);
console.log(`FIXTURE=${OUT_PATH}`);
console.log(`DOCS=${docs.length}`);
console.log(`SIZE_BYTES=${stream.length} (${(stream.length / 1024).toFixed(2)} KiB)`);
console.log(`SHA256=${sha256}`);
console.log(`ORACLE_CHECKSUM_HEX=0x${cs.toString(16).padStart(16, '0')}`);
console.log(`ORACLE_CHECKSUM_DEC=${cs.toString(10)}`);
