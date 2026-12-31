use bvh_anim::ChannelType;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

const TAG_JOINT: u64 = 0x11;
const TAG_CHAN: u64 = 0x22;
const TAG_ENDSITE: u64 = 0x33;
const TAG_MOTION: u64 = 0x44;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, bytes: &[u8]) -> u64 {
    for &b in bytes {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn q8(v: f32) -> u64 {
    ((v as f64) * 8.0).round() as i64 as u64
}

#[inline(always)]
fn chan_code(ct: ChannelType) -> u64 {
    match ct {
        ChannelType::PositionX => 0,
        ChannelType::PositionY => 1,
        ChannelType::PositionZ => 2,
        ChannelType::RotationX => 3,
        ChannelType::RotationY => 4,
        ChannelType::RotationZ => 5,
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }
    let bvh = match bvh_anim::from_bytes(data) {
        Ok(b) => b,
        Err(_) => return REJECTED,
    };

    let mut h: u64 = FNV_OFFSET;
    let mut joint_count: u64 = 0;
    let mut total_channels: u64 = 0;

    for joint in bvh.joints() {
        let jd = joint.data();
        h = mix(h, TAG_JOINT);
        h = mix(h, if jd.is_root() { 1 } else { 0 });
        let parent_tag: u64 = match jd.parent_index() {
            Some(p) => (p as u64) + 1,
            None => 0,
        };
        h = mix(h, parent_tag);

        let name: &[u8] = jd.name().as_ref();
        h = mix(h, name.len() as u64);
        h = fold_bytes(h, name);

        let off = jd.offset();
        h = mix(mix(mix(h, q8(off.x)), q8(off.y)), q8(off.z));

        let chans = jd.channels();
        h = mix(h, chans.len() as u64);
        for ch in chans {
            h = mix(h, TAG_CHAN);
            h = mix(h, chan_code(ch.channel_type()));
            h = mix(h, ch.motion_index() as u64);
            total_channels += 1;
        }

        if let Some(es) = jd.end_site() {
            h = mix(h, TAG_ENDSITE);
            h = mix(mix(mix(h, q8(es.x)), q8(es.y)), q8(es.z));
        } else {
            h = mix(h, 0);
        }

        joint_count += 1;
    }

    if joint_count == 0 {
        return REJECTED;
    }

    let num_frames = bvh.num_frames() as u64;
    let num_channels = bvh.num_channels() as u64;
    if total_channels != num_channels {
        return REJECTED;
    }

    h = mix(h, TAG_MOTION);
    h = mix(h, num_frames);
    h = mix(h, num_channels);
    let ft_us: u64 = ((bvh.frame_time().as_nanos() + 500) / 1000) as u64;
    h = mix(h, ft_us);

    let mut value_count: u64 = 0;
    for frame in bvh.frames() {
        for &val in frame.as_slice() {
            h = mix(h, q8(val));
            value_count += 1;
        }
    }

    if value_count != num_frames * num_channels {
        return REJECTED;
    }

    h = mix(mix(h, joint_count), value_count);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let s = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s ^ i);
    }
    h
}
