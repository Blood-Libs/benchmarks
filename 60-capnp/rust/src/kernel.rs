use capnp::any_pointer;
use capnp::message::{Builder, HeapAllocator, ReaderOptions};
use capnp::primitive_list;
use capnp::private::layout::{PointerReader, StructReader};
use capnp::serialize;
use capnp::serialize_packed;
use capnp::traits::FromPointerReader;
use capnp::Word;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_bytes(mut h: u64, b: &[u8]) -> u64 {
    for &byte in b {
        h = (h ^ (byte as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline]
fn load_u32_le(data: &[u8], pos: usize) -> u32 {
    u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]])
}

#[derive(Clone, Copy)]
struct RawStructReader<'a>(StructReader<'a>);

impl<'a> FromPointerReader<'a> for RawStructReader<'a> {
    #[inline]
    fn get_from_pointer(
        reader: &PointerReader<'a>,
        default: Option<&'a [Word]>,
    ) -> capnp::Result<Self> {
        Ok(RawStructReader(reader.get_struct(default)?))
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 8 {
        return REJECTED;
    }
    // Check container magic "CPNP"
    if data[0] != 0x43 || data[1] != 0x50 || data[2] != 0x4E || data[3] != 0x50 {
        return REJECTED;
    }

    let msg_count = load_u32_le(data, 4) as u64;
    if msg_count == 0 {
        return REJECTED;
    }

    let opts = ReaderOptions::new();
    let mut h = mix(FNV_OFFSET, msg_count);
    let mut pos: usize = 8;

    for _ in 0..msg_count {
        if pos + 8 > n {
            return REJECTED;
        }
        let msg_len = load_u32_le(data, pos) as usize;
        let reserved = load_u32_le(data, pos + 4);
        if reserved != 0 || msg_len < 16 || (msg_len & 7) != 0 {
            return REJECTED;
        }
        pos += 8;
        if msg_len > n - pos {
            return REJECTED;
        }
        let msg_slice = &data[pos..(pos + msg_len)];
        pos += msg_len;

        // 1) Zero-copy flat-slice decode + zero-alloc canonical preorder validation
        let mut rem = msg_slice;
        let reader = match serialize::read_message_from_flat_slice_no_alloc(&mut rem, opts) {
            Ok(r) => r,
            Err(_) => return REJECTED,
        };
        if !rem.is_empty() {
            return REJECTED;
        }
        match reader.is_canonical() {
            Ok(true) => {}
            _ => return REJECTED,
        }

        // 2) Deep-copy into Builder and compress via official Cap'n Proto packed stream
        let seg_words = match u32::try_from(reader.size_in_words()) {
            Ok(w) if w > 0 => w,
            _ => return REJECTED,
        };
        let mut builder = Builder::new(HeapAllocator::new().first_segment_words(seg_words));
        let root_any: any_pointer::Reader<'_> = match reader.get_root() {
            Ok(r) => r,
            Err(_) => return REJECTED,
        };
        if builder
            .set_root::<any_pointer::Owned>(root_any)
            .is_err()
        {
            return REJECTED;
        }

        let mut packed: Vec<u8> = Vec::with_capacity(msg_len);
        if serialize_packed::write_message(&mut packed, &builder).is_err() {
            return REJECTED;
        }

        h = mix(h, packed.len() as u64);
        h = fold_bytes(h, packed.as_slice());

        // 3) Unpack packed stream + validate canonical form on unpacked message
        let mut packed_slice: &[u8] = packed.as_slice();
        let unpacked_reader = match serialize_packed::read_message(&mut packed_slice, opts) {
            Ok(r) => r,
            Err(_) => return REJECTED,
        };
        if !packed_slice.is_empty() {
            return REJECTED;
        }
        match unpacked_reader.is_canonical() {
            Ok(true) => {}
            _ => return REJECTED,
        }

        // 4) Zero-copy struct traversal (u64, u32, bool, f64, Text, Data, List(FourBytes))
        let sr = match unpacked_reader.get_root::<RawStructReader<'_>>() {
            Ok(RawStructReader(s)) => s,
            Err(_) => return REJECTED,
        };
        let id: u64 = sr.get_data_field::<u64>(0);
        let flags: u32 = sr.get_data_field::<u32>(2);
        let active: bool = sr.get_bool_field(96);
        let score: f64 = sr.get_data_field::<f64>(2);

        let name_reader = match sr.get_pointer_field(0).get_text(None) {
            Ok(t) => t,
            Err(_) => return REJECTED,
        };
        let name_str = match name_reader.to_str() {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let payload: &[u8] = match sr.get_pointer_field(1).get_data(None) {
            Ok(d) => d,
            Err(_) => return REJECTED,
        };
        let metrics_res: capnp::Result<primitive_list::Reader<'_, u32>> =
            FromPointerReader::get_from_pointer(&sr.get_pointer_field(2), None);
        let metrics = match metrics_res {
            Ok(l) => l,
            Err(_) => return REJECTED,
        };

        h = mix(h, id);
        h = mix(h, flags as u64);
        h = mix(h, if active { 1 } else { 0 });
        h = mix(h, score.to_bits());
        let name_bytes = name_str.as_bytes();
        h = fold_bytes(mix(h, name_bytes.len() as u64), name_bytes);
        h = fold_bytes(mix(h, payload.len() as u64), payload);

        let mlen = metrics.len();
        h = mix(h, mlen as u64);
        for mi in 0..mlen {
            h = mix(h, metrics.get(mi) as u64);
        }
    }

    if pos != n {
        return REJECTED;
    }

    mix(h, msg_count)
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
