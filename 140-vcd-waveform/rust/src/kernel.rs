use vcd::{Command, Parser, ScopeItem, SimulationCommand, TimescaleUnit, Value};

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
fn value_tag(v: Value) -> u64 {
    match v {
        Value::V0 => 0,
        Value::V1 => 1,
        Value::X => 2,
        Value::Z => 3,
    }
}

#[inline]
fn timescale_unit_tag(u: TimescaleUnit) -> u64 {
    match u {
        TimescaleUnit::S => 0,
        TimescaleUnit::MS => 1,
        TimescaleUnit::US => 2,
        TimescaleUnit::NS => 3,
        TimescaleUnit::PS => 4,
        TimescaleUnit::FS => 5,
    }
}

#[inline]
fn sim_cmd_tag(sc: SimulationCommand) -> Option<u64> {
    match sc {
        SimulationCommand::Dumpvars => Some(0),
        SimulationCommand::Dumpon => Some(1),
        SimulationCommand::Dumpoff => Some(2),
        SimulationCommand::Dumpall => Some(3),
        _ => None,
    }
}

fn fold_scope_items(mut h: u64, items: &[ScopeItem], var_count: &mut u64) -> Option<u64> {
    for item in items {
        match item {
            ScopeItem::Scope(sc) => {
                let idb = sc.identifier.as_bytes();
                h = mix(h, 1);
                h = mix(h, idb.len() as u64);
                h = fold_bytes(h, idb);
                h = fold_scope_items(h, &sc.items, var_count)?;
            }
            ScopeItem::Var(v) => {
                *var_count += 1;
                let refb = v.reference.as_bytes();
                h = mix(h, 2);
                h = mix(h, u64::from(v.code));
                h = mix(h, v.size as u64);
                h = mix(h, refb.len() as u64);
                h = fold_bytes(h, refb);
            }
            ScopeItem::Comment(c) => {
                h = mix(h, 3);
                h = mix(h, c.len() as u64);
            }
            _ => return None,
        }
    }
    Some(h)
}

pub fn one_call(data: &[u8]) -> u64 {
    let mut parser = Parser::new(data);
    let header = match parser.parse_header() {
        Ok(h) => h,
        Err(_) => return REJECTED,
    };

    let mut h: u64 = FNV_OFFSET;
    match header.timescale {
        Some((mag, unit)) => {
            h = mix(h, 1);
            h = mix(h, mag as u64);
            h = mix(h, timescale_unit_tag(unit));
        }
        None => {
            h = mix(h, 0);
        }
    }

    let mut var_count: u64 = 0;
    h = match fold_scope_items(h, &header.items, &mut var_count) {
        Some(v) => v,
        None => return REJECTED,
    };
    if var_count == 0 {
        return REJECTED;
    }
    h = mix(h, var_count);

    let mut cmd_count: u64 = 0;
    for item in parser {
        let cmd = match item {
            Ok(c) => c,
            Err(_) => return REJECTED,
        };
        match cmd {
            Command::Timestamp(ts) => {
                h = mix(h, 10);
                h = mix(h, ts);
            }
            Command::ChangeScalar(id, val) => {
                h = mix(h, 11);
                h = mix(h, u64::from(id));
                h = mix(h, value_tag(val));
            }
            Command::ChangeVector(id, vec) => {
                h = mix(h, 12);
                h = mix(h, u64::from(id));
                h = mix(h, vec.len() as u64);
                for v in vec.iter() {
                    h = mix(h, value_tag(v));
                }
            }
            Command::ChangeReal(id, val) => {
                h = mix(h, 13);
                h = mix(h, u64::from(id));
                h = mix(h, val.to_bits());
            }
            Command::ChangeString(id, s) => {
                let sb = s.as_bytes();
                h = mix(h, 14);
                h = mix(h, u64::from(id));
                h = mix(h, sb.len() as u64);
                h = fold_bytes(h, sb);
            }
            Command::Begin(sc) => {
                let Some(tag) = sim_cmd_tag(sc) else {
                    return REJECTED;
                };
                h = mix(h, 15);
                h = mix(h, tag);
            }
            Command::End(sc) => {
                let Some(tag) = sim_cmd_tag(sc) else {
                    return REJECTED;
                };
                h = mix(h, 16);
                h = mix(h, tag);
            }
            Command::Comment(c) => {
                h = mix(h, 17);
                h = mix(h, c.len() as u64);
            }
            _ => return REJECTED,
        }
        cmd_count += 1;
    }

    if cmd_count == 0 {
        return REJECTED;
    }
    mix(h, cmd_count)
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
