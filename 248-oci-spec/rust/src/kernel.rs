use std::collections::HashMap;

use oci_spec::image::{
    Arch, Descriptor, ImageConfiguration, ImageIndex, ImageManifest, Os, Platform,
};
use oci_spec::runtime::{
    Capabilities, Capability, LinuxNamespaceType, PosixRlimitType, Spec,
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

const TAG_BUNDLE: u64 = 0x01;
const TAG_INDEX: u64 = 0x10;
const TAG_MANIFEST: u64 = 0x11;
const TAG_DESCRIPTOR: u64 = 0x12;
const TAG_PLATFORM: u64 = 0x13;
const TAG_IMAGE_CONFIG: u64 = 0x14;
const TAG_CTR_CONFIG: u64 = 0x15;
const TAG_ROOTFS: u64 = 0x16;
const TAG_HISTORY: u64 = 0x17;
const TAG_RUNTIME: u64 = 0x20;
const TAG_ROOT: u64 = 0x21;
const TAG_PROCESS: u64 = 0x22;
const TAG_USER: u64 = 0x23;
const TAG_CAPS: u64 = 0x24;
const TAG_CAPSET: u64 = 0x25;
const TAG_RLIMIT: u64 = 0x26;
const TAG_MOUNT: u64 = 0x27;
const TAG_LINUX: u64 = 0x28;
const TAG_NAMESPACE: u64 = 0x29;
const TAG_RESOURCES: u64 = 0x2A;
const TAG_MEMORY: u64 = 0x2B;
const TAG_CPU: u64 = 0x2C;
const TAG_PIDS: u64 = 0x2D;
const TAG_KV: u64 = 0x30;
const TAG_MAP: u64 = 0x31;
const TAG_SET_ITEM: u64 = 0x32;
const TAG_SET: u64 = 0x33;
const TAG_STR_VEC: u64 = 0x34;
const TAG_U32_VEC: u64 = 0x35;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn hash_str(s: &str) -> u64 {
    let b = s.as_bytes();
    let mut h = FNV_OFFSET;
    for &byte in b {
        h = (h ^ (byte as u64)).wrapping_mul(FNV_PRIME);
    }
    mix(h, b.len() as u64)
}

#[inline(always)]
fn fold_opt_u64(h: u64, opt: Option<u64>) -> u64 {
    match opt {
        Some(v) => mix(mix(h, 1), v),
        None => mix(h, 0),
    }
}

#[inline(always)]
fn fold_opt_i64(h: u64, opt: Option<i64>) -> u64 {
    match opt {
        Some(v) => mix(mix(h, 1), v as u64),
        None => mix(h, 0),
    }
}

#[inline(always)]
fn fold_opt_bool(h: u64, opt: Option<bool>) -> u64 {
    match opt {
        Some(b) => mix(mix(h, 1), if b { 1 } else { 0 }),
        None => mix(h, 0),
    }
}

#[inline(always)]
fn fold_opt_str(h: u64, opt: Option<&str>) -> u64 {
    match opt {
        Some(s) => mix(mix(h, 1), hash_str(s)),
        None => mix(h, 0),
    }
}

#[inline(always)]
fn arch_as_str(a: &Arch) -> &str {
    match a {
        Arch::i386 => "386",
        Arch::Amd64 => "amd64",
        Arch::Amd64p32 => "amd64p32",
        Arch::ARM => "arm",
        Arch::ARMbe => "armbe",
        Arch::ARM64 => "arm64",
        Arch::ARM64be => "arm64be",
        Arch::LoongArch64 => "loong64",
        Arch::Mips => "mips",
        Arch::Mipsle => "mipsle",
        Arch::Mips64 => "mips64",
        Arch::Mips64le => "mips64le",
        Arch::Mips64p32 => "mips64p32",
        Arch::Mips64p32le => "mips64p32le",
        Arch::PowerPC => "ppc",
        Arch::PowerPC64 => "ppc64",
        Arch::PowerPC64le => "ppc64le",
        Arch::RISCV => "riscv",
        Arch::RISCV64 => "riscv64",
        Arch::s390 => "s390",
        Arch::s390x => "s390x",
        Arch::SPARC => "sparc",
        Arch::SPARC64 => "sparc64",
        Arch::Wasm => "wasm",
        Arch::Other(s) => s.as_str(),
    }
}

#[inline(always)]
fn os_as_str(o: &Os) -> &str {
    match o {
        Os::AIX => "aix",
        Os::Android => "android",
        Os::Darwin => "darwin",
        Os::DragonFlyBSD => "dragonfly",
        Os::FreeBSD => "freebsd",
        Os::Hurd => "hurd",
        Os::Illumos => "illumos",
        Os::iOS => "ios",
        Os::Js => "js",
        Os::Linux => "linux",
        Os::Nacl => "nacl",
        Os::NetBSD => "netbsd",
        Os::OpenBSD => "openbsd",
        Os::Plan9 => "plan9",
        Os::Solaris => "solaris",
        Os::Windows => "windows",
        Os::zOS => "zos",
        Os::Other(s) => s.as_str(),
    }
}

#[inline(always)]
fn cap_bit_index(c: Capability) -> u32 {
    match c {
        Capability::AuditControl => 0,
        Capability::AuditRead => 1,
        Capability::AuditWrite => 2,
        Capability::BlockSuspend => 3,
        Capability::Bpf => 4,
        Capability::CheckpointRestore => 5,
        Capability::Chown => 6,
        Capability::DacOverride => 7,
        Capability::DacReadSearch => 8,
        Capability::Fowner => 9,
        Capability::Fsetid => 10,
        Capability::IpcLock => 11,
        Capability::IpcOwner => 12,
        Capability::Kill => 13,
        Capability::Lease => 14,
        Capability::LinuxImmutable => 15,
        Capability::MacAdmin => 16,
        Capability::MacOverride => 17,
        Capability::Mknod => 18,
        Capability::NetAdmin => 19,
        Capability::NetBindService => 20,
        Capability::NetBroadcast => 21,
        Capability::NetRaw => 22,
        Capability::Perfmon => 23,
        Capability::Setgid => 24,
        Capability::Setfcap => 25,
        Capability::Setpcap => 26,
        Capability::Setuid => 27,
        Capability::SysAdmin => 28,
        Capability::SysBoot => 29,
        Capability::SysChroot => 30,
        Capability::SysModule => 31,
        Capability::SysNice => 32,
        Capability::SysPacct => 33,
        Capability::SysPtrace => 34,
        Capability::SysRawio => 35,
        Capability::SysResource => 36,
        Capability::SysTime => 37,
        Capability::SysTtyConfig => 38,
        Capability::Syslog => 39,
        Capability::WakeAlarm => 40,
    }
}

#[inline(always)]
fn rlimit_code(t: PosixRlimitType) -> u64 {
    match t {
        PosixRlimitType::RlimitCpu => 1,
        PosixRlimitType::RlimitFsize => 2,
        PosixRlimitType::RlimitData => 3,
        PosixRlimitType::RlimitStack => 4,
        PosixRlimitType::RlimitCore => 5,
        PosixRlimitType::RlimitRss => 6,
        PosixRlimitType::RlimitNproc => 7,
        PosixRlimitType::RlimitNofile => 8,
        PosixRlimitType::RlimitMemlock => 9,
        PosixRlimitType::RlimitAs => 10,
        PosixRlimitType::RlimitLocks => 11,
        PosixRlimitType::RlimitSigpending => 12,
        PosixRlimitType::RlimitMsgqueue => 13,
        PosixRlimitType::RlimitNice => 14,
        PosixRlimitType::RlimitRtprio => 15,
        PosixRlimitType::RlimitRttime => 16,
    }
}

#[inline(always)]
fn ns_code(t: LinuxNamespaceType) -> u64 {
    match t {
        LinuxNamespaceType::Pid => 1,
        LinuxNamespaceType::Network => 2,
        LinuxNamespaceType::Mount => 3,
        LinuxNamespaceType::Ipc => 4,
        LinuxNamespaceType::Uts => 5,
        LinuxNamespaceType::User => 6,
        LinuxNamespaceType::Cgroup => 7,
        LinuxNamespaceType::Time => 8,
    }
}

fn hash_str_vec(xs: &[String]) -> u64 {
    let mut acc = FNV_OFFSET;
    for s in xs {
        acc = mix(acc, hash_str(s));
    }
    mix(mix(mix(FNV_OFFSET, TAG_STR_VEC), xs.len() as u64), acc)
}

fn hash_u32_vec(xs: &[u32]) -> u64 {
    let mut acc = FNV_OFFSET;
    for &x in xs {
        acc = mix(acc, x as u64);
    }
    mix(mix(mix(FNV_OFFSET, TAG_U32_VEC), xs.len() as u64), acc)
}

fn hash_comm_map(m: &HashMap<String, String>) -> u64 {
    let mut cnt: u64 = 0;
    let mut xor_acc: u64 = 0;
    let mut sum_acc: u64 = 0;
    for (k, v) in m {
        let eh = mix(mix(mix(FNV_OFFSET, TAG_KV), hash_str(k)), hash_str(v));
        xor_acc ^= eh;
        sum_acc = sum_acc.wrapping_add(eh);
        cnt += 1;
    }
    mix(mix(mix(mix(FNV_OFFSET, TAG_MAP), cnt), xor_acc), sum_acc)
}

fn hash_str_set(xs: &[String]) -> u64 {
    let mut cnt: u64 = 0;
    let mut xor_acc: u64 = 0;
    let mut sum_acc: u64 = 0;
    for s in xs {
        let eh = mix(mix(FNV_OFFSET, TAG_SET_ITEM), hash_str(s));
        xor_acc ^= eh;
        sum_acc = sum_acc.wrapping_add(eh);
        cnt += 1;
    }
    mix(mix(mix(mix(FNV_OFFSET, TAG_SET), cnt), xor_acc), sum_acc)
}

fn hash_cap_set(caps: &Capabilities) -> u64 {
    let mut mask: u64 = 0;
    for &c in caps {
        mask |= 1u64 << cap_bit_index(c);
    }
    mix(mix(FNV_OFFSET, TAG_CAPSET), mask)
}

fn fold_platform(pl: &Platform) -> u64 {
    let mut h = mix(FNV_OFFSET, TAG_PLATFORM);
    h = mix(h, hash_str(arch_as_str(pl.architecture())));
    h = mix(h, hash_str(os_as_str(pl.os())));
    h = fold_opt_str(h, pl.os_version().as_deref());
    h = fold_opt_u64(h, pl.os_features().as_deref().map(hash_str_vec));
    h = fold_opt_str(h, pl.variant().as_deref());
    h = fold_opt_u64(h, pl.features().as_deref().map(hash_str_vec));
    h
}

fn fold_descriptor(d: &Descriptor) -> u64 {
    let mut h = mix(FNV_OFFSET, TAG_DESCRIPTOR);
    h = mix(h, hash_str(d.media_type().as_ref()));
    h = mix(h, hash_str(d.digest().as_ref()));
    h = mix(h, d.size());
    h = fold_opt_u64(h, d.urls().as_deref().map(hash_str_vec));
    h = fold_opt_u64(h, d.annotations().as_ref().map(hash_comm_map));
    h = fold_opt_u64(h, d.platform().as_ref().map(fold_platform));
    h = fold_opt_str(h, d.artifact_type().as_ref().map(|m| m.as_ref()));
    h = fold_opt_str(h, d.data().as_deref());
    h
}

fn fold_image_index(idx: &ImageIndex) -> u64 {
    let mut h = mix(FNV_OFFSET, TAG_INDEX);
    h = mix(h, idx.schema_version() as u64);
    h = fold_opt_str(h, idx.media_type().as_ref().map(|m| m.as_ref()));
    h = fold_opt_str(h, idx.artifact_type().as_ref().map(|m| m.as_ref()));
    let mut macc = FNV_OFFSET;
    for m in idx.manifests() {
        macc = mix(macc, fold_descriptor(m));
    }
    h = mix(mix(h, idx.manifests().len() as u64), macc);
    h = fold_opt_u64(h, idx.subject().as_ref().map(fold_descriptor));
    h = fold_opt_u64(h, idx.annotations().as_ref().map(hash_comm_map));
    h
}

fn fold_image_manifest(man: &ImageManifest) -> u64 {
    let mut h = mix(FNV_OFFSET, TAG_MANIFEST);
    h = mix(h, man.schema_version() as u64);
    h = fold_opt_str(h, man.media_type().as_ref().map(|m| m.as_ref()));
    h = fold_opt_str(h, man.artifact_type().as_ref().map(|m| m.as_ref()));
    h = mix(h, fold_descriptor(man.config()));
    let mut lacc = FNV_OFFSET;
    for ly in man.layers() {
        lacc = mix(lacc, fold_descriptor(ly));
    }
    h = mix(mix(h, man.layers().len() as u64), lacc);
    h = fold_opt_u64(h, man.subject().as_ref().map(fold_descriptor));
    h = fold_opt_u64(h, man.annotations().as_ref().map(hash_comm_map));
    h
}

fn fold_image_configuration(cfg: &ImageConfiguration) -> u64 {
    let mut h = mix(FNV_OFFSET, TAG_IMAGE_CONFIG);
    h = fold_opt_str(h, cfg.created().as_deref());
    h = fold_opt_str(h, cfg.author().as_deref());
    h = mix(h, hash_str(arch_as_str(cfg.architecture())));
    h = mix(h, hash_str(os_as_str(cfg.os())));
    h = fold_opt_str(h, cfg.os_version().as_deref());
    h = fold_opt_u64(h, cfg.os_features().as_deref().map(hash_str_vec));
    h = fold_opt_str(h, cfg.variant().as_deref());
    h = match cfg.config() {
        Some(cc) => {
            let mut ch = mix(FNV_OFFSET, TAG_CTR_CONFIG);
            ch = fold_opt_str(ch, cc.user().as_deref());
            ch = fold_opt_u64(ch, cc.exposed_ports().as_deref().map(hash_str_set));
            ch = fold_opt_u64(ch, cc.env().as_deref().map(hash_str_vec));
            ch = fold_opt_u64(ch, cc.entrypoint().as_deref().map(hash_str_vec));
            ch = fold_opt_u64(ch, cc.cmd().as_deref().map(hash_str_vec));
            ch = fold_opt_u64(ch, cc.volumes().as_deref().map(hash_str_set));
            ch = fold_opt_str(ch, cc.working_dir().as_deref());
            ch = fold_opt_u64(ch, cc.labels().as_ref().map(hash_comm_map));
            ch = fold_opt_str(ch, cc.stop_signal().as_deref());
            mix(mix(h, 1), ch)
        }
        None => mix(h, 0),
    };
    let rfh = mix(
        mix(mix(FNV_OFFSET, TAG_ROOTFS), hash_str(cfg.rootfs().typ())),
        hash_str_vec(cfg.rootfs().diff_ids()),
    );
    h = mix(h, rfh);
    h = match cfg.history() {
        Some(hs) => {
            let mut hacc = FNV_OFFSET;
            for he in hs {
                let mut hh = mix(FNV_OFFSET, TAG_HISTORY);
                hh = fold_opt_str(hh, he.created().as_deref());
                hh = fold_opt_str(hh, he.author().as_deref());
                hh = fold_opt_str(hh, he.created_by().as_deref());
                hh = fold_opt_str(hh, he.comment().as_deref());
                hh = fold_opt_bool(hh, he.empty_layer());
                hacc = mix(hacc, hh);
            }
            mix(mix(h, 1), mix(mix(FNV_OFFSET, hs.len() as u64), hacc))
        }
        None => mix(h, 0),
    };
    h
}

fn fold_runtime_spec(spec: &Spec) -> u64 {
    let mut h = mix(FNV_OFFSET, TAG_RUNTIME);
    h = mix(h, hash_str(spec.version()));
    h = fold_opt_str(h, spec.hostname().as_deref());
    h = fold_opt_str(h, spec.domainname().as_deref());
    h = match spec.root() {
        Some(rt) => {
            let p = rt.path().to_str().unwrap_or("");
            let rh = fold_opt_bool(mix(mix(FNV_OFFSET, TAG_ROOT), hash_str(p)), rt.readonly());
            mix(mix(h, 1), rh)
        }
        None => mix(h, 0),
    };
    h = match spec.process() {
        Some(pr) => {
            let mut uh = mix(FNV_OFFSET, TAG_USER);
            uh = mix(uh, pr.user().uid() as u64);
            uh = mix(uh, pr.user().gid() as u64);
            uh = fold_opt_u64(uh, pr.user().umask().map(|u| u as u64));
            uh = fold_opt_u64(uh, pr.user().additional_gids().as_deref().map(hash_u32_vec));
            uh = fold_opt_str(uh, pr.user().username().as_deref());

            let mut ph = mix(FNV_OFFSET, TAG_PROCESS);
            ph = fold_opt_bool(ph, pr.terminal());
            ph = mix(ph, uh);
            ph = fold_opt_u64(ph, pr.args().as_deref().map(hash_str_vec));
            ph = fold_opt_u64(ph, pr.env().as_deref().map(hash_str_vec));
            ph = mix(ph, hash_str(pr.cwd().to_str().unwrap_or("")));
            ph = match pr.capabilities() {
                Some(cs) => {
                    let mut ch = mix(FNV_OFFSET, TAG_CAPS);
                    ch = fold_opt_u64(ch, cs.bounding().as_ref().map(hash_cap_set));
                    ch = fold_opt_u64(ch, cs.effective().as_ref().map(hash_cap_set));
                    ch = fold_opt_u64(ch, cs.inheritable().as_ref().map(hash_cap_set));
                    ch = fold_opt_u64(ch, cs.permitted().as_ref().map(hash_cap_set));
                    ch = fold_opt_u64(ch, cs.ambient().as_ref().map(hash_cap_set));
                    mix(mix(ph, 1), ch)
                }
                None => mix(ph, 0),
            };
            ph = match pr.rlimits() {
                Some(rls) => {
                    let mut racc = FNV_OFFSET;
                    for rl in rls {
                        let rh = mix(
                            mix(mix(mix(FNV_OFFSET, TAG_RLIMIT), rlimit_code(rl.typ())), rl.hard()),
                            rl.soft(),
                        );
                        racc = mix(racc, rh);
                    }
                    mix(mix(ph, 1), mix(mix(FNV_OFFSET, rls.len() as u64), racc))
                }
                None => mix(ph, 0),
            };
            ph = fold_opt_bool(ph, pr.no_new_privileges());
            ph = fold_opt_i64(ph, pr.oom_score_adj().map(|v| v as i64));
            ph = fold_opt_str(ph, pr.apparmor_profile().as_deref());
            ph = fold_opt_str(ph, pr.selinux_label().as_deref());
            mix(mix(h, 1), ph)
        }
        None => mix(h, 0),
    };
    h = match spec.mounts() {
        Some(ms) => {
            let mut macc = FNV_OFFSET;
            for m in ms {
                let mut mh = mix(FNV_OFFSET, TAG_MOUNT);
                mh = mix(mh, hash_str(m.destination().to_str().unwrap_or("")));
                mh = fold_opt_str(mh, m.typ().as_deref());
                mh = fold_opt_str(mh, m.source().as_ref().and_then(|p| p.to_str()));
                mh = fold_opt_u64(mh, m.options().as_deref().map(hash_str_vec));
                macc = mix(macc, mh);
            }
            mix(mix(h, 1), mix(mix(FNV_OFFSET, ms.len() as u64), macc))
        }
        None => mix(h, 0),
    };
    h = match spec.linux() {
        Some(lx) => {
            let mut lh = mix(FNV_OFFSET, TAG_LINUX);
            lh = match lx.namespaces() {
                Some(nss) => {
                    let mut nacc = FNV_OFFSET;
                    for ns in nss {
                        let nh = fold_opt_str(
                            mix(mix(FNV_OFFSET, TAG_NAMESPACE), ns_code(ns.typ())),
                            ns.path().as_ref().and_then(|p| p.to_str()),
                        );
                        nacc = mix(nacc, nh);
                    }
                    mix(mix(lh, 1), mix(mix(FNV_OFFSET, nss.len() as u64), nacc))
                }
                None => mix(lh, 0),
            };
            lh = fold_opt_str(lh, lx.cgroups_path().as_ref().and_then(|p| p.to_str()));
            lh = match lx.resources() {
                Some(res) => {
                    let mut rh = mix(FNV_OFFSET, TAG_RESOURCES);
                    rh = match res.memory() {
                        Some(mem) => {
                            let mut mh = mix(FNV_OFFSET, TAG_MEMORY);
                            mh = fold_opt_i64(mh, mem.limit());
                            mh = fold_opt_i64(mh, mem.reservation());
                            mh = fold_opt_i64(mh, mem.swap());
                            mh = fold_opt_u64(mh, mem.swappiness());
                            mh = fold_opt_bool(mh, mem.disable_oom_killer());
                            mix(mix(rh, 1), mh)
                        }
                        None => mix(rh, 0),
                    };
                    rh = match res.cpu() {
                        Some(cpu) => {
                            let mut ch = mix(FNV_OFFSET, TAG_CPU);
                            ch = fold_opt_u64(ch, cpu.shares());
                            ch = fold_opt_i64(ch, cpu.quota());
                            ch = fold_opt_u64(ch, cpu.period());
                            ch = fold_opt_str(ch, cpu.cpus().as_deref());
                            ch = fold_opt_str(ch, cpu.mems().as_deref());
                            mix(mix(rh, 1), ch)
                        }
                        None => mix(rh, 0),
                    };
                    rh = match res.pids() {
                        Some(pd) => {
                            mix(mix(rh, 1), mix(mix(FNV_OFFSET, TAG_PIDS), pd.limit() as u64))
                        }
                        None => mix(rh, 0),
                    };
                    mix(mix(lh, 1), rh)
                }
                None => mix(lh, 0),
            };
            lh = fold_opt_u64(lh, lx.masked_paths().as_deref().map(hash_str_vec));
            lh = fold_opt_u64(lh, lx.readonly_paths().as_deref().map(hash_str_vec));
            lh = fold_opt_str(lh, lx.rootfs_propagation().as_deref());
            lh = fold_opt_u64(lh, lx.sysctl().as_ref().map(hash_comm_map));
            mix(mix(h, 1), lh)
        }
        None => mix(h, 0),
    };
    h = fold_opt_u64(h, spec.annotations().as_ref().map(hash_comm_map));
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }
    let mut p = 0usize;
    let mut h = mix(FNV_OFFSET, TAG_BUNDLE);
    let mut count: u64 = 0;

    while p < data.len() {
        if p + 5 > data.len() {
            return REJECTED;
        }
        let kind = data[p];
        let rlen = u32::from_le_bytes([data[p + 1], data[p + 2], data[p + 3], data[p + 4]]) as usize;
        let start = p + 5;
        let end = start.saturating_add(rlen);
        if rlen == 0 || end > data.len() {
            return REJECTED;
        }
        let payload = &data[start..end];
        let doc_h = match kind {
            1 => match serde_json::from_slice::<ImageIndex>(payload) {
                Ok(v) => fold_image_index(&v),
                Err(_) => return REJECTED,
            },
            2 => match serde_json::from_slice::<ImageManifest>(payload) {
                Ok(v) => fold_image_manifest(&v),
                Err(_) => return REJECTED,
            },
            3 => match serde_json::from_slice::<ImageConfiguration>(payload) {
                Ok(v) => fold_image_configuration(&v),
                Err(_) => return REJECTED,
            },
            4 => match serde_json::from_slice::<Spec>(payload) {
                Ok(v) => fold_runtime_spec(&v),
                Err(_) => return REJECTED,
            },
            _ => return REJECTED,
        };
        h = mix(mix(h, kind as u64), doc_h);
        count += 1;
        p = end;
    }

    h = mix(h, count);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let s = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s ^ i);
    }
    h
}
