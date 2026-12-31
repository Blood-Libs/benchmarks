use std::io::{Cursor, ErrorKind};

use puremp3::{Error, Mp3Decoder};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;
const PCM_SCALE: f32 = 2048.0;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn quantize_pcm(s: f32) -> u64 {
    let c = s.clamp(-1.0f32, 1.0f32);
    let q = (c * PCM_SCALE).round() as i32;
    (q as u32) as u64
}

pub fn one_call(data: &[u8]) -> u64 {
    let mut decoder = Mp3Decoder::new(Cursor::new(data));
    let mut h: u64 = FNV_OFFSET;
    let mut frame_count: u64 = 0;

    loop {
        let frame = match decoder.next_frame() {
            Ok(f) => f,
            Err(Error::IoError(e)) if e.kind() == ErrorKind::UnexpectedEof => break,
            Err(_) => return REJECTED,
        };

        let nch = frame.header.channels.num_channels();
        let sr = frame.header.sample_rate.hz();
        let bitrate_kbps = frame.header.bitrate.bps() / 1000;
        let spf = frame.num_samples;

        frame_count += 1;
        h = mix(h, sr as u64);
        h = mix(h, nch as u64);
        h = mix(h, bitrate_kbps as u64);
        h = mix(h, spf as u64);

        if nch == 1 {
            for i in 0..spf {
                h = mix(h, quantize_pcm(frame.samples[0][i]));
            }
        } else {
            for i in 0..spf {
                h = mix(h, quantize_pcm(frame.samples[0][i]));
                h = mix(h, quantize_pcm(frame.samples[1][i]));
            }
        }
    }

    if frame_count == 0 {
        return REJECTED;
    }
    h = mix(h, frame_count);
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
