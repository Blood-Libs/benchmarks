use ebml_iterable::specs::{EbmlSpecification, EbmlTag, Master, PathPart, TagDataType};
use ebml_iterable::TagIterator;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

// Matroska / WebM Element IDs used in the benchmark container (RFC 8794 / RFC 9559)
const ID_EBML: u64 = 0x1A45_DFA3;
const ID_EBML_VERSION: u64 = 0x4286;
const ID_EBML_READ_VERSION: u64 = 0x42F7;
const ID_EBML_MAX_ID_LENGTH: u64 = 0x42F2;
const ID_EBML_MAX_SIZE_LENGTH: u64 = 0x42F3;
const ID_DOC_TYPE: u64 = 0x4282;
const ID_DOC_TYPE_VERSION: u64 = 0x4287;
const ID_DOC_TYPE_READ_VERSION: u64 = 0x4285;
const ID_VOID: u64 = 0xEC;
const ID_CRC32: u64 = 0xBF;

const ID_SEGMENT: u64 = 0x1853_8067;
const ID_INFO: u64 = 0x1549_A966;
const ID_TIMESTAMP_SCALE: u64 = 0x2A_D7B1;
const ID_DURATION: u64 = 0x4489;
const ID_MUXING_APP: u64 = 0x4D80;
const ID_WRITING_APP: u64 = 0x5741;

const ID_TRACKS: u64 = 0x1654_AE6B;
const ID_TRACK_ENTRY: u64 = 0xAE;
const ID_TRACK_NUMBER: u64 = 0xD7;
const ID_TRACK_UID: u64 = 0x73C5;
const ID_TRACK_TYPE: u64 = 0x83;
const ID_FLAG_ENABLED: u64 = 0xB9;
const ID_FLAG_DEFAULT: u64 = 0x88;
const ID_DEFAULT_DURATION: u64 = 0x23_E383;
const ID_LANGUAGE: u64 = 0x22_B59C;
const ID_CODEC_ID: u64 = 0x86;
const ID_CODEC_PRIVATE: u64 = 0x63A2;
const ID_VIDEO: u64 = 0xE0;
const ID_PIXEL_WIDTH: u64 = 0xB0;
const ID_PIXEL_HEIGHT: u64 = 0xBA;
const ID_DISPLAY_WIDTH: u64 = 0x54B0;
const ID_DISPLAY_HEIGHT: u64 = 0x54BA;
const ID_AUDIO: u64 = 0xE1;
const ID_SAMPLING_FREQUENCY: u64 = 0xB5;
const ID_CHANNELS: u64 = 0x9F;
const ID_BIT_DEPTH: u64 = 0x6264;

const ID_CUES: u64 = 0x1C53_BB6B;
const ID_CUE_POINT: u64 = 0xBB;
const ID_CUE_TIME: u64 = 0xB3;
const ID_CUE_TRACK_POSITIONS: u64 = 0xB7;
const ID_CUE_TRACK: u64 = 0xF7;
const ID_CUE_CLUSTER_POSITION: u64 = 0xF1;

const ID_CLUSTER: u64 = 0x1F43_B675;
const ID_TIMESTAMP: u64 = 0xE7;
const ID_SIMPLE_BLOCK: u64 = 0xA3;
const ID_BLOCK_GROUP: u64 = 0xA0;
const ID_BLOCK: u64 = 0xA1;
const ID_BLOCK_DURATION: u64 = 0x9B;
const ID_REFERENCE_BLOCK: u64 = 0xFB;

const PATH_ROOT: &[PathPart] = &[];
const PATH_GLOBAL_VOID: &[PathPart] = &[PathPart::Global((None, None))];
const PATH_GLOBAL_CRC32: &[PathPart] = &[PathPart::Global((Some(1), None))];
const PATH_EBML: &[PathPart] = &[PathPart::Id(ID_EBML)];
const PATH_SEG: &[PathPart] = &[PathPart::Id(ID_SEGMENT)];
const PATH_INFO: &[PathPart] = &[PathPart::Id(ID_SEGMENT), PathPart::Id(ID_INFO)];
const PATH_TRACKS: &[PathPart] = &[PathPart::Id(ID_SEGMENT), PathPart::Id(ID_TRACKS)];
const PATH_TRACK_ENTRY: &[PathPart] = &[
    PathPart::Id(ID_SEGMENT),
    PathPart::Id(ID_TRACKS),
    PathPart::Id(ID_TRACK_ENTRY),
];
const PATH_VIDEO: &[PathPart] = &[
    PathPart::Id(ID_SEGMENT),
    PathPart::Id(ID_TRACKS),
    PathPart::Id(ID_TRACK_ENTRY),
    PathPart::Id(ID_VIDEO),
];
const PATH_AUDIO: &[PathPart] = &[
    PathPart::Id(ID_SEGMENT),
    PathPart::Id(ID_TRACKS),
    PathPart::Id(ID_TRACK_ENTRY),
    PathPart::Id(ID_AUDIO),
];
const PATH_CUES: &[PathPart] = &[PathPart::Id(ID_SEGMENT), PathPart::Id(ID_CUES)];
const PATH_CUE_POINT: &[PathPart] = &[
    PathPart::Id(ID_SEGMENT),
    PathPart::Id(ID_CUES),
    PathPart::Id(ID_CUE_POINT),
];
const PATH_CUE_TRACK_POS: &[PathPart] = &[
    PathPart::Id(ID_SEGMENT),
    PathPart::Id(ID_CUES),
    PathPart::Id(ID_CUE_POINT),
    PathPart::Id(ID_CUE_TRACK_POSITIONS),
];
const PATH_CLUSTER: &[PathPart] = &[PathPart::Id(ID_SEGMENT), PathPart::Id(ID_CLUSTER)];
const PATH_BLOCK_GROUP: &[PathPart] = &[
    PathPart::Id(ID_SEGMENT),
    PathPart::Id(ID_CLUSTER),
    PathPart::Id(ID_BLOCK_GROUP),
];

#[derive(Clone, Debug, PartialEq)]
pub enum MkvTag {
    Master(u64, Master<MkvTag>),
    Uint(u64, u64),
    Int(u64, i64),
    Float(u64, f64),
    Utf8(u64, String),
    Binary(u64, Vec<u8>),
    Raw(u64, Vec<u8>),
}

impl EbmlSpecification<MkvTag> for MkvTag {
    fn get_tag_data_type(id: u64) -> Option<TagDataType> {
        match id {
            ID_EBML
            | ID_SEGMENT
            | ID_INFO
            | ID_TRACKS
            | ID_TRACK_ENTRY
            | ID_VIDEO
            | ID_AUDIO
            | ID_CUES
            | ID_CUE_POINT
            | ID_CUE_TRACK_POSITIONS
            | ID_CLUSTER
            | ID_BLOCK_GROUP => Some(TagDataType::Master),

            ID_EBML_VERSION
            | ID_EBML_READ_VERSION
            | ID_EBML_MAX_ID_LENGTH
            | ID_EBML_MAX_SIZE_LENGTH
            | ID_DOC_TYPE_VERSION
            | ID_DOC_TYPE_READ_VERSION
            | ID_TIMESTAMP_SCALE
            | ID_TRACK_NUMBER
            | ID_TRACK_UID
            | ID_TRACK_TYPE
            | ID_FLAG_ENABLED
            | ID_FLAG_DEFAULT
            | ID_DEFAULT_DURATION
            | ID_PIXEL_WIDTH
            | ID_PIXEL_HEIGHT
            | ID_DISPLAY_WIDTH
            | ID_DISPLAY_HEIGHT
            | ID_CHANNELS
            | ID_BIT_DEPTH
            | ID_CUE_TIME
            | ID_CUE_TRACK
            | ID_CUE_CLUSTER_POSITION
            | ID_TIMESTAMP
            | ID_BLOCK_DURATION => Some(TagDataType::UnsignedInt),

            ID_REFERENCE_BLOCK => Some(TagDataType::Integer),

            ID_DURATION | ID_SAMPLING_FREQUENCY => Some(TagDataType::Float),

            ID_DOC_TYPE | ID_MUXING_APP | ID_WRITING_APP | ID_LANGUAGE | ID_CODEC_ID => {
                Some(TagDataType::Utf8)
            }

            ID_VOID | ID_CRC32 | ID_CODEC_PRIVATE | ID_SIMPLE_BLOCK | ID_BLOCK => {
                Some(TagDataType::Binary)
            }

            _ => None,
        }
    }

    fn get_path_by_id(id: u64) -> &'static [PathPart] {
        match id {
            ID_EBML | ID_SEGMENT => PATH_ROOT,
            ID_VOID => PATH_GLOBAL_VOID,
            ID_CRC32 => PATH_GLOBAL_CRC32,
            ID_EBML_VERSION
            | ID_EBML_READ_VERSION
            | ID_EBML_MAX_ID_LENGTH
            | ID_EBML_MAX_SIZE_LENGTH
            | ID_DOC_TYPE
            | ID_DOC_TYPE_VERSION
            | ID_DOC_TYPE_READ_VERSION => PATH_EBML,
            ID_INFO | ID_TRACKS | ID_CUES | ID_CLUSTER => PATH_SEG,
            ID_TIMESTAMP_SCALE | ID_DURATION | ID_MUXING_APP | ID_WRITING_APP => PATH_INFO,
            ID_TRACK_ENTRY => PATH_TRACKS,
            ID_TRACK_NUMBER
            | ID_TRACK_UID
            | ID_TRACK_TYPE
            | ID_FLAG_ENABLED
            | ID_FLAG_DEFAULT
            | ID_DEFAULT_DURATION
            | ID_LANGUAGE
            | ID_CODEC_ID
            | ID_CODEC_PRIVATE
            | ID_VIDEO
            | ID_AUDIO => PATH_TRACK_ENTRY,
            ID_PIXEL_WIDTH | ID_PIXEL_HEIGHT | ID_DISPLAY_WIDTH | ID_DISPLAY_HEIGHT => PATH_VIDEO,
            ID_SAMPLING_FREQUENCY | ID_CHANNELS | ID_BIT_DEPTH => PATH_AUDIO,
            ID_CUE_POINT => PATH_CUES,
            ID_CUE_TIME | ID_CUE_TRACK_POSITIONS => PATH_CUE_POINT,
            ID_CUE_TRACK | ID_CUE_CLUSTER_POSITION => PATH_CUE_TRACK_POS,
            ID_TIMESTAMP | ID_SIMPLE_BLOCK | ID_BLOCK_GROUP => PATH_CLUSTER,
            ID_BLOCK | ID_BLOCK_DURATION | ID_REFERENCE_BLOCK => PATH_BLOCK_GROUP,
            _ => PATH_ROOT,
        }
    }

    fn get_unsigned_int_tag(id: u64, data: u64) -> Option<MkvTag> {
        if Self::get_tag_data_type(id) == Some(TagDataType::UnsignedInt) {
            Some(MkvTag::Uint(id, data))
        } else {
            None
        }
    }

    fn get_signed_int_tag(id: u64, data: i64) -> Option<MkvTag> {
        if Self::get_tag_data_type(id) == Some(TagDataType::Integer) {
            Some(MkvTag::Int(id, data))
        } else {
            None
        }
    }

    fn get_utf8_tag(id: u64, data: String) -> Option<MkvTag> {
        if Self::get_tag_data_type(id) == Some(TagDataType::Utf8) {
            Some(MkvTag::Utf8(id, data))
        } else {
            None
        }
    }

    fn get_binary_tag(id: u64, data: &[u8]) -> Option<MkvTag> {
        if Self::get_tag_data_type(id) == Some(TagDataType::Binary) {
            Some(MkvTag::Binary(id, data.to_vec()))
        } else {
            None
        }
    }

    fn get_float_tag(id: u64, data: f64) -> Option<MkvTag> {
        if Self::get_tag_data_type(id) == Some(TagDataType::Float) {
            Some(MkvTag::Float(id, data))
        } else {
            None
        }
    }

    fn get_master_tag(id: u64, data: Master<MkvTag>) -> Option<MkvTag> {
        if Self::get_tag_data_type(id) == Some(TagDataType::Master) {
            Some(MkvTag::Master(id, data))
        } else {
            None
        }
    }

    fn get_raw_tag(id: u64, data: &[u8]) -> MkvTag {
        MkvTag::Raw(id, data.to_vec())
    }
}

impl EbmlTag<MkvTag> for MkvTag {
    fn get_id(&self) -> u64 {
        match self {
            MkvTag::Master(id, _)
            | MkvTag::Uint(id, _)
            | MkvTag::Int(id, _)
            | MkvTag::Float(id, _)
            | MkvTag::Utf8(id, _)
            | MkvTag::Binary(id, _)
            | MkvTag::Raw(id, _) => *id,
        }
    }

    fn as_unsigned_int(&self) -> Option<&u64> {
        match self {
            MkvTag::Uint(_, v) => Some(v),
            _ => None,
        }
    }

    fn as_signed_int(&self) -> Option<&i64> {
        match self {
            MkvTag::Int(_, v) => Some(v),
            _ => None,
        }
    }

    fn as_utf8(&self) -> Option<&str> {
        match self {
            MkvTag::Utf8(_, s) => Some(s.as_str()),
            _ => None,
        }
    }

    fn as_binary(&self) -> Option<&[u8]> {
        match self {
            MkvTag::Binary(_, b) | MkvTag::Raw(_, b) => Some(b.as_slice()),
            _ => None,
        }
    }

    fn as_float(&self) -> Option<&f64> {
        match self {
            MkvTag::Float(_, v) => Some(v),
            _ => None,
        }
    }

    fn as_master(&self) -> Option<&Master<MkvTag>> {
        match self {
            MkvTag::Master(_, m) => Some(m),
            _ => None,
        }
    }
}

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

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }
    let iter: TagIterator<&[u8], MkvTag> = TagIterator::new(data, &[]);
    let mut h = FNV_OFFSET;
    let mut events: u64 = 0;
    let mut starts: u64 = 0;
    let mut ends: u64 = 0;

    for item in iter {
        let tag = match item {
            Ok(t) => t,
            Err(_) => return REJECTED,
        };
        match tag {
            MkvTag::Master(id, Master::Start) => {
                h = mix(h, 1);
                h = mix(h, id);
                starts += 1;
                events += 1;
            }
            MkvTag::Master(id, Master::End) => {
                h = mix(h, 2);
                h = mix(h, id);
                ends += 1;
                events += 1;
            }
            MkvTag::Master(_, Master::Full(_)) => return REJECTED,
            MkvTag::Uint(id, val) => {
                h = mix(h, 3);
                h = mix(h, id);
                h = mix(h, val);
                events += 1;
            }
            MkvTag::Int(id, val) => {
                h = mix(h, 4);
                h = mix(h, id);
                h = mix(h, val as u64);
                events += 1;
            }
            MkvTag::Float(id, val) => {
                h = mix(h, 5);
                h = mix(h, id);
                h = mix(h, val.to_bits());
                events += 1;
            }
            MkvTag::Utf8(id, s) => {
                let bytes = s.as_bytes();
                h = mix(h, 6);
                h = mix(h, id);
                h = mix(h, bytes.len() as u64);
                h = fold_bytes(h, bytes);
                events += 1;
            }
            MkvTag::Binary(id, bytes) => {
                h = mix(h, 7);
                h = mix(h, id);
                h = mix(h, bytes.len() as u64);
                h = fold_bytes(h, &bytes);
                events += 1;
            }
            MkvTag::Raw(_, _) => return REJECTED,
        }
    }

    if events == 0 || starts != ends || starts == 0 {
        return REJECTED;
    }
    h = mix(h, events);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let n = iters as u64;
    let s = seed as u64;
    let mut i: u64 = 0;
    while i < n {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s ^ i);
        i += 1;
    }
    h
}
