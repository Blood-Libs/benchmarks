use std::convert::TryFrom;

use smbioslib::{
    BusNumber, CacheMemorySize, ChassisHeight, CoreCount, CoreCount2, CoresEnabled, CoresEnabled2,
    DefinedStruct, DeviceFunctionNumber, MaximumMemoryCapacity, MemorySize, MemorySizeExtended,
    MemorySpeed, PowerCords, ProcessorExternalClock, ProcessorSpeed, RomSize, SMBiosData,
    SMBiosEntryPoint64, SMBiosString, SMBiosVersion, SegmentGroupNumber, SystemUuidData,
    ThreadCount, ThreadCount2,
};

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
fn fold_str_bytes(h: u64, b: &[u8]) -> u64 {
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline(always)]
fn fold_smbios_str(h: u64, s: SMBiosString) -> u64 {
    match s.as_ref() {
        Ok(val) => fold_str_bytes(h, val.as_bytes()),
        Err(_) => mix(h, 0xFFFF_FFFF),
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 8 || &data[0..4] != b"SMB1" {
        return REJECTED;
    }

    let machine_count = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    let mut pos: usize = 8;
    let mut h: u64 = FNV_OFFSET;
    h = mix(h, machine_count as u64);
    let mut total_structs: u64 = 0;

    for _ in 0..machine_count {
        if pos + 6 > n {
            return REJECTED;
        }
        let ep_len = u16::from_le_bytes([data[pos], data[pos + 1]]) as usize;
        let tbl_len =
            u32::from_le_bytes([data[pos + 2], data[pos + 3], data[pos + 4], data[pos + 5]])
                as usize;
        pos += 6;
        if pos + ep_len + tbl_len > n {
            return REJECTED;
        }
        let ep_bytes = &data[pos..pos + ep_len];
        pos += ep_len;
        let tbl_bytes = &data[pos..pos + tbl_len];
        pos += tbl_len;

        // 1. Validate 64-bit SMBIOS 3.x Entry Point (`_SM3_`, checksum + version)
        let ep = match SMBiosEntryPoint64::try_from(ep_bytes.to_vec()) {
            Ok(e) => e,
            Err(_) => return REJECTED,
        };
        let major = ep.major_version();
        let minor = ep.minor_version();
        let docrev = ep.docrev();
        h = mix(h, major as u64);
        h = mix(h, minor as u64);
        h = mix(h, docrev as u64);
        h = mix(h, ep.structure_table_maximum_size() as u64);
        h = mix(h, ep.structure_table_address());

        // 2. Parse SMBIOS Structure Table & dispatch typed structures
        let tbl = SMBiosData::from_vec_and_version(
            tbl_bytes.to_vec(),
            Some(SMBiosVersion::new(major, minor, docrev)),
        );
        let mut m_structs: u64 = 0;

        for raw in tbl.iter() {
            m_structs += 1;
            let stype = raw.header.struct_type();
            h = mix(h, stype as u64);
            h = mix(h, raw.header.length() as u64);
            h = mix(h, *raw.header.handle() as u64);

            match raw.defined_struct() {
                DefinedStruct::Information(b) => {
                    h = fold_smbios_str(h, b.vendor());
                    h = fold_smbios_str(h, b.version());
                    h = fold_smbios_str(h, b.release_date());
                    h = mix(h, b.starting_address_segment().unwrap_or(0) as u64);
                    let rom_kb: u64 = match b.rom_size() {
                        Some(RomSize::Kilobytes(kb)) => kb as u64,
                        Some(RomSize::SeeExtendedRomSize) => match b.extended_rom_size() {
                            Some(RomSize::Megabytes(mb)) => (mb as u64) * 1024,
                            Some(RomSize::Gigabytes(gb)) => (gb as u64) * 1024 * 1024,
                            _ => 0,
                        },
                        _ => 0,
                    };
                    h = mix(h, rom_kb);
                    h = mix(h, b.characteristics().map(|c| c.raw as u64).unwrap_or(0));
                    h = mix(
                        h,
                        b.characteristics_extension0()
                            .map(|c| c.raw as u64)
                            .unwrap_or(0),
                    );
                    h = mix(
                        h,
                        b.characteristics_extension1()
                            .map(|c| c.raw as u64)
                            .unwrap_or(0),
                    );
                    h = mix(h, b.system_bios_major_release().unwrap_or(0) as u64);
                    h = mix(h, b.system_bios_minor_release().unwrap_or(0) as u64);
                    h = mix(h, b.e_c_firmware_major_release().unwrap_or(0) as u64);
                    h = mix(h, b.e_c_firmware_minor_release().unwrap_or(0) as u64);
                }
                DefinedStruct::SystemInformation(s) => {
                    h = fold_smbios_str(h, s.manufacturer());
                    h = fold_smbios_str(h, s.product_name());
                    h = fold_smbios_str(h, s.version());
                    h = fold_smbios_str(h, s.serial_number());
                    h = fold_smbios_str(h, s.sku_number());
                    h = fold_smbios_str(h, s.family());
                    if let Some(SystemUuidData::Uuid(u)) = s.uuid() {
                        h = fold_bytes(h, &u.raw);
                        h = mix(h, u.time_low() as u64);
                        h = mix(h, u.time_mid() as u64);
                        h = mix(h, u.time_high_and_version() as u64);
                    }
                    h = mix(h, s.wakeup_type().map(|w| w.raw as u64).unwrap_or(0));
                }
                DefinedStruct::BaseBoardInformation(bb) => {
                    h = fold_smbios_str(h, bb.manufacturer());
                    h = fold_smbios_str(h, bb.product());
                    h = fold_smbios_str(h, bb.version());
                    h = fold_smbios_str(h, bb.serial_number());
                    h = fold_smbios_str(h, bb.asset_tag());
                    h = fold_smbios_str(h, bb.location_in_chassis());
                    h = mix(h, bb.feature_flags().map(|f| f.raw as u64).unwrap_or(0));
                    h = mix(h, bb.chassis_handle().map(|ch| *ch as u64).unwrap_or(0));
                    h = mix(h, bb.board_type().map(|bt| bt.raw as u64).unwrap_or(0));
                }
                DefinedStruct::SystemChassisInformation(ch) => {
                    h = fold_smbios_str(h, ch.manufacturer());
                    h = fold_smbios_str(h, ch.version());
                    h = fold_smbios_str(h, ch.serial_number());
                    h = fold_smbios_str(h, ch.asset_tag_number());
                    h = fold_smbios_str(h, ch.sku_number());
                    h = mix(h, ch.chassis_type().map(|t| t.raw as u64).unwrap_or(0));
                    h = mix(h, ch.bootup_state().map(|v| v.raw as u64).unwrap_or(0));
                    h = mix(
                        h,
                        ch.power_supply_state().map(|v| v.raw as u64).unwrap_or(0),
                    );
                    h = mix(h, ch.thermal_state().map(|v| v.raw as u64).unwrap_or(0));
                    h = mix(h, ch.security_status().map(|v| v.raw as u64).unwrap_or(0));
                    h = mix(h, ch.oem_defined().unwrap_or(0) as u64);
                    let ht: u64 = match ch.height() {
                        Some(ChassisHeight::U(u)) => u as u64,
                        Some(ChassisHeight::SpecifiedInRackHeight) => 0xFF,
                        _ => 0,
                    };
                    h = mix(h, ht);
                    let pc: u64 = match ch.number_of_power_cords() {
                        Some(PowerCords::Count(c)) => c as u64,
                        _ => 0,
                    };
                    h = mix(h, pc);
                }
                DefinedStruct::ProcessorInformation(cpu) => {
                    h = fold_smbios_str(h, cpu.socket_designation());
                    h = fold_smbios_str(h, cpu.processor_manufacturer());
                    h = fold_smbios_str(h, cpu.processor_version());
                    h = fold_smbios_str(h, cpu.serial_number());
                    h = fold_smbios_str(h, cpu.asset_tag());
                    h = fold_smbios_str(h, cpu.part_number());
                    h = mix(h, cpu.processor_type().map(|v| v.raw as u64).unwrap_or(0));
                    h = mix(
                        h,
                        cpu.processor_family().map(|v| v.raw as u64).unwrap_or(0),
                    );
                    if let Some(pid) = cpu.processor_id() {
                        h = fold_bytes(h, pid);
                    }
                    let ext_clk: u64 = match cpu.external_clock() {
                        Some(ProcessorExternalClock::MHz(m)) => m as u64,
                        _ => 0,
                    };
                    h = mix(h, ext_clk);
                    let max_sp: u64 = match cpu.max_speed() {
                        Some(ProcessorSpeed::MHz(m)) => m as u64,
                        _ => 0,
                    };
                    h = mix(h, max_sp);
                    let cur_sp: u64 = match cpu.current_speed() {
                        Some(ProcessorSpeed::MHz(m)) => m as u64,
                        _ => 0,
                    };
                    h = mix(h, cur_sp);
                    h = mix(h, cpu.status().map(|v| v.raw as u64).unwrap_or(0));
                    h = mix(
                        h,
                        cpu.processor_upgrade().map(|v| v.raw as u64).unwrap_or(0),
                    );
                    h = mix(h, cpu.l1cache_handle().map(|v| *v as u64).unwrap_or(0));
                    h = mix(h, cpu.l2cache_handle().map(|v| *v as u64).unwrap_or(0));
                    h = mix(h, cpu.l3cache_handle().map(|v| *v as u64).unwrap_or(0));
                    let cc: u64 = match cpu.core_count() {
                        Some(CoreCount::Count(c)) => c as u64,
                        Some(CoreCount::SeeCoreCount2) => match cpu.core_count_2() {
                            Some(CoreCount2::Count(c2)) => c2 as u64,
                            _ => 0,
                        },
                        _ => 0,
                    };
                    let ce: u64 = match cpu.cores_enabled() {
                        Some(CoresEnabled::Count(c)) => c as u64,
                        Some(CoresEnabled::SeeCoresEnabled2) => match cpu.cores_enabled_2() {
                            Some(CoresEnabled2::Count(c2)) => c2 as u64,
                            _ => 0,
                        },
                        _ => 0,
                    };
                    let tc: u64 = match cpu.thread_count() {
                        Some(ThreadCount::Count(t)) => t as u64,
                        Some(ThreadCount::SeeThreadCount2) => match cpu.thread_count_2() {
                            Some(ThreadCount2::Count(t2)) => t2 as u64,
                            _ => 0,
                        },
                        _ => 0,
                    };
                    h = mix(h, cc);
                    h = mix(h, ce);
                    h = mix(h, tc);
                    h = mix(
                        h,
                        cpu.processor_family_2().map(|v| v.raw as u64).unwrap_or(0),
                    );
                }
                DefinedStruct::CacheInformation(c) => {
                    h = fold_smbios_str(h, c.socket_designation());
                    h = mix(
                        h,
                        c.cache_configuration().map(|v| v.raw as u64).unwrap_or(0),
                    );
                    let max_kb: u64 = match c.maximum_cache_size() {
                        Some(CacheMemorySize::Kilobytes(kb)) => kb,
                        Some(CacheMemorySize::SeeCacheSize2) => match c.maximum_cache_size_2() {
                            Some(CacheMemorySize::Kilobytes(kb)) => kb,
                            _ => 0,
                        },
                        _ => 0,
                    };
                    let inst_kb: u64 = match c.installed_size() {
                        Some(CacheMemorySize::Kilobytes(kb)) => kb,
                        Some(CacheMemorySize::SeeCacheSize2) => match c.installed_cache_size_2() {
                            Some(CacheMemorySize::Kilobytes(kb)) => kb,
                            _ => 0,
                        },
                        _ => 0,
                    };
                    h = mix(h, max_kb);
                    h = mix(h, inst_kb);
                    h = mix(
                        h,
                        c.error_correction_type().map(|v| v.raw as u64).unwrap_or(0),
                    );
                    h = mix(h, c.system_cache_type().map(|v| v.raw as u64).unwrap_or(0));
                    h = mix(h, c.associativity().map(|v| v.raw as u64).unwrap_or(0));
                }
                DefinedStruct::SystemSlot(sl) => {
                    h = fold_smbios_str(h, sl.slot_designation());
                    h = mix(h, sl.system_slot_type().map(|v| v.raw as u64).unwrap_or(0));
                    h = mix(
                        h,
                        sl.slot_data_bus_width().map(|v| v.raw as u64).unwrap_or(0),
                    );
                    h = mix(h, sl.current_usage().map(|v| v.raw as u64).unwrap_or(0));
                    h = mix(h, sl.slot_length().map(|v| v.raw as u64).unwrap_or(0));
                    if let Some(sid) = sl.slot_id() {
                        h = fold_bytes(h, &sid.0);
                    }
                    let seg: u64 = match sl.segment_group_number() {
                        Some(SegmentGroupNumber::SingleSegment) => 0,
                        Some(SegmentGroupNumber::Number(n)) => n as u64,
                        _ => 0xFFFF,
                    };
                    let bus: u64 = match sl.bus_number() {
                        Some(BusNumber::Number(b)) => b as u64,
                        _ => 0xFF,
                    };
                    let df: u64 = match sl.device_function_number() {
                        Some(DeviceFunctionNumber::Number { device, function }) => {
                            ((device << 3) | function) as u64
                        }
                        _ => 0xFF,
                    };
                    h = mix(h, seg);
                    h = mix(h, bus);
                    h = mix(h, df);
                }
                DefinedStruct::OemStrings(oem) => {
                    h = mix(h, oem.count().unwrap_or(0) as u64);
                    for s in oem.oem_strings().iter() {
                        h = fold_str_bytes(h, s);
                    }
                }
                DefinedStruct::PhysicalMemoryArray(ma) => {
                    h = mix(h, ma.location().map(|v| v.raw as u64).unwrap_or(0));
                    h = mix(h, ma.usage().map(|v| v.raw as u64).unwrap_or(0));
                    h = mix(
                        h,
                        ma.memory_error_correction()
                            .map(|v| v.raw as u64)
                            .unwrap_or(0),
                    );
                    let cap_bytes: u64 = match ma.maximum_capacity() {
                        Some(MaximumMemoryCapacity::Kilobytes(kb)) => (kb as u64) * 1024,
                        Some(MaximumMemoryCapacity::SeeExtendedMaximumCapacity) => {
                            ma.extended_maximum_capacity().unwrap_or(0)
                        }
                        _ => 0,
                    };
                    h = mix(h, cap_bytes);
                    h = mix(h, ma.number_of_memory_devices().unwrap_or(0) as u64);
                }
                DefinedStruct::MemoryDevice(d) => {
                    h = fold_smbios_str(h, d.device_locator());
                    h = fold_smbios_str(h, d.bank_locator());
                    h = fold_smbios_str(h, d.manufacturer());
                    h = fold_smbios_str(h, d.serial_number());
                    h = fold_smbios_str(h, d.asset_tag());
                    h = fold_smbios_str(h, d.part_number());
                    h = mix(
                        h,
                        d.physical_memory_array_handle()
                            .map(|v| *v as u64)
                            .unwrap_or(0),
                    );
                    h = mix(h, d.total_width().unwrap_or(0) as u64);
                    h = mix(h, d.data_width().unwrap_or(0) as u64);
                    let sz_mb: u64 = match d.size() {
                        Some(MemorySize::NotInstalled) => 0,
                        Some(MemorySize::Megabytes(mb)) => mb as u64,
                        Some(MemorySize::Kilobytes(kb)) => (kb as u64) / 1024,
                        Some(MemorySize::SeeExtendedSize) => match d.extended_size() {
                            Some(MemorySizeExtended::Megabytes(mb)) => mb as u64,
                            _ => 0,
                        },
                        _ => 0xFFFF_FFFF,
                    };
                    h = mix(h, sz_mb);
                    h = mix(h, d.form_factor().map(|v| v.raw as u64).unwrap_or(0));
                    h = mix(h, d.memory_type().map(|v| v.raw as u64).unwrap_or(0));
                    let sp: u64 = match d.speed() {
                        Some(MemorySpeed::MTs(s)) => s as u64,
                        Some(MemorySpeed::SeeExtendedSpeed) => 0xFFFF,
                        _ => 0,
                    };
                    h = mix(h, sp);
                    h = mix(h, d.attributes().unwrap_or(0) as u64);
                    let csp: u64 = match d.configured_memory_speed() {
                        Some(MemorySpeed::MTs(s)) => s as u64,
                        Some(MemorySpeed::SeeExtendedSpeed) => 0xFFFF,
                        _ => 0,
                    };
                    h = mix(h, csp);
                    h = mix(h, d.minimum_voltage().unwrap_or(0) as u64);
                    h = mix(h, d.maximum_voltage().unwrap_or(0) as u64);
                    h = mix(h, d.configured_voltage().unwrap_or(0) as u64);
                }
                DefinedStruct::MemoryArrayMappedAddress(mm) => {
                    h = mix(h, mm.starting_address().unwrap_or(0) as u64);
                    h = mix(h, mm.ending_address().unwrap_or(0) as u64);
                    h = mix(
                        h,
                        mm.physical_memory_array_handle()
                            .map(|v| *v as u64)
                            .unwrap_or(0),
                    );
                    h = mix(h, mm.partition_width().unwrap_or(0) as u64);
                    h = mix(h, mm.extended_starting_address().unwrap_or(0));
                    h = mix(h, mm.extended_ending_address().unwrap_or(0));
                }
                DefinedStruct::SystemBootInformation(sb) => {
                    if let Some(bs) = sb.boot_status_data() {
                        h = fold_str_bytes(h, bs.raw);
                    } else {
                        h = mix(h, 0xFFFF_FFFF);
                    }
                }
                DefinedStruct::OnboardDevicesExtendedInformation(ob) => {
                    h = fold_smbios_str(h, ob.reference_designation());
                    h = mix(h, ob.device_type().map(|v| v.raw as u64).unwrap_or(0));
                    h = mix(h, ob.device_type_instance().unwrap_or(0) as u64);
                    let seg: u64 = match ob.segment_group_number() {
                        Some(SegmentGroupNumber::SingleSegment) => 0,
                        Some(SegmentGroupNumber::Number(n)) => n as u64,
                        _ => 0xFFFF,
                    };
                    let bus: u64 = match ob.bus_number() {
                        Some(BusNumber::Number(b)) => b as u64,
                        _ => 0xFF,
                    };
                    let df: u64 = match ob.device_function_number() {
                        Some(DeviceFunctionNumber::Number { device, function }) => {
                            ((device << 3) | function) as u64
                        }
                        _ => 0xFF,
                    };
                    h = mix(h, seg);
                    h = mix(h, bus);
                    h = mix(h, df);
                }
                DefinedStruct::TpmDevice(tpm) => {
                    if let Some(vid) = tpm.vendor_id() {
                        h = fold_bytes(h, vid.array);
                    }
                    h = mix(h, tpm.major_spec_version().unwrap_or(0) as u64);
                    h = mix(h, tpm.minor_spec_version().unwrap_or(0) as u64);
                    h = mix(h, tpm.firmware_version_1().unwrap_or(0) as u64);
                    h = mix(h, tpm.firmware_version_2().unwrap_or(0) as u64);
                    h = fold_smbios_str(h, tpm.description());
                    h = mix(h, tpm.characteristics().map(|c| c.raw).unwrap_or(0));
                    h = mix(h, tpm.oem_defined().unwrap_or(0) as u64);
                }
                DefinedStruct::EndOfTable(_) => {
                    h = mix(h, 0x7F);
                    break;
                }
                _ => {}
            }
        }
        h = mix(h, m_structs);
        total_structs += m_structs;
    }

    h = mix(h, total_structs);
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
