#!/usr/bin/env node
// Deterministic DHCPv4 + DHCPv6 wire fixture generator & independent FNV-1a wire oracle
// for benchmark 136-dhcp-wire (dhcp_wire v0.1.0 vs dhcproto 0.15.0).
//
// Format of fixture.bin:
//   Repeated length-prefixed records: (tag: u8 [4 = DHCPv4, 6 = DHCPv6], len: u16_be, payload[len])
//   Total: 600 packets (350 DHCPv4 + 250 DHCPv6), ~205-225 KiB.

import { writeFileSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = 0xffffffffffffffffn;
const MAGIC_COOKIE = 0x63825363;

// Deterministic PRNG (xorshift32)
let rngState = 0x136d4c01;
function nextU32() {
  let x = rngState >>> 0;
  x ^= (x << 13) >>> 0;
  x ^= x >>> 17;
  x ^= (x << 5) >>> 0;
  rngState = x >>> 0;
  return rngState;
}
function nextInt(max) {
  return nextU32() % max;
}
function nextBytes(len) {
  const out = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) out[i] = nextU32() & 0xff;
  return out;
}

class BufWriter {
  constructor(cap = 512) {
    this.chunks = [];
    this.len = 0;
  }
  pushU8(v) {
    const b = Buffer.allocUnsafe(1);
    b[0] = v & 0xff;
    this.chunks.push(b);
    this.len += 1;
  }
  pushU16BE(v) {
    const b = Buffer.allocUnsafe(2);
    b.writeUInt16BE(v & 0xffff, 0);
    this.chunks.push(b);
    this.len += 2;
  }
  pushU32BE(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32BE(v >>> 0, 0);
    this.chunks.push(b);
    this.len += 4;
  }
  pushBytes(buf) {
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    this.chunks.push(b);
    this.len += b.length;
  }
  pushZeros(n) {
    this.chunks.push(Buffer.alloc(n));
    this.len += n;
  }
  toBuffer() {
    return Buffer.concat(this.chunks, this.len);
  }
}

function ip4(a, b, c, d) {
  return (((a & 0xff) << 24) | ((b & 0xff) << 16) | ((c & 0xff) << 8) | (d & 0xff)) >>> 0;
}

function ip6Bytes(s0, s1, s2, s3, s4, s5, s6, s7) {
  const b = Buffer.allocUnsafe(16);
  b.writeUInt16BE(s0, 0);
  b.writeUInt16BE(s1, 2);
  b.writeUInt16BE(s2, 4);
  b.writeUInt16BE(s3, 6);
  b.writeUInt16BE(s4, 8);
  b.writeUInt16BE(s5, 10);
  b.writeUInt16BE(s6, 12);
  b.writeUInt16BE(s7, 14);
  return b;
}

const HOSTNAMES = [
  'edge-gw-01',
  'workstation-sp-42',
  'k8s-worker-br-09',
  'ap-floor3-north',
  'printer-finance-2',
  'iot-sensor-rack7',
  'laptop-eng-108',
  'nas-backup-west',
];

const DOMAINS = [
  'corp.example.net',
  'dc1.internal.lan',
  'branch-sa.corp.local',
  'lab.netops.example',
];

const CLASS_IDS = [
  'MSFT 5.0',
  'udhcp 1.36.1',
  'dhcpcd-10.0.6:Linux-6.8',
  'android-dhcp-14',
  'Cisco AP c9120',
];

const V6_STATUS_MSGS = [
  'Success',
  'Lease granted for IA_NA',
  'Prefix delegated successfully',
  'Binding renewed',
  '',
];

function encodeV4Option(w, code, payload) {
  w.pushU8(code);
  w.pushU8(payload.length);
  w.pushBytes(payload);
}

function buildV4Packet(idx) {
  // 6 DHCPv4 message profiles: Discover(1), Offer(2), Request(3), Ack(5), Inform(8), Release(7)
  const kinds = [1, 2, 3, 5, 8, 7];
  const msgType = kinds[idx % kinds.length];
  const isReply = msgType === 2 || msgType === 5;
  const op = isReply ? 2 : 1;
  const htype = 1;
  const hlen = 6;
  const hops = (idx % 3 === 0) ? 1 : 0;
  const xid = nextU32();
  const secs = (msgType === 1 || msgType === 3) ? (idx % 12) : 0;
  const flags = (msgType === 1 || msgType === 2) ? 0x8000 : 0x0000;

  const subnetIdx = 10 + (idx % 200);
  const hostOct = 20 + ((idx * 7) % 210);
  const clientIp = ip4(10, subnetIdx, (idx >> 3) & 0x3f, hostOct);
  const serverIp = ip4(10, subnetIdx, 0, 1);
  const relayIp = hops > 0 ? ip4(10, subnetIdx, 0, 254) : 0;

  const ciaddr = (msgType === 7 || msgType === 8 || (msgType === 3 && idx % 2 === 0)) ? clientIp : 0;
  const yiaddr = isReply ? clientIp : 0;
  const siaddr = isReply ? serverIp : 0;
  const giaddr = relayIp;

  const mac = Buffer.from([
    0x02,
    (idx >> 4) & 0xff,
    (idx * 37) & 0xff,
    nextU32() & 0xff,
    nextU32() & 0xff,
    nextU32() & 0xff,
  ]);

  const w = new BufWriter(420);
  w.pushU8(op);
  w.pushU8(htype);
  w.pushU8(hlen);
  w.pushU8(hops);
  w.pushU32BE(xid);
  w.pushU16BE(secs);
  w.pushU16BE(flags);
  w.pushU32BE(ciaddr);
  w.pushU32BE(yiaddr);
  w.pushU32BE(siaddr);
  w.pushU32BE(giaddr);
  w.pushBytes(mac);
  w.pushZeros(16 - hlen);

  // sname (64 bytes)
  if (isReply && idx % 2 === 0) {
    const sn = Buffer.from(`dhcp-srv-${idx % 8}.corp.lan`, 'ascii');
    w.pushBytes(sn);
    w.pushZeros(64 - sn.length);
  } else {
    w.pushZeros(64);
  }

  // file (128 bytes)
  if (isReply && idx % 4 === 0) {
    const fn = Buffer.from('/boot/ipxe.efi', 'ascii');
    w.pushBytes(fn);
    w.pushZeros(128 - fn.length);
  } else {
    w.pushZeros(128);
  }

  // Magic cookie
  w.pushU32BE(MAGIC_COOKIE);

  // Emit options in STRICTLY ASCENDING OptionCode order (so streaming Blood & BTreeMap dhcproto match 1:1!)
  if (isReply || msgType === 8) {
    // 1: SubnetMask
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32BE(ip4(255, 255, 255, 0), 0);
    encodeV4Option(w, 1, b);
  }
  if (isReply || msgType === 8) {
    // 3: Router (1 or 2 routers)
    const count = (idx % 3 === 0) ? 2 : 1;
    const b = Buffer.allocUnsafe(count * 4);
    b.writeUInt32BE(ip4(10, subnetIdx, 0, 1), 0);
    if (count === 2) b.writeUInt32BE(ip4(10, subnetIdx, 0, 2), 4);
    encodeV4Option(w, 3, b);
  }
  if (isReply || msgType === 8) {
    // 6: DomainNameServer (2 or 3 servers)
    const count = 2 + (idx % 2);
    const b = Buffer.allocUnsafe(count * 4);
    b.writeUInt32BE(ip4(1, 1, 1, 1), 0);
    b.writeUInt32BE(ip4(8, 8, 8, 8), 4);
    if (count === 3) b.writeUInt32BE(ip4(9, 9, 9, 9), 8);
    encodeV4Option(w, 6, b);
  }
  if (msgType !== 7) {
    // 12: Hostname
    const hn = `${HOSTNAMES[idx % HOSTNAMES.length]}-${idx}`;
    encodeV4Option(w, 12, Buffer.from(hn, 'utf8'));
  }
  if (isReply || msgType === 8) {
    // 15: DomainName
    const dn = DOMAINS[idx % DOMAINS.length];
    encodeV4Option(w, 15, Buffer.from(dn, 'utf8'));
  }
  if (isReply) {
    // 28: BroadcastAddr
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32BE(ip4(10, subnetIdx, 0, 255), 0);
    encodeV4Option(w, 28, b);
  }
  if (isReply) {
    // 42: NtpServers
    const b = Buffer.allocUnsafe(8);
    b.writeUInt32BE(ip4(162, 159, 200, 1), 0);
    b.writeUInt32BE(ip4(162, 159, 200, 123), 4);
    encodeV4Option(w, 42, b);
  }
  if (msgType === 1 || msgType === 3) {
    // 50: RequestedIpAddress
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32BE(clientIp, 0);
    encodeV4Option(w, 50, b);
  }
  if (isReply || msgType === 3) {
    // 51: AddressLeaseTime
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32BE(3600 * (1 + (idx % 24)), 0);
    encodeV4Option(w, 51, b);
  }
  // 53: MessageType (always present)
  encodeV4Option(w, 53, Buffer.from([msgType]));

  if (isReply || msgType === 3 || msgType === 7) {
    // 54: ServerIdentifier
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32BE(serverIp, 0);
    encodeV4Option(w, 54, b);
  }
  if (msgType === 1 || msgType === 3 || msgType === 8) {
    // 55: ParameterRequestList
    const prl = Buffer.from([1, 3, 6, 12, 15, 28, 42, 51, 54, 58, 59, 119, 121]);
    encodeV4Option(w, 55, prl);
  }
  if (msgType === 1 || msgType === 3) {
    // 57: MaxMessageSize
    const b = Buffer.allocUnsafe(2);
    b.writeUInt16BE(1500, 0);
    encodeV4Option(w, 57, b);
  }
  if (isReply) {
    // 58: Renewal (T1)
    const lease = 3600 * (1 + (idx % 24));
    const b1 = Buffer.allocUnsafe(4);
    b1.writeUInt32BE((lease / 2) >>> 0, 0);
    encodeV4Option(w, 58, b1);
    // 59: Rebinding (T2)
    const b2 = Buffer.allocUnsafe(4);
    b2.writeUInt32BE(((lease * 7) / 8) >>> 0, 0);
    encodeV4Option(w, 59, b2);
  }
  // 60: ClassIdentifier
  encodeV4Option(w, 60, Buffer.from(CLASS_IDS[idx % CLASS_IDS.length], 'ascii'));

  // 61: ClientIdentifier (type 1 + 6-byte MAC)
  encodeV4Option(w, 61, Buffer.concat([Buffer.from([1]), mac]));

  // 82: RelayAgentInformation (sub-options 1, 2, 5 in strictly ascending order!)
  if (hops > 0 || idx % 2 === 0) {
    const rw = new BufWriter(96);
    // sub-opt 1: CircuitId (realistic switch/port/vlan circuit identifier)
    const cid = Buffer.from(`edge-sw-${idx % 32}.sa-east-1:Gi1/0/${1 + (idx % 48)}:vlan${100 + (idx % 200)}`, 'ascii');
    rw.pushU8(1);
    rw.pushU8(cid.length);
    rw.pushBytes(cid);
    // sub-opt 2: RemoteId (realistic switch chassis / agent remote identifier)
    const rid = Buffer.from(`bng-core-${idx % 16}.corp.example.net:chassis-${(idx * 17) & 0xffff}`, 'ascii');
    rw.pushU8(2);
    rw.pushU8(rid.length);
    rw.pushBytes(rid);
    // sub-opt 5: LinkSelection (IPv4)
    rw.pushU8(5);
    rw.pushU8(4);
    rw.pushU32BE(ip4(10, subnetIdx, 0, 0));
    encodeV4Option(w, 82, rw.toBuffer());
  }

  // 255: End + realistic BOOTP/DHCPv4 frame padding (RFC 2131 minimum 300B, padded up to 384B/448B)
  w.pushU8(255);
  const minFrame = isReply ? 448 : 360;
  if (w.len < minFrame) {
    w.pushZeros(minFrame - w.len);
  }
  return w.toBuffer();
}

function encodeV6Option(w, code, payload) {
  w.pushU16BE(code);
  w.pushU16BE(payload.length);
  w.pushBytes(payload);
}

function makeDuid(kind, idx) {
  const w = new BufWriter(20);
  if (kind === 0) {
    // DUID-LLT (type 1): hw_type=1, time, 6-byte MAC (14 bytes)
    w.pushU16BE(1);
    w.pushU16BE(1);
    w.pushU32BE(0x2A000000 + idx * 17);
    w.pushBytes(Buffer.from([0x02, 0x11, 0x22, (idx >> 4) & 0xff, idx & 0xff, (idx * 13) & 0xff]));
  } else if (kind === 1) {
    // DUID-EN (type 2): enterprise_num, 8-byte opaque ID (14 bytes)
    w.pushU16BE(2);
    w.pushU32BE(32473);
    w.pushBytes(nextBytes(8));
  } else if (kind === 2) {
    // DUID-LL (type 3): hw_type=1, 6-byte MAC (10 bytes)
    w.pushU16BE(3);
    w.pushU16BE(1);
    w.pushBytes(Buffer.from([0x02, 0xAA, 0xBB, 0xCC, (idx >> 2) & 0xff, idx & 0xff]));
  } else {
    // DUID-UUID (type 4): 16-byte UUID (18 bytes)
    w.pushU16BE(4);
    w.pushBytes(nextBytes(16));
  }
  return w.toBuffer();
}

function buildV6Packet(idx) {
  // 5 DHCPv6 profiles: Solicit(1), Advertise(2), Request(3), Reply(7), Renew(5)
  const kinds = [1, 2, 3, 7, 5];
  const msgType = kinds[idx % kinds.length];
  const hasServerId = msgType !== 1;
  const isServerReply = msgType === 2 || msgType === 7;
  const xid0 = nextU32() & 0xff;
  const xid1 = nextU32() & 0xff;
  const xid2 = nextU32() & 0xff;

  const w = new BufWriter(320);
  w.pushU8(msgType);
  w.pushU8(xid0);
  w.pushU8(xid1);
  w.pushU8(xid2);

  // Emit options in STRICTLY ASCENDING u16 code order!
  // 1: ClientId
  encodeV6Option(w, 1, makeDuid(idx % 4, idx));

  // 2: ServerId
  if (hasServerId) {
    encodeV6Option(w, 2, makeDuid((idx + 1) % 4, idx + 1000));
  }

  // 3: IANA (iaid, t1, t2 + sub-options in ascending order: 5=IAAddr, 13=StatusCode)
  {
    const ia = new BufWriter(96);
    ia.pushU32BE(0x10000000 + idx);
    ia.pushU32BE(1800);
    ia.pushU32BE(2880);
    if (isServerReply || msgType === 3 || msgType === 5) {
      // sub-option 5: IAAddr (24 bytes: addr 16B, pref 4B, valid 4B)
      const aa = new BufWriter(24);
      aa.pushBytes(ip6Bytes(0x2001, 0x0db8, 0x0100 + (idx % 64), 0, 0, 0, 0, 0x1000 + idx));
      aa.pushU32BE(3600);
      aa.pushU32BE(7200);
      encodeV6Option(ia, 5, aa.toBuffer());
    }
    if (isServerReply) {
      // sub-option 13: StatusCode
      const sc = new BufWriter(32);
      sc.pushU16BE(0);
      sc.pushBytes(Buffer.from(V6_STATUS_MSGS[idx % V6_STATUS_MSGS.length], 'utf8'));
      encodeV6Option(ia, 13, sc.toBuffer());
    }
    encodeV6Option(w, 3, ia.toBuffer());
  }

  // 6: ORO (on client messages)
  if (!isServerReply) {
    const oro = new BufWriter(16);
    oro.pushU16BE(23); // DNSServers
    oro.pushU16BE(24); // DomainSearchList
    oro.pushU16BE(31); // SNTPServers
    oro.pushU16BE(32); // InfoRefreshTime
    oro.pushU16BE(39); // ClientFqdn
    oro.pushU16BE(56); // NtpServer
    oro.pushU16BE(82); // SolMaxRt
    oro.pushU16BE(83); // InfMaxRt
    encodeV6Option(w, 6, oro.toBuffer());
  }

  // 7: Preference (on server messages)
  if (isServerReply) {
    encodeV6Option(w, 7, Buffer.from([(idx * 19) & 0xff]));
  }

  // 8: ElapsedTime (on client messages)
  if (!isServerReply) {
    const et = Buffer.allocUnsafe(2);
    et.writeUInt16BE((idx * 15) & 0x0fff, 0);
    encodeV6Option(w, 8, et);
  }

  // 13: Top-level StatusCode (on Reply & Advertise)
  if (isServerReply) {
    const sc = new BufWriter(48);
    sc.pushU16BE(0);
    sc.pushBytes(Buffer.from(`DHCPv6 lease binding confirmed for session #${idx}`, 'utf8'));
    encodeV6Option(w, 13, sc.toBuffer());
  }

  // 14: RapidCommit (on every 2nd Solicit or Reply)
  if ((msgType === 1 || msgType === 7) && idx % 2 === 0) {
    encodeV6Option(w, 14, Buffer.alloc(0));
  }

  // 23: DomainNameServers (on server messages, 4 IPv6 addrs = 64 bytes)
  if (isServerReply) {
    const dns = Buffer.concat([
      ip6Bytes(0x2606, 0x4700, 0x4700, 0, 0, 0, 0, 0x1111),
      ip6Bytes(0x2606, 0x4700, 0x4700, 0, 0, 0, 0, 0x1001),
      ip6Bytes(0x2001, 0x4860, 0x4860, 0, 0, 0, 0, 0x8888),
      ip6Bytes(0x2001, 0x4860, 0x4860, 0, 0, 0, 0, 0x8844),
    ]);
    encodeV6Option(w, 23, dns);
  }

  // 25: IAPD (iaid, t1, t2 + sub-options in ascending order: 13=StatusCode, 26=IAPrefix!)
  {
    const pd = new BufWriter(96);
    pd.pushU32BE(0x20000000 + idx);
    pd.pushU32BE(900);
    pd.pushU32BE(1440);
    if (isServerReply && idx % 2 === 0) {
      // sub-option 13: StatusCode (13 < 26!)
      const sc = new BufWriter(24);
      sc.pushU16BE(0);
      sc.pushBytes(Buffer.from('PD ok', 'utf8'));
      encodeV6Option(pd, 13, sc.toBuffer());
    }
    if (isServerReply || msgType === 3 || msgType === 5) {
      // sub-option 26: IAPrefix (25 bytes: pref 4B, valid 4B, prefix_len 1B, prefix 16B)
      const pf = new BufWriter(25);
      pf.pushU32BE(1800);
      pf.pushU32BE(3600);
      pf.pushU8(56);
      pf.pushBytes(ip6Bytes(0x2001, 0x0db8, 0x8000 + (idx % 256), 0, 0, 0, 0, 0));
      encodeV6Option(pd, 26, pf.toBuffer());
    }
    encodeV6Option(w, 25, pd.toBuffer());
  }

  return w.toBuffer();
}

// ---------------------------------------------------------------------------
// Generate 600 packets (350 DHCPv4 + 250 DHCPv6, interleaved deterministically)
// ---------------------------------------------------------------------------
const stream = new BufWriter(240 * 1024);
let v4Count = 0;
let v6Count = 0;
let v4Bytes = 0;
let v6Bytes = 0;

for (let i = 0; i < 600; i++) {
  const emitV4 = (v4Count < 350) && (v6Count >= 250 || (i % 12) < 7);
  if (emitV4) {
    const pkt = buildV4Packet(v4Count);
    stream.pushU8(4);
    stream.pushU16BE(pkt.length);
    stream.pushBytes(pkt);
    v4Count++;
    v4Bytes += pkt.length;
  } else {
    const pkt = buildV6Packet(v6Count);
    stream.pushU8(6);
    stream.pushU16BE(pkt.length);
    stream.pushBytes(pkt);
    v6Count++;
    v6Bytes += pkt.length;
  }
}

const outBuf = stream.toBuffer();
writeFileSync(OUT_PATH, outBuf);
const sha256 = createHash('sha256').update(outBuf).digest('hex');

// ---------------------------------------------------------------------------
// Independent JS Wire Oracle (reads back fixture.bin from scratch!)
// ---------------------------------------------------------------------------
function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}
function foldBytes(h, buf, start, len) {
  let acc = h;
  for (let i = 0; i < len; i++) {
    acc = ((acc ^ BigInt(buf[start + i])) * FNV_PRIME) & MASK64;
  }
  return acc;
}

function oracleOneCall(data) {
  let pos = 0;
  let h = FNV_OFFSET;
  let count = 0;

  while (pos < data.length) {
    if (data.length - pos < 3) throw new Error('truncated frame header');
    const tag = data[pos];
    const len = data.readUInt16BE(pos + 1);
    pos += 3;
    if (len === 0 || data.length - pos < len) throw new Error('truncated frame body');
    const pkt = data.subarray(pos, pos + len);
    pos += len;

    h = mix(h, tag);
    h = mix(h, len);

    if (tag === 4) {
      if (pkt.length < 240) throw new Error('v4 short');
      if (pkt.readUInt32BE(236) !== MAGIC_COOKIE) throw new Error('v4 bad cookie');
      const op = pkt[0];
      const htype = pkt[1];
      const hlen = pkt[2];
      const hops = pkt[3];
      if (hlen > 16) throw new Error('v4 bad hlen');
      const xid = pkt.readUInt32BE(4);
      const secs = pkt.readUInt16BE(8);
      const flags = pkt.readUInt16BE(10);
      const ciaddr = pkt.readUInt32BE(12);
      const yiaddr = pkt.readUInt32BE(16);
      const siaddr = pkt.readUInt32BE(20);
      const giaddr = pkt.readUInt32BE(24);

      h = mix(h, op);
      h = mix(h, htype);
      h = mix(h, hlen);
      h = mix(h, hops);
      h = mix(h, xid);
      h = mix(h, secs);
      h = mix(h, flags);
      h = mix(h, ciaddr);
      h = mix(h, yiaddr);
      h = mix(h, siaddr);
      h = mix(h, giaddr);
      h = mix(h, hlen);
      h = foldBytes(h, pkt, 28, hlen);

      let opos = 240;
      let optCount = 0;
      let prevCode = -1;
      while (opos < pkt.length) {
        const code = pkt[opos++];
        if (code === 0) continue;
        if (code === 255) break;
        if (code <= prevCode) throw new Error(`v4 options not strictly ascending: ${code} after ${prevCode}`);
        prevCode = code;
        const olen = pkt[opos++];
        const ostart = opos;
        opos += olen;

        h = mix(h, code);
        switch (code) {
          case 1: case 28: case 50: case 54:
            if (olen !== 4) throw new Error('bad ipv4 opt len');
            h = mix(h, pkt.readUInt32BE(ostart));
            break;
          case 3: case 6: case 42: {
            if (olen % 4 !== 0) throw new Error('bad ipv4 list len');
            const n = olen / 4;
            h = mix(h, n);
            for (let k = 0; k < n; k++) h = mix(h, pkt.readUInt32BE(ostart + k * 4));
            break;
          }
          case 12: case 15: case 55: case 60: case 61:
            h = mix(h, olen);
            h = foldBytes(h, pkt, ostart, olen);
            break;
          case 51: case 58: case 59:
            if (olen !== 4) throw new Error('bad u32 opt len');
            h = mix(h, pkt.readUInt32BE(ostart));
            break;
          case 53:
            if (olen !== 1) throw new Error('bad mtype len');
            h = mix(h, pkt[ostart]);
            break;
          case 57:
            if (olen !== 2) throw new Error('bad u16 opt len');
            h = mix(h, pkt.readUInt16BE(ostart));
            break;
          case 82: {
            let spos = ostart;
            const send = ostart + olen;
            let subCount = 0;
            let prevSub = -1;
            while (spos < send) {
              const scode = pkt[spos++];
              if (scode <= prevSub) throw new Error('v4 relay subopts not ascending');
              prevSub = scode;
              const slen = pkt[spos++];
              const sstart = spos;
              spos += slen;
              h = mix(h, scode);
              if (scode === 1 || scode === 2) {
                h = mix(h, slen);
                h = foldBytes(h, pkt, sstart, slen);
              } else if (scode === 5) {
                if (slen !== 4) throw new Error('bad link selection len');
                h = mix(h, pkt.readUInt32BE(sstart));
              } else {
                throw new Error(`unexpected relay subcode ${scode}`);
              }
              subCount++;
            }
            h = mix(h, subCount);
            break;
          }
          default:
            throw new Error(`unexpected v4 option ${code}`);
        }
        optCount++;
      }
      h = mix(h, optCount);
    } else if (tag === 6) {
      if (pkt.length < 4) throw new Error('v6 short');
      const mtype = pkt[0];
      const xid = (pkt[1] << 16) | (pkt[2] << 8) | pkt[3];
      h = mix(h, mtype);
      h = mix(h, xid);

      let opos = 4;
      let optCount = 0;
      let prevCode = -1;
      while (opos < pkt.length) {
        const code = pkt.readUInt16BE(opos);
        const olen = pkt.readUInt16BE(opos + 2);
        const ostart = opos + 4;
        opos = ostart + olen;
        if (code <= prevCode) throw new Error(`v6 options not strictly ascending: ${code} after ${prevCode}`);
        prevCode = code;

        h = mix(h, code);
        switch (code) {
          case 1: case 2:
            h = mix(h, olen);
            h = foldBytes(h, pkt, ostart, olen);
            break;
          case 3: {
            h = mix(h, pkt.readUInt32BE(ostart));
            h = mix(h, pkt.readUInt32BE(ostart + 4));
            h = mix(h, pkt.readUInt32BE(ostart + 8));
            let spos = ostart + 12;
            const send = ostart + olen;
            let scount = 0;
            let prevSub = -1;
            while (spos < send) {
              const scode = pkt.readUInt16BE(spos);
              const slen = pkt.readUInt16BE(spos + 2);
              const sstart = spos + 4;
              spos = sstart + slen;
              if (scode <= prevSub) throw new Error('IANA subopts not ascending');
              prevSub = scode;
              h = mix(h, scode);
              if (scode === 5) {
                h = mix(h, pkt.readBigUInt64BE(sstart));
                h = mix(h, pkt.readBigUInt64BE(sstart + 8));
                h = mix(h, pkt.readUInt32BE(sstart + 16));
                h = mix(h, pkt.readUInt32BE(sstart + 20));
              } else if (scode === 13) {
                h = mix(h, pkt.readUInt16BE(sstart));
                h = mix(h, slen - 2);
                h = foldBytes(h, pkt, sstart + 2, slen - 2);
              } else {
                throw new Error(`unexpected IANA subopt ${scode}`);
              }
              scount++;
            }
            h = mix(h, scount);
            break;
          }
          case 6: {
            const n = olen / 2;
            h = mix(h, n);
            for (let k = 0; k < n; k++) h = mix(h, pkt.readUInt16BE(ostart + k * 2));
            break;
          }
          case 7:
            h = mix(h, pkt[ostart]);
            break;
          case 8:
            h = mix(h, pkt.readUInt16BE(ostart));
            break;
          case 13:
            h = mix(h, pkt.readUInt16BE(ostart));
            h = mix(h, olen - 2);
            h = foldBytes(h, pkt, ostart + 2, olen - 2);
            break;
          case 14:
            h = mix(h, 1);
            break;
          case 23: {
            const n = olen / 16;
            h = mix(h, n);
            for (let k = 0; k < n; k++) {
              h = mix(h, pkt.readBigUInt64BE(ostart + k * 16));
              h = mix(h, pkt.readBigUInt64BE(ostart + k * 16 + 8));
            }
            break;
          }
          case 25: {
            h = mix(h, pkt.readUInt32BE(ostart));
            h = mix(h, pkt.readUInt32BE(ostart + 4));
            h = mix(h, pkt.readUInt32BE(ostart + 8));
            let spos = ostart + 12;
            const send = ostart + olen;
            let scount = 0;
            let prevSub = -1;
            while (spos < send) {
              const scode = pkt.readUInt16BE(spos);
              const slen = pkt.readUInt16BE(spos + 2);
              const sstart = spos + 4;
              spos = sstart + slen;
              if (scode <= prevSub) throw new Error('IAPD subopts not ascending');
              prevSub = scode;
              h = mix(h, scode);
              if (scode === 13) {
                h = mix(h, pkt.readUInt16BE(sstart));
                h = mix(h, slen - 2);
                h = foldBytes(h, pkt, sstart + 2, slen - 2);
              } else if (scode === 26) {
                h = mix(h, pkt.readUInt32BE(sstart));
                h = mix(h, pkt.readUInt32BE(sstart + 4));
                h = mix(h, pkt[sstart + 8]);
                h = mix(h, pkt.readBigUInt64BE(sstart + 9));
                h = mix(h, pkt.readBigUInt64BE(sstart + 17));
              } else {
                throw new Error(`unexpected IAPD subopt ${scode}`);
              }
              scount++;
            }
            h = mix(h, scount);
            break;
          }
          default:
            throw new Error(`unexpected v6 option ${code}`);
        }
        optCount++;
      }
      h = mix(h, optCount);
    } else {
      throw new Error(`invalid tag ${tag}`);
    }
    count++;
  }

  return { checksum: mix(h, count), count };
}

const reread = readFileSync(OUT_PATH);
const { checksum, count } = oracleOneCall(reread);

console.log(`fixture.bin: ${outBuf.length} bytes (${(outBuf.length / 1024).toFixed(1)} KiB)`);
console.log(`packets: ${count} (DHCPv4=${v4Count} [${v4Bytes} B], DHCPv6=${v6Count} [${v6Bytes} B])`);
console.log(`sha256:   ${sha256}`);
console.log(`oracle:   0x${checksum.toString(16).padStart(16, '0')} (${checksum.toString(10)})`);
