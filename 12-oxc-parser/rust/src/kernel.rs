use oxc_allocator::Allocator;
use oxc_ast::ast::Statement;
use oxc_parser::Parser;
use oxc_span::{GetSpan, SourceType};

const P: u64 = 0x100000001b3;
const FNV0: u64 = 0xcbf29ce484222325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(P)
}

#[inline(always)]
fn stmt_tag(stmt: &Statement<'_>) -> u64 {
    match stmt {
        Statement::ImportDeclaration(_) => 1,
        Statement::ExportDeclaration(_)
        | Statement::ExportNamedDeclaration(_)
        | Statement::ExportFromDeclaration(_) => 2,
        Statement::FunctionDeclaration(_) => 3,
        Statement::ClassDeclaration(_) => 4,
        Statement::VariableDeclaration(_) => 5,
        Statement::TSInterfaceDeclaration(_) => 6,
        Statement::TSTypeAliasDeclaration(_) => 7,
        Statement::ExpressionStatement(_) => 8,
        _ => 9,
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let src = match std::str::from_utf8(data) {
        Ok(s) => s,
        Err(_) => return REJECTED,
    };
    let allocator = Allocator::default();
    let ret = Parser::new(&allocator, src, SourceType::tsx()).parse();
    if ret.fatal_error || !ret.diagnostics.is_empty() {
        return REJECTED;
    }
    let mut h = FNV0;
    let body = &ret.program.body;
    h = mix(h, body.len() as u64);
    for stmt in body {
        let sp = stmt.span();
        h = mix(h, stmt_tag(stmt));
        h = mix(h, sp.start as u64);
        h = mix(h, sp.end as u64);
    }
    h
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
