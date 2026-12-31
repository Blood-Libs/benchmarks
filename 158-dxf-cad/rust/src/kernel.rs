use std::io::Cursor;

use dxf::entities::EntityType;
use dxf::enums::AcadVersion;
use dxf::{Drawing, Point};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(h0: u64, b: &[u8]) -> u64 {
    let mut h = mix(h0, b.len() as u64);
    for &byte in b {
        h = mix(h, byte as u64);
    }
    h
}

#[inline(always)]
fn fold_f64(h: u64, v: f64) -> u64 {
    mix(h, v.to_bits())
}

#[inline(always)]
fn fold_point(h0: u64, p: &Point) -> u64 {
    let h = fold_f64(h0, p.x);
    let h = fold_f64(h, p.y);
    fold_f64(h, p.z)
}

#[inline(always)]
fn acad_version_rank(v: AcadVersion) -> u64 {
    match v {
        AcadVersion::R12 => 1,
        AcadVersion::R13 => 2,
        AcadVersion::R14 => 3,
        AcadVersion::R2000 => 4,
        AcadVersion::R2004 => 5,
        AcadVersion::R2007 => 6,
        AcadVersion::R2010 => 7,
        AcadVersion::R2013 => 8,
        AcadVersion::R2018 => 9,
        _ => 1,
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }
    let mut cursor = Cursor::new(data);
    let drawing = match Drawing::load(&mut cursor) {
        Ok(d) => d,
        Err(_) => return REJECTED,
    };

    let layers: Vec<_> = drawing.layers().collect();
    let entities: Vec<_> = drawing.entities().collect();
    if layers.is_empty() || entities.is_empty() {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;

    // 1. HEADER
    h = mix(h, 0x10);
    h = mix(h, acad_version_rank(drawing.header.version));
    h = fold_point(h, &drawing.header.insertion_base);
    h = fold_point(h, &drawing.header.minimum_drawing_extents);
    h = fold_point(h, &drawing.header.maximum_drawing_extents);
    h = fold_bytes(h, drawing.header.current_layer.as_bytes());

    // 2. TABLES -> LAYER
    h = mix(h, 0x20);
    h = mix(h, layers.len() as u64);
    for layer in &layers {
        h = fold_bytes(h, layer.name.as_bytes());
        h = mix(h, layer.color.index().unwrap_or(0) as u64);
        h = mix(h, if layer.is_layer_on { 1 } else { 0 });
        h = fold_bytes(h, layer.line_type_name.as_bytes());
    }

    // 3. ENTITIES
    h = mix(h, 0x30);
    h = mix(h, entities.len() as u64);
    for ent in &entities {
        h = fold_bytes(h, ent.common.layer.as_bytes());
        h = mix(h, ent.common.color.index().unwrap_or(0) as u64);
        match &ent.specific {
            EntityType::Line(ln) => {
                h = mix(h, 1);
                h = fold_point(h, &ln.p1);
                h = fold_point(h, &ln.p2);
            }
            EntityType::Circle(c) => {
                h = mix(h, 2);
                h = fold_point(h, &c.center);
                h = fold_f64(h, c.radius);
            }
            EntityType::Arc(a) => {
                h = mix(h, 3);
                h = fold_point(h, &a.center);
                h = fold_f64(h, a.radius);
                h = fold_f64(h, a.start_angle);
                h = fold_f64(h, a.end_angle);
            }
            EntityType::LwPolyline(lp) => {
                h = mix(h, 4);
                h = mix(h, (lp.flags as u32) as u64);
                h = mix(h, lp.vertices.len() as u64);
                for v in &lp.vertices {
                    h = fold_f64(h, v.x);
                    h = fold_f64(h, v.y);
                    h = fold_f64(h, v.starting_width);
                    h = fold_f64(h, v.ending_width);
                    h = fold_f64(h, v.bulge);
                }
            }
            EntityType::Face3D(f) => {
                h = mix(h, 5);
                h = fold_point(h, &f.first_corner);
                h = fold_point(h, &f.second_corner);
                h = fold_point(h, &f.third_corner);
                h = fold_point(h, &f.fourth_corner);
                h = mix(h, (f.edge_flags as u32) as u64);
            }
            EntityType::Text(t) => {
                h = mix(h, 6);
                h = fold_point(h, &t.location);
                h = fold_f64(h, t.text_height);
                h = fold_f64(h, t.rotation);
                h = fold_bytes(h, t.value.as_bytes());
            }
            EntityType::ModelPoint(pt) => {
                h = mix(h, 7);
                h = fold_point(h, &pt.location);
                h = fold_f64(h, pt.angle);
            }
            _ => return REJECTED,
        }
    }

    h = mix(h, layers.len() as u64);
    h = mix(h, entities.len() as u64);
    if h == REJECTED { h ^ 1 } else { h }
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
