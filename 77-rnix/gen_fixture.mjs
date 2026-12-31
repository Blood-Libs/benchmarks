#!/usr/bin/env node
// Deterministic Nix Expression Language benchmark fixture generator for 77-rnix.
// Generates a '\0'-delimited corpus of realistic Nixpkgs-style derivation & NixOS module expressions
// exercising lambdas, @-patterns, defaults, let/in, rec attrsets, inherit, lists, interpolated &
// indented strings, paths, with, assert, if/then/else, select/or, hasAttr, binary & unary ops,
// and line/block comments.
// Pure deterministic Mulberry32 PRNG — zero Math.random(), zero wall-clock reads.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(0x7700cafe);
const randInt = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
const pick = (arr) => arr[Math.floor(rng() * arr.length)];

const LICENSES = ['mit', 'asl20', 'bsd3', 'gpl3Plus', 'mpl20', 'isc'];
const PLATFORMS = ['linux', 'darwin', 'unix', 'all'];
const BUILD_SYSTEMS = ['cmake', 'meson', 'ninja', 'pkg-config', 'autoconf', 'automake'];
const DEP_POOL = ['openssl', 'zlib', 'curl', 'sqlite', 'libiconv', 'pcre2', 'zstd', 'lz4', 'icu', 'libxml2', 'readline', 'ncurses'];
const OWNERS = ['nixos', 'blood-libs', 'acme-corp', 'open-infra', 'sys-tools'];

function buildDerivation(idx) {
  const pname = `pkg-service-${String(idx).padStart(2, '0')}`;
  const major = randInt(1, 5);
  const minor = randInt(0, 19);
  const patch = randInt(0, 9);
  const version = `${major}.${minor}.${patch}`;
  const owner = pick(OWNERS);
  const license = pick(LICENSES);
  const platform = pick(PLATFORMS);
  const tool1 = BUILD_SYSTEMS[idx % BUILD_SYSTEMS.length];
  const tool2 = BUILD_SYSTEMS[(idx + 2) % BUILD_SYSTEMS.length];
  const dep1 = DEP_POOL[idx % DEP_POOL.length];
  const dep2 = DEP_POOL[(idx + 3) % DEP_POOL.length];
  const dep3 = DEP_POOL[(idx + 7) % DEP_POOL.length];
  const port = 8000 + idx * 13;
  const maxJobs = randInt(2, 16);
  const revHex = `a${String(100000 + idx * 7919).slice(0, 6)}deadbeef${String(1000 + idx * 31)}`;

  return `# Nixpkgs derivation ${idx}: ${pname}
/* Generated deterministic benchmark expression for rnix */
{ lib
, stdenv
, fetchFromGitHub
, ${tool1}
, ${tool2}
, ${dep1}
, ${dep2}
, ${dep3} ? null
, enableTests ? true
, enableDocs ? false
, extraCmakeFlags ? [ ]
, ...
}@args:

let
  baseVersion = "${version}";
  isDarwin = stdenv.hostPlatform.isDarwin;
  hasExtra = args ? extraCmakeFlags && lib.length extraCmakeFlags > 0;
  defaultPort = args.port or ${port};
  computedWorkers = (${maxJobs} * 2) - 1 + (if isDarwin then 1 else 2);

  mkFlag = name: val:
    if val then "-DENABLE_\${name}=ON" else "-DENABLE_\${name}=OFF";

  commonEnv = {
    SERVICE_NAME = "${pname}";
    SERVICE_PORT = toString defaultPort;
    WORKERS = toString computedWorkers;
    "x-custom-rev" = "${revHex}";
  };

  extraDeps = lib.optionals (dep3 != null) [ ${dep3} ]
    ++ lib.optional enableTests ${tool2};

  patchList = [
    ./patches/fix-build-${idx}.patch
    ./patches/hardening.patch
  ];
in
assert lib.assertMsg (computedWorkers >= 1) "workers must be positive";
with lib;
stdenv.mkDerivation (finalAttrs: rec {
  inherit pname;
  version = baseVersion;

  src = fetchFromGitHub {
    owner = "${owner}";
    repo = pname;
    rev = "v\${version}";
    hash = "sha256-0000000000000000000000000000000000000000000=";
  };

  patches = patchList;

  nativeBuildInputs = [ ${tool1} ${tool2} ];
  buildInputs = [ ${dep1} ${dep2} ] ++ extraDeps;

  cmakeFlags = [
    (mkFlag "TESTS" enableTests)
    (mkFlag "DOCS" enableDocs)
    "-DCMAKE_BUILD_TYPE=Release"
    "-DDEFAULT_PORT=\${toString defaultPort}"
  ] ++ (if hasExtra then extraCmakeFlags else [ ]);

  env = commonEnv // {
    BUILD_TAG = "\${pname}-\${version}";
    OPT_LEVEL = if !isDarwin then 3 else 2;
  };

  postInstall = ''
    mkdir -p $out/share/${pname}
    cat > $out/share/${pname}/config.env <<EOF
    NAME=\${pname}
    VERSION=\${version}
    PORT=''\${toString defaultPort}
    EOF
    if [ -x "$out/bin/${pname}" ]; then
      echo "installed \${pname} v\${version}"
    fi
  '';

  doCheck = enableTests && (!isDarwin);

  passthru = {
    inherit (commonEnv) SERVICE_NAME SERVICE_PORT;
    tests.smoke = {
      timeout = ${randInt(30, 180)};
      retries = -1 + 4;
      enabled = enableTests -> !enableDocs || true;
    };
  };

  meta = {
    description = "Deterministic service package ${pname} (rev ${revHex})";
    homepage = https://example.org/${owner}/${pname};
    license = licenses.${license};
    platforms = platforms.${platform};
    mainProgram = "${pname}";
  };
})
`;
}

function buildModule(idx) {
  const svc = `daemon_${String(idx).padStart(2, '0')}`;
  const port = 9000 + idx * 17;
  const memMb = randInt(128, 4096);
  const ratio = `${randInt(1, 9)}.${randInt(0, 95)}`;
  const dep = DEP_POOL[idx % DEP_POOL.length];

  return `# NixOS module ${idx}: services.${svc}
{ config, lib, pkgs, ... }:

let
  cfg = config.services.${svc};
  inherit (lib) mkEnableOption mkOption mkIf types concatStringsSep;

  formatArgs = opts:
    let
      pairs = lib.mapAttrsToList (k: v: "--\${k}=\${toString v}") opts;
    in
    concatStringsSep " " pairs;

  baseSettings = {
    listen = "127.0.0.1:\${toString cfg.port}";
    memoryLimitMb = ${memMb};
    sampleRate = ${ratio};
    debug = cfg.debug or false;
  };
in
{
  options.services.${svc} = {
    enable = mkEnableOption "${svc} background worker";

    port = mkOption {
      type = types.port;
      default = ${port};
      description = ''
        TCP port for ${svc}.
        Must be between 1024 and 65535.
      '';
    };

    package = mkOption {
      type = types.package;
      default = pkgs.${dep};
      description = "Package providing the ${svc} binary.";
    };

    extraArgs = mkOption {
      type = types.listOf types.str;
      default = [ "--metrics" "--json" ];
      description = "Additional CLI flags.";
    };

    settings = mkOption {
      type = types.attrsOf types.anything;
      default = { };
    };
  };

  config = mkIf cfg.enable {
    assertions = [
      {
        assertion = cfg.port >= 1024 && cfg.port <= 65535;
        message = "services.${svc}.port must be unprivileged";
      }
      {
        assertion = !(cfg.settings ? forbiddenKey);
        message = "forbiddenKey is not allowed";
      }
    ];

    systemd.services.${svc} = {
      description = "Managed ${svc} daemon";
      wantedBy = [ "multi-user.target" ];
      after = [ "network.target" ];
      serviceConfig = {
        ExecStart = "\${cfg.package}/bin/${dep} \${formatArgs (baseSettings // cfg.settings)} \${concatStringsSep " " cfg.extraArgs}";
        Restart = "on-failure";
        DynamicUser = true;
        StateDirectory = "${svc}";
        MemoryMax = "\${toString (${memMb} * 1024)}K";
      };
    };

    networking.firewall.allowedTCPPorts =
      if (cfg.settings.openFirewall or false) then [ cfg.port ] else [ ];
  };
}
`;
}

const docs = [];
const COUNT = 56; // 28 derivations + 28 NixOS modules -> ~110 KB
for (let i = 0; i < COUNT; i++) {
  const src = i % 2 === 0 ? buildDerivation(Math.floor(i / 2)) : buildModule(Math.floor(i / 2));
  if (src.includes('\0')) throw new Error('unexpected NUL byte');
  docs.push(Buffer.from(src, 'utf8'));
}

const parts = [];
for (let i = 0; i < docs.length; i++) {
  if (i > 0) parts.push(Buffer.from([0]));
  parts.push(docs[i]);
}
const out = Buffer.concat(parts);
writeFileSync(OUT_PATH, out);
const hash = createHash('sha256').update(out).digest('hex');
console.log(`wrote ${OUT_PATH} (${out.length} bytes, exprs=${COUNT}, sha256=${hash})`);
