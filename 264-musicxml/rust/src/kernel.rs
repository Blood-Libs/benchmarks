use musicxml::datatypes::{
    AccidentalValue, BarStyle, ClefSign, KindValue, Mode, NoteTypeValue, RightLeftMiddle,
    StartStop, StemValue, Step,
};
use musicxml::elements::{
    AudibleType, BeatEquation, DirectionTypeContents, DynamicsType, EncodingContents, GraceType,
    KeyContents, MeasureElement, MetronomeContents, NoteType, PartElement, PartListElement, Tie,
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
fn fold_str(h: u64, b: &[u8]) -> u64 {
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline(always)]
fn fold_opt_str(h: u64, opt: Option<&[u8]>) -> u64 {
    match opt {
        Some(s) => fold_str(mix(h, 1), s),
        None => mix(h, 0),
    }
}

#[inline(always)]
fn fold_opt_u64(h: u64, opt: Option<u64>) -> u64 {
    match opt {
        Some(v) => mix(mix(h, 1), v),
        None => mix(h, 0),
    }
}

#[inline(always)]
fn fold_opt_i32(h: u64, opt: Option<i32>) -> u64 {
    match opt {
        Some(v) => mix(mix(h, 1), (v as u32) as u64),
        None => mix(h, 0),
    }
}

#[inline(always)]
fn step_code(s: &Step) -> u64 {
    match s {
        Step::C => 1,
        Step::D => 2,
        Step::E => 3,
        Step::F => 4,
        Step::G => 5,
        Step::A => 6,
        Step::B => 7,
    }
}

#[inline(always)]
fn step_semitone(s: &Step) -> i32 {
    match s {
        Step::C => 0,
        Step::D => 2,
        Step::E => 4,
        Step::F => 5,
        Step::G => 7,
        Step::A => 9,
        Step::B => 11,
    }
}

#[inline(always)]
fn note_type_code(nt: &NoteTypeValue) -> u64 {
    match nt {
        NoteTypeValue::Maxima => 1,
        NoteTypeValue::Long => 2,
        NoteTypeValue::Breve => 3,
        NoteTypeValue::Whole => 4,
        NoteTypeValue::Half => 5,
        NoteTypeValue::Quarter => 6,
        NoteTypeValue::Eighth => 7,
        NoteTypeValue::Sixteenth => 8,
        NoteTypeValue::ThirtySecond => 9,
        NoteTypeValue::SixtyFourth => 10,
        NoteTypeValue::OneHundredTwentyEighth => 11,
        NoteTypeValue::TwoHundredFiftySixth => 12,
        NoteTypeValue::FiveHundredTwelfth => 13,
        NoteTypeValue::OneThousandTwentyFourth => 14,
    }
}

#[inline(always)]
fn accidental_code(a: &AccidentalValue) -> u64 {
    match a {
        AccidentalValue::Sharp => 1,
        AccidentalValue::Natural => 2,
        AccidentalValue::Flat => 3,
        AccidentalValue::DoubleSharp => 4,
        AccidentalValue::SharpSharp => 5,
        AccidentalValue::FlatFlat => 6,
        AccidentalValue::NaturalSharp => 7,
        AccidentalValue::NaturalFlat => 8,
        AccidentalValue::QuarterFlat => 9,
        AccidentalValue::QuarterSharp => 10,
        AccidentalValue::ThreeQuartersFlat => 11,
        AccidentalValue::ThreeQuartersSharp => 12,
        AccidentalValue::TripleSharp => 13,
        AccidentalValue::TripleFlat => 14,
        _ => 15,
    }
}

#[inline(always)]
fn clef_sign_code(s: &ClefSign) -> u64 {
    match s {
        ClefSign::G => 1,
        ClefSign::F => 2,
        ClefSign::C => 3,
        ClefSign::Percussion => 4,
        ClefSign::TAB => 5,
        ClefSign::Jianpu => 6,
        ClefSign::None => 7,
    }
}

#[inline(always)]
fn key_mode_code(m: &Mode) -> u64 {
    match m {
        Mode::Major => 1,
        Mode::Minor => 2,
        Mode::Dorian => 3,
        Mode::Phrygian => 4,
        Mode::Lydian => 5,
        Mode::Mixolydian => 6,
        Mode::Aeolian => 7,
        Mode::Locrian => 8,
        Mode::Ionian => 9,
        Mode::None => 10,
    }
}

#[inline(always)]
fn stem_code(s: &StemValue) -> u64 {
    match s {
        StemValue::Up => 1,
        StemValue::Down => 2,
        StemValue::Double => 3,
        StemValue::None => 4,
    }
}

#[inline(always)]
fn bar_style_code(bs: &BarStyle) -> u64 {
    match bs {
        BarStyle::Regular => 1,
        BarStyle::Dotted => 2,
        BarStyle::Dashed => 3,
        BarStyle::Heavy => 4,
        BarStyle::LightLight => 5,
        BarStyle::LightHeavy => 6,
        BarStyle::HeavyLight => 7,
        BarStyle::HeavyHeavy => 8,
        BarStyle::Tick => 9,
        BarStyle::Short => 10,
        BarStyle::None => 11,
    }
}

#[inline(always)]
fn barline_loc_code(loc: &RightLeftMiddle) -> u64 {
    match loc {
        RightLeftMiddle::Right => 1,
        RightLeftMiddle::Left => 2,
        RightLeftMiddle::Middle => 3,
    }
}

#[inline(always)]
fn dynamic_code(d: &DynamicsType) -> u64 {
    match d {
        DynamicsType::Pppppp(_) => 1,
        DynamicsType::Ppppp(_) => 2,
        DynamicsType::Pppp(_) => 3,
        DynamicsType::Ppp(_) => 4,
        DynamicsType::Pp(_) => 5,
        DynamicsType::P(_) => 6,
        DynamicsType::Mp(_) => 7,
        DynamicsType::Mf(_) => 8,
        DynamicsType::F(_) => 9,
        DynamicsType::Ff(_) => 10,
        DynamicsType::Fff(_) => 11,
        DynamicsType::Ffff(_) => 12,
        DynamicsType::Fffff(_) => 13,
        DynamicsType::Ffffff(_) => 14,
        DynamicsType::Fp(_) => 15,
        DynamicsType::Sf(_) => 16,
        DynamicsType::Sfp(_) => 17,
        DynamicsType::Sfpp(_) => 18,
        DynamicsType::Sfz(_) => 19,
        DynamicsType::Sffz(_) => 20,
        DynamicsType::Sfzp(_) => 21,
        DynamicsType::Rf(_) => 22,
        DynamicsType::Rfz(_) => 23,
        DynamicsType::Fz(_) => 24,
        DynamicsType::Pf(_) => 25,
        DynamicsType::N(_) => 26,
        DynamicsType::OtherDynamics(_) => 27,
    }
}

#[inline(always)]
fn harmony_kind_code(k: &KindValue) -> u64 {
    match k {
        KindValue::Major => 1,
        KindValue::Minor => 2,
        KindValue::Augmented => 3,
        KindValue::Diminished => 4,
        KindValue::Dominant => 5,
        KindValue::MajorSeventh => 6,
        KindValue::MinorSeventh => 7,
        KindValue::DiminishedSeventh => 8,
        KindValue::HalfDiminished => 9,
        KindValue::MajorSixth => 10,
        KindValue::MinorSixth => 11,
        KindValue::SuspendedSecond => 12,
        KindValue::SuspendedFourth => 13,
        KindValue::Power => 14,
        KindValue::None => 15,
        _ => 16,
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let score = match musicxml::read_score_data_partwise(data.to_vec()) {
        Ok(s) => s,
        Err(_) => return REJECTED,
    };

    let mut h: u64 = fold_opt_str(
        mix(FNV_OFFSET, 0x2001),
        score.attributes.version.as_ref().map(|t| t.0.as_bytes()),
    );

    if let Some(work) = &score.content.work {
        if let Some(wt) = &work.content.work_title {
            h = fold_str(mix(h, 0x2010), wt.content.as_bytes());
        }
    }
    if let Some(mt) = &score.content.movement_title {
        h = fold_str(mix(h, 0x2011), mt.content.as_bytes());
    }
    if let Some(id) = &score.content.identification {
        for cr in &id.content.creator {
            h = fold_str(
                fold_opt_str(
                    mix(h, 0x2012),
                    cr.attributes.r#type.as_ref().map(|t| t.0.as_bytes()),
                ),
                cr.content.as_bytes(),
            );
        }
        for rg in &id.content.rights {
            h = fold_str(mix(h, 0x2013), rg.content.as_bytes());
        }
        if let Some(enc) = &id.content.encoding {
            for item in &enc.content {
                match item {
                    EncodingContents::Software(sw) => {
                        h = fold_str(mix(h, 0x2014), sw.content.as_bytes());
                    }
                    EncodingContents::EncodingDate(ed) => {
                        h = mix(
                            mix(
                                mix(mix(h, 0x2015), ed.content.year as u64),
                                ed.content.month as u64,
                            ),
                            ed.content.date as u64,
                        );
                    }
                    _ => {}
                }
            }
        }
    }

    for entry in &score.content.part_list.content.content {
        if let PartListElement::ScorePart(sp) = entry {
            h = mix(h, 0x2020);
            h = fold_str(h, sp.attributes.id.0.as_bytes());
            h = fold_str(h, sp.content.part_name.content.as_bytes());
            h = fold_opt_str(
                h,
                sp.content
                    .part_abbreviation
                    .as_ref()
                    .map(|a| a.content.as_bytes()),
            );
            let ch = sp
                .content
                .midi_instrument
                .first()
                .and_then(|m| m.content.midi_channel.as_ref())
                .map(|c| c.content.0 as u64);
            let prog = sp
                .content
                .midi_instrument
                .first()
                .and_then(|m| m.content.midi_program.as_ref())
                .map(|p| p.content.0 as u64);
            h = fold_opt_u64(h, ch);
            h = fold_opt_u64(h, prog);
        }
    }

    let mut total_parts: u64 = 0;
    let mut total_measures: u64 = 0;
    let mut total_notes: u64 = 0;
    let mut total_duration: u64 = 0;

    for part in &score.content.part {
        total_parts += 1;
        h = fold_str(mix(h, 0x2100), part.attributes.id.0.as_bytes());

        for pel in &part.content {
            if let PartElement::Measure(m) = pel {
                total_measures += 1;
                h = fold_str(mix(h, 0x2110), m.attributes.number.0.as_bytes());

                for mel in &m.content {
                    match mel {
                        MeasureElement::Attributes(a) => {
                            h = mix(h, 0x2201);
                            if let Some(d) = &a.content.divisions {
                                h = mix(mix(h, 0x2210), d.content.0 as u64);
                            }
                            for k in &a.content.key {
                                if let KeyContents::Explicit(ek) = &k.content {
                                    let mc = ek
                                        .mode
                                        .as_ref()
                                        .map(|md| key_mode_code(&md.content))
                                        .unwrap_or(0);
                                    h = mix(
                                        mix(
                                            mix(h, 0x2211),
                                            (ek.fifths.content.0 as i32 as u32) as u64,
                                        ),
                                        mc,
                                    );
                                }
                            }
                            for t in &a.content.time {
                                for tb in &t.content.beats {
                                    h = fold_str(
                                        fold_str(mix(h, 0x2212), tb.beats.content.as_bytes()),
                                        tb.beat_type.content.as_bytes(),
                                    );
                                }
                            }
                            if let Some(st) = &a.content.staves {
                                h = mix(mix(h, 0x2213), st.content.0 as u64);
                            }
                            for cl in &a.content.clef {
                                h = mix(mix(h, 0x2214), clef_sign_code(&cl.content.sign.content));
                                h = fold_opt_i32(
                                    h,
                                    cl.content.line.as_ref().map(|l| l.content.0 as i32),
                                );
                                h = fold_opt_i32(
                                    h,
                                    cl.content
                                        .clef_octave_change
                                        .as_ref()
                                        .map(|o| o.content as i32),
                                );
                            }
                            h = mix(h, 0x221F);
                        }
                        MeasureElement::Note(n) => {
                            total_notes += 1;
                            let (is_grace, is_chord, audible, duration, ties) = match &n.content.info {
                                NoteType::Normal(info) => (
                                    false,
                                    info.chord.is_some(),
                                    &info.audible,
                                    Some(info.duration.content.0 as u64),
                                    info.tie.as_slice(),
                                ),
                                NoteType::Grace(info) => match &info.info {
                                    GraceType::Normal(gn) => (
                                        true,
                                        gn.chord.is_some(),
                                        &gn.audible,
                                        None,
                                        gn.tie.as_slice(),
                                    ),
                                    GraceType::Cue(gc) => {
                                        (true, gc.chord.is_some(), &gc.audible, None, &[] as &[Tie])
                                    }
                                },
                                NoteType::Cue(info) => (
                                    false,
                                    info.chord.is_some(),
                                    &info.audible,
                                    Some(info.duration.content.0 as u64),
                                    &[] as &[Tie],
                                ),
                            };
                            let is_rest = matches!(audible, AudibleType::Rest(_));
                            let tie_start = ties.iter().any(|t| t.attributes.r#type == StartStop::Start);
                            let tie_stop = ties.iter().any(|t| t.attributes.r#type == StartStop::Stop);
                            let flags: u64 = (if is_rest { 1 } else { 0 })
                                | (if is_chord { 2 } else { 0 })
                                | (if is_grace { 4 } else { 0 })
                                | (if tie_start { 8 } else { 0 })
                                | (if tie_stop { 16 } else { 0 });
                            h = mix(mix(h, 0x2202), flags);
                            match audible {
                                AudibleType::Pitch(p) => {
                                    let alter = p
                                        .content
                                        .alter
                                        .as_ref()
                                        .map(|a| a.content.0 as i32)
                                        .unwrap_or(0);
                                    let oct = p.content.octave.content.0;
                                    let midi = ((oct as i32 + 1) * 12
                                        + step_semitone(&p.content.step.content)
                                        + alter)
                                        .clamp(0, 127) as u64;
                                    h = mix(h, 1);
                                    h = mix(h, step_code(&p.content.step.content));
                                    h = mix(h, (alter as u32) as u64);
                                    h = mix(h, oct as u64);
                                    h = mix(h, midi);
                                }
                                _ => {
                                    h = mix(h, 0);
                                }
                            }
                            if let Some(d) = duration {
                                total_duration += d;
                                h = mix(mix(h, 1), d);
                            } else {
                                h = mix(h, 0);
                            }
                            h = fold_opt_str(
                                h,
                                n.content.voice.as_ref().map(|v| v.content.as_bytes()),
                            );
                            h = mix(
                                h,
                                n.content
                                    .r#type
                                    .as_ref()
                                    .map(|t| note_type_code(&t.content))
                                    .unwrap_or(0),
                            );
                            h = mix(h, n.content.dot.len() as u64);
                            h = mix(
                                h,
                                n.content
                                    .accidental
                                    .as_ref()
                                    .map(|a| accidental_code(&a.content))
                                    .unwrap_or(0),
                            );
                            h = fold_opt_u64(
                                h,
                                n.content.staff.as_ref().map(|s| s.content.0 as u64),
                            );
                            h = mix(
                                h,
                                n.content
                                    .stem
                                    .as_ref()
                                    .map(|s| stem_code(&s.content))
                                    .unwrap_or(0),
                            );
                        }
                        MeasureElement::Backup(b) => {
                            h = mix(mix(h, 0x2203), b.content.duration.content.0 as u64);
                        }
                        MeasureElement::Forward(f) => {
                            h = fold_opt_str(
                                mix(mix(h, 0x2204), f.content.duration.content.0 as u64),
                                f.content.voice.as_ref().map(|v| v.content.as_bytes()),
                            );
                            h = fold_opt_u64(
                                h,
                                f.content.staff.as_ref().map(|s| s.content.0 as u64),
                            );
                        }
                        MeasureElement::Direction(d) => {
                            h = mix(h, 0x2205);
                            for dt in &d.content.direction_type {
                                match &dt.content {
                                    DirectionTypeContents::Metronome(mt) => {
                                        if let MetronomeContents::BeatBased(bb) = &mt.content {
                                            if let BeatEquation::BPM(pm) = &bb.equals {
                                                h = fold_str(
                                                    mix(
                                                        mix(
                                                            mix(h, 0x2220),
                                                            note_type_code(&bb.beat_unit.content),
                                                        ),
                                                        bb.beat_unit_dot.len() as u64,
                                                    ),
                                                    pm.content.as_bytes(),
                                                );
                                            }
                                        }
                                    }
                                    DirectionTypeContents::Dynamics(dyns) => {
                                        for dy in dyns {
                                            for mark in &dy.content {
                                                h = mix(mix(h, 0x2221), dynamic_code(mark));
                                            }
                                        }
                                    }
                                    DirectionTypeContents::Words(ws) => {
                                        for w in ws {
                                            h = fold_str(mix(h, 0x2222), w.content.as_bytes());
                                        }
                                    }
                                    _ => {}
                                }
                            }
                            if let Some(stf) = &d.content.staff {
                                h = mix(mix(h, 0x2223), stf.content.0 as u64);
                            }
                            h = mix(h, 0x222F);
                        }
                        MeasureElement::Barline(bl) => {
                            let loc = bl
                                .attributes
                                .location
                                .as_ref()
                                .map(barline_loc_code)
                                .unwrap_or(1);
                            let bs = bl
                                .content
                                .bar_style
                                .as_ref()
                                .map(|s| bar_style_code(&s.content))
                                .unwrap_or(0);
                            h = mix(mix(mix(h, 0x2206), loc), bs);
                        }
                        MeasureElement::Harmony(hm) => {
                            if let Some(sub) = hm.content.harmony.first() {
                                if let Some(root) = &sub.root {
                                    let r_alt = root
                                        .content
                                        .root_alter
                                        .as_ref()
                                        .map(|a| a.content.0 as i32)
                                        .unwrap_or(0);
                                    h = mix(
                                        mix(
                                            mix(
                                                mix(h, 0x2207),
                                                step_code(&root.content.root_step.content),
                                            ),
                                            (r_alt as u32) as u64,
                                        ),
                                        harmony_kind_code(&sub.kind.content),
                                    );
                                }
                            }
                        }
                        _ => {}
                    }
                }
                h = mix(h, 0x211F);
            }
        }
        h = mix(h, 0x210F);
    }

    if total_parts == 0 || total_measures == 0 || total_notes == 0 {
        return REJECTED;
    }
    h = mix(
        mix(
            mix(mix(mix(h, 0x2FFF), total_parts), total_measures),
            total_notes,
        ),
        total_duration,
    );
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
