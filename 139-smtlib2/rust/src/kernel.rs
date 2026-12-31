use smt2parser::concrete::{
    AttributeValue, Command, Constant, DatatypeDec, FunctionDec, Identifier, Keyword,
    QualIdentifier, SExpr, Sort, Symbol, SyntaxBuilder, Term,
};
use smt2parser::visitors::Index;
use smt2parser::{CommandStream, Numeral};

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
fn fold_str(h: u64, b: &[u8]) -> u64 {
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline]
fn fold_symbol(h: u64, s: &Symbol) -> u64 {
    fold_str(h, s.0.as_bytes())
}

#[inline]
fn fold_keyword(h: u64, k: &Keyword) -> u64 {
    fold_str(h, k.0.as_bytes())
}

#[inline]
fn fold_numeral(h: u64, n: &Numeral) -> u64 {
    let s = n.to_string();
    fold_str(h, s.as_bytes())
}

fn fold_constant(h0: u64, c: &Constant) -> u64 {
    match c {
        Constant::Numeral(n) => fold_numeral(mix(h0, 1), n),
        Constant::Decimal(_) => {
            let s = c.to_string();
            fold_str(mix(h0, 2), s.as_bytes())
        }
        Constant::Hexadecimal(nibbles) => {
            let h = mix(mix(h0, 3), nibbles.len() as u64);
            fold_bytes(h, nibbles)
        }
        Constant::Binary(bits) => {
            let mut h = mix(mix(h0, 4), bits.len() as u64);
            for &bit in bits {
                h = mix(h, if bit { 1 } else { 0 });
            }
            h
        }
        Constant::String(s) => fold_str(mix(h0, 5), s.as_bytes()),
    }
}

fn fold_ident(h0: u64, id: &Identifier) -> u64 {
    match id {
        Identifier::Simple { symbol } => fold_symbol(mix(h0, 1), symbol),
        Identifier::Indexed { symbol, indices } => {
            let mut h = fold_symbol(mix(h0, 2), symbol);
            h = mix(h, indices.len() as u64);
            for idx in indices {
                h = match idx {
                    Index::Numeral(n) => fold_numeral(mix(h, 1), n),
                    Index::Symbol(s) => fold_symbol(mix(h, 2), s),
                };
            }
            h
        }
    }
}

fn fold_sort(h0: u64, sort: &Sort) -> u64 {
    match sort {
        Sort::Simple { identifier } => fold_ident(mix(h0, 1), identifier),
        Sort::Parameterized {
            identifier,
            parameters,
        } => {
            let mut h = fold_ident(mix(h0, 2), identifier);
            h = mix(h, parameters.len() as u64);
            for p in parameters {
                h = fold_sort(h, p);
            }
            h
        }
    }
}

fn fold_qual_id(h0: u64, qid: &QualIdentifier) -> u64 {
    match qid {
        QualIdentifier::Simple { identifier } => fold_ident(mix(h0, 1), identifier),
        QualIdentifier::Sorted { identifier, sort } => {
            let h = fold_ident(mix(h0, 2), identifier);
            fold_sort(h, sort)
        }
    }
}

fn fold_sexpr(h0: u64, sx: &SExpr) -> u64 {
    match sx {
        SExpr::Constant(c) => fold_constant(mix(h0, 1), c),
        SExpr::Symbol(s) => fold_symbol(mix(h0, 2), s),
        SExpr::Keyword(k) => fold_keyword(mix(h0, 3), k),
        SExpr::Application(items) => {
            let mut h = mix(mix(h0, 4), items.len() as u64);
            for item in items {
                h = fold_sexpr(h, item);
            }
            h
        }
    }
}

fn fold_attr_value(h0: u64, val: &AttributeValue) -> u64 {
    match val {
        AttributeValue::None => mix(h0, 0),
        AttributeValue::Constant(c) => fold_constant(mix(h0, 1), c),
        AttributeValue::Symbol(s) => fold_symbol(mix(h0, 2), s),
        AttributeValue::SExpr(items) => {
            let mut h = mix(mix(h0, 3), items.len() as u64);
            for item in items {
                h = fold_sexpr(h, item);
            }
            h
        }
    }
}

fn fold_term(h0: u64, term: &Term) -> u64 {
    match term {
        Term::Constant(c) => fold_constant(mix(h0, 1), c),
        Term::QualIdentifier(qid) => fold_qual_id(mix(h0, 2), qid),
        Term::Application {
            qual_identifier,
            arguments,
        } => {
            let mut h = fold_qual_id(mix(h0, 3), qual_identifier);
            h = mix(h, arguments.len() as u64);
            for arg in arguments {
                h = fold_term(h, arg);
            }
            h
        }
        Term::Let { var_bindings, term } => {
            let mut h = mix(mix(h0, 4), var_bindings.len() as u64);
            for (sym, val) in var_bindings {
                h = fold_symbol(h, sym);
                h = fold_term(h, val);
            }
            fold_term(h, term)
        }
        Term::Forall { vars, term } => {
            let mut h = mix(mix(h0, 5), vars.len() as u64);
            for (sym, sort) in vars {
                h = fold_symbol(h, sym);
                h = fold_sort(h, sort);
            }
            fold_term(h, term)
        }
        Term::Exists { vars, term } => {
            let mut h = mix(mix(h0, 6), vars.len() as u64);
            for (sym, sort) in vars {
                h = fold_symbol(h, sym);
                h = fold_sort(h, sort);
            }
            fold_term(h, term)
        }
        Term::Match { term, cases } => {
            let mut h = fold_term(mix(h0, 7), term);
            h = mix(h, cases.len() as u64);
            for (pat, rhs) in cases {
                h = mix(h, pat.len() as u64);
                for sym in pat {
                    h = fold_symbol(h, sym);
                }
                h = fold_term(h, rhs);
            }
            h
        }
        Term::Attributes { term, attributes } => {
            let mut h = fold_term(mix(h0, 8), term);
            h = mix(h, attributes.len() as u64);
            for (kw, val) in attributes {
                h = fold_keyword(h, kw);
                h = fold_attr_value(h, val);
            }
            h
        }
    }
}

fn fold_datatype_dec(h0: u64, dec: &DatatypeDec) -> u64 {
    let mut h = mix(h0, dec.parameters.len() as u64);
    for p in &dec.parameters {
        h = fold_symbol(h, p);
    }
    h = mix(h, dec.constructors.len() as u64);
    for ctor in &dec.constructors {
        h = fold_symbol(h, &ctor.symbol);
        h = mix(h, ctor.selectors.len() as u64);
        for (sel_sym, sel_sort) in &ctor.selectors {
            h = fold_symbol(h, sel_sym);
            h = fold_sort(h, sel_sort);
        }
    }
    h
}

fn fold_function_dec(h0: u64, sig: &FunctionDec) -> u64 {
    let mut h = fold_symbol(h0, &sig.name);
    h = mix(h, sig.parameters.len() as u64);
    for (sym, sort) in &sig.parameters {
        h = fold_symbol(h, sym);
        h = fold_sort(h, sort);
    }
    fold_sort(h, &sig.result)
}

fn fold_command(h0: u64, cmd: &Command) -> u64 {
    match cmd {
        Command::Assert { term } => fold_term(mix(h0, 1), term),
        Command::CheckSat => mix(h0, 2),
        Command::CheckSatAssuming { literals } => {
            let mut h = mix(mix(h0, 3), literals.len() as u64);
            for (sym, positive) in literals {
                h = fold_symbol(h, sym);
                h = mix(h, if *positive { 1 } else { 0 });
            }
            h
        }
        Command::DeclareConst { symbol, sort } => {
            let h = fold_symbol(mix(h0, 4), symbol);
            fold_sort(h, sort)
        }
        Command::DeclareDatatype { symbol, datatype } => {
            let h = fold_symbol(mix(h0, 5), symbol);
            fold_datatype_dec(h, datatype)
        }
        Command::DeclareDatatypes { datatypes } => {
            let mut h = mix(mix(h0, 6), datatypes.len() as u64);
            for (sym, arity, dec) in datatypes {
                h = fold_symbol(h, sym);
                h = fold_numeral(h, arity);
                h = fold_datatype_dec(h, dec);
            }
            h
        }
        Command::DeclareFun {
            symbol,
            parameters,
            sort,
        } => {
            let mut h = fold_symbol(mix(h0, 7), symbol);
            h = mix(h, parameters.len() as u64);
            for p in parameters {
                h = fold_sort(h, p);
            }
            fold_sort(h, sort)
        }
        Command::DeclareSort { symbol, arity } => {
            let h = fold_symbol(mix(h0, 8), symbol);
            fold_numeral(h, arity)
        }
        Command::DefineFun { sig, term } => {
            let h = fold_function_dec(mix(h0, 9), sig);
            fold_term(h, term)
        }
        Command::DefineFunRec { sig, term } => {
            let h = fold_function_dec(mix(h0, 10), sig);
            fold_term(h, term)
        }
        Command::DefineFunsRec { funs } => {
            let mut h = mix(mix(h0, 11), funs.len() as u64);
            for (sig, body) in funs {
                h = fold_function_dec(h, sig);
                h = fold_term(h, body);
            }
            h
        }
        Command::DefineSort {
            symbol,
            parameters,
            sort,
        } => {
            let mut h = fold_symbol(mix(h0, 12), symbol);
            h = mix(h, parameters.len() as u64);
            for p in parameters {
                h = fold_symbol(h, p);
            }
            fold_sort(h, sort)
        }
        Command::Echo { message } => fold_str(mix(h0, 13), message.as_bytes()),
        Command::Exit => mix(h0, 14),
        Command::GetAssertions => mix(h0, 15),
        Command::GetAssignment => mix(h0, 16),
        Command::GetInfo { flag } => fold_keyword(mix(h0, 17), flag),
        Command::GetModel => mix(h0, 18),
        Command::GetOption { keyword } => fold_keyword(mix(h0, 19), keyword),
        Command::GetProof => mix(h0, 20),
        Command::GetUnsatAssumptions => mix(h0, 21),
        Command::GetUnsatCore => mix(h0, 22),
        Command::GetValue { terms } => {
            let mut h = mix(mix(h0, 23), terms.len() as u64);
            for t in terms {
                h = fold_term(h, t);
            }
            h
        }
        Command::Pop { level } => fold_numeral(mix(h0, 24), level),
        Command::Push { level } => fold_numeral(mix(h0, 25), level),
        Command::Reset => mix(h0, 26),
        Command::ResetAssertions => mix(h0, 27),
        Command::SetInfo { keyword, value } => {
            let h = fold_keyword(mix(h0, 28), keyword);
            fold_attr_value(h, value)
        }
        Command::SetLogic { symbol } => fold_symbol(mix(h0, 29), symbol),
        Command::SetOption { keyword, value } => {
            let h = fold_keyword(mix(h0, 30), keyword);
            fold_attr_value(h, value)
        }
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let stream = CommandStream::new(data, SyntaxBuilder, None);
    let mut h: u64 = FNV_OFFSET;
    let mut cmd_count: u64 = 0;

    for item in stream {
        let cmd = match item {
            Ok(c) => c,
            Err(_) => return REJECTED,
        };
        h = fold_command(h, &cmd);
        cmd_count += 1;
    }

    if cmd_count == 0 {
        return REJECTED;
    }
    mix(h, cmd_count)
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
