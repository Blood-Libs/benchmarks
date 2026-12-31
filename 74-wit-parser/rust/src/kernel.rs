use wit_parser::{InterfaceId, Resolve, SizeAlign, Type, TypeDefKind, TypeId, WorldId};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_bytes(mut h: u64, bs: &[u8]) -> u64 {
    for &b in bs {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline]
fn fold_str(h: u64, s: &str) -> u64 {
    let bs = s.as_bytes();
    fold_bytes(mix(h, bs.len() as u64), bs)
}

fn is_resource_type(r: &Resolve, mut tid: TypeId) -> bool {
    for _ in 0..64 {
        match r.types[tid].kind {
            TypeDefKind::Resource => return true,
            TypeDefKind::Type(Type::Id(next_id)) => tid = next_id,
            _ => return false,
        }
    }
    false
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut pkg_count: u64 = 0;

    for chunk in data.split(|&b| b == 0) {
        if chunk.is_empty() {
            return REJECTED;
        }
        let src = match core::str::from_utf8(chunk) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };

        let mut r = Resolve::new();
        if r.push_source("pkg.wit", src).is_err() {
            return REJECTED;
        }
        if r.worlds.len() == 0 {
            return REJECTED;
        }

        // Collect and sort worlds lexicographically by name; use first as SizeAlign scope.
        let mut worlds: Vec<(&str, WorldId)> = r
            .worlds
            .iter()
            .map(|(wid, w)| (w.name.as_str(), wid))
            .collect();
        worlds.sort_unstable_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));
        let primary_wid = worlds[0].1;

        let mut sa = SizeAlign::default();
        if sa.fill(&r, primary_wid).is_err() {
            return REJECTED;
        }

        // Collect named interfaces and aggregate named type/function counts.
        let mut ifaces: Vec<(&str, InterfaceId)> = Vec::with_capacity(r.interfaces.len());
        let mut total_named_types: u64 = 0;
        let mut total_funcs: u64 = 0;
        for (iid, iface) in r.interfaces.iter() {
            if let Some(ref iname) = iface.name {
                ifaces.push((iname.as_str(), iid));
                total_named_types += iface.types.len() as u64;
                total_funcs += iface.functions.len() as u64;
            }
        }
        ifaces.sort_unstable_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));

        h = mix(h, ifaces.len() as u64);
        h = mix(h, worlds.len() as u64);
        h = mix(h, total_named_types);
        h = mix(h, total_funcs);

        for &(iname, iid) in &ifaces {
            let iface = &r.interfaces[iid];
            h = fold_str(h, iname);
            h = mix(h, iface.types.len() as u64);
            h = mix(h, iface.functions.len() as u64);

            let mut tlist: Vec<(&str, TypeId)> = iface
                .types
                .iter()
                .map(|(k, &v)| (k.as_str(), v))
                .collect();
            tlist.sort_unstable_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));
            for &(tname, tid) in &tlist {
                h = fold_str(h, tname);
                if is_resource_type(&r, tid) {
                    h = mix(h, 1);
                } else {
                    h = mix(h, 0);
                    let ty = Type::Id(tid);
                    h = mix(h, sa.size(&ty).size_wasm32() as u64);
                    h = mix(h, sa.align(&ty).align_wasm32() as u64);
                    h = mix(h, sa.size(&ty).size_wasm64() as u64);
                    h = mix(h, sa.align(&ty).align_wasm64() as u64);
                }
            }

            let mut flist: Vec<(&str, &wit_parser::Function)> = iface
                .functions
                .iter()
                .map(|(k, v)| (k.as_str(), v))
                .collect();
            flist.sort_unstable_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));
            for &(fname, func) in &flist {
                h = fold_str(h, fname);
                h = mix(h, func.params.len() as u64);
                let has_res: u64 = if func.result.is_some() { 1 } else { 0 };
                h = mix(h, has_res);
            }
        }

        for &(wname, wid) in &worlds {
            let w = &r.worlds[wid];
            h = fold_str(h, wname);
            h = mix(h, w.imports.len() as u64);
            h = mix(h, w.exports.len() as u64);
        }

        pkg_count += 1;
    }

    mix(h, pkg_count)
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
