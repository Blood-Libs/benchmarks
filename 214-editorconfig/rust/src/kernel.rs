use ec4rs::property::{
    Charset, EndOfLine, FinalNewline, IndentSize, IndentStyle, MaxLineLen, TabWidth,
    TrimTrailingWs,
};
use ec4rs::{ConfigParser, Properties, PropertiesSource, Section};
use std::io::Cursor;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn read_u32_le(data: &[u8], pos: &mut usize) -> Option<usize> {
    if *pos + 4 > data.len() {
        return None;
    }
    let arr: [u8; 4] = [data[*pos], data[*pos + 1], data[*pos + 2], data[*pos + 3]];
    *pos += 4;
    Some(u32::from_le_bytes(arr) as usize)
}

#[inline(always)]
fn read_str<'a>(data: &'a [u8], pos: &mut usize) -> Option<&'a str> {
    let len = read_u32_le(data, pos)?;
    if *pos + len > data.len() {
        return None;
    }
    let s = core::str::from_utf8(&data[*pos..*pos + len]).ok()?;
    *pos += len;
    Some(s)
}

#[inline(always)]
fn read_bytes<'a>(data: &'a [u8], pos: &mut usize) -> Option<&'a [u8]> {
    let len = read_u32_le(data, pos)?;
    if *pos + len > data.len() {
        return None;
    }
    let b = &data[*pos..*pos + len];
    *pos += len;
    Some(b)
}

fn dir_depth(dir: &str) -> usize {
    if dir.is_empty() {
        0
    } else {
        dir.split('/').filter(|s| !s.is_empty()).count()
    }
}

fn rel_path_under<'a>(path: &'a str, dir: &str) -> Option<&'a str> {
    if dir.is_empty() {
        if path.is_empty() { None } else { Some(path) }
    } else if let Some(rest) = path.strip_prefix(dir) {
        let rest = rest.strip_prefix('/')?;
        if rest.is_empty() { None } else { Some(rest) }
    } else {
        None
    }
}

struct ParsedConfig<'a> {
    dir: &'a str,
    depth: usize,
    is_root: bool,
    sections: Vec<Section>,
}

#[inline]
fn fold_props(h0: u64, props: &Properties) -> u64 {
    let c_style: u64 = match props.get::<IndentStyle>() {
        Ok(IndentStyle::Tabs) => 1,
        Ok(IndentStyle::Spaces) => 2,
        Err(_) => 0,
    };
    let c_size: u64 = match props.get::<IndentSize>() {
        Ok(IndentSize::UseTabWidth) => 1,
        Ok(IndentSize::Value(w)) => 2 + (w as u64),
        Err(_) => 0,
    };
    let c_tw: u64 = match props.get::<TabWidth>() {
        Ok(TabWidth::Value(w)) => 1 + (w as u64),
        Err(_) => 0,
    };
    let c_eol: u64 = match props.get::<EndOfLine>() {
        Ok(EndOfLine::Lf) => 1,
        Ok(EndOfLine::Cr) => 2,
        Ok(EndOfLine::CrLf) => 3,
        Err(_) => 0,
    };
    let c_cs: u64 = match props.get::<Charset>() {
        Ok(Charset::Latin1) => 1,
        Ok(Charset::Utf8) => 2,
        Ok(Charset::Utf8Bom) => 3,
        Ok(Charset::Utf16Be) => 4,
        Ok(Charset::Utf16Le) => 5,
        Err(_) => 0,
    };
    let c_trim: u64 = match props.get::<TrimTrailingWs>() {
        Ok(TrimTrailingWs::Value(false)) => 1,
        Ok(TrimTrailingWs::Value(true)) => 2,
        Err(_) => 0,
    };
    let c_fnl: u64 = match props.get::<FinalNewline>() {
        Ok(FinalNewline::Value(false)) => 1,
        Ok(FinalNewline::Value(true)) => 2,
        Err(_) => 0,
    };
    let c_mll: u64 = match props.get::<MaxLineLen>() {
        Ok(MaxLineLen::Off) => 1,
        Ok(MaxLineLen::Value(c)) => 2 + (c as u64),
        Err(_) => 0,
    };

    let mut h = mix(h0, c_style);
    h = mix(h, c_size);
    h = mix(h, c_tw);
    h = mix(h, c_eol);
    h = mix(h, c_cs);
    h = mix(h, c_trim);
    h = mix(h, c_fnl);
    mix(h, c_mll)
}

pub fn one_call(data: &[u8]) -> u64 {
    let mut pos: usize = 0;
    let num_configs = match read_u32_le(data, &mut pos) {
        Some(n) if n > 0 && n <= 32 => n,
        _ => return REJECTED,
    };

    let mut configs: Vec<ParsedConfig<'_>> = Vec::with_capacity(num_configs);
    let mut total_sections: u64 = 0;

    for _ in 0..num_configs {
        let dir = match read_str(data, &mut pos) {
            Some(s) => s,
            None => return REJECTED,
        };
        let cfg_bytes = match read_bytes(data, &mut pos) {
            Some(b) => b,
            None => return REJECTED,
        };
        let parser = match ConfigParser::new(Cursor::new(cfg_bytes)) {
            Ok(p) => p,
            Err(_) => return REJECTED,
        };
        let is_root = parser.is_root;
        let mut sections: Vec<Section> = Vec::new();
        for sec_res in parser {
            match sec_res {
                Ok(sec) => sections.push(sec),
                Err(_) => return REJECTED,
            }
        }
        total_sections += sections.len() as u64;
        configs.push(ParsedConfig {
            dir,
            depth: dir_depth(dir),
            is_root,
            sections,
        });
    }

    let num_paths = match read_u32_le(data, &mut pos) {
        Some(n) if n > 0 => n,
        _ => return REJECTED,
    };

    let mut h: u64 = FNV_OFFSET;
    let mut order: Vec<usize> = Vec::with_capacity(num_configs);

    for _ in 0..num_paths {
        let path = match read_str(data, &mut pos) {
            Some(s) => s,
            None => return REJECTED,
        };

        order.clear();
        for (idx, cfg) in configs.iter().enumerate() {
            if rel_path_under(path, cfg.dir).is_some() {
                order.push(idx);
            }
        }
        order.sort_by_key(|&idx| configs[idx].depth);

        let mut start_idx: usize = 0;
        for i in (0..order.len()).rev() {
            if configs[order[i]].is_root {
                start_idx = i;
                break;
            }
        }

        let mut props = Properties::new();
        for &idx in &order[start_idx..] {
            let cfg = &configs[idx];
            if let Some(rel) = rel_path_under(path, cfg.dir) {
                for sec in &cfg.sections {
                    let _ = sec.apply_to(&mut props, rel);
                }
            }
        }
        props.use_fallbacks();
        h = fold_props(h, &props);
    }

    if pos != data.len() {
        return REJECTED;
    }

    h = mix(h, num_configs as u64);
    h = mix(h, total_sections);
    h = mix(h, num_paths as u64);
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
