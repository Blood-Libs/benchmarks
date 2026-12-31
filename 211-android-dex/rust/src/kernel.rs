use dex::DexReader;
use dex::code::ExceptionType;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(h0: u64, b: &[u8]) -> u64 {
    let mut h = mix(h0, b.len() as u64);
    for &byte in b {
        h = (h ^ (byte as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

fn one_call_opt(data: &[u8]) -> Option<u64> {
    let dex = DexReader::from_vec(data).ok()?;
    let hdr = dex.header();

    let mut h = FNV_OFFSET;
    h = mix(h, hdr.file_size() as u64);
    h = mix(h, hdr.checksum() as u64);
    h = mix(h, hdr.string_ids_size() as u64);
    h = mix(h, hdr.type_ids_size() as u64);
    h = mix(h, hdr.proto_ids_size() as u64);
    h = mix(h, hdr.field_ids_size() as u64);
    h = mix(h, hdr.method_ids_size() as u64);
    h = mix(h, hdr.class_defs_size() as u64);

    let mut class_count: u64 = 0;
    let mut total_fields: u64 = 0;
    let mut total_methods: u64 = 0;
    let mut total_insns: u64 = 0;
    let mut total_tries: u64 = 0;

    for class_res in dex.classes() {
        let cls = class_res.ok()?;
        h = fold_bytes(h, cls.jtype().type_descriptor().as_bytes());
        h = mix(h, cls.access_flags().bits() as u64);

        match cls.super_class() {
            Some(sup_id) => {
                let sup = dex.get_type(sup_id).ok()?;
                h = mix(h, 1);
                h = fold_bytes(h, sup.type_descriptor().as_bytes());
            }
            None => {
                h = mix(h, 0);
            }
        }

        match cls.source_file() {
            Some(sf) => {
                h = mix(h, 1);
                h = fold_bytes(h, sf.as_bytes());
            }
            None => {
                h = mix(h, 0);
            }
        }

        let ifaces = cls.interfaces();
        h = mix(h, ifaces.len() as u64);
        for iface in ifaces {
            h = fold_bytes(h, iface.type_descriptor().as_bytes());
        }

        let mut cls_fields: u64 = 0;
        for field in cls.fields() {
            h = mix(h, field.access_flags().bits());
            h = fold_bytes(h, field.name().as_bytes());
            h = fold_bytes(h, field.jtype().type_descriptor().as_bytes());
            cls_fields += 1;
        }
        h = mix(h, cls_fields);
        total_fields += cls_fields;

        let mut cls_methods: u64 = 0;
        for method in cls.methods() {
            h = mix(h, method.access_flags().bits());
            h = fold_bytes(h, method.name().as_bytes());
            h = fold_bytes(h, method.shorty().as_bytes());
            h = fold_bytes(h, method.return_type().type_descriptor().as_bytes());

            let params = method.params();
            h = mix(h, params.len() as u64);
            for p in params {
                h = fold_bytes(h, p.type_descriptor().as_bytes());
            }

            match method.code() {
                None => {
                    h = mix(h, 0);
                }
                Some(code) => {
                    h = mix(h, 1);
                    h = mix(h, code.registers_size() as u64);
                    h = mix(h, code.ins_size() as u64);
                    h = mix(h, code.outs_size() as u64);
                    let insns = code.insns();
                    h = mix(h, insns.len() as u64);
                    for &unit in insns {
                        h = mix(h, unit as u64);
                    }
                    total_insns += insns.len() as u64;

                    let tries = code.tries();
                    h = mix(h, tries.len() as u64);
                    for tr in tries.iter() {
                        h = mix(h, tr.start_addr() as u64);
                        h = mix(h, tr.insn_count() as u64);
                        let handlers = tr.catch_handlers();
                        h = mix(h, handlers.len() as u64);
                        for ch in handlers {
                            h = mix(h, ch.addr());
                            match ch.exception() {
                                ExceptionType::BaseException => {
                                    h = mix(h, 0);
                                }
                                ExceptionType::Ty(ty) => {
                                    h = mix(h, 1);
                                    h = fold_bytes(h, ty.type_descriptor().as_bytes());
                                }
                            }
                        }
                        total_tries += 1;
                    }
                }
            }
            cls_methods += 1;
        }
        h = mix(h, cls_methods);
        total_methods += cls_methods;
        class_count += 1;
    }

    if class_count == 0 || class_count != hdr.class_defs_size() as u64 {
        return None;
    }
    h = mix(h, class_count);
    h = mix(h, total_fields);
    h = mix(h, total_methods);
    h = mix(h, total_insns);
    h = mix(h, total_tries);
    Some(if h == REJECTED { h ^ 1 } else { h })
}

pub fn one_call(data: &[u8]) -> u64 {
    one_call_opt(data).unwrap_or(REJECTED)
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    for i in 0..iters {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ (seed as u64) ^ (i as u64));
    }
    h
}
