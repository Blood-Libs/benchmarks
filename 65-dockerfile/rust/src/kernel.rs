use dockerfile_parser::{Dockerfile, Instruction, ShellOrExecExpr, StageParent};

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

#[inline]
fn fold_trimmed_str(h: u64, s: &str) -> u64 {
    let b = s.as_bytes();
    let mut lo = 0usize;
    let mut hi = b.len();
    while lo < hi && matches!(b[lo], b' ' | b'\t' | b'\r' | b'\n') {
        lo += 1;
    }
    while hi > lo && matches!(b[hi - 1], b' ' | b'\t' | b'\r' | b'\n') {
        hi -= 1;
    }
    let slice = &b[lo..hi];
    fold_bytes(mix(h, slice.len() as u64), slice)
}

#[inline]
fn fold_opt_str(h: u64, opt: Option<&str>) -> u64 {
    match opt {
        Some(s) => fold_str(mix(h, 1), s),
        None => mix(h, 0),
    }
}

#[inline]
fn fold_cmd(mut h: u64, expr: &ShellOrExecExpr) -> u64 {
    match expr {
        ShellOrExecExpr::Exec(arr) => {
            h = mix(mix(h, 1), arr.elements.len() as u64);
            for el in &arr.elements {
                h = fold_str(h, &el.content);
            }
            h
        }
        ShellOrExecExpr::Shell(bs) => {
            let rendered = bs.to_string();
            fold_trimmed_str(mix(h, 0), &rendered)
        }
    }
}

#[inline]
fn fold_stage_parent(h: u64, p: &StageParent<'_>) -> u64 {
    match p {
        StageParent::Scratch => mix(h, 0),
        StageParent::Stage(idx) => mix(mix(h, 1), *idx as u64),
        StageParent::Image(img) => fold_str(mix(h, 2), &img.image),
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut counts: [u64; 16] = [0; 16];
    let mut doc_count: u64 = 0;
    let mut total_ins: u64 = 0;
    let mut total_stages: u64 = 0;

    for chunk in data.split(|&b| b == 0) {
        if chunk.is_empty() {
            return REJECTED;
        }
        let src = match core::str::from_utf8(chunk) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let df = match Dockerfile::parse(src) {
            Ok(d) => d,
            Err(_) => return REJECTED,
        };

        doc_count += 1;
        let n_ins = df.instructions.len() as u64;
        h = mix(h, df.global_args.len() as u64);
        h = mix(h, n_ins);
        total_ins += n_ins;

        for ins in &df.instructions {
            match ins {
                Instruction::From(f) => {
                    counts[0] += 1;
                    h = mix(h, 0);
                    h = fold_str(h, &f.image.content);
                    h = fold_opt_str(h, f.image_parsed.registry.as_deref());
                    h = fold_str(h, &f.image_parsed.image);
                    h = fold_opt_str(h, f.image_parsed.tag.as_deref());
                    h = fold_opt_str(h, f.image_parsed.hash.as_deref());
                    h = fold_opt_str(h, f.alias.as_ref().map(|a| a.content.as_str()));
                    h = mix(h, f.flags.len() as u64);
                    for fl in &f.flags {
                        h = fold_str(h, &fl.name.content);
                        h = fold_str(h, &fl.value.content);
                    }
                }
                Instruction::Arg(a) => {
                    counts[1] += 1;
                    h = mix(h, 1);
                    h = fold_str(h, &a.name.content);
                    h = fold_opt_str(h, a.value.as_ref().map(|v| v.content.as_str()));
                }
                Instruction::Env(e) => {
                    counts[2] += 1;
                    h = mix(h, 2);
                    h = mix(h, e.vars.len() as u64);
                    for v in &e.vars {
                        h = fold_str(h, &v.key.content);
                        let rendered = v.value.to_string();
                        h = fold_trimmed_str(h, &rendered);
                    }
                }
                Instruction::Label(l) => {
                    counts[3] += 1;
                    h = mix(h, 3);
                    h = mix(h, l.labels.len() as u64);
                    for lb in &l.labels {
                        h = fold_str(h, &lb.name.content);
                        h = fold_str(h, &lb.value.content);
                    }
                }
                Instruction::Run(r) => {
                    counts[4] += 1;
                    h = mix(h, 4);
                    h = fold_cmd(h, &r.expr);
                }
                Instruction::Copy(c) => {
                    counts[5] += 1;
                    h = mix(h, 5);
                    h = mix(h, c.flags.len() as u64);
                    for fl in &c.flags {
                        h = fold_str(h, &fl.name.content);
                        h = fold_str(h, &fl.value.content);
                    }
                    h = mix(h, c.sources.len() as u64);
                    for s in &c.sources {
                        h = fold_str(h, &s.content);
                    }
                    h = fold_str(h, &c.destination.content);
                }
                Instruction::Cmd(c) => {
                    counts[6] += 1;
                    h = mix(h, 6);
                    h = fold_cmd(h, &c.expr);
                }
                Instruction::Entrypoint(ep) => {
                    counts[7] += 1;
                    h = mix(h, 7);
                    h = fold_cmd(h, &ep.expr);
                }
                Instruction::Misc(m) => {
                    let code: usize = if m.instruction.content.eq_ignore_ascii_case("WORKDIR") {
                        8
                    } else if m.instruction.content.eq_ignore_ascii_case("EXPOSE") {
                        9
                    } else if m.instruction.content.eq_ignore_ascii_case("USER") {
                        10
                    } else if m.instruction.content.eq_ignore_ascii_case("ADD") {
                        11
                    } else if m.instruction.content.eq_ignore_ascii_case("VOLUME") {
                        12
                    } else if m.instruction.content.eq_ignore_ascii_case("STOPSIGNAL") {
                        13
                    } else if m.instruction.content.eq_ignore_ascii_case("HEALTHCHECK") {
                        14
                    } else if m.instruction.content.eq_ignore_ascii_case("SHELL") {
                        15
                    } else {
                        return REJECTED;
                    };
                    counts[code] += 1;
                    h = mix(h, code as u64);
                }
            }
        }

        let stages = df.stages();
        let n_st = stages.stages.len() as u64;
        h = mix(h, n_st);
        total_stages += n_st;
        for st in &stages.stages {
            h = mix(h, st.index as u64);
            h = fold_opt_str(h, st.name.as_deref());
            h = mix(h, st.instructions.len() as u64);
            h = fold_stage_parent(h, &st.parent);
            h = fold_stage_parent(h, &st.root);
        }
    }

    h = mix(h, doc_count);
    h = mix(h, total_ins);
    h = mix(h, total_stages);
    for c in counts {
        h = mix(h, c);
    }
    h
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
