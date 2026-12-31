#!/usr/bin/env node
// /work/_bench/run-all.mjs — Master Blood v0.0.26 vs Rust 1.101 Native + WASM32 benchmark runner.
// Runs inside Docker image `blood-libs-bench:latest` with `-v $(pwd):/work`.
//
// Usage:
//   node /work/_bench/run-all.mjs [--only 01-minijinja,02-jsonschema] [--native-only] [--wasm-only]

import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const WORK = existsSync('/work/_bench') ? '/work' : '/work';
const BENCH = join(WORK, '_bench');
const OUT = join(BENCH, 'out');
mkdirSync(OUT, { recursive: true });

const ALL_SLUGS = [
  '01-minijinja',
  '02-jsonschema',
  '03-cel',
  '04-xlsx',
  '05-mail-parser',
  '06-web-feeds',
  '07-sqlparser',
  '08-taffy',
  '09-rrule',
  '10-acp',
  '11-tantivy',
  '12-oxc-parser',
  '13-geo-rstar',
  '14-xml-encoding',
  '15-jaq',
  '16-whatwg-url',
  '17-tiktoken',
  '18-graphql-parser',
  '19-hcl',
  '20-qrcode',
  '21-wasmparser',
  '22-fst',
  '23-jsonpath',
  '24-uuid-ulid',
  '25-zstd',
  '26-fluent',
  '27-unicode-text',
  '28-kdl',
  '29-crdt',
  '30-promql',
  '31-ron',
  '32-handlebars',
  '33-calcard',
  '34-bson',
  '35-jmespath',
  '36-base58-bech32',
  '37-postcard',
  '38-avro',
  '39-liquid',
  '40-casbin',
  '41-prql',
  '42-json5',
  '43-textwrap',
  '44-spdx',
  '45-html5',
  '46-geohash-olc',
  '47-raft',
  '48-rego',
  '49-jsonnet',
  '50-ion',
  '51-ini',
  '52-sexpr-edn',
  '53-uri-template',
  '54-phf',
  '55-wkt-wkb',
  '56-ssh-key',
  '57-cddl',
  '58-biblatex',
  '59-pest',
  '60-capnp',
  '61-purl-cpe',
  '62-jiff',
  '63-wat',
  '64-pep440-pep508',
  '65-dockerfile',
  '66-orgize',
  '67-rhai',
  '68-syslog-cef',
  '69-fin-ids',
  '70-bencode-torrent',
  '71-starlark',
  '72-http-sfv',
  '73-dns-wire',
  '74-wit-parser',
  '75-cose',
  '76-noodles-bio',
  '77-rnix',
  '78-openapi',
  '79-djot',
  '80-midly',
  '81-flexbuffers',
  '82-json-logic',
  '83-totp-otp',
  '84-mvt-polyline',
  '85-ldap-scim',
  '86-vtt-srt',
  '87-graphviz-dot',
  '88-stl-obj-gcode',
  '89-fix-protocol',
  '90-dmarc-spf-dkim',
  '91-hl7-v2',
  '92-edi-x12-edifact',
  '93-exif-tiff',
  '94-css-syntax',
  '95-asciidoc',
  '96-mgrs-utm',
  '97-mqtt-stomp',
  '98-sip-sdp',
  '99-chess-pgn-fen',
  '100-wasmi',
  '101-bincode',
  '102-hocon',
  '103-rdf-turtle',
  '104-sparql-parser',
  '105-nmea-ais',
  '106-gpx-kml',
  '107-openpgp-wire',
  '108-pcap-ether',
  '109-typst-syntax',
  '110-flatbuffers',
  '111-audio-tags',
  '112-h3-hex',
  '113-imap-smtp-wire',
  '114-thrift-wire',
  '115-java-classfile',
  '116-bzip2',
  '117-python-ast',
  '118-shapefile-dbf',
  '119-dicom-wire',
  '120-ttf-opentype',
  '121-amqp-wire',
  '122-mysql-wire',
  '123-bgp-mrt-wire',
  '124-socks-proxy-wire',
  '125-sourcemap',
  '126-mp4-isobmff',
  '127-cedar-policy',
  '128-gltf-glb',
  '129-rtp-rtcp',
  '130-kafka-wire',
  '131-warc-archive',
  '132-snmp-ber',
  '133-ihex-srec',
  '134-stun-turn-wire',
  '135-can-dbc',
  '136-dhcp-wire',
  '137-coap-wire',
  '138-netflow-ipfix',
  '139-smtlib2',
  '140-vcd-waveform',
  '141-wasm-encoder',
  '142-zvariant-dbus',
  '143-bcp47-langtag',
  '144-ar-cpio-archive',
  '145-ply-mesh',
  '146-las-lidar',
  '147-ebml-mkv',
  '148-modbus-wire',
  '149-cfb-ole2',
  '150-safetensors',
  '151-ogg-container',
  '152-python-pickle',
  '153-npy-tensor',
  '154-cab-archive',
  '155-ktx2-dds',
  '156-pdb-debug',
  '157-rpm-package',
  '158-dxf-cad',
  '159-rtsp-wire',
  '160-netlink-wire',
  '161-ico-icns',
  '162-exr-hdr',
  '163-mpeg2ts-wire',
  '164-radius-wire',
  '165-x11rb-wire',
  '166-psd-image',
  '167-dot-vox',
  '168-tiled-tmx',
  '169-gerber-pcb',
  '170-ipp-print',
  '171-fits-astro',
  '172-ntlm-wire',
  '173-apple-plist',
  '174-hls-m3u8',
  '175-fatfs-image',
  '176-ext4-image',
  '177-squashfs',
  '178-vdf-keyvalues',
  '179-win-evtx',
  '180-fbx-3d',
  '181-mcap-robotics',
  '182-win-lnk',
  '183-dash-mpd',
  '184-lzfse-lzss',
  '185-grib2-meteo',
  '186-netcdf-cdf',
  '187-iso9660',
  '188-srt-wire',
  '189-shell-words',
  '190-spirv-wire',
  '191-wayland-wire',
  '192-glsl-ast',
  '193-orc-columnar',
  '194-makefile-ninja',
  '195-rdap-wire',
  '196-vobsub-pgs',
  '197-cql-wire',
  '198-proxy-protocol',
  '199-sevenz-archive',
  '200-ptp-ieee1588',
  '201-pmtiles',
  '202-osmpbf',
  '203-rtmp-wire',
  '204-swf-flash',
  '205-gpt-mbr',
  '206-ntp-wire',
  '207-aseprite',
  '208-matlab-mat',
  '209-soundfont-sf2',
  '210-beancount',
  '211-android-dex',
  '212-xdr-rpc',
  '213-kerberos-wire',
  '214-editorconfig',
  '215-erlang-etf',
  '216-mobi-ebook',
  '217-ntfs-image',
  '218-rtf-doc',
  '219-ssh-config',
  '220-lha-archive',
  '221-mp3-audio',
  '222-3mf-cad',
  '223-bvh-mocap',
  '224-diameter-wire',
  '225-vpk-wad',
  '226-java-properties',
  '227-gettext-po-mo',
  '228-cyclonedx-sbom',
  '229-sarif-report',
  '230-msi-installer',
  '231-docx-ooxml',
  '232-git-conventional',
  '233-har-archive',
  '234-fstab-table',
  '235-codeowners',
  '236-ods-spreadsheet',
  '237-opml-outline',
  '238-nifti-neuro',
  '239-bacnet-wire',
  '240-android-abxml',
  '241-sgf-go',
  '242-fastcgi-wire',
  '243-nginx-config',
  '244-magic-infer',
  '245-resolv-conf',
  '246-cobs-framing',
  '247-public-suffix',
  '248-oci-spec',
  '249-git-mailmap',
  '250-proguard-map',
  '251-grok-patterns',
  '252-devicetree-fdt',
  '253-smbios-dmi',
  '254-netrc-auth',
  '255-mavlink-wire',
  '256-logfmt-kv',
  '257-deb822-dpkg',
  '258-ublox-ubx',
  '259-edid-display',
  '260-someip-wire',
  '261-fb2-ebook',
  '262-alpm-pkg',
  '263-mt940-swift',
  '264-musicxml',
  '265-ipnet-cidr',
  '266-humantime',
  '267-borsh-codec',
  '268-http-range',
  '269-bytesize',
  '270-scale-codec',
  '271-eth-rlp',
  '272-bip39-mnemonic',
  '273-woothee-ua',
  '274-http-cache-policy',
  '275-heck-case',
  '276-email-address',
  '277-data-url',
  '278-deunicode',
  '279-snowball-stemmer',
  '280-cvss-score',
  '281-whatlang',
  '282-ssri-integrity',
  '283-eui48-mac',
  '284-osc-wire',
  '285-sqids',
  '286-eth-ssz',
  '287-garmin-fit',
  '288-zxcvbn',
  '289-eth-abi',
  '290-content-disposition',
  '291-bip32-hd',
  '292-git-url-parse',
  '293-cookie',
  '294-mediatype',
  '295-pem-rfc7468',
  '296-asn1-der',
  '297-strsim',
  '298-glob-match',
  '299-unicode-bidi',
  '300-aho-corasick',
  '301-x509-parser',
  '302-cid-multihash',
  '303-crc-catalog',
  '304-data-encoding',
  '305-weezl-lzw',
  '306-scrypt',
  '307-bcrypt',
  '308-shellexpand',
  '309-mime-guess',
  '310-urlpattern',
  '311-ryu',
  '312-fast-float',
  '313-num-bigint',
  '314-form-urlencoded',
  '315-xxhash',
  '316-html-escape',
  '317-node-semver',
  '318-serde-qs',
  '319-pkcs8-spki',
  '320-mustache',
  '321-miniz-oxide',
  '322-dotenvy',
  '323-aws-sigv4',
  '324-json-patch',
  '325-chacha20poly1305',
  '326-typed-path',
  '327-kurbo',
  '328-statrs',
  '329-rustfft',
  '330-multiaddr',
  '331-memchr',
  '332-sha3',
  '333-blake2',
  '334-aes-gcm-siv',
  '335-spade',
  '336-ammonia',
  '337-phonenumber',
  '338-linkify',
  '339-xorf',
  '340-reed-solomon',
  '341-blake3',
  '342-comfy-table',
];

const P = 0x100000001b3n;
const MASK = (1n << 64n) - 1n;
const REJECTED = 0xdeadbeefdeadbeefn;
const u64 = (v) => BigInt.asUintN(64, BigInt(v));

function foldFrom(payload, seed, iters) {
  let h = 0n;
  for (let i = 0n; i < BigInt(iters); i++) {
    h = ((h * P) & MASK) ^ ((payload ^ seed ^ i) & MASK);
  }
  return h & MASK;
}

function stats(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const q = (f) => s[Math.min(s.length - 1, Math.floor(f * (s.length - 1)))];
  return { min: s[0], med: q(0.5), p25: q(0.25), p75: q(0.75), max: s[s.length - 1] };
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function gzipSize(bytes) {
  return execFileSync('gzip', ['-9', '-n', '-c'], { input: bytes, maxBuffer: 1 << 28 }).length;
}

function runCmd(cmd, args, opts = {}) {
  const t0 = performance.now();
  const r = spawnSync(cmd, args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    ...opts,
  });
  const ms = performance.now() - t0;
  return { status: r.status ?? 1, stdout: r.stdout || '', stderr: r.stderr || '', error: r.error, ms };
}

function ensureBloodWrapper() {
  const binSrc = join(WORK, '_toolchain/blood/toolchains/v0.0.26/blood');
  const binDst = '/tmp/blood-bin';
  const wrap = '/tmp/blood-docker';
  copyFileSync(binSrc, binDst);
  runCmd('chmod', ['+x', binDst]);
  writeFileSync(
    wrap,
    `#!/usr/bin/env bash
set -euo pipefail
export BLOOD_TOOLCHAIN=local
export BLOOD_STD_STORE=${WORK}/_toolchain/blood/toolchains/v0.0.26/std-store
export BLOOD_PKG_OFFICIAL_REPO=${WORK}/_official-blood
exec ${binDst} "$@"
`,
    { mode: 0o755 },
  );
  return wrap;
}

const WASM_OPT_FLAGS = [
  '-Oz',
  '--enable-simd',
  '--enable-bulk-memory',
  '--enable-nontrapping-float-to-int',
  '--enable-sign-ext',
  '--enable-mutable-globals',
  '--enable-multivalue',
  '--enable-reference-types',
];

function runWasmOpt(inPath, outPath) {
  const r = runCmd('wasm-opt', [...WASM_OPT_FLAGS, inPath, '-o', outPath]);
  if (r.status !== 0) {
    return null;
  }
  const bytes = readFileSync(outPath);
  if (!WebAssembly.validate(bytes)) {
    return null;
  }
  return bytes;
}

function prepareBloodWorkspace(slug) {
  const ws = `/tmp/ws-bench-${slug}`;
  rmSync(ws, { recursive: true, force: true });
  mkdirSync(join(ws, 'lib'), { recursive: true });
  mkdirSync(join(ws, 'kernel'), { recursive: true });
  mkdirSync(join(ws, 'wasm'), { recursive: true });
  mkdirSync(join(ws, 'native'), { recursive: true });

  const copyDir = (src, dst, excludes = []) => {
    const ex = excludes.map((e) => `--exclude=${e}`).join(' ');
    const r = runCmd('bash', ['-c', `(cd "${src}" && tar cf - ${ex} .) | (cd "${dst}" && tar xf -)`]);
    if (r.status !== 0) throw new Error(`copy ${src} -> ${dst} failed: ${r.stderr}`);
  };

  copyDir(join(WORK, slug), join(ws, 'lib'), ['./_upstream', './.git']);
  copyDir(join(BENCH, slug, 'blood'), join(ws, 'kernel'));

  const libLock = join(ws, 'lib', 'package.lock');
  if (existsSync(libLock)) copyFileSync(libLock, join(ws, 'package.lock'));

  writeFileSync(
    join(ws, 'wasm', 'package.blood'),
    `Package {
    name: "bench_wasm"
    src: "."
    entry: "bench_wasm.root"
    deps: [Dep { name: "bench_kernel", caps: [] }]
    caps: []
    ffi: Ffi { symbols: ["b_bench_*"] }
}
`,
  );
  writeFileSync(
    join(ws, 'wasm', 'wasm.blood'),
    `namespace bench_wasm;

@export("b_bench_run")
pub fn b_bench_run(data: [u8], seed: u32, iters: u32) -> u64 {
    bench_kernel.run_kernel(data, seed, iters)
}

@export("b_bench_root")
pub fn root(flag: u32) -> u32 {
    if flag == 0x424c_4431 {
        let one: [u8; 1] = [0u8]
        let _ = b_bench_run(one, 0u32, 1u32)
    }
    0x424c_4431
}
`,
  );

  writeFileSync(
    join(ws, 'native', 'package.blood'),
    `Package {
    name: "bench_native"
    src: "."
    entry: "bench_native.main"
    deps: [Dep { name: "bench_kernel", caps: [] }]
    caps: [.Fs, .Env, .Stdio]
}
`,
  );
  writeFileSync(
    join(ws, 'native', 'main.blood'),
    `namespace bench_native;

pub fn main() -> u8 {
    provide { std.sys.SystemFs, std.sys.SystemEnv, std.sys.SystemStdio } {
        let args: Vec<str> = std.os.args()
        if args.len() < 4 {
            std.sys.Stdio.eprintln("usage: native <fixture> <seed> <iters> <warmups>")
            return 2u8
        }
        let path: str = args[0].clone()
        let seed: u32 = (std.num.parse_u64(args[1]) ?? 0u64).to_u32()
        let iters: u32 = (std.num.parse_u64(args[2]) ?? 1u64).to_u32()
        let warmups: u64 = std.num.parse_u64(args[3]) ?? 0u64
        let data: Vec<u8> = std.sys.Fs.read(path) ?? {
            std.sys.Stdio.eprintln("read error")
            return 3u8
        }
        for _ in 0..warmups {
            let _ = bench_kernel.run_kernel(data, 0u32, iters)
        }
        let t0: u64 = std.perf.now_ns()
        let cs: u64 = bench_kernel.run_kernel(data, seed, iters)
        let dt: u64 = std.perf.now_ns() - t0
        std.sys.Stdio.write_out("CHECKSUM=$cs NS=$dt\\n") ?? ()
        0u8
    }
}
`,
  );
  return ws;
}

function buildBlood(blood, slug) {
  const ws = prepareBloodWorkspace(slug);
  const pkgCache = `/tmp/blood-pkg-cache-shared`;
  const dbNative = `/tmp/blood-db-${slug}-native`;
  const dbWasm = `/tmp/blood-db-${slug}-wasm`;
  rmSync(dbNative, { recursive: true, force: true });
  rmSync(dbWasm, { recursive: true, force: true });
  mkdirSync(pkgCache, { recursive: true });

  const kernelPkgText = readFileSync(join(ws, 'kernel', 'package.blood'), 'utf8');
  if (kernelPkgText.includes('.Blood')) {
    writeFileSync(join(ws, 'workspace.blood'), 'Workspace { members: ["lib", "kernel"] }\n');
    const lk = runCmd(blood, ['pkg', 'lock'], {
      cwd: ws,
      env: { ...process.env, BLOOD_DB: dbNative, BLOOD_PKG_CACHE: pkgCache },
    });
    if (lk.status !== 0) throw new Error(`blood pkg lock failed for ${slug}: ${lk.stderr || lk.stdout}`);
  }

  const outDir = `/tmp/bench-bins/${slug}/blood`;
  mkdirSync(outDir, { recursive: true });

  // 1. Native exe (--release --opt 3 --lto thin)
  writeFileSync(join(ws, 'workspace.blood'), 'Workspace { members: ["lib", "kernel", "native"] }\n');
  const nativeBin = join(outDir, 'native');
  const bNat = runCmd(
    blood,
    ['build', 'bench_native.main', '--release', '--opt', '3', '--lto', 'thin', '-o', nativeBin],
    { cwd: ws, env: { ...process.env, BLOOD_DB: dbNative, BLOOD_PKG_CACHE: pkgCache } },
  );
  if (bNat.status !== 0) throw new Error(`blood native build failed (${slug}): ${bNat.stderr || bNat.stdout}`);

  // 2. WASM cdylib speed (--release --opt 3)
  writeFileSync(join(ws, 'workspace.blood'), 'Workspace { members: ["lib", "kernel", "wasm"] }\n');
  const wasmSpeedPath = join(outDir, 'speed.wasm');
  const bWasmSpeed = runCmd(
    blood,
    ['build', 'bench_wasm.root', '--release', '--opt', '3', '--emit', 'cdylib', '--target', 'wasm32-unknown-unknown', '-o', wasmSpeedPath],
    { cwd: ws, env: { ...process.env, BLOOD_DB: dbWasm, BLOOD_PKG_CACHE: pkgCache } },
  );
  if (bWasmSpeed.status !== 0) throw new Error(`blood wasm speed build failed (${slug}): ${bWasmSpeed.stderr || bWasmSpeed.stdout}`);

  // 3. WASM cdylib size (--release --opt z) + wasm-opt -Oz
  const wasmSizePath = join(outDir, 'size.wasm');
  const bWasmSize = runCmd(
    blood,
    ['build', 'bench_wasm.root', '--release', '--opt', 'z', '--emit', 'cdylib', '--target', 'wasm32-unknown-unknown', '-o', wasmSizePath],
    { cwd: ws, env: { ...process.env, BLOOD_DB: dbWasm, BLOOD_PKG_CACHE: pkgCache } },
  );
  if (bWasmSize.status !== 0) throw new Error(`blood wasm size build failed (${slug}): ${bWasmSize.stderr || bWasmSize.stdout}`);

  const wasmSizeOptPath = join(outDir, 'size_opt.wasm');
  const wasmSizeOptBytes = runWasmOpt(wasmSizePath, wasmSizeOptPath);
  const wasmSpeedBytes = readFileSync(wasmSpeedPath);
  const wasmSizeBytes = readFileSync(wasmSizePath);

  rmSync(ws, { recursive: true, force: true });
  rmSync(dbNative, { recursive: true, force: true });
  rmSync(dbWasm, { recursive: true, force: true });

  return {
    nativeBin,
    nativeBinBytes: statSync(nativeBin).size,
    nativeBuildMs: bNat.ms,
    wasmSpeedPath,
    wasmSizePath,
    wasmSizeOptPath: wasmSizeOptBytes ? wasmSizeOptPath : null,
    wasmSpeedBuildMs: bWasmSpeed.ms,
    sizes: {
      speed_raw: wasmSpeedBytes.length,
      speed_gzip: gzipSize(wasmSpeedBytes),
      size_raw: wasmSizeBytes.length,
      size_gzip: gzipSize(wasmSizeBytes),
      size_opt_raw: wasmSizeOptBytes ? wasmSizeOptBytes.length : null,
      size_opt_gzip: wasmSizeOptBytes ? gzipSize(wasmSizeOptBytes) : null,
    },
  };
}

function buildRust(slug) {
  const rustDir = join(BENCH, slug, 'rust');
  const targetSpeed = `/tmp/cargo-target/${slug}-speed`;
  const targetSize = `/tmp/cargo-target/${slug}-size`;
  const outDir = `/tmp/bench-bins/${slug}/rust`;
  mkdirSync(outDir, { recursive: true });

  // 1. Native release bin
  const bNat = runCmd('cargo', ['build', '--release', '--bin', 'native'], {
    cwd: rustDir,
    env: { ...process.env, CARGO_TARGET_DIR: targetSpeed },
  });
  if (bNat.status !== 0) throw new Error(`rust native build failed (${slug}): ${bNat.stderr || bNat.stdout}`);
  const nativeBin = join(outDir, 'native');
  copyFileSync(join(targetSpeed, 'release', 'native'), nativeBin);
  runCmd('chmod', ['+x', nativeBin]);

  // 2. WASM cdylib speed + size (may be unsupported for OS/threaded crates like tantivy)
  let wasm = null;
  let wasmUnsupportedReason = null;
  const bWasmSpeed = runCmd(
    'cargo',
    ['build', '--release', '--lib', '--target', 'wasm32-unknown-unknown'],
    { cwd: rustDir, env: { ...process.env, CARGO_TARGET_DIR: targetSpeed } },
  );
  if (bWasmSpeed.status !== 0) {
    wasmUnsupportedReason = `cargo wasm32 build failed: ${(bWasmSpeed.stderr || bWasmSpeed.stdout).split('\n').filter((l) => l.includes('error')).slice(0, 3).join(' | ')}`;
  } else {
    const wasmSpeedSrc = join(targetSpeed, 'wasm32-unknown-unknown', 'release', 'bench_rust.wasm');
    const wasmSpeedPath = join(outDir, 'speed.wasm');
    copyFileSync(wasmSpeedSrc, wasmSpeedPath);
    const speedBytes = readFileSync(wasmSpeedPath);
    const mod = new WebAssembly.Module(speedBytes);
    const imps = WebAssembly.Module.imports(mod);
    if (imps.length !== 0) {
      wasmUnsupportedReason = `wasm32 module has ${imps.length} host import(s): ${imps.slice(0, 5).map((i) => `${i.module}.${i.name}`).join(', ')}`;
    } else {
      const bWasmSize = runCmd(
        'cargo',
        ['build', '--release', '--lib', '--target', 'wasm32-unknown-unknown'],
        {
          cwd: rustDir,
          env: {
            ...process.env,
            CARGO_TARGET_DIR: targetSize,
            CARGO_PROFILE_RELEASE_OPT_LEVEL: 'z',
          },
        },
      );
      if (bWasmSize.status !== 0) {
        throw new Error(`rust wasm size build failed (${slug}): ${bWasmSize.stderr || bWasmSize.stdout}`);
      }
      const wasmSizeSrc = join(targetSize, 'wasm32-unknown-unknown', 'release', 'bench_rust.wasm');
      const wasmSizePath = join(outDir, 'size.wasm');
      copyFileSync(wasmSizeSrc, wasmSizePath);
      const wasmSizeOptPath = join(outDir, 'size_opt.wasm');
      const sizeBytes = readFileSync(wasmSizePath);
      const sizeOptBytes = runWasmOpt(wasmSizePath, wasmSizeOptPath);
      wasm = {
        wasmSpeedPath,
        wasmSizePath,
        wasmSizeOptPath: sizeOptBytes ? wasmSizeOptPath : null,
        wasmSpeedBuildMs: bWasmSpeed.ms,
        sizes: {
          speed_raw: speedBytes.length,
          speed_gzip: gzipSize(speedBytes),
          size_raw: sizeBytes.length,
          size_gzip: gzipSize(sizeBytes),
          size_opt_raw: sizeOptBytes ? sizeOptBytes.length : null,
          size_opt_gzip: sizeOptBytes ? gzipSize(sizeOptBytes) : null,
        },
      };
    }
  }

  return {
    nativeBin,
    nativeBinBytes: statSync(nativeBin).size,
    nativeBuildMs: bNat.ms,
    wasm,
    wasmUnsupportedReason,
  };
}

function runNativeOnce(bin, fixturePath, seed, iters, warmups) {
  const r = runCmd(bin, [fixturePath, String(seed), String(iters), String(warmups)], { timeout: 60000 });
  if (r.status !== 0) throw new Error(`native ${bin} exit=${r.status}: ${r.stderr || r.stdout}`);
  const m = /CHECKSUM=(\d+)\s+NS=(\d+)/.exec(r.stdout);
  if (!m) throw new Error(`native ${bin} bad output: ${r.stdout}`);
  return { checksum: BigInt(m[1]), ns: Number(m[2]) };
}

function measurePeakRssKb(bin, fixturePath) {
  const r = runCmd('/usr/bin/time', ['-v', bin, fixturePath, '0', '1', '0']);
  if (r.status !== 0) throw new Error(`time -v ${bin} failed: ${r.stderr}`);
  const m = /Maximum resident set size \(kbytes\):\s*(\d+)/.exec(r.stderr);
  return m ? Number(m[1]) : null;
}

function benchNative(slug, bloodBin, rustBin, fixturePath, fixtureBytesLen) {
  const pB = runNativeOnce(bloodBin, fixturePath, 0, 1, 0);
  const pR = runNativeOnce(rustBin, fixturePath, 0, 1, 0);
  console.log(`  1-call smoke: blood=${(pB.ns / 1e6).toFixed(3)}ms rust=${(pR.ns / 1e6).toFixed(3)}ms`);
  if (pB.checksum === REJECTED) throw new Error(`${slug}: blood native returned REJECTED`);
  if (pR.checksum === REJECTED) throw new Error(`${slug}: rust native returned REJECTED`);
  if (pB.checksum !== pR.checksum) {
    throw new Error(`${slug}: NATIVE CHECKSUM MISMATCH — blood=${pB.checksum} vs rust=${pR.checksum}`);
  }
  const payload = pB.checksum;

  // Tune iters so both sides run >= 25 ms per sample without letting a very slow side blow past 1.2s/sample
  const MIN_MS = 25;
  const MAX_SAMPLE_MS = 1200;
  let iters = 1;
  for (let g = 0; g < 12; g++) {
    const tB = runNativeOnce(bloodBin, fixturePath, 0, iters, 1);
    const tR = runNativeOnce(rustBin, fixturePath, 0, iters, 1);
    const want = foldFrom(payload, 0n, iters);
    if (tB.checksum !== want || tR.checksum !== want) {
      throw new Error(`${slug}: tuning fold mismatch (iters=${iters} blood=${tB.checksum} rust=${tR.checksum} want=${want})`);
    }
    const minMs = Math.min(tB.ns, tR.ns) / 1e6;
    const maxMs = Math.max(tB.ns, tR.ns) / 1e6;
    if (minMs >= MIN_MS || maxMs >= MAX_SAMPLE_MS) break;
    const wantScale = Math.max(2, Math.ceil((MIN_MS * 1.5) / Math.max(minMs, 0.05)));
    const safeMaxScale = Math.max(1, Math.floor(MAX_SAMPLE_MS / Math.max(maxMs, 0.05)));
    const scale = Math.min(wantScale, safeMaxScale);
    if (scale <= 1) break;
    iters = Math.min(iters * scale, 1 << 18);
  }

  // Liveness gate (5x)
  const b1 = runNativeOnce(bloodBin, fixturePath, 1, iters, 2);
  const b5 = runNativeOnce(bloodBin, fixturePath, 1, iters * 5, 1);
  const r1 = runNativeOnce(rustBin, fixturePath, 1, iters, 2);
  const r5 = runNativeOnce(rustBin, fixturePath, 1, iters * 5, 1);
  const bloodRatio5x = b5.ns / Math.max(b1.ns, 1);
  const rustRatio5x = r5.ns / Math.max(r1.ns, 1);
  if (!(bloodRatio5x >= 3.2 && bloodRatio5x <= 7.0)) {
    throw new Error(`${slug}: native blood non-linear 5x ratio = ${bloodRatio5x.toFixed(2)}`);
  }
  if (!(rustRatio5x >= 3.2 && rustRatio5x <= 7.0)) {
    throw new Error(`${slug}: native rust non-linear 5x ratio = ${rustRatio5x.toFixed(2)}`);
  }

  // 15 ABBA interleaved samples
  const SAMPLES = 15;
  const bSamples = [];
  const rSamples = [];
  for (let k = 0; k < SAMPLES; k++) {
    const seed = k + 1;
    const want = foldFrom(payload, BigInt(seed), iters);
    if (k % 2 === 0) {
      const rb = runNativeOnce(bloodBin, fixturePath, seed, iters, 2);
      if (rb.checksum !== want) throw new Error(`${slug}: blood native sample checksum mismatch`);
      bSamples.push(rb.ns / 1e6);
      const rr = runNativeOnce(rustBin, fixturePath, seed, iters, 2);
      if (rr.checksum !== want) throw new Error(`${slug}: rust native sample checksum mismatch`);
      rSamples.push(rr.ns / 1e6);
    } else {
      const rr = runNativeOnce(rustBin, fixturePath, seed, iters, 2);
      if (rr.checksum !== want) throw new Error(`${slug}: rust native sample checksum mismatch`);
      rSamples.push(rr.ns / 1e6);
      const rb = runNativeOnce(bloodBin, fixturePath, seed, iters, 2);
      if (rb.checksum !== want) throw new Error(`${slug}: blood native sample checksum mismatch`);
      bSamples.push(rb.ns / 1e6);
    }
  }

  const bloodRssKb = measurePeakRssKb(bloodBin, fixturePath);
  const rustRssKb = measurePeakRssKb(rustBin, fixturePath);
  const stB = stats(bSamples);
  const stR = stats(rSamples);

  return {
    payload: payload.toString(),
    iters,
    fixture_bytes: fixtureBytesLen,
    blood: { ...stB, per_call_ms: stB.med / iters, ratio_5x: bloodRatio5x, rss_kb: bloodRssKb },
    rust: { ...stR, per_call_ms: stR.med / iters, ratio_5x: rustRatio5x, rss_kb: rustRssKb },
    ratio_rust_over_blood: stR.med / stB.med,
    ratio_blood_over_rust: stB.med / stR.med,
  };
}

function loadWasmModule(path, label) {
  const bytes = readFileSync(path);
  if (!WebAssembly.validate(bytes)) throw new Error(`${label}: WebAssembly.validate failed`);
  const mod = new WebAssembly.Module(bytes);
  const imps = WebAssembly.Module.imports(mod);
  if (imps.length !== 0) throw new Error(`${label}: ${imps.length} host imports: ${JSON.stringify(imps)}`);
  const names = WebAssembly.Module.customSections(mod, 'name');
  if (names.length !== 0) throw new Error(`${label}: unstripped name section present`);
  const inst = new WebAssembly.Instance(mod, {});
  const ex = inst.exports;
  if (typeof ex.__wasm_call_ctors === 'function') ex.__wasm_call_ctors();
  if (!(ex.memory instanceof WebAssembly.Memory)) throw new Error(`${label}: missing memory export`);
  if (typeof ex.b_bench_run !== 'function') throw new Error(`${label}: missing b_bench_run export`);
  const alloc =
    typeof ex.bench_alloc === 'function'
      ? { alloc: (n) => ex.bench_alloc(n) >>> 0, free: (p, n) => ex.bench_free(p, n), abi: 'bench_alloc' }
      : { alloc: (n) => ex.blood_alloc(n, 16) >>> 0, free: (p, n) => ex.blood_free(p, n), abi: 'blood_alloc' };
  return { label, path, bytes, sha: sha256(bytes), ex, alloc };
}

function putFixtureWasm(m, bytes) {
  const ptr = m.alloc.alloc(bytes.length);
  if (!Number.isInteger(ptr) || ptr <= 0) throw new Error(`${m.label}: alloc failed for ${bytes.length}B -> ${ptr}`);
  new Uint8Array(m.ex.memory.buffer, ptr, bytes.length).set(bytes);
  return { ptr, len: bytes.length };
}

function verifyWasmPayload(path, label, fixtureBytes, expectedPayload) {
  const m = loadWasmModule(path, label);
  const { ptr, len } = putFixtureWasm(m, fixtureBytes);
  const got = u64(m.ex.b_bench_run(ptr, len, 0, 1));
  m.alloc.free(ptr, len);
  if (got !== expectedPayload) {
    throw new Error(`${label}: checksum ${got} != expected ${expectedPayload}`);
  }
}

function benchWasm(slug, bloodWasm, rustWasm, fixtureBytes, expectedPayload) {
  // Verify size & size_opt variants also compute the exact pinned checksum!
  verifyWasmPayload(bloodWasm.wasmSizePath, `${slug}:blood-size`, fixtureBytes, expectedPayload);
  if (bloodWasm.wasmSizeOptPath) {
    try {
      verifyWasmPayload(bloodWasm.wasmSizeOptPath, `${slug}:blood-size-opt`, fixtureBytes, expectedPayload);
    } catch (e) {
      console.warn(`  [warn] ${slug}: blood-size-opt rejected (${e.message}); ignoring wasm-opt column`);
      bloodWasm.sizes.size_opt_raw = null;
      bloodWasm.sizes.size_opt_gzip = null;
    }
  }
  if (rustWasm) {
    verifyWasmPayload(rustWasm.wasmSizePath, `${slug}:rust-size`, fixtureBytes, expectedPayload);
    if (rustWasm.wasmSizeOptPath) {
      try {
        verifyWasmPayload(rustWasm.wasmSizeOptPath, `${slug}:rust-size-opt`, fixtureBytes, expectedPayload);
      } catch (e) {
        console.warn(`  [warn] ${slug}: rust-size-opt rejected (${e.message}); ignoring wasm-opt column`);
        rustWasm.sizes.size_opt_raw = null;
        rustWasm.sizes.size_opt_gzip = null;
      }
    }
  }

  const mB = loadWasmModule(bloodWasm.wasmSpeedPath, `${slug}:blood-speed`);
  const mR = rustWasm ? loadWasmModule(rustWasm.wasmSpeedPath, `${slug}:rust-speed`) : null;
  if (mR && mB.sha === mR.sha) throw new Error(`${slug}: blood and rust wasm modules are identical!`);

  const probes = [];
  const fB = putFixtureWasm(mB, fixtureBytes);
  const gotB = u64(mB.ex.b_bench_run(fB.ptr, fB.len, 0, 1));
  if (gotB !== expectedPayload) throw new Error(`${slug}: blood wasm checksum ${gotB} != native ${expectedPayload}`);
  probes.push({ label: 'blood', m: mB, ...fB });

  if (mR) {
    const fR = putFixtureWasm(mR, fixtureBytes);
    const gotR = u64(mR.ex.b_bench_run(fR.ptr, fR.len, 0, 1));
    if (gotR !== expectedPayload) throw new Error(`${slug}: rust wasm checksum ${gotR} != native ${expectedPayload}`);
    probes.push({ label: 'rust', m: mR, ...fR });
  }

  const sampleOnce = (p, seed, iters) => {
    const t0 = performance.now();
    const got = u64(p.m.ex.b_bench_run(p.ptr, p.len, seed, iters));
    const ms = performance.now() - t0;
    const want = foldFrom(expectedPayload, BigInt(seed), iters);
    if (got !== want) throw new Error(`${slug}: wasm ${p.label} fold mismatch (seed=${seed} iters=${iters})`);
    return ms;
  };

  // Tune iters for >= 25 ms without letting a very slow side blow past 1.2s/sample
  const MIN_MS = 25;
  const MAX_SAMPLE_MS = 1200;
  let iters = 1;
  for (let g = 0; g < 12; g++) {
    const times = probes.map((p) => sampleOnce(p, 0, iters));
    const minMs = Math.min(...times);
    const maxMs = Math.max(...times);
    if (minMs >= MIN_MS || maxMs >= MAX_SAMPLE_MS) break;
    const wantScale = Math.max(2, Math.ceil((MIN_MS * 1.5) / Math.max(minMs, 0.05)));
    const safeMaxScale = Math.max(1, Math.floor(MAX_SAMPLE_MS / Math.max(maxMs, 0.05)));
    const scale = Math.min(wantScale, safeMaxScale);
    if (scale <= 1) break;
    iters = Math.min(iters * scale, 1 << 18);
  }

  // Warmups
  for (const p of probes) for (let w = 0; w < 5; w++) sampleOnce(p, 1, iters);

  // Liveness 5x
  const ratios5x = {};
  for (const p of probes) {
    const t1 = sampleOnce(p, 1, iters);
    const t5 = sampleOnce(p, 1, iters * 5);
    const r = t5 / Math.max(t1, 0.001);
    if (!(r >= 3.2 && r <= 7.0)) {
      throw new Error(`${slug}: wasm ${p.label} non-linear 5x ratio = ${r.toFixed(2)}`);
    }
    ratios5x[p.label] = r;
  }

  // 21 ABBA samples
  const SAMPLES = 21;
  const map = new Map(probes.map((p) => [p.label, []]));
  for (let k = 0; k < SAMPLES; k++) {
    const order = k % 2 === 0 ? probes : [...probes].reverse();
    for (const p of order) map.get(p.label).push(sampleOnce(p, k + 1, iters));
  }

  for (const p of probes) p.m.alloc.free(p.ptr, p.len);

  const stB = stats(map.get('blood'));
  const stR = mR ? stats(map.get('rust')) : null;
  return {
    iters,
    blood: { ...stB, per_call_ms: stB.med / iters, ratio_5x: ratios5x.blood },
    rust: stR ? { ...stR, per_call_ms: stR.med / iters, ratio_5x: ratios5x.rust } : null,
    ratio_rust_over_blood: stR ? stR.med / stB.med : null,
    ratio_blood_over_rust: stR ? stB.med / stR.med : null,
  };
}

function parseArgs(argv) {
  const out = { only: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--only') out.only = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const slugs = args.only ? args.only : ALL_SLUGS;
  const blood = ensureBloodWrapper();

  const summary = {
    generated_at: new Date().toISOString(),
    node_version: process.version,
    results: [],
    errors: [],
  };

  for (const slug of slugs) {
    console.log(`\n==================== [${slug}] ====================`);
    try {
      const genPath = join(BENCH, slug, 'gen_fixture.mjs');
      const gRes = runCmd('node', [genPath]);
      if (gRes.status !== 0) throw new Error(`gen_fixture failed: ${gRes.stderr || gRes.stdout}`);
      const fixturePath = join(BENCH, slug, 'fixture.bin');
      const fixtureBytes = readFileSync(fixturePath);
      const fixtureSha = sha256(fixtureBytes);
      console.log(`fixture: ${fixtureBytes.length} B (sha256=${fixtureSha.slice(0, 16)}...)`);

      console.log(`building Blood (${slug})...`);
      const bBuild = buildBlood(blood, slug);
      console.log(
        `  Blood built: native=${(bBuild.nativeBinBytes / 1024).toFixed(1)} KiB (${(bBuild.nativeBuildMs / 1000).toFixed(1)}s), ` +
          `wasm speed=${(bBuild.sizes.speed_raw / 1024).toFixed(1)} KiB (gz ${(bBuild.sizes.speed_gzip / 1024).toFixed(1)} KiB), ` +
          `size=${(bBuild.sizes.size_raw / 1024).toFixed(1)} KiB (gz ${(bBuild.sizes.size_gzip / 1024).toFixed(1)} KiB)` +
          (bBuild.sizes.size_opt_raw
            ? `, Oz=${(bBuild.sizes.size_opt_raw / 1024).toFixed(1)} KiB (gz ${(bBuild.sizes.size_opt_gzip / 1024).toFixed(1)} KiB)`
            : ''),
      );

      console.log(`building Rust (${slug})...`);
      const rBuild = buildRust(slug);
      console.log(
        `  Rust built: native=${(rBuild.nativeBinBytes / 1024).toFixed(1)} KiB (${(rBuild.nativeBuildMs / 1000).toFixed(1)}s), ` +
          (rBuild.wasm
            ? `wasm speed=${(rBuild.wasm.sizes.speed_raw / 1024).toFixed(1)} KiB (gz ${(rBuild.wasm.sizes.speed_gzip / 1024).toFixed(1)} KiB), ` +
              `size=${(rBuild.wasm.sizes.size_raw / 1024).toFixed(1)} KiB (gz ${(rBuild.wasm.sizes.size_gzip / 1024).toFixed(1)} KiB)` +
              (rBuild.wasm.sizes.size_opt_raw
                ? `, Oz=${(rBuild.wasm.sizes.size_opt_raw / 1024).toFixed(1)} KiB (gz ${(rBuild.wasm.sizes.size_opt_gzip / 1024).toFixed(1)} KiB)`
                : '')
            : `wasm UNSUPPORTED (${rBuild.wasmUnsupportedReason})`),
      );

      console.log(`running Native ABBA (${slug})...`);
      const nativeRes = benchNative(slug, bBuild.nativeBin, rBuild.nativeBin, fixturePath, fixtureBytes.length);
      console.log(
        `  Native: payload=${nativeRes.payload} iters=${nativeRes.iters} | ` +
          `Blood=${nativeRes.blood.per_call_ms.toFixed(3)}ms (RSS ${nativeRes.blood.rss_kb} KiB) vs ` +
          `Rust=${nativeRes.rust.per_call_ms.toFixed(3)}ms (RSS ${nativeRes.rust.rss_kb} KiB) | ` +
          `Rust/Blood=${nativeRes.ratio_rust_over_blood.toFixed(2)}x (Blood/Rust=${nativeRes.ratio_blood_over_rust.toFixed(2)}x)`,
      );

      console.log(`running WASM32 ABBA (${slug})...`);
      const wasmRes = benchWasm(slug, bBuild, rBuild.wasm, fixtureBytes, BigInt(nativeRes.payload));
      console.log(
        `  WASM32: iters=${wasmRes.iters} | Blood=${wasmRes.blood.per_call_ms.toFixed(3)}ms` +
          (wasmRes.rust
            ? ` vs Rust=${wasmRes.rust.per_call_ms.toFixed(3)}ms | Rust/Blood=${wasmRes.ratio_rust_over_blood.toFixed(2)}x (Blood/Rust=${wasmRes.ratio_blood_over_rust.toFixed(2)}x)`
            : ` (Rust WASM N/A)`),
      );

      const entry = {
        slug,
        status: 'ok',
        fixture_bytes: fixtureBytes.length,
        fixture_sha256: fixtureSha,
        payload_checksum: nativeRes.payload,
        build: {
          blood_native_bytes: bBuild.nativeBinBytes,
          rust_native_bytes: rBuild.nativeBinBytes,
          blood_native_build_ms: bBuild.nativeBuildMs,
          rust_native_build_ms: rBuild.nativeBuildMs,
          blood_wasm_sizes: bBuild.sizes,
          rust_wasm_sizes: rBuild.wasm ? rBuild.wasm.sizes : null,
          rust_wasm_unsupported_reason: rBuild.wasmUnsupportedReason,
        },
        native: nativeRes,
        wasm: wasmRes,
      };
      writeFileSync(join(OUT, `bench-${slug}.json`), JSON.stringify(entry, null, 2) + '\n');
      summary.results.push(entry);
    } catch (err) {
      console.error(`  [ERROR] ${slug}: ${err.message}`);
      const failEntry = { slug, status: 'error', error: err.message };
      writeFileSync(join(OUT, `bench-${slug}.json`), JSON.stringify(failEntry, null, 2) + '\n');
      summary.errors.push(failEntry);
    }
  }

  // Merge with existing per-slug JSONs in OUT when --only is used
  const merged = [];
  for (const s of ALL_SLUGS) {
    const p = join(OUT, `bench-${s}.json`);
    if (existsSync(p)) merged.push(JSON.parse(readFileSync(p, 'utf8')));
  }
  writeFileSync(
    join(OUT, 'results.json'),
    JSON.stringify({ generated_at: summary.generated_at, node_version: summary.node_version, items: merged }, null, 2) + '\n',
  );

  console.log(`\nDONE: ${summary.results.length} ok, ${summary.errors.length} errors.`);
  if (summary.errors.length > 0) process.exit(1);
}

main();
