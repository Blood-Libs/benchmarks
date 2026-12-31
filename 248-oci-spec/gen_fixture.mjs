#!/usr/bin/env node
// Deterministic OCI Image v1.1 + Runtime v1.2 binary bundle generator & independent JS FNV-1a oracle.
// Format: sequence of records: [u8 kind][u32 LE payload_len][utf8 json_payload]
//   kind = 1: 40 ImageIndex JSON payloads (multi-arch + attestations + subject + annotations)
//   kind = 2: 80 ImageManifest JSON payloads (config + 6..12 layers gzip/zstd + subject + artifactType)
//   kind = 3: 60 ImageConfiguration JSON payloads (created, arch/os, config, rootfs.diff_ids, history)
//   kind = 4: 40 RuntimeSpec (config.json) JSON payloads (ociVersion 1.2.0, root, process, mounts, linux)

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(0x2480c15e);
const randInt = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
const pick = (arr) => arr[Math.floor(rng() * arr.length)];

const HEX = "0123456789abcdef";
function randDigest(alg = "sha256") {
  const n = alg === "sha512" ? 128 : alg === "sha384" ? 96 : 64;
  let out = alg + ":";
  for (let i = 0; i < n; i++) {
    out += HEX[Math.floor(rng() * 16)];
  }
  return out;
}

const SERVICES = [
  "gateway", "ledger", "catalog", "scheduler", "telemetry",
  "worker", "indexer", "router", "storage", "authz",
  "metrics", "collector", "dispatcher", "compiler", "cache",
];
const TEAMS = ["platform", "core", "edge", "compute", "runtime", "mesh"];
const LAYER_MTS = [
  "application/vnd.oci.image.layer.v1.tar+gzip",
  "application/vnd.oci.image.layer.v1.tar+zstd",
  "application/vnd.oci.image.layer.v1.tar",
];
const PLATFORMS = [
  { architecture: "amd64", os: "linux" },
  { architecture: "arm64", os: "linux", variant: "v8" },
  { architecture: "arm", os: "linux", variant: "v7" },
  { architecture: "ppc64le", os: "linux" },
  { architecture: "s390x", os: "linux" },
  { architecture: "riscv64", os: "linux" },
  { architecture: "amd64", os: "windows", os_version: "10.0.20348.2031", os_features: ["win32k"] },
  { architecture: "wasm", os: "wasi" },
];
const ALL_CAPS = [
  "CAP_AUDIT_WRITE", "CAP_CHOWN", "CAP_DAC_OVERRIDE", "CAP_FOWNER",
  "CAP_FSETID", "CAP_KILL", "CAP_MKNOD", "CAP_NET_BIND_SERVICE",
  "CAP_NET_RAW", "CAP_SETFCAP", "CAP_SETGID", "CAP_SETPCAP",
  "CAP_SETUID", "CAP_SYS_CHROOT", "CAP_PERFMON", "CAP_BPF",
];
const ALL_RLIMITS = [
  "RLIMIT_NOFILE", "RLIMIT_CORE", "RLIMIT_NPROC",
  "RLIMIT_MEMLOCK", "RLIMIT_AS", "RLIMIT_CPU",
];

function makeTimestamp(idx) {
  const day = String(1 + (idx % 28)).padStart(2, "0");
  const hour = String(idx % 24).padStart(2, "0");
  const min = String((idx * 7) % 60).padStart(2, "0");
  const sec = String((idx * 13) % 60).padStart(2, "0");
  return `2026-04-${day}T${hour}:${min}:${sec}Z`;
}

function makeImageIndex(idx) {
  const svc = SERVICES[idx % SERVICES.length];
  const team = TEAMS[idx % TEAMS.length];
  const ver = `1.${idx % 12}.${randInt(0, 9)}`;
  const nPlat = 2 + (idx % 2); // 2..3 platforms + 1 attestation
  const manifests = [];
  for (let i = 0; i < nPlat; i++) {
    const basePl = PLATFORMS[(idx + i) % PLATFORMS.length];
    const plat = { architecture: basePl.architecture, os: basePl.os };
    if (basePl.variant) plat.variant = basePl.variant;
    if (basePl.os_version) plat.os_version = basePl.os_version;
    if (basePl.os_features) plat.os_features = [...basePl.os_features];
    const desc = {
      mediaType: "application/vnd.oci.image.manifest.v1+json",
      digest: randDigest(i === 0 && idx % 5 === 0 ? "sha384" : "sha256"),
      size: randInt(1200, 18500),
      platform: plat,
    };
    if (i === 0 && idx % 2 === 0) {
      desc.annotations = {
        "org.opencontainers.image.ref.name": `${ver}-${plat.os}-${plat.architecture}`,
      };
    }
    manifests.push(desc);
  }
  // Attestation descriptor
  manifests.push({
    mediaType: "application/vnd.oci.image.manifest.v1+json",
    digest: randDigest("sha256"),
    size: randInt(900, 4096),
    artifactType: "application/vnd.in-toto+json",
    annotations: {
      "vnd.example.reference.type": "attestation-manifest",
    },
  });

  const obj = {
    schemaVersion: 2,
    mediaType: "application/vnd.oci.image.index.v1+json",
    manifests,
    annotations: {
      "org.opencontainers.image.version": ver,
      "org.opencontainers.image.source": `https://git.example.test/${team}/${svc}`,
    },
  };
  if (idx % 3 === 0) {
    obj.artifactType = "application/vnd.example.release.v1+json";
    obj.subject = {
      mediaType: "application/vnd.oci.image.manifest.v1+json",
      digest: manifests[0].digest,
      size: manifests[0].size,
    };
  }
  return obj;
}

function makeImageManifest(idx) {
  const svc = SERVICES[idx % SERVICES.length];
  const team = TEAMS[(idx + 2) % TEAMS.length];
  const ver = `2.${idx % 20}.${randInt(0, 15)}`;
  const nLayers = 6 + (idx % 7); // 6..12 layers
  const layers = [];
  for (let i = 0; i < nLayers; i++) {
    const mt = i === 0
      ? "application/vnd.oci.image.layer.v1.tar+gzip"
      : LAYER_MTS[(idx + i) % LAYER_MTS.length];
    layers.push({
      mediaType: mt,
      digest: randDigest("sha256"),
      size: randInt(8192, 48_000_000),
    });
  }
  const obj = {
    schemaVersion: 2,
    mediaType: "application/vnd.oci.image.manifest.v1+json",
    config: {
      mediaType: "application/vnd.oci.image.config.v1+json",
      digest: randDigest("sha256"),
      size: randInt(1024, 12288),
    },
    layers,
  };
  if (idx % 2 === 0) {
    obj.annotations = {
      "org.opencontainers.image.title": `${team}/${svc}`,
      "org.opencontainers.image.version": ver,
    };
  }
  if (idx % 4 === 0) {
    obj.artifactType = "application/vnd.example.svc.v1+json";
    obj.subject = {
      mediaType: "application/vnd.oci.image.manifest.v1+json",
      digest: randDigest("sha256"),
      size: randInt(1024, 8192),
    };
  }
  return obj;
}

function makeImageConfig(idx) {
  const svc = SERVICES[idx % SERVICES.length];
  const team = TEAMS[(idx + 1) % TEAMS.length];
  const pl = PLATFORMS[idx % 4];
  const nDiffs = 2; // 2 base layers + 1 empty metadata history entry
  const diff_ids = [];
  const history = [];
  for (let i = 0; i < nDiffs; i++) {
    diff_ids.push(randDigest("sha256"));
    history.push({
      created: makeTimestamp(idx + i),
      created_by: i === 0 ? `ADD rootfs.tar.zst /` : `COPY ${svc} /bin/`,
      empty_layer: false,
    });
  }
  history.push({
    created: makeTimestamp(idx + nDiffs),
    created_by: `ENTRYPOINT ["/bin/${svc}"]`,
    empty_layer: true,
  });

  const obj = {
    created: makeTimestamp(idx + 120),
    architecture: pl.architecture,
    os: pl.os,
    config: {
      User: `${1000 + (idx % 50)}:${1000 + (idx % 50)}`,
      ExposedPorts: {
        [`${8000 + (idx % 100)}/tcp`]: {},
        [`${9000 + (idx % 100)}/tcp`]: {},
      },
      Env: [
        "PATH=/usr/bin:/bin",
        `SVC=${svc}`,
        `TEAM=${team}`,
      ],
      Entrypoint: [`/bin/${svc}`],
      Cmd: ["--port", `${8000 + (idx % 100)}`],
      Volumes: { [`/var/lib/${svc}`]: {} },
      WorkingDir: `/srv/${svc}`,
      Labels: {
        "org.opencontainers.image.title": svc,
        "org.opencontainers.image.version": `3.${idx % 10}.0`,
      },
      StopSignal: idx % 2 === 0 ? "SIGTERM" : "SIGINT",
    },
    rootfs: {
      type: "layers",
      diff_ids,
    },
    history,
  };
  if (pl.variant) obj.variant = pl.variant;
  if (idx % 3 === 0) obj["os.version"] = "6.8.12";
  return obj;
}

function makeRuntimeSpec(idx) {
  const svc = SERVICES[idx % SERVICES.length];
  const uid = 1000 + (idx % 200);
  const gid = 1000 + (idx % 200);
  const capOffset = idx % 8;
  const bounding = ALL_CAPS.slice(capOffset, capOffset + 4);
  const permitted = bounding.slice(0, 2);
  const effective = [bounding[0]];
  const ambient = [bounding[0]];

  const rlimits = [
    { type: ALL_RLIMITS[0], hard: 65536, soft: 16384 },
    { type: ALL_RLIMITS[1 + (idx % 4)], hard: 4096, soft: 2048 },
  ];

  const mounts = [
    { destination: "/proc", type: "proc", source: "proc" },
    { destination: "/dev", type: "tmpfs", source: "tmpfs", options: ["nosuid", "mode=755"] },
    { destination: `/var/lib/${svc}`, type: "bind", source: `/srv/${svc}`, options: ["rbind", "rw"] },
  ];

  return {
    ociVersion: "1.2.0",
    hostname: `${svc}-${String(idx).padStart(2, "0")}`,
    domainname: "mesh.example.test",
    root: {
      path: "rootfs",
      readonly: idx % 2 === 0,
    },
    process: {
      terminal: false,
      user: {
        uid,
        gid,
        umask: 18,
        additionalGids: [100, 200 + (idx % 10)],
      },
      args: [`/bin/${svc}`, "--serve"],
      env: ["PATH=/usr/bin:/bin", `SVC=${svc}`],
      cwd: `/srv/${svc}`,
      capabilities: {
        bounding,
        effective,
        inheritable: [],
        permitted,
        ambient,
      },
      rlimits,
      noNewPrivileges: true,
      oomScoreAdj: -200 + (idx % 5) * 100,
    },
    mounts,
    linux: {
      namespaces: [
        { type: "pid" },
        { type: "network", path: `/run/netns/cni-${idx}` },
        { type: "ipc" },
        { type: "mount" },
      ],
      cgroupsPath: `/pods/p-${idx}/${svc}`,
      resources: {
        memory: {
          limit: (256 + (idx % 8) * 128) * 1048576,
          reservation: 134217728,
          swap: 536870912,
          swappiness: 10,
          disableOOMKiller: false,
        },
        cpu: {
          shares: 512 + (idx % 4) * 256,
          quota: 100000 * (1 + (idx % 4)),
          period: 100000,
          cpus: `0-${1 + (idx % 4)}`,
        },
        pids: {
          limit: 1024 + (idx % 4) * 1024,
        },
      },
      maskedPaths: ["/proc/kcore", "/proc/keys"],
      readonlyPaths: ["/proc/bus", "/proc/sys"],
      rootfsPropagation: "rprivate",
      sysctl: { "net.core.somaxconn": "1024" },
    },
    annotations: {
      "com.example.workload": svc,
      "com.example.replica": String(idx),
    },
  };
}

// Build binary bundle: 40 Index + 80 Manifest + 60 Config + 40 RuntimeSpec = 220 OCI documents
const records = [];
for (let i = 0; i < 40; i++) records.push([1, makeImageIndex(i)]);
for (let i = 0; i < 80; i++) records.push([2, makeImageManifest(i)]);
for (let i = 0; i < 60; i++) records.push([3, makeImageConfig(i)]);
for (let i = 0; i < 40; i++) records.push([4, makeRuntimeSpec(i)]);

const chunks = [];
for (const [kind, obj] of records) {
  const payload = Buffer.from(JSON.stringify(obj), "utf8");
  const hdr = Buffer.alloc(5);
  hdr.writeUInt8(kind, 0);
  hdr.writeUInt32LE(payload.length, 1);
  chunks.push(hdr, payload);
}
const bundle = Buffer.concat(chunks);
fs.writeFileSync(OUT_PATH, bundle);

const sha256 = crypto.createHash("sha256").update(bundle).digest("hex");

// ---------------------------------------------------------------------------
// Independent JS Oracle — Exact Canonical FNV-1a 64-bit Checksum Verification
// ---------------------------------------------------------------------------

const MASK64 = 0xffffffffffffffffn;
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;

const TAG_BUNDLE = 0x01n;
const TAG_INDEX = 0x10n;
const TAG_MANIFEST = 0x11n;
const TAG_DESCRIPTOR = 0x12n;
const TAG_PLATFORM = 0x13n;
const TAG_IMAGE_CONFIG = 0x14n;
const TAG_CTR_CONFIG = 0x15n;
const TAG_ROOTFS = 0x16n;
const TAG_HISTORY = 0x17n;
const TAG_RUNTIME = 0x20n;
const TAG_ROOT = 0x21n;
const TAG_PROCESS = 0x22n;
const TAG_USER = 0x23n;
const TAG_CAPS = 0x24n;
const TAG_CAPSET = 0x25n;
const TAG_RLIMIT = 0x26n;
const TAG_MOUNT = 0x27n;
const TAG_LINUX = 0x28n;
const TAG_NAMESPACE = 0x29n;
const TAG_RESOURCES = 0x2an;
const TAG_MEMORY = 0x2bn;
const TAG_CPU = 0x2cn;
const TAG_PIDS = 0x2dn;
const TAG_KV = 0x30n;
const TAG_MAP = 0x31n;
const TAG_SET_ITEM = 0x32n;
const TAG_SET = 0x33n;
const TAG_STR_VEC = 0x34n;
const TAG_U32_VEC = 0x35n;

const CAP_INDEX = new Map([
  "AUDIT_CONTROL", "AUDIT_READ", "AUDIT_WRITE", "BLOCK_SUSPEND",
  "BPF", "CHECKPOINT_RESTORE", "CHOWN", "DAC_OVERRIDE",
  "DAC_READ_SEARCH", "FOWNER", "FSETID", "IPC_LOCK",
  "IPC_OWNER", "KILL", "LEASE", "LINUX_IMMUTABLE",
  "MAC_ADMIN", "MAC_OVERRIDE", "MKNOD", "NET_ADMIN",
  "NET_BIND_SERVICE", "NET_BROADCAST", "NET_RAW", "PERFMON",
  "SETGID", "SETFCAP", "SETPCAP", "SETUID",
  "SYS_ADMIN", "SYS_BOOT", "SYS_CHROOT", "SYS_MODULE",
  "SYS_NICE", "SYS_PACCT", "SYS_PTRACE", "SYS_RAWIO",
  "SYS_RESOURCE", "SYS_TIME", "SYS_TTY_CONFIG", "SYSLOG",
  "WAKE_ALARM",
].map((name, i) => [name, BigInt(i)]));

const RLIMIT_CODE = new Map([
  "RLIMIT_CPU", "RLIMIT_FSIZE", "RLIMIT_DATA", "RLIMIT_STACK",
  "RLIMIT_CORE", "RLIMIT_RSS", "RLIMIT_NPROC", "RLIMIT_NOFILE",
  "RLIMIT_MEMLOCK", "RLIMIT_AS", "RLIMIT_LOCKS", "RLIMIT_SIGPENDING",
  "RLIMIT_MSGQUEUE", "RLIMIT_NICE", "RLIMIT_RTPRIO", "RLIMIT_RTTIME",
].map((name, i) => [name, BigInt(i + 1)]));

const NS_CODE = new Map([
  "pid", "network", "mount", "ipc", "uts", "user", "cgroup", "time",
].map((name, i) => [name, BigInt(i + 1)]));

const mix = (h, v) => ((h ^ (v & MASK64)) * FNV_PRIME) & MASK64;

function hashStr(s) {
  const b = Buffer.from(s, "utf8");
  let h = FNV_OFFSET;
  for (let i = 0; i < b.length; i++) {
    h = ((h ^ BigInt(b[i])) * FNV_PRIME) & MASK64;
  }
  return mix(h, BigInt(b.length));
}

const foldOptU64 = (h, v) => v == null ? mix(h, 0n) : mix(mix(h, 1n), BigInt(v) & MASK64);
const foldOptI64 = (h, v) => v == null ? mix(h, 0n) : mix(mix(h, 1n), BigInt.asUintN(64, BigInt(v)));
const foldOptBool = (h, v) => v == null ? mix(h, 0n) : mix(mix(h, 1n), v ? 1n : 0n);
const foldOptStr = (h, v) => v == null ? mix(h, 0n) : mix(mix(h, 1n), hashStr(v));
const foldOptHash = (h, v) => v == null ? mix(h, 0n) : mix(mix(h, 1n), v);

function hashStrVec(arr) {
  let acc = FNV_OFFSET;
  for (const s of arr) acc = mix(acc, hashStr(s));
  return mix(mix(mix(FNV_OFFSET, TAG_STR_VEC), BigInt(arr.length)), acc);
}

function hashU32Vec(arr) {
  let acc = FNV_OFFSET;
  for (const x of arr) acc = mix(acc, BigInt(x));
  return mix(mix(mix(FNV_OFFSET, TAG_U32_VEC), BigInt(arr.length)), acc);
}

function hashCommMap(obj) {
  let cnt = 0n, xorAcc = 0n, sumAcc = 0n;
  for (const [k, v] of Object.entries(obj)) {
    const eh = mix(mix(mix(FNV_OFFSET, TAG_KV), hashStr(k)), hashStr(v));
    xorAcc ^= eh;
    sumAcc = (sumAcc + eh) & MASK64;
    cnt += 1n;
  }
  return mix(mix(mix(mix(FNV_OFFSET, TAG_MAP), cnt), xorAcc), sumAcc);
}

function hashGoSet(obj) {
  let cnt = 0n, xorAcc = 0n, sumAcc = 0n;
  for (const k of Object.keys(obj)) {
    const eh = mix(mix(FNV_OFFSET, TAG_SET_ITEM), hashStr(k));
    xorAcc ^= eh;
    sumAcc = (sumAcc + eh) & MASK64;
    cnt += 1n;
  }
  return mix(mix(mix(mix(FNV_OFFSET, TAG_SET), cnt), xorAcc), sumAcc);
}

function hashCapSet(arr) {
  let mask = 0n;
  for (const raw of arr) {
    let s = raw.toUpperCase();
    while (s.startsWith("CAP_")) s = s.slice(4);
    const bit = CAP_INDEX.get(s);
    if (bit === undefined) throw new Error(`unknown cap ${raw}`);
    mask |= 1n << bit;
  }
  return mix(mix(FNV_OFFSET, TAG_CAPSET), mask);
}

function hashPlatform(pl) {
  let h = mix(FNV_OFFSET, TAG_PLATFORM);
  h = mix(h, hashStr(pl.architecture));
  h = mix(h, hashStr(pl.os));
  const osVer = pl["os.version"] ?? pl.os_version ?? null;
  const osFeat = pl["os.features"] ?? pl.os_features ?? null;
  h = foldOptStr(h, osVer);
  h = foldOptHash(h, osFeat == null ? null : hashStrVec(osFeat));
  h = foldOptStr(h, pl.variant ?? null);
  h = foldOptHash(h, pl.features == null ? null : hashStrVec(pl.features));
  return h;
}

function hashDescriptor(d) {
  let h = mix(FNV_OFFSET, TAG_DESCRIPTOR);
  h = mix(h, hashStr(d.mediaType));
  h = mix(h, hashStr(d.digest));
  h = mix(h, BigInt(d.size));
  h = foldOptHash(h, d.urls == null ? null : hashStrVec(d.urls));
  h = foldOptHash(h, d.annotations == null ? null : hashCommMap(d.annotations));
  h = foldOptHash(h, d.platform == null ? null : hashPlatform(d.platform));
  h = foldOptStr(h, d.artifactType ?? null);
  h = foldOptStr(h, d.data ?? null);
  return h;
}

function hashIndex(idx) {
  let h = mix(FNV_OFFSET, TAG_INDEX);
  h = mix(h, BigInt(idx.schemaVersion));
  h = foldOptStr(h, idx.mediaType ?? null);
  h = foldOptStr(h, idx.artifactType ?? null);
  let macc = FNV_OFFSET;
  for (const m of idx.manifests) macc = mix(macc, hashDescriptor(m));
  h = mix(mix(h, BigInt(idx.manifests.length)), macc);
  h = foldOptHash(h, idx.subject == null ? null : hashDescriptor(idx.subject));
  h = foldOptHash(h, idx.annotations == null ? null : hashCommMap(idx.annotations));
  return h;
}

function hashManifest(man) {
  let h = mix(FNV_OFFSET, TAG_MANIFEST);
  h = mix(h, BigInt(man.schemaVersion));
  h = foldOptStr(h, man.mediaType ?? null);
  h = foldOptStr(h, man.artifactType ?? null);
  h = mix(h, hashDescriptor(man.config));
  let lacc = FNV_OFFSET;
  for (const ly of man.layers) lacc = mix(lacc, hashDescriptor(ly));
  h = mix(mix(h, BigInt(man.layers.length)), lacc);
  h = foldOptHash(h, man.subject == null ? null : hashDescriptor(man.subject));
  h = foldOptHash(h, man.annotations == null ? null : hashCommMap(man.annotations));
  return h;
}

function hashConfig(cfg) {
  let h = mix(FNV_OFFSET, TAG_IMAGE_CONFIG);
  h = foldOptStr(h, cfg.created ?? null);
  h = foldOptStr(h, cfg.author ?? null);
  h = mix(h, hashStr(cfg.architecture));
  h = mix(h, hashStr(cfg.os));
  h = foldOptStr(h, cfg["os.version"] ?? cfg.os_version ?? null);
  const osFeat = cfg["os.features"] ?? cfg.os_features ?? null;
  h = foldOptHash(h, osFeat == null ? null : hashStrVec(osFeat));
  h = foldOptStr(h, cfg.variant ?? null);
  if (cfg.config == null) {
    h = mix(h, 0n);
  } else {
    const cc = cfg.config;
    let ch = mix(FNV_OFFSET, TAG_CTR_CONFIG);
    ch = foldOptStr(ch, cc.User ?? null);
    ch = foldOptHash(ch, cc.ExposedPorts == null ? null : hashGoSet(cc.ExposedPorts));
    ch = foldOptHash(ch, cc.Env == null ? null : hashStrVec(cc.Env));
    ch = foldOptHash(ch, cc.Entrypoint == null ? null : hashStrVec(cc.Entrypoint));
    ch = foldOptHash(ch, cc.Cmd == null ? null : hashStrVec(cc.Cmd));
    ch = foldOptHash(ch, cc.Volumes == null ? null : hashGoSet(cc.Volumes));
    ch = foldOptStr(ch, cc.WorkingDir ?? null);
    ch = foldOptHash(ch, cc.Labels == null ? null : hashCommMap(cc.Labels));
    ch = foldOptStr(ch, cc.StopSignal ?? null);
    h = mix(mix(h, 1n), ch);
  }
  const rfh = mix(mix(mix(FNV_OFFSET, TAG_ROOTFS), hashStr(cfg.rootfs.type)), hashStrVec(cfg.rootfs.diff_ids));
  h = mix(h, rfh);
  if (cfg.history == null) {
    h = mix(h, 0n);
  } else {
    let hacc = FNV_OFFSET;
    for (const he of cfg.history) {
      let hh = mix(FNV_OFFSET, TAG_HISTORY);
      hh = foldOptStr(hh, he.created ?? null);
      hh = foldOptStr(hh, he.author ?? null);
      hh = foldOptStr(hh, he.created_by ?? null);
      hh = foldOptStr(hh, he.comment ?? null);
      hh = foldOptBool(hh, he.empty_layer ?? null);
      hacc = mix(hacc, hh);
    }
    h = mix(mix(h, 1n), mix(mix(FNV_OFFSET, BigInt(cfg.history.length)), hacc));
  }
  return h;
}

function hashRuntime(spec) {
  let h = mix(FNV_OFFSET, TAG_RUNTIME);
  h = mix(h, hashStr(spec.ociVersion));
  h = foldOptStr(h, spec.hostname ?? null);
  h = foldOptStr(h, spec.domainname ?? null);
  if (spec.root == null) {
    h = mix(h, 0n);
  } else {
    const rh = foldOptBool(mix(mix(FNV_OFFSET, TAG_ROOT), hashStr(spec.root.path ?? "")), spec.root.readonly ?? null);
    h = mix(mix(h, 1n), rh);
  }
  if (spec.process == null) {
    h = mix(h, 0n);
  } else {
    const pr = spec.process;
    let uh = mix(FNV_OFFSET, TAG_USER);
    uh = mix(uh, BigInt(pr.user.uid ?? 0));
    uh = mix(uh, BigInt(pr.user.gid ?? 0));
    uh = foldOptU64(uh, pr.user.umask ?? null);
    uh = foldOptHash(uh, pr.user.additionalGids == null ? null : hashU32Vec(pr.user.additionalGids));
    uh = foldOptStr(uh, pr.user.username ?? null);

    let ph = mix(FNV_OFFSET, TAG_PROCESS);
    ph = foldOptBool(ph, pr.terminal ?? null);
    ph = mix(ph, uh);
    ph = foldOptHash(ph, pr.args == null ? null : hashStrVec(pr.args));
    ph = foldOptHash(ph, pr.env == null ? null : hashStrVec(pr.env));
    ph = mix(ph, hashStr(pr.cwd));
    if (pr.capabilities == null) {
      ph = mix(ph, 0n);
    } else {
      const cs = pr.capabilities;
      let ch = mix(FNV_OFFSET, TAG_CAPS);
      ch = foldOptHash(ch, cs.bounding == null ? null : hashCapSet(cs.bounding));
      ch = foldOptHash(ch, cs.effective == null ? null : hashCapSet(cs.effective));
      ch = foldOptHash(ch, cs.inheritable == null ? null : hashCapSet(cs.inheritable));
      ch = foldOptHash(ch, cs.permitted == null ? null : hashCapSet(cs.permitted));
      ch = foldOptHash(ch, cs.ambient == null ? null : hashCapSet(cs.ambient));
      ph = mix(mix(ph, 1n), ch);
    }
    if (pr.rlimits == null) {
      ph = mix(ph, 0n);
    } else {
      let racc = FNV_OFFSET;
      for (const rl of pr.rlimits) {
        const rc = RLIMIT_CODE.get(rl.type);
        if (rc === undefined) throw new Error(`unknown rlimit ${rl.type}`);
        const rh = mix(mix(mix(mix(FNV_OFFSET, TAG_RLIMIT), rc), BigInt(rl.hard ?? 0)), BigInt(rl.soft ?? 0));
        racc = mix(racc, rh);
      }
      ph = mix(mix(ph, 1n), mix(mix(FNV_OFFSET, BigInt(pr.rlimits.length)), racc));
    }
    ph = foldOptBool(ph, pr.noNewPrivileges ?? null);
    ph = foldOptI64(ph, pr.oomScoreAdj ?? null);
    ph = foldOptStr(ph, pr.apparmorProfile ?? null);
    ph = foldOptStr(ph, pr.selinuxLabel ?? null);
    h = mix(mix(h, 1n), ph);
  }
  if (spec.mounts == null) {
    h = mix(h, 0n);
  } else {
    let macc = FNV_OFFSET;
    for (const m of spec.mounts) {
      let mh = mix(FNV_OFFSET, TAG_MOUNT);
      mh = mix(mh, hashStr(m.destination));
      mh = foldOptStr(mh, m.type ?? null);
      mh = foldOptStr(mh, m.source ?? null);
      mh = foldOptHash(mh, m.options == null ? null : hashStrVec(m.options));
      macc = mix(macc, mh);
    }
    h = mix(mix(h, 1n), mix(mix(FNV_OFFSET, BigInt(spec.mounts.length)), macc));
  }
  if (spec.linux == null) {
    h = mix(h, 0n);
  } else {
    const lx = spec.linux;
    let lh = mix(FNV_OFFSET, TAG_LINUX);
    if (lx.namespaces == null) {
      lh = mix(lh, 0n);
    } else {
      let nacc = FNV_OFFSET;
      for (const ns of lx.namespaces) {
        const nc = NS_CODE.get(ns.type);
        if (nc === undefined) throw new Error(`unknown ns ${ns.type}`);
        const nh = foldOptStr(mix(mix(FNV_OFFSET, TAG_NAMESPACE), nc), ns.path ?? null);
        nacc = mix(nacc, nh);
      }
      lh = mix(mix(lh, 1n), mix(mix(FNV_OFFSET, BigInt(lx.namespaces.length)), nacc));
    }
    lh = foldOptStr(lh, lx.cgroupsPath ?? null);
    if (lx.resources == null) {
      lh = mix(lh, 0n);
    } else {
      const res = lx.resources;
      let rh = mix(FNV_OFFSET, TAG_RESOURCES);
      if (res.memory == null) {
        rh = mix(rh, 0n);
      } else {
        let mh = mix(FNV_OFFSET, TAG_MEMORY);
        mh = foldOptI64(mh, res.memory.limit ?? null);
        mh = foldOptI64(mh, res.memory.reservation ?? null);
        mh = foldOptI64(mh, res.memory.swap ?? null);
        mh = foldOptU64(mh, res.memory.swappiness ?? null);
        mh = foldOptBool(mh, res.memory.disableOOMKiller ?? null);
        rh = mix(mix(rh, 1n), mh);
      }
      if (res.cpu == null) {
        rh = mix(rh, 0n);
      } else {
        let ch = mix(FNV_OFFSET, TAG_CPU);
        ch = foldOptU64(ch, res.cpu.shares ?? null);
        ch = foldOptI64(ch, res.cpu.quota ?? null);
        ch = foldOptU64(ch, res.cpu.period ?? null);
        ch = foldOptStr(ch, res.cpu.cpus ?? null);
        ch = foldOptStr(ch, res.cpu.mems ?? null);
        rh = mix(mix(rh, 1n), ch);
      }
      if (res.pids == null) {
        rh = mix(rh, 0n);
      } else {
        rh = mix(mix(rh, 1n), mix(mix(FNV_OFFSET, TAG_PIDS), BigInt.asUintN(64, BigInt(res.pids.limit ?? 0))));
      }
      lh = mix(mix(lh, 1n), rh);
    }
    lh = foldOptHash(lh, lx.maskedPaths == null ? null : hashStrVec(lx.maskedPaths));
    lh = foldOptHash(lh, lx.readonlyPaths == null ? null : hashStrVec(lx.readonlyPaths));
    lh = foldOptStr(lh, lx.rootfsPropagation ?? null);
    lh = foldOptHash(lh, lx.sysctl == null ? null : hashCommMap(lx.sysctl));
    h = mix(mix(h, 1n), lh);
  }
  h = foldOptHash(h, spec.annotations == null ? null : hashCommMap(spec.annotations));
  return h;
}

function oracleFoldBundle(buf) {
  let p = 0;
  let h = mix(FNV_OFFSET, TAG_BUNDLE);
  let count = 0n;
  while (p < buf.length) {
    const kind = buf.readUInt8(p);
    const len = buf.readUInt32LE(p + 1);
    const json = JSON.parse(buf.subarray(p + 5, p + 5 + len).toString("utf8"));
    let docH;
    if (kind === 1) docH = hashIndex(json);
    else if (kind === 2) docH = hashManifest(json);
    else if (kind === 3) docH = hashConfig(json);
    else if (kind === 4) docH = hashRuntime(json);
    else throw new Error(`unknown kind ${kind}`);
    h = mix(mix(h, BigInt(kind)), docH);
    count += 1n;
    p += 5 + len;
  }
  h = mix(h, count);
  return h === REJECTED ? (h ^ 1n) : h;
}

const oracleCs = oracleFoldBundle(bundle);
console.log(
  `wrote ${OUT_PATH}: ${bundle.length} bytes (${(bundle.length / 1024).toFixed(2)} KiB), ` +
  `records=${records.length}, sha256=${sha256}, ` +
  `oracle_fnv1a=0x${oracleCs.toString(16).padStart(16, "0")} (${oracleCs.toString(10)})`
);
