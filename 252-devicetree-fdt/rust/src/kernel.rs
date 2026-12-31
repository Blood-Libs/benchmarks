use fdt_rs::base::parse::ParsedTok;
use fdt_rs::base::DevTree;
use fdt_rs::prelude::*;
use vm_fdt::{FdtReserveEntry, FdtWriter, FdtWriterNode};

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
fn fold_slice(h: u64, b: &[u8]) -> u64 {
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline(always)]
fn read_u32_le(b: &[u8], off: usize) -> Option<u32> {
    let s: [u8; 4] = b.get(off..off + 4)?.try_into().ok()?;
    Some(u32::from_le_bytes(s))
}

#[inline(always)]
fn read_u32_be(b: &[u8], off: usize) -> Option<u32> {
    let s: [u8; 4] = b.get(off..off + 4)?.try_into().ok()?;
    Some(u32::from_be_bytes(s))
}

#[inline(always)]
fn read_u64_be(b: &[u8], off: usize) -> Option<u64> {
    let s: [u8; 8] = b.get(off..off + 8)?.try_into().ok()?;
    Some(u64::from_be_bytes(s))
}

#[inline(always)]
fn string_at<'dt>(fdt: &DevTree<'dt>, nameoff: usize) -> Option<&'dt [u8]> {
    let sz = fdt.size_dt_strings() as usize;
    if nameoff >= sz {
        return None;
    }
    let base = fdt.off_dt_strings();
    let start = base.checked_add(nameoff)?;
    let end = base.checked_add(sz)?;
    let buf = fdt.buf();
    if end > buf.len() {
        return None;
    }
    let tail = &buf[start..end];
    let nul = tail.iter().position(|&b| b == 0)?;
    Some(&tail[..nul])
}

#[inline(always)]
fn cstr_slice(val: &[u8]) -> Option<&[u8]> {
    let nul = val.iter().position(|&b| b == 0)?;
    Some(&val[..nul])
}

#[inline(always)]
fn unit_name(name: &[u8]) -> &[u8] {
    match name.iter().position(|&b| b == b'@') {
        Some(at) => &name[..at],
        None => name,
    }
}

/// Opens a `DevTree` with zero copy on 4-byte aligned buffers (the guaranteed fast
/// path for `fixture.bin` and `vm_fdt` allocations), falling back safely only if
/// an unaligned buffer is ever passed.
fn with_devtree<R>(buf: &[u8], f: impl FnOnce(&DevTree<'_>) -> Option<R>) -> Option<R> {
    if (buf.as_ptr() as usize) & 3 == 0 {
        let dt = unsafe { DevTree::new(buf) }.ok()?;
        f(&dt)
    } else {
        let words = (buf.len() + 3) / 4;
        let mut aligned = vec![0u32; words];
        let dst = unsafe {
            core::slice::from_raw_parts_mut(aligned.as_mut_ptr() as *mut u8, buf.len())
        };
        dst.copy_from_slice(buf);
        let dt = unsafe { DevTree::new(&dst[..buf.len()]) }.ok()?;
        f(&dt)
    }
}

fn fold_phase1_reader(h0: u64, fdt: &DevTree<'_>) -> Option<(u64, u64, u64)> {
    let totalsize = fdt.totalsize();
    if totalsize != fdt.buf().len() || fdt.version() < 17 || fdt.last_comp_version() > 17 {
        return None;
    }

    let mut h = mix(h0, totalsize as u64);
    h = mix(h, fdt.version() as u64);
    h = mix(h, fdt.last_comp_version() as u64);
    h = mix(h, fdt.boot_cpuid_phys() as u64);
    h = mix(h, fdt.size_dt_struct() as u64);
    h = mix(h, fdt.size_dt_strings() as u64);

    // Memory reservation map: count via fdt-rs DevTreeReserveEntryIter, fold (address, size)
    let rsv_count = fdt.reserved_entries().count();
    let rsv_base = fdt.off_mem_rsvmap();
    let raw_buf = fdt.buf();
    for k in 0..rsv_count {
        let off = rsv_base + k * 16;
        let addr = read_u64_be(raw_buf, off)?;
        let size = read_u64_be(raw_buf, off + 8)?;
        h = mix(mix(h, addr), size);
    }
    h = mix(h, rsv_count as u64);

    // Full pre-order token walk via fdt-rs DevTreeParseIter (skipping Nop)
    let mut cur_depth: u64 = 0;
    let mut node_count: u64 = 0;
    let mut prop_count: u64 = 0;
    let mut piter = fdt.parse_iter();
    while let Some(tok) = piter.next().ok()? {
        match tok {
            ParsedTok::BeginNode(n) => {
                node_count += 1;
                h = fold_slice(mix(mix(h, 1), cur_depth), n.name);
                cur_depth += 1;
            }
            ParsedTok::Prop(p) => {
                let pname = string_at(fdt, p.name_offset)?;
                prop_count += 1;
                h = fold_slice(fold_slice(mix(mix(h, 2), cur_depth), pname), p.prop_buf);
            }
            ParsedTok::EndNode => {
                cur_depth = cur_depth.checked_sub(1)?;
                h = mix(mix(h, 3), cur_depth);
            }
            ParsedTok::Nop => {}
        }
    }
    if cur_depth != 0 || node_count == 0 {
        return None;
    }
    h = mix(mix(h, node_count), prop_count);

    // Query B: /chosen (bootargs, stdout-path), /cpus (#address-cells, cpu count), /aliases (serial0)
    let mut bootargs: Option<&[u8]> = None;
    let mut stdout_path: Option<&[u8]> = None;
    let mut cpus_addr_cells: Option<u32> = None;
    let mut cpu_count: u64 = 0;
    let mut serial0: Option<&[u8]> = None;

    let mut depth: usize = 0;
    let mut in_chosen = false;
    let mut in_cpus = false;
    let mut in_aliases = false;
    let mut qiter = fdt.parse_iter();
    while let Some(tok) = qiter.next().ok()? {
        match tok {
            ParsedTok::BeginNode(n) => {
                if depth == 1 {
                    in_chosen = n.name == b"chosen";
                    in_cpus = n.name == b"cpus";
                    in_aliases = n.name == b"aliases";
                } else if depth == 2 && in_cpus && unit_name(n.name) == b"cpu" {
                    cpu_count += 1;
                }
                depth += 1;
            }
            ParsedTok::Prop(p) => {
                if depth == 2 {
                    if in_chosen {
                        let pname = string_at(fdt, p.name_offset)?;
                        if pname == b"bootargs" {
                            bootargs = Some(cstr_slice(p.prop_buf)?);
                        } else if pname == b"stdout-path" {
                            stdout_path = Some(cstr_slice(p.prop_buf)?);
                        }
                    } else if in_cpus {
                        let pname = string_at(fdt, p.name_offset)?;
                        if pname == b"#address-cells" && p.prop_buf.len() == 4 {
                            cpus_addr_cells = read_u32_be(p.prop_buf, 0);
                        }
                    } else if in_aliases {
                        let pname = string_at(fdt, p.name_offset)?;
                        if pname == b"serial0" {
                            serial0 = Some(cstr_slice(p.prop_buf)?);
                        }
                    }
                }
            }
            ParsedTok::EndNode => {
                depth = depth.checked_sub(1)?;
                if depth == 1 {
                    in_chosen = false;
                    in_cpus = false;
                    in_aliases = false;
                }
            }
            ParsedTok::Nop => {}
        }
    }

    h = match bootargs {
        Some(ba) => fold_slice(mix(h, 1), ba),
        None => mix(h, 0),
    };
    h = match stdout_path {
        Some(sp) => fold_slice(mix(h, 1), sp),
        None => mix(h, 0),
    };
    h = match cpus_addr_cells {
        Some(ac) => mix(mix(h, 1), ac as u64),
        None => mix(h, 0),
    };
    h = mix(h, cpu_count);
    h = match serial0 {
        Some(s0) => fold_slice(mix(h, 1), s0),
        None => mix(h, 0),
    };

    // Query C: compatible "virtio,mmio" nodes + their reg bytes via DevTree::nodes() + PropReader
    let mut virtio_count: u64 = 0;
    let mut niter = fdt.nodes();
    while let Some(node) = niter.next().ok()? {
        let mut is_virtio = false;
        let mut reg_bytes: Option<&[u8]> = None;
        let mut prop_iter = node.props();
        while let Some(prop) = prop_iter.next().ok()? {
            let pname = prop.name().ok()?;
            if pname == "compatible" {
                let mut sit = prop.iter_str();
                while let Some(c) = sit.next().ok()? {
                    if c == "virtio,mmio" {
                        is_virtio = true;
                        break;
                    }
                }
            } else if pname == "reg" {
                reg_bytes = Some(prop.raw());
            }
        }
        if is_virtio {
            virtio_count += 1;
            let nname = node.name().ok()?;
            h = fold_slice(h, nname.as_bytes());
            h = match reg_bytes {
                Some(rb) => fold_slice(mix(h, 1), rb),
                None => mix(h, 0),
            };
        }
    }
    h = mix(h, virtio_count);

    Some((h, node_count, prop_count))
}

fn fold_phase2_writer(
    h0: u64,
    fdt: &DevTree<'_>,
    expected_nodes: u64,
    expected_props: u64,
) -> Option<u64> {
    let rsv_count = fdt.reserved_entries().count();
    let rsv_base = fdt.off_mem_rsvmap();
    let raw_buf = fdt.buf();
    let mut rsvs: Vec<FdtReserveEntry> = Vec::with_capacity(rsv_count);
    for k in 0..rsv_count {
        let off = rsv_base + k * 16;
        let addr = read_u64_be(raw_buf, off)?;
        let size = read_u64_be(raw_buf, off + 8)?;
        rsvs.push(FdtReserveEntry::new(addr, size).ok()?);
    }

    let mut w = FdtWriter::new_with_mem_reserv(&rsvs).ok()?;
    w.set_boot_cpuid_phys(fdt.boot_cpuid_phys());
    let mut stack: Vec<FdtWriterNode> = Vec::with_capacity(16);

    let mut piter = fdt.parse_iter();
    while let Some(tok) = piter.next().ok()? {
        match tok {
            ParsedTok::BeginNode(n) => {
                let name_str = core::str::from_utf8(n.name).ok()?;
                stack.push(w.begin_node(name_str).ok()?);
            }
            ParsedTok::Prop(p) => {
                let pname = core::str::from_utf8(string_at(fdt, p.name_offset)?).ok()?;
                w.property(pname, p.prop_buf).ok()?;
            }
            ParsedTok::EndNode => {
                let handle = stack.pop()?;
                w.end_node(handle).ok()?;
            }
            ParsedTok::Nop => {}
        }
    }

    let rebuilt: Vec<u8> = w.finish().ok()?;

    with_devtree(&rebuilt, |re| {
        let mut h = mix(h0, 0x57);
        h = mix(h, re.version() as u64);
        h = mix(h, re.last_comp_version() as u64);
        h = mix(h, re.boot_cpuid_phys() as u64);

        let re_rsv_count = re.reserved_entries().count();
        let re_rsv_base = re.off_mem_rsvmap();
        let re_buf = re.buf();
        for k in 0..re_rsv_count {
            let off = re_rsv_base + k * 16;
            let addr = read_u64_be(re_buf, off)?;
            let size = read_u64_be(re_buf, off + 8)?;
            h = mix(mix(h, addr), size);
        }
        h = mix(h, re_rsv_count as u64);

        let mut cur_depth: u64 = 0;
        let mut rn: u64 = 0;
        let mut rp: u64 = 0;
        let mut riter = re.parse_iter();
        while let Some(tok) = riter.next().ok()? {
            match tok {
                ParsedTok::BeginNode(n) => {
                    rn += 1;
                    h = fold_slice(mix(mix(h, 1), cur_depth), n.name);
                    cur_depth += 1;
                }
                ParsedTok::Prop(p) => {
                    let pname = string_at(re, p.name_offset)?;
                    rp += 1;
                    h = fold_slice(fold_slice(mix(mix(h, 2), cur_depth), pname), p.prop_buf);
                }
                ParsedTok::EndNode => {
                    cur_depth = cur_depth.checked_sub(1)?;
                    h = mix(mix(h, 3), cur_depth);
                }
                ParsedTok::Nop => {}
            }
        }
        if cur_depth != 0 || rn != expected_nodes || rp != expected_props {
            return None;
        }
        Some(mix(mix(h, rn), rp))
    })
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let total = data.len();
    if total < 8 || &data[0..4] != b"FDT1" {
        return None;
    }
    let count = read_u32_le(data, 4)? as usize;
    if count == 0 {
        return None;
    }

    let mut h = mix(FNV_OFFSET, count as u64);
    let mut pos: usize = 8;
    let mut phase2_count: u64 = 0;

    for _ in 0..count {
        if pos + 8 > total {
            return None;
        }
        let raw_len = read_u32_le(data, pos)? as usize;
        let flags = read_u32_le(data, pos + 4)?;
        pos += 8;
        if raw_len < 40 || pos.checked_add(raw_len)? > total {
            return None;
        }
        let blob = &data[pos..pos + raw_len];
        let next_pos = (pos + raw_len + 7) & !7;
        if next_pos > total {
            return None;
        }
        pos = next_pos;

        let (h_next, did_p2) = with_devtree(blob, |fdt| {
            let (h1, nc, pc) = fold_phase1_reader(h, fdt)?;
            if (flags & 1) != 0 {
                let h2 = fold_phase2_writer(h1, fdt, nc, pc)?;
                Some((h2, true))
            } else {
                Some((h1, false))
            }
        })?;
        h = h_next;
        if did_p2 {
            phase2_count += 1;
        }
    }

    if pos != total || phase2_count == 0 {
        return None;
    }
    h = mix(h, phase2_count);
    Some(if h == REJECTED { h ^ 1 } else { h })
}

pub fn one_call(data: &[u8]) -> u64 {
    one_call_inner(data).unwrap_or(REJECTED)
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
