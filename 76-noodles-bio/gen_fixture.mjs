#!/usr/bin/env node
// Deterministic bioinformatics multi-format fixture generator for 76-noodles-bio.
// Produces a 4-section binary container with magic header "NBIO":
//   [magic: "NBIO" (4B)][fasta_len: u32 LE][fastq_len: u32 LE][vcf_len: u32 LE][sam_len: u32 LE]
//   [fasta_utf8][fastq_utf8][vcf_utf8][sam_utf8]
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

const rng = mulberry32(0x76b10f01);
const randInt = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
const pick = (arr) => arr[Math.floor(rng() * arr.length)];

const BASES = ['A', 'C', 'G', 'T'];
const IUPAC_EXTRA = ['A', 'C', 'G', 'T', 'A', 'C', 'G', 'T', 'N'];

function randSeq(len, alphabet = BASES) {
  let s = '';
  for (let i = 0; i < len; i++) s += alphabet[Math.floor(rng() * alphabet.length)];
  return s;
}

function randQual(len) {
  let s = '';
  for (let i = 0; i < len; i++) {
    // Phred33 Q12..Q41 (ASCII 45..74)
    const q = randInt(12, 41);
    s += String.fromCharCode(33 + q);
  }
  return s;
}

// 1. FASTA section: 40 multi-line sequences (60-char wrap, ~56 KB)
function buildFasta() {
  const lines = [];
  const count = 40;
  for (let i = 0; i < count; i++) {
    const len = randInt(900, 1800);
    const seq = randSeq(len, IUPAC_EXTRA);
    const chr = `chr${(i % 4) + 1}`;
    lines.push(`>contig_${String(i).padStart(3, '0')} ${chr} length=${len}`);
    for (let off = 0; off < seq.length; off += 60) {
      lines.push(seq.slice(off, off + 60));
    }
  }
  return lines.join('\n') + '\n';
}

// 2. FASTQ section: 200 4-line Phred33 reads (100..140 bp, ~56 KB)
function buildFastq() {
  const lines = [];
  const count = 200;
  for (let i = 0; i < count; i++) {
    const len = randInt(100, 140);
    const seq = randSeq(len, IUPAC_EXTRA);
    const qual = randQual(len);
    const lane = (i % 4) + 1;
    const tile = 1101 + (i % 20);
    lines.push(`@read_${String(i).padStart(4, '0')} lane=${lane} tile=${tile}`);
    lines.push(seq);
    lines.push('+');
    lines.push(qual);
  }
  return lines.join('\n') + '\n';
}

// 3. VCF 4.3 section: header + 420 variants (~44 KB)
function buildVcf() {
  const lines = [
    '##fileformat=VCFv4.3',
    '##source=noodles_bio_bench_v1',
    '##contig=<ID=chr1,length=248956422>',
    '##contig=<ID=chr2,length=242193529>',
    '##contig=<ID=chr3,length=198295559>',
    '##contig=<ID=chr4,length=190214555>',
    '##FILTER=<ID=PASS,Description="All filters passed">',
    '##FILTER=<ID=LowQual,Description="Low variant quality">',
    '##FILTER=<ID=q10,Description="Quality below 10">',
    '##INFO=<ID=DP,Number=1,Type=Integer,Description="Total Depth">',
    '##INFO=<ID=AF,Number=A,Type=Float,Description="Allele Frequency">',
    '##INFO=<ID=DB,Number=0,Type=Flag,Description="dbSNP membership">',
    '##FORMAT=<ID=GT,Number=1,Type=String,Description="Genotype">',
    '##FORMAT=<ID=DP,Number=1,Type=Integer,Description="Read Depth">',
    '##FORMAT=<ID=GQ,Number=1,Type=Integer,Description="Genotype Quality">',
    '#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\tFORMAT\tSAMPLE1\tSAMPLE2',
  ];

  const chroms = ['chr1', 'chr2', 'chr3', 'chr4'];
  const gts = ['0/0', '0/1', '1/1', '0|1', '1|0', '1|1'];
  const filters = ['PASS', 'PASS', 'PASS', 'LowQual', 'q10'];

  let curPos = [10000, 12000, 15000, 18000];
  const count = 420;
  for (let i = 0; i < count; i++) {
    const ci = i % 4;
    const chrom = chroms[ci];
    curPos[ci] += randInt(25, 450);
    const pos = curPos[ci];
    const id = i % 3 === 0 ? `rs${100000 + i * 17}` : '.';

    let ref;
    let alts;
    const vtype = i % 10;
    if (vtype < 6) {
      // SNV
      ref = pick(BASES);
      const others = BASES.filter((b) => b !== ref);
      alts = [pick(others)];
    } else if (vtype < 8) {
      // Multi-allelic SNV
      ref = pick(BASES);
      const others = BASES.filter((b) => b !== ref);
      alts = [others[0], others[1]];
    } else if (vtype === 8) {
      // Insertion
      ref = pick(BASES);
      alts = [ref + randSeq(randInt(2, 5))];
    } else {
      // Deletion
      const anchor = pick(BASES);
      ref = anchor + randSeq(randInt(2, 4));
      alts = [anchor];
    }

    const qual = `${randInt(15, 99)}.${randInt(0, 9)}`;
    const flt = pick(filters);
    const dp = randInt(12, 180);
    const afs = alts.map(() => `0.${String(randInt(1, 49)).padStart(2, '0')}`).join(',');
    const infoParts = [`DP=${dp}`, `AF=${afs}`];
    if (i % 2 === 0) infoParts.push('DB');
    const info = infoParts.join(';');

    const s1 = `${pick(gts)}:${randInt(6, 90)}:${randInt(20, 99)}`;
    const s2 = `${pick(gts)}:${randInt(6, 90)}:${randInt(20, 99)}`;
    lines.push(`${chrom}\t${pos}\t${id}\t${ref}\t${alts.join(',')}\t${qual}\t${flt}\t${info}\tGT:DP:GQ\t${s1}\t${s2}`);
  }
  return lines.join('\n') + '\n';
}

// 4. SAM 1.6 section: header + 260 alignments with rich CIGAR (~58 KB)
function buildSam() {
  const lines = [
    '@HD\tVN:1.6\tSO:coordinate',
    '@SQ\tSN:chr1\tLN:248956422',
    '@SQ\tSN:chr2\tLN:242193529',
    '@SQ\tSN:chr3\tLN:198295559',
    '@SQ\tSN:chr4\tLN:190214555',
    '@RG\tID:rg1\tSM:SAMPLE1\tPL:ILLUMINA',
    '@PG\tID:bwa\tPN:bwa\tVN:0.7.17',
  ];

  const chroms = ['chr1', 'chr2', 'chr3', 'chr4'];
  // Pre-validated CIGAR patterns: [cigarStr, queryLen]
  const cigarPatterns = [
    ['75M', 75],
    ['10S50M2I20M8S', 90],
    ['35M3D40M', 75],
    ['5S25M1I30M2D19M', 80],
    ['20=1X40=2I17=', 80],
    ['12H8S45M1D25M2S', 80],
    ['30M100N45M', 75],
    ['40M2I18M4D20M5S', 85],
  ];
  const mappedFlags = [99, 147, 83, 163, 0, 16];

  let curPos = [20000, 22000, 25000, 28000];
  const count = 260;
  for (let i = 0; i < count; i++) {
    const qname = `aln_${String(i).padStart(4, '0')}`;
    if (i % 13 === 0) {
      // Unmapped read
      const seqLen = 75;
      const seq = randSeq(seqLen);
      const qual = randQual(seqLen);
      lines.push(`${qname}\t4\t*\t0\t0\t*\t*\t0\t0\t${seq}\t${qual}\tRG:Z:rg1`);
      continue;
    }

    const ci = i % 4;
    const rname = chroms[ci];
    curPos[ci] += randInt(15, 220);
    const pos = curPos[ci];
    const flag = pick(mappedFlags);
    const mapq = i % 19 === 0 ? 255 : randInt(20, 60);
    const [cigar, qlen] = pick(cigarPatterns);
    const isPaired = (flag & 1) !== 0;
    const rnext = isPaired ? '=' : '*';
    const pnext = isPaired ? pos + 180 : 0;
    const tlen = isPaired ? ((flag & 16) !== 0 ? -255 : 255) : 0;
    const seq = randSeq(qlen);
    const qual = randQual(qlen);
    const nm = randInt(0, 4);
    const score = qlen * 2 - nm * 4;
    lines.push(
      `${qname}\t${flag}\t${rname}\t${pos}\t${mapq}\t${cigar}\t${rnext}\t${pnext}\t${tlen}\t${seq}\t${qual}\tNM:i:${nm}\tAS:i:${score}\tRG:Z:rg1`,
    );
  }
  return lines.join('\n') + '\n';
}

const fastaBuf = Buffer.from(buildFasta(), 'utf8');
const fastqBuf = Buffer.from(buildFastq(), 'utf8');
const vcfBuf = Buffer.from(buildVcf(), 'utf8');
const samBuf = Buffer.from(buildSam(), 'utf8');

const header = Buffer.alloc(20);
header.write('NBIO', 0, 4, 'ascii');
header.writeUInt32LE(fastaBuf.length, 4);
header.writeUInt32LE(fastqBuf.length, 8);
header.writeUInt32LE(vcfBuf.length, 12);
header.writeUInt32LE(samBuf.length, 16);

const out = Buffer.concat([header, fastaBuf, fastqBuf, vcfBuf, samBuf]);
writeFileSync(OUT_PATH, out);
const hash = createHash('sha256').update(out).digest('hex');
console.log(
  `wrote ${OUT_PATH} (${out.length} bytes: fasta=${fastaBuf.length}, fastq=${fastqBuf.length}, vcf=${vcfBuf.length}, sam=${samBuf.length}, sha256=${hash})`,
);
