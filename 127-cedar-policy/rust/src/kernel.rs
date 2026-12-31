use std::str::FromStr;

use cedar_policy::{Authorizer, Context, Decision, Entities, EntityUid, PolicySet, Request};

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
fn read_u16_le(data: &[u8], pos: usize) -> Option<u16> {
    let bytes: [u8; 2] = data.get(pos..pos + 2)?.try_into().ok()?;
    Some(u16::from_le_bytes(bytes))
}

#[inline]
fn read_u32_le(data: &[u8], pos: usize) -> Option<u32> {
    let bytes: [u8; 4] = data.get(pos..pos + 4)?.try_into().ok()?;
    Some(u32::from_le_bytes(bytes))
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    if data.len() < 20 || &data[0..4] != b"CDR4" {
        return None;
    }
    let ver = read_u32_le(data, 4)?;
    if ver != 1 {
        return None;
    }
    let pol_len = read_u32_le(data, 8)? as usize;
    let ent_len = read_u32_le(data, 12)? as usize;
    let req_cnt = read_u32_le(data, 16)? as usize;

    let mut pos = 20usize;
    let pol_bytes = data.get(pos..pos.checked_add(pol_len)?)?;
    pos += pol_len;
    let ent_bytes = data.get(pos..pos.checked_add(ent_len)?)?;
    pos += ent_len;

    let pol_str = std::str::from_utf8(pol_bytes).ok()?;
    let ent_str = std::str::from_utf8(ent_bytes).ok()?;

    let policies = PolicySet::from_str(pol_str).ok()?;
    let entities = Entities::from_json_str(ent_str, None).ok()?;
    let authorizer = Authorizer::new();

    let mut h = FNV_OFFSET;
    h = mix(h, policies.num_of_policies() as u64);
    h = mix(h, entities.len() as u64);

    for _ in 0..req_cnt {
        let p_len = read_u16_le(data, pos)? as usize;
        let a_len = read_u16_le(data, pos + 2)? as usize;
        let r_len = read_u16_le(data, pos + 4)? as usize;
        let c_len = read_u32_le(data, pos + 6)? as usize;
        pos += 10;

        let p_str = std::str::from_utf8(data.get(pos..pos.checked_add(p_len)?)?).ok()?;
        pos += p_len;
        let a_str = std::str::from_utf8(data.get(pos..pos.checked_add(a_len)?)?).ok()?;
        pos += a_len;
        let r_str = std::str::from_utf8(data.get(pos..pos.checked_add(r_len)?)?).ok()?;
        pos += r_len;
        let c_str = std::str::from_utf8(data.get(pos..pos.checked_add(c_len)?)?).ok()?;
        pos += c_len;

        let principal = EntityUid::from_str(p_str).ok()?;
        let action = EntityUid::from_str(a_str).ok()?;
        let resource = EntityUid::from_str(r_str).ok()?;
        let context = Context::from_json_str(c_str, None).ok()?;
        let req = Request::new(principal, action, resource, context, None).ok()?;

        let resp = authorizer.is_authorized(&req, &policies, &entities);
        let allow_bit = match resp.decision() {
            Decision::Allow => 1u64,
            Decision::Deny => 0u64,
        };
        h = mix(h, allow_bit);

        let mut det_buf: Vec<&str> = resp
            .diagnostics()
            .reason()
            .map(|pid| AsRef::<str>::as_ref(pid))
            .collect();
        if det_buf.len() > 1 {
            det_buf.sort_unstable();
        }
        h = mix(h, det_buf.len() as u64);
        for pid in &det_buf {
            h = fold_str(h, pid);
        }
        h = mix(h, resp.diagnostics().errors().count() as u64);
    }

    if pos != data.len() {
        return None;
    }
    Some(mix(h, req_cnt as u64))
}

pub fn one_call(data: &[u8]) -> u64 {
    one_call_inner(data).unwrap_or(REJECTED)
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    for i in 0..iters {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h
            .wrapping_mul(FNV_PRIME)
            ^ (payload ^ (seed as u64) ^ (i as u64));
    }
    h
}
