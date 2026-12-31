use rspirv::binary::Assemble;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

fn fold_spirv_module(
    mut h: u64,
    blob: &[u8],
    op_words: &mut Vec<u32>,
) -> Option<(u64, u64)> {
    let module = rspirv::dr::load_bytes(blob).ok()?;
    let hdr = module.header.as_ref()?;

    h = mix(h, blob.len() as u64);
    h = mix(h, hdr.version as u64);
    h = mix(h, hdr.generator as u64);
    h = mix(h, hdr.bound as u64);
    h = mix(h, hdr.reserved_word as u64);

    let mut inst_count: u64 = 0;
    for inst in module.all_inst_iter() {
        h = mix(h, (inst.class.opcode as u32) as u64);
        h = mix(h, inst.result_type.unwrap_or(0) as u64);
        h = mix(h, inst.result_id.unwrap_or(0) as u64);

        op_words.clear();
        for op in &inst.operands {
            op.assemble_into(op_words);
        }
        h = mix(h, op_words.len() as u64);
        for &w in op_words.iter() {
            h = mix(h, w as u64);
        }
        inst_count += 1;
    }
    h = mix(h, inst_count);
    Some((h, inst_count))
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut mod_count: u64 = 0;
    let mut total_insts: u64 = 0;
    let mut op_words: Vec<u32> = Vec::with_capacity(16);

    while pos < n {
        if n - pos < 4 {
            return REJECTED;
        }
        let blen = u32::from_be_bytes([
            data[pos],
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
        ]) as usize;
        pos += 4;
        if blen == 0 || blen > n - pos {
            return REJECTED;
        }
        let blob = &data[pos..pos + blen];
        pos += blen;

        match fold_spirv_module(h, blob, &mut op_words) {
            Some((h_next, insts)) => {
                h = h_next;
                total_insts += insts;
                mod_count += 1;
            }
            None => return REJECTED,
        }
    }

    if mod_count == 0 {
        return REJECTED;
    }
    h = mix(h, mod_count);
    h = mix(h, total_insts);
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
