use std::io::{BufReader, Cursor};

use gerber_parser::gerber_types::{
    Aperture, ApertureAttribute, ApertureBlock, ApertureFunction, AttributeDeletionCriterion,
    Command, CommentContent, CoordinateMode, CoordinateNumber, CopperType, DCode, ExtendedCode,
    ExtendedPosition, FiducialScope, FileAttribute, FileFunction, FilePolarity, FunctionCode,
    GCode, InterpolationMode, MCode, Mirroring, Net, ObjectAttribute, Operation, Part, Polarity,
    QuadrantMode, SmdPadType, StepAndRepeat, Unit, ZeroOmission,
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, b: &[u8]) -> u64 {
    for &byte in b {
        h = (h ^ (byte as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn fold_str(h: u64, s: &str) -> u64 {
    let b = s.as_bytes();
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline(always)]
fn coord_to_nano(cn: CoordinateNumber) -> i64 {
    // CoordinateNumber stores exact 6-decimal nano i64 (< 10^12 << 2^53), so f64 round-trip is exact.
    let f: f64 = f64::from(cn);
    (f * 1_000_000.0).round() as i64
}

#[inline(always)]
fn fold_opt_coord(h: u64, c: Option<CoordinateNumber>) -> u64 {
    match c {
        None => mix(h, 0),
        Some(cn) => mix(mix(h, 1), coord_to_nano(cn) as u64),
    }
}

#[inline(always)]
fn fold_opt_f64(h: u64, v: Option<f64>) -> u64 {
    match v {
        None => mix(h, 0),
        Some(x) => mix(mix(h, 1), x.to_bits()),
    }
}

fn fold_file_attr(mut h: u64, fa: &FileAttribute) -> u64 {
    h = mix(h, 10);
    match fa {
        FileAttribute::GenerationSoftware(gs) => {
            h = mix(h, 1);
            h = fold_str(h, &gs.vendor);
            h = fold_str(h, &gs.application);
            if let Some(v) = gs.version.as_deref() {
                h = fold_str(h, v);
            }
            h
        }
        FileAttribute::Part(p) => {
            h = mix(h, 2);
            let code: u64 = match p {
                Part::Single => 1,
                Part::Array => 2,
                Part::FabricationPanel => 3,
                Part::Coupon => 4,
                Part::Other(_) => 5,
            };
            mix(h, code)
        }
        FileAttribute::FileFunction(ff) => {
            h = mix(h, 3);
            match ff {
                FileFunction::Copper {
                    layer,
                    pos,
                    copper_type,
                } => {
                    h = mix(h, *layer as u64);
                    let pos_code: u64 = match pos {
                        ExtendedPosition::Top => 1,
                        ExtendedPosition::Inner => 2,
                        ExtendedPosition::Bottom => 3,
                    };
                    let type_code: u64 = match copper_type {
                        None => 0,
                        Some(CopperType::Plane) => 1,
                        Some(CopperType::Signal) => 2,
                        Some(CopperType::Mixed) => 3,
                        Some(CopperType::Hatched) => 4,
                    };
                    h = mix(h, pos_code);
                    mix(h, type_code)
                }
                _ => mix(h, 99),
            }
        }
        FileAttribute::FilePolarity(pol) => {
            h = mix(h, 4);
            let code: u64 = match pol {
                FilePolarity::Positive => 1,
                FilePolarity::Negative => 2,
            };
            mix(h, code)
        }
        FileAttribute::Md5(s) => {
            h = mix(h, 5);
            fold_str(h, s)
        }
        FileAttribute::UserDefined { name, .. } => {
            h = mix(h, 99);
            fold_str(h, name)
        }
        _ => mix(h, 99),
    }
}

fn fold_aperture_attr(mut h: u64, aa: &ApertureAttribute) -> u64 {
    h = mix(h, 11);
    match aa {
        ApertureAttribute::ApertureFunction(af) => {
            let code: u64 = match af {
                ApertureFunction::Conductor => 1,
                ApertureFunction::SmdPad(SmdPadType::CopperDefined) => 2,
                ApertureFunction::SmdPad(SmdPadType::SoldermaskDefined) => 3,
                ApertureFunction::ViaPad => 4,
                ApertureFunction::ComponentPad => 5,
                ApertureFunction::FiducialPad(FiducialScope::Local) => 6,
                ApertureFunction::FiducialPad(FiducialScope::Global) => 7,
                ApertureFunction::FiducialPad(FiducialScope::Panel) => 8,
                ApertureFunction::Border => 9,
                _ => 99,
            };
            mix(h, code)
        }
        _ => mix(h, 99),
    }
}

fn fold_object_attr(mut h: u64, oa: &ObjectAttribute) -> u64 {
    h = mix(h, 12);
    match oa {
        ObjectAttribute::Net(net) => {
            h = mix(h, 1);
            match net {
                Net::Connected(names) => {
                    h = mix(h, names.len() as u64);
                    for name in names {
                        h = fold_str(h, name);
                    }
                    h
                }
                Net::None => mix(h, 0),
                Net::NotConnected => fold_str(mix(h, 1), "N/C"),
            }
        }
        ObjectAttribute::Component(refdes) => {
            h = mix(h, 2);
            fold_str(h, refdes)
        }
        ObjectAttribute::Pin(pin) => {
            h = mix(h, 3);
            h = fold_str(h, &pin.refdes);
            h = fold_str(h, &pin.name);
            match pin.function.as_deref() {
                Some(f) => fold_str(mix(h, 1), f),
                None => mix(h, 0),
            }
        }
        _ => mix(h, 99),
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }
    let reader = BufReader::new(Cursor::new(data));
    let doc = match gerber_parser::parse(reader) {
        Ok(d) => d,
        Err(_) => return REJECTED,
    };

    let mut h: u64 = FNV_OFFSET;
    let mut cmd_count: u64 = 0;
    let mut aperture_count: u64 = 0;
    let mut op_count: u64 = 0;
    let mut saw_eof = false;

    for item in &doc.commands {
        let cmd = match item {
            Ok(c) => c,
            Err(_) => return REJECTED,
        };
        cmd_count += 1;
        match cmd {
            Command::ExtendedCode(ec) => match ec {
                ExtendedCode::CoordinateFormat(cf) => {
                    h = mix(h, 1);
                    h = mix(
                        h,
                        match cf.zero_omission {
                            ZeroOmission::Leading => 0,
                            ZeroOmission::Trailing => 1,
                        },
                    );
                    h = mix(
                        h,
                        match cf.coordinate_mode {
                            CoordinateMode::Absolute => 0,
                            CoordinateMode::Incremental => 1,
                        },
                    );
                    h = mix(h, cf.integer as u64);
                    h = mix(h, cf.decimal as u64);
                }
                ExtendedCode::Unit(u) => {
                    h = mix(h, 2);
                    h = mix(
                        h,
                        match u {
                            Unit::Millimeters => 0,
                            Unit::Inches => 1,
                        },
                    );
                }
                ExtendedCode::ApertureDefinition(ad) => {
                    aperture_count += 1;
                    h = mix(h, 3);
                    h = mix(h, ad.code as i64 as u64);
                    match &ad.aperture {
                        Aperture::Circle(c) => {
                            h = mix(h, 1);
                            h = mix(h, c.diameter.to_bits());
                            h = fold_opt_f64(h, c.hole_diameter);
                        }
                        Aperture::Rectangle(r) => {
                            h = mix(h, 2);
                            h = mix(h, r.x.to_bits());
                            h = mix(h, r.y.to_bits());
                            h = fold_opt_f64(h, r.hole_diameter);
                        }
                        Aperture::Obround(o) => {
                            h = mix(h, 3);
                            h = mix(h, o.x.to_bits());
                            h = mix(h, o.y.to_bits());
                            h = fold_opt_f64(h, o.hole_diameter);
                        }
                        Aperture::Polygon(p) => {
                            h = mix(h, 4);
                            h = mix(h, p.diameter.to_bits());
                            h = mix(h, p.vertices as u64);
                            h = fold_opt_f64(h, p.rotation);
                            h = fold_opt_f64(h, p.hole_diameter);
                        }
                        Aperture::Macro(name, _) => {
                            h = mix(h, 5);
                            h = fold_str(h, name);
                        }
                    }
                }
                ExtendedCode::LoadPolarity(pol) => {
                    h = mix(h, 4);
                    h = mix(
                        h,
                        match pol {
                            Polarity::Dark => 1,
                            Polarity::Clear => 0,
                        },
                    );
                }
                ExtendedCode::LoadMirroring(mir) => {
                    h = mix(h, 5);
                    h = mix(
                        h,
                        match mir {
                            Mirroring::None => 0,
                            Mirroring::X => 1,
                            Mirroring::Y => 2,
                            Mirroring::XY => 3,
                        },
                    );
                }
                ExtendedCode::LoadRotation(rot) => {
                    h = mix(h, 6);
                    h = mix(h, rot.rotation.to_bits());
                }
                ExtendedCode::LoadScaling(sc) => {
                    h = mix(h, 7);
                    h = mix(h, sc.scale.to_bits());
                }
                ExtendedCode::StepAndRepeat(sr) => match sr {
                    StepAndRepeat::Open {
                        repeat_x,
                        repeat_y,
                        distance_x,
                        distance_y,
                    } => {
                        h = mix(h, 8);
                        h = mix(h, 1);
                        h = mix(h, *repeat_x as u64);
                        h = mix(h, *repeat_y as u64);
                        h = mix(h, distance_x.to_bits());
                        h = mix(h, distance_y.to_bits());
                    }
                    StepAndRepeat::Close => {
                        h = mix(h, 8);
                        h = mix(h, 0);
                    }
                },
                ExtendedCode::ApertureBlock(ab) => match ab {
                    ApertureBlock::Open { code } => {
                        h = mix(h, 9);
                        h = mix(h, 1);
                        h = mix(h, *code as i64 as u64);
                    }
                    ApertureBlock::Close => {
                        h = mix(h, 9);
                        h = mix(h, 0);
                    }
                },
                ExtendedCode::FileAttribute(fa) => {
                    h = fold_file_attr(h, fa);
                }
                ExtendedCode::ApertureAttribute(aa) => {
                    h = fold_aperture_attr(h, aa);
                }
                ExtendedCode::ObjectAttribute(oa) => {
                    h = fold_object_attr(h, oa);
                }
                ExtendedCode::DeleteAttribute(del) => {
                    h = mix(h, 13);
                    match del {
                        AttributeDeletionCriterion::AllApertureAndObjectAttributes => {
                            h = mix(h, 0);
                        }
                        AttributeDeletionCriterion::SingleApertureAttribute(s)
                        | AttributeDeletionCriterion::SingleObjectAttribute(s) => {
                            h = mix(h, 1);
                            h = fold_str(h, s);
                        }
                    }
                }
                _ => {
                    h = mix(h, 255);
                }
            },
            Command::FunctionCode(fc) => match fc {
                FunctionCode::DCode(dc) => match dc {
                    DCode::Operation(op) => {
                        op_count += 1;
                        match op {
                            Operation::Interpolate(coords, offset) => {
                                h = mix(h, 20);
                                h = fold_opt_coord(h, coords.as_ref().and_then(|c| c.x));
                                h = fold_opt_coord(h, coords.as_ref().and_then(|c| c.y));
                                h = fold_opt_coord(h, offset.as_ref().and_then(|o| o.x));
                                h = fold_opt_coord(h, offset.as_ref().and_then(|o| o.y));
                            }
                            Operation::Move(coords) => {
                                h = mix(h, 21);
                                h = fold_opt_coord(h, coords.as_ref().and_then(|c| c.x));
                                h = fold_opt_coord(h, coords.as_ref().and_then(|c| c.y));
                            }
                            Operation::Flash(coords) => {
                                h = mix(h, 22);
                                h = fold_opt_coord(h, coords.as_ref().and_then(|c| c.x));
                                h = fold_opt_coord(h, coords.as_ref().and_then(|c| c.y));
                            }
                        }
                    }
                    DCode::SelectAperture(code) => {
                        h = mix(h, 23);
                        h = mix(h, *code as i64 as u64);
                    }
                },
                FunctionCode::GCode(gc) => match gc {
                    GCode::InterpolationMode(m) => {
                        h = mix(h, 24);
                        h = mix(
                            h,
                            match m {
                                InterpolationMode::Linear => 1,
                                InterpolationMode::ClockwiseCircular => 2,
                                InterpolationMode::CounterclockwiseCircular => 3,
                            },
                        );
                    }
                    GCode::Comment(cc) => {
                        h = mix(h, 25);
                        match cc {
                            CommentContent::String(s) => {
                                h = mix(h, 0);
                                h = fold_str(h, s);
                            }
                            CommentContent::Standard(_) => {
                                h = mix(h, 1);
                            }
                        }
                    }
                    GCode::RegionMode(enabled) => {
                        h = mix(h, 26);
                        h = mix(h, if *enabled { 1 } else { 0 });
                    }
                    GCode::QuadrantMode(q) => {
                        h = mix(h, 27);
                        h = mix(
                            h,
                            match q {
                                QuadrantMode::Single => 1,
                                QuadrantMode::Multi => 2,
                            },
                        );
                    }
                    _ => {
                        h = mix(h, 255);
                    }
                },
                FunctionCode::MCode(MCode::EndOfFile) => {
                    saw_eof = true;
                    h = mix(h, 28);
                }
            },
        }
    }

    if !saw_eof || cmd_count == 0 {
        return REJECTED;
    }
    h = mix(h, cmd_count);
    h = mix(h, aperture_count);
    h = mix(h, op_count);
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
