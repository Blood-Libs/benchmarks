use sqlparser::ast::{SetExpr, Statement};
use sqlparser::dialect::PostgreSqlDialect;
use sqlparser::parser::Parser;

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

fn count_set_expr(se: &SetExpr) -> u64 {
    match se {
        SetExpr::Select(sel) => sel.projection.len() as u64,
        SetExpr::Query(q) => count_set_expr(&q.body),
        SetExpr::SetOperation { left, right, .. } => count_set_expr(left) + count_set_expr(right),
        SetExpr::Values(v) => v.rows.len() as u64,
        _ => 0,
    }
}

fn fold_statement(mut h: u64, stmt: &Statement) -> u64 {
    match stmt {
        Statement::Query(q) => {
            // Unwrap writable CTEs (WITH ... INSERT/UPDATE/DELETE) to match Blood's top-level Statement variants
            match q.body.as_ref() {
                SetExpr::Insert(inner) | SetExpr::Update(inner) | SetExpr::Delete(inner) => {
                    return fold_statement(h, inner);
                }
                _ => {}
            }
            h = mix(h, 1);
            let cte_cnt = q.with.as_ref().map_or(0u64, |w| w.cte_tables.len() as u64);
            h = mix(h, cte_cnt);
            h = mix(h, count_set_expr(&q.body));
        }
        Statement::Insert(ins) => {
            h = mix(h, 2);
            h = mix(h, ins.columns.len() as u64);
            let ret_cnt = ins.returning.as_ref().map_or(0u64, |r| r.len() as u64);
            h = mix(h, ret_cnt);
        }
        Statement::Update(upd) => {
            h = mix(h, 3);
            h = mix(h, upd.assignments.len() as u64);
            let ret_cnt = upd.returning.as_ref().map_or(0u64, |r| r.len() as u64);
            h = mix(h, ret_cnt);
        }
        Statement::Delete(del) => {
            h = mix(h, 4);
            let ret_cnt = del.returning.as_ref().map_or(0u64, |r| r.len() as u64);
            h = mix(h, ret_cnt);
        }
        Statement::CreateTable(ct) => {
            h = mix(h, 5);
            h = mix(h, ct.columns.len() as u64);
            h = mix(h, ct.constraints.len() as u64);
        }
        Statement::CreateIndex(_) => {
            h = mix(h, 6);
        }
        Statement::AlterTable(_) => {
            h = mix(h, 7);
        }
        Statement::Drop { .. } => {
            h = mix(h, 8);
        }
        Statement::CreateView(_) => {
            h = mix(h, 9);
        }
        Statement::StartTransaction { .. } => {
            h = mix(h, 10);
        }
        Statement::Commit { .. } => {
            h = mix(h, 11);
        }
        Statement::Rollback { .. } => {
            h = mix(h, 12);
        }
        Statement::Savepoint { .. } => {
            h = mix(h, 13);
        }
        Statement::ReleaseSavepoint { .. } => {
            h = mix(h, 14);
        }
        Statement::Explain { .. } | Statement::ExplainTable { .. } => {
            h = mix(h, 15);
        }
        _ => {
            h = mix(h, 99);
        }
    }
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n == 0 {
        return REJECTED;
    }

    let dialect = PostgreSqlDialect {};
    let mut h = FNV0;
    let mut query_count: u64 = 0;
    let mut start: usize = 0;
    let mut pos: usize = 0;

    while pos <= n {
        let is_sep = pos == n || data[pos] == 0;
        if is_sep {
            if pos > start {
                let Ok(sql) = std::str::from_utf8(&data[start..pos]) else {
                    return REJECTED;
                };
                let Ok(stmts) = Parser::parse_sql(&dialect, sql) else {
                    return REJECTED;
                };
                h = mix(h, stmts.len() as u64);
                for stmt in &stmts {
                    h = fold_statement(h, stmt);
                }
                query_count += 1;
            }
            start = pos + 1;
        }
        pos += 1;
    }

    if query_count == 0 {
        return REJECTED;
    }
    h = mix(h, query_count);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let s = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = outer_step(h, payload, s, i);
    }
    h
}
