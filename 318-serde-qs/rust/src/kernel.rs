use serde::{Deserialize, Serialize};
use serde_qs::{ArrayFormat, Config, DuplicateKeyBehavior};
use std::collections::BTreeMap;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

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

#[inline(always)]
fn fold_len_bytes(h: u64, b: &[u8]) -> u64 {
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline(always)]
fn read_u32_le(data: &[u8], at: usize) -> u64 {
    u32::from_le_bytes([data[at], data[at + 1], data[at + 2], data[at + 3]]) as u64
}

#[inline(always)]
fn read_u16_le(data: &[u8], at: usize) -> usize {
    u16::from_le_bytes([data[at], data[at + 1]]) as usize
}

// ---------------------------------------------------------------------------
// Structured Workload Models (100% deterministic, zero HashMap / float)
// ---------------------------------------------------------------------------

#[derive(Default, Deserialize, Serialize)]
struct PriceRange {
    #[serde(default)]
    gte: Option<i64>,
    #[serde(default)]
    lte: Option<i64>,
    #[serde(default)]
    currency: String,
}

#[derive(Default, Deserialize, Serialize)]
struct Filter {
    #[serde(default)]
    category: String,
    #[serde(default)]
    in_stock: bool,
    #[serde(default)]
    price: PriceRange,
    #[serde(default)]
    tags: Vec<String>,
}

#[derive(Deserialize, Serialize)]
struct SortSpec {
    field: String,
    dir: String,
}

#[derive(Deserialize, Serialize)]
struct PageSpec {
    limit: u32,
    offset: u32,
    #[serde(default)]
    cursor: Option<String>,
}

#[derive(Deserialize, Serialize)]
struct SearchQuery {
    q: String,
    #[serde(default)]
    filter: Filter,
    #[serde(default)]
    sort: Vec<SortSpec>,
    page: PageSpec,
    #[serde(default)]
    meta: BTreeMap<String, String>,
}

#[derive(Deserialize, Serialize)]
struct UserInfo {
    name: String,
    email: String,
    age: u32,
    active: bool,
}

#[derive(Deserialize, Serialize)]
struct FormPayload {
    user: UserInfo,
    #[serde(default)]
    roles: Vec<String>,
    #[serde(default)]
    prefs: BTreeMap<String, String>,
}

#[derive(Deserialize, Serialize)]
struct StrictQuery {
    id: u64,
    token: String,
    #[serde(default)]
    flags: Vec<String>,
}

type NestedMap3 = BTreeMap<String, BTreeMap<String, BTreeMap<String, String>>>;

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 16 || &data[0..4] != b"SQS1" {
        return REJECTED;
    }
    let count = read_u32_le(data, 4);
    let expected_valid = read_u32_le(data, 8);
    let expected_errors = read_u32_le(data, 12);
    if count == 0 {
        return REJECTED;
    }

    let cfg_k0 = Config::new();
    let cfg_k1_de = Config::new().use_form_encoding(true);
    let cfg_k1_ser = Config::new()
        .use_form_encoding(true)
        .array_format(ArrayFormat::EmptyIndexed);
    let cfg_k2_de = Config::new().max_depth(1);
    let cfg_k2_ser_ok = Config::new().max_depth(2);
    let cfg_k2_ser_err = Config::new().max_depth(1);
    let cfg_k3_de = Config::new().duplicate_key_behavior(DuplicateKeyBehavior::Error);
    let cfg_k3_ser = Config::new().array_format(ArrayFormat::Unindexed);

    let mut pos: usize = 16;
    let mut h: u64 = FNV_OFFSET;
    let mut valid_count: u64 = 0;
    let mut err_count: u64 = 0;

    for _ in 0..count {
        if pos + 3 > n {
            return REJECTED;
        }
        let kind = data[pos];
        let rlen = read_u16_le(data, pos + 1);
        pos += 3;
        if pos + rlen > n {
            return REJECTED;
        }
        let rec = &data[pos..pos + rlen];
        pos += rlen;

        match kind {
            0 => match cfg_k0.deserialize_bytes::<SearchQuery>(rec) {
                Ok(v) => {
                    valid_count += 1;
                    h = mix(h, 1);
                    h = fold_len_bytes(h, v.q.as_bytes());
                    h = fold_len_bytes(h, v.filter.category.as_bytes());
                    h = mix(h, if v.filter.in_stock { 1 } else { 0 });
                    match v.filter.price.gte {
                        Some(x) => {
                            h = mix(h, 1);
                            h = mix(h, x as u64);
                        }
                        None => h = mix(h, 0),
                    }
                    match v.filter.price.lte {
                        Some(x) => {
                            h = mix(h, 1);
                            h = mix(h, x as u64);
                        }
                        None => h = mix(h, 0),
                    }
                    h = fold_len_bytes(h, v.filter.price.currency.as_bytes());
                    h = mix(h, v.filter.tags.len() as u64);
                    for tag in &v.filter.tags {
                        h = fold_len_bytes(h, tag.as_bytes());
                    }
                    h = mix(h, v.sort.len() as u64);
                    for sp in &v.sort {
                        h = fold_len_bytes(h, sp.field.as_bytes());
                        h = fold_len_bytes(h, sp.dir.as_bytes());
                    }
                    h = mix(h, v.page.limit as u64);
                    h = mix(h, v.page.offset as u64);
                    match &v.page.cursor {
                        Some(c) => {
                            h = mix(h, 1);
                            h = fold_len_bytes(h, c.as_bytes());
                        }
                        None => h = mix(h, 0),
                    }
                    h = mix(h, v.meta.len() as u64);
                    for (mk, mv) in &v.meta {
                        h = fold_len_bytes(h, mk.as_bytes());
                        h = fold_len_bytes(h, mv.as_bytes());
                    }
                    let Ok(wire) = cfg_k0.serialize_string(&v) else {
                        return REJECTED;
                    };
                    h = fold_len_bytes(h, wire.as_bytes());
                }
                Err(_) => {
                    err_count += 1;
                    h = mix(h, 0x10);
                }
            },
            1 => match cfg_k1_de.deserialize_bytes::<FormPayload>(rec) {
                Ok(v) => {
                    valid_count += 1;
                    h = mix(h, 2);
                    h = fold_len_bytes(h, v.user.name.as_bytes());
                    h = fold_len_bytes(h, v.user.email.as_bytes());
                    h = mix(h, v.user.age as u64);
                    h = mix(h, if v.user.active { 1 } else { 0 });
                    h = mix(h, v.roles.len() as u64);
                    for role in &v.roles {
                        h = fold_len_bytes(h, role.as_bytes());
                    }
                    h = mix(h, v.prefs.len() as u64);
                    for (pk, pv) in &v.prefs {
                        h = fold_len_bytes(h, pk.as_bytes());
                        h = fold_len_bytes(h, pv.as_bytes());
                    }
                    let Ok(wire) = cfg_k1_ser.serialize_string(&v) else {
                        return REJECTED;
                    };
                    h = fold_len_bytes(h, wire.as_bytes());
                }
                Err(_) => {
                    err_count += 1;
                    h = mix(h, 0x11);
                }
            },
            2 => match cfg_k2_de.deserialize_bytes::<NestedMap3>(rec) {
                Ok(v) => {
                    valid_count += 1;
                    h = mix(h, 3);
                    h = mix(h, v.len() as u64);
                    for (k1, m1) in &v {
                        h = fold_len_bytes(h, k1.as_bytes());
                        h = mix(h, m1.len() as u64);
                        for (k2, m2) in m1 {
                            h = fold_len_bytes(h, k2.as_bytes());
                            h = mix(h, m2.len() as u64);
                            for (k3, val) in m2 {
                                h = fold_len_bytes(h, k3.as_bytes());
                                h = fold_len_bytes(h, val.as_bytes());
                            }
                        }
                    }
                    let Ok(wire) = cfg_k2_ser_ok.serialize_string(&v) else {
                        return REJECTED;
                    };
                    h = fold_len_bytes(h, wire.as_bytes());
                    // Verify max_depth = 1 rejects serializing depth-3 map
                    if cfg_k2_ser_err.serialize_string(&v).is_ok() {
                        return REJECTED;
                    }
                    h = mix(h, 0x22);
                }
                Err(_) => {
                    err_count += 1;
                    h = mix(h, 0x12);
                }
            },
            3 => match cfg_k3_de.deserialize_bytes::<StrictQuery>(rec) {
                Ok(v) => {
                    valid_count += 1;
                    h = mix(h, 4);
                    h = mix(h, v.id);
                    h = fold_len_bytes(h, v.token.as_bytes());
                    h = mix(h, v.flags.len() as u64);
                    for fl in &v.flags {
                        h = fold_len_bytes(h, fl.as_bytes());
                    }
                    let Ok(wire) = cfg_k3_ser.serialize_string(&v) else {
                        return REJECTED;
                    };
                    h = fold_len_bytes(h, wire.as_bytes());
                }
                Err(_) => {
                    err_count += 1;
                    h = mix(h, 0x13);
                }
            },
            _ => return REJECTED,
        }
    }

    if pos != n || valid_count != expected_valid || err_count != expected_errors {
        return REJECTED;
    }

    h = mix(h, valid_count);
    h = mix(h, err_count);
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
