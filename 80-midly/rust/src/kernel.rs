use midly::{Format, MetaMessage, MidiMessage, Smf, Timing, TrackEventKind};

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
fn fold_meta(mut h: u64, m: MetaMessage<'_>) -> u64 {
    match m {
        MetaMessage::TrackNumber(opt) => {
            h = mix(h, 0);
            match opt {
                Some(n) => {
                    h = mix(h, 1);
                    h = mix(h, n as u64);
                }
                None => {
                    h = mix(h, 0);
                }
            }
        }
        MetaMessage::Text(b) => { h = mix(h, 1); h = mix(h, b.len() as u64); h = fold_bytes(h, b); }
        MetaMessage::Copyright(b) => { h = mix(h, 2); h = mix(h, b.len() as u64); h = fold_bytes(h, b); }
        MetaMessage::TrackName(b) => { h = mix(h, 3); h = mix(h, b.len() as u64); h = fold_bytes(h, b); }
        MetaMessage::InstrumentName(b) => { h = mix(h, 4); h = mix(h, b.len() as u64); h = fold_bytes(h, b); }
        MetaMessage::Lyric(b) => { h = mix(h, 5); h = mix(h, b.len() as u64); h = fold_bytes(h, b); }
        MetaMessage::Marker(b) => { h = mix(h, 6); h = mix(h, b.len() as u64); h = fold_bytes(h, b); }
        MetaMessage::CuePoint(b) => { h = mix(h, 7); h = mix(h, b.len() as u64); h = fold_bytes(h, b); }
        MetaMessage::ProgramName(b) => { h = mix(h, 8); h = mix(h, b.len() as u64); h = fold_bytes(h, b); }
        MetaMessage::DeviceName(b) => { h = mix(h, 9); h = mix(h, b.len() as u64); h = fold_bytes(h, b); }
        MetaMessage::MidiChannel(ch) => { h = mix(h, 10); h = mix(h, ch.as_int() as u64); }
        MetaMessage::MidiPort(p) => { h = mix(h, 11); h = mix(h, p.as_int() as u64); }
        MetaMessage::EndOfTrack => { h = mix(h, 12); }
        MetaMessage::Tempo(t) => { h = mix(h, 13); h = mix(h, t.as_int() as u64); }
        MetaMessage::SmpteOffset(s) => {
            h = mix(h, 14);
            h = mix(h, s.hour() as u64);
            h = mix(h, s.minute() as u64);
            h = mix(h, s.second() as u64);
            h = mix(h, s.frame() as u64);
            h = mix(h, s.subframe() as u64);
            h = mix(h, s.fps().as_int() as u64);
        }
        MetaMessage::TimeSignature(a, b, c, d) => {
            h = mix(h, 15);
            h = mix(h, a as u64);
            h = mix(h, b as u64);
            h = mix(h, c as u64);
            h = mix(h, d as u64);
        }
        MetaMessage::KeySignature(sf, minor) => {
            h = mix(h, 16);
            h = mix(h, (sf as u8) as u64);
            h = mix(h, if minor { 1 } else { 0 });
        }
        MetaMessage::SequencerSpecific(b) => { h = mix(h, 17); h = mix(h, b.len() as u64); h = fold_bytes(h, b); }
        MetaMessage::Unknown(kind, b) => {
            h = mix(h, 18);
            h = mix(h, kind as u64);
            h = mix(h, b.len() as u64);
            h = fold_bytes(h, b);
        }
    }
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n == 0 {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut file_count: u64 = 0;
    let mut grand_events: u64 = 0;
    let mut pos: usize = 0;

    while pos < n {
        if pos + 4 > n {
            return REJECTED;
        }
        let len = u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
        pos += 4;
        if len == 0 || pos + len > n {
            return REJECTED;
        }
        let raw = &data[pos..pos + len];
        pos += len;

        let smf = match Smf::parse(raw) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };

        let fmt_code: u64 = match smf.header.format {
            Format::SingleTrack => 0,
            Format::Parallel => 1,
            Format::Sequential => 2,
        };
        h = mix(h, fmt_code);

        match smf.header.timing {
            Timing::Metrical(ppqn) => {
                h = mix(h, 0);
                h = mix(h, ppqn.as_int() as u64);
            }
            Timing::Timecode(fps, sub) => {
                h = mix(h, 1);
                h = mix(h, fps.as_int() as u64);
                h = mix(h, sub as u64);
            }
        }

        h = mix(h, smf.tracks.len() as u64);
        let mut file_events: u64 = 0;

        for track in &smf.tracks {
            h = mix(h, track.len() as u64);
            for ev in track {
                file_events += 1;
                h = mix(h, ev.delta.as_int() as u64);
                match ev.kind {
                    TrackEventKind::Midi { channel, message } => {
                        h = mix(h, 1);
                        h = mix(h, channel.as_int() as u64);
                        match message {
                            MidiMessage::NoteOff { key, vel } => {
                                h = mix(h, 1);
                                h = mix(h, key.as_int() as u64);
                                h = mix(h, vel.as_int() as u64);
                            }
                            MidiMessage::NoteOn { key, vel } => {
                                h = mix(h, 2);
                                h = mix(h, key.as_int() as u64);
                                h = mix(h, vel.as_int() as u64);
                            }
                            MidiMessage::Aftertouch { key, vel } => {
                                h = mix(h, 3);
                                h = mix(h, key.as_int() as u64);
                                h = mix(h, vel.as_int() as u64);
                            }
                            MidiMessage::Controller { controller, value } => {
                                h = mix(h, 4);
                                h = mix(h, controller.as_int() as u64);
                                h = mix(h, value.as_int() as u64);
                            }
                            MidiMessage::ProgramChange { program } => {
                                h = mix(h, 5);
                                h = mix(h, program.as_int() as u64);
                            }
                            MidiMessage::ChannelAftertouch { vel } => {
                                h = mix(h, 6);
                                h = mix(h, vel.as_int() as u64);
                            }
                            MidiMessage::PitchBend { bend } => {
                                h = mix(h, 7);
                                h = mix(h, bend.0.as_int() as u64);
                            }
                        }
                    }
                    TrackEventKind::SysEx(bs) => {
                        h = mix(h, 2);
                        h = mix(h, bs.len() as u64);
                        h = fold_bytes(h, bs);
                    }
                    TrackEventKind::Escape(bs) => {
                        h = mix(h, 3);
                        h = mix(h, bs.len() as u64);
                        h = fold_bytes(h, bs);
                    }
                    TrackEventKind::Meta(m) => {
                        h = mix(h, 4);
                        h = fold_meta(h, m);
                    }
                }
            }
        }

        h = mix(h, file_events);
        grand_events += file_events;
        file_count += 1;
    }

    h = mix(h, file_count);
    mix(h, grand_events)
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
