use std::collections::HashMap;

use oxrdf::{Literal, NamedOrBlankNode, Term};
use oxttl::TurtleParser;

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
fn hash_named_iri(iri: &str) -> u64 {
    let bs = iri.as_bytes();
    fold_bytes(mix(mix(FNV_OFFSET, 1), bs.len() as u64), bs)
}

#[inline]
fn hash_literal(lit: &Literal) -> u64 {
    let mut h = mix(FNV_OFFSET, 2);
    let vb = lit.value().as_bytes();
    h = fold_bytes(mix(h, vb.len() as u64), vb);
    if let Some(lang) = lit.language() {
        let lb = lang.as_bytes();
        h = fold_bytes(mix(mix(h, 1), lb.len() as u64), lb);
    } else {
        h = mix(h, 0);
    }
    let dt = lit.datatype().as_str().as_bytes();
    fold_bytes(mix(h, dt.len() as u64), dt)
}

#[inline]
fn hash_bnode_tag() -> u64 {
    mix(FNV_OFFSET, 3)
}

#[inline]
fn update_bnode_sig(map: &mut HashMap<String, u64>, label: &str, contrib: u64) {
    if let Some(cur) = map.get_mut(label) {
        *cur = cur.wrapping_add(contrib);
    } else {
        map.insert(label.to_owned(), contrib);
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 4 {
        return REJECTED;
    }

    let mut pos: usize = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut doc_count: u64 = 0;
    let mut total_triples: u64 = 0;
    let mut bnode_sigs: HashMap<String, u64> = HashMap::new();
    let bnode_tag = hash_bnode_tag();

    while pos < n {
        if pos + 4 > n {
            return REJECTED;
        }
        let doc_len =
            u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
        pos += 4;
        if doc_len == 0 || doc_len > n - pos {
            return REJECTED;
        }
        let doc = &data[pos..pos + doc_len];
        pos += doc_len;

        h = mix(h, doc_len as u64);
        bnode_sigs.clear();
        let mut doc_triples: u64 = 0;
        let mut triple_sum: u64 = 0;
        let mut triple_xor: u64 = 0;

        for res in TurtleParser::new().for_slice(doc) {
            let triple = match res {
                Ok(t) => t,
                Err(_) => return REJECTED,
            };

            let hp = hash_named_iri(triple.predicate.as_str());
            let hs = match &triple.subject {
                NamedOrBlankNode::NamedNode(nn) => hash_named_iri(nn.as_str()),
                NamedOrBlankNode::BlankNode(_) => bnode_tag,
            };
            let ho = match &triple.object {
                Term::NamedNode(nn) => hash_named_iri(nn.as_str()),
                Term::BlankNode(_) => bnode_tag,
                Term::Literal(lit) => hash_literal(lit),
            };

            let ht = mix(mix(mix(FNV_OFFSET, hs), hp), ho);
            triple_sum = triple_sum.wrapping_add(ht);
            triple_xor ^= ht;

            if let NamedOrBlankNode::BlankNode(sb) = &triple.subject {
                let contrib = mix(mix(mix(FNV_OFFSET, 0x11), hp), ho);
                update_bnode_sig(&mut bnode_sigs, sb.as_str(), contrib);
            }
            if let Term::BlankNode(ob) = &triple.object {
                let contrib = mix(mix(mix(FNV_OFFSET, 0x22), hs), hp);
                update_bnode_sig(&mut bnode_sigs, ob.as_str(), contrib);
            }
            doc_triples += 1;
        }

        let bnode_count = bnode_sigs.len() as u64;
        let mut bnode_sig_sum: u64 = 0;
        let mut bnode_sig_xor: u64 = 0;
        for &sig in bnode_sigs.values() {
            let m = mix(FNV_OFFSET, sig);
            bnode_sig_sum = bnode_sig_sum.wrapping_add(m);
            bnode_sig_xor ^= m;
        }

        h = mix(h, doc_triples);
        h = mix(h, bnode_count);
        h = mix(h, triple_sum);
        h = mix(h, triple_xor);
        h = mix(h, bnode_sig_sum);
        h = mix(h, bnode_sig_xor);
        doc_count += 1;
        total_triples += doc_triples;
    }

    if doc_count == 0 {
        return REJECTED;
    }
    mix(mix(h, doc_count), total_triples)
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
