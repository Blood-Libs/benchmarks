use minijinja::{context, Environment, Value};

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

fn parse_records(records_src: &str) -> Option<Vec<Value>> {
    let mut items = Vec::with_capacity(128);
    for line in records_src.split('\n') {
        if line.is_empty() {
            continue;
        }
        let mut it = line.split('\t');
        let c0 = it.next()?;
        let c1 = it.next()?;
        let c2 = it.next()?;
        let c3 = it.next()?;
        let c4 = it.next()?;
        let c5 = it.next()?;
        let c6 = it.next()?;
        if it.next().is_some() {
            return None;
        }
        let id: i64 = c0.parse().ok()?;
        let price_cents: i64 = c4.parse().ok()?;
        let stock: i64 = c5.parse().ok()?;
        let featured: bool = c6 == "1";

        items.push(context! {
            id => id,
            name => c1,
            category => c2,
            sku => c3,
            price_cents => price_cents,
            stock => stock,
            featured => featured,
        });
    }
    Some(items)
}

pub fn one_call(data: &[u8]) -> u64 {
    let Some(sep) = data.iter().position(|&b| b == 0) else {
        return REJECTED;
    };
    if sep == 0 || sep + 1 >= data.len() {
        return REJECTED;
    }
    let Ok(template_src) = std::str::from_utf8(&data[..sep]) else {
        return REJECTED;
    };
    let Ok(records_src) = std::str::from_utf8(&data[sep + 1..]) else {
        return REJECTED;
    };

    let Some(items) = parse_records(records_src) else {
        return REJECTED;
    };
    let cats: Vec<Value> = vec![
        Value::from("hardware"),
        Value::from("audio"),
        Value::from("peripherals"),
        Value::from("displays"),
        Value::from("storage"),
        Value::from("networking"),
    ];

    let ctx = context! {
        title => "Nerd Ofertas — Catalog & Inventory <2026>",
        items => Value::from_object(items),
        categories => Value::from_object(cats),
    };

    let mut env = Environment::new();
    if env.add_template("catalog.html", template_src).is_err() {
        return REJECTED;
    }
    let Ok(tmpl) = env.get_template("catalog.html") else {
        return REJECTED;
    };
    let Ok(html) = tmpl.render(ctx) else {
        return REJECTED;
    };
    let html_bytes = html.as_bytes();
    if html_bytes.is_empty() {
        return REJECTED;
    }

    let h = fold_bytes(FNV_OFFSET, html_bytes);
    let h2 = mix(h, html_bytes.len() as u64);
    if h2 == REJECTED { h2 ^ 1 } else { h2 }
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
