use rnix::{Root, SyntaxKind, SyntaxNode};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn is_expr_ident(node: &SyntaxNode) -> bool {
    match node.parent().map(|p| p.kind()) {
        Some(
            SyntaxKind::NODE_ATTRPATH
            | SyntaxKind::NODE_INHERIT
            | SyntaxKind::NODE_IDENT_PARAM
            | SyntaxKind::NODE_PAT_BIND,
        ) => false,
        // In `{ a ? defaultExpr }`, the first child NODE_IDENT is the parameter name,
        // while a subsequent child NODE_IDENT is the default expression.
        Some(SyntaxKind::NODE_PAT_ENTRY) => node.prev_sibling().is_some(),
        _ => true,
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut expr_count: u64 = 0;

    for chunk in data.split(|&b| b == 0) {
        if chunk.is_empty() {
            return REJECTED;
        }
        let src = match core::str::from_utf8(chunk) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };

        let parse = Root::parse(src);
        if !parse.errors().is_empty() {
            return REJECTED;
        }
        let syntax = parse.syntax();
        let recon = syntax.to_string();
        if recon.len() != src.len() || recon != src {
            return REJECTED;
        }

        let mut c_lambda: u64 = 0;
        let mut c_let_in: u64 = 0;
        let mut c_attr_set: u64 = 0;
        let mut c_list: u64 = 0;
        let mut c_apply: u64 = 0;
        let mut c_if_else: u64 = 0;
        let mut c_bin_op: u64 = 0;
        let mut c_unary_op: u64 = 0;
        let mut c_select: u64 = 0;
        let mut c_with: u64 = 0;
        let mut c_assert: u64 = 0;
        let mut c_has_attr: u64 = 0;
        let mut c_ident: u64 = 0;
        let mut c_str: u64 = 0;
        let mut c_lit: u64 = 0;
        let mut c_paren: u64 = 0;
        let mut c_path: u64 = 0;

        for node in syntax.descendants() {
            match node.kind() {
                SyntaxKind::NODE_LAMBDA => c_lambda += 1,
                SyntaxKind::NODE_LET_IN => c_let_in += 1,
                SyntaxKind::NODE_ATTR_SET => c_attr_set += 1,
                SyntaxKind::NODE_LIST => c_list += 1,
                SyntaxKind::NODE_APPLY => c_apply += 1,
                SyntaxKind::NODE_IF_ELSE => c_if_else += 1,
                SyntaxKind::NODE_BIN_OP => c_bin_op += 1,
                SyntaxKind::NODE_UNARY_OP => c_unary_op += 1,
                SyntaxKind::NODE_SELECT => c_select += 1,
                SyntaxKind::NODE_WITH => c_with += 1,
                SyntaxKind::NODE_ASSERT => c_assert += 1,
                SyntaxKind::NODE_HAS_ATTR => c_has_attr += 1,
                SyntaxKind::NODE_IDENT => {
                    if is_expr_ident(&node) {
                        c_ident += 1;
                    }
                }
                SyntaxKind::NODE_STRING => c_str += 1,
                SyntaxKind::NODE_LITERAL => c_lit += 1,
                SyntaxKind::NODE_PAREN => c_paren += 1,
                SyntaxKind::NODE_PATH_ABS
                | SyntaxKind::NODE_PATH_REL
                | SyntaxKind::NODE_PATH_HOME
                | SyntaxKind::NODE_PATH_SEARCH => c_path += 1,
                _ => {}
            }
        }

        h = mix(h, recon.len() as u64);
        h = mix(h, c_lambda);
        h = mix(h, c_let_in);
        h = mix(h, c_attr_set);
        h = mix(h, c_list);
        h = mix(h, c_apply);
        h = mix(h, c_if_else);
        h = mix(h, c_bin_op);
        h = mix(h, c_unary_op);
        h = mix(h, c_select);
        h = mix(h, c_with);
        h = mix(h, c_assert);
        h = mix(h, c_has_attr);
        h = mix(h, c_ident);
        h = mix(h, c_str);
        h = mix(h, c_lit);
        h = mix(h, c_paren);
        h = mix(h, c_path);

        expr_count += 1;
    }

    mix(h, expr_count)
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
