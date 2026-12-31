use biblatex::{Bibliography, ChunksExt, Date, DateValue, Datetime, Entry, PermissiveType};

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
fn fold_datetime(h0: u64, dt: &Datetime) -> u64 {
    let h = mix(h0, (dt.year as i64) as u64);
    // typst/biblatex uses 0-based month (0..=11) and day (0..=30); normalize to 1-based ISO-8601
    let m: u64 = match dt.month {
        Some(v) => (v as u64) + 1,
        None => 0,
    };
    let d: u64 = match dt.day {
        Some(v) => (v as u64) + 1,
        None => 0,
    };
    mix(mix(h, m), d)
}

#[inline]
fn fold_date(h0: u64, d: &Date) -> u64 {
    let mut h = mix(h0, if d.uncertain { 1 } else { 0 });
    h = mix(h, if d.approximate { 1 } else { 0 });
    match &d.value {
        DateValue::At(dt) => fold_datetime(mix(h, 1), dt),
        DateValue::After(dt) => fold_datetime(mix(h, 2), dt),
        DateValue::Before(dt) => fold_datetime(mix(h, 3), dt),
        DateValue::Between(d1, d2) => fold_datetime(fold_datetime(mix(h, 4), d1), d2),
    }
}

fn fold_entry(h0: u64, entry: &Entry) -> u64 {
    let mut h = fold_str(h0, &entry.key);
    let ty_str = entry.entry_type.to_string();
    h = fold_str(h, &ty_str);

    // Title (plain verbatim text)
    match entry.title() {
        Ok(chunks) => {
            let t = chunks.format_verbatim();
            h = fold_str(mix(h, 1), &t);
        }
        Err(_) => {
            h = mix(h, 0);
        }
    }

    // Authors (PersonList)
    match entry.author() {
        Ok(pl) => {
            h = mix(h, 1);
            h = mix(h, if pl.has_and_others() { 1 } else { 0 });
            let people = pl.people();
            h = mix(h, people.len() as u64);
            for p in people {
                h = fold_str(h, &p.name);
                h = fold_str(h, &p.given_name);
                h = fold_str(h, &p.prefix);
                h = fold_str(h, &p.suffix);
            }
        }
        Err(_) => {
            h = mix(h, 0);
        }
    }

    // Year / Date
    match entry.date() {
        Ok(PermissiveType::Typed(d)) => {
            h = fold_date(mix(h, 1), &d);
        }
        Ok(PermissiveType::Chunks(cs)) => {
            let s = cs.format_verbatim();
            h = fold_str(mix(h, 2), &s);
        }
        Err(_) => {
            h = mix(h, 0);
        }
    }

    // Optional venue (journaltitle / booktitle) to verify @string macro expansion
    let venue = match entry.journal_title() {
        Ok(jc) => Some(jc.format_verbatim()),
        Err(_) => match entry.book_title() {
            Ok(bc) => Some(bc.format_verbatim()),
            Err(_) => None,
        },
    };
    match venue {
        Some(v) => {
            h = fold_str(mix(h, 1), &v);
        }
        None => {
            h = mix(h, 0);
        }
    }

    // Optional DOI
    match entry.doi() {
        Ok(d) => fold_str(mix(h, 1), &d),
        Err(_) => mix(h, 0),
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let src = match std::str::from_utf8(data) {
        Ok(s) => s,
        Err(_) => return REJECTED,
    };
    let bib = match Bibliography::parse(src) {
        Ok(b) => b,
        Err(_) => return REJECTED,
    };
    let count = bib.len() as u64;
    if count == 0 {
        return REJECTED;
    }

    let mut keys: Vec<&str> = bib.keys().collect();
    keys.sort_unstable();

    let mut h = FNV_OFFSET;
    for key in keys {
        let entry = match bib.get(key) {
            Some(e) => e,
            None => return REJECTED,
        };
        h = fold_entry(h, entry);
    }
    mix(h, count)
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
