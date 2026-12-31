use layout::gv::DotParser;
use layout::gv::parser::ast;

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

fn fold_node_id(h: u64, nid: &ast::NodeId) -> u64 {
    let acc = fold_str(h, &nid.name);
    match &nid.port {
        Some(p) => fold_str(mix(acc, 1), p),
        None => mix(acc, 0),
    }
}

fn fold_attrs(h: u64, attrs: &[(String, String)]) -> (u64, u64) {
    let n = attrs.len() as u64;
    let mut acc = mix(h, n);
    for (k, v) in attrs {
        acc = fold_str(acc, k);
        acc = fold_str(acc, v);
    }
    (acc, n)
}

fn fold_stmts(h: u64, stmts: &[ast::Stmt]) -> (u64, u64, u64) {
    let n = stmts.len() as u64;
    let mut acc = mix(h, n);
    let mut sc: u64 = 0;
    let mut ac: u64 = 0;

    for stmt in stmts {
        sc += 1;
        match stmt {
            ast::Stmt::Node(ns) => {
                acc = mix(acc, 1);
                acc = fold_node_id(acc, &ns.id);
                let (nh, na) = fold_attrs(acc, &ns.list.list);
                acc = nh;
                ac += na;
            }
            ast::Stmt::Edge(es) => {
                acc = mix(acc, 2);
                acc = fold_node_id(acc, &es.from);
                acc = mix(acc, es.to.len() as u64);
                for (target, ak) in &es.to {
                    let arrow_tag: u64 = match ak {
                        ast::ArrowKind::Arrow => 1,
                        ast::ArrowKind::Line => 2,
                    };
                    acc = mix(acc, arrow_tag);
                    acc = fold_node_id(acc, target);
                }
                let (nh, na) = fold_attrs(acc, &es.list.list);
                acc = nh;
                ac += na;
            }
            ast::Stmt::Attribute(a) => {
                acc = mix(acc, 3);
                let tt: u64 = match &a.target {
                    ast::AttrStmtTarget::Graph => 1,
                    ast::AttrStmtTarget::Node => 2,
                    ast::AttrStmtTarget::Edge => 3,
                };
                acc = mix(acc, tt);
                let (nh, na) = fold_attrs(acc, &a.list.list);
                acc = nh;
                ac += na;
            }
            ast::Stmt::SubGraph(sg) => {
                acc = mix(acc, 4);
                acc = fold_str(acc, &sg.name);
                let (nh, nsc, nac) = fold_stmts(acc, &sg.list.list);
                acc = nh;
                sc += nsc;
                ac += nac;
            }
        }
    }

    (acc, sc, ac)
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut doc_count: u64 = 0;
    let mut total_stmts: u64 = 0;
    let mut total_attrs: u64 = 0;

    for chunk in data.split(|&b| b == 0) {
        if chunk.is_empty() {
            return REJECTED;
        }
        let src = match core::str::from_utf8(chunk) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };

        let mut parser = DotParser::new(src);
        let g = match parser.process() {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };

        h = fold_str(h, &g.name);
        let (nh, sc, ac) = fold_stmts(h, &g.list.list);
        h = nh;
        total_stmts += sc;
        total_attrs += ac;
        doc_count += 1;
    }

    mix(mix(mix(h, doc_count), total_stmts), total_attrs)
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
