use std::collections::BTreeMap;
use serde_sarif::sarif::{ResultKind, ResultLevel, Sarif};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

const TAG_LOG: u64 = 0x01;
const TAG_RUN: u64 = 0x02;
const TAG_RULE: u64 = 0x03;
const TAG_RESULT: u64 = 0x04;
const TAG_LOC: u64 = 0x05;
const TAG_FP: u64 = 0x06;
const TAG_FIX: u64 = 0x07;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn hash_str(s: &str) -> u64 {
    let b = s.as_bytes();
    let mut h = FNV_OFFSET;
    for &byte in b {
        h = (h ^ (byte as u64)).wrapping_mul(FNV_PRIME);
    }
    mix(h, b.len() as u64)
}

#[inline(always)]
fn fold_opt_str(h: u64, opt: Option<&str>) -> u64 {
    match opt {
        Some(s) => mix(mix(h, 1), hash_str(s)),
        None => mix(h, 0),
    }
}

#[inline(always)]
fn fold_opt_i64(h: u64, opt: Option<i64>) -> u64 {
    match opt {
        Some(v) => mix(mix(h, 1), v as u64),
        None => mix(h, 0),
    }
}

#[inline(always)]
fn level_code(lv: Option<ResultLevel>) -> u64 {
    match lv {
        None => 0,
        Some(ResultLevel::None) => 1,
        Some(ResultLevel::Note) => 2,
        Some(ResultLevel::Warning) => 3,
        Some(ResultLevel::Error) => 4,
    }
}

#[inline(always)]
fn kind_code(k: Option<&ResultKind>) -> u64 {
    match k {
        None => 0,
        Some(ResultKind::NotApplicable) => 1,
        Some(ResultKind::Pass) => 2,
        Some(ResultKind::Fail) => 3,
        Some(ResultKind::Review) => 4,
        Some(ResultKind::Open) => 5,
        Some(ResultKind::Informational) => 6,
    }
}

#[inline(always)]
fn fold_fp_map(h0: u64, opt: Option<&BTreeMap<String, String>>) -> u64 {
    let mut cnt: u64 = 0;
    let mut sum: u64 = 0;
    let mut xor: u64 = 0;
    if let Some(m) = opt {
        for (k, v) in m {
            let mut eh = mix(mix(mix(FNV_OFFSET, TAG_FP), hash_str(k)), hash_str(v));
            eh = mix(eh, eh >> 32);
            sum = sum.wrapping_add(eh);
            xor ^= eh;
            cnt += 1;
        }
    }
    mix(mix(mix(h0, cnt), sum), xor)
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    if data.is_empty() {
        return None;
    }
    let sarif: Sarif = serde_json::from_slice(data).ok()?;
    let version = sarif.version.as_str()?;
    if version != "2.1.0" || sarif.runs.is_empty() {
        return None;
    }

    let mut runs_hash: u64 = FNV_OFFSET;
    let mut total_results: u64 = 0;

    for run in &sarif.runs {
        let drv = &run.tool.driver;
        let rules = drv.rules.as_deref().unwrap_or(&[]);
        let mut rules_hash: u64 = FNV_OFFSET;
        for rule in rules {
            let mut hr = mix(FNV_OFFSET, TAG_RULE);
            hr = mix(hr, hash_str(&rule.id));
            hr = fold_opt_str(hr, rule.name.as_deref());
            hr = fold_opt_str(
                hr,
                rule.short_description.as_ref().map(|d| d.text.as_str()),
            );
            hr = fold_opt_str(hr, rule.help_uri.as_deref());
            let tags = rule
                .properties
                .as_ref()
                .and_then(|p| p.tags.as_deref())
                .unwrap_or(&[]);
            let mut tags_hash: u64 = FNV_OFFSET;
            for tag in tags {
                tags_hash = mix(tags_hash, hash_str(tag));
            }
            hr = mix(mix(hr, tags.len() as u64), tags_hash);
            rules_hash = mix(rules_hash, hr);
        }

        let results = run.results.as_deref().unwrap_or(&[]);
        let mut results_hash: u64 = FNV_OFFSET;
        for res in results {
            let locs = res.locations.as_deref().unwrap_or(&[]);
            let mut locs_hash: u64 = FNV_OFFSET;
            for loc in locs {
                let pl = loc.physical_location.as_ref();
                let uri = pl
                    .and_then(|p| p.artifact_location.as_ref())
                    .and_then(|a| a.uri.as_deref());
                let reg = pl.and_then(|p| p.region.as_ref());
                let snip = reg
                    .and_then(|r| r.snippet.as_ref())
                    .and_then(|s| s.text.as_deref());
                let mut hl = mix(FNV_OFFSET, TAG_LOC);
                hl = fold_opt_str(hl, uri);
                hl = fold_opt_i64(hl, reg.and_then(|r| r.start_line));
                hl = fold_opt_i64(hl, reg.and_then(|r| r.start_column));
                hl = fold_opt_i64(hl, reg.and_then(|r| r.end_line));
                hl = fold_opt_i64(hl, reg.and_then(|r| r.end_column));
                hl = fold_opt_str(hl, snip);
                locs_hash = mix(locs_hash, hl);
            }

            let fixes = res.fixes.as_deref().unwrap_or(&[]);
            let mut fixes_hash: u64 = FNV_OFFSET;
            for fx in fixes {
                let mut ch_hash: u64 = FNV_OFFSET;
                for ac in &fx.artifact_changes {
                    let mut rep_hash: u64 = FNV_OFFSET;
                    for rep in &ac.replacements {
                        let dr = &rep.deleted_region;
                        let ins = rep
                            .inserted_content
                            .as_ref()
                            .and_then(|ic| ic.text.as_deref());
                        let mut hrep = fold_opt_i64(FNV_OFFSET, dr.start_line);
                        hrep = fold_opt_i64(hrep, dr.start_column);
                        hrep = fold_opt_i64(hrep, dr.end_line);
                        hrep = fold_opt_i64(hrep, dr.end_column);
                        hrep = fold_opt_str(hrep, ins);
                        rep_hash = mix(rep_hash, hrep);
                    }
                    let mut hac = fold_opt_str(FNV_OFFSET, ac.artifact_location.uri.as_deref());
                    hac = mix(mix(hac, ac.replacements.len() as u64), rep_hash);
                    ch_hash = mix(ch_hash, hac);
                }
                let mut hf = mix(FNV_OFFSET, TAG_FIX);
                hf = fold_opt_str(
                    hf,
                    fx.description.as_ref().and_then(|m| m.text.as_deref()),
                );
                hf = mix(mix(hf, fx.artifact_changes.len() as u64), ch_hash);
                fixes_hash = mix(fixes_hash, hf);
            }

            let mut hres = mix(FNV_OFFSET, TAG_RESULT);
            hres = fold_opt_str(hres, res.rule_id.as_deref());
            hres = fold_opt_i64(hres, res.rule_index);
            hres = mix(hres, level_code(res.level));
            hres = mix(hres, kind_code(res.kind.as_ref()));
            hres = fold_opt_str(hres, res.message.text.as_deref());
            hres = mix(mix(hres, locs.len() as u64), locs_hash);
            hres = mix(mix(hres, fixes.len() as u64), fixes_hash);
            hres = fold_fp_map(hres, res.partial_fingerprints.as_ref());
            hres = fold_fp_map(hres, res.fingerprints.as_ref());
            results_hash = mix(results_hash, hres);
            total_results += 1;
        }

        let mut hrun = mix(FNV_OFFSET, TAG_RUN);
        hrun = mix(hrun, hash_str(&drv.name));
        hrun = fold_opt_str(hrun, drv.version.as_deref());
        hrun = mix(mix(hrun, rules.len() as u64), rules_hash);
        hrun = mix(mix(hrun, results.len() as u64), results_hash);
        runs_hash = mix(runs_hash, hrun);
    }

    if total_results == 0 {
        return None;
    }

    let mut h = mix(FNV_OFFSET, TAG_LOG);
    h = mix(h, hash_str(version));
    h = mix(mix(h, sarif.runs.len() as u64), runs_hash);
    Some(if h == REJECTED { h ^ 1 } else { h })
}

pub fn one_call(data: &[u8]) -> u64 {
    one_call_inner(data).unwrap_or(REJECTED)
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let s = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s ^ i);
    }
    h
}
