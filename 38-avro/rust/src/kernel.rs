use apache_avro::rabin::Rabin;
use apache_avro::writer::datum::GenericDatumWriter;
use apache_avro::Reader;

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

pub fn one_call(data: &[u8]) -> u64 {
    if data.len() < 21 {
        return REJECTED;
    }

    let reader = match Reader::new(data) {
        Ok(r) => r,
        Err(_) => return REJECTED,
    };

    let schema = reader.writer_schema().clone();
    let fp_bytes = schema.fingerprint::<Rabin>().bytes;
    if fp_bytes.len() != 8 {
        return REJECTED;
    }
    let fp = u64::from_le_bytes([
        fp_bytes[0],
        fp_bytes[1],
        fp_bytes[2],
        fp_bytes[3],
        fp_bytes[4],
        fp_bytes[5],
        fp_bytes[6],
        fp_bytes[7],
    ]);
    if fp == 0 {
        return REJECTED;
    }

    let datum_writer = match GenericDatumWriter::builder(&schema).build() {
        Ok(w) => w,
        Err(_) => return REJECTED,
    };

    let mut h = mix(FNV_OFFSET, fp);
    let mut record_count: u64 = 0;
    let mut buf: Vec<u8> = Vec::with_capacity(256);

    for item in reader {
        let val = match item {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        buf.clear();
        if datum_writer.write_value_ref(&mut buf, &val).is_err() {
            return REJECTED;
        }
        h = fold_bytes(mix(h, buf.len() as u64), &buf);
        record_count += 1;
    }

    if record_count == 0 {
        return REJECTED;
    }
    mix(h, record_count)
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
