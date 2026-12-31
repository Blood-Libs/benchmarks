use textwrap::wrap_algorithms::Penalties;
use textwrap::{dedent, fill, indent, Options, WordSeparator, WordSplitter, WrapAlgorithm};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_bytes(mut h: u64, b: &[u8]) -> u64 {
    for &byte in b {
        h = (h ^ (byte as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline]
fn fold_str(h: u64, s: &str) -> u64 {
    let b = s.as_bytes();
    fold_bytes(mix(h, b.len() as u64), b)
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let opts_opt = Options::new(72)
        .wrap_algorithm(WrapAlgorithm::OptimalFit(Penalties::new()))
        .word_separator(WordSeparator::AsciiSpace)
        .word_splitter(WordSplitter::HyphenSplitter)
        .initial_indent("> ")
        .subsequent_indent("  ");

    let opts_ff = Options::new(40)
        .wrap_algorithm(WrapAlgorithm::FirstFit)
        .word_separator(WordSeparator::AsciiSpace)
        .word_splitter(WordSplitter::NoHyphenation);

    let mut h = FNV_OFFSET;
    let mut para_count: u64 = 0;

    for raw in data.split(|&b| b == 0) {
        if raw.is_empty() {
            continue;
        }
        let para = match std::str::from_utf8(raw) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };

        // 1. OptimalFit (SMAWK O(n)) + AsciiSpace + HyphenSplitter + hanging indent
        let out_opt = fill(para, &opts_opt);
        h = fold_str(h, &out_opt);

        // 2. FirstFit + AsciiSpace + NoHyphenation
        let out_ff = fill(para, &opts_ff);
        h = fold_str(h, &out_ff);

        // 3. dedent + indent("    ") on the indented paragraph subset (idx % 4 == 3)
        if (para_count & 3) == 3 {
            let ded = dedent(para);
            h = fold_str(h, &ded);
            let ind = indent(&ded, "    ");
            h = fold_str(h, &ind);
        }

        para_count += 1;
    }

    if para_count == 0 {
        return REJECTED;
    }
    mix(h, para_count)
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
