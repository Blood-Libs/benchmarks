use har::{Spec, v1_2, v1_3};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

const TAG_LOG: u64 = 0x01;
const TAG_CREATOR: u64 = 0x02;
const TAG_PAGE: u64 = 0x03;
const TAG_ENTRY: u64 = 0x04;
const TAG_REQUEST: u64 = 0x05;
const TAG_RESPONSE: u64 = 0x06;
const TAG_HEADER: u64 = 0x07;
const TAG_QUERY: u64 = 0x08;
const TAG_COOKIE: u64 = 0x09;
const TAG_TIMINGS: u64 = 0x0A;
const TAG_CONTENT: u64 = 0x0B;
const TAG_POSTDATA: u64 = 0x0C;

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
fn f64_canon_bits(x: f64) -> u64 {
    if x == 0.0 {
        0
    } else {
        x.to_bits()
    }
}

#[inline(always)]
fn fold_opt_f64(h: u64, opt: Option<f64>) -> u64 {
    match opt {
        Some(v) => mix(mix(h, 1), f64_canon_bits(v)),
        None => mix(h, 0),
    }
}

fn fold_v12(log: &v1_2::Log) -> u64 {
    let mut hc = mix(FNV_OFFSET, TAG_CREATOR);
    hc = mix(hc, hash_str(&log.creator.name));
    hc = mix(hc, hash_str(&log.creator.version));

    let pages = log.pages.as_deref().unwrap_or(&[]);
    let mut pages_h = FNV_OFFSET;
    for pg in pages {
        let mut hp = mix(FNV_OFFSET, TAG_PAGE);
        hp = mix(hp, hash_str(&pg.id));
        hp = mix(hp, hash_str(&pg.title));
        hp = mix(hp, hash_str(&pg.started_date_time));
        hp = fold_opt_f64(hp, pg.page_timings.on_content_load);
        hp = fold_opt_f64(hp, pg.page_timings.on_load);
        pages_h = mix(pages_h, hp);
    }

    let mut entries_h = FNV_OFFSET;
    for ent in &log.entries {
        let mut req_hdrs_h = FNV_OFFSET;
        for hdr in &ent.request.headers {
            let hh = mix(mix(mix(FNV_OFFSET, TAG_HEADER), hash_str(&hdr.name)), hash_str(&hdr.value));
            req_hdrs_h = mix(req_hdrs_h, hh);
        }

        let mut query_h = FNV_OFFSET;
        for qs in &ent.request.query_string {
            let hq = mix(mix(mix(FNV_OFFSET, TAG_QUERY), hash_str(&qs.name)), hash_str(&qs.value));
            query_h = mix(query_h, hq);
        }

        let mut req_ck_h = FNV_OFFSET;
        for ck in &ent.request.cookies {
            let hk = mix(mix(mix(FNV_OFFSET, TAG_COOKIE), hash_str(&ck.name)), hash_str(&ck.value));
            req_ck_h = mix(req_ck_h, hk);
        }

        let mut hreq = mix(FNV_OFFSET, TAG_REQUEST);
        hreq = mix(hreq, hash_str(&ent.request.method));
        hreq = mix(hreq, hash_str(&ent.request.url));
        hreq = mix(hreq, hash_str(&ent.request.http_version));
        hreq = mix(mix(hreq, ent.request.headers.len() as u64), req_hdrs_h);
        hreq = mix(mix(hreq, ent.request.query_string.len() as u64), query_h);
        hreq = mix(mix(hreq, ent.request.cookies.len() as u64), req_ck_h);
        match &ent.request.post_data {
            Some(pd) => {
                let mut hpd = mix(FNV_OFFSET, TAG_POSTDATA);
                hpd = mix(hpd, hash_str(&pd.mime_type));
                hpd = fold_opt_str(hpd, pd.text.as_deref());
                let pcnt = pd.params.as_ref().map(|ps| ps.len() as u64).unwrap_or(0);
                hpd = mix(hpd, pcnt);
                hreq = mix(mix(hreq, 1), hpd);
            }
            None => {
                hreq = mix(hreq, 0);
            }
        }
        hreq = mix(hreq, ent.request.headers_size as u64);
        hreq = mix(hreq, ent.request.body_size as u64);

        let mut res_hdrs_h = FNV_OFFSET;
        for hdr in &ent.response.headers {
            let hh = mix(mix(mix(FNV_OFFSET, TAG_HEADER), hash_str(&hdr.name)), hash_str(&hdr.value));
            res_hdrs_h = mix(res_hdrs_h, hh);
        }

        let mut res_ck_h = FNV_OFFSET;
        for ck in &ent.response.cookies {
            let hk = mix(mix(mix(FNV_OFFSET, TAG_COOKIE), hash_str(&ck.name)), hash_str(&ck.value));
            res_ck_h = mix(res_ck_h, hk);
        }

        let mut hct = mix(FNV_OFFSET, TAG_CONTENT);
        hct = mix(hct, ent.response.content.size as u64);
        hct = fold_opt_str(hct, ent.response.content.mime_type.as_deref());
        hct = fold_opt_str(hct, ent.response.content.text.as_deref());

        let mut hres = mix(FNV_OFFSET, TAG_RESPONSE);
        hres = mix(hres, ent.response.status as u64);
        hres = mix(hres, hash_str(&ent.response.status_text));
        hres = mix(hres, hash_str(&ent.response.http_version));
        hres = mix(mix(hres, ent.response.headers.len() as u64), res_hdrs_h);
        hres = mix(mix(hres, ent.response.cookies.len() as u64), res_ck_h);
        hres = mix(hres, hct);
        hres = mix(hres, ent.response.headers_size as u64);
        hres = mix(hres, ent.response.body_size as u64);

        let mut htm = mix(FNV_OFFSET, TAG_TIMINGS);
        htm = fold_opt_f64(htm, ent.timings.blocked);
        htm = fold_opt_f64(htm, ent.timings.dns);
        htm = fold_opt_f64(htm, ent.timings.connect);
        htm = mix(htm, f64_canon_bits(ent.timings.send));
        htm = mix(htm, f64_canon_bits(ent.timings.wait));
        htm = mix(htm, f64_canon_bits(ent.timings.receive));
        htm = fold_opt_f64(htm, ent.timings.ssl);

        let mut he = mix(FNV_OFFSET, TAG_ENTRY);
        he = fold_opt_str(he, ent.pageref.as_deref());
        he = mix(he, hash_str(&ent.started_date_time));
        he = mix(he, f64_canon_bits(ent.time));
        he = mix(he, hreq);
        he = mix(he, hres);
        he = mix(he, htm);
        entries_h = mix(entries_h, he);
    }

    let mut h = mix(FNV_OFFSET, TAG_LOG);
    h = mix(h, hash_str("1.2"));
    h = mix(h, hc);
    h = mix(mix(h, pages.len() as u64), pages_h);
    h = mix(mix(h, log.entries.len() as u64), entries_h);
    h
}

fn fold_v13(log: &v1_3::Log) -> u64 {
    let mut hc = mix(FNV_OFFSET, TAG_CREATOR);
    hc = mix(hc, hash_str(&log.creator.name));
    hc = mix(hc, hash_str(&log.creator.version));

    let pages = log.pages.as_deref().unwrap_or(&[]);
    let mut pages_h = FNV_OFFSET;
    for pg in pages {
        let mut hp = mix(FNV_OFFSET, TAG_PAGE);
        hp = mix(hp, hash_str(&pg.id));
        hp = mix(hp, hash_str(&pg.title));
        hp = mix(hp, hash_str(&pg.started_date_time));
        hp = fold_opt_f64(hp, pg.page_timings.on_content_load);
        hp = fold_opt_f64(hp, pg.page_timings.on_load);
        pages_h = mix(pages_h, hp);
    }

    let mut entries_h = FNV_OFFSET;
    for ent in &log.entries {
        let mut req_hdrs_h = FNV_OFFSET;
        for hdr in &ent.request.headers {
            let hh = mix(mix(mix(FNV_OFFSET, TAG_HEADER), hash_str(&hdr.name)), hash_str(&hdr.value));
            req_hdrs_h = mix(req_hdrs_h, hh);
        }

        let mut query_h = FNV_OFFSET;
        for qs in &ent.request.query_string {
            let hq = mix(mix(mix(FNV_OFFSET, TAG_QUERY), hash_str(&qs.name)), hash_str(&qs.value));
            query_h = mix(query_h, hq);
        }

        let mut req_ck_h = FNV_OFFSET;
        for ck in &ent.request.cookies {
            let hk = mix(mix(mix(FNV_OFFSET, TAG_COOKIE), hash_str(&ck.name)), hash_str(&ck.value));
            req_ck_h = mix(req_ck_h, hk);
        }

        let mut hreq = mix(FNV_OFFSET, TAG_REQUEST);
        hreq = mix(hreq, hash_str(&ent.request.method));
        hreq = mix(hreq, hash_str(&ent.request.url));
        hreq = mix(hreq, hash_str(&ent.request.http_version));
        hreq = mix(mix(hreq, ent.request.headers.len() as u64), req_hdrs_h);
        hreq = mix(mix(hreq, ent.request.query_string.len() as u64), query_h);
        hreq = mix(mix(hreq, ent.request.cookies.len() as u64), req_ck_h);
        match &ent.request.post_data {
            Some(pd) => {
                let mut hpd = mix(FNV_OFFSET, TAG_POSTDATA);
                hpd = mix(hpd, hash_str(&pd.mime_type));
                hpd = fold_opt_str(hpd, pd.text.as_deref());
                let pcnt = pd.params.as_ref().map(|ps| ps.len() as u64).unwrap_or(0);
                hpd = mix(hpd, pcnt);
                hreq = mix(mix(hreq, 1), hpd);
            }
            None => {
                hreq = mix(hreq, 0);
            }
        }
        hreq = mix(hreq, ent.request.headers_size as u64);
        hreq = mix(hreq, ent.request.body_size as u64);

        let mut res_hdrs_h = FNV_OFFSET;
        for hdr in &ent.response.headers {
            let hh = mix(mix(mix(FNV_OFFSET, TAG_HEADER), hash_str(&hdr.name)), hash_str(&hdr.value));
            res_hdrs_h = mix(res_hdrs_h, hh);
        }

        let mut res_ck_h = FNV_OFFSET;
        for ck in &ent.response.cookies {
            let hk = mix(mix(mix(FNV_OFFSET, TAG_COOKIE), hash_str(&ck.name)), hash_str(&ck.value));
            res_ck_h = mix(res_ck_h, hk);
        }

        let mut hct = mix(FNV_OFFSET, TAG_CONTENT);
        hct = mix(hct, ent.response.content.size as u64);
        hct = fold_opt_str(hct, ent.response.content.mime_type.as_deref());
        hct = fold_opt_str(hct, ent.response.content.text.as_deref());

        let mut hres = mix(FNV_OFFSET, TAG_RESPONSE);
        hres = mix(hres, ent.response.status as u64);
        hres = mix(hres, hash_str(&ent.response.status_text));
        hres = mix(hres, hash_str(&ent.response.http_version));
        hres = mix(mix(hres, ent.response.headers.len() as u64), res_hdrs_h);
        hres = mix(mix(hres, ent.response.cookies.len() as u64), res_ck_h);
        hres = mix(hres, hct);
        hres = mix(hres, ent.response.headers_size as u64);
        hres = mix(hres, ent.response.body_size as u64);

        let mut htm = mix(FNV_OFFSET, TAG_TIMINGS);
        htm = fold_opt_f64(htm, ent.timings.blocked);
        htm = fold_opt_f64(htm, ent.timings.dns);
        htm = fold_opt_f64(htm, ent.timings.connect);
        htm = mix(htm, f64_canon_bits(ent.timings.send));
        htm = mix(htm, f64_canon_bits(ent.timings.wait));
        htm = mix(htm, f64_canon_bits(ent.timings.receive));
        htm = fold_opt_f64(htm, ent.timings.ssl);

        let mut he = mix(FNV_OFFSET, TAG_ENTRY);
        he = fold_opt_str(he, ent.pageref.as_deref());
        he = mix(he, hash_str(&ent.started_date_time));
        he = mix(he, f64_canon_bits(ent.time));
        he = mix(he, hreq);
        he = mix(he, hres);
        he = mix(he, htm);
        entries_h = mix(entries_h, he);
    }

    let mut h = mix(FNV_OFFSET, TAG_LOG);
    h = mix(h, hash_str("1.3"));
    h = mix(h, hc);
    h = mix(mix(h, pages.len() as u64), pages_h);
    h = mix(mix(h, log.entries.len() as u64), entries_h);
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }
    let parsed = match har::from_slice(data) {
        Ok(h) => h,
        Err(_) => return REJECTED,
    };
    let h = match &parsed.log {
        Spec::V1_2(log) => fold_v12(log),
        Spec::V1_3(log) => fold_v13(log),
    };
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
