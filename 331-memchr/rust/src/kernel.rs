use memchr::memmem;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_opt(h: u64, o: Option<usize>) -> u64 {
    match o {
        None => mix(h, 0),
        Some(v) => mix(h, (v as u64).wrapping_add(1)),
    }
}

#[inline(always)]
fn read_u32_le(data: &[u8], at: usize) -> usize {
    u32::from_le_bytes([data[at], data[at + 1], data[at + 2], data[at + 3]]) as usize
}

fn fold_find_iter(h0: u64, hay: &[u8], needle: &[u8]) -> u64 {
    let f = memmem::Finder::new(needle);
    let mut cnt: u64 = 0;
    let mut ph: u64 = FNV_OFFSET;
    for pos in f.find_iter(hay) {
        cnt = cnt.wrapping_add(1);
        ph = mix(ph, pos as u64);
    }
    mix(mix(h0, cnt), ph)
}

fn fold_rfind_iter(h0: u64, hay: &[u8], needle: &[u8]) -> u64 {
    let f = memmem::FinderRev::new(needle);
    let mut cnt: u64 = 0;
    let mut ph: u64 = FNV_OFFSET;
    for pos in f.rfind_iter(hay) {
        cnt = cnt.wrapping_add(1);
        ph = mix(ph, pos as u64);
    }
    mix(mix(h0, cnt), ph)
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.len() < 48 {
        return REJECTED;
    }
    if &data[0..4] != b"MCHR" {
        return REJECTED;
    }
    let n_segs = read_u32_le(data, 4);
    if n_segs != 5 {
        return REJECTED;
    }

    let off0 = read_u32_le(data, 8);
    let len0 = read_u32_le(data, 12);
    let off1 = read_u32_le(data, 16);
    let len1 = read_u32_le(data, 20);
    let off2 = read_u32_le(data, 24);
    let len2 = read_u32_le(data, 28);
    let off3 = read_u32_le(data, 32);
    let len3 = read_u32_le(data, 36);
    let off4 = read_u32_le(data, 40);
    let len4 = read_u32_le(data, 44);

    let total = data.len();
    if off0.saturating_add(len0) > total
        || off1.saturating_add(len1) > total
        || off2.saturating_add(len2) > total
        || off3.saturating_add(len3) > total
        || off4.saturating_add(len4) > total
    {
        return REJECTED;
    }

    let http_logs = &data[off0..off0 + len0];
    let json_html = &data[off1..off1 + len1];
    let src_code = &data[off2..off2 + len2];
    let dna_bin = &data[off3..off3 + len3];
    let adv_buf = &data[off4..off4 + len4];

    let mut h: u64 = FNV_OFFSET;

    // -----------------------------------------------------------------------
    // 1. Forward byte search & iterators (`memchr`, `memchr2`, `memchr3`)
    // -----------------------------------------------------------------------
    let mut c_nl: u64 = 0;
    let mut h_nl: u64 = FNV_OFFSET;
    for pos in memchr::memchr_iter(b'\n', http_logs) {
        c_nl = c_nl.wrapping_add(1);
        h_nl = mix(h_nl, pos as u64);
    }
    h = mix(mix(h, c_nl), h_nl);

    let mut c_dq: u64 = 0;
    let mut h_dq: u64 = FNV_OFFSET;
    for pos in memchr::memchr2_iter(b'"', b'\\', json_html) {
        c_dq = c_dq.wrapping_add(1);
        h_dq = mix(h_dq, pos as u64);
    }
    h = mix(mix(h, c_dq), h_dq);

    let mut c_html: u64 = 0;
    let mut h_html: u64 = FNV_OFFSET;
    for pos in memchr::memchr3_iter(b'<', b'>', b'&', json_html) {
        c_html = c_html.wrapping_add(1);
        h_html = mix(h_html, pos as u64);
    }
    h = mix(mix(h, c_html), h_html);

    // Full-buffer absent scans (peak SIMD throughput)
    h = fold_opt(h, memchr::memchr(0xff, http_logs));
    h = fold_opt(h, memchr::memchr(0x00, json_html));
    h = fold_opt(h, memchr::memchr(b'Q', dna_bin));
    h = fold_opt(h, memchr::memchr2(0xfe, 0xff, src_code));
    h = fold_opt(h, memchr::memchr3(0x00, 0x01, 0x02, http_logs));

    // -----------------------------------------------------------------------
    // 2. Reverse byte search & multi-length window sweep
    // -----------------------------------------------------------------------
    let mut c_rnl: u64 = 0;
    let mut h_rnl: u64 = FNV_OFFSET;
    for pos in memchr::memrchr_iter(b'\n', src_code) {
        c_rnl = c_rnl.wrapping_add(1);
        h_rnl = mix(h_rnl, pos as u64);
    }
    h = mix(mix(h, c_rnl), h_rnl);

    let wins: [usize; 17] = [
        7, 11, 15, 16, 23, 31, 32, 47, 64,
        95, 128, 255, 512, 1024, 4096, 16384, 65536,
    ];
    for &w in &wins {
        if w <= len0 {
            let sub0 = &http_logs[0..w];
            h = fold_opt(h, memchr::memrchr(b'"', sub0));
            h = fold_opt(h, memchr::memrchr2(b':', b'?', sub0));
            h = fold_opt(h, memchr::memrchr3(b'/', b'=', b'&', sub0));
            h = fold_opt(h, memchr::memchr(b'?', sub0));
        }
        if w <= len1 {
            let sub1 = &json_html[len1 - w..len1];
            h = fold_opt(h, memchr::memrchr(b'<', sub1));
            h = fold_opt(h, memchr::memrchr2(b'"', b'\\', sub1));
            h = fold_opt(h, memchr::memrchr3(b'<', b'>', b'&', sub1));
        }
        if w <= len3 {
            let sub3 = &dna_bin[0..w];
            h = fold_opt(h, memchr::memrchr(b'T', sub3));
            h = fold_opt(h, memchr::memrchr2(b'G', b'C', sub3));
            h = fold_opt(h, memchr::memrchr3(0x00, 0x7f, 0xff, sub3));
        }
    }

    // -----------------------------------------------------------------------
    // 3. Forward `memmem::Finder` across short, medium, long, absent & adversarial
    // -----------------------------------------------------------------------
    let n_404 = b"404 ";
    let n_lt = b"&lt;";
    let n_fn = b"fn ";
    let n_tacg = b"TACG";
    let n_trace = b"X-Trace-Fail-991";
    let n_hydr = b"data-component-hydration";
    let n_chunk = b"pub fn search_chunk";
    let n_dna = b"GATTACAGATTACA";
    let n_url48 = b"https://cdn.example.net/v4/assets/bundle-9f3a2c.";
    let n_abs3 = b"ZZQ";
    let n_abs16 = b"NOT_IN_LOGS_9999";
    let n_abs48 = b"Q_ABSENT_SIGNATURE_0123456789_ABCDEF_NO_MATCH_ZX";
    let n_adv30 = b"aaaaaaaaaaaaaaaaaaaaaaaaaaaaba";
    let n_adv48 = b"abababababababababababababababababababababababaa";

    h = fold_find_iter(h, http_logs, n_404);
    h = fold_find_iter(h, json_html, n_lt);
    h = fold_find_iter(h, src_code, n_fn);
    h = fold_find_iter(h, dna_bin, n_tacg);
    h = fold_find_iter(h, http_logs, n_trace);
    h = fold_find_iter(h, json_html, n_hydr);
    h = fold_find_iter(h, src_code, n_chunk);
    h = fold_find_iter(h, dna_bin, n_dna);
    h = fold_find_iter(h, json_html, n_url48);

    h = fold_opt(h, memmem::Finder::new(n_abs3).find(http_logs));
    h = fold_opt(h, memmem::Finder::new(n_abs16).find(http_logs));
    h = fold_opt(h, memmem::Finder::new(n_abs48).find(json_html));
    h = fold_opt(h, memmem::find(src_code, n_abs48));

    h = fold_find_iter(h, adv_buf, n_adv30);
    h = fold_find_iter(h, adv_buf, n_adv48);

    // -----------------------------------------------------------------------
    // 4. Reverse `memmem::FinderRev` across short, medium, long, absent & adversarial
    // -----------------------------------------------------------------------
    h = fold_rfind_iter(h, http_logs, n_404);
    h = fold_rfind_iter(h, http_logs, n_trace);
    h = fold_rfind_iter(h, json_html, n_hydr);
    h = fold_rfind_iter(h, src_code, n_chunk);
    h = fold_rfind_iter(h, dna_bin, n_dna);
    h = fold_rfind_iter(h, json_html, n_url48);
    h = fold_opt(h, memmem::FinderRev::new(n_abs16).rfind(http_logs));
    h = fold_opt(h, memmem::rfind(json_html, n_abs48));
    h = fold_rfind_iter(h, adv_buf, n_adv30);
    h = fold_rfind_iter(h, adv_buf, n_adv48);

    h
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let s64 = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s64 ^ i);
    }
    h
}
