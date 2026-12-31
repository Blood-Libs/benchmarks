use glsl::parser::Parse as _;
use glsl::syntax::{
    self, ArraySpecifier, ArraySpecifierDimension, ArrayedIdentifier, AssignmentOp, BinaryOp,
    Block, CaseLabel, Condition, Declaration, Expr, ExternalDeclaration, ForInitStatement,
    ForRestStatement, FullySpecifiedType, FunIdentifier, FunctionParameterDeclaration,
    FunctionPrototype, Initializer, InterpolationQualifier, IterationStatement, JumpStatement,
    LayoutQualifierSpec, Path, PrecisionQualifier, Preprocessor, PreprocessorDefine,
    PreprocessorExtensionBehavior, PreprocessorExtensionName, PreprocessorVersionProfile,
    SelectionRestStatement, SimpleStatement, Statement, StorageQualifier, StructFieldSpecifier,
    StructSpecifier, TranslationUnit, TypeQualifier, TypeQualifierSpec, TypeSpecifier,
    TypeSpecifierNonArray, UnaryOp,
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, bs: &[u8]) -> u64 {
    for &b in bs {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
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
fn unary_tag(op: &UnaryOp) -> u64 {
    match op {
        UnaryOp::Inc => 1,
        UnaryOp::Dec => 2,
        UnaryOp::Add => 3,
        UnaryOp::Minus => 4,
        UnaryOp::Not => 5,
        UnaryOp::Complement => 6,
    }
}

#[inline(always)]
fn binary_tag(op: &BinaryOp) -> u64 {
    match op {
        BinaryOp::Or => 1,
        BinaryOp::Xor => 2,
        BinaryOp::And => 3,
        BinaryOp::BitOr => 4,
        BinaryOp::BitXor => 5,
        BinaryOp::BitAnd => 6,
        BinaryOp::Equal => 7,
        BinaryOp::NonEqual => 8,
        BinaryOp::LT => 9,
        BinaryOp::GT => 10,
        BinaryOp::LTE => 11,
        BinaryOp::GTE => 12,
        BinaryOp::LShift => 13,
        BinaryOp::RShift => 14,
        BinaryOp::Add => 15,
        BinaryOp::Sub => 16,
        BinaryOp::Mult => 17,
        BinaryOp::Div => 18,
        BinaryOp::Mod => 19,
    }
}

#[inline(always)]
fn assign_tag(op: &AssignmentOp) -> u64 {
    match op {
        AssignmentOp::Equal => 1,
        AssignmentOp::Mult => 2,
        AssignmentOp::Div => 3,
        AssignmentOp::Mod => 4,
        AssignmentOp::Add => 5,
        AssignmentOp::Sub => 6,
        AssignmentOp::LShift => 7,
        AssignmentOp::RShift => 8,
        AssignmentOp::And => 9,
        AssignmentOp::Xor => 10,
        AssignmentOp::Or => 11,
    }
}

#[inline(always)]
fn prec_tag(q: &PrecisionQualifier) -> u64 {
    match q {
        PrecisionQualifier::High => 1,
        PrecisionQualifier::Medium => 2,
        PrecisionQualifier::Low => 3,
    }
}

#[inline(always)]
fn interp_tag(q: &InterpolationQualifier) -> u64 {
    match q {
        InterpolationQualifier::Smooth => 1,
        InterpolationQualifier::Flat => 2,
        InterpolationQualifier::NoPerspective => 3,
    }
}

fn builtin_tag(ty: &TypeSpecifierNonArray) -> Option<u64> {
    Some(match ty {
        TypeSpecifierNonArray::Void => 1,
        TypeSpecifierNonArray::Bool => 2,
        TypeSpecifierNonArray::Int => 3,
        TypeSpecifierNonArray::UInt => 4,
        TypeSpecifierNonArray::Float => 5,
        TypeSpecifierNonArray::Double => 6,
        TypeSpecifierNonArray::Vec2 => 7,
        TypeSpecifierNonArray::Vec3 => 8,
        TypeSpecifierNonArray::Vec4 => 9,
        TypeSpecifierNonArray::DVec2 => 10,
        TypeSpecifierNonArray::DVec3 => 11,
        TypeSpecifierNonArray::DVec4 => 12,
        TypeSpecifierNonArray::BVec2 => 13,
        TypeSpecifierNonArray::BVec3 => 14,
        TypeSpecifierNonArray::BVec4 => 15,
        TypeSpecifierNonArray::IVec2 => 16,
        TypeSpecifierNonArray::IVec3 => 17,
        TypeSpecifierNonArray::IVec4 => 18,
        TypeSpecifierNonArray::UVec2 => 19,
        TypeSpecifierNonArray::UVec3 => 20,
        TypeSpecifierNonArray::UVec4 => 21,
        TypeSpecifierNonArray::Mat2 => 22,
        TypeSpecifierNonArray::Mat3 => 23,
        TypeSpecifierNonArray::Mat4 => 24,
        TypeSpecifierNonArray::Mat23 => 25,
        TypeSpecifierNonArray::Mat24 => 26,
        TypeSpecifierNonArray::Mat32 => 27,
        TypeSpecifierNonArray::Mat34 => 28,
        TypeSpecifierNonArray::Mat42 => 29,
        TypeSpecifierNonArray::Mat43 => 30,
        TypeSpecifierNonArray::DMat2 => 31,
        TypeSpecifierNonArray::DMat3 => 32,
        TypeSpecifierNonArray::DMat4 => 33,
        TypeSpecifierNonArray::DMat23 => 34,
        TypeSpecifierNonArray::DMat24 => 35,
        TypeSpecifierNonArray::DMat32 => 36,
        TypeSpecifierNonArray::DMat34 => 37,
        TypeSpecifierNonArray::DMat42 => 38,
        TypeSpecifierNonArray::DMat43 => 39,
        TypeSpecifierNonArray::Sampler1D => 40,
        TypeSpecifierNonArray::Image1D => 41,
        TypeSpecifierNonArray::Sampler2D => 42,
        TypeSpecifierNonArray::Image2D => 43,
        TypeSpecifierNonArray::Sampler3D => 44,
        TypeSpecifierNonArray::Image3D => 45,
        TypeSpecifierNonArray::SamplerCube => 46,
        TypeSpecifierNonArray::ImageCube => 47,
        TypeSpecifierNonArray::Sampler2DRect => 48,
        TypeSpecifierNonArray::Image2DRect => 49,
        TypeSpecifierNonArray::Sampler1DArray => 50,
        TypeSpecifierNonArray::Image1DArray => 51,
        TypeSpecifierNonArray::Sampler2DArray => 52,
        TypeSpecifierNonArray::Image2DArray => 53,
        TypeSpecifierNonArray::SamplerBuffer => 54,
        TypeSpecifierNonArray::ImageBuffer => 55,
        TypeSpecifierNonArray::Sampler2DMS => 56,
        TypeSpecifierNonArray::Image2DMS => 57,
        TypeSpecifierNonArray::Sampler2DMSArray => 58,
        TypeSpecifierNonArray::Image2DMSArray => 59,
        TypeSpecifierNonArray::SamplerCubeArray => 60,
        TypeSpecifierNonArray::ImageCubeArray => 61,
        TypeSpecifierNonArray::Sampler1DShadow => 62,
        TypeSpecifierNonArray::Sampler2DShadow => 63,
        TypeSpecifierNonArray::Sampler2DRectShadow => 64,
        TypeSpecifierNonArray::Sampler1DArrayShadow => 65,
        TypeSpecifierNonArray::Sampler2DArrayShadow => 66,
        TypeSpecifierNonArray::SamplerCubeShadow => 67,
        TypeSpecifierNonArray::SamplerCubeArrayShadow => 68,
        TypeSpecifierNonArray::ISampler1D => 69,
        TypeSpecifierNonArray::IImage1D => 70,
        TypeSpecifierNonArray::ISampler2D => 71,
        TypeSpecifierNonArray::IImage2D => 72,
        TypeSpecifierNonArray::ISampler3D => 73,
        TypeSpecifierNonArray::IImage3D => 74,
        TypeSpecifierNonArray::ISamplerCube => 75,
        TypeSpecifierNonArray::IImageCube => 76,
        TypeSpecifierNonArray::ISampler2DRect => 77,
        TypeSpecifierNonArray::IImage2DRect => 78,
        TypeSpecifierNonArray::ISampler1DArray => 79,
        TypeSpecifierNonArray::IImage1DArray => 80,
        TypeSpecifierNonArray::ISampler2DArray => 81,
        TypeSpecifierNonArray::IImage2DArray => 82,
        TypeSpecifierNonArray::ISamplerBuffer => 83,
        TypeSpecifierNonArray::IImageBuffer => 84,
        TypeSpecifierNonArray::ISampler2DMS => 85,
        TypeSpecifierNonArray::IImage2DMS => 86,
        TypeSpecifierNonArray::ISampler2DMSArray => 87,
        TypeSpecifierNonArray::IImage2DMSArray => 88,
        TypeSpecifierNonArray::ISamplerCubeArray => 89,
        TypeSpecifierNonArray::IImageCubeArray => 90,
        TypeSpecifierNonArray::AtomicUInt => 91,
        TypeSpecifierNonArray::USampler1D => 92,
        TypeSpecifierNonArray::UImage1D => 93,
        TypeSpecifierNonArray::USampler2D => 94,
        TypeSpecifierNonArray::UImage2D => 95,
        TypeSpecifierNonArray::USampler3D => 96,
        TypeSpecifierNonArray::UImage3D => 97,
        TypeSpecifierNonArray::USamplerCube => 98,
        TypeSpecifierNonArray::UImageCube => 99,
        TypeSpecifierNonArray::USampler2DRect => 100,
        TypeSpecifierNonArray::UImage2DRect => 101,
        TypeSpecifierNonArray::USampler1DArray => 102,
        TypeSpecifierNonArray::UImage1DArray => 103,
        TypeSpecifierNonArray::USampler2DArray => 104,
        TypeSpecifierNonArray::UImage2DArray => 105,
        TypeSpecifierNonArray::USamplerBuffer => 106,
        TypeSpecifierNonArray::UImageBuffer => 107,
        TypeSpecifierNonArray::USampler2DMS => 108,
        TypeSpecifierNonArray::UImage2DMS => 109,
        TypeSpecifierNonArray::USampler2DMSArray => 110,
        TypeSpecifierNonArray::UImage2DMSArray => 111,
        TypeSpecifierNonArray::USamplerCubeArray => 112,
        TypeSpecifierNonArray::UImageCubeArray => 113,
        TypeSpecifierNonArray::Struct(_) | TypeSpecifierNonArray::TypeName(_) => return None,
    })
}

fn fold_storage(h0: u64, q: &StorageQualifier) -> u64 {
    match q {
        StorageQualifier::Const => mix(h0, 1),
        StorageQualifier::InOut => mix(h0, 2),
        StorageQualifier::In => mix(h0, 3),
        StorageQualifier::Out => mix(h0, 4),
        StorageQualifier::Centroid => mix(h0, 5),
        StorageQualifier::Patch => mix(h0, 6),
        StorageQualifier::Sample => mix(h0, 7),
        StorageQualifier::Uniform => mix(h0, 8),
        StorageQualifier::Attribute => mix(h0, 9),
        StorageQualifier::Varying => mix(h0, 10),
        StorageQualifier::Buffer => mix(h0, 11),
        StorageQualifier::Shared => mix(h0, 12),
        StorageQualifier::Coherent => mix(h0, 13),
        StorageQualifier::Volatile => mix(h0, 14),
        StorageQualifier::Restrict => mix(h0, 15),
        StorageQualifier::ReadOnly => mix(h0, 16),
        StorageQualifier::WriteOnly => mix(h0, 17),
        StorageQualifier::Subroutine(types) => {
            let mut h = mix(mix(h0, 18), types.len() as u64);
            for tn in types {
                h = fold_str(h, tn.as_str());
            }
            h
        }
    }
}

fn fold_array_spec(h0: u64, arr: &ArraySpecifier) -> u64 {
    let mut h = mix(h0, arr.dimensions.0.len() as u64);
    for dim in &arr.dimensions.0 {
        match dim {
            ArraySpecifierDimension::Unsized => h = mix(h, 1),
            ArraySpecifierDimension::ExplicitlySized(e) => h = fold_expr(mix(h, 2), e),
        }
    }
    h
}

fn fold_opt_array_spec(h0: u64, opt: Option<&ArraySpecifier>) -> u64 {
    match opt {
        Some(a) => fold_array_spec(mix(h0, 1), a),
        None => mix(h0, 0),
    }
}

fn fold_type_qual(h0: u64, q: &TypeQualifier) -> u64 {
    let mut h = mix(h0, q.qualifiers.0.len() as u64);
    for spec in &q.qualifiers.0 {
        match spec {
            TypeQualifierSpec::Storage(sq) => h = fold_storage(mix(h, 1), sq),
            TypeQualifierSpec::Layout(lq) => {
                h = mix(mix(h, 2), lq.ids.0.len() as u64);
                for lid in &lq.ids.0 {
                    match lid {
                        LayoutQualifierSpec::Identifier(id, expr) => {
                            h = fold_str(mix(h, 1), id.as_str());
                            h = fold_opt_expr(h, expr.as_deref());
                        }
                        LayoutQualifierSpec::Shared => h = mix(h, 2),
                    }
                }
            }
            TypeQualifierSpec::Precision(pq) => h = mix(mix(h, 3), prec_tag(pq)),
            TypeQualifierSpec::Interpolation(iq) => h = mix(mix(h, 4), interp_tag(iq)),
            TypeQualifierSpec::Invariant => h = mix(h, 5),
            TypeQualifierSpec::Precise => h = mix(h, 6),
        }
    }
    h
}

fn fold_opt_type_qual(h0: u64, opt: Option<&TypeQualifier>) -> u64 {
    match opt {
        Some(q) => fold_type_qual(mix(h0, 1), q),
        None => mix(h0, 0),
    }
}

fn fold_arrayed_ident(h0: u64, ai: &ArrayedIdentifier) -> u64 {
    let h = fold_str(h0, ai.ident.as_str());
    fold_opt_array_spec(h, ai.array_spec.as_ref())
}

fn fold_struct_field(h0: u64, f: &StructFieldSpecifier) -> u64 {
    let mut h = fold_opt_type_qual(h0, f.qualifier.as_ref());
    h = fold_type_spec(h, &f.ty);
    h = mix(h, f.identifiers.0.len() as u64);
    for ai in &f.identifiers.0 {
        h = fold_arrayed_ident(h, ai);
    }
    h
}

fn fold_struct_spec(h0: u64, ss: &StructSpecifier) -> u64 {
    let mut h = fold_opt_str(h0, ss.name.as_ref().map(|n| n.as_str()));
    h = mix(h, ss.fields.0.len() as u64);
    for f in &ss.fields.0 {
        h = fold_struct_field(h, f);
    }
    h
}

fn fold_type_spec(h0: u64, ts: &TypeSpecifier) -> u64 {
    let h = if let Some(tag) = builtin_tag(&ts.ty) {
        mix(mix(h0, 1), tag)
    } else {
        match &ts.ty {
            TypeSpecifierNonArray::Struct(ss) => fold_struct_spec(mix(h0, 2), ss),
            TypeSpecifierNonArray::TypeName(tn) => fold_str(mix(h0, 3), tn.as_str()),
            _ => unreachable!(),
        }
    };
    fold_opt_array_spec(h, ts.array_specifier.as_ref())
}

fn fold_fst(h0: u64, fst: &FullySpecifiedType) -> u64 {
    let h = fold_opt_type_qual(h0, fst.qualifier.as_ref());
    fold_type_spec(h, &fst.ty)
}

#[inline(always)]
fn fold_opt_expr(h0: u64, opt: Option<&Expr>) -> u64 {
    match opt {
        Some(e) => fold_expr(mix(h0, 1), e),
        None => mix(h0, 0),
    }
}

fn fold_expr(h0: u64, expr: &Expr) -> u64 {
    match expr {
        Expr::Variable(id) => fold_str(mix(h0, 1), id.as_str()),
        Expr::IntConst(v) => mix(mix(h0, 2), (*v as u32) as u64),
        Expr::UIntConst(v) => mix(mix(h0, 3), *v as u64),
        Expr::BoolConst(b) => mix(mix(h0, 4), if *b { 1 } else { 0 }),
        Expr::FloatConst(f) => mix(mix(h0, 5), f.to_bits() as u64),
        Expr::DoubleConst(d) => mix(mix(h0, 6), d.to_bits()),
        Expr::Unary(op, e) => fold_expr(mix(mix(h0, 7), unary_tag(op)), e),
        Expr::Binary(op, l, r) => {
            let h = fold_expr(mix(mix(h0, 8), binary_tag(op)), l);
            fold_expr(h, r)
        }
        Expr::Ternary(c, t, e) => {
            let h = fold_expr(mix(h0, 9), c);
            let h = fold_expr(h, t);
            fold_expr(h, e)
        }
        Expr::Assignment(l, op, r) => {
            let h = mix(fold_expr(mix(h0, 10), l), assign_tag(op));
            fold_expr(h, r)
        }
        Expr::Bracket(e, arr) => fold_array_spec(fold_expr(mix(h0, 11), e), arr),
        Expr::FunCall(fun, args) => {
            let mut h = match fun {
                FunIdentifier::Identifier(id) => fold_str(mix(mix(h0, 12), 1), id.as_str()),
                FunIdentifier::Expr(e) => fold_expr(mix(mix(h0, 12), 2), e),
            };
            h = mix(h, args.len() as u64);
            for a in args {
                h = fold_expr(h, a);
            }
            h
        }
        Expr::Dot(e, field) => fold_str(fold_expr(mix(h0, 13), e), field.as_str()),
        Expr::PostInc(e) => fold_expr(mix(h0, 14), e),
        Expr::PostDec(e) => fold_expr(mix(h0, 15), e),
        Expr::Comma(l, r) => fold_expr(fold_expr(mix(h0, 16), l), r),
    }
}

fn fold_init(h0: u64, ini: &Initializer) -> u64 {
    match ini {
        Initializer::Simple(e) => fold_expr(mix(h0, 1), e),
        Initializer::List(list) => {
            let mut h = mix(mix(h0, 2), list.0.len() as u64);
            for item in &list.0 {
                h = fold_init(h, item);
            }
            h
        }
    }
}

fn fold_opt_init(h0: u64, opt: Option<&Initializer>) -> u64 {
    match opt {
        Some(ini) => fold_init(mix(h0, 1), ini),
        None => mix(h0, 0),
    }
}

fn fold_func_proto(h0: u64, fp: &FunctionPrototype) -> u64 {
    let mut h = fold_fst(h0, &fp.ty);
    h = fold_str(h, fp.name.as_str());
    h = mix(h, fp.parameters.len() as u64);
    for p in &fp.parameters {
        match p {
            FunctionParameterDeclaration::Named(qual, fpd) => {
                h = fold_opt_type_qual(mix(h, 1), qual.as_ref());
                h = fold_type_spec(h, &fpd.ty);
                h = fold_arrayed_ident(h, &fpd.ident);
            }
            FunctionParameterDeclaration::Unnamed(qual, ty) => {
                h = fold_opt_type_qual(mix(h, 2), qual.as_ref());
                h = fold_type_spec(h, ty);
            }
        }
    }
    h
}

fn fold_block(h0: u64, b: &Block) -> u64 {
    let mut h = fold_type_qual(h0, &b.qualifier);
    h = fold_str(h, b.name.as_str());
    h = mix(h, b.fields.len() as u64);
    for f in &b.fields {
        h = fold_struct_field(h, f);
    }
    match &b.identifier {
        Some(ai) => fold_arrayed_ident(mix(h, 1), ai),
        None => mix(h, 0),
    }
}

fn fold_decl(h0: u64, d: &Declaration) -> u64 {
    match d {
        Declaration::FunctionPrototype(fp) => fold_func_proto(mix(h0, 1), fp),
        Declaration::InitDeclaratorList(idl) => {
            let mut h = fold_fst(mix(h0, 2), &idl.head.ty);
            h = fold_opt_str(h, idl.head.name.as_ref().map(|n| n.as_str()));
            h = fold_opt_array_spec(h, idl.head.array_specifier.as_ref());
            h = fold_opt_init(h, idl.head.initializer.as_ref());
            h = mix(h, idl.tail.len() as u64);
            for sd in &idl.tail {
                h = fold_arrayed_ident(h, &sd.ident);
                h = fold_opt_init(h, sd.initializer.as_ref());
            }
            h
        }
        Declaration::Precision(pq, ty) => fold_type_spec(mix(mix(h0, 3), prec_tag(pq)), ty),
        Declaration::Block(b) => fold_block(mix(h0, 4), b),
        Declaration::Global(q, idents) => {
            let mut h = mix(fold_type_qual(mix(h0, 5), q), idents.len() as u64);
            for id in idents {
                h = fold_str(h, id.as_str());
            }
            h
        }
    }
}

fn fold_cond(h0: u64, c: &Condition) -> u64 {
    match c {
        Condition::Expr(e) => fold_expr(mix(h0, 1), e),
        Condition::Assignment(ty, id, ini) => {
            let h = fold_fst(mix(h0, 2), ty);
            let h = fold_str(h, id.as_str());
            fold_init(h, ini)
        }
    }
}

fn fold_for_init(h0: u64, fi: &ForInitStatement) -> u64 {
    match fi {
        ForInitStatement::Expression(opt_e) => fold_opt_expr(mix(h0, 1), opt_e.as_ref()),
        ForInitStatement::Declaration(d) => fold_decl(mix(h0, 2), d),
    }
}

fn fold_for_rest(h0: u64, fr: &ForRestStatement) -> u64 {
    let h = match &fr.condition {
        Some(c) => fold_cond(mix(h0, 1), c),
        None => mix(h0, 0),
    };
    fold_opt_expr(h, fr.post_expr.as_deref())
}

fn fold_stmt(h0: u64, st: &Statement) -> u64 {
    match st {
        Statement::Compound(cs) => {
            let mut h = mix(mix(h0, 1), cs.statement_list.len() as u64);
            for s in &cs.statement_list {
                h = fold_stmt(h, s);
            }
            h
        }
        Statement::Simple(ss) => match ss.as_ref() {
            SimpleStatement::Declaration(d) => fold_decl(mix(h0, 2), d),
            SimpleStatement::Expression(opt_e) => fold_opt_expr(mix(h0, 3), opt_e.as_ref()),
            SimpleStatement::Selection(sel) => match &sel.rest {
                SelectionRestStatement::Statement(then_s) => {
                    fold_stmt(fold_expr(mix(mix(h0, 4), 1), &sel.cond), then_s)
                }
                SelectionRestStatement::Else(then_s, else_s) => {
                    let h = fold_expr(mix(mix(h0, 4), 2), &sel.cond);
                    let h = fold_stmt(h, then_s);
                    fold_stmt(h, else_s)
                }
            },
            SimpleStatement::Switch(sw) => {
                let mut h = mix(fold_expr(mix(h0, 5), &sw.head), sw.body.len() as u64);
                for s in &sw.body {
                    h = fold_stmt(h, s);
                }
                h
            }
            SimpleStatement::CaseLabel(cl) => match cl {
                CaseLabel::Case(e) => fold_expr(mix(mix(h0, 6), 1), e),
                CaseLabel::Def => mix(mix(h0, 6), 2),
            },
            SimpleStatement::Iteration(it) => match it {
                IterationStatement::While(cond, body) => {
                    fold_stmt(fold_cond(mix(h0, 7), cond), body)
                }
                IterationStatement::DoWhile(body, cond) => {
                    fold_expr(fold_stmt(mix(h0, 8), body), cond)
                }
                IterationStatement::For(init, rest, body) => {
                    let h = fold_for_init(mix(h0, 9), init);
                    let h = fold_for_rest(h, rest);
                    fold_stmt(h, body)
                }
            },
            SimpleStatement::Jump(js) => match js {
                JumpStatement::Continue => mix(mix(h0, 10), 1),
                JumpStatement::Break => mix(mix(h0, 10), 2),
                JumpStatement::Return(opt_e) => fold_opt_expr(mix(mix(h0, 10), 3), opt_e.as_deref()),
                JumpStatement::Discard => mix(mix(h0, 10), 4),
            },
        },
    }
}

fn fold_pp(h0: u64, pp: &Preprocessor) -> u64 {
    match pp {
        Preprocessor::Define(pd) => match pd {
            PreprocessorDefine::ObjectLike { ident, value } => {
                fold_str(fold_str(mix(h0, 1), ident.as_str()), value.as_str())
            }
            PreprocessorDefine::FunctionLike { ident, args, value } => {
                let mut h = mix(fold_str(mix(h0, 2), ident.as_str()), args.len() as u64);
                for a in args {
                    h = fold_str(h, a.as_str());
                }
                fold_str(h, value.as_str())
            }
        },
        Preprocessor::Else => mix(h0, 3),
        Preprocessor::ElIf(e) => fold_str(mix(h0, 4), e.condition.as_str()),
        Preprocessor::EndIf => mix(h0, 5),
        Preprocessor::Error(e) => fold_str(mix(h0, 6), e.message.as_str()),
        Preprocessor::If(e) => fold_str(mix(h0, 7), e.condition.as_str()),
        Preprocessor::IfDef(e) => fold_str(mix(h0, 8), e.ident.as_str()),
        Preprocessor::IfNDef(e) => fold_str(mix(h0, 9), e.ident.as_str()),
        Preprocessor::Include(inc) => match &inc.path {
            Path::Absolute(p) => fold_str(mix(mix(h0, 10), 1), p.as_str()),
            Path::Relative(p) => fold_str(mix(mix(h0, 10), 2), p.as_str()),
        },
        Preprocessor::Line(l) => {
            let h = mix(mix(h0, 11), l.line as u64);
            match l.source_string_number {
                Some(n) => mix(mix(h, 1), n as u64),
                None => mix(h, 0),
            }
        }
        Preprocessor::Pragma(p) => fold_str(mix(h0, 12), p.command.as_str()),
        Preprocessor::Undef(u) => fold_str(mix(h0, 13), u.name.as_str()),
        Preprocessor::Version(v) => {
            let h = mix(mix(h0, 14), v.version as u64);
            let ptag = match &v.profile {
                None => 0,
                Some(PreprocessorVersionProfile::Core) => 1,
                Some(PreprocessorVersionProfile::Compatibility) => 2,
                Some(PreprocessorVersionProfile::ES) => 3,
            };
            mix(h, ptag)
        }
        Preprocessor::Extension(e) => {
            let h = match &e.name {
                PreprocessorExtensionName::All => mix(mix(h0, 15), 1),
                PreprocessorExtensionName::Specific(s) => fold_str(mix(mix(h0, 15), 2), s.as_str()),
            };
            let btag = match &e.behavior {
                None => 0,
                Some(PreprocessorExtensionBehavior::Require) => 1,
                Some(PreprocessorExtensionBehavior::Enable) => 2,
                Some(PreprocessorExtensionBehavior::Warn) => 3,
                Some(PreprocessorExtensionBehavior::Disable) => 4,
            };
            mix(h, btag)
        }
    }
}

fn fold_tu(h0: u64, tu: &TranslationUnit) -> u64 {
    let mut h = mix(h0, tu.0.0.len() as u64);
    for ed in &tu.0.0 {
        match ed {
            ExternalDeclaration::Preprocessor(pp) => h = fold_pp(mix(h, 1), pp),
            ExternalDeclaration::FunctionDefinition(fd) => {
                h = fold_func_proto(mix(h, 2), &fd.prototype);
                h = mix(h, fd.statement.statement_list.len() as u64);
                for st in &fd.statement.statement_list {
                    h = fold_stmt(h, st);
                }
            }
            ExternalDeclaration::Declaration(d) => h = fold_decl(mix(h, 3), d),
        }
    }
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 4 {
        return REJECTED;
    }
    let mut pos: usize = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut shader_count: u64 = 0;

    while pos < n {
        if n - pos < 4 {
            return REJECTED;
        }
        let chunk_len = u32::from_le_bytes([
            data[pos],
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
        ]) as usize;
        pos += 4;
        if chunk_len == 0 || chunk_len > n - pos {
            return REJECTED;
        }
        let chunk = &data[pos..pos + chunk_len];
        pos += chunk_len;
        let src = match std::str::from_utf8(chunk) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let tu = match syntax::TranslationUnit::parse(src) {
            Ok(t) => t,
            Err(_) => return REJECTED,
        };
        h = mix(h, chunk_len as u64);
        h = fold_tu(h, &tu);
        shader_count += 1;
    }
    if shader_count == 0 {
        return REJECTED;
    }
    h = mix(h, shader_count);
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
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s ^ i);
    }
    h
}
