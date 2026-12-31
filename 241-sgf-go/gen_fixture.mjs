#!/usr/bin/env node
// Deterministic generator for _bench/241-sgf-go/fixture.bin:
// 40 realistic 19x19 Go tournament games in SGF FF[4] format (~275 KiB, 10,000+ nodes),
// with full root/game-info metadata, setup stones (single + compressed rectangles),
// 180-260 moves per game (including canonical `[]` and legacy `tt` passes), 4-8 branched
// variations (including nested variations), comments with escapes `\]`/`\\` and UTF-8,
// labels `LB[...]`, and board markup `CR`/`SQ`/`TR`/`MA`/`DD`/`AR`/`LN`/`TB`/`TW`.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// Deterministic xorshift32 PRNG (no Math.random, no Date).
let rngState = 0x2415_6f91 >>> 0;
function nextU32() {
  let x = rngState;
  x ^= (x << 13) >>> 0;
  x ^= x >>> 17;
  x ^= (x << 5) >>> 0;
  rngState = x >>> 0;
  return rngState;
}
function randInt(max) {
  return nextU32() % max;
}

const PLAYERS = [
  ["Sato Kenji", "9p"],
  ["Park Minho", "9p"],
  ["Lin Wei", "8p"],
  ["Takahashi Ren", "9p"],
  ["Kim Jiwon", "8p"],
  ["Chen Hao", "9p"],
  ["Fujita Haru", "7p"],
  ["Choi Yuna", "8p"],
  ["Yamada Sora", "9p"],
  ["Lee Jun", "8p"],
  ["Wang Ming", "9p"],
  ["Nakamura Kai", "7p"],
  ["Kang Seo", "8p"],
  ["Zhou Rui", "9p"],
  ["Suzuki Aoi", "7p"],
  ["Han Seojun", "8p"],
];

const EVENTS = [
  "Kisei Championship League",
  "Honinbo Title Match",
  "Meijin Open Tournament",
  "Pacific Cup Finals",
  "World Masters Cup",
  "Autumn Invitational",
  "Spring Classic Series",
  "Continental Go Congress",
];

const PLACES = [
  "Tokyo",
  "Seoul",
  "Osaka",
  "Taipei",
  "Kyoto",
  "Busan",
  "Zurich — Zürich",
  "São Paulo",
];

const RULES = ["Japanese", "Chinese", "AGA", "New Zealand"];
const KOMIS = ["6.5", "7.5", "5.5", "0.5"];
const OVERTIMES = ["5x60 byo-yomi", "3x30 byo-yomi", "10x60 byo-yomi", "Canadian 25/600"];
const RESULTS = ["B+R", "W+R", "B+2.5", "W+1.5", "B+0.5", "W+3.5", "B+4.5", "W+6.5"];
const OPENINGS = ["Sanrensei", "Kobayashi", "Mini-Chinese", "Star-Point", "Shimari", "Orthodox"];

const COMMENT_TEMPLATES = [
  "Standard joseki (定石) continuation [ref A\\] — solid corner shape.",
  "Key tesuji (手筋) on the side; white must answer or lose the cutting stones \\\\ see branch.",
  "Good balance between territory and central influence (厚勢) [note 1\\].",
  "Sharp endgame (ヨセ) sente sequence; check ladder at [d16\\] before pushing.",
  "Sente forcing move [kikashi\\] preserving aji \\\\ local life is settled.",
  "Fighting line from Tokyo / São Paulo review; black eyes the center moyo.",
  "Classic shape from Kisei (棋聖) archive [var B\\] — timing is critical.\nKeep liberties open.",
  "Overplay? Compare the calm hane in the alternative branch [alt\\] \\\\ both sides playable.",
];

const LABEL_TEXTS = ["A", "B", "C", "1", "2", "3", "X", "Y"];

function coord(x, y) {
  return String.fromCharCode(97 + x) + String.fromCharCode(97 + y);
}

// Well-spaced realistic opening coordinates before procedural midgame/endgame moves.
const OPENING_SEQ = [
  [15, 3], [3, 15], [15, 15], [3, 3],
  [5, 2], [2, 5], [13, 16], [16, 13],
  [16, 5], [13, 2], [2, 13], [5, 16],
  [9, 2], [9, 16], [2, 9], [16, 9],
];

// Deterministic move coordinate generator cycling all 361 intersections cleanly.
function moveCoord(step, gameIdx, salt) {
  if (step < OPENING_SEQ.length && salt === 0) {
    const [ox, oy] = OPENING_SEQ[(step + gameIdx) % OPENING_SEQ.length];
    return coord(ox, oy);
  }
  const idx = (step * 73 + gameIdx * 29 + salt * 41 + 17) % 361;
  return coord(idx % 19, Math.floor(idx / 19));
}

function buildVariation(startColorIsBlack, varLen, gameIdx, varIdx, nestLevel) {
  let out = "(";
  let black = startColorIsBlack;
  for (let i = 0; i < varLen; i++) {
    const c = black ? "B" : "W";
    const pt = moveCoord(i + 20 + varIdx * 7, gameIdx, varIdx + 1 + nestLevel * 13);
    out += `;${c}[${pt}]`;
    if (i === 0) {
      out += `N[Variation ${varIdx + 1}-${nestLevel}]`;
      const tmpl = COMMENT_TEMPLATES[(gameIdx + varIdx + nestLevel) % COMMENT_TEMPLATES.length];
      out += `C[${tmpl}]`;
      const lp1 = coord((varIdx * 2 + 2) % 19, (nestLevel * 3 + 3) % 19);
      const lp2 = coord((varIdx * 2 + 5) % 19, (nestLevel * 3 + 6) % 19);
      out += `LB[${lp1}:${LABEL_TEXTS[varIdx % LABEL_TEXTS.length]}][${lp2}:${LABEL_TEXTS[(varIdx + 1) % LABEL_TEXTS.length]}]`;
      out += `TR[${coord((varIdx + 1) % 19, (varIdx + 4) % 19)}]`;
    } else if (i === varLen - 1 && nestLevel === 0 && varIdx % 2 === 0) {
      out += black ? "GB[1]" : "GW[1]";
    }
    // Add one nested sub-variation at midpoint on outer branches for 3-level nesting.
    if (nestLevel < 2 && i === Math.floor(varLen / 2) && varIdx % 2 === 0) {
      const remMain = varLen - 1 - i;
      if (remMain > 0) {
        const subA = buildVariation(!black, remMain, gameIdx, varIdx + 10, nestLevel + 1);
        const subB = buildVariation(!black, Math.max(2, remMain - 1), gameIdx, varIdx + 20, nestLevel + 1);
        out += subA + subB;
        break;
      }
    }
    black = !black;
  }
  out += ")";
  return out;
}

function buildGame(gameIdx) {
  const pb = PLAYERS[(gameIdx * 3) % PLAYERS.length];
  const pw = PLAYERS[(gameIdx * 3 + 5) % PLAYERS.length];
  const ev = EVENTS[gameIdx % EVENTS.length];
  const pc = PLACES[gameIdx % PLACES.length];
  const ru = RULES[gameIdx % RULES.length];
  const ot = OVERTIMES[gameIdx % OVERTIMES.length];
  const re = RESULTS[gameIdx % RESULTS.length];
  const on = OPENINGS[gameIdx % OPENINGS.length];
  const month = String((gameIdx % 12) + 1).padStart(2, "0");
  const day = String(((gameIdx * 7) % 28) + 1).padStart(2, "0");
  const dt = `2026-${month}-${day}`;
  const isHandicap = gameIdx % 5 === 0;
  const ha = isHandicap ? 2 + (gameIdx % 3) : 0; // 2, 3, or 4
  const km = isHandicap ? "0.5" : KOMIS[gameIdx % KOMIS.length];
  const tm = 1800 + (gameIdx % 4) * 900;

  let sgf = "(;FF[4]GM[1]CA[UTF-8]AP[GoBench:1.0]SZ[19]";
  sgf += `KM[${km}]`;
  if (isHandicap) {
    sgf += `HA[${ha}]`;
  }
  sgf += `PB[${pb[0]}]BR[${pb[1]}]PW[${pw[0]}]WR[${pw[1]}]`;
  sgf += `RE[${re}]DT[${dt}]EV[${ev}]GN[Board ${gameIdx + 1}]PC[${pc}]`;
  sgf += `RO[${(gameIdx % 7) + 1}]RU[${ru}]TM[${tm}]OT[${ot}]ON[${on}]`;
  if (isHandicap) {
    // Disjoint setup stones with compressed point list + single points
    if (ha === 2) {
      sgf += "AB[dd][pp]";
    } else if (ha === 3) {
      sgf += "AB[dd][dp][pd]";
    } else {
      sgf += "AB[dd][dp][pd][pp]";
    }
    sgf += "PL[W]";
  } else if (gameIdx % 4 === 1) {
    // Opening position setup with compressed point rectangles (disjoint!)
    sgf += "AB[dd:de][pp]AW[dp:ep][pd]";
  }
  sgf += `C[Round ${(gameIdx % 7) + 1} ${ev} (${pc}) [Record #${gameIdx + 1}\\] \\\\ 棋聖 Archive.]`;

  const mainMoves = 185 + randInt(70); // 185..254 moves on the main line
  const branchCount = 4 + (gameIdx % 5); // 4..8 branch points along the game!
  // Choose branch move indices spread through the game.
  const branchAt = new Set();
  for (let b = 0; b < branchCount; b++) {
    const pos = Math.floor(((b + 1) * (mainMoves - 20)) / (branchCount + 1));
    branchAt.add(pos);
  }
  const sortedBranches = Array.from(branchAt).sort((a, b) => a - b);

  let black = !isHandicap;
  let timeB = tm;
  let timeW = tm;

  // Helper to emit a single move node
  function emitMoveNode(m) {
    let node = ";";
    const c = black ? "B" : "W";
    // Canonical pass near end of game, and occasional legacy `tt` pass
    if (m === mainMoves - 2) {
      node += `${c}[]`;
    } else if (m === mainMoves - 1) {
      node += gameIdx % 3 === 0 ? `${c}[tt]` : `${c}[]`;
    } else {
      node += `${c}[${moveCoord(m, gameIdx, 0)}]`;
    }

    if (black) {
      timeB = Math.max(30, timeB - (5 + ((m + gameIdx) % 17)) * 0.5);
      if (m % 9 === 0) node += `BL[${timeB}]`;
    } else {
      timeW = Math.max(30, timeW - (5 + ((m + gameIdx) % 19)) * 0.5);
      if (m % 9 === 1) node += `WL[${timeW}]`;
    }

    if (m % 16 === 4) {
      const tmpl = COMMENT_TEMPLATES[(m + gameIdx) % COMMENT_TEMPLATES.length];
      node += `C[Move ${m + 1}: ${tmpl}]`;
    }
    if (m % 28 === 10) {
      // Disjoint markup points (CR, SQ, TR, MA never overlap on the same node!)
      const bx = (m + gameIdx) % 12;
      const by = (m * 3 + gameIdx) % 12;
      node += `CR[${coord(bx, by)}][${coord(bx + 1, by)}]`;
      node += `SQ[${coord(bx + 3, by)}]`;
      node += `TR[${coord(bx + 4, by)}:${coord(bx + 5, by + 1)}]`;
      node += `MA[${coord(bx + 7, by)}]`;
      node += `LB[${coord(bx, by + 2)}:A][${coord(bx + 1, by + 2)}:B]`;
      node += `AR[${coord(bx, by)}:${coord(bx + 2, by + 2)}]`;
      node += `LN[${coord(bx + 3, by)}:${coord(bx + 6, by + 2)}]`;
    }
    if (m % 40 === 20) {
      node += m % 80 === 20 ? "TE[1]" : "BM[1]";
    }
    if (m === mainMoves - 1) {
      node += "TB[aa:ab][ba]TW[rs:ss]DD[jj:kk]";
    }
    black = !black;
    return node;
  }

  // Emit main line as nested right-leaning branches at each branch point so every branch
  // obeys `GameTree = "(" Sequence { GameTree } ")"` strictly!
  const branchSuffixes = [];
  let openParens = 0;
  let bPtr = 0;
  for (let m = 0; m < mainMoves; m++) {
    sgf += emitMoveNode(m);
    if (bPtr < sortedBranches.length && m === sortedBranches[bPtr]) {
      const vIdx = bPtr;
      bPtr++;
      sgf += "(";
      openParens++;
      branchSuffixes.push(
        buildVariation(black, 5 + ((gameIdx + vIdx) % 7), gameIdx, vIdx, 0)
      );
    }
  }

  // Close nested main continuations and attach each branch's side variation(s)!
  while (openParens > 0) {
    sgf += ")";
    sgf += branchSuffixes.pop();
    openParens--;
  }
  sgf += ")";
  return sgf;
}

const NUM_GAMES = 40;
let parts = [];
for (let g = 0; g < NUM_GAMES; g++) {
  parts.push(buildGame(g));
}
const payload = parts.join("\n") + "\n";
const buf = Buffer.from(payload, "utf8");
fs.writeFileSync(OUT_PATH, buf);

const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
console.log(
  `Wrote ${OUT_PATH}: ${buf.length} bytes (${(buf.length / 1024).toFixed(2)} KiB), ${NUM_GAMES} games, SHA-256=${sha256}`
);
