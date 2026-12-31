use makefile_lossless::Makefile;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

const TAG_VAR: u64 = 0x11;
const TAG_RULE: u64 = 0x22;
const TAG_TARGET: u64 = 0x31;
const TAG_PREREQ: u64 = 0x32;
const TAG_ORDER_ONLY: u64 = 0x33;
const TAG_RECIPE: u64 = 0x34;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, b: &[u8]) -> u64 {
    for &byte in b {
        h = (h ^ (byte as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }
    let text = match core::str::from_utf8(data) {
        Ok(s) => s,
        Err(_) => return REJECTED,
    };

    let mf: Makefile = match text.parse() {
        Ok(m) => m,
        Err(_) => return REJECTED,
    };

    let mut h_vars: u64 = FNV_OFFSET;
    let mut var_count: u64 = 0;
    for var in mf.variable_definitions() {
        let name = var.name().unwrap_or_default();
        let op = var.assignment_operator().unwrap_or_default();
        let raw_val = var.raw_value().unwrap_or_default();
        let nb = name.as_bytes();
        let ob = op.as_bytes();
        let vb = raw_val.as_bytes();
        h_vars = mix(h_vars, TAG_VAR);
        h_vars = mix(h_vars, nb.len() as u64);
        h_vars = fold_bytes(h_vars, nb);
        h_vars = mix(h_vars, ob.len() as u64);
        h_vars = fold_bytes(h_vars, ob);
        h_vars = mix(h_vars, vb.len() as u64);
        h_vars = fold_bytes(h_vars, vb);
        var_count += 1;
    }

    let mut h_rules: u64 = FNV_OFFSET;
    let mut rule_count: u64 = 0;
    let mut total_targets: u64 = 0;
    let mut total_prereqs: u64 = 0;
    let mut total_order_only: u64 = 0;
    let mut total_recipes: u64 = 0;

    for rule in mf.rules() {
        h_rules = mix(h_rules, TAG_RULE);

        let mut tc: u64 = 0;
        for t in rule.targets() {
            let tb = t.as_bytes();
            h_rules = mix(h_rules, TAG_TARGET);
            h_rules = mix(h_rules, tb.len() as u64);
            h_rules = fold_bytes(h_rules, tb);
            tc += 1;
        }
        h_rules = mix(h_rules, tc);
        total_targets += tc;

        let mut pc: u64 = 0;
        for p in rule.prerequisites() {
            let pb = p.as_bytes();
            h_rules = mix(h_rules, TAG_PREREQ);
            h_rules = mix(h_rules, pb.len() as u64);
            h_rules = fold_bytes(h_rules, pb);
            pc += 1;
        }
        h_rules = mix(h_rules, pc);
        total_prereqs += pc;

        let mut oc: u64 = 0;
        for o in rule.order_only_prerequisites() {
            let ob = o.as_bytes();
            h_rules = mix(h_rules, TAG_ORDER_ONLY);
            h_rules = mix(h_rules, ob.len() as u64);
            h_rules = fold_bytes(h_rules, ob);
            oc += 1;
        }
        h_rules = mix(h_rules, oc);
        total_order_only += oc;

        let mut rc: u64 = 0;
        for rec in rule.recipes() {
            let rb = rec.as_bytes();
            h_rules = mix(h_rules, TAG_RECIPE);
            h_rules = mix(h_rules, rb.len() as u64);
            h_rules = fold_bytes(h_rules, rb);
            rc += 1;
        }
        h_rules = mix(h_rules, rc);
        total_recipes += rc;

        rule_count += 1;
    }

    if var_count == 0 && rule_count == 0 {
        return REJECTED;
    }

    let mut h = mix(FNV_OFFSET, h_vars);
    h = mix(h, var_count);
    h = mix(h, h_rules);
    h = mix(h, rule_count);
    h = mix(h, total_targets);
    h = mix(h, total_prereqs);
    h = mix(h, total_order_only);
    h = mix(h, total_recipes);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    for i in 0..iters {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ (seed as u64) ^ (i as u64));
    }
    h
}
