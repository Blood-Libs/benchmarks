use graphql_parser::query::{self, Definition as QDef, OperationDefinition as OpDef, Selection, SelectionSet, TypeCondition};
use graphql_parser::schema::{self, Definition as SDef, TypeDefinition, TypeExtension};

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

fn fold_selection_set<'a>(mut h: u64, ss: &SelectionSet<'a, &'a str>) -> u64 {
    h = mix(h, ss.items.len() as u64);
    for item in &ss.items {
        match item {
            Selection::Field(f) => {
                h = mix(h, 1);
                h = fold_opt_str(h, f.alias);
                h = fold_str(h, f.name);
                h = mix(h, f.arguments.len() as u64);
                for (aname, _) in &f.arguments {
                    h = fold_str(h, aname);
                }
                h = mix(h, f.directives.len() as u64);
                if f.selection_set.items.is_empty() {
                    h = mix(h, 0);
                } else {
                    h = fold_selection_set(h, &f.selection_set);
                }
            }
            Selection::FragmentSpread(fs) => {
                h = mix(h, 2);
                h = fold_str(h, fs.fragment_name);
                h = mix(h, fs.directives.len() as u64);
            }
            Selection::InlineFragment(inf) => {
                h = mix(h, 3);
                let tc = inf.type_condition.as_ref().map(|TypeCondition::On(t)| *t);
                h = fold_opt_str(h, tc);
                h = mix(h, inf.directives.len() as u64);
                h = fold_selection_set(h, &inf.selection_set);
            }
        }
    }
    h
}

fn fold_query_doc<'a>(mut h: u64, doc: &query::Document<'a, &'a str>) -> u64 {
    h = mix(h, doc.definitions.len() as u64);
    for def in &doc.definitions {
        match def {
            QDef::Operation(op) => match op {
                OpDef::SelectionSet(ss) => {
                    h = mix(h, 1);
                    h = fold_opt_str(h, None);
                    h = mix(h, 0);
                    h = mix(h, 0);
                    h = fold_selection_set(h, ss);
                }
                OpDef::Query(q) => {
                    h = mix(h, 2);
                    h = fold_opt_str(h, q.name);
                    h = mix(h, q.variable_definitions.len() as u64);
                    for v in &q.variable_definitions {
                        h = fold_str(h, v.name);
                    }
                    h = mix(h, q.directives.len() as u64);
                    h = fold_selection_set(h, &q.selection_set);
                }
                OpDef::Mutation(m) => {
                    h = mix(h, 3);
                    h = fold_opt_str(h, m.name);
                    h = mix(h, m.variable_definitions.len() as u64);
                    for v in &m.variable_definitions {
                        h = fold_str(h, v.name);
                    }
                    h = mix(h, m.directives.len() as u64);
                    h = fold_selection_set(h, &m.selection_set);
                }
                OpDef::Subscription(s) => {
                    h = mix(h, 4);
                    h = fold_opt_str(h, s.name);
                    h = mix(h, s.variable_definitions.len() as u64);
                    for v in &s.variable_definitions {
                        h = fold_str(h, v.name);
                    }
                    h = mix(h, s.directives.len() as u64);
                    h = fold_selection_set(h, &s.selection_set);
                }
            },
            QDef::Fragment(frag) => {
                h = mix(h, 5);
                h = fold_str(h, frag.name);
                let TypeCondition::On(tc) = frag.type_condition;
                h = fold_str(h, tc);
                h = mix(h, frag.directives.len() as u64);
                h = fold_selection_set(h, &frag.selection_set);
            }
        }
    }
    h
}

fn fold_schema_doc<'a>(mut h: u64, doc: &schema::Document<'a, &'a str>) -> u64 {
    h = mix(h, doc.definitions.len() as u64);
    for def in &doc.definitions {
        match def {
            SDef::SchemaDefinition(sc) => {
                h = mix(h, 40);
                h = fold_opt_str(h, sc.query);
                h = fold_opt_str(h, sc.mutation);
                h = fold_opt_str(h, sc.subscription);
            }
            SDef::TypeDefinition(td) => match td {
                TypeDefinition::Scalar(s) => {
                    h = mix(h, 10);
                    h = fold_str(h, s.name);
                }
                TypeDefinition::Object(o) => {
                    h = mix(h, 11);
                    h = fold_str(h, o.name);
                    h = mix(h, o.implements_interfaces.len() as u64);
                    h = mix(h, o.fields.len() as u64);
                    for f in &o.fields {
                        h = fold_str(h, f.name);
                        h = mix(h, f.arguments.len() as u64);
                    }
                }
                TypeDefinition::Interface(iface) => {
                    h = mix(h, 12);
                    h = fold_str(h, iface.name);
                    h = mix(h, iface.fields.len() as u64);
                    for f in &iface.fields {
                        h = fold_str(h, f.name);
                    }
                }
                TypeDefinition::Union(u) => {
                    h = mix(h, 13);
                    h = fold_str(h, u.name);
                    h = mix(h, u.types.len() as u64);
                    for t in &u.types {
                        h = fold_str(h, t);
                    }
                }
                TypeDefinition::Enum(e) => {
                    h = mix(h, 14);
                    h = fold_str(h, e.name);
                    h = mix(h, e.values.len() as u64);
                    for v in &e.values {
                        h = fold_str(h, v.name);
                    }
                }
                TypeDefinition::InputObject(inp) => {
                    h = mix(h, 15);
                    h = fold_str(h, inp.name);
                    h = mix(h, inp.fields.len() as u64);
                    for f in &inp.fields {
                        h = fold_str(h, f.name);
                    }
                }
            },
            SDef::TypeExtension(te) => {
                h = mix(h, 20);
                match te {
                    TypeExtension::Object(o) => {
                        h = fold_str(h, o.name);
                        h = mix(h, o.fields.len() as u64);
                    }
                    TypeExtension::Scalar(s) => h = fold_str(h, s.name),
                    TypeExtension::Interface(iface) => h = fold_str(h, iface.name),
                    TypeExtension::Union(u) => h = fold_str(h, u.name),
                    TypeExtension::Enum(e) => h = fold_str(h, e.name),
                    TypeExtension::InputObject(inp) => h = fold_str(h, inp.name),
                }
            }
            SDef::DirectiveDefinition(d) => {
                h = mix(h, 30);
                h = fold_str(h, d.name);
                h = mix(h, d.arguments.len() as u64);
                h = mix(h, d.locations.len() as u64);
            }
        }
    }
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    let sep = match data.iter().position(|&b| b == 0) {
        Some(i) => i,
        None => return REJECTED,
    };

    let mut h = FNV_OFFSET;
    let mut q_count: u64 = 0;
    for raw in data[..sep].split(|&b| b == 0x1e) {
        if raw.is_empty() {
            continue;
        }
        let src = match std::str::from_utf8(raw) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let doc = match query::parse_query::<&str>(src) {
            Ok(d) => d,
            Err(_) => return REJECTED,
        };
        h = fold_query_doc(h, &doc);

        let minified = match query::minify_query(src.to_string()) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let reparsed = match query::parse_query::<&str>(&minified) {
            Ok(d) => d,
            Err(_) => return REJECTED,
        };
        h = mix(h, reparsed.definitions.len() as u64);
        q_count += 1;
    }
    h = mix(h, q_count);

    let mut s_count: u64 = 0;
    for raw in data[sep + 1..].split(|&b| b == 0x1e) {
        if raw.is_empty() {
            continue;
        }
        let src = match std::str::from_utf8(raw) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let doc = match schema::parse_schema::<&str>(src) {
            Ok(d) => d,
            Err(_) => return REJECTED,
        };
        h = fold_schema_doc(h, &doc);
        s_count += 1;
    }
    h = mix(h, s_count);

    if q_count == 0 || s_count == 0 {
        return REJECTED;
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
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ seed64 ^ i);
    }
    h
}
