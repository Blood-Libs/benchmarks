use std::io::Cursor;

use ssh2_config::{ForwardAgent, ParseRule, SshConfig, TcpKeepAlive};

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
fn fold_opt_str(h: u64, opt: Option<&str>) -> u64 {
    match opt {
        Some(s) => {
            let b = s.as_bytes();
            let h = mix(h, 1);
            let h = mix(h, b.len() as u64);
            fold_bytes(h, b)
        }
        None => mix(h, 0),
    }
}

#[inline(always)]
fn fold_opt_u64(h: u64, opt: Option<u64>) -> u64 {
    match opt {
        Some(v) => {
            let h = mix(h, 1);
            mix(h, v)
        }
        None => mix(h, 0),
    }
}

#[inline(always)]
fn fold_str_slice(mut h: u64, items: &[String]) -> u64 {
    h = mix(h, items.len() as u64);
    for s in items {
        let b = s.as_bytes();
        h = mix(h, b.len() as u64);
        h = fold_bytes(h, b);
    }
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 8 {
        return REJECTED;
    }
    let mut pos: usize = 0;
    let cfg_len = u32::from_le_bytes([data[0], data[1], data[2], data[3]]) as usize;
    pos += 4;
    if cfg_len == 0 || cfg_len > n - pos {
        return REJECTED;
    }
    let cfg_bytes = &data[pos..pos + cfg_len];
    pos += cfg_len;

    if n - pos < 4 {
        return REJECTED;
    }
    let num_queries = u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
    pos += 4;
    if num_queries == 0 {
        return REJECTED;
    }

    let mut reader = Cursor::new(cfg_bytes);
    let config = match SshConfig::default().parse(&mut reader, ParseRule::STRICT) {
        Ok(c) => c,
        Err(_) => return REJECTED,
    };

    let mut h: u64 = FNV_OFFSET;
    for _ in 0..num_queries {
        if n - pos < 2 {
            return REJECTED;
        }
        let hlen = u16::from_le_bytes([data[pos], data[pos + 1]]) as usize;
        pos += 2;
        if hlen > n - pos {
            return REJECTED;
        }
        let host_bytes = &data[pos..pos + hlen];
        pos += hlen;
        let host = match core::str::from_utf8(host_bytes) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };

        let params = config.query(host);

        h = mix(h, 0x51);
        h = mix(h, hlen as u64);
        h = fold_bytes(h, host_bytes);

        h = fold_opt_str(h, params.host_name.as_deref());
        h = fold_opt_str(h, params.user.as_deref());
        h = fold_opt_u64(h, params.port.map(|p| p as u64));

        match params.forward_agent.as_ref() {
            None => h = mix(h, 0),
            Some(ForwardAgent::No) => h = mix(h, 1),
            Some(ForwardAgent::Yes) => h = mix(h, 2),
            Some(ForwardAgent::Socket(sock)) => {
                let sb = sock.as_bytes();
                h = mix(h, 3);
                h = mix(h, sb.len() as u64);
                h = fold_bytes(h, sb);
            }
            Some(_) => return REJECTED,
        }

        let comp_code: u64 = match params.compression {
            None => 0,
            Some(false) => 1,
            Some(true) => 2,
        };
        h = mix(h, comp_code);
        h = fold_opt_u64(h, params.connect_timeout.map(|d| d.as_secs()));
        h = fold_opt_u64(h, params.server_alive_interval.map(|d| d.as_secs()));

        let tka_code: u64 = match params.tcp_keep_alive {
            None => 0,
            Some(TcpKeepAlive::No) => 1,
            Some(TcpKeepAlive::Yes) => 2,
            Some(TcpKeepAlive::All) => 3,
            Some(_) => return REJECTED,
        };
        h = mix(h, tka_code);
        h = fold_opt_str(h, params.bind_address.as_deref());

        match params.identity_file.as_ref() {
            None => h = mix(h, 0),
            Some(paths) => {
                h = mix(h, paths.len() as u64);
                for p in paths {
                    let s = match p.to_str() {
                        Some(s) => s,
                        None => return REJECTED,
                    };
                    let sb = s.as_bytes();
                    h = mix(h, sb.len() as u64);
                    h = fold_bytes(h, sb);
                }
            }
        }

        h = fold_str_slice(h, params.ciphers.algorithms());
        h = fold_str_slice(h, params.mac.algorithms());
        h = fold_str_slice(h, params.kex_algorithms.algorithms());
        h = fold_str_slice(h, params.host_key_algorithms.algorithms());
    }

    if pos != n {
        return REJECTED;
    }

    h = mix(h, cfg_len as u64);
    h = mix(h, num_queries as u64);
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
