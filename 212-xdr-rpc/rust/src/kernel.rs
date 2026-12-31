use std::io::Cursor;

use xdr_codec::record::XdrRecordReader;
use xdr_codec::{unpack, unpack_flex, unpack_opaque_array, unpack_opaque_flex, unpack_string};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_len_bytes(h0: u64, b: &[u8]) -> u64 {
    let mut h = mix(h0, b.len() as u64);
    for &byte in b {
        h = (h ^ (byte as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

fn fold_post_op_attr(h0: u64, cur: &mut Cursor<&[u8]>) -> Option<u64> {
    let present: bool = unpack(cur).ok()?;
    let mut h = mix(h0, u64::from(present));
    if present {
        let ftype: u32 = unpack(cur).ok()?;
        if !(1..=7).contains(&ftype) {
            return None;
        }
        let mode: u32 = unpack(cur).ok()?;
        let nlink: u32 = unpack(cur).ok()?;
        let uid: u32 = unpack(cur).ok()?;
        let gid: u32 = unpack(cur).ok()?;
        let size: u64 = unpack(cur).ok()?;
        let used: u64 = unpack(cur).ok()?;
        let spec1: u32 = unpack(cur).ok()?;
        let spec2: u32 = unpack(cur).ok()?;
        let fsid: u64 = unpack(cur).ok()?;
        let fileid: u64 = unpack(cur).ok()?;
        let atime_s: u32 = unpack(cur).ok()?;
        let atime_ns: u32 = unpack(cur).ok()?;
        let mtime_s: u32 = unpack(cur).ok()?;
        let mtime_ns: u32 = unpack(cur).ok()?;
        let ctime_s: u32 = unpack(cur).ok()?;
        let ctime_ns: u32 = unpack(cur).ok()?;

        h = mix(h, ftype as u64);
        h = mix(h, mode as u64);
        h = mix(h, nlink as u64);
        h = mix(h, uid as u64);
        h = mix(h, gid as u64);
        h = mix(h, size);
        h = mix(h, used);
        h = mix(h, spec1 as u64);
        h = mix(h, spec2 as u64);
        h = mix(h, fsid);
        h = mix(h, fileid);
        h = mix(h, atime_s as u64);
        h = mix(h, atime_ns as u64);
        h = mix(h, mtime_s as u64);
        h = mix(h, mtime_ns as u64);
        h = mix(h, ctime_s as u64);
        h = mix(h, ctime_ns as u64);
    }
    Some(h)
}

fn fold_sattr3(h0: u64, cur: &mut Cursor<&[u8]>) -> Option<u64> {
    let mode: Option<u32> = unpack(cur).ok()?;
    let uid: Option<u32> = unpack(cur).ok()?;
    let gid: Option<u32> = unpack(cur).ok()?;
    let size: Option<u64> = unpack(cur).ok()?;

    let mut h = match mode {
        None => mix(h0, 0),
        Some(v) => mix(mix(h0, 1), v as u64),
    };
    h = match uid {
        None => mix(h, 0),
        Some(v) => mix(mix(h, 1), v as u64),
    };
    h = match gid {
        None => mix(h, 0),
        Some(v) => mix(mix(h, 1), v as u64),
    };
    h = match size {
        None => mix(h, 0),
        Some(v) => mix(mix(h, 1), v),
    };

    for _ in 0..2 {
        let how: u32 = unpack(cur).ok()?;
        if how > 2 {
            return None;
        }
        h = mix(h, how as u64);
        if how == 2 {
            let secs: u32 = unpack(cur).ok()?;
            let nsecs: u32 = unpack(cur).ok()?;
            h = mix(h, secs as u64);
            h = mix(h, nsecs as u64);
        }
    }
    Some(h)
}

fn fold_record(h0: u64, rec: &[u8]) -> Option<(u64, bool)> {
    let mut cur = Cursor::new(rec);
    let xid: u32 = unpack(&mut cur).ok()?;
    let mtype: u32 = unpack(&mut cur).ok()?;
    let mut h = mix(mix(h0, xid as u64), mtype as u64);

    if mtype == 0 {
        // ONC RPC v2 CALL
        let rpcvers: u32 = unpack(&mut cur).ok()?;
        if rpcvers != 2 {
            return None;
        }
        let prog: u32 = unpack(&mut cur).ok()?;
        let vers: u32 = unpack(&mut cur).ok()?;
        let proc_num: u32 = unpack(&mut cur).ok()?;
        h = mix(h, rpcvers as u64);
        h = mix(h, prog as u64);
        h = mix(h, vers as u64);
        h = mix(h, proc_num as u64);

        let cred_flavor: u32 = unpack(&mut cur).ok()?;
        let (cred_body, _): (Vec<u8>, usize) = unpack_opaque_flex(&mut cur, Some(400)).ok()?;
        h = mix(h, cred_flavor as u64);
        if cred_flavor == 1 {
            // AUTH_SYS
            let mut ac = Cursor::new(cred_body.as_slice());
            let stamp: u32 = unpack(&mut ac).ok()?;
            let (machinename, _): (String, usize) = unpack_string(&mut ac, Some(255)).ok()?;
            let uid: u32 = unpack(&mut ac).ok()?;
            let gid: u32 = unpack(&mut ac).ok()?;
            let (gids, _): (Vec<u32>, usize) = unpack_flex(&mut ac, Some(16)).ok()?;
            if ac.position() as usize != cred_body.len() {
                return None;
            }
            h = mix(h, stamp as u64);
            h = fold_len_bytes(h, machinename.as_bytes());
            h = mix(h, uid as u64);
            h = mix(h, gid as u64);
            h = mix(h, gids.len() as u64);
            for g in gids {
                h = mix(h, g as u64);
            }
        } else {
            h = fold_len_bytes(h, &cred_body);
        }

        let verf_flavor: u32 = unpack(&mut cur).ok()?;
        let (verf_body, _): (Vec<u8>, usize) = unpack_opaque_flex(&mut cur, Some(400)).ok()?;
        h = mix(h, verf_flavor as u64);
        h = fold_len_bytes(h, &verf_body);

        if proc_num == 3 {
            let (fh, _): (Vec<u8>, usize) = unpack_opaque_flex(&mut cur, Some(64)).ok()?;
            let (name, _): (String, usize) = unpack_string(&mut cur, Some(255)).ok()?;
            let mut cookie_verf = [0u8; 8];
            let _ = unpack_opaque_array(&mut cur, &mut cookie_verf, 8).ok()?;
            let ts_ns: u64 = unpack(&mut cur).ok()?;
            let latency_ms: f64 = unpack(&mut cur).ok()?;
            let recursive: bool = unpack(&mut cur).ok()?;

            h = fold_len_bytes(h, &fh);
            h = fold_len_bytes(h, name.as_bytes());
            h = fold_len_bytes(h, &cookie_verf);
            h = mix(h, ts_ns);
            h = mix(h, latency_ms.to_bits());
            h = mix(h, u64::from(recursive));
        } else if proc_num == 2 {
            let (fh, _): (Vec<u8>, usize) = unpack_opaque_flex(&mut cur, Some(64)).ok()?;
            h = fold_len_bytes(h, &fh);
            h = fold_sattr3(h, &mut cur)?;
            let score: f32 = unpack(&mut cur).ok()?;
            h = mix(h, score.to_bits() as u64);
            let (tags, _): (Vec<String>, usize) = unpack_flex(&mut cur, Some(16)).ok()?;
            h = mix(h, tags.len() as u64);
            for t in tags {
                if t.len() > 64 {
                    return None;
                }
                h = fold_len_bytes(h, t.as_bytes());
            }
        } else {
            return None;
        }

        if cur.position() as usize != rec.len() {
            return None;
        }
        Some((h, true))
    } else if mtype == 1 {
        // ONC RPC v2 REPLY
        let rstat: u32 = unpack(&mut cur).ok()?;
        h = mix(h, rstat as u64);
        if rstat == 0 {
            let verf_flavor: u32 = unpack(&mut cur).ok()?;
            let (verf_body, _): (Vec<u8>, usize) = unpack_opaque_flex(&mut cur, Some(400)).ok()?;
            h = mix(h, verf_flavor as u64);
            h = fold_len_bytes(h, &verf_body);

            let astat: u32 = unpack(&mut cur).ok()?;
            h = mix(h, astat as u64);
            if astat == 0 {
                let kind: u32 = unpack(&mut cur).ok()?;
                h = mix(h, kind as u64);
                if kind == 0 {
                    h = fold_post_op_attr(h, &mut cur)?;
                    let mut cookie_verf = [0u8; 8];
                    let _ = unpack_opaque_array(&mut cur, &mut cookie_verf, 8).ok()?;
                    h = fold_len_bytes(h, &cookie_verf);
                    let ecnt: u32 = unpack(&mut cur).ok()?;
                    if ecnt > 16 {
                        return None;
                    }
                    h = mix(h, ecnt as u64);
                    for _ in 0..ecnt {
                        let fileid: u64 = unpack(&mut cur).ok()?;
                        let (name, _): (String, usize) = unpack_string(&mut cur, Some(255)).ok()?;
                        let cookie: u64 = unpack(&mut cur).ok()?;
                        h = mix(h, fileid);
                        h = fold_len_bytes(h, name.as_bytes());
                        h = mix(h, cookie);
                        h = fold_post_op_attr(h, &mut cur)?;
                    }
                    let eof: bool = unpack(&mut cur).ok()?;
                    h = mix(h, u64::from(eof));
                } else if kind == 1 {
                    let rcnt: u32 = unpack(&mut cur).ok()?;
                    if rcnt > 16 {
                        return None;
                    }
                    h = mix(h, rcnt as u64);
                    for _ in 0..rcnt {
                        let r_prog: u32 = unpack(&mut cur).ok()?;
                        let r_vers: u32 = unpack(&mut cur).ok()?;
                        let (r_netid, _): (String, usize) = unpack_string(&mut cur, Some(64)).ok()?;
                        let (r_addr, _): (String, usize) = unpack_string(&mut cur, Some(128)).ok()?;
                        let (r_owner, _): (String, usize) = unpack_string(&mut cur, Some(64)).ok()?;
                        h = mix(h, r_prog as u64);
                        h = mix(h, r_vers as u64);
                        h = fold_len_bytes(h, r_netid.as_bytes());
                        h = fold_len_bytes(h, r_addr.as_bytes());
                        h = fold_len_bytes(h, r_owner.as_bytes());
                    }
                    let server_load: f64 = unpack(&mut cur).ok()?;
                    h = mix(h, server_load.to_bits());
                } else {
                    return None;
                }
            } else if astat == 2 {
                let low: u32 = unpack(&mut cur).ok()?;
                let high: u32 = unpack(&mut cur).ok()?;
                h = mix(h, low as u64);
                h = mix(h, high as u64);
            } else if astat > 5 {
                return None;
            }
        } else if rstat == 1 {
            let jstat: u32 = unpack(&mut cur).ok()?;
            h = mix(h, jstat as u64);
            if jstat == 0 {
                let low: u32 = unpack(&mut cur).ok()?;
                let high: u32 = unpack(&mut cur).ok()?;
                h = mix(h, low as u64);
                h = mix(h, high as u64);
            } else if jstat == 1 {
                let ast: u32 = unpack(&mut cur).ok()?;
                if ast > 14 {
                    return None;
                }
                h = mix(h, ast as u64);
            } else {
                return None;
            }
        } else {
            return None;
        }

        if cur.position() as usize != rec.len() {
            return None;
        }
        Some((h, false))
    } else {
        None
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }
    let mut h: u64 = FNV_OFFSET;
    let mut msg_count: u64 = 0;
    let mut call_count: u64 = 0;
    let mut reply_count: u64 = 0;

    let reader = XdrRecordReader::new(Cursor::new(data));
    for rec_res in reader {
        let rec = match rec_res {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        match fold_record(h, &rec) {
            Some((h_next, is_call)) => {
                h = h_next;
                msg_count += 1;
                if is_call {
                    call_count += 1;
                } else {
                    reply_count += 1;
                }
            }
            None => return REJECTED,
        }
    }

    if msg_count == 0 {
        return REJECTED;
    }
    h = mix(h, msg_count);
    h = mix(h, call_count);
    h = mix(h, reply_count);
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
