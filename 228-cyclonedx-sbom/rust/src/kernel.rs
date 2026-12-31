use cyclonedx_bom::models::bom::Bom;
use cyclonedx_bom::models::component::Component;
use cyclonedx_bom::models::license::{LicenseChoice, LicenseIdentifier};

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

#[inline]
fn fold_opt_str(h: u64, opt: Option<&str>) -> u64 {
    match opt {
        Some(s) => fold_str(mix(h, 1), s),
        None => mix(h, 0),
    }
}

fn fold_component(h0: u64, comp: &Component) -> u64 {
    let mut h = mix(h0, 0x10);
    let ct_str = comp.component_type.to_string();
    h = fold_str(h, &ct_str);
    h = fold_opt_str(h, comp.bom_ref.as_deref());
    h = fold_opt_str(h, comp.group.as_deref());
    h = fold_str(h, comp.name.as_ref());
    h = fold_opt_str(h, comp.version.as_deref());
    h = fold_opt_str(h, comp.purl.as_ref().map(|p| p.as_ref()));

    let hashes = comp.hashes.as_ref().map(|hs| hs.0.as_slice()).unwrap_or(&[]);
    h = mix(h, hashes.len() as u64);
    for ha in hashes {
        let alg_str = ha.alg.to_string();
        h = fold_str(fold_str(mix(h, 0x11), &alg_str), &ha.content.0);
    }

    let licenses = comp
        .licenses
        .as_ref()
        .map(|ls| ls.0.as_slice())
        .unwrap_or(&[]);
    h = mix(h, licenses.len() as u64);
    for lc in licenses {
        match lc {
            LicenseChoice::License(lic) => match &lic.license_identifier {
                LicenseIdentifier::SpdxId(id) => {
                    let s = id.to_string();
                    h = fold_str(mix(h, 0x12), &s);
                }
                LicenseIdentifier::Name(nm) => {
                    h = fold_str(mix(h, 0x13), nm.as_ref());
                }
            },
            LicenseChoice::Expression(expr) => {
                let s = expr.to_string();
                h = fold_str(mix(h, 0x14), &s);
            }
        }
    }

    let ext_refs = comp
        .external_references
        .as_ref()
        .map(|er| er.0.as_slice())
        .unwrap_or(&[]);
    h = mix(h, ext_refs.len() as u64);
    for er in ext_refs {
        let rt_str = er.external_reference_type.to_string();
        let url_str = er.url.to_string();
        h = fold_str(fold_str(mix(h, 0x15), &rt_str), &url_str);
    }

    let props = comp
        .properties
        .as_ref()
        .map(|ps| ps.0.as_slice())
        .unwrap_or(&[]);
    h = mix(h, props.len() as u64);
    for pr in props {
        h = fold_str(fold_str(mix(h, 0x16), &pr.name), pr.value.as_ref());
    }

    let subs = comp
        .components
        .as_ref()
        .map(|cs| cs.0.as_slice())
        .unwrap_or(&[]);
    h = mix(h, subs.len() as u64);
    for sub in subs {
        h = fold_component(h, sub);
    }

    h
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }
    let bom = match Bom::parse_from_json(data) {
        Ok(b) => b,
        Err(_) => return REJECTED,
    };

    let mut h = FNV_OFFSET;
    let sv_str = bom.spec_version.to_string();
    h = fold_str(mix(h, 0x01), &sv_str);
    h = fold_opt_str(mix(h, 0x02), bom.serial_number.as_ref().map(|u| u.0.as_str()));
    h = mix(mix(h, 0x03), bom.version as u64);

    h = mix(h, 0x04);
    match bom.metadata.as_ref().and_then(|m| m.component.as_ref()) {
        Some(mc) => {
            h = mix(h, 1);
            h = fold_component(h, mc);
        }
        None => {
            h = mix(h, 0);
        }
    }

    let comps = bom
        .components
        .as_ref()
        .map(|cs| cs.0.as_slice())
        .unwrap_or(&[]);
    h = mix(mix(h, 0x05), comps.len() as u64);
    for c in comps {
        h = fold_component(h, c);
    }

    let deps = bom
        .dependencies
        .as_ref()
        .map(|ds| ds.0.as_slice())
        .unwrap_or(&[]);
    h = mix(mix(h, 0x06), deps.len() as u64);
    for dep in deps {
        h = fold_str(mix(h, 0x17), &dep.dependency_ref);
        h = mix(h, dep.dependencies.len() as u64);
        for tgt in &dep.dependencies {
            h = fold_str(h, tgt);
        }
    }

    if h == REJECTED { h ^ 1 } else { h }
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
