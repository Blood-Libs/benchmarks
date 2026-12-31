use spargebra::algebra::{
    AggregateExpression, AggregateFunction, Expression, Function, GraphPattern, OrderExpression,
    PropertyPathExpression, QueryDataset,
};
use spargebra::term::{GroundTerm, Literal, NamedNodePattern, TermPattern, TriplePattern, Variable};
use spargebra::{Query, SparqlParser};

const P: u64 = 0x100000001b3;
const FNV0: u64 = 0xcbf29ce484222325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(P)
}

#[inline]
fn outer_step(h: u64, payload: u64, seed: u64, i: u64) -> u64 {
    h.wrapping_mul(P) ^ (payload ^ seed ^ i)
}

#[inline]
fn fold_bytes(mut h: u64, bytes: &[u8]) -> u64 {
    for &b in bytes {
        h = (h ^ (b as u64)).wrapping_mul(P);
    }
    h
}

#[inline]
fn fold_str(h: u64, s: &str) -> u64 {
    let b = s.as_bytes();
    fold_bytes(mix(h, b.len() as u64), b)
}

fn push_synth_var<'a>(synth: &mut Vec<&'a str>, name: &'a str) {
    if !synth.contains(&name) {
        synth.push(name);
    }
}

fn synth_var_index(synth: &[&str], name: &str) -> Option<u64> {
    synth.iter().position(|&s| s == name).map(|i| i as u64)
}

fn collect_expr_synth<'a>(e: &'a Expression, synth: &mut Vec<&'a str>) {
    match e {
        Expression::Exists(gp) => collect_pattern_synth(gp, synth),
        Expression::UnaryPlus(x) | Expression::UnaryMinus(x) | Expression::Not(x) => {
            collect_expr_synth(x, synth)
        }
        Expression::Or(l, r)
        | Expression::And(l, r)
        | Expression::Equal(l, r)
        | Expression::SameTerm(l, r)
        | Expression::Greater(l, r)
        | Expression::GreaterOrEqual(l, r)
        | Expression::Less(l, r)
        | Expression::LessOrEqual(l, r)
        | Expression::Add(l, r)
        | Expression::Subtract(l, r)
        | Expression::Multiply(l, r)
        | Expression::Divide(l, r) => {
            collect_expr_synth(l, synth);
            collect_expr_synth(r, synth);
        }
        Expression::In(expr, list) => {
            collect_expr_synth(expr, synth);
            for item in list {
                collect_expr_synth(item, synth);
            }
        }
        Expression::If(cond, then_expr, else_expr) => {
            collect_expr_synth(cond, synth);
            collect_expr_synth(then_expr, synth);
            collect_expr_synth(else_expr, synth);
        }
        Expression::Coalesce(args) | Expression::FunctionCall(_, args) => {
            for a in args {
                collect_expr_synth(a, synth);
            }
        }
        Expression::NamedNode(_) | Expression::Literal(_) | Expression::Variable(_) | Expression::Bound(_) => {}
    }
}

fn collect_pattern_synth<'a>(gp: &'a GraphPattern, synth: &mut Vec<&'a str>) {
    match gp {
        GraphPattern::Bgp { .. } | GraphPattern::Path { .. } | GraphPattern::Values { .. } => {}
        GraphPattern::Join { left, right }
        | GraphPattern::Union { left, right }
        | GraphPattern::Minus { left, right } => {
            collect_pattern_synth(left, synth);
            collect_pattern_synth(right, synth);
        }
        GraphPattern::LeftJoin {
            left,
            right,
            expression,
        } => {
            collect_pattern_synth(left, synth);
            collect_pattern_synth(right, synth);
            if let Some(e) = expression {
                collect_expr_synth(e, synth);
            }
        }
        GraphPattern::Filter { expr, inner } => {
            collect_expr_synth(expr, synth);
            collect_pattern_synth(inner, synth);
        }
        GraphPattern::Graph { inner, .. }
        | GraphPattern::Service { inner, .. }
        | GraphPattern::Project { inner, .. }
        | GraphPattern::Distinct { inner }
        | GraphPattern::Reduced { inner }
        | GraphPattern::Slice { inner, .. } => {
            collect_pattern_synth(inner, synth);
        }
        GraphPattern::Extend {
            inner, expression, ..
        } => {
            collect_expr_synth(expression, synth);
            collect_pattern_synth(inner, synth);
        }
        GraphPattern::OrderBy { inner, expression } => {
            for o in expression {
                match o {
                    OrderExpression::Asc(e) | OrderExpression::Desc(e) => {
                        collect_expr_synth(e, synth)
                    }
                }
            }
            collect_pattern_synth(inner, synth);
        }
        GraphPattern::Group {
            inner, aggregates, ..
        } => {
            for (v, agg) in aggregates {
                push_synth_var(synth, v.as_str());
                if let AggregateExpression::FunctionCall { expr, .. } = agg {
                    collect_expr_synth(expr, synth);
                }
            }
            collect_pattern_synth(inner, synth);
        }
    }
}

fn collect_describe_synth<'a>(gp: &'a GraphPattern, synth: &mut Vec<&'a str>) {
    match gp {
        GraphPattern::Slice { inner, .. }
        | GraphPattern::Project { inner, .. }
        | GraphPattern::OrderBy { inner, .. } => collect_describe_synth(inner, synth),
        GraphPattern::Extend {
            inner,
            variable,
            expression,
        } => {
            if matches!(expression, Expression::NamedNode(_)) {
                push_synth_var(synth, variable.as_str());
                collect_describe_synth(inner, synth);
            }
        }
        _ => {}
    }
}

fn fold_var(h: u64, v: &Variable, synth: &[&str]) -> u64 {
    match synth_var_index(synth, v.as_str()) {
        Some(idx) => mix(mix(h, 0x53), idx),
        None => fold_str(mix(h, 0x56), v.as_str()),
    }
}

fn fold_literal(h_in: u64, l: &Literal) -> u64 {
    let mut h = fold_str(mix(h_in, 0x4C), l.value());
    h = fold_str(h, l.datatype().as_str());
    match l.language() {
        Some(lang) => fold_str(mix(h, 1), lang),
        None => mix(h, 0),
    }
}

fn fold_ground_term(h: u64, gt: &GroundTerm) -> u64 {
    match gt {
        GroundTerm::NamedNode(n) => fold_str(mix(h, 1), n.as_str()),
        GroundTerm::Literal(l) => fold_literal(mix(h, 2), l),
    }
}

fn fold_nn_pattern(h: u64, p: &NamedNodePattern, synth: &[&str]) -> u64 {
    match p {
        NamedNodePattern::NamedNode(n) => fold_str(mix(h, 1), n.as_str()),
        NamedNodePattern::Variable(v) => fold_var(mix(h, 2), v, synth),
    }
}

fn fold_term_pattern(h: u64, t: &TermPattern, synth: &[&str]) -> u64 {
    match t {
        TermPattern::NamedNode(n) => fold_str(mix(h, 1), n.as_str()),
        TermPattern::BlankNode(_) => mix(h, 2),
        TermPattern::Literal(l) => fold_literal(mix(h, 3), l),
        TermPattern::Variable(v) => fold_var(mix(h, 4), v, synth),
    }
}

fn fold_triple_pattern(h_in: u64, tp: &TriplePattern, synth: &[&str]) -> u64 {
    let mut h = fold_term_pattern(h_in, &tp.subject, synth);
    h = fold_nn_pattern(h, &tp.predicate, synth);
    fold_term_pattern(h, &tp.object, synth)
}

fn fold_path(h_in: u64, path: &PropertyPathExpression) -> u64 {
    match path {
        PropertyPathExpression::NamedNode(n) => fold_str(mix(h_in, 1), n.as_str()),
        PropertyPathExpression::Reverse(p) => fold_path(mix(h_in, 2), p),
        PropertyPathExpression::Sequence(l, r) => fold_path(fold_path(mix(h_in, 3), l), r),
        PropertyPathExpression::Alternative(l, r) => fold_path(fold_path(mix(h_in, 4), l), r),
        PropertyPathExpression::ZeroOrMore(p) => fold_path(mix(h_in, 5), p),
        PropertyPathExpression::OneOrMore(p) => fold_path(mix(h_in, 6), p),
        PropertyPathExpression::ZeroOrOne(p) => fold_path(mix(h_in, 7), p),
        PropertyPathExpression::NegatedPropertySet(items) => {
            let mut h = mix(mix(h_in, 8), items.len() as u64);
            for n in items {
                h = fold_str(h, n.as_str());
            }
            h
        }
    }
}

fn fold_function(h: u64, f: &Function) -> u64 {
    match f {
        Function::Str => mix(h, 1),
        Function::Lang => mix(h, 2),
        Function::LangMatches => mix(h, 3),
        Function::Datatype => mix(h, 4),
        Function::Iri => mix(h, 5),
        Function::BNode => mix(h, 6),
        Function::Rand => mix(h, 7),
        Function::Abs => mix(h, 8),
        Function::Ceil => mix(h, 9),
        Function::Floor => mix(h, 10),
        Function::Round => mix(h, 11),
        Function::Concat => mix(h, 12),
        Function::SubStr => mix(h, 13),
        Function::StrLen => mix(h, 14),
        Function::Replace => mix(h, 15),
        Function::UCase => mix(h, 16),
        Function::LCase => mix(h, 17),
        Function::EncodeForUri => mix(h, 18),
        Function::Contains => mix(h, 19),
        Function::StrStarts => mix(h, 20),
        Function::StrEnds => mix(h, 21),
        Function::StrBefore => mix(h, 22),
        Function::StrAfter => mix(h, 23),
        Function::Year => mix(h, 24),
        Function::Month => mix(h, 25),
        Function::Day => mix(h, 26),
        Function::Hours => mix(h, 27),
        Function::Minutes => mix(h, 28),
        Function::Seconds => mix(h, 29),
        Function::Timezone => mix(h, 30),
        Function::Tz => mix(h, 31),
        Function::Now => mix(h, 32),
        Function::Uuid => mix(h, 33),
        Function::StrUuid => mix(h, 34),
        Function::Md5 => mix(h, 35),
        Function::Sha1 => mix(h, 36),
        Function::Sha256 => mix(h, 37),
        Function::Sha384 => mix(h, 38),
        Function::Sha512 => mix(h, 39),
        Function::StrLang => mix(h, 40),
        Function::StrDt => mix(h, 41),
        Function::IsIri => mix(h, 42),
        Function::IsBlank => mix(h, 43),
        Function::IsLiteral => mix(h, 44),
        Function::IsNumeric => mix(h, 45),
        Function::Regex => mix(h, 46),
        Function::Custom(n) => fold_str(mix(h, 47), n.as_str()),
    }
}

fn fold_expr(h_in: u64, e: &Expression, synth: &[&str]) -> u64 {
    match e {
        Expression::NamedNode(n) => fold_str(mix(h_in, 1), n.as_str()),
        Expression::Literal(l) => fold_literal(mix(h_in, 2), l),
        Expression::Variable(v) => fold_var(mix(h_in, 3), v, synth),
        Expression::Or(l, r) => fold_expr(fold_expr(mix(h_in, 4), l, synth), r, synth),
        Expression::And(l, r) => fold_expr(fold_expr(mix(h_in, 5), l, synth), r, synth),
        Expression::Equal(l, r) => fold_expr(fold_expr(mix(h_in, 6), l, synth), r, synth),
        Expression::SameTerm(l, r) => fold_expr(fold_expr(mix(h_in, 7), l, synth), r, synth),
        Expression::Greater(l, r) => fold_expr(fold_expr(mix(h_in, 8), l, synth), r, synth),
        Expression::GreaterOrEqual(l, r) => fold_expr(fold_expr(mix(h_in, 9), l, synth), r, synth),
        Expression::Less(l, r) => fold_expr(fold_expr(mix(h_in, 10), l, synth), r, synth),
        Expression::LessOrEqual(l, r) => fold_expr(fold_expr(mix(h_in, 11), l, synth), r, synth),
        Expression::In(expr, list) => {
            let mut h = fold_expr(mix(h_in, 12), expr, synth);
            h = mix(h, list.len() as u64);
            for item in list {
                h = fold_expr(h, item, synth);
            }
            h
        }
        Expression::Add(l, r) => fold_expr(fold_expr(mix(h_in, 13), l, synth), r, synth),
        Expression::Subtract(l, r) => fold_expr(fold_expr(mix(h_in, 14), l, synth), r, synth),
        Expression::Multiply(l, r) => fold_expr(fold_expr(mix(h_in, 15), l, synth), r, synth),
        Expression::Divide(l, r) => fold_expr(fold_expr(mix(h_in, 16), l, synth), r, synth),
        Expression::UnaryPlus(x) => fold_expr(mix(h_in, 17), x, synth),
        Expression::UnaryMinus(x) => fold_expr(mix(h_in, 18), x, synth),
        Expression::Not(x) => fold_expr(mix(h_in, 19), x, synth),
        Expression::Exists(gp) => fold_pattern(mix(h_in, 20), gp, synth),
        Expression::Bound(v) => fold_var(mix(h_in, 21), v, synth),
        Expression::If(cond, then_expr, else_expr) => {
            let mut h = fold_expr(mix(h_in, 22), cond, synth);
            h = fold_expr(h, then_expr, synth);
            fold_expr(h, else_expr, synth)
        }
        Expression::Coalesce(args) => {
            let mut h = mix(mix(h_in, 23), args.len() as u64);
            for a in args {
                h = fold_expr(h, a, synth);
            }
            h
        }
        Expression::FunctionCall(function, args) => {
            let mut h = fold_function(mix(h_in, 24), function);
            h = mix(h, args.len() as u64);
            for a in args {
                h = fold_expr(h, a, synth);
            }
            h
        }
    }
}

fn fold_aggregate(h_in: u64, agg: &AggregateExpression, synth: &[&str]) -> u64 {
    match agg {
        AggregateExpression::CountSolutions { distinct } => {
            mix(mix(h_in, 1), if *distinct { 1 } else { 0 })
        }
        AggregateExpression::FunctionCall {
            name,
            expr,
            distinct,
        } => {
            let mut h = mix(h_in, 2);
            h = match name {
                AggregateFunction::Count => mix(h, 1),
                AggregateFunction::Sum => mix(h, 2),
                AggregateFunction::Avg => mix(h, 3),
                AggregateFunction::Min => mix(h, 4),
                AggregateFunction::Max => mix(h, 5),
                AggregateFunction::GroupConcat { separator } => match separator {
                    Some(s) => fold_str(mix(mix(h, 6), 1), s),
                    None => mix(mix(h, 6), 0),
                },
                AggregateFunction::Sample => mix(h, 7),
                AggregateFunction::Custom(n) => fold_str(mix(h, 8), n.as_str()),
            };
            h = mix(h, if *distinct { 1 } else { 0 });
            fold_expr(h, expr, synth)
        }
    }
}

fn fold_pattern(h_in: u64, gp: &GraphPattern, synth: &[&str]) -> u64 {
    match gp {
        GraphPattern::Bgp { patterns } => {
            let mut h = mix(mix(h_in, 1), patterns.len() as u64);
            for tp in patterns {
                h = fold_triple_pattern(h, tp, synth);
            }
            h
        }
        GraphPattern::Path {
            subject,
            path,
            object,
        } => {
            let mut h = fold_term_pattern(mix(h_in, 2), subject, synth);
            h = fold_path(h, path);
            fold_term_pattern(h, object, synth)
        }
        GraphPattern::Join { left, right } => {
            fold_pattern(fold_pattern(mix(h_in, 3), left, synth), right, synth)
        }
        GraphPattern::LeftJoin {
            left,
            right,
            expression,
        } => {
            let h = fold_pattern(fold_pattern(mix(h_in, 4), left, synth), right, synth);
            match expression {
                Some(e) => fold_expr(mix(h, 1), e, synth),
                None => mix(h, 0),
            }
        }
        GraphPattern::Filter { expr, inner } => {
            fold_pattern(fold_expr(mix(h_in, 5), expr, synth), inner, synth)
        }
        GraphPattern::Union { left, right } => {
            fold_pattern(fold_pattern(mix(h_in, 6), left, synth), right, synth)
        }
        GraphPattern::Graph { name, inner } => {
            fold_pattern(fold_nn_pattern(mix(h_in, 7), name, synth), inner, synth)
        }
        GraphPattern::Extend {
            inner,
            variable,
            expression,
        } => {
            let mut h = fold_var(mix(h_in, 8), variable, synth);
            h = fold_expr(h, expression, synth);
            fold_pattern(h, inner, synth)
        }
        GraphPattern::Minus { left, right } => {
            fold_pattern(fold_pattern(mix(h_in, 9), left, synth), right, synth)
        }
        GraphPattern::Values {
            variables,
            bindings,
        } => {
            let mut h = mix(mix(h_in, 10), variables.len() as u64);
            for v in variables {
                h = fold_var(h, v, synth);
            }
            h = mix(h, bindings.len() as u64);
            for row in bindings {
                h = mix(h, row.len() as u64);
                for cell in row {
                    h = match cell {
                        Some(gt) => fold_ground_term(mix(h, 1), gt),
                        None => mix(h, 0),
                    };
                }
            }
            h
        }
        GraphPattern::OrderBy { inner, expression } => {
            let mut h = mix(mix(h_in, 11), expression.len() as u64);
            for o in expression {
                h = match o {
                    OrderExpression::Asc(e) => fold_expr(mix(h, 1), e, synth),
                    OrderExpression::Desc(e) => fold_expr(mix(h, 2), e, synth),
                };
            }
            fold_pattern(h, inner, synth)
        }
        GraphPattern::Project { inner, variables } => {
            let mut h = mix(mix(h_in, 12), variables.len() as u64);
            for v in variables {
                h = fold_var(h, v, synth);
            }
            fold_pattern(h, inner, synth)
        }
        GraphPattern::Distinct { inner } => fold_pattern(mix(h_in, 13), inner, synth),
        GraphPattern::Reduced { inner } => fold_pattern(mix(h_in, 14), inner, synth),
        GraphPattern::Slice {
            inner,
            start,
            length,
        } => {
            let mut h = mix(mix(h_in, 15), *start as u64);
            h = match length {
                Some(l) => mix(mix(h, 1), *l as u64),
                None => mix(h, 0),
            };
            fold_pattern(h, inner, synth)
        }
        GraphPattern::Group {
            inner,
            variables,
            aggregates,
        } => {
            let mut h = mix(mix(h_in, 16), variables.len() as u64);
            for v in variables {
                h = fold_var(h, v, synth);
            }
            h = mix(h, aggregates.len() as u64);
            for (v, agg) in aggregates {
                h = fold_var(h, v, synth);
                h = fold_aggregate(h, agg, synth);
            }
            fold_pattern(h, inner, synth)
        }
        GraphPattern::Service {
            name,
            inner,
            silent,
        } => {
            let mut h = mix(mix(h_in, 17), if *silent { 1 } else { 0 });
            h = fold_nn_pattern(h, name, synth);
            fold_pattern(h, inner, synth)
        }
    }
}

fn fold_dataset(h_in: u64, ds_opt: Option<&QueryDataset>) -> u64 {
    match ds_opt {
        None => mix(h_in, 0),
        Some(ds) => {
            let mut h = mix(mix(h_in, 1), ds.default.len() as u64);
            for g in &ds.default {
                h = fold_str(h, g.as_str());
            }
            match &ds.named {
                None => mix(h, 0),
                Some(named) => {
                    h = mix(mix(h, 1), named.len() as u64);
                    for g in named {
                        h = fold_str(h, g.as_str());
                    }
                    h
                }
            }
        }
    }
}

fn fold_base(h_in: u64, base_opt: Option<&str>) -> u64 {
    match base_opt {
        None => mix(h_in, 0),
        Some(b) => fold_str(mix(h_in, 1), b),
    }
}

fn fold_query(h_in: u64, q: &Query) -> u64 {
    let mut synth: Vec<&str> = Vec::new();
    match q {
        Query::Select {
            dataset,
            pattern,
            base_iri,
        } => {
            collect_pattern_synth(pattern, &mut synth);
            let mut h = mix(h_in, 1);
            h = fold_base(h, base_iri.as_ref().map(|b| b.as_str()));
            h = fold_dataset(h, dataset.as_ref());
            fold_pattern(h, pattern, &synth)
        }
        Query::Construct {
            template,
            dataset,
            pattern,
            base_iri,
        } => {
            collect_pattern_synth(pattern, &mut synth);
            let mut h = mix(h_in, 2);
            h = fold_base(h, base_iri.as_ref().map(|b| b.as_str()));
            h = fold_dataset(h, dataset.as_ref());
            h = mix(h, template.len() as u64);
            for tp in template {
                h = fold_triple_pattern(h, tp, &synth);
            }
            fold_pattern(h, pattern, &synth)
        }
        Query::Describe {
            dataset,
            pattern,
            base_iri,
        } => {
            collect_describe_synth(pattern, &mut synth);
            collect_pattern_synth(pattern, &mut synth);
            let mut h = mix(h_in, 3);
            h = fold_base(h, base_iri.as_ref().map(|b| b.as_str()));
            h = fold_dataset(h, dataset.as_ref());
            fold_pattern(h, pattern, &synth)
        }
        Query::Ask {
            dataset,
            pattern,
            base_iri,
        } => {
            collect_pattern_synth(pattern, &mut synth);
            let mut h = mix(h_in, 4);
            h = fold_base(h, base_iri.as_ref().map(|b| b.as_str()));
            h = fold_dataset(h, dataset.as_ref());
            fold_pattern(h, pattern, &synth)
        }
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 4 {
        return REJECTED;
    }
    let mut h = FNV0;
    let mut pos = 0usize;
    let mut count = 0u64;
    while pos < n {
        if pos + 4 > n {
            return REJECTED;
        }
        let qlen = u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
        pos += 4;
        if qlen == 0 || pos + qlen > n {
            return REJECTED;
        }
        let qstr = match std::str::from_utf8(&data[pos..pos + qlen]) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let parsed = match SparqlParser::new().parse_query(qstr) {
            Ok(q) => q,
            Err(_) => return REJECTED,
        };
        h = fold_query(h, &parsed);
        pos += qlen;
        count += 1;
    }
    if count == 0 {
        return REJECTED;
    }
    h = mix(h, count);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h = 0u64;
    let s = seed as u64;
    let n = iters as u64;
    for i in 0..n {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = outer_step(h, payload, s, i);
    }
    h
}
