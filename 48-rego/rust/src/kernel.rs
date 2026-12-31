use regorus::Engine;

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

    let mut parts = data.split(|&b| b == 0);
    let raw_policy = match parts.next() {
        Some(p) if !p.is_empty() => p,
        _ => return REJECTED,
    };
    let raw_data = match parts.next() {
        Some(d) if !d.is_empty() => d,
        _ => return REJECTED,
    };

    let policy_src = match std::str::from_utf8(raw_policy) {
        Ok(s) => s,
        Err(_) => return REJECTED,
    };
    let data_json = match std::str::from_utf8(raw_data) {
        Ok(s) => s,
        Err(_) => return REJECTED,
    };

    let mut eng = Engine::new();
    if eng
        .add_policy("authz.rego".to_string(), policy_src.to_string())
        .is_err()
    {
        return REJECTED;
    }
    if eng.add_data_json(data_json).is_err() {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut input_count: u64 = 0;

    for raw_input in parts {
        if raw_input.is_empty() {
            continue;
        }
        let input_json = match std::str::from_utf8(raw_input) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        if eng.set_input_json(input_json).is_err() {
            return REJECTED;
        }
        let allow_v = match eng.eval_rule("data.authz.allow".to_string()) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        let allowed = match allow_v.as_bool() {
            Ok(&b) => b,
            Err(_) => return REJECTED,
        };
        h = mix(h, if allowed { 1 } else { 0 });

        let roles_v = match eng.eval_rule("data.authz.matched_roles".to_string()) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        let roles_set = match roles_v.as_set() {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        h = mix(h, roles_set.len() as u64);
        for item in roles_set.iter_sorted() {
            match item.as_string() {
                Ok(role_rc) => {
                    let role_name: &str = role_rc.as_ref();
                    h = fold_str(h, role_name);
                }
                Err(_) => return REJECTED,
            }
        }

        input_count += 1;
    }

    if input_count == 0 {
        return REJECTED;
    }
    mix(h, input_count)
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
