use rmodbus::server::storage::{ModbusStorageSmall, SMALL_STORAGE_SIZE};
use rmodbus::server::ModbusFrame;
use rmodbus::{generate_ascii_frame, parse_ascii_frame, ModbusFrameBuf, ModbusProto};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

const UNIT_ID: u8 = 1;
const PROTO_TCP: u8 = 0;
const PROTO_RTU: u8 = 1;
const PROTO_ASCII: u8 = 2;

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
fn init_storage(ctx: &mut ModbusStorageSmall) {
    for i in 0..SMALL_STORAGE_SIZE {
        ctx.coils[i] = ((i * 7 + 3) % 5) < 2;
        ctx.discretes[i] = ((i * 11 + 5) % 7) < 3;
        ctx.holdings[i] = ((i * 257 + 0x1357) & 0xFFFF) as u16;
        ctx.inputs[i] = ((i * 521 + 0x2468) & 0xFFFF) as u16;
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut frame_count: u64 = 0;
    let mut h: u64 = FNV_OFFSET;

    let mut ctx = ModbusStorageSmall::new();
    init_storage(&mut ctx);

    let mut ascii_bin: ModbusFrameBuf = [0u8; 256];
    let mut response: Vec<u8> = Vec::with_capacity(260);
    let mut ascii_out: Vec<u8> = Vec::with_capacity(520);

    while pos < n {
        if n - pos < 3 {
            return REJECTED;
        }
        let proto_byte = data[pos];
        let frame_len = u16::from_be_bytes([data[pos + 1], data[pos + 2]]) as usize;
        pos += 3;
        if frame_len == 0 || n - pos < frame_len {
            return REJECTED;
        }
        let req = &data[pos..pos + frame_len];
        pos += frame_len;

        let (proto, frame_slice): (ModbusProto, &[u8]) = match proto_byte {
            PROTO_TCP => (ModbusProto::TcpUdp, req),
            PROTO_RTU => (ModbusProto::Rtu, req),
            PROTO_ASCII => {
                let Ok(bin_len) = parse_ascii_frame(req, req.len(), &mut ascii_bin, 0) else {
                    return REJECTED;
                };
                (ModbusProto::Ascii, &ascii_bin[..bin_len as usize])
            }
            _ => return REJECTED,
        };

        {
            let mut frame = ModbusFrame::new(UNIT_ID, frame_slice, proto, &mut response);
            if frame.parse().is_err() {
                return REJECTED;
            }
            if frame.processing_required {
                let res = if frame.readonly {
                    frame.process_read(&ctx)
                } else {
                    frame.process_write(&mut ctx)
                };
                if res.is_err() {
                    return REJECTED;
                }
            }
            if !frame.response_required {
                return REJECTED;
            }
            if frame.finalize_response().is_err() {
                return REJECTED;
            }
        }

        let resp_wire: &[u8] = if proto == ModbusProto::Ascii {
            if generate_ascii_frame(response.as_slice(), &mut ascii_out).is_err() {
                return REJECTED;
            }
            ascii_out.as_slice()
        } else {
            response.as_slice()
        };

        if resp_wire.is_empty() {
            return REJECTED;
        }

        h = mix(h, proto_byte as u64);
        h = mix(h, resp_wire.len() as u64);
        h = fold_bytes(h, resp_wire);
        frame_count += 1;
    }

    if frame_count == 0 {
        return REJECTED;
    }
    mix(h, frame_count)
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
