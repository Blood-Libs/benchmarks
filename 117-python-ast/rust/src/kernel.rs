use rustpython_parser::ast::{
    self, Alias, Arg, ArgWithDefault, Arguments, BoolOp, CmpOp, Comprehension, Constant,
    ConversionFlag, ExceptHandler, Expr, ExprContext, Keyword, Operator, Pattern, Ranged, Stmt,
    UnaryOp, WithItem,
};
use rustpython_parser::{Mode, parse};

const P: u64 = 0x100000001b3;
const FNV0: u64 = 0xcbf29ce484222325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(P)
}

#[inline(always)]
fn fold_bytes(mut h: u64, bs: &[u8]) -> u64 {
    for &b in bs {
        h = mix(h, b as u64);
    }
    h
}

#[inline(always)]
fn fold_str(h: u64, s: &str) -> u64 {
    let bs = s.as_bytes();
    fold_bytes(mix(h, bs.len() as u64), bs)
}

#[inline(always)]
fn fold_opt_str(h: u64, opt: Option<&str>) -> u64 {
    match opt {
        Some(s) => fold_str(mix(h, 1), s),
        None => mix(h, 0),
    }
}

#[inline(always)]
fn fold_span(h: u64, start: u32, end: u32) -> u64 {
    mix(mix(h, start as u64), end as u64)
}

#[inline(always)]
fn op_tag(op: Operator) -> u64 {
    match op {
        Operator::Add => 1,
        Operator::Sub => 2,
        Operator::Mult => 3,
        Operator::MatMult => 4,
        Operator::Div => 5,
        Operator::Mod => 6,
        Operator::Pow => 7,
        Operator::LShift => 8,
        Operator::RShift => 9,
        Operator::BitOr => 10,
        Operator::BitXor => 11,
        Operator::BitAnd => 12,
        Operator::FloorDiv => 13,
    }
}

#[inline(always)]
fn unary_tag(op: UnaryOp) -> u64 {
    match op {
        UnaryOp::Invert => 1,
        UnaryOp::Not => 2,
        UnaryOp::UAdd => 3,
        UnaryOp::USub => 4,
    }
}

#[inline(always)]
fn boolop_tag(op: BoolOp) -> u64 {
    match op {
        BoolOp::And => 1,
        BoolOp::Or => 2,
    }
}

#[inline(always)]
fn cmpop_tag(op: CmpOp) -> u64 {
    match op {
        CmpOp::Eq => 1,
        CmpOp::NotEq => 2,
        CmpOp::Lt => 3,
        CmpOp::LtE => 4,
        CmpOp::Gt => 5,
        CmpOp::GtE => 6,
        CmpOp::Is => 7,
        CmpOp::IsNot => 8,
        CmpOp::In => 9,
        CmpOp::NotIn => 10,
    }
}

#[inline(always)]
fn conv_tag(c: ConversionFlag) -> u64 {
    match c {
        ConversionFlag::None => 0,
        ConversionFlag::Str => 1,
        ConversionFlag::Repr => 2,
        ConversionFlag::Ascii => 3,
    }
}

#[inline(always)]
fn ctx_tag(c: ExprContext) -> u64 {
    match c {
        ExprContext::Load => 1,
        ExprContext::Store => 2,
        ExprContext::Del => 3,
    }
}

fn fold_constant(h_in: u64, c: &Constant) -> u64 {
    match c {
        Constant::None => mix(h_in, 1),
        Constant::Bool(b) => mix(mix(h_in, 2), if *b { 1 } else { 0 }),
        Constant::Int(bi) => {
            let v = bi.iter_u64_digits().next().unwrap_or(0);
            mix(mix(h_in, 3), v)
        }
        Constant::Float(f) => mix(mix(h_in, 4), f.to_bits()),
        Constant::Complex { real, imag } => {
            mix(mix(mix(h_in, 5), real.to_bits()), imag.to_bits())
        }
        Constant::Str(s) => fold_str(mix(h_in, 6), s.as_str()),
        Constant::Bytes(bs) => fold_bytes(mix(mix(h_in, 7), bs.len() as u64), bs.as_slice()),
        Constant::Ellipsis => mix(h_in, 8),
        Constant::Tuple(elts) => {
            let mut h = mix(mix(h_in, 9), elts.len() as u64);
            for e in elts {
                h = fold_constant(h, e);
            }
            h
        }
    }
}

#[inline(always)]
fn fold_opt_expr(h: u64, opt: Option<&Expr>) -> u64 {
    match opt {
        Some(e) => fold_expr(mix(h, 1), e),
        None => mix(h, 0),
    }
}

fn fold_arg(h_in: u64, a: &Arg) -> u64 {
    let h = fold_str(h_in, a.arg.as_str());
    fold_opt_expr(h, a.annotation.as_deref())
}

fn fold_arg_with_default(h_in: u64, a: &ArgWithDefault) -> u64 {
    let h = fold_arg(h_in, &a.def);
    fold_opt_expr(h, a.default.as_deref())
}

fn fold_arguments(h_in: u64, args: &Arguments) -> u64 {
    let mut h = mix(h_in, args.posonlyargs.len() as u64);
    for a in &args.posonlyargs {
        h = fold_arg_with_default(h, a);
    }
    h = mix(h, args.args.len() as u64);
    for a in &args.args {
        h = fold_arg_with_default(h, a);
    }
    h = match args.vararg.as_deref() {
        Some(va) => fold_arg(mix(h, 1), va),
        None => mix(h, 0),
    };
    h = mix(h, args.kwonlyargs.len() as u64);
    for a in &args.kwonlyargs {
        h = fold_arg_with_default(h, a);
    }
    match args.kwarg.as_deref() {
        Some(kw) => fold_arg(mix(h, 1), kw),
        None => mix(h, 0),
    }
}

fn fold_comprehensions(h_in: u64, gens: &[Comprehension]) -> u64 {
    let mut h = mix(h_in, gens.len() as u64);
    for g in gens {
        h = mix(h, if g.is_async { 1 } else { 0 });
        h = fold_expr(h, &g.target);
        h = fold_expr(h, &g.iter);
        h = mix(h, g.ifs.len() as u64);
        for cond in &g.ifs {
            h = fold_expr(h, cond);
        }
    }
    h
}

fn fold_keywords(h_in: u64, kws: &[Keyword]) -> u64 {
    let mut h = mix(h_in, kws.len() as u64);
    for kw in kws {
        h = fold_opt_str(h, kw.arg.as_deref());
        h = fold_expr(h, &kw.value);
    }
    h
}

fn fold_expr(h_in: u64, expr: &Expr) -> u64 {
    match expr {
        Expr::BoolOp(e) => {
            let mut h = mix(mix(mix(h_in, 1), boolop_tag(e.op)), e.values.len() as u64);
            for v in &e.values {
                h = fold_expr(h, v);
            }
            h
        }
        Expr::NamedExpr(e) => {
            let h = mix(h_in, 2);
            fold_expr(fold_expr(h, &e.target), &e.value)
        }
        Expr::BinOp(e) => {
            let h = mix(mix(h_in, 3), op_tag(e.op));
            fold_expr(fold_expr(h, &e.left), &e.right)
        }
        Expr::UnaryOp(e) => {
            let h = mix(mix(h_in, 4), unary_tag(e.op));
            fold_expr(h, &e.operand)
        }
        Expr::Lambda(e) => {
            let h = fold_arguments(mix(h_in, 5), &e.args);
            fold_expr(h, &e.body)
        }
        Expr::IfExp(e) => {
            let h = mix(h_in, 6);
            fold_expr(fold_expr(fold_expr(h, &e.test), &e.body), &e.orelse)
        }
        Expr::Dict(e) => {
            let mut h = mix(mix(h_in, 7), e.keys.len() as u64);
            for k in &e.keys {
                h = fold_opt_expr(h, k.as_ref());
            }
            h = mix(h, e.values.len() as u64);
            for v in &e.values {
                h = fold_expr(h, v);
            }
            h
        }
        Expr::Set(e) => {
            let mut h = mix(mix(h_in, 8), e.elts.len() as u64);
            for el in &e.elts {
                h = fold_expr(h, el);
            }
            h
        }
        Expr::ListComp(e) => {
            let h = fold_expr(mix(h_in, 9), &e.elt);
            fold_comprehensions(h, &e.generators)
        }
        Expr::SetComp(e) => {
            let h = fold_expr(mix(h_in, 10), &e.elt);
            fold_comprehensions(h, &e.generators)
        }
        Expr::DictComp(e) => {
            let h = fold_expr(fold_expr(mix(h_in, 11), &e.key), &e.value);
            fold_comprehensions(h, &e.generators)
        }
        Expr::GeneratorExp(e) => {
            let h = fold_expr(mix(h_in, 12), &e.elt);
            fold_comprehensions(h, &e.generators)
        }
        Expr::Await(e) => fold_expr(mix(h_in, 13), &e.value),
        Expr::Yield(e) => fold_opt_expr(mix(h_in, 14), e.value.as_deref()),
        Expr::YieldFrom(e) => fold_expr(mix(h_in, 15), &e.value),
        Expr::Compare(e) => {
            let mut h = fold_expr(mix(h_in, 16), &e.left);
            h = mix(h, e.ops.len() as u64);
            for &op in &e.ops {
                h = mix(h, cmpop_tag(op));
            }
            h = mix(h, e.comparators.len() as u64);
            for c in &e.comparators {
                h = fold_expr(h, c);
            }
            h
        }
        Expr::Call(e) => {
            let mut h = fold_expr(mix(h_in, 17), &e.func);
            h = mix(h, e.args.len() as u64);
            for a in &e.args {
                h = fold_expr(h, a);
            }
            fold_keywords(h, &e.keywords)
        }
        Expr::FormattedValue(e) => {
            let h = mix(mix(h_in, 18), conv_tag(e.conversion));
            let h = fold_expr(h, &e.value);
            fold_opt_expr(h, e.format_spec.as_deref())
        }
        Expr::JoinedStr(e) => {
            let mut h = mix(mix(h_in, 19), e.values.len() as u64);
            for v in &e.values {
                h = fold_expr(h, v);
            }
            h
        }
        Expr::Constant(e) => fold_constant(mix(h_in, 20), &e.value),
        Expr::Attribute(e) => {
            let h = fold_expr(mix(h_in, 21), &e.value);
            mix(fold_str(h, e.attr.as_str()), ctx_tag(e.ctx))
        }
        Expr::Subscript(e) => {
            let h = fold_expr(mix(h_in, 22), &e.value);
            mix(fold_expr(h, &e.slice), ctx_tag(e.ctx))
        }
        Expr::Starred(e) => mix(fold_expr(mix(h_in, 23), &e.value), ctx_tag(e.ctx)),
        Expr::Name(e) => mix(fold_str(mix(h_in, 24), e.id.as_str()), ctx_tag(e.ctx)),
        Expr::List(e) => {
            let mut h = mix(mix(h_in, 25), e.elts.len() as u64);
            for el in &e.elts {
                h = fold_expr(h, el);
            }
            mix(h, ctx_tag(e.ctx))
        }
        Expr::Tuple(e) => {
            let mut h = mix(mix(h_in, 26), e.elts.len() as u64);
            for el in &e.elts {
                h = fold_expr(h, el);
            }
            mix(h, ctx_tag(e.ctx))
        }
        Expr::Slice(e) => {
            let h = mix(h_in, 27);
            fold_opt_expr(
                fold_opt_expr(fold_opt_expr(h, e.lower.as_deref()), e.upper.as_deref()),
                e.step.as_deref(),
            )
        }
    }
}

fn fold_pattern(h_in: u64, pat: &Pattern) -> u64 {
    match pat {
        Pattern::MatchValue(p) => fold_expr(mix(h_in, 1), &p.value),
        Pattern::MatchSingleton(p) => fold_constant(mix(h_in, 2), &p.value),
        Pattern::MatchSequence(p) => {
            let mut h = mix(mix(h_in, 3), p.patterns.len() as u64);
            for sub in &p.patterns {
                h = fold_pattern(h, sub);
            }
            h
        }
        Pattern::MatchMapping(p) => {
            let mut h = mix(mix(h_in, 4), p.keys.len() as u64);
            for k in &p.keys {
                h = fold_expr(h, k);
            }
            h = mix(h, p.patterns.len() as u64);
            for sub in &p.patterns {
                h = fold_pattern(h, sub);
            }
            fold_opt_str(h, p.rest.as_deref())
        }
        Pattern::MatchClass(p) => {
            let mut h = fold_expr(mix(h_in, 5), &p.cls);
            h = mix(h, p.patterns.len() as u64);
            for sub in &p.patterns {
                h = fold_pattern(h, sub);
            }
            h = mix(h, p.kwd_attrs.len() as u64);
            for a in &p.kwd_attrs {
                h = fold_str(h, a.as_str());
            }
            h = mix(h, p.kwd_patterns.len() as u64);
            for kp in &p.kwd_patterns {
                h = fold_pattern(h, kp);
            }
            h
        }
        Pattern::MatchStar(p) => fold_opt_str(mix(h_in, 6), p.name.as_deref()),
        Pattern::MatchAs(p) => {
            let mut h = mix(h_in, 7);
            h = match p.pattern.as_deref() {
                Some(sub) => fold_pattern(mix(h, 1), sub),
                None => mix(h, 0),
            };
            fold_opt_str(h, p.name.as_deref())
        }
        Pattern::MatchOr(p) => {
            let mut h = mix(mix(h_in, 8), p.patterns.len() as u64);
            for sub in &p.patterns {
                h = fold_pattern(h, sub);
            }
            h
        }
    }
}

fn fold_stmts(h_in: u64, stmts: &[Stmt]) -> u64 {
    let mut h = mix(h_in, stmts.len() as u64);
    for st in stmts {
        h = fold_stmt(h, st);
    }
    h
}

fn fold_aliases(h_in: u64, names: &[Alias]) -> u64 {
    let mut h = mix(h_in, names.len() as u64);
    for al in names {
        h = fold_opt_str(fold_str(h, al.name.as_str()), al.asname.as_deref());
    }
    h
}

fn fold_with_items(h_in: u64, items: &[WithItem]) -> u64 {
    let mut h = mix(h_in, items.len() as u64);
    for it in items {
        h = fold_opt_expr(fold_expr(h, &it.context_expr), it.optional_vars.as_deref());
    }
    h
}

fn fold_handlers(h_in: u64, handlers: &[ExceptHandler]) -> u64 {
    let mut h = mix(h_in, handlers.len() as u64);
    for eh in handlers {
        let ExceptHandler::ExceptHandler(inner) = eh;
        h = fold_opt_expr(h, inner.type_.as_deref());
        h = fold_opt_str(h, inner.name.as_deref());
        h = fold_stmts(h, &inner.body);
    }
    h
}

fn fold_stmt(h_in: u64, stmt: &Stmt) -> u64 {
    let r = stmt.range();
    let mut h = fold_span(h_in, r.start().to_u32(), r.end().to_u32());
    match stmt {
        Stmt::FunctionDef(s) => {
            h = fold_str(mix(h, 1), s.name.as_str());
            h = mix(h, s.decorator_list.len() as u64);
            for d in &s.decorator_list {
                h = fold_expr(h, d);
            }
            h = fold_arguments(h, &s.args);
            h = fold_opt_expr(h, s.returns.as_deref());
            fold_stmts(h, &s.body)
        }
        Stmt::AsyncFunctionDef(s) => {
            h = fold_str(mix(h, 2), s.name.as_str());
            h = mix(h, s.decorator_list.len() as u64);
            for d in &s.decorator_list {
                h = fold_expr(h, d);
            }
            h = fold_arguments(h, &s.args);
            h = fold_opt_expr(h, s.returns.as_deref());
            fold_stmts(h, &s.body)
        }
        Stmt::ClassDef(s) => {
            h = fold_str(mix(h, 3), s.name.as_str());
            h = mix(h, s.decorator_list.len() as u64);
            for d in &s.decorator_list {
                h = fold_expr(h, d);
            }
            h = mix(h, s.bases.len() as u64);
            for b in &s.bases {
                h = fold_expr(h, b);
            }
            h = fold_keywords(h, &s.keywords);
            fold_stmts(h, &s.body)
        }
        Stmt::Return(s) => fold_opt_expr(mix(h, 4), s.value.as_deref()),
        Stmt::Delete(s) => {
            h = mix(mix(h, 5), s.targets.len() as u64);
            for t in &s.targets {
                h = fold_expr(h, t);
            }
            h
        }
        Stmt::Assign(s) => {
            h = mix(mix(h, 6), s.targets.len() as u64);
            for t in &s.targets {
                h = fold_expr(h, t);
            }
            fold_expr(h, &s.value)
        }
        Stmt::TypeAlias(s) => fold_expr(fold_expr(mix(h, 7), &s.name), &s.value),
        Stmt::AugAssign(s) => {
            h = mix(mix(h, 8), op_tag(s.op));
            fold_expr(fold_expr(h, &s.target), &s.value)
        }
        Stmt::AnnAssign(s) => {
            h = mix(mix(h, 9), if s.simple { 1 } else { 0 });
            h = fold_expr(h, &s.target);
            h = fold_expr(h, &s.annotation);
            fold_opt_expr(h, s.value.as_deref())
        }
        Stmt::For(s) => {
            h = fold_expr(fold_expr(mix(h, 10), &s.target), &s.iter);
            fold_stmts(fold_stmts(h, &s.body), &s.orelse)
        }
        Stmt::AsyncFor(s) => {
            h = fold_expr(fold_expr(mix(h, 11), &s.target), &s.iter);
            fold_stmts(fold_stmts(h, &s.body), &s.orelse)
        }
        Stmt::While(s) => {
            h = fold_expr(mix(h, 12), &s.test);
            fold_stmts(fold_stmts(h, &s.body), &s.orelse)
        }
        Stmt::If(s) => {
            h = fold_expr(mix(h, 13), &s.test);
            fold_stmts(fold_stmts(h, &s.body), &s.orelse)
        }
        Stmt::With(s) => fold_stmts(fold_with_items(mix(h, 14), &s.items), &s.body),
        Stmt::AsyncWith(s) => fold_stmts(fold_with_items(mix(h, 15), &s.items), &s.body),
        Stmt::Match(s) => {
            h = fold_expr(mix(h, 16), &s.subject);
            h = mix(h, s.cases.len() as u64);
            for c in &s.cases {
                h = fold_pattern(h, &c.pattern);
                h = fold_opt_expr(h, c.guard.as_deref());
                h = fold_stmts(h, &c.body);
            }
            h
        }
        Stmt::Raise(s) => {
            fold_opt_expr(fold_opt_expr(mix(h, 17), s.exc.as_deref()), s.cause.as_deref())
        }
        Stmt::Try(s) => {
            h = fold_stmts(mix(h, 18), &s.body);
            h = fold_handlers(h, &s.handlers);
            fold_stmts(fold_stmts(h, &s.orelse), &s.finalbody)
        }
        Stmt::TryStar(s) => {
            h = fold_stmts(mix(h, 19), &s.body);
            h = fold_handlers(h, &s.handlers);
            fold_stmts(fold_stmts(h, &s.orelse), &s.finalbody)
        }
        Stmt::Assert(s) => fold_opt_expr(fold_expr(mix(h, 20), &s.test), s.msg.as_deref()),
        Stmt::Import(s) => fold_aliases(mix(h, 21), &s.names),
        Stmt::ImportFrom(s) => {
            let lvl = s.level.map(|i| i.to_u32()).unwrap_or(0);
            h = mix(mix(h, 22), lvl as u64);
            h = fold_opt_str(h, s.module.as_deref());
            fold_aliases(h, &s.names)
        }
        Stmt::Global(s) => {
            h = mix(mix(h, 23), s.names.len() as u64);
            for nm in &s.names {
                h = fold_str(h, nm.as_str());
            }
            h
        }
        Stmt::Nonlocal(s) => {
            h = mix(mix(h, 24), s.names.len() as u64);
            for nm in &s.names {
                h = fold_str(h, nm.as_str());
            }
            h
        }
        Stmt::Expr(s) => fold_expr(mix(h, 25), &s.value),
        Stmt::Pass(_) => mix(h, 26),
        Stmt::Break(_) => mix(h, 27),
        Stmt::Continue(_) => mix(h, 28),
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 4 {
        return REJECTED;
    }
    let mut h = FNV0;
    let mut pos: usize = 0;
    let mut mod_count: u64 = 0;
    while pos < n {
        if pos + 4 > n {
            return REJECTED;
        }
        let chunk_len = u32::from_le_bytes([
            data[pos],
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
        ]) as usize;
        pos += 4;
        if chunk_len == 0 || pos + chunk_len > n {
            return REJECTED;
        }
        let src = match core::str::from_utf8(&data[pos..pos + chunk_len]) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        pos += chunk_len;
        let parsed = match parse(src, Mode::Module, "<bench>") {
            Ok(ast::Mod::Module(m)) => m,
            _ => return REJECTED,
        };
        h = fold_stmts(h, &parsed.body);
        mod_count += 1;
    }
    if mod_count == 0 {
        return REJECTED;
    }
    mix(h, mod_count)
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let seed64 = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(P) ^ (payload ^ seed64 ^ i);
    }
    h
}
