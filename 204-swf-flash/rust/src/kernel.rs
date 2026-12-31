use swf::{
    Color, ColorTransform, FillStyle, Filter, Gradient, GradientInterpolation, GradientSpread,
    LineCapStyle, LineJoinStyle, Matrix, PlaceObjectAction, Rectangle, ShapeRecord, ShapeStyles,
    Tag, Twips,
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn mix_i32(h: u64, v: i32) -> u64 {
    mix(h, (v as u32) as u64)
}

#[inline(always)]
fn mix_i16(h: u64, v: i16) -> u64 {
    mix(h, (v as u16) as u64)
}

#[inline(always)]
fn mix_bytes(mut h: u64, s: &[u8]) -> u64 {
    h = mix(h, s.len() as u64);
    for &b in s {
        h = mix(h, b as u64);
    }
    h
}

#[inline(always)]
fn mix_color(h: u64, c: Color) -> u64 {
    let packed: u64 = ((c.r as u64) << 24)
        | ((c.g as u64) << 16)
        | ((c.b as u64) << 8)
        | (c.a as u64);
    mix(h, packed)
}

#[inline(always)]
fn mix_rect(mut h: u64, r: &Rectangle<Twips>) -> u64 {
    h = mix_i32(h, r.x_min.get());
    h = mix_i32(h, r.x_max.get());
    h = mix_i32(h, r.y_min.get());
    mix_i32(h, r.y_max.get())
}

#[inline(always)]
fn mix_matrix(mut h: u64, m: &Matrix) -> u64 {
    h = mix_i32(h, m.a.get());
    h = mix_i32(h, m.b.get());
    h = mix_i32(h, m.c.get());
    h = mix_i32(h, m.d.get());
    h = mix_i32(h, m.tx.get());
    mix_i32(h, m.ty.get())
}

#[inline(always)]
fn mix_cxform(mut h: u64, ct: &ColorTransform) -> u64 {
    h = mix_i16(h, ct.r_multiply.get());
    h = mix_i16(h, ct.g_multiply.get());
    h = mix_i16(h, ct.b_multiply.get());
    h = mix_i16(h, ct.a_multiply.get());
    h = mix_i16(h, ct.r_add);
    h = mix_i16(h, ct.g_add);
    h = mix_i16(h, ct.b_add);
    mix_i16(h, ct.a_add)
}

fn mix_gradient(mut h: u64, g: &Gradient) -> u64 {
    h = mix_matrix(h, &g.matrix);
    let spread = match g.spread {
        GradientSpread::Pad => 0u64,
        GradientSpread::Reflect => 1u64,
        GradientSpread::Repeat => 2u64,
    };
    let interp = match g.interpolation {
        GradientInterpolation::Rgb => 0u64,
        GradientInterpolation::LinearRgb => 1u64,
    };
    h = mix(h, spread);
    h = mix(h, interp);
    h = mix(h, g.records.len() as u64);
    for rec in &g.records {
        h = mix(h, rec.ratio as u64);
        h = mix_color(h, rec.color);
    }
    h
}

fn mix_fill_style(mut h: u64, fs: &FillStyle) -> u64 {
    match fs {
        FillStyle::Color(c) => {
            h = mix(h, 0);
            mix_color(h, *c)
        }
        FillStyle::LinearGradient(g) => {
            h = mix(h, 1);
            mix_gradient(h, g)
        }
        FillStyle::RadialGradient(g) => {
            h = mix(h, 2);
            mix_gradient(h, g)
        }
        FillStyle::FocalGradient {
            gradient,
            focal_point,
        } => {
            h = mix(h, 3);
            h = mix_gradient(h, gradient);
            mix_i16(h, focal_point.get())
        }
        FillStyle::Bitmap {
            id,
            matrix,
            is_smoothed,
            is_repeating,
        } => {
            h = mix(h, 4);
            h = mix(h, *id as u64);
            h = mix_matrix(h, matrix);
            let b = (if *is_smoothed { 2u64 } else { 0u64 })
                | (if *is_repeating { 1u64 } else { 0u64 });
            mix(h, b)
        }
    }
}

fn cap_to_u64(c: LineCapStyle) -> u64 {
    match c {
        LineCapStyle::Round => 0,
        LineCapStyle::None => 1,
        LineCapStyle::Square => 2,
    }
}

fn mix_shape_styles(mut h: u64, styles: &ShapeStyles) -> u64 {
    h = mix(h, styles.fill_styles.len() as u64);
    for f in &styles.fill_styles {
        h = mix_fill_style(h, f);
    }
    h = mix(h, styles.line_styles.len() as u64);
    for ls in &styles.line_styles {
        h = mix(h, ls.width().get() as u64);
        h = mix(h, cap_to_u64(ls.start_cap()));
        h = mix(h, cap_to_u64(ls.end_cap()));
        let (jcode, miter) = match ls.join_style() {
            LineJoinStyle::Round => (0u64, 0i16),
            LineJoinStyle::Bevel => (1u64, 0i16),
            LineJoinStyle::Miter(m) => (2u64, m.get()),
        };
        h = mix(h, jcode);
        h = mix_i16(h, miter);
        let bbits: u64 = (if ls.allow_close() { 1 } else { 0 })
            | (if ls.allow_scale_x() { 2 } else { 0 })
            | (if ls.allow_scale_y() { 4 } else { 0 })
            | (if ls.is_pixel_hinted() { 8 } else { 0 });
        h = mix(h, bbits);
        h = mix_fill_style(h, ls.fill_style());
    }
    h
}

fn mix_filter(mut h: u64, f: &Filter) -> u64 {
    match f {
        Filter::DropShadowFilter(ds) => {
            h = mix(h, 0);
            h = mix_color(h, ds.color);
            h = mix_i32(h, ds.blur_x.get());
            h = mix_i32(h, ds.blur_y.get());
            h = mix_i32(h, ds.angle.get());
            h = mix_i32(h, ds.distance.get());
            h = mix_i16(h, ds.strength.get());
            mix(h, ds.flags.bits() as u64)
        }
        Filter::BlurFilter(bf) => {
            h = mix(h, 1);
            h = mix_i32(h, bf.blur_x.get());
            h = mix_i32(h, bf.blur_y.get());
            mix(h, bf.flags.bits() as u64)
        }
        Filter::GlowFilter(gf) => {
            h = mix(h, 2);
            h = mix_color(h, gf.color);
            h = mix_i32(h, gf.blur_x.get());
            h = mix_i32(h, gf.blur_y.get());
            h = mix_i16(h, gf.strength.get());
            mix(h, gf.flags.bits() as u64)
        }
        Filter::BevelFilter(bv) => {
            h = mix(h, 3);
            h = mix_color(h, bv.highlight_color);
            h = mix_color(h, bv.shadow_color);
            h = mix_i32(h, bv.blur_x.get());
            h = mix_i32(h, bv.blur_y.get());
            h = mix_i32(h, bv.angle.get());
            h = mix_i32(h, bv.distance.get());
            h = mix_i16(h, bv.strength.get());
            mix(h, bv.flags.bits() as u64)
        }
        _ => mix(h, 99),
    }
}

struct FoldCounters {
    shapes: u64,
    sprites: u64,
    frames: u64,
    total_tags: u64,
}

fn fold_tags(tags: &[Tag<'_>], depth: u32, mut h: u64, cnt: &mut FoldCounters) -> Result<u64, ()> {
    for tag in tags {
        cnt.total_tags += 1;
        match tag {
            Tag::ShowFrame => {
                if depth == 0 {
                    cnt.frames += 1;
                }
                h = mix(h, 1);
            }
            Tag::SetBackgroundColor(c) => {
                h = mix(h, 9);
                h = mix_color(h, *c);
            }
            Tag::FileAttributes(fa) => {
                h = mix(h, 69);
                h = mix(h, fa.bits() as u64);
            }
            Tag::Metadata(s) => {
                h = mix(h, 77);
                h = mix_bytes(h, s.as_bytes());
            }
            Tag::ScriptLimits {
                max_recursion_depth,
                timeout_in_seconds,
            } => {
                h = mix(h, 65);
                h = mix(h, *max_recursion_depth as u64);
                h = mix(h, *timeout_in_seconds as u64);
            }
            Tag::FrameLabel(fl) => {
                h = mix(h, 43);
                h = mix_bytes(h, fl.label.as_bytes());
                h = mix(h, if fl.is_anchor { 1 } else { 0 });
            }
            Tag::ExportAssets(entries) => {
                h = mix(h, 56);
                h = mix(h, entries.len() as u64);
                for e in entries {
                    h = mix(h, e.id as u64);
                    h = mix_bytes(h, e.name.as_bytes());
                }
            }
            Tag::SymbolClass(entries) => {
                h = mix(h, 76);
                h = mix(h, entries.len() as u64);
                for e in entries {
                    h = mix(h, e.id as u64);
                    h = mix_bytes(h, e.class_name.as_bytes());
                }
            }
            Tag::DefineSceneAndFrameLabelData(sc) => {
                h = mix(h, 86);
                h = mix(h, sc.scenes.len() as u64);
                for e in &sc.scenes {
                    h = mix(h, e.frame_num as u64);
                    h = mix_bytes(h, e.label.as_bytes());
                }
                h = mix(h, sc.frame_labels.len() as u64);
                for e in &sc.frame_labels {
                    h = mix(h, e.frame_num as u64);
                    h = mix_bytes(h, e.label.as_bytes());
                }
            }
            Tag::DoAction(data) => {
                h = mix(h, 12);
                h = mix_bytes(h, data);
            }
            Tag::DoAbc2(abc) => {
                h = mix(h, 82);
                h = mix(h, abc.flags.bits() as u64);
                h = mix_bytes(h, abc.name.as_bytes());
                h = mix_bytes(h, abc.data);
            }
            Tag::RemoveObject(rm) => {
                h = mix(h, 28);
                h = mix(h, rm.depth as u64);
                if let Some(cid) = rm.character_id {
                    h = mix(h, 1);
                    h = mix(h, cid as u64);
                } else {
                    h = mix(h, 0);
                }
            }
            Tag::PlaceObject(po) => {
                h = mix(h, 26);
                h = mix(h, po.version as u64);
                h = mix(h, po.depth as u64);
                match po.action {
                    PlaceObjectAction::None => {
                        h = mix(h, 0);
                        h = mix(h, 0);
                    }
                    PlaceObjectAction::Modify => {
                        h = mix(h, 1);
                        h = mix(h, 0);
                    }
                    PlaceObjectAction::Place(cid) => {
                        h = mix(h, 2);
                        h = mix(h, cid as u64);
                    }
                    PlaceObjectAction::Replace(cid) => {
                        h = mix(h, 3);
                        h = mix(h, cid as u64);
                    }
                }
                if let Some(ref m) = po.matrix {
                    h = mix(h, 1);
                    h = mix_matrix(h, m);
                } else {
                    h = mix(h, 0);
                }
                if let Some(ref ct) = po.color_transform {
                    h = mix(h, 1);
                    h = mix_cxform(h, ct);
                } else {
                    h = mix(h, 0);
                }
                if let Some(r) = po.ratio {
                    h = mix(h, 1);
                    h = mix(h, r as u64);
                } else {
                    h = mix(h, 0);
                }
                if let Some(nm) = po.name {
                    h = mix(h, 1);
                    h = mix_bytes(h, nm.as_bytes());
                } else {
                    h = mix(h, 0);
                }
                if let Some(cd) = po.clip_depth {
                    h = mix(h, 1);
                    h = mix(h, cd as u64);
                } else {
                    h = mix(h, 0);
                }
                if let Some(cn) = po.class_name {
                    h = mix(h, 1);
                    h = mix_bytes(h, cn.as_bytes());
                } else {
                    h = mix(h, 0);
                }
                if let Some(bm) = po.blend_mode {
                    h = mix(h, 1);
                    h = mix(h, bm as u8 as u64);
                } else {
                    h = mix(h, 0);
                }
                if let Some(cb) = po.is_bitmap_cached {
                    h = mix(h, 1);
                    h = mix(h, if cb { 1 } else { 0 });
                } else {
                    h = mix(h, 0);
                }
                if let Some(vis) = po.is_visible {
                    h = mix(h, 1);
                    h = mix(h, if vis { 1 } else { 0 });
                } else {
                    h = mix(h, 0);
                }
                if let Some(bg) = po.background_color {
                    h = mix(h, 1);
                    h = mix_color(h, bg);
                } else {
                    h = mix(h, 0);
                }
                if let Some(ref fs) = po.filters {
                    h = mix(h, fs.len() as u64);
                    for f in fs {
                        h = mix_filter(h, f);
                    }
                } else {
                    h = mix(h, 0);
                }
            }
            Tag::DefineShape(sh) => {
                cnt.shapes += 1;
                h = mix(h, 32);
                h = mix(h, sh.version as u64);
                h = mix(h, sh.id as u64);
                h = mix_rect(h, &sh.shape_bounds);
                h = mix_rect(h, &sh.edge_bounds);
                h = mix(h, sh.flags.bits() as u64);
                h = mix_shape_styles(h, &sh.styles);
                for rec in &sh.shape {
                    match rec {
                        ShapeRecord::StraightEdge { delta } => {
                            h = mix(h, 1);
                            h = mix_i32(h, delta.dx.get());
                            h = mix_i32(h, delta.dy.get());
                        }
                        ShapeRecord::CurvedEdge {
                            control_delta,
                            anchor_delta,
                        } => {
                            h = mix(h, 2);
                            h = mix_i32(h, control_delta.dx.get());
                            h = mix_i32(h, control_delta.dy.get());
                            h = mix_i32(h, anchor_delta.dx.get());
                            h = mix_i32(h, anchor_delta.dy.get());
                        }
                        ShapeRecord::StyleChange(sc) => {
                            h = mix(h, 3);
                            if let Some(pt) = sc.move_to {
                                h = mix(h, 1);
                                h = mix_i32(h, pt.x.get());
                                h = mix_i32(h, pt.y.get());
                            } else {
                                h = mix(h, 0);
                            }
                            if let Some(f0) = sc.fill_style_0 {
                                h = mix(h, 1);
                                h = mix(h, f0 as u64);
                            } else {
                                h = mix(h, 0);
                            }
                            if let Some(f1) = sc.fill_style_1 {
                                h = mix(h, 1);
                                h = mix(h, f1 as u64);
                            } else {
                                h = mix(h, 0);
                            }
                            if let Some(ls) = sc.line_style {
                                h = mix(h, 1);
                                h = mix(h, ls as u64);
                            } else {
                                h = mix(h, 0);
                            }
                            if let Some(ref ns) = sc.new_styles {
                                h = mix(h, 1);
                                h = mix_shape_styles(h, ns);
                            } else {
                                h = mix(h, 0);
                            }
                        }
                    }
                }
                h = mix(h, sh.shape.len() as u64);
            }
            Tag::DefineSprite(sp) => {
                cnt.sprites += 1;
                h = mix(h, 39);
                h = mix(h, sp.id as u64);
                h = mix(h, sp.num_frames as u64);
                h = fold_tags(&sp.tags, depth + 1, h, cnt)?;
            }
            _ => return Err(()),
        }
    }
    Ok(mix(h, tags.len() as u64))
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.len() < 8 {
        return REJECTED;
    }
    let swf_buf = match swf::decompress_swf(data) {
        Ok(b) => b,
        Err(_) => return REJECTED,
    };
    let parsed = match swf::parse_swf(&swf_buf) {
        Ok(s) => s,
        Err(_) => return REJECTED,
    };

    let hdr = &parsed.header;
    let fa_raw: u64 = (if hdr.use_direct_blit() { 0x40 } else { 0 })
        | (if hdr.use_gpu() { 0x20 } else { 0 })
        | (if hdr.has_metadata() { 0x10 } else { 0 })
        | (if hdr.is_action_script_3() { 0x08 } else { 0 })
        | (if hdr.use_network_sandbox() { 0x01 } else { 0 });

    let mut h = FNV_OFFSET;
    h = mix(h, hdr.version() as u64);
    h = mix(h, (hdr.uncompressed_len() as u32) as u64);
    h = mix_rect(h, hdr.stage_size());
    h = mix_i16(h, hdr.frame_rate().get());
    h = mix(h, hdr.num_frames() as u64);
    h = mix(h, fa_raw);
    if let Some(bg) = hdr.background_color() {
        h = mix(h, 1);
        h = mix_color(h, bg);
    } else {
        h = mix(h, 0);
    }

    let mut cnt = FoldCounters {
        shapes: 0,
        sprites: 0,
        frames: 0,
        total_tags: 0,
    };
    h = match fold_tags(&parsed.tags, 0, h, &mut cnt) {
        Ok(v) => v,
        Err(()) => return REJECTED,
    };
    if cnt.total_tags == 0 || cnt.shapes == 0 || cnt.sprites == 0 || cnt.frames == 0 {
        return REJECTED;
    }
    h = mix(h, cnt.shapes);
    h = mix(h, cnt.sprites);
    h = mix(h, cnt.frames);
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
