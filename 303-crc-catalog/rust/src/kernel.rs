use crc::{
    Algorithm, Crc, CRC_16_MODBUS, CRC_16_XMODEM, CRC_32_ISCSI, CRC_32_ISO_HDLC, CRC_64_XZ,
    CRC_8_AUTOSAR, CRC_8_SMBUS,
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

// `crc-catalog 2.4.0` predates RevEng's `CRC-64/NVME` entry; pass it as a
// standard `const crc::Algorithm<u64>` descriptor (NVMe 2.0 / RevEng model).
const CRC_64_NVME: Algorithm<u64> = Algorithm {
    width: 64,
    poly: 0xad93_d235_94c9_3659,
    init: 0xffff_ffff_ffff_ffff,
    refin: true,
    refout: true,
    xorout: 0xffff_ffff_ffff_ffff,
    check: 0xae8b_1486_0a79_9888,
    residue: 0xf310_303b_2b6f_6e42,
};

// Default idiomatic `crc 3.4.0` API (`Crc::<W>::new(&ALG)` uses `DefaultImpl = Table<1>`).
const C32_IEEE: Crc<u32> = Crc::<u32>::new(&CRC_32_ISO_HDLC);
const C32_ISCSI: Crc<u32> = Crc::<u32>::new(&CRC_32_ISCSI);
const C64_XZ: Crc<u64> = Crc::<u64>::new(&CRC_64_XZ);
const C64_NVME: Crc<u64> = Crc::<u64>::new(&CRC_64_NVME);
const C16_MODBUS: Crc<u16> = Crc::<u16>::new(&CRC_16_MODBUS);
const C16_XMODEM: Crc<u16> = Crc::<u16>::new(&CRC_16_XMODEM);
const C8_SMBUS: Crc<u8> = Crc::<u8>::new(&CRC_8_SMBUS);
const C8_AUTOSAR: Crc<u8> = Crc::<u8>::new(&CRC_8_AUTOSAR);

const CHUNKS: [usize; 16] = [
    1, 3, 7, 15, 16, 17, 31, 63,
    64, 127, 257, 509, 1021, 2053, 4099, 8191,
];

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn read_u32_le(data: &[u8], at: usize) -> usize {
    u32::from_le_bytes([data[at], data[at + 1], data[at + 2], data[at + 3]]) as usize
}

fn stream_u32(c: &Crc<u32>, payload: &[u8]) -> u32 {
    let mut d = c.digest();
    let mut pos = 0usize;
    let mut idx = 0usize;
    let n = payload.len();
    while pos < n {
        let step = CHUNKS[idx & 15];
        let end = if pos + step > n { n } else { pos + step };
        d.update(&payload[pos..end]);
        pos = end;
        idx += 1;
    }
    d.finalize()
}

fn stream_u64(c: &Crc<u64>, payload: &[u8]) -> u64 {
    let mut d = c.digest();
    let mut pos = 0usize;
    let mut idx = 0usize;
    let n = payload.len();
    while pos < n {
        let step = CHUNKS[idx & 15];
        let end = if pos + step > n { n } else { pos + step };
        d.update(&payload[pos..end]);
        pos = end;
        idx += 1;
    }
    d.finalize()
}

fn stream_u16(c: &Crc<u16>, payload: &[u8]) -> u16 {
    let mut d = c.digest();
    let mut pos = 0usize;
    let mut idx = 0usize;
    let n = payload.len();
    while pos < n {
        let step = CHUNKS[idx & 15];
        let end = if pos + step > n { n } else { pos + step };
        d.update(&payload[pos..end]);
        pos = end;
        idx += 1;
    }
    d.finalize()
}

fn stream_u8(c: &Crc<u8>, payload: &[u8]) -> u8 {
    let mut d = c.digest();
    let mut pos = 0usize;
    let mut idx = 0usize;
    let n = payload.len();
    while pos < n {
        let step = CHUNKS[idx & 15];
        let end = if pos + step > n { n } else { pos + step };
        d.update(&payload[pos..end]);
        pos = end;
        idx += 1;
    }
    d.finalize()
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 80 {
        return REJECTED;
    }
    if &data[0..4] != b"CRC1" {
        return REJECTED;
    }
    let payload_len = read_u32_le(data, 4);
    let schedule_len = read_u32_le(data, 8);
    let version = read_u32_le(data, 12);
    if schedule_len != 16 || version != 1 || payload_len < 64 || payload_len != n - 16 {
        return REJECTED;
    }

    let payload = &data[16..n];
    let mut h = FNV_OFFSET;

    // 1. CRC-32/ISO-HDLC (IEEE)
    let c32_ieee_one = C32_IEEE.checksum(payload);
    let c32_ieee_str = stream_u32(&C32_IEEE, payload);
    if c32_ieee_str != c32_ieee_one {
        return REJECTED;
    }
    h = mix(h, c32_ieee_one as u64);
    h = mix(h, c32_ieee_str as u64);

    // 2. CRC-32/ISCSI (Castagnoli)
    let c32_iscsi_one = C32_ISCSI.checksum(payload);
    let c32_iscsi_str = stream_u32(&C32_ISCSI, payload);
    if c32_iscsi_str != c32_iscsi_one {
        return REJECTED;
    }
    h = mix(h, c32_iscsi_one as u64);
    h = mix(h, c32_iscsi_str as u64);

    // 3. CRC-64/XZ
    let c64_xz_one = C64_XZ.checksum(payload);
    let c64_xz_str = stream_u64(&C64_XZ, payload);
    if c64_xz_str != c64_xz_one {
        return REJECTED;
    }
    h = mix(h, c64_xz_one);
    h = mix(h, c64_xz_str);

    // 4. CRC-64/NVME
    let c64_nvme_one = C64_NVME.checksum(payload);
    let c64_nvme_str = stream_u64(&C64_NVME, payload);
    if c64_nvme_str != c64_nvme_one {
        return REJECTED;
    }
    h = mix(h, c64_nvme_one);
    h = mix(h, c64_nvme_str);

    // 5. CRC-16/MODBUS
    let c16_modbus_one = C16_MODBUS.checksum(payload);
    let c16_modbus_str = stream_u16(&C16_MODBUS, payload);
    if c16_modbus_str != c16_modbus_one {
        return REJECTED;
    }
    h = mix(h, c16_modbus_one as u64);
    h = mix(h, c16_modbus_str as u64);

    // 6. CRC-16/XMODEM
    let c16_xmodem_one = C16_XMODEM.checksum(payload);
    let c16_xmodem_str = stream_u16(&C16_XMODEM, payload);
    if c16_xmodem_str != c16_xmodem_one {
        return REJECTED;
    }
    h = mix(h, c16_xmodem_one as u64);
    h = mix(h, c16_xmodem_str as u64);

    // 7. CRC-8/SMBUS
    let c8_smbus_one = C8_SMBUS.checksum(payload);
    let c8_smbus_str = stream_u8(&C8_SMBUS, payload);
    if c8_smbus_str != c8_smbus_one {
        return REJECTED;
    }
    h = mix(h, c8_smbus_one as u64);
    h = mix(h, c8_smbus_str as u64);

    // 8. CRC-8/AUTOSAR
    let c8_autosar_one = C8_AUTOSAR.checksum(payload);
    let c8_autosar_str = stream_u8(&C8_AUTOSAR, payload);
    if c8_autosar_str != c8_autosar_one {
        return REJECTED;
    }
    h = mix(h, c8_autosar_one as u64);
    h = mix(h, c8_autosar_str as u64);

    // Custom initial values across all 4 widths on subslice [37..min(4133, payload_len)]
    let sub_end = if payload_len < 4133 { payload_len } else { 4133 };
    let sub = &payload[37..sub_end];

    let mut di32 = C32_IEEE.digest_with_initial(0x1234_5678);
    di32.update(sub);
    h = mix(h, di32.finalize() as u64);

    let mut di64 = C64_XZ.digest_with_initial(0x0123_4567_89ab_cdef);
    di64.update(sub);
    h = mix(h, di64.finalize());

    let mut di16 = C16_XMODEM.digest_with_initial(0xbeef);
    di16.update(sub);
    h = mix(h, di16.finalize() as u64);

    let mut di8 = C8_SMBUS.digest_with_initial(0x5a);
    di8.update(sub);
    h = mix(h, di8.finalize() as u64);

    h = mix(h, payload_len as u64);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let s64 = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s64 ^ i);
    }
    h
}
