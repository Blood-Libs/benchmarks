use typst_syntax::{SyntaxKind, SyntaxNode};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn semantic_tag(k: SyntaxKind) -> u64 {
    match k {
        SyntaxKind::Heading => 1,
        SyntaxKind::Strong => 2,
        SyntaxKind::Emph => 3,
        SyntaxKind::Raw => 4,
        SyntaxKind::Equation => 5,
        SyntaxKind::MathFrac => 6,
        SyntaxKind::MathAttach => 7,
        SyntaxKind::MathCall => 8,
        SyntaxKind::MathDelimited => 9,
        SyntaxKind::MathRoot => 10,
        SyntaxKind::ListItem => 11,
        SyntaxKind::EnumItem => 12,
        SyntaxKind::TermItem => 13,
        SyntaxKind::LetBinding => 14,
        SyntaxKind::SetRule => 15,
        SyntaxKind::ShowRule => 16,
        SyntaxKind::FuncCall => 17,
        SyntaxKind::CodeBlock => 18,
        SyntaxKind::ContentBlock => 19,
        SyntaxKind::Conditional => 20,
        SyntaxKind::ForLoop => 21,
        SyntaxKind::WhileLoop => 22,
        SyntaxKind::Ident => 23,
        SyntaxKind::Int => 24,
        SyntaxKind::Float => 25,
        SyntaxKind::Numeric => 26,
        SyntaxKind::Str => 27,
        SyntaxKind::Label => 28,
        SyntaxKind::Ref => 29,
        SyntaxKind::Binary => 30,
        SyntaxKind::Unary => 31,
        SyntaxKind::FieldAccess => 32,
        SyntaxKind::Args => 33,
        SyntaxKind::Array => 34,
        SyntaxKind::Dict => 35,
        SyntaxKind::Closure => 36,
        _ => 0,
    }
}

fn fold_tree(node: &SyntaxNode, h: &mut u64, sem_count: &mut u64) {
    let tag = semantic_tag(node.kind());
    if tag != 0 {
        *h = mix(*h, tag);
        *h = mix(*h, node.len() as u64);
        *sem_count += 1;
    }
    for child in node.children() {
        fold_tree(child, h, sem_count);
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n == 0 {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut doc_count: u64 = 0;
    let mut pos: usize = 0;

    while pos < n {
        if pos + 4 > n {
            return REJECTED;
        }
        let doc_len = u32::from_le_bytes([
            data[pos],
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
        ]) as usize;
        pos += 4;
        if doc_len == 0 || pos + doc_len > n {
            return REJECTED;
        }
        let chunk = &data[pos..pos + doc_len];
        let doc = match core::str::from_utf8(chunk) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        pos += doc_len;

        let root = typst_syntax::parse(doc);
        if root.diagnosis().errors {
            return REJECTED;
        }
        let recon_len = root.len();
        if recon_len != doc_len {
            return REJECTED;
        }

        let mut sem_count: u64 = 0;
        fold_tree(&root, &mut h, &mut sem_count);

        h = mix(h, recon_len as u64);
        h = mix(h, sem_count);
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
