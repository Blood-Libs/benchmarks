use std::io::Cursor;

use osmpbf::{BlobDecode, BlobReader, Element, RelMemberType};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn mix_bytes(mut h: u64, bytes: &[u8]) -> u64 {
    h = mix(h, bytes.len() as u64);
    for &b in bytes {
        h = mix(h, b as u64);
    }
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.len() < 4 {
        return REJECTED;
    }

    let reader = BlobReader::new(Cursor::new(data));
    let mut h: u64 = FNV_OFFSET;
    let mut header_count: u64 = 0;
    let mut block_count: u64 = 0;
    let mut elem_count: u64 = 0;

    for blob_res in reader {
        let blob = match blob_res {
            Ok(b) => b,
            Err(_) => return REJECTED,
        };
        match blob.decode() {
            Ok(BlobDecode::OsmHeader(header)) => {
                header_count += 1;
                if let Some(bb) = header.bbox() {
                    h = mix(h, 1);
                    h = mix(h, bb.left.to_bits());
                    h = mix(h, bb.right.to_bits());
                    h = mix(h, bb.top.to_bits());
                    h = mix(h, bb.bottom.to_bits());
                } else {
                    h = mix(h, 0);
                }

                let reqs = header.required_features();
                h = mix(h, reqs.len() as u64);
                for s in reqs {
                    h = mix_bytes(h, s.as_bytes());
                }

                let opts = header.optional_features();
                h = mix(h, opts.len() as u64);
                for s in opts {
                    h = mix_bytes(h, s.as_bytes());
                }

                if let Some(wp) = header.writing_program() {
                    h = mix(h, 1);
                    h = mix_bytes(h, wp.as_bytes());
                } else {
                    h = mix(h, 0);
                }
            }
            Ok(BlobDecode::OsmData(block)) => {
                block_count += 1;
                for elem in block.elements() {
                    match elem {
                        Element::DenseNode(dn) => {
                            h = mix(h, 1);
                            h = mix(h, dn.id() as u64);
                            h = mix(h, dn.nano_lat() as u64);
                            h = mix(h, dn.nano_lon() as u64);
                            for (k, v) in dn.tags() {
                                h = mix(h, 1);
                                h = mix_bytes(h, k.as_bytes());
                                h = mix_bytes(h, v.as_bytes());
                            }
                            h = mix(h, 0);
                            elem_count += 1;
                        }
                        Element::Node(nd) => {
                            h = mix(h, 2);
                            h = mix(h, nd.id() as u64);
                            h = mix(h, nd.nano_lat() as u64);
                            h = mix(h, nd.nano_lon() as u64);
                            for (k, v) in nd.tags() {
                                h = mix(h, 1);
                                h = mix_bytes(h, k.as_bytes());
                                h = mix_bytes(h, v.as_bytes());
                            }
                            h = mix(h, 0);
                            elem_count += 1;
                        }
                        Element::Way(wy) => {
                            h = mix(h, 3);
                            h = mix(h, wy.id() as u64);
                            for r in wy.refs() {
                                h = mix(h, 1);
                                h = mix(h, r as u64);
                            }
                            h = mix(h, 0);
                            for (k, v) in wy.tags() {
                                h = mix(h, 1);
                                h = mix_bytes(h, k.as_bytes());
                                h = mix_bytes(h, v.as_bytes());
                            }
                            h = mix(h, 0);
                            elem_count += 1;
                        }
                        Element::Relation(rl) => {
                            h = mix(h, 4);
                            h = mix(h, rl.id() as u64);
                            for mem in rl.members() {
                                let role = match mem.role() {
                                    Ok(s) => s,
                                    Err(_) => return REJECTED,
                                };
                                let mt = match mem.member_type {
                                    RelMemberType::Node => 0u64,
                                    RelMemberType::Way => 1u64,
                                    RelMemberType::Relation => 2u64,
                                };
                                h = mix(h, 1);
                                h = mix(h, mem.member_id as u64);
                                h = mix(h, mt);
                                h = mix_bytes(h, role.as_bytes());
                            }
                            h = mix(h, 0);
                            for (k, v) in rl.tags() {
                                h = mix(h, 1);
                                h = mix_bytes(h, k.as_bytes());
                                h = mix_bytes(h, v.as_bytes());
                            }
                            h = mix(h, 0);
                            elem_count += 1;
                        }
                    }
                }
            }
            Ok(BlobDecode::Unknown(_)) => {}
            Err(_) => return REJECTED,
        }
    }

    if header_count == 0 || elem_count == 0 {
        return REJECTED;
    }
    h = mix(h, header_count);
    h = mix(h, block_count);
    h = mix(h, elem_count);
    if h == REJECTED { h ^ 1 } else { h }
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
