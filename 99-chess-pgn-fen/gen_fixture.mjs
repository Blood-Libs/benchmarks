#!/usr/bin/env node
// Deterministic FIDE Chess FEN + Perft benchmark fixture generator for 99-chess-pgn-fen.
// Binary format:
//   [magic: 4 bytes = "CHES"]
//   [n_entries: u32 LE]
//   repeated n_entries times:
//     [depth: u8]
//     [fen_len: u16 LE]
//     [fen_utf8_bytes: fen_len]
// Pure deterministic curated FIDE positions (CPW Perft 1..6 + 35 varied middlegame/endgame/special-rule
// positions) — zero Math.random(), zero wall-clock reads.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// 42 validated standard FIDE FEN positions (strictly compatible with both Blood `chess_pgn_fen`
// and Rust `cozy-chess`: <=16 pieces/side, <=8 pawns/side, halfmove<=100, fullmove>=1, exact EP/castling).
const ENTRIES = [
  // 1..7: Canonical Chess Programming Wiki (CPW) Perft Reference Positions (~233,394 nodes)
  { depth: 3, fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1' }, // CPW 1: 8,902
  { depth: 3, fen: 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1' }, // CPW 2 (Kiwipete): 97,862
  { depth: 4, fen: '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1' }, // CPW 3 (EP pin): 43,238
  { depth: 3, fen: 'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1' }, // CPW 4: 9,467
  { depth: 3, fen: 'r2q1rk1/pP1p2pp/Q4n2/bbp1p3/Np6/1B3NBn/pPPP1PPP/R3K2R b KQ - 0 1' }, // CPW 4m: 9,467
  { depth: 3, fen: 'rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8' }, // CPW 5: 62,379
  { depth: 2, fen: 'r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10' }, // CPW 6: 2,079

  // 8..32: 25 varied opening, tactical middlegame & endgame positions (depth 2)
  { depth: 2, fen: 'Q7/5Q2/8/8/3k4/6P1/6BP/7K b - - 0 67' },
  { depth: 2, fen: 'r4rk1/p4ppp/1q2p3/2n1P3/2p5/3bRNP1/1P3PBP/R2Q2K1 b - - 0 24' },
  { depth: 2, fen: 'r1bq1rk1/pp3ppp/2nbpn2/3p4/3P4/1PN1PN2/1BP1BPPP/R2Q1RK1 b - - 2 10' },
  { depth: 2, fen: '1r4k1/1P3p2/6pp/2Pp4/4P3/PQ1K1R2/6P1/4q3 w - - 0 51' },
  { depth: 2, fen: '8/8/R7/4n3/4k3/6P1/6K1/8 w - - 68 164' },
  { depth: 2, fen: '2r3k1/1b4bp/1p2p1p1/3pNp2/3P1P1q/PB1Q3P/1P4P1/4R1K1 w - - 2 36' },
  { depth: 2, fen: '4rrk1/1b4bp/p1p1p1p1/3pN3/1P3q2/PQN3P1/2P1RP1P/3R2K1 b - - 0 24' },
  { depth: 2, fen: 'rnbq1rk1/ppp1bppp/4p3/3pP1n1/2PP3P/5PP1/PP4B1/RNBQK1NR b KQ - 0 8' },
  { depth: 2, fen: '3r1r1k/p1p3pp/2p5/8/4K3/2N3Pb/PPP5/R1B4R b - - 0 20' },
  { depth: 2, fen: 'r4k1r/ppq2ppp/4bB2/8/2p5/4P3/P3BPPP/1R1Q1RK1 b - - 0 17' },
  { depth: 2, fen: 'r4rk1/1b1nq1pp/p7/3pNp2/1p3Q2/3B3P/PPP1N1R1/R2K4 w - - 2 21' },
  { depth: 2, fen: '8/5p2/8/p6k/8/3N4/5PPK/8 w - - 0 49' },
  { depth: 2, fen: '2r1rbk1/4pp1p/1Q1P1np1/2B1Nq2/P4P2/1B3P2/1PP3bP/1K1RR3 b - - 0 29' },
  { depth: 2, fen: '6k1/p4ppp/Bpp5/4P3/P7/4QKPb/2P3N1/3r3q w - - 5 36' },
  { depth: 2, fen: '3br1k1/pp1r1ppp/3pbn2/P2Np3/1PPpP3/3P1NP1/5PBP/3RR1K1 w - - 1 21' },
  { depth: 2, fen: '8/1p6/p3n3/4k3/8/6PR/1rr5/3R2K1 w - - 8 54' },
  { depth: 2, fen: '1r4k1/p4p1p/5p2/8/4P3/4K3/PPP3P1/4R3 w - - 0 34' },
  { depth: 2, fen: '6k1/6p1/7p/7R/7P/5n2/P3K1b1/8 b - - 2 48' },
  { depth: 2, fen: '2rr2k1/pp5p/3p4/4p3/2b1p3/P4QP1/1P4P1/3R2K1 w - - 0 28' },
  { depth: 2, fen: 'q1r4k/1bR5/rp4pB/3p4/3P2nQ/8/PP3PPP/R5K1 w - - 1 29' },
  { depth: 2, fen: 'rnbqkbnr/pppppp1p/6p1/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2' },
  { depth: 2, fen: 'rnbqk1nr/1p3ppp/p3p3/2bp4/4P3/5N2/PPPN1PPP/R1BQKB1R w KQkq - 0 6' },
  { depth: 2, fen: 'r2q1rk1/1p1b1p1p/p5p1/3QP3/8/5N2/PP3PPP/2KR3R b - - 0 20' },
  { depth: 2, fen: 'r3r2k/pbp1q2p/1p6/4n3/2NQ4/2P2pB1/P1P2P1P/2R2RK1 b - - 6 26' },
  { depth: 2, fen: '8/1p2k3/4rp2/p2R3Q/2q2B2/6P1/5P1P/6K1 b - - 14 73' },

  // 33..42: 10 FIDE special-rule edge cases (EP pin, EP check-evasion, castling, double-check, promotions)
  { depth: 2, fen: '8/8/3p4/KPp4r/1R3p1k/8/4P1P1/8 w - c6 0 2' }, // horizontal EP pin
  { depth: 2, fen: '3k4/8/8/2Pp4/4K3/8/8/8 w - d6 0 1' }, // EP check evasion
  { depth: 2, fen: '1r2k3/8/8/8/8/8/8/R3K2R w KQ - 0 1' }, // queenside castle with b1 attacked
  { depth: 2, fen: '4kr2/8/8/8/8/8/8/R3K2R w KQ - 0 1' }, // f1 transit square attacked
  { depth: 2, fen: '4r1k1/8/8/8/8/8/8/R3K2R w KQ - 0 1' }, // castling forbidden in check
  { depth: 2, fen: '4r1k1/8/8/8/Q7/8/2n5/3RK3 w - - 0 1' }, // double check (king-only evasion)
  { depth: 2, fen: '1n1r1b1r/P1P1P1P1/4K3/8/8/4k3/p1p1p1p1/1N1R1B1R w - - 0 1' }, // multi-promotion captures
  { depth: 2, fen: 'r2q1rk1/1p2bppp/p2pbn2/4p3/4P3/1NN1BP2/PPP3PP/R2Q1RK1 w - - 1 11' }, // Sicilian Najdorf
  { depth: 2, fen: 'r1bq1rk1/pp2bppp/2n1pn2/2pp4/2PP4/2N1PN2/PP2BPPP/R1BQ1RK1 w - - 4 8' }, // QGD
  { depth: 2, fen: '8/1P3k2/8/4K3/8/8/5p2/8 w - - 0 40' }, // pawn promotion race
];

const fenBufs = ENTRIES.map((e) => ({ depth: e.depth, buf: Buffer.from(e.fen, 'utf8') }));
let totalBytes = 4 + 4;
for (const e of fenBufs) {
  totalBytes += 1 + 2 + e.buf.length;
}

const out = Buffer.allocUnsafe(totalBytes);
let off = 0;
out.write('CHES', off, 'ascii');
off += 4;
out.writeUInt32LE(fenBufs.length, off);
off += 4;

for (const e of fenBufs) {
  out.writeUInt8(e.depth, off);
  off += 1;
  out.writeUInt16LE(e.buf.length, off);
  off += 2;
  e.buf.copy(out, off);
  off += e.buf.length;
}

writeFileSync(OUT_PATH, out);
const sha = createHash('sha256').update(out).digest('hex');
console.log(
  `99-chess-pgn-fen fixture.bin: ${out.length} bytes (${fenBufs.length} FEN positions), sha256=${sha}`
);
