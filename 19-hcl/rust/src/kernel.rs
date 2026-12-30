use hcl::expr::{
    BinaryOperator, Expression, HeredocStripMode, ObjectKey, Operation, TemplateExpr,
    TraversalOperator, UnaryOperator,
};
use hcl::structure::{BlockLabel, Body, Structure};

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
    fold_bytes(h, s.as_bytes())
}

#[inline]
fn fold_opt_str(h: u64, s: Option<&str>) -> u64 {
    match s {
        Some(v) => mix(fold_str(h, v), 1),
        None => mix(h, 0),
    }
}

#[inline]
fn fold_unary_op(op: UnaryOperator) -> u64 {
    match op {
        UnaryOperator::Neg => 1,
        UnaryOperator::Not => 2,
    }
}

#[inline]
fn fold_binary_op(op: BinaryOperator) -> u64 {
    match op {
        BinaryOperator::Eq => 1,
        BinaryOperator::NotEq => 2,
        BinaryOperator::LessEq => 3,
        BinaryOperator::GreaterEq => 4,
        BinaryOperator::Less => 5,
        BinaryOperator::Greater => 6,
        BinaryOperator::Plus => 7,
        BinaryOperator::Minus => 8,
        BinaryOperator::Mul => 9,
        BinaryOperator::Div => 10,
        BinaryOperator::Mod => 11,
        BinaryOperator::And => 12,
        BinaryOperator::Or => 13,
    }
}

fn fold_expr(h0: u64, expr: &Expression) -> u64 {
    match expr {
        Expression::Null => mix(h0, 1),
        Expression::Bool(value) => mix(mix(h0, 2), if *value { 1 } else { 0 }),
        Expression::Number(num) => {
            if let Some(i) = num.as_i64() {
                if i < 0 {
                    mix(mix(h0, 30), i.unsigned_abs())
                } else {
                    mix(mix(h0, 31), i as u64)
                }
            } else if let Some(u) = num.as_u64() {
                mix(mix(h0, 31), u)
            } else if let Some(f) = num.as_f64() {
                mix(mix(h0, 4), f.to_bits())
            } else {
                mix(h0, 4)
            }
        }
        Expression::String(value) => fold_str(mix(h0, 5), value.as_str()),
        Expression::TemplateExpr(tmpl) => match tmpl.as_ref() {
            TemplateExpr::QuotedString(_) => mix(h0, 6),
            TemplateExpr::Heredoc(hd) => {
                let mut h = mix(h0, 7);
                h = fold_str(h, hd.delimiter.as_str());
                mix(h, if hd.strip == HeredocStripMode::Indent { 1 } else { 0 })
            }
        },
        Expression::Array(items) => {
            let mut h = mix(mix(h0, 8), items.len() as u64);
            for item in items {
                h = fold_expr(h, item);
            }
            h
        }
        Expression::Object(entries) => {
            let mut h = mix(mix(h0, 9), entries.len() as u64);
            for (k, v) in entries.iter() {
                match k {
                    ObjectKey::Identifier(id) => h = fold_str(mix(h, 1), id.as_str()),
                    ObjectKey::Expression(ke) => h = fold_expr(mix(h, 2), ke),
                    _ => h = mix(h, 99),
                }
                h = fold_expr(h, v);
            }
            h
        }
        Expression::Variable(var) => fold_str(mix(h0, 10), var.as_str()),
        Expression::Traversal(trav) => {
            let mut h = mix(h0, 11);
            h = fold_expr(h, &trav.expr);
            h = mix(h, trav.operators.len() as u64);
            for op in &trav.operators {
                match op {
                    TraversalOperator::GetAttr(attr) => h = fold_str(mix(h, 1), attr.as_str()),
                    TraversalOperator::Index(idx_expr) => h = fold_expr(mix(h, 2), idx_expr),
                    TraversalOperator::LegacyIndex(idx) => h = mix(mix(h, 3), *idx),
                    TraversalOperator::AttrSplat => h = mix(h, 4),
                    TraversalOperator::FullSplat => h = mix(h, 5),
                }
            }
            h
        }
        Expression::FuncCall(fc) => {
            let mut h = mix(h0, 12);
            h = mix(h, fc.name.namespace.len() as u64);
            for ns in &fc.name.namespace {
                h = fold_str(h, ns.as_str());
            }
            h = fold_str(h, fc.name.name.as_str());
            h = mix(h, if fc.expand_final { 1 } else { 0 });
            h = mix(h, fc.args.len() as u64);
            for arg in &fc.args {
                h = fold_expr(h, arg);
            }
            h
        }
        Expression::Parenthesis(inner) => fold_expr(mix(h0, 13), inner),
        Expression::Conditional(cond) => {
            let mut h = mix(h0, 14);
            h = fold_expr(h, &cond.cond_expr);
            h = fold_expr(h, &cond.true_expr);
            fold_expr(h, &cond.false_expr)
        }
        Expression::Operation(op) => match op.as_ref() {
            Operation::Unary(u) => {
                let h = mix(mix(h0, 15), fold_unary_op(u.operator));
                fold_expr(h, &u.expr)
            }
            Operation::Binary(b) => {
                let mut h = mix(mix(h0, 16), fold_binary_op(b.operator));
                h = fold_expr(h, &b.lhs_expr);
                fold_expr(h, &b.rhs_expr)
            }
        },
        Expression::ForExpr(f) => {
            let mut h = mix(h0, 17);
            h = fold_opt_str(h, f.key_var.as_deref());
            h = fold_str(h, f.value_var.as_str());
            h = fold_expr(h, &f.collection_expr);
            match &f.key_expr {
                Some(ke) => h = fold_expr(mix(h, 1), ke),
                None => h = mix(h, 0),
            }
            h = fold_expr(h, &f.value_expr);
            h = mix(h, if f.grouping { 1 } else { 0 });
            match &f.cond_expr {
                Some(ce) => h = fold_expr(mix(h, 1), ce),
                None => h = mix(h, 0),
            }
            h
        }
        _ => mix(h0, 99),
    }
}

fn fold_body(h0: u64, body: &Body) -> u64 {
    let mut h = mix(h0, body.0.len() as u64);
    let mut attr_count: u64 = 0;
    let mut block_count: u64 = 0;
    for item in &body.0 {
        match item {
            Structure::Attribute(attr) => {
                attr_count += 1;
                h = mix(h, 1);
                h = fold_str(h, attr.key());
                h = fold_expr(h, attr.expr());
            }
            Structure::Block(blk) => {
                block_count += 1;
                h = mix(h, 2);
                h = fold_str(h, blk.identifier());
                h = mix(h, blk.labels().len() as u64);
                for lbl in blk.labels() {
                    match lbl {
                        BlockLabel::Identifier(id) => h = fold_str(mix(h, 1), id.as_str()),
                        BlockLabel::String(s) => h = fold_str(mix(h, 2), s.as_str()),
                    }
                }
                h = fold_body(h, blk.body());
            }
        }
    }
    h = mix(h, attr_count);
    mix(h, block_count)
}

pub fn one_call(data: &[u8]) -> u64 {
    let mut h = FNV_OFFSET;
    let mut doc_count: u64 = 0;

    for raw in data.split(|&b| b == 0x1e) {
        if raw.is_empty() {
            continue;
        }
        let src = match std::str::from_utf8(raw) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let body = match hcl::parse(src) {
            Ok(b) => b,
            Err(_) => return REJECTED,
        };
        h = fold_body(h, &body);
        doc_count += 1;
    }

    if doc_count == 0 {
        return REJECTED;
    }
    mix(h, doc_count)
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
