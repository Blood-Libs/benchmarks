use openapiv3::{OpenAPI, Operation, ReferenceOr, Response, Schema, SchemaKind, Type};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_bytes(mut h: u64, bs: &[u8]) -> u64 {
    for &b in bs {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline]
fn fold_str(h: u64, s: &str) -> u64 {
    let bs = s.as_bytes();
    fold_bytes(mix(h, bs.len() as u64), bs)
}

fn schema_obj_counts(sc: &Schema) -> (u64, u64) {
    match &sc.schema_kind {
        SchemaKind::Type(Type::Object(o)) => (o.properties.len() as u64, o.required.len() as u64),
        SchemaKind::Any(a) => (a.properties.len() as u64, a.required.len() as u64),
        _ => (0, 0),
    }
}

fn fold_operation(h0: u64, method: &str, op: &Operation) -> u64 {
    let mut h = fold_str(h0, method);
    match &op.operation_id {
        Some(oid) => {
            h = mix(h, 1);
            h = fold_str(h, oid);
        }
        None => {
            h = mix(h, 0);
        }
    }
    h = mix(h, op.tags.len() as u64);
    h = mix(h, op.parameters.len() as u64);
    for p in &op.parameters {
        match p {
            ReferenceOr::Reference { reference } => {
                h = mix(h, 0);
                h = fold_str(h, reference);
            }
            ReferenceOr::Item(param) => {
                let pdata = param.parameter_data_ref();
                h = mix(h, 1);
                h = fold_str(h, &pdata.name);
                h = mix(h, if pdata.required { 1 } else { 0 });
            }
        }
    }
    h = mix(h, if op.request_body.is_some() { 1 } else { 0 });
    h = mix(h, if op.responses.default.is_some() { 1 } else { 0 });

    let mut resps: Vec<(String, &ReferenceOr<Response>)> = op
        .responses
        .responses
        .iter()
        .map(|(sc, r)| (sc.to_string(), r))
        .collect();
    resps.sort_unstable_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));
    h = mix(h, resps.len() as u64);
    for (code_str, r) in &resps {
        h = fold_str(h, code_str);
        match r {
            ReferenceOr::Reference { reference } => {
                h = mix(h, 0);
                h = fold_str(h, reference);
            }
            ReferenceOr::Item(resp) => {
                h = mix(h, 1);
                h = fold_str(h, &resp.description);
                h = mix(h, resp.content.len() as u64);
            }
        }
    }
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut doc_count: u64 = 0;

    for chunk in data.split(|&b| b == 0) {
        if chunk.is_empty() {
            return REJECTED;
        }
        let src = match core::str::from_utf8(chunk) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };

        let spec: OpenAPI = match serde_json::from_str(src) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };

        h = fold_str(h, &spec.openapi);
        h = fold_str(h, &spec.info.title);
        h = fold_str(h, &spec.info.version);

        h = mix(h, spec.servers.len() as u64);
        for srv in &spec.servers {
            h = fold_str(h, &srv.url);
        }

        h = mix(h, spec.tags.len() as u64);
        for tag in &spec.tags {
            h = fold_str(h, &tag.name);
        }

        let mut paths: Vec<(&str, &ReferenceOr<openapiv3::PathItem>)> = spec
            .paths
            .paths
            .iter()
            .map(|(k, v)| (k.as_str(), v))
            .collect();
        paths.sort_unstable_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));
        h = mix(h, paths.len() as u64);

        for &(pkey, pval) in &paths {
            h = fold_str(h, pkey);
            match pval {
                ReferenceOr::Reference { reference } => {
                    h = mix(h, 0);
                    h = fold_str(h, reference);
                }
                ReferenceOr::Item(item) => {
                    h = mix(h, 1);
                    h = mix(h, item.parameters.len() as u64);
                    let ops: Vec<(&str, &Operation)> = item.iter().collect();
                    h = mix(h, ops.len() as u64);
                    for &(method, op) in &ops {
                        h = fold_operation(h, method, op);
                    }
                }
            }
        }

        match &spec.components {
            None => {
                h = mix(h, 0);
            }
            Some(comp) => {
                h = mix(h, 1);

                // Schemas (sorted by name)
                let mut schemas: Vec<(&str, &ReferenceOr<Schema>)> = comp
                    .schemas
                    .iter()
                    .map(|(k, v)| (k.as_str(), v))
                    .collect();
                schemas.sort_unstable_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));
                h = mix(h, schemas.len() as u64);
                for &(sname, sval) in &schemas {
                    h = fold_str(h, sname);
                    match sval {
                        ReferenceOr::Reference { reference } => {
                            h = mix(h, 0);
                            h = fold_str(h, reference);
                        }
                        ReferenceOr::Item(sc) => {
                            let (props, reqs) = schema_obj_counts(sc);
                            h = mix(h, 1);
                            h = mix(h, props);
                            h = mix(h, reqs);
                        }
                    }
                }

                // Parameters (sorted by name)
                let mut cparams: Vec<&str> = comp.parameters.keys().map(|k| k.as_str()).collect();
                cparams.sort_unstable_by(|a, b| a.as_bytes().cmp(b.as_bytes()));
                h = mix(h, cparams.len() as u64);
                for k in cparams {
                    h = fold_str(h, k);
                }

                // Responses (sorted by name)
                let mut cresps: Vec<&str> = comp.responses.keys().map(|k| k.as_str()).collect();
                cresps.sort_unstable_by(|a, b| a.as_bytes().cmp(b.as_bytes()));
                h = mix(h, cresps.len() as u64);
                for k in cresps {
                    h = fold_str(h, k);
                }

                // Security schemes (sorted by name)
                let mut sschemes: Vec<&str> =
                    comp.security_schemes.keys().map(|k| k.as_str()).collect();
                sschemes.sort_unstable_by(|a, b| a.as_bytes().cmp(b.as_bytes()));
                h = mix(h, sschemes.len() as u64);
                for k in sschemes {
                    h = fold_str(h, k);
                }
            }
        }

        doc_count += 1;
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
