use casbin::{CoreApi, DefaultModel, Enforcer, StringAdapter};
use std::future::Future;
use std::pin::pin;
use std::task::{Context, Poll, Waker};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn poll_ready<F: Future>(fut: F) -> Option<F::Output> {
    let mut cx = Context::from_waker(Waker::noop());
    match pin!(fut).poll(&mut cx) {
        Poll::Ready(out) => Some(out),
        Poll::Pending => None,
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let mut parts = data.split(|&b| b == 0);
    let Some(s0) = parts.next() else { return REJECTED; };
    let Some(s1) = parts.next() else { return REJECTED; };
    let Some(s2) = parts.next() else { return REJECTED; };
    if s0.is_empty() || s1.is_empty() || s2.is_empty() || parts.next().is_some() {
        return REJECTED;
    }

    let Ok(model_conf) = std::str::from_utf8(s0) else { return REJECTED; };
    let Ok(policy_csv) = std::str::from_utf8(s1) else { return REJECTED; };
    let Ok(reqs_csv) = std::str::from_utf8(s2) else { return REJECTED; };

    let Some(Ok(model)) = poll_ready(DefaultModel::from_str(model_conf)) else {
        return REJECTED;
    };
    let adapter = StringAdapter::new(policy_csv);
    let Some(Ok(enforcer)) = poll_ready(Enforcer::new(model, adapter)) else {
        return REJECTED;
    };

    let mut h = FNV_OFFSET;
    let mut allows: u64 = 0;
    let mut req_count: u64 = 0;

    for raw_line in reqs_csv.split('\n') {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if line.is_empty() {
            continue;
        }
        let mut cols = line.split(',');
        let Some(sub) = cols.next() else { return REJECTED; };
        let Some(dom) = cols.next() else { return REJECTED; };
        let Some(obj) = cols.next() else { return REJECTED; };
        let Some(act) = cols.next() else { return REJECTED; };
        if cols.next().is_some() {
            return REJECTED;
        }

        let Ok(allowed) = enforcer.enforce((sub, dom, obj, act)) else {
            return REJECTED;
        };
        if allowed {
            h = mix(h, 1);
            allows += 1;
        } else {
            h = mix(h, 0);
        }
        req_count += 1;
    }

    if req_count == 0 {
        return REJECTED;
    }
    mix(mix(h, allows), req_count)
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
