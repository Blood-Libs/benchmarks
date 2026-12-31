use cafebabe::attributes::{AttributeData, StackMapEntry};
use cafebabe::bytecode::Opcode;
use cafebabe::constant_pool::{LiteralConstant, ReferenceKind};
use cafebabe::descriptors::{FieldDescriptor, FieldType, MethodDescriptor, ReturnDescriptor};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(h: u64, b: &[u8]) -> u64 {
    let mut acc = mix(h, b.len() as u64);
    for &byte in b {
        acc = mix(acc, byte as u64);
    }
    acc
}

#[inline(always)]
fn field_desc_byte_len(fd: &FieldDescriptor<'_>) -> u64 {
    (fd.dimensions as u64)
        + match &fd.field_type {
            FieldType::Object(c) => 2 + (c.len() as u64),
            _ => 1,
        }
}

#[inline(always)]
fn fold_field_desc_raw(mut h: u64, fd: &FieldDescriptor<'_>) -> u64 {
    for _ in 0..fd.dimensions {
        h = mix(h, b'[' as u64);
    }
    match &fd.field_type {
        FieldType::Byte => mix(h, b'B' as u64),
        FieldType::Char => mix(h, b'C' as u64),
        FieldType::Double => mix(h, b'D' as u64),
        FieldType::Float => mix(h, b'F' as u64),
        FieldType::Integer => mix(h, b'I' as u64),
        FieldType::Long => mix(h, b'J' as u64),
        FieldType::Short => mix(h, b'S' as u64),
        FieldType::Boolean => mix(h, b'Z' as u64),
        FieldType::Object(c) => {
            h = mix(h, b'L' as u64);
            for &byte in c.as_bytes() {
                h = mix(h, byte as u64);
            }
            mix(h, b';' as u64)
        }
    }
}

#[inline(always)]
fn fold_field_desc(h: u64, fd: &FieldDescriptor<'_>) -> u64 {
    let acc = mix(h, field_desc_byte_len(fd));
    fold_field_desc_raw(acc, fd)
}

#[inline(always)]
fn fold_method_desc(h: u64, md: &MethodDescriptor<'_>) -> u64 {
    let mut total_len: u64 = 2; // '(' + ')'
    for p in &md.parameters {
        total_len += field_desc_byte_len(p);
    }
    total_len += match &md.return_type {
        ReturnDescriptor::Void => 1,
        ReturnDescriptor::Return(fd) => field_desc_byte_len(fd),
    };
    let mut acc = mix(h, total_len);
    acc = mix(acc, b'(' as u64);
    for p in &md.parameters {
        acc = fold_field_desc_raw(acc, p);
    }
    acc = mix(acc, b')' as u64);
    match &md.return_type {
        ReturnDescriptor::Void => mix(acc, b'V' as u64),
        ReturnDescriptor::Return(fd) => fold_field_desc_raw(acc, fd),
    }
}

#[inline(always)]
fn ref_kind_u8(k: ReferenceKind) -> u8 {
    match k {
        ReferenceKind::GetField => 1,
        ReferenceKind::GetStatic => 2,
        ReferenceKind::PutField => 3,
        ReferenceKind::PutStatic => 4,
        ReferenceKind::InvokeVirtual => 5,
        ReferenceKind::InvokeStatic => 6,
        ReferenceKind::InvokeSpecial => 7,
        ReferenceKind::NewInvokeSpecial => 8,
        ReferenceKind::InvokeInterface => 9,
    }
}

#[inline(always)]
fn opcode_canonical_tag(op: &Opcode<'_>) -> u8 {
    match op {
        Opcode::Nop => 0x00,
        Opcode::AconstNull => 0x01,
        Opcode::IconstM1 => 0x02,
        Opcode::Iconst0 => 0x03,
        Opcode::Iconst1 => 0x04,
        Opcode::Iconst2 => 0x05,
        Opcode::Iconst3 => 0x06,
        Opcode::Iconst4 => 0x07,
        Opcode::Iconst5 => 0x08,
        Opcode::Lconst0 => 0x09,
        Opcode::Lconst1 => 0x0a,
        Opcode::Fconst0 => 0x0b,
        Opcode::Fconst1 => 0x0c,
        Opcode::Fconst2 => 0x0d,
        Opcode::Dconst0 => 0x0e,
        Opcode::Dconst1 => 0x0f,
        Opcode::Bipush(_) => 0x10,
        Opcode::Sipush(_) => 0x11,
        Opcode::Ldc(_) => 0x12,
        Opcode::LdcW(_) => 0x13,
        Opcode::Ldc2W(_) => 0x14,
        Opcode::Iload(_) => 0x15,
        Opcode::Lload(_) => 0x16,
        Opcode::Fload(_) => 0x17,
        Opcode::Dload(_) => 0x18,
        Opcode::Aload(_) => 0x19,
        Opcode::Iaload => 0x2e,
        Opcode::Laload => 0x2f,
        Opcode::Faload => 0x30,
        Opcode::Daload => 0x31,
        Opcode::Aaload => 0x32,
        Opcode::Baload => 0x33,
        Opcode::Caload => 0x34,
        Opcode::Saload => 0x35,
        Opcode::Istore(_) => 0x36,
        Opcode::Lstore(_) => 0x37,
        Opcode::Fstore(_) => 0x38,
        Opcode::Dstore(_) => 0x39,
        Opcode::Astore(_) => 0x3a,
        Opcode::Iastore => 0x4f,
        Opcode::Lastore => 0x50,
        Opcode::Fastore => 0x51,
        Opcode::Dastore => 0x52,
        Opcode::Aastore => 0x53,
        Opcode::Bastore => 0x54,
        Opcode::Castore => 0x55,
        Opcode::Sastore => 0x56,
        Opcode::Pop => 0x57,
        Opcode::Pop2 => 0x58,
        Opcode::Dup => 0x59,
        Opcode::DupX1 => 0x5a,
        Opcode::DupX2 => 0x5b,
        Opcode::Dup2 => 0x5c,
        Opcode::Dup2X1 => 0x5d,
        Opcode::Dup2X2 => 0x5e,
        Opcode::Swap => 0x5f,
        Opcode::Iadd => 0x60,
        Opcode::Ladd => 0x61,
        Opcode::Fadd => 0x62,
        Opcode::Dadd => 0x63,
        Opcode::Isub => 0x64,
        Opcode::Lsub => 0x65,
        Opcode::Fsub => 0x66,
        Opcode::Dsub => 0x67,
        Opcode::Imul => 0x68,
        Opcode::Lmul => 0x69,
        Opcode::Fmul => 0x6a,
        Opcode::Dmul => 0x6b,
        Opcode::Idiv => 0x6c,
        Opcode::Ldiv => 0x6d,
        Opcode::Fdiv => 0x6e,
        Opcode::Ddiv => 0x6f,
        Opcode::Irem => 0x70,
        Opcode::Lrem => 0x71,
        Opcode::Frem => 0x72,
        Opcode::Drem => 0x73,
        Opcode::Ineg => 0x74,
        Opcode::Lneg => 0x75,
        Opcode::Fneg => 0x76,
        Opcode::Dneg => 0x77,
        Opcode::Ishl => 0x78,
        Opcode::Lshl => 0x79,
        Opcode::Ishr => 0x7a,
        Opcode::Lshr => 0x7b,
        Opcode::Iushr => 0x7c,
        Opcode::Lushr => 0x7d,
        Opcode::Iand => 0x7e,
        Opcode::Land => 0x7f,
        Opcode::Ior => 0x80,
        Opcode::Lor => 0x81,
        Opcode::Ixor => 0x82,
        Opcode::Lxor => 0x83,
        Opcode::Iinc(_, _) => 0x84,
        Opcode::I2l => 0x85,
        Opcode::I2f => 0x86,
        Opcode::I2d => 0x87,
        Opcode::L2i => 0x88,
        Opcode::L2f => 0x89,
        Opcode::L2d => 0x8a,
        Opcode::F2i => 0x8b,
        Opcode::F2l => 0x8c,
        Opcode::F2d => 0x8d,
        Opcode::D2i => 0x8e,
        Opcode::D2l => 0x8f,
        Opcode::D2f => 0x90,
        Opcode::I2b => 0x91,
        Opcode::I2c => 0x92,
        Opcode::I2s => 0x93,
        Opcode::Lcmp => 0x94,
        Opcode::Fcmpl => 0x95,
        Opcode::Fcmpg => 0x96,
        Opcode::Dcmpl => 0x97,
        Opcode::Dcmpg => 0x98,
        Opcode::Ifeq(_) => 0x99,
        Opcode::Ifne(_) => 0x9a,
        Opcode::Iflt(_) => 0x9b,
        Opcode::Ifge(_) => 0x9c,
        Opcode::Ifgt(_) => 0x9d,
        Opcode::Ifle(_) => 0x9e,
        Opcode::IfIcmpeq(_) => 0x9f,
        Opcode::IfIcmpne(_) => 0xa0,
        Opcode::IfIcmplt(_) => 0xa1,
        Opcode::IfIcmpge(_) => 0xa2,
        Opcode::IfIcmpgt(_) => 0xa3,
        Opcode::IfIcmple(_) => 0xa4,
        Opcode::IfAcmpeq(_) => 0xa5,
        Opcode::IfAcmpne(_) => 0xa6,
        Opcode::Goto(_) => 0xa7,
        Opcode::Jsr(_) => 0xa8,
        Opcode::Ret(_) => 0xa9,
        Opcode::Tableswitch(_) => 0xaa,
        Opcode::Lookupswitch(_) => 0xab,
        Opcode::Ireturn => 0xac,
        Opcode::Lreturn => 0xad,
        Opcode::Freturn => 0xae,
        Opcode::Dreturn => 0xaf,
        Opcode::Areturn => 0xb0,
        Opcode::Return => 0xb1,
        Opcode::Getstatic(_) => 0xb2,
        Opcode::Putstatic(_) => 0xb3,
        Opcode::Getfield(_) => 0xb4,
        Opcode::Putfield(_) => 0xb5,
        Opcode::Invokevirtual(_) => 0xb6,
        Opcode::Invokespecial(_) => 0xb7,
        Opcode::Invokestatic(_) => 0xb8,
        Opcode::Invokeinterface(_, _) => 0xb9,
        Opcode::Invokedynamic(_) => 0xba,
        Opcode::New(_) => 0xbb,
        Opcode::Newarray(_) => 0xbc,
        Opcode::Anewarray(_) => 0xbd,
        Opcode::Arraylength => 0xbe,
        Opcode::Athrow => 0xbf,
        Opcode::Checkcast(_) => 0xc0,
        Opcode::Instanceof(_) => 0xc1,
        Opcode::Monitorenter => 0xc2,
        Opcode::Monitorexit => 0xc3,
        Opcode::Multianewarray(_, _) => 0xc5,
        Opcode::Ifnull(_) => 0xc6,
        Opcode::Ifnonnull(_) => 0xc7,
        Opcode::Breakpoint => 0xca,
        Opcode::Impdep1 => 0xfe,
        Opcode::Impdep2 => 0xff,
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n == 0 {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut class_count: u64 = 0;
    let mut pos: usize = 0;

    while pos < n {
        if pos + 4 > n {
            return REJECTED;
        }
        let cls_len = u32::from_le_bytes([
            data[pos],
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
        ]) as usize;
        pos += 4;
        if cls_len == 0 || cls_len > n - pos {
            return REJECTED;
        }
        let raw = &data[pos..pos + cls_len];
        pos += cls_len;

        let cf = match cafebabe::parse_class(raw) {
            Ok(c) => c,
            Err(_) => return REJECTED,
        };

        // Header: major, minor, access_flags, this_class, super_class, interfaces
        h = mix(
            h,
            ((cf.major_version as u64) << 32)
                | ((cf.minor_version as u64) << 16)
                | (cf.access_flags.bits() as u64),
        );
        h = fold_bytes(h, cf.this_class.as_bytes());

        match &cf.super_class {
            Some(s) => {
                h = mix(h, 1);
                h = fold_bytes(h, s.as_bytes());
            }
            None => {
                h = mix(h, 0);
            }
        }

        h = mix(h, cf.interfaces.len() as u64);
        for iface in &cf.interfaces {
            h = fold_bytes(h, iface.as_bytes());
        }

        // Fields
        h = mix(h, cf.fields.len() as u64);
        for f in &cf.fields {
            h = mix(h, f.access_flags.bits() as u64);
            h = fold_bytes(h, f.name.as_bytes());
            h = fold_field_desc(h, &f.descriptor);
            h = mix(h, f.attributes.len() as u64);
            for attr in &f.attributes {
                match &attr.data {
                    AttributeData::ConstantValue(lit) => {
                        h = mix(h, 1);
                        match lit {
                            LiteralConstant::Integer(v) => h = mix(h, (*v as u32) as u64),
                            LiteralConstant::Float(v) => h = mix(h, v.to_bits() as u64),
                            LiteralConstant::Long(v) => h = mix(h, *v as u64),
                            LiteralConstant::Double(v) => h = mix(h, v.to_bits()),
                            LiteralConstant::String(s) => h = fold_bytes(h, s.as_bytes()),
                            LiteralConstant::StringBytes(b) => h = fold_bytes(h, b),
                        }
                    }
                    AttributeData::Signature(sig) => {
                        h = mix(h, 2);
                        h = fold_bytes(h, sig.as_bytes());
                    }
                    AttributeData::RuntimeVisibleAnnotations(anns) => {
                        h = mix(h, 3);
                        h = mix(h, anns.len() as u64);
                        for ann in anns {
                            h = mix(h, ann.elements.len() as u64);
                        }
                    }
                    _ => {}
                }
            }
        }

        // Methods + Code + Bytecode + LineNumberTable + StackMapTable
        h = mix(h, cf.methods.len() as u64);
        for m in &cf.methods {
            h = mix(h, m.access_flags.bits() as u64);
            h = fold_bytes(h, m.name.as_bytes());
            h = fold_method_desc(h, &m.descriptor);
            for attr in &m.attributes {
                if let AttributeData::Code(c) = &attr.data {
                    h = mix(h, 0xc0de);
                    h = mix(
                        h,
                        ((c.max_stack as u64) << 16) | (c.max_locals as u64),
                    );
                    h = mix(h, c.code.len() as u64);
                    h = mix(h, c.exception_table.len() as u64);
                    for ex in &c.exception_table {
                        h = mix(
                            h,
                            ((ex.start_pc as u64) << 32)
                                | ((ex.end_pc as u64) << 16)
                                | (ex.handler_pc as u64),
                        );
                        match &ex.catch_type {
                            Some(ct) => {
                                h = mix(h, 1);
                                h = fold_bytes(h, ct.as_bytes());
                            }
                            None => {
                                h = mix(h, 0);
                            }
                        }
                    }
                    let Some(bc) = &c.bytecode else {
                        return REJECTED;
                    };
                    h = mix(h, bc.opcodes.len() as u64);
                    for (offset, op) in &bc.opcodes {
                        let tag = opcode_canonical_tag(op) as u64;
                        h = mix(h, ((*offset as u64) << 8) | tag);
                    }
                    for sub in &c.attributes {
                        match &sub.data {
                            AttributeData::LineNumberTable(lnt) => {
                                h = mix(h, 0x1100 | (lnt.len() as u64));
                                for ln in lnt {
                                    h = mix(
                                        h,
                                        ((ln.start_pc as u64) << 16) | (ln.line_number as u64),
                                    );
                                }
                            }
                            AttributeData::StackMapTable(frames) => {
                                h = mix(h, 0x2200 | (frames.len() as u64));
                                for fr in frames {
                                    match fr {
                                        StackMapEntry::Same { offset_delta } => {
                                            h = mix(h, (1u64 << 16) | (*offset_delta as u64));
                                        }
                                        StackMapEntry::SameLocals1StackItem {
                                            offset_delta,
                                            ..
                                        } => {
                                            h = mix(h, (2u64 << 16) | (*offset_delta as u64));
                                        }
                                        StackMapEntry::Chop { offset_delta, .. } => {
                                            h = mix(h, (3u64 << 16) | (*offset_delta as u64));
                                        }
                                        StackMapEntry::Append { offset_delta, .. } => {
                                            h = mix(h, (4u64 << 16) | (*offset_delta as u64));
                                        }
                                        StackMapEntry::FullFrame { offset_delta, .. } => {
                                            h = mix(h, (5u64 << 16) | (*offset_delta as u64));
                                        }
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                }
            }
        }

        // Class attributes: BootstrapMethods, InnerClasses, SourceFile
        h = mix(h, cf.attributes.len() as u64);
        for attr in &cf.attributes {
            match &attr.data {
                AttributeData::BootstrapMethods(bsms) => {
                    h = mix(h, 0xb500 | (bsms.len() as u64));
                    for bsm in bsms {
                        h = mix(
                            h,
                            ((ref_kind_u8(bsm.method.kind) as u64) << 16)
                                | (bsm.arguments.len() as u64),
                        );
                    }
                }
                AttributeData::InnerClasses(ics) => {
                    h = mix(h, 0x1c00 | (ics.len() as u64));
                    for ic in ics {
                        h = mix(h, ic.access_flags.bits() as u64);
                        h = fold_bytes(h, ic.inner_class_info.as_bytes());
                    }
                }
                AttributeData::SourceFile(sf) => {
                    h = mix(h, 0x5f00);
                    h = fold_bytes(h, sf.as_bytes());
                }
                _ => {}
            }
        }

        class_count += 1;
    }

    mix(h, class_count)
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
