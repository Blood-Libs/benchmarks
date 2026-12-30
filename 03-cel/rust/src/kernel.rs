use std::collections::HashMap;
use std::sync::Arc;

use cel::{Context, Env, Program, Value};

const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
pub const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_bytes(mut h: u64, bytes: &[u8]) -> u64 {
    for &b in bytes {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

fn build_context(env: Arc<Env>, line: &str) -> Option<Context<'static, 'static>> {
    let mut it = line.split('\t');
    let role = it.next()?;
    let region = it.next()?;
    let tier = it.next()?;
    let active_s = it.next()?;
    let path = it.next()?;
    let method = it.next()?;
    let status_s = it.next()?;
    let latency_s = it.next()?;
    let quota_s = it.next()?;
    let scores_csv = it.next()?;
    let tags_csv = it.next()?;
    if it.next().is_some() {
        return None;
    }

    let active = active_s == "1";
    let status: i64 = status_s.parse().ok()?;
    let latency: i64 = latency_s.parse().ok()?;
    let quota: i64 = quota_s.parse().ok()?;

    let mut user: HashMap<&str, Value> = HashMap::with_capacity(4);
    user.insert("role", Value::from(role));
    user.insert("region", Value::from(region));
    user.insert("tier", Value::from(tier));
    user.insert("active", Value::Bool(active));

    let mut req: HashMap<&str, Value> = HashMap::with_capacity(5);
    req.insert("path", Value::from(path));
    req.insert("method", Value::from(method));
    req.insert("status", Value::Int(status));
    req.insert("latency", Value::Int(latency));
    req.insert("quota", Value::Int(quota));

    let mut limits: HashMap<&str, Value> = HashMap::with_capacity(3);
    limits.insert("max_latency", Value::Int(250));
    limits.insert("max_quota", Value::Int(1000));
    limits.insert("min_score", Value::Int(20));

    let mut scores: Vec<Value> = Vec::with_capacity(8);
    for sp in scores_csv.split(',') {
        let sv: i64 = sp.parse().ok()?;
        scores.push(Value::Int(sv));
    }

    let mut tags: Vec<Value> = Vec::with_capacity(6);
    for tp in tags_csv.split(',') {
        tags.push(Value::from(tp));
    }

    let mut ctx = Context::with_env(env);
    ctx.add_variable_from_value("user", user);
    ctx.add_variable_from_value("req", req);
    ctx.add_variable_from_value("limits", limits);
    ctx.add_variable_from_value("scores", scores);
    ctx.add_variable_from_value("tags", tags);
    Some(ctx)
}

pub fn one_call(data: &[u8]) -> u64 {
    let Some(sep) = data.iter().position(|&b| b == 0) else {
        return REJECTED;
    };
    if sep == 0 || sep + 1 >= data.len() {
        return REJECTED;
    }
    let Ok(exprs_src) = std::str::from_utf8(&data[..sep]) else {
        return REJECTED;
    };
    let Ok(ctxs_src) = std::str::from_utf8(&data[sep + 1..]) else {
        return REJECTED;
    };

    let env = Arc::new(Env::stdlib());
    let mut programs: Vec<Program> = Vec::with_capacity(16);
    for line in exprs_src.split('\n') {
        if line.is_empty() {
            continue;
        }
        let Ok(prog) = env.compile(line) else {
            return REJECTED;
        };
        programs.push(prog);
    }
    if programs.is_empty() {
        return REJECTED;
    }

    let mut h: u64 = FNV_OFFSET;
    let mut ctx_idx: u64 = 0;

    for line in ctxs_src.split('\n') {
        if line.is_empty() {
            continue;
        }
        let Some(ctx) = build_context(Arc::clone(&env), line) else {
            return REJECTED;
        };
        for (p_idx, prog) in programs.iter().enumerate() {
            let Ok(val) = prog.execute(&ctx) else {
                return REJECTED;
            };
            h = mix(h, ctx_idx);
            h = mix(h, p_idx as u64);
            match val {
                Value::Bool(b) => {
                    h = mix(h, 1);
                    h = mix(h, if b { 1 } else { 0 });
                }
                Value::Int(v) => {
                    h = mix(h, 2);
                    h = mix(h, v as u64);
                }
                Value::String(s) => {
                    let sb = s.as_bytes();
                    h = mix(h, 3);
                    h = fold_bytes(h, sb);
                    h = mix(h, sb.len() as u64);
                }
                _ => return REJECTED,
            }
        }
        ctx_idx += 1;
    }
    if ctx_idx == 0 {
        return REJECTED;
    }
    h = mix(h, programs.len() as u64);
    h = mix(h, ctx_idx);
    if h == REJECTED { h ^ 1 } else { h }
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
