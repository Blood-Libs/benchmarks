use std::io::Cursor;

use noodles_fasta as fasta;
use noodles_fastq as fastq;
use noodles_sam as sam;
use noodles_vcf as vcf;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_bytes(mut h: u64, bs: &[u8]) -> u64 {
    for &b in bs {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline]
fn fold_len_bytes(h: u64, bs: &[u8]) -> u64 {
    fold_bytes(mix(h, bs.len() as u64), bs)
}

#[inline]
fn fold_str(h: u64, s: &str) -> u64 {
    fold_len_bytes(h, s.as_bytes())
}

#[inline]
fn read_u32_le(data: &[u8], off: usize) -> usize {
    u32::from_le_bytes([data[off], data[off + 1], data[off + 2], data[off + 3]]) as usize
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 20 || &data[0..4] != b"NBIO" {
        return REJECTED;
    }
    let fasta_len = read_u32_le(data, 4);
    let fastq_len = read_u32_le(data, 8);
    let vcf_len = read_u32_le(data, 12);
    let sam_len = read_u32_le(data, 16);
    if fasta_len == 0 || fastq_len == 0 || vcf_len == 0 || sam_len == 0 {
        return REJECTED;
    }
    if 20usize
        .saturating_add(fasta_len)
        .saturating_add(fastq_len)
        .saturating_add(vcf_len)
        .saturating_add(sam_len)
        != n
    {
        return REJECTED;
    }

    let o0 = 20;
    let o1 = o0 + fasta_len;
    let o2 = o1 + fastq_len;
    let o3 = o2 + vcf_len;
    let fasta_raw = &data[o0..o1];
    let fastq_raw = &data[o1..o2];
    let vcf_raw = &data[o2..o3];
    let sam_raw = &data[o3..n];

    let mut h = FNV_OFFSET;

    // 1. FASTA
    let mut fa_reader = fasta::io::Reader::new(Cursor::new(fasta_raw));
    let mut fasta_recs = Vec::new();
    for res in fa_reader.records() {
        match res {
            Ok(rec) => fasta_recs.push(rec),
            Err(_) => return REJECTED,
        }
    }
    h = mix(h, fasta_recs.len() as u64);
    for rec in &fasta_recs {
        h = fold_len_bytes(h, rec.name());
        let seq: &[u8] = rec.sequence().as_ref();
        let mut gc: u64 = 0;
        for &b in seq {
            if b == b'G' || b == b'C' || b == b'g' || b == b'c' {
                gc += 1;
            }
        }
        h = mix(h, seq.len() as u64);
        h = mix(h, gc);
        h = fold_bytes(h, seq);
    }

    // 2. FASTQ
    let mut fq_reader = fastq::io::Reader::new(Cursor::new(fastq_raw));
    let mut fastq_recs = Vec::new();
    for res in fq_reader.records() {
        match res {
            Ok(rec) => fastq_recs.push(rec),
            Err(_) => return REJECTED,
        }
    }
    h = mix(h, fastq_recs.len() as u64);
    for rec in &fastq_recs {
        let name_bytes: &[u8] = rec.name().as_ref();
        h = fold_len_bytes(h, name_bytes);
        let seq = rec.sequence();
        let qual = rec.quality_scores();
        if seq.len() != qual.len() {
            return REJECTED;
        }
        let mut qsum: u64 = 0;
        for &qb in qual {
            if !(33..=126).contains(&qb) {
                return REJECTED;
            }
            qsum += (qb - 33) as u64;
        }
        h = mix(h, seq.len() as u64);
        h = mix(h, qsum);
        h = fold_bytes(h, seq);
    }

    // 3. VCF 4.3 (eager RecordBuf parsing of header + typed INFO/FORMAT/SAMPLES)
    let mut vcf_reader = vcf::io::Reader::new(Cursor::new(vcf_raw));
    let vcf_header = match vcf_reader.read_header() {
        Ok(hdr) => hdr,
        Err(_) => return REJECTED,
    };
    let mut vcf_recs = Vec::new();
    for res in vcf_reader.record_bufs(&vcf_header) {
        match res {
            Ok(rec) => vcf_recs.push(rec),
            Err(_) => return REJECTED,
        }
    }
    h = mix(h, vcf_recs.len() as u64);
    for rec in &vcf_recs {
        h = fold_str(h, rec.reference_sequence_name());
        let pos = rec.variant_start().map(usize::from).unwrap_or(0) as u64;
        h = mix(h, pos);
        h = fold_str(h, rec.reference_bases());
        let alts = rec.alternate_bases().as_ref();
        h = mix(h, alts.len() as u64);
        for alt_opt in alts {
            match alt_opt {
                Some(alt) => h = fold_str(h, alt),
                None => return REJECTED,
            }
        }
        let pass_flag: u64 = if rec.filters().is_pass() { 1 } else { 0 };
        h = mix(h, pass_flag);
        h = mix(h, rec.info().as_ref().len() as u64);
        h = mix(h, rec.samples().values().count() as u64);
    }

    // 4. SAM 1.6 (eager RecordBuf parsing of header + flags/CIGAR/typed data tags)
    let mut sam_reader = sam::io::Reader::new(Cursor::new(sam_raw));
    let sam_header = match sam_reader.read_header() {
        Ok(hdr) => hdr,
        Err(_) => return REJECTED,
    };
    let mut sam_recs = Vec::new();
    for res in sam_reader.record_bufs(&sam_header) {
        match res {
            Ok(rec) => sam_recs.push(rec),
            Err(_) => return REJECTED,
        }
    }
    h = mix(h, sam_recs.len() as u64);
    for rec in &sam_recs {
        let qname_bytes: &[u8] = rec.name().map(|s| s.as_ref()).unwrap_or(b"*");
        h = fold_len_bytes(h, qname_bytes);
        h = mix(h, rec.flags().bits() as u64);
        let pos = rec.alignment_start().map(usize::from).unwrap_or(0) as u64;
        h = mix(h, pos);
        let mapq = rec.mapping_quality().map(|q| q.get() as u64).unwrap_or(255);
        h = mix(h, mapq);
        h = mix(h, rec.cigar().alignment_span() as u64);
        h = mix(h, rec.cigar().read_length() as u64);
        h = mix(h, rec.data().len() as u64);
    }

    let total = (fasta_recs.len() + fastq_recs.len() + vcf_recs.len() + sam_recs.len()) as u64;
    mix(h, total)
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let seed64 = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ seed64 ^ i);
    }
    h
}
