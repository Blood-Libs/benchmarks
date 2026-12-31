use std::io::Cursor;

use soundfont::raw::{
    ControllerPalette, GeneralPalette, GeneratorAmount, ModulatorSource, ModulatorTransform,
    SampleLink, SourceDirection, SourcePolarity, SourceType,
};
use soundfont::{SoundFont2, Zone};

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
fn fold_opt_str(h: u64, opt: &Option<String>) -> u64 {
    match opt {
        Some(s) => fold_str(mix(h, 1), s),
        None => mix(h, 0),
    }
}

#[inline(always)]
fn general_palette_raw(gp: GeneralPalette) -> u8 {
    match gp {
        GeneralPalette::NoController => 0,
        GeneralPalette::NoteOnVelocity => 2,
        GeneralPalette::NoteOnKeyNumber => 3,
        GeneralPalette::PolyPressure => 10,
        GeneralPalette::ChannelPressure => 13,
        GeneralPalette::PitchWheel => 14,
        GeneralPalette::PitchWheelSensitivity => 16,
        GeneralPalette::Link => 127,
        GeneralPalette::Unknown(v) => v & 0x7f,
    }
}

#[inline(always)]
fn source_type_raw(st: SourceType) -> u8 {
    match st {
        SourceType::Linear => 0,
        SourceType::Concave => 1,
        SourceType::Convex => 2,
        SourceType::Switch => 3,
        SourceType::Unknown(v) => v & 0x3f,
    }
}

#[inline(always)]
fn mod_src_raw(ms: ModulatorSource) -> u16 {
    let idx: u16 = match ms.controller_palette {
        ControllerPalette::General(gp) => general_palette_raw(gp) as u16,
        ControllerPalette::Midi(cc) => ((cc & 0x7f) as u16) | 0x0080,
    };
    let dir: u16 = match ms.direction {
        SourceDirection::Positive => 0,
        SourceDirection::Negative => 0x0100,
    };
    let pol: u16 = match ms.polarity {
        SourcePolarity::Unipolar => 0,
        SourcePolarity::Bipolar => 0x0200,
    };
    let st: u16 = ((source_type_raw(ms.ty) as u16) & 0x3f) << 10;
    idx | dir | pol | st
}

#[inline(always)]
fn mod_transform_raw(t: ModulatorTransform) -> u16 {
    match t {
        ModulatorTransform::Linear => 0,
        ModulatorTransform::Absolute => 2,
    }
}

#[inline(always)]
fn sample_link_raw(sl: SampleLink) -> u16 {
    sl as u16
}

fn fold_zones(mut h: u64, zones: &[Zone]) -> u64 {
    h = mix(h, zones.len() as u64);
    for z in zones {
        h = mix(h, z.gen_list.len() as u64);
        for g in &z.gen_list {
            h = mix(h, g.ty.as_raw() as u64);
            match &g.amount {
                GeneratorAmount::Range(r) => {
                    h = mix(h, 1);
                    h = mix(h, r.low as u64);
                    h = mix(h, r.high as u64);
                }
                GeneratorAmount::U16(v) => {
                    h = mix(h, 2);
                    h = mix(h, *v as u64);
                }
                GeneratorAmount::I16(v) => {
                    h = mix(h, 3);
                    h = mix(h, (*v as u16) as u64);
                }
            }
        }
        h = mix(h, z.mod_list.len() as u64);
        for m in &z.mod_list {
            h = mix(h, mod_src_raw(m.src) as u64);
            h = mix(h, (m.dest as u16) as u64);
            h = mix(h, (m.amount as u16) as u64);
            h = mix(h, mod_src_raw(m.amt_src) as u64);
            h = mix(h, mod_transform_raw(m.transform) as u64);
        }
    }
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    // Guard against upstream soundfont 0.1.0 assert_eq! panics on malformed RIFF magic/form.
    if data.len() < 12 || &data[0..4] != b"RIFF" || &data[8..12] != b"sfbk" {
        return REJECTED;
    }

    let mut cursor = Cursor::new(data);
    let sf2 = match SoundFont2::load(&mut cursor) {
        Ok(s) => s,
        Err(_) => return REJECTED,
    };

    // 1. INFO metadata
    let mut h: u64 = FNV_OFFSET;
    h = mix(h, sf2.info.version.major as u64);
    h = mix(h, sf2.info.version.minor as u64);
    h = fold_str(h, &sf2.info.bank_name);
    h = fold_str(h, &sf2.info.sound_engine);
    h = fold_opt_str(h, &sf2.info.software);
    h = fold_opt_str(h, &sf2.info.creation_date);
    h = fold_opt_str(h, &sf2.info.engineers);
    h = fold_opt_str(h, &sf2.info.product);
    h = fold_opt_str(h, &sf2.info.copyright);
    h = fold_opt_str(h, &sf2.info.comments);

    // 2. Presets + zones + generators + modulators (EOP already filtered by soundfont 0.1.0)
    h = mix(h, sf2.presets.len() as u64);
    for p in &sf2.presets {
        h = fold_str(h, &p.header.name);
        h = mix(h, p.header.preset as u64);
        h = mix(h, p.header.bank as u64);
        h = mix(h, p.header.bag_id as u64);
        h = mix(h, p.header.library as u64);
        h = mix(h, p.header.genre as u64);
        h = mix(h, p.header.morphology as u64);
        h = fold_zones(h, &p.zones);
    }

    // 3. Instruments + zones + generators + modulators
    // Note: upstream soundfont 0.1.0 checks `header.name != "EOS"` instead of `"EOI"` in
    // SoundFont2::from_raw (src/lib.rs:129), leaving the canonical SF2 `"EOI"` terminator in
    // `sf2.instruments`; skip `"EOI"` here for spec-compliant instrument count & parity.
    let inst_count = sf2
        .instruments
        .iter()
        .filter(|i| i.header.name != "EOI")
        .count();
    h = mix(h, inst_count as u64);
    for inst in &sf2.instruments {
        if inst.header.name == "EOI" {
            continue;
        }
        h = fold_str(h, &inst.header.name);
        h = mix(h, inst.header.bag_id as u64);
        h = fold_zones(h, &inst.zones);
    }

    // 4. Sample headers (EOS already filtered by soundfont 0.1.0)
    h = mix(h, sf2.sample_headers.len() as u64);
    for sh in &sf2.sample_headers {
        h = fold_str(h, &sh.name);
        h = mix(h, sh.start as u64);
        h = mix(h, sh.end as u64);
        h = mix(h, sh.loop_start as u64);
        h = mix(h, sh.loop_end as u64);
        h = mix(h, sh.sample_rate as u64);
        h = mix(h, sh.origpitch as u64);
        h = mix(h, (sh.pitchadj as u8) as u64);
        h = mix(h, sh.sample_link as u64);
        h = mix(h, sample_link_raw(sh.sample_type) as u64);
    }

    // 5. SampleData (smpl offset/len + all 16-bit LE PCM samples + optional sm24)
    if let Some(smpl) = sf2.sample_data.smpl {
        let off = smpl.offset as usize;
        let len = smpl.len as usize;
        if (len & 1) != 0 || off.checked_add(len).map_or(true, |end| end > data.len()) {
            return REJECTED;
        }
        h = mix(h, 1);
        h = mix(h, smpl.offset);
        h = mix(h, smpl.len as u64);
        for chunk in data[off..off + len].chunks_exact(2) {
            let s = i16::from_le_bytes([chunk[0], chunk[1]]);
            h = mix(h, (s as u16) as u64);
        }
    } else {
        h = mix(h, 0);
    }

    if let Some(sm24) = sf2.sample_data.sm24 {
        h = mix(h, 1);
        h = mix(h, sm24.offset);
        h = mix(h, sm24.len as u64);
    } else {
        h = mix(h, 0);
    }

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
