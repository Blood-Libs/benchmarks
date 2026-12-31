#!/usr/bin/env node
// Deterministic fixture generator + independent wire oracle for 178-vdf-keyvalues.
// Produces _bench/178-vdf-keyvalues/fixture.bin (~230–260 KiB) framed as:
//   magic "VDF1" (4 bytes) + doc_count (u32_le = 16)
//   followed by 16 records: (doc_len: u32_le, utf8_vdf_text[doc_len])
//
// All 16 documents conform strictly to Valve KeyValues v1 text syntax and
// Rust `keyvalues-parser 0.2.4` (`escaped` grammar: `#base`, `//` comments,
// quoted & unquoted strings, escapes `\"`, `\\`, `\n`, `\r`, `\t`, duplicate
// keys, and nested objects up to 5 levels).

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

function escVdf(s) {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\') out += '\\\\';
    else if (ch === '"') out += '\\"';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else out += ch;
  }
  return out;
}

function q(s) {
  return `"${escVdf(s)}"`;
}

// ---------------------------------------------------------------------------
// 16 Realistic Steam / Source Engine VDF Document Builders
// ---------------------------------------------------------------------------

function buildLibraryFolders(rng, variant) {
  const drives = ['C', 'D', 'E', 'F', 'G', 'H'];
  const labels = [
    'Primary NVMe "Fast" Drive',
    'Steam\\Games\\Library',
    'Archive\tSSD\nVault',
    'PCIe Gen4 Scratch',
    '',
  ];
  const lines = [];
  lines.push(`// Steam Library Folders manifest #${variant}`);
  lines.push('"libraryfolders"');
  lines.push('{');
  const nFolders = 6;
  for (let f = 0; f < nFolders; f++) {
    const drv = drives[(f + variant) % drives.length];
    const lbl = labels[(f + variant * 2) % labels.length];
    const cid = `${1000000000000000000n + BigInt(rng()) * 100000n + BigInt(f)}`;
    const totalSz = `${BigInt(500 + (rng() % 3500)) * 1073741824n}`;
    lines.push(`\t"${f}"`);
    lines.push('\t{');
    lines.push(`\t\t"path"\t\t${q(`${drv}:\\SteamLibrary_${variant}_${f}\\steamapps`)}`);
    lines.push(`\t\t"label"\t\t${q(lbl)}`);
    lines.push(`\t\t"contentid"\t\t"${cid}"`);
    lines.push(`\t\t"totalsize"\t\t"${totalSz}"`);
    lines.push(`\t\t"update_clean_bytes_tally"\t\t"${rng()}"`);
    lines.push(`\t\t"time_last_update_verified"\t\t"${1700000000 + (rng() % 30000000)}"`);
    lines.push('\t\t"apps"');
    lines.push('\t\t{');
    const nApps = 84;
    for (let a = 0; a < nApps; a++) {
      const appId = 10000 + f * 1000 + a * 17 + variant * 3;
      const bytes = BigInt(10000000 + (rng() % 900000000)) * 40n;
      lines.push(`\t\t\t"${appId}"\t\t"${bytes}"`);
    }
    lines.push('\t\t}');
    lines.push('\t}');
  }
  lines.push('}');
  return lines.join('\n') + '\n';
}

function buildAppManifest(rng, idx, appId, gameName, installDir) {
  const langs = ['english', 'portuguese', 'german', 'japanese', 'spanish', 'french'];
  const lines = [];
  lines.push(`// Steam AppManifest ACF for ${gameName} (${appId})`);
  lines.push('"AppState"');
  lines.push('{');
  lines.push(`\t"appid"\t\t"${appId}"`);
  lines.push('\t"Universe"\t\t"1"');
  lines.push(`\t"LauncherPath"\t\t${q('C:\\Program Files (x86)\\Steam\\steam.exe')}`);
  lines.push(`\t"name"\t\t${q(gameName)}`);
  lines.push('\t"StateFlags"\t\t"4"');
  lines.push(`\t"installdir"\t\t${q(installDir)}`);
  lines.push(`\t"LastUpdated"\t\t"${1735000000 + idx * 86400 + (rng() % 50000)}"`);
  lines.push(`\t"SizeOnDisk"\t\t"${BigInt(12000000000) + BigInt(rng()) * 16n}"`);
  lines.push(`\t"StagingSize"\t\t"0"`);
  lines.push(`\t"buildid"\t\t"${16000000 + (rng() % 999999)}"`);
  lines.push(`\t"LastOwner"\t\t"76561197960${287930 + idx}"`);
  lines.push('\t"UpdateResult"\t\t"0"');
  lines.push('\t"BytesToDownload"\t\t"0"');
  lines.push('\t"BytesDownloaded"\t\t"0"');
  lines.push('\t"AutoUpdateBehavior"\t\t"0"');
  lines.push('\t"AllowOtherDownloadsWhileRunning"\t\t"1"');
  lines.push('\t"InstalledDepots"');
  lines.push('\t{');
  for (let d = 0; d < 60; d++) {
    const depId = appId * 10 + d;
    const manId = `${7000000000000000000n + BigInt(rng()) * 1234567n + BigInt(d)}`;
    const sz = `${BigInt(50000000 + (rng() % 900000000))}`;
    lines.push(`\t\t"${depId}"`);
    lines.push('\t\t{');
    lines.push(`\t\t\t"manifest"\t\t"${manId}"`);
    lines.push(`\t\t\t"size"\t\t"${sz}"`);
    lines.push(`\t\t\t"dlcappid"\t\t"${d % 5 === 0 ? appId + 1000 + d : 0}"`);
    lines.push('\t\t}');
  }
  lines.push('\t}');
  lines.push('\t"InstallScripts"');
  lines.push('\t{');
  for (let s = 0; s < 14; s++) {
    lines.push(`\t\t"${appId + s}"\t\t${q(`_CommonRedist\\DirectX\\Jun2010\\install_${s}.vdf`)}`);
  }
  lines.push('\t}');
  lines.push('\t"UserConfig"');
  lines.push('\t{');
  lines.push(`\t\t"language"\t\t${q(pick(rng, langs))}`);
  lines.push(`\t\t"LaunchOptions"\t\t${q('-novid -high +exec "autoexec.cfg"\n// note\tmode')}`);
  lines.push('\t}');
  lines.push('\t"MountedDepots"');
  lines.push('\t{');
  for (let m = 0; m < 58; m++) {
    const depId = appId * 10 + m;
    const manId = `${7000000000000000000n + BigInt(rng()) * 1234567n + BigInt(m)}`;
    lines.push(`\t\t"${depId}"\t\t"${manId}"`);
  }
  lines.push('\t}');
  lines.push('}');
  return lines.join('\n') + '\n';
}

function buildConfigVdf(rng, variant) {
  const lines = [];
  lines.push(`#base "defaults\\steam_base_${variant}.vdf"`);
  lines.push(`#base common/platform_${variant}.vdf`);
  lines.push('');
  lines.push(`// Steam InstallConfigStore (5-level nested hierarchy #${variant})`);
  lines.push('"InstallConfigStore"');
  lines.push('{');
  lines.push('\t"Software"');
  lines.push('\t{');
  lines.push('\t\t"Valve"');
  lines.push('\t\t{');
  lines.push('\t\t\t"Steam"');
  lines.push('\t\t\t{');
  lines.push(`\t\t\t\t"AutoUpdateWindowEnabled"\t\t"${variant % 2}"`);
  lines.push(`\t\t\t\t"ShaderCachePath"\t\t${q(`C:\\ProgramData\\Steam\\shader_cache_${variant}\\`)}`);
  lines.push('\t\t\t\t"Accounts"');
  lines.push('\t\t\t\t{');
  for (let u = 0; u < 18; u++) {
    lines.push(`\t\t\t\t\t"player_${variant}_${u}"`);
    lines.push('\t\t\t\t\t{');
    lines.push(`\t\t\t\t\t\t"SteamID"\t\t"765611980${String(10000000 + variant * 1000 + u)}"`);
    lines.push(`\t\t\t\t\t\t"Persona"\t\t${q(`Agent "Zero" #${u}\t[${variant}]`)}`);
    lines.push('\t\t\t\t\t}');
  }
  lines.push('\t\t\t\t}');
  lines.push('\t\t\t\t"apps"');
  lines.push('\t\t\t\t{');
  for (let a = 0; a < 68; a++) {
    const appId = 200 + variant * 500 + a * 11;
    lines.push(`\t\t\t\t\t"${appId}"`);
    lines.push('\t\t\t\t\t{');
    lines.push(`\t\t\t\t\t\t"HasAllLocalContent"\t\t"${rng() % 2}"`);
    lines.push(`\t\t\t\t\t\t"LaunchOptions"\t\t${q(`-console +map "dm_arena_${a}" -threads ${4 + (rng() % 12)}`)}`);
    lines.push(`\t\t\t\t\t\t"BadgeData"\t\t${q(`tier\\${a % 6}\t"verified"`)}`);
    lines.push('\t\t\t\t\t}');
  }
  lines.push('\t\t\t\t}');
  lines.push('\t\t\t}');
  lines.push('\t\t}');
  lines.push('\t}');
  lines.push('}');
  return lines.join('\n') + '\n';
}

function buildGameInfo(rng, variant) {
  const mods = ['hl2', 'episodic', 'ep2', 'cstrike', 'tf', 'portal2', 'left4dead2', 'dota'];
  const lines = [];
  lines.push(`#base "core\\gameinfo_base_${variant}.txt"`);
  lines.push(`#base ../shared/mounts_${variant}.vdf`);
  lines.push('');
  lines.push(`// Source Engine gameinfo.txt with heavy duplicate SearchPaths keys (#${variant})`);
  lines.push('"GameInfo"');
  lines.push('{');
  lines.push(`\tgame\t${q(`Source Mod "Project ${variant}"`)}`);
  lines.push(`\ttitle\t${q(`PROJECT ${variant}\nEPISODE ${variant + 1}`)}`);
  lines.push('\ttype\tmultiplayer_only');
  lines.push('\tnomodels\t0');
  lines.push('\tnohimodel\t1');
  lines.push('\tFileSystem');
  lines.push('\t{');
  lines.push(`\t\tSteamAppId\t${220 + variant * 100}`);
  lines.push('\t\tSearchPaths');
  lines.push('\t\t{');
  // Deliberately emit many duplicate keys ("game", "game+mod", "platform", "mod+mod_write")
  for (let i = 0; i < 210; i++) {
    const mod = mods[(i + variant) % mods.length];
    const kind = i % 4;
    if (kind === 0) {
      lines.push(`\t\t\tgame\t|all_source_engine_paths|${mod}/pak${String(i).padStart(3, '0')}.vpk // mount ${i}`);
    } else if (kind === 1) {
      lines.push(`\t\t\tgame+mod\t${q(`${mod}\\custom\\pack_${i}\\*`)}`);
    } else if (kind === 2) {
      lines.push(`\t\t\tplatform\t|gameinfo_path|platform_${mod}_${i}`);
    } else {
      lines.push(`\t\t\t"game"\t${q(`addons\\workshop_${rng() % 9999}\\content.vpk`)}`);
    }
  }
  lines.push('\t\t}');
  lines.push('\t}');
  lines.push('\t"Soundscapes"');
  lines.push('\t{');
  for (let s = 0; s < 95; s++) {
    lines.push(`\t\t"file"\t${q(`scripts\\soundscapes_${mods[s % mods.length]}_${s}.txt`)}`);
  }
  lines.push('\t}');
  lines.push('}');
  return lines.join('\n') + '\n';
}

function buildItemsGame(rng, variant) {
  const slots = ['primary', 'secondary', 'melee', 'head', 'misc', 'action'];
  const classes = ['scout', 'soldier', 'pyro', 'demoman', 'heavy', 'engineer', 'medic', 'sniper', 'spy'];
  const qualities = ['unique', 'vintage', 'genuine', 'strange', 'unusual'];
  const lines = [];
  lines.push(`// Source Economy items_game.txt slice #${variant} (5-level nesting, duplicates & escapes)`);
  lines.push('"items_game"');
  lines.push('{');
  lines.push('\t"game_info"');
  lines.push('\t{');
  lines.push(`\t\t"first_valid_class"\t"1"`);
  lines.push(`\t\t"last_valid_class"\t"9"`);
  lines.push(`\t\t"schema_build"\t"${202600 + variant}"`);
  lines.push('\t}');
  lines.push('\t"items"');
  lines.push('\t{');
  const nItems = 34;
  for (let i = 0; i < nItems; i++) {
    const itemId = 1000 * variant + i;
    lines.push(`\t\t"${itemId}"`);
    lines.push('\t\t{');
    lines.push(`\t\t\t"name"\t${q(`Prototype Weapon "MK-${i}" #${variant}`)}`);
    lines.push(`\t\t\t"item_slot"\t${q(pick(rng, slots))}`);
    lines.push(`\t\t\t"item_quality"\t${q(pick(rng, qualities))}`);
    lines.push(`\t\t\t"description"\t${q(`Line 1: +${10 + (rng() % 40)}% speed\nLine 2:\t"Crits" on\r\npath\\models\\w_${i}.mdl`)}`);
    lines.push('\t\t\t"used_by_classes"');
    lines.push('\t\t\t{');
    const c1 = classes[(i + variant) % classes.length];
    const c2 = classes[(i + variant + 3) % classes.length];
    lines.push(`\t\t\t\t"${c1}"\t"1"`);
    lines.push(`\t\t\t\t"${c2}"\t"1"`);
    lines.push('\t\t\t}');
    lines.push('\t\t\t"attributes"');
    lines.push('\t\t\t{');
    for (let a = 0; a < 3; a++) {
      // Duplicate key "attribute" inside attributes block
      lines.push('\t\t\t\t"attribute"');
      lines.push('\t\t\t\t{');
      lines.push(`\t\t\t\t\t"attribute_class"\t"mult_dmg_${a}"`);
      lines.push(`\t\t\t\t\t"value"\t"${(0.5 + (rng() % 200) / 100).toFixed(2)}"`);
      lines.push('\t\t\t\t}');
    }
    lines.push('\t\t\t}');
    lines.push('\t\t}');
  }
  lines.push('\t}');
  lines.push('}');
  return lines.join('\n') + '\n';
}

function buildNpcAbilities(rng, variant) {
  const behaviors = [
    'DOTA_ABILITY_BEHAVIOR_UNIT_TARGET',
    'DOTA_ABILITY_BEHAVIOR_POINT',
    'DOTA_ABILITY_BEHAVIOR_NO_TARGET',
    'DOTA_ABILITY_BEHAVIOR_PASSIVE',
    'DOTA_ABILITY_BEHAVIOR_AOE',
  ];
  const dmgTypes = ['DAMAGE_TYPE_MAGICAL', 'DAMAGE_TYPE_PHYSICAL', 'DAMAGE_TYPE_PURE'];
  const lines = [];
  lines.push(`#base "abilities\\base_abilities_${variant}.txt"`);
  lines.push('');
  lines.push(`// Dota/Source NPC Abilities definition #${variant}`);
  lines.push('"DOTAAbilities"');
  lines.push('{');
  lines.push('\t"Version"\t"1"');
  for (let i = 0; i < 36; i++) {
    lines.push(`\t"hero_skill_${variant}_${i}"`);
    lines.push('\t{');
    lines.push(`\t\t"ID"\t"${5000 + variant * 100 + i}"`);
    lines.push(`\t\t"AbilityBehavior"\t${q(pick(rng, behaviors))}`);
    lines.push(`\t\t"AbilityUnitDamageType"\t${q(pick(rng, dmgTypes))}`);
    lines.push(`\t\t"AbilityCastRange"\t"${400 + (rng() % 800)}"`);
    lines.push(`\t\t"AbilityCooldown"\t"${6 + (rng() % 20)}.0 ${5 + (rng() % 18)}.0 ${4 + (rng() % 15)}.0"`);
    lines.push(`\t\t"AbilityManaCost"\t"${60 + (rng() % 120)} ${80 + (rng() % 120)} ${100 + (rng() % 120)}"`);
    lines.push(`\t\t"Tooltip"\t${q(`Deals "heavy" damage.\nCooldown:\tscales\\level_${i}`)}`);
    lines.push('\t\t"AbilitySpecial"');
    lines.push('\t\t{');
    for (let s = 1; s <= 4; s++) {
      lines.push(`\t\t\t"0${s}"`);
      lines.push('\t\t\t{');
      lines.push('\t\t\t\t"var_type"\t"FIELD_INTEGER"');
      lines.push(`\t\t\t\t"param_${s}"\t"${50 * s + (rng() % 100)} ${75 * s + (rng() % 100)} ${100 * s + (rng() % 100)}"`);
      lines.push('\t\t\t}');
    }
    lines.push('\t\t}');
    lines.push('\t}');
  }
  lines.push('}');
  return lines.join('\n') + '\n';
}

function buildHudLayout(rng, variant) {
  const controls = ['EditablePanel', 'ImagePanel', 'CExLabel', 'ContinuousProgressBar', 'ScalableImagePanel'];
  const lines = [];
  lines.push(`// Source VGUI hudlayout.res #${variant}`);
  lines.push('"Resource/HudLayout.res"');
  lines.push('{');
  for (let i = 0; i < 76; i++) {
    lines.push(`\t"HudElement_${variant}_${i}"`);
    lines.push('\t{');
    lines.push(`\t\t"fieldName"\t"HudElement_${variant}_${i}"`);
    lines.push(`\t\t"ControlName"\t${q(pick(rng, controls))}`);
    lines.push(`\t\t"visible"\t"${rng() % 2}"`);
    lines.push(`\t\t"enabled"\t"1"`);
    lines.push(`\t\t"xpos"\t"${(rng() % 640) - 100}"`);
    lines.push(`\t\t"ypos"\t"${(rng() % 480) - 50}"`);
    lines.push(`\t\t"wide"\t"${32 + (rng() % 400)}"`);
    lines.push(`\t\t"tall"\t"${16 + (rng() % 200)}"`);
    lines.push(`\t\t"labelText"\t${q(`HUD "Panel" #${i}\t(${variant})`)}`);
    // Duplicate "pinCorner" / "tag" entries to exercise multi-value aggregation
    lines.push(`\t\t"tag"\t"vgui_base"`);
    lines.push(`\t\t"tag"\t"layer_${i % 5}"`);
    lines.push('\t}');
  }
  lines.push('}');
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// Independent JS VDF Parser + FNV-1a 64-bit Parity Oracle
// ---------------------------------------------------------------------------

const MASK64 = 0xffff_ffff_ffff_ffffn;
const FNV_PRIME = 0x0100_0000_01b3n;
const FNV_OFFSET = 0xcbf2_9ce4_8422_2325n;
const REJECTED = 0xdead_beef_dead_beefn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  let acc = h;
  for (let i = 0; i < buf.length; i++) {
    acc = ((acc ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return acc;
}

function hashKeyBytes(buf) {
  let h = mix(FNV_OFFSET, 0x4bn);
  h = mix(h, buf.length);
  return foldBytes(h, buf);
}

function hashStrBytes(buf) {
  let h = mix(FNV_OFFSET, 1n);
  h = mix(h, buf.length);
  return foldBytes(h, buf);
}

function hashObj(cnt, sum, xor) {
  let h = mix(FNV_OFFSET, 2n);
  h = mix(h, cnt);
  h = mix(h, sum);
  return mix(h, xor);
}

function hashPair(kh, vh) {
  const p = mix(mix(FNV_OFFSET, kh), vh);
  return mix(p, p >> 32n);
}

function parseVdfOracle(text) {
  const n = text.length;
  let pos = 0;

  function isWs(c) {
    return c === ' ' || c === '\t' || c === '\r' || c === '\n';
  }

  function skipWsAndComments() {
    while (true) {
      while (pos < n && isWs(text[pos])) pos++;
      if (pos + 1 < n && text[pos] === '/' && text[pos + 1] === '/') {
        pos += 2;
        while (pos < n && text[pos] !== '\n') pos++;
      } else {
        break;
      }
    }
  }

  function readQuoted(escaped) {
    if (text[pos] !== '"') throw new Error(`expected quote at ${pos}`);
    pos++;
    let out = '';
    while (pos < n) {
      const c = text[pos];
      if (c === '"') {
        pos++;
        return out;
      }
      if (escaped && c === '\\') {
        pos++;
        if (pos >= n) throw new Error('unterminated escape');
        const e = text[pos++];
        if (e === 'n') out += '\n';
        else if (e === 'r') out += '\r';
        else if (e === 't') out += '\t';
        else if (e === '\\') out += '\\';
        else if (e === '"') out += '"';
        else throw new Error(`invalid escape \\${e} at ${pos}`);
      } else {
        out += c;
        pos++;
      }
    }
    throw new Error('unterminated string');
  }

  function readUnquoted() {
    const start = pos;
    while (pos < n) {
      const c = text[pos];
      if (isWs(c) || c === '"' || c === '{' || c === '}' || c === '\0') break;
      if (c === '/' && pos + 1 < n && text[pos + 1] === '/') break;
      pos++;
    }
    if (pos === start) throw new Error(`empty unquoted token at ${pos}`);
    return text.slice(start, pos);
  }

  function readString(escaped) {
    skipWsAndComments();
    if (pos >= n) throw new Error('unexpected EOF');
    return text[pos] === '"' ? readQuoted(escaped) : readUnquoted();
  }

  function readValue() {
    skipWsAndComments();
    if (pos >= n) throw new Error('expected value');
    if (text[pos] === '{') {
      pos++;
      const entries = [];
      while (true) {
        skipWsAndComments();
        if (pos >= n) throw new Error('unclosed object');
        if (text[pos] === '}') {
          pos++;
          return { kind: 'obj', entries };
        }
        const k = readString(true);
        const v = readValue();
        entries.push([k, v]);
      }
    }
    return { kind: 'str', value: readString(true) };
  }

  const bases = [];
  while (true) {
    skipWsAndComments();
    if (text.startsWith('#base', pos)) {
      const after = pos + 5;
      if (after === n || isWs(text[after]) || text[after] === '"') {
        pos = after;
        bases.push(readString(false));
        continue;
      }
    }
    break;
  }

  const rootKey = readString(true);
  const rootVal = readValue();
  skipWsAndComments();
  if (pos < n && text[pos] === '\0') {
    pos++;
    skipWsAndComments();
  }
  if (pos !== n) throw new Error(`trailing bytes at ${pos}`);
  return { bases, rootKey, rootVal };
}

function hashValueOracle(node) {
  if (node.kind === 'str') {
    return hashStrBytes(Buffer.from(node.value, 'utf8'));
  }
  let sum = 0n;
  let xor = 0n;
  let cnt = 0n;
  for (const [k, v] of node.entries) {
    const kh = hashKeyBytes(Buffer.from(k, 'utf8'));
    const vh = hashValueOracle(v);
    const p = hashPair(kh, vh);
    sum = (sum + p) & MASK64;
    xor = xor ^ p;
    cnt += 1n;
  }
  return hashObj(cnt, sum, xor);
}

function oracleOneCall(stream) {
  const n = stream.length;
  if (n < 8 || stream.subarray(0, 4).toString('ascii') !== 'VDF1') {
    throw new Error('bad header');
  }
  const nDocs = stream.readUInt32LE(4);
  let pos = 8;
  let h = mix(FNV_OFFSET, nDocs);
  let totalBytes = 0n;

  for (let i = 0; i < nDocs; i++) {
    const docLen = stream.readUInt32LE(pos);
    pos += 4;
    const blob = stream.subarray(pos, pos + docLen);
    pos += docLen;
    totalBytes += BigInt(docLen);

    h = mix(h, docLen);
    const parsed = parseVdfOracle(blob.toString('utf8'));
    for (const b of parsed.bases) {
      const bb = Buffer.from(b, 'utf8');
      h = mix(h, 0x42n);
      h = mix(h, bb.length);
      h = foldBytes(h, bb);
    }
    h = mix(h, parsed.bases.length);
    const rkh = hashKeyBytes(Buffer.from(parsed.rootKey, 'utf8'));
    const rvh = hashValueOracle(parsed.rootVal);
    h = mix(h, hashPair(rkh, rvh));
  }
  if (pos !== n) throw new Error('trailing stream bytes');
  h = mix(h, totalBytes);
  return h === REJECTED ? (h ^ 1n) : h;
}

// ---------------------------------------------------------------------------
// Generate 16 Deterministic VDF Documents & Assemble fixture.bin
// ---------------------------------------------------------------------------

const rng = makeRng(0x1780_2026);
const docs = [
  ['libraryfolders_primary.vdf', buildLibraryFolders(rng, 0)],
  ['libraryfolders_secondary.vdf', buildLibraryFolders(rng, 1)],
  ['appmanifest_730.acf', buildAppManifest(rng, 0, 730, 'Counter-Strike 2', 'Counter-Strike Global Offensive')],
  ['appmanifest_570.acf', buildAppManifest(rng, 1, 570, 'Dota 2', 'dota 2 beta')],
  ['appmanifest_440.acf', buildAppManifest(rng, 2, 440, 'Team Fortress 2', 'Team Fortress 2')],
  ['config_workstation.vdf', buildConfigVdf(rng, 0)],
  ['config_deck.vdf', buildConfigVdf(rng, 1)],
  ['config_server.vdf', buildConfigVdf(rng, 2)],
  ['gameinfo_hl2.txt', buildGameInfo(rng, 0)],
  ['gameinfo_cs2.txt', buildGameInfo(rng, 1)],
  ['gameinfo_tf2.txt', buildGameInfo(rng, 2)],
  ['items_game_slice_0.txt', buildItemsGame(rng, 0)],
  ['items_game_slice_1.txt', buildItemsGame(rng, 1)],
  ['items_game_slice_2.txt', buildItemsGame(rng, 2)],
  ['npc_abilities_0.txt', buildNpcAbilities(rng, 0)],
  ['hudlayout_0.res', buildHudLayout(rng, 0)],
];

const chunks = [];
const hdr = Buffer.alloc(8);
hdr.write('VDF1', 0, 4, 'ascii');
hdr.writeUInt32LE(docs.length, 4);
chunks.push(hdr);

for (const [, text] of docs) {
  const buf = Buffer.from(text, 'utf8');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(buf.length, 0);
  chunks.push(lenBuf, buf);
}

const fixture = Buffer.concat(chunks);
writeFileSync(OUT_PATH, fixture);

const sha256 = createHash('sha256').update(fixture).digest('hex');
const checksum = oracleOneCall(fixture);

console.log(`wrote ${OUT_PATH}`);
console.log(`docs=${docs.length} bytes=${fixture.length} (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`sha256=${sha256}`);
console.log(`oracle_checksum_hex=0x${checksum.toString(16).padStart(16, '0')}`);
console.log(`oracle_checksum_dec=${checksum.toString(10)}`);
for (let i = 0; i < docs.length; i++) {
  const len = Buffer.byteLength(docs[i][1], 'utf8');
  console.log(`  doc[${String(i).padStart(2, '0')}] ${docs[i][0].padEnd(30)} ${len} B`);
}
