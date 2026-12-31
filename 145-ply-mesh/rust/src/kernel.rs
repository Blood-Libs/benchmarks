use std::io::{BufRead, Cursor};

use ply_rs::parser::Parser;
use ply_rs::ply::{ElementDef, Encoding, Property, PropertyAccess, PropertyType, ScalarType};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[derive(Default)]
struct Vertex {
    x: f32,
    y: f32,
    z: f32,
    nx: f32,
    ny: f32,
    nz: f32,
    r: u8,
    g: u8,
    b: u8,
}

impl PropertyAccess for Vertex {
    fn new() -> Self {
        Self::default()
    }

    fn set_property(&mut self, key: String, property: Property) {
        match (key.as_str(), property) {
            ("x", Property::Float(v)) => self.x = v,
            ("y", Property::Float(v)) => self.y = v,
            ("z", Property::Float(v)) => self.z = v,
            ("nx", Property::Float(v)) => self.nx = v,
            ("ny", Property::Float(v)) => self.ny = v,
            ("nz", Property::Float(v)) => self.nz = v,
            ("r", Property::UChar(v)) => self.r = v,
            ("g", Property::UChar(v)) => self.g = v,
            ("b", Property::UChar(v)) => self.b = v,
            _ => {}
        }
    }
}

#[derive(Default)]
struct Face {
    vertex_indices: Vec<i32>,
}

impl PropertyAccess for Face {
    fn new() -> Self {
        Self::default()
    }

    fn set_property(&mut self, key: String, property: Property) {
        if let ("vertex_indices", Property::ListInt(v)) = (key.as_str(), property) {
            self.vertex_indices = v;
        }
    }
}

#[inline]
fn fold_vertex(mut h: u64, v: &Vertex) -> u64 {
    h = mix(h, v.x.to_bits() as u64);
    h = mix(h, v.y.to_bits() as u64);
    h = mix(h, v.z.to_bits() as u64);
    h = mix(h, v.nx.to_bits() as u64);
    h = mix(h, v.ny.to_bits() as u64);
    h = mix(h, v.nz.to_bits() as u64);
    let rgb = ((v.r as u64) << 16) | ((v.g as u64) << 8) | (v.b as u64);
    mix(h, rgb)
}

#[inline]
fn fold_face(mut h: u64, f: &Face) -> u64 {
    h = mix(h, f.vertex_indices.len() as u64);
    for &idx in &f.vertex_indices {
        h = mix(h, (idx as u32) as u64);
    }
    h
}

fn validate_vertex_schema(elem: &ElementDef) -> bool {
    let expected: [(&str, PropertyType); 9] = [
        ("x", PropertyType::Scalar(ScalarType::Float)),
        ("y", PropertyType::Scalar(ScalarType::Float)),
        ("z", PropertyType::Scalar(ScalarType::Float)),
        ("nx", PropertyType::Scalar(ScalarType::Float)),
        ("ny", PropertyType::Scalar(ScalarType::Float)),
        ("nz", PropertyType::Scalar(ScalarType::Float)),
        ("r", PropertyType::Scalar(ScalarType::UChar)),
        ("g", PropertyType::Scalar(ScalarType::UChar)),
        ("b", PropertyType::Scalar(ScalarType::UChar)),
    ];
    if elem.properties.len() != expected.len() {
        return false;
    }
    for ((k, p), (ek, et)) in elem.properties.iter().zip(expected.iter()) {
        if k.as_str() != *ek || p.data_type != *et {
            return false;
        }
    }
    true
}

fn validate_face_schema(elem: &ElementDef) -> bool {
    if elem.properties.len() != 1 {
        return false;
    }
    match elem.properties.iter().next() {
        Some((k, p)) => {
            k.as_str() == "vertex_indices"
                && p.data_type == PropertyType::List(ScalarType::UChar, ScalarType::Int)
        }
        None => false,
    }
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let n = data.len();
    let mut pos: usize = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut file_count: u64 = 0;
    let mut total_vertices: u64 = 0;
    let mut total_faces: u64 = 0;

    let vertex_parser = Parser::<Vertex>::new();
    let face_parser = Parser::<Face>::new();
    let mut line_buf = String::new();

    while pos < n {
        if n - pos < 4 {
            return None;
        }
        let flen = u32::from_be_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]])
            as usize;
        pos += 4;
        if flen == 0 || n - pos < flen {
            return None;
        }
        let ply = &data[pos..pos + flen];
        pos += flen;

        let mut cursor = Cursor::new(ply);
        let header = vertex_parser.read_header(&mut cursor).ok()?;
        if header.version.major != 1 || header.version.minor != 0 {
            return None;
        }

        let enc_tag: u64 = match header.encoding {
            Encoding::Ascii => 1,
            Encoding::BinaryLittleEndian => 2,
            Encoding::BinaryBigEndian => 3,
        };
        h = mix(h, 0x10);
        h = mix(h, enc_tag);
        h = mix(h, header.version.major as u64);
        h = mix(h, header.version.minor as u64);
        h = mix(h, header.comments.len() as u64);
        h = mix(h, header.obj_infos.len() as u64);
        h = mix(h, header.elements.len() as u64);

        for (_name, elem_def) in &header.elements {
            match elem_def.name.as_str() {
                "vertex" => {
                    if !validate_vertex_schema(elem_def) {
                        return None;
                    }
                    let cnt = elem_def.count;
                    h = mix(h, 0x20);
                    h = mix(h, cnt as u64);
                    match header.encoding {
                        Encoding::Ascii => {
                            for _ in 0..cnt {
                                line_buf.clear();
                                let nread = cursor.read_line(&mut line_buf).ok()?;
                                if nread == 0 {
                                    return None;
                                }
                                let v = vertex_parser
                                    .read_ascii_element(&line_buf, elem_def)
                                    .ok()?;
                                h = fold_vertex(h, &v);
                            }
                        }
                        Encoding::BinaryLittleEndian => {
                            for _ in 0..cnt {
                                let v = vertex_parser
                                    .read_little_endian_element(&mut cursor, elem_def)
                                    .ok()?;
                                h = fold_vertex(h, &v);
                            }
                        }
                        Encoding::BinaryBigEndian => {
                            for _ in 0..cnt {
                                let v = vertex_parser
                                    .read_big_endian_element(&mut cursor, elem_def)
                                    .ok()?;
                                h = fold_vertex(h, &v);
                            }
                        }
                    }
                    total_vertices += cnt as u64;
                }
                "face" => {
                    if !validate_face_schema(elem_def) {
                        return None;
                    }
                    let cnt = elem_def.count;
                    h = mix(h, 0x30);
                    h = mix(h, cnt as u64);
                    match header.encoding {
                        Encoding::Ascii => {
                            for _ in 0..cnt {
                                line_buf.clear();
                                let nread = cursor.read_line(&mut line_buf).ok()?;
                                if nread == 0 {
                                    return None;
                                }
                                let f = face_parser
                                    .read_ascii_element(&line_buf, elem_def)
                                    .ok()?;
                                h = fold_face(h, &f);
                            }
                        }
                        Encoding::BinaryLittleEndian => {
                            for _ in 0..cnt {
                                let f = face_parser
                                    .read_little_endian_element(&mut cursor, elem_def)
                                    .ok()?;
                                h = fold_face(h, &f);
                            }
                        }
                        Encoding::BinaryBigEndian => {
                            for _ in 0..cnt {
                                let f = face_parser
                                    .read_big_endian_element(&mut cursor, elem_def)
                                    .ok()?;
                                h = fold_face(h, &f);
                            }
                        }
                    }
                    total_faces += cnt as u64;
                }
                _ => return None,
            }
        }

        file_count += 1;
    }

    if file_count == 0 || total_vertices == 0 || total_faces == 0 {
        return None;
    }
    h = mix(h, file_count);
    h = mix(h, total_vertices);
    Some(mix(h, total_faces))
}

pub fn one_call(data: &[u8]) -> u64 {
    one_call_inner(data).unwrap_or(REJECTED)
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
