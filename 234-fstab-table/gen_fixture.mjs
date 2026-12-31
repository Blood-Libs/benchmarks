#!/usr/bin/env node
// Deterministic enterprise `/etc/fstab` (`fstab(5)`) benchmark fixture generator
// and independent byte-level FNV-1a 64-bit parity oracle.
//
// Zero Math.random(), zero Date/time — running twice produces the exact same SHA-256.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// Deterministic Mulberry32 PRNG
function makeRng(seed) {
  let state = seed >>> 0;
  return function nextU32() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

const rng = makeRng(0x234f57ab);

function pick(arr) {
  return arr[rng() % arr.length];
}

function hexByte() {
  return (rng() & 0xff).toString(16).padStart(2, "0");
}

function makeUuid() {
  const b = [];
  for (let i = 0; i < 16; i++) b.push(hexByte());
  // RFC 4122 v4-shaped deterministic UUID
  b[6] = ((parseInt(b[6], 16) & 0x0f) | 0x40).toString(16).padStart(2, "0");
  b[8] = ((parseInt(b[8], 16) & 0x3f) | 0x80).toString(16).padStart(2, "0");
  return `${b.slice(0, 4).join("")}-${b.slice(4, 6).join("")}-${b.slice(6, 8).join("")}-${b.slice(8, 10).join("")}-${b.slice(10, 16).join("")}`;
}

function makeFatUuid() {
  return `${hexByte().toUpperCase()}${hexByte().toUpperCase()}-${hexByte().toUpperCase()}${hexByte().toUpperCase()}`;
}

function pad4(n) {
  return String(n).padStart(4, "0");
}

function buildFixture() {
  const chunks = [];
  const pushLf = (line) => chunks.push(line + "\n");
  const pushCrLf = (line) => chunks.push(line + "\r\n");

  // 1. Standard Linux cluster header and core OS mounts
  pushLf("# /etc/fstab: static file system information.");
  pushLf("#");
  pushLf("# Use 'blkid' to print the universally unique identifier for a device;");
  pushLf("# this may be used with UUID= or PARTUUID= as a robust identifier.");
  pushLf("# <file system>\t<mount point>\t<type>\t<options>\t<dump>\t<pass>");
  pushLf("");
  pushLf(`UUID=${makeUuid()}\t/\text4\trw,noatime,nodiratime,errors=remount-ro,commit=30,discard\t0\t1`);
  pushLf(`UUID=${makeFatUuid()}\t/boot/efi\tvfat\trw,relatime,fmask=0077,dmask=0077,codepage=437,iocharset=iso8859-1,shortname=mixed,errors=remount-ro\t0\t2`);
  pushLf(`PARTUUID=${makeUuid()}\t/boot\text4\tdefaults,nosuid,nodev,noexec,relatime\t0\t2`);
  pushLf(`/dev/mapper/vg0-swap_01\tnone\tswap\tsw,pri=100,discard=pages\t0\t0`);
  pushLf(`/dev/mapper/vg0-var_log\t/var/log\txfs\trw,noatime,nodiratime,nosuid,nodev,noexec,inode64,logbufs=8,logbsize=32k,noquota\t0\t2`);
  pushLf(`tmpfs\t/tmp\ttmpfs\trw,nosuid,nodev,size=16G,nr_inodes=1048576,mode=1777\t0\t0`);
  pushLf(`proc\t/proc\tproc\tdefaults,hidepid=2,gid=26\t0\t0`);
  pushLf(`sysfs\t/sys\tsysfs\trw,nosuid,nodev,noexec,relatime\t0\t0`);
  pushLf(`devpts\t/dev/pts\tdevpts\trw,nosuid,noexec,relatime,gid=5,mode=620,ptmxmode=000\t0\t0`);
  pushLf(`overlay\t/var/lib/containers/merged\toverlay\tlowerdir=/var/lib/containers/lower,upperdir=/var/lib/containers/upper,workdir=/var/lib/containers/work,index=off,metacopy=on\t0\t0`);
  pushLf(`LABEL=Backup\\040Archive\t/mnt/backup\\040archive\text4\tdefaults,noatime,nofail,x-systemd.automount,x-systemd.idle-timeout=300\t0\t2`);
  pushLf(`PARTLABEL=Media\\040Vault\\134A\t/mnt/media\\040vault\txfs\trw,noatime,inode64,allocsize=64m,nofail\t0\t2`);
  pushLf(`ID=nvme-STORAGE_CTRL_0001-part1\t/mnt/nvme-id\text4\tdefaults,noatime,discard,nofail\t0\t2`);
  pushLf(`PATH=pci-0000:03:00.0-nvme-1-part2\t/mnt/nvme-path\text4\tdefaults,noatime,nofail\t0\t2`);
  pushLf(`[fd00:10:20::1]:/exports/shared/v6\t/mnt/nfs-v6\tnfs4\trw,hard,intr,rsize=1048576,wsize=1048576,timeo=600,retrans=2,_netdev,nofail\t0\t0`);
  pushLf(`//smb01.example.internal/artifacts\t/mnt/smb/artifacts\tcifs\tcredentials=/etc/smb/creds,vers=3.1.1,uid=1000,gid=1000,file_mode=0640,dir_mode=0750,iocharset=utf8,_netdev,nofail\t0\t0`);
  pushLf("");

  const ext4Opts = [
    "rw,noatime,errors=remount-ro,data=ordered,commit=30",
    "defaults,noatime,discard,stripe=64,nofail",
    "rw,relatime,nosuid,nodev,acl,errors=remount-ro",
    "rw,noatime,nodiratime,data=writeback,nofail",
  ];
  const xfsOpts = [
    "rw,noatime,attr2,inode64,logbufs=8,logbsize=32k,noquota",
    "rw,relatime,inode64,allocsize=64m,largeio,nofail",
    "rw,noatime,nosuid,nodev,inode64,discard,prjquota",
  ];
  const btrfsOpts = [
    "rw,noatime,ssd,compress=zstd:3,space_cache=v2,discard=async",
    "rw,relatime,compress=lz4,space_cache=v2,commit=120,nofail",
    "rw,noatime,ssd,compress=zstd:1,space_cache=v2,autodefrag",
  ];
  const nfsOpts = [
    "rw,vers=4.2,proto=tcp,hard,rsize=1048576,wsize=1048576,_netdev,nofail",
    "ro,vers=4.1,proto=tcp,soft,timeo=150,retrans=3,_netdev,nofail",
    "rw,vers=4.2,sec=krb5i,hard,nconnect=4,_netdev,x-systemd.automount",
  ];
  const cifsOpts = [
    "credentials=/etc/smb/creds,vers=3.1.1,seal,uid=2000,gid=2000,_netdev,nofail",
    "credentials=/etc/smb/ro,ro,vers=3.0,uid=2001,gid=2001,iocharset=utf8,_netdev",
  ];
  const tmpfsOpts = [
    "rw,nosuid,nodev,noexec,size=4G,nr_inodes=262144,mode=1777",
    "rw,nosuid,nodev,size=8G,nr_inodes=524288,mode=0755",
  ];
  const vfatOpts = [
    "rw,relatime,fmask=0022,dmask=0022,codepage=437,iocharset=utf8,shortname=mixed",
    "ro,nosuid,nodev,noexec,fmask=0133,dmask=0022,utf8,nofail",
  ];

  const racks = ["r01", "r02", "r03", "r04", "r05", "r06", "r07", "r08"];
  const nfsHosts = [
    "nfs01.example.internal",
    "nfs02.example.internal",
    "stor-a.example.internal",
    "10.40.12.10",
    "10.40.12.11",
    "[fd00:10:20::2]",
  ];
  const smbHosts = ["smb01.example.internal", "smb02.example.internal"];

  // 2. Enterprise cluster storage nodes: 2,160 entries across 36 rack/tier blocks
  const TOTAL_BLOCKS = 36;
  const ENTRIES_PER_BLOCK = 60;
  let globalIdx = 1;

  for (let blk = 0; blk < TOTAL_BLOCKS; blk++) {
    const useCrLf = blk >= 32; // Last 4 blocks use CRLF endings
    const emit = useCrLf ? pushCrLf : pushLf;
    const rack = racks[blk % racks.length];

    emit(`# --- Block ${String(blk + 1).padStart(2, "0")} (${rack}, tier ${(blk % 4) + 1}) ---`);
    if (blk % 3 === 0) {
      emit(`  # managed by fleet storage orchestrator`);
    }

    for (let j = 0; j < ENTRIES_PER_BLOCK; j++) {
      const id = pad4(globalIdx);
      const kind = globalIdx % 12;
      const sep = (j % 3 === 0) ? "\t" : "   ";
      // Mix 6-field (majority), 5-field, and 4-field entries per fstab(5)
      const fieldStyle = globalIdx % 25;

      let spec;
      let mp;
      let vfs;
      let opts;
      let freq = 0;
      let passno = 0;

      if (kind === 0 || kind === 1) {
        spec = `UUID=${makeUuid()}`;
        mp = `/mnt/storage/${rack}/data_${id}`;
        vfs = "ext4";
        opts = pick(ext4Opts);
        freq = 0;
        passno = 2;
      } else if (kind === 2 || kind === 3) {
        spec = `UUID=${makeUuid()}`;
        mp = `/mnt/storage/${rack}/xfs_${id}`;
        vfs = "xfs";
        opts = pick(xfsOpts);
        freq = 0;
        passno = 2;
      } else if (kind === 4) {
        spec = `PARTUUID=${makeUuid()}`;
        mp = `/mnt/storage/${rack}/btrfs_${id}`;
        vfs = "btrfs";
        opts = `${pick(btrfsOpts)},subvol=@vol_${id}`;
        freq = 0;
        passno = 0;
      } else if (kind === 5) {
        spec = `/dev/mapper/vg_${rack}-lv_${id}`;
        mp = `/srv/volumes/${rack}/lv_${id}`;
        vfs = (j % 2 === 0) ? "xfs" : "ext4";
        opts = (vfs === "xfs") ? pick(xfsOpts) : pick(ext4Opts);
        freq = (j % 5 === 0) ? 1 : 0;
        passno = 2;
      } else if (kind === 6) {
        // Escaped octal spaces (`\040`) and backslash (`\134`) in LABEL and mountpoint
        const escSpec = (j % 4 === 0) ? `LABEL=Tier\\040${id}\\134A` : `LABEL=Pool\\040${rack}\\040${id}`;
        spec = escSpec;
        mp = `/mnt/archive\\040tier/${rack}/pool\\040${id}`;
        vfs = "ext4";
        opts = `${pick(ext4Opts)},x-systemd.device-timeout=30s`;
        freq = 0;
        passno = 2;
      } else if (kind === 7) {
        spec = `${pick(nfsHosts)}:/exports/${rack}/shard_${id}`;
        mp = `/mnt/nfs/${rack}/shard_${id}`;
        vfs = "nfs4";
        opts = pick(nfsOpts);
        freq = 0;
        passno = 0;
      } else if (kind === 8) {
        spec = `//${pick(smbHosts)}/dept_${rack}_${id}`;
        mp = `/mnt/cifs/${rack}/dept_${id}`;
        vfs = "cifs";
        opts = pick(cifsOpts);
        freq = 0;
        passno = 0;
      } else if (kind === 9) {
        spec = "tmpfs";
        mp = `/run/scratch/${rack}/job_${id}`;
        vfs = "tmpfs";
        opts = (j % 5 === 0)
          ? `rw,nosuid,nodev,context="system_u:object_r:tmp_t:s0:c${100 + (blk % 50)},c${200 + (j % 50)}",size=2G,mode=1777`
          : pick(tmpfsOpts);
        freq = 0;
        passno = 0;
      } else if (kind === 10) {
        spec = "overlay";
        mp = `/var/lib/pods/${rack}/pod_${id}/merged`;
        vfs = "overlay";
        opts = `lowerdir=/var/lib/pods/base_${id}/ro,upperdir=/var/lib/pods/${rack}/pod_${id}/upper,workdir=/var/lib/pods/${rack}/pod_${id}/work,index=off`;
        freq = 0;
        passno = 0;
      } else {
        if (j % 3 === 0) {
          spec = `/dev/disk/by-partlabel/swap_${rack}_${id}`;
          mp = "none";
          vfs = "swap";
          opts = `sw,pri=${10 + (j % 90)},discard`;
          freq = 0;
          passno = 0;
        } else {
          spec = `UUID=${makeFatUuid()}`;
          mp = `/mnt/efi/${rack}/esp_${id}`;
          vfs = "vfat";
          opts = pick(vfatOpts);
          freq = 0;
          passno = 2;
        }
      }

      if (fieldStyle === 0 && freq === 0 && passno === 0) {
        // 4-field fstab(5) entry (omits dump & passno -> defaults to 0, 0)
        emit(`${spec}${sep}${mp}${sep}${vfs}${sep}${opts}`);
      } else if (fieldStyle === 1 && passno === 0) {
        // 5-field fstab(5) entry (omits passno -> defaults to 0)
        emit(`${spec}${sep}${mp}${sep}${vfs}${sep}${opts}${sep}${freq}`);
      } else {
        emit(`${spec}${sep}${mp}${sep}${vfs}${sep}${opts}${sep}${freq}${sep}${passno}`);
      }

      globalIdx++;
    }
    emit("");
  }

  return Buffer.from(chunks.join(""), "utf8");
}

// ---------------------------------------------------------------------------
// Independent Byte-Level JS Parity Oracle (matches Blood `fstab_table` and Rust `mount-fstab 0.1.1`)
// ---------------------------------------------------------------------------
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function decodeEscapes(raw) {
  let out = "";
  let i = 0;
  while (i < raw.length) {
    if (raw[i] === "\\") {
      if (i + 3 < raw.length && /^[0-7]{3}$/.test(raw.slice(i + 1, i + 4))) {
        const val = parseInt(raw.slice(i + 1, i + 4), 8) & 0xff;
        out += String.fromCharCode(val);
        i += 4;
        continue;
      }
      if (i + 1 < raw.length && raw[i + 1] === "\\") {
        out += "\\";
        i += 2;
        continue;
      }
      if (i + 1 < raw.length) {
        out += "\\" + raw[i + 1];
        i += 2;
      } else {
        out += "\\";
        i += 1;
      }
    } else {
      out += raw[i];
      i += 1;
    }
  }
  return out;
}

function splitOptions(raw) {
  if (raw.length === 0) return [];
  const items = [];
  let start = 0;
  let quote = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote === null && (ch === '"' || ch === "'")) {
      quote = ch;
    } else if (quote !== null && ch === quote) {
      quote = null;
    } else if (quote === null && ch === ",") {
      items.push(raw.slice(start, i));
      start = i + 1;
    }
  }
  items.push(raw.slice(start));
  return items;
}

function oracleOneCall(buf) {
  if (buf.length === 0) return { checksum: REJECTED, entries: 0, comments: 0, blanks: 0 };
  const text = buf.toString("utf8");
  let h = FNV_OFFSET;
  let entries = 0;
  let comments = 0;
  let blanks = 0;

  const lines = text.split("\n");
  // Drop trailing empty string after final '\n' (matching Rust `.lines()`)
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }

  for (const rawLine of lines) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const trimmed = line.replace(/^[ \t]+/, "");
    if (trimmed.length === 0) {
      blanks++;
      continue;
    }
    if (trimmed[0] === "#") {
      comments++;
      continue;
    }
    const fields = trimmed.split(/[ \t]+/).filter((s) => s.length > 0);
    if (fields.length < 3) throw new Error(`Invalid line: ${line}`);

    const spec = Buffer.from(decodeEscapes(fields[0]), "utf8");
    const mp = Buffer.from(decodeEscapes(fields[1]), "utf8");
    const vfs = Buffer.from(fields[2], "utf8");
    const rawOpts = fields.length >= 4 ? fields[3] : "";
    const freq = fields.length >= 5 ? parseInt(fields[4], 10) : 0;
    const passno = fields.length >= 6 ? parseInt(fields[5], 10) : 0;

    entries++;
    h = mix(h, spec.length);
    h = foldBytes(h, spec);
    h = mix(h, mp.length);
    h = foldBytes(h, mp);
    h = mix(h, vfs.length);
    h = foldBytes(h, vfs);

    const optTokens = splitOptions(rawOpts);
    let optCount = 0;
    for (const tok of optTokens) {
      optCount++;
      const dec = decodeEscapes(tok);
      const eq = dec.indexOf("=");
      if (eq >= 0) {
        const k = Buffer.from(dec.slice(0, eq), "utf8");
        let vStr = dec.slice(eq + 1);
        if (
          vStr.length >= 2 &&
          ((vStr[0] === '"' && vStr[vStr.length - 1] === '"') ||
            (vStr[0] === "'" && vStr[vStr.length - 1] === "'"))
        ) {
          vStr = vStr.slice(1, -1);
        }
        const v = Buffer.from(vStr, "utf8");
        h = mix(h, k.length);
        h = foldBytes(h, k);
        h = mix(h, 1);
        h = mix(h, v.length);
        h = foldBytes(h, v);
      } else {
        const k = Buffer.from(dec, "utf8");
        h = mix(h, k.length);
        h = foldBytes(h, k);
        h = mix(h, 0);
      }
    }
    h = mix(h, optCount);
    h = mix(h, freq);
    h = mix(h, passno);
  }

  h = mix(h, entries);
  if (h === REJECTED) h = h ^ 1n;
  return { checksum: h, entries, comments, blanks };
}

const data = buildFixture();
fs.writeFileSync(OUT_PATH, data);
const sha256 = crypto.createHash("sha256").update(data).digest("hex");
const oracle = oracleOneCall(data);

console.log(`wrote ${OUT_PATH}`);
console.log(`size: ${data.length} bytes (${(data.length / 1024).toFixed(2)} KiB)`);
console.log(`sha256: ${sha256}`);
console.log(`counts: entries=${oracle.entries} comments=${oracle.comments} blanks=${oracle.blanks}`);
console.log(`fnv1a_hex: 0x${oracle.checksum.toString(16).padStart(16, "0")}`);
console.log(`fnv1a_dec: ${oracle.checksum.toString(10)}`);
