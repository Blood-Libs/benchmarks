use nginx_config::ast::{
    self, AccessLog, Address, Directive, ErrorLevel, ErrorPageResponse, GzipProxied, GzipStatic,
    HttpExt, IfCondition, Item, LocationPattern, MapPattern, ProxyCacheValid, ProxyHttpVersion,
    ProxyNextUpstreamFlag, RealIpFrom, Return, RewriteFlag, ServerName, Source, TryFilesLastOption,
    Value, WorkerProcesses,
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
fn fold_str(h: u64, s: &str) -> u64 {
    let b = s.as_bytes();
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline]
fn decode_value(v: &Value) -> String {
    let s = v.to_string();
    let b = s.as_bytes();
    if b.len() >= 2 && b[0] == b'"' && b[b.len() - 1] == b'"' {
        s[1..s.len() - 1].to_string()
    } else {
        s
    }
}

#[inline]
fn fold_directive_header(
    mut h: u64,
    depth: u64,
    name: &str,
    args: &[String],
    has_block: bool,
    total_dirs: &mut u64,
    total_blocks: &mut u64,
) -> u64 {
    *total_dirs += 1;
    if has_block {
        *total_blocks += 1;
    }
    h = mix(h, 0x44);
    h = mix(h, depth);
    h = fold_str(h, name);
    h = mix(h, args.len() as u64);
    for a in args {
        h = fold_str(h, a);
    }
    mix(h, if has_block { 1 } else { 0 })
}

fn push_bool(args: &mut Vec<String>, b: bool) {
    args.push(if b { "on".to_string() } else { "off".to_string() });
}

fn fold_directives(
    dirs: &[Directive],
    depth: u64,
    mut h: u64,
    total_dirs: &mut u64,
    total_blocks: &mut u64,
) -> u64 {
    let mut args: Vec<String> = Vec::with_capacity(8);
    for dir in dirs {
        args.clear();
        let name = dir.item.directive_name();
        match &dir.item {
            Item::Daemon(b)
            | Item::MasterProcess(b)
            | Item::ProxyPassRequestBody(b)
            | Item::ProxyPassRequestHeaders(b)
            | Item::ProxyInterceptErrors(b)
            | Item::ProxyBuffering(b)
            | Item::Gzip(b)
            | Item::Etag(b)
            | Item::RecursiveErrorPages(b)
            | Item::ChunkedTransferEncoding(b)
            | Item::RealIpRecursive(b) => {
                push_bool(&mut args, *b);
                h = fold_directive_header(h, depth, name, &args, false, total_dirs, total_blocks);
            }
            Item::WorkerProcesses(wp) => {
                match wp {
                    WorkerProcesses::Auto => args.push("auto".to_string()),
                    WorkerProcesses::Exact(n) => args.push(n.to_string()),
                }
                h = fold_directive_header(h, depth, name, &args, false, total_dirs, total_blocks);
            }
            Item::Http(blk) => {
                h = fold_directive_header(h, depth, name, &args, true, total_dirs, total_blocks);
                h = fold_directives(&blk.directives, depth + 1, h, total_dirs, total_blocks);
            }
            Item::Server(blk) => {
                h = fold_directive_header(h, depth, name, &args, true, total_dirs, total_blocks);
                h = fold_directives(&blk.directives, depth + 1, h, total_dirs, total_blocks);
            }
            Item::Location(loc) => {
                match &loc.pattern {
                    LocationPattern::Prefix(p) => args.push(p.clone()),
                    LocationPattern::Exact(p) => {
                        args.push("=".to_string());
                        args.push(p.clone());
                    }
                    LocationPattern::FinalPrefix(p) => {
                        args.push("^~".to_string());
                        args.push(p.clone());
                    }
                    LocationPattern::Regex(p) => {
                        args.push("~".to_string());
                        args.push(p.clone());
                    }
                    LocationPattern::RegexInsensitive(p) => {
                        args.push("~*".to_string());
                        args.push(p.clone());
                    }
                    LocationPattern::Named(p) => {
                        args.push(format!("@{p}"));
                    }
                }
                h = fold_directive_header(h, depth, name, &args, true, total_dirs, total_blocks);
                h = fold_directives(&loc.directives, depth + 1, h, total_dirs, total_blocks);
            }
            Item::LimitExcept(le) => {
                for m in &le.methods {
                    args.push(m.clone());
                }
                h = fold_directive_header(h, depth, name, &args, true, total_dirs, total_blocks);
                h = fold_directives(&le.directives, depth + 1, h, total_dirs, total_blocks);
            }
            Item::If(blk) => {
                match &blk.condition {
                    IfCondition::NonEmpty(v) => {
                        args.push(format!("({})", decode_value(v)));
                    }
                    IfCondition::Eq(v, s) => {
                        args.push(format!("({}", decode_value(v)));
                        args.push("=".to_string());
                        args.push(format!("{s})"));
                    }
                    IfCondition::Neq(v, s) => {
                        args.push(format!("({}", decode_value(v)));
                        args.push("!=".to_string());
                        args.push(format!("{s})"));
                    }
                    IfCondition::RegEq(v, r, case) => {
                        args.push(format!("({}", decode_value(v)));
                        args.push(if *case { "~".to_string() } else { "~*".to_string() });
                        args.push(format!("{r})"));
                    }
                    IfCondition::RegNeq(v, r, case) => {
                        args.push(format!("({}", decode_value(v)));
                        args.push(if *case { "!~".to_string() } else { "!~*".to_string() });
                        args.push(format!("{r})"));
                    }
                    IfCondition::Exists(v) => {
                        args.push("(-e".to_string());
                        args.push(format!("{})", decode_value(v)));
                    }
                    IfCondition::NotExists(v) => {
                        args.push("(!-e".to_string());
                        args.push(format!("{})", decode_value(v)));
                    }
                    IfCondition::FileExists(v) => {
                        args.push("(-f".to_string());
                        args.push(format!("{})", decode_value(v)));
                    }
                    IfCondition::FileNotExists(v) => {
                        args.push("(!-f".to_string());
                        args.push(format!("{})", decode_value(v)));
                    }
                    IfCondition::DirExists(v) => {
                        args.push("(-d".to_string());
                        args.push(format!("{})", decode_value(v)));
                    }
                    IfCondition::DirNotExists(v) => {
                        args.push("(!-d".to_string());
                        args.push(format!("{})", decode_value(v)));
                    }
                    IfCondition::Executable(v) => {
                        args.push("(-x".to_string());
                        args.push(format!("{})", decode_value(v)));
                    }
                    IfCondition::NotExecutable(v) => {
                        args.push("(!-x".to_string());
                        args.push(format!("{})", decode_value(v)));
                    }
                }
                h = fold_directive_header(h, depth, name, &args, true, total_dirs, total_blocks);
                h = fold_directives(&blk.directives, depth + 1, h, total_dirs, total_blocks);
            }
            Item::Map(m) => {
                args.push(decode_value(&m.expression));
                args.push(format!("${}", m.variable));
                h = fold_directive_header(h, depth, name, &args, true, total_dirs, total_blocks);
                // Canonical order matching nginx-config Display & fixture.bin:
                // volatile -> hostnames -> default -> includes -> patterns
                let mut child_args: Vec<String> = Vec::with_capacity(2);
                if m.volatile {
                    h = fold_directive_header(
                        h,
                        depth + 1,
                        "volatile",
                        &child_args,
                        false,
                        total_dirs,
                        total_blocks,
                    );
                }
                if m.hostnames {
                    h = fold_directive_header(
                        h,
                        depth + 1,
                        "hostnames",
                        &child_args,
                        false,
                        total_dirs,
                        total_blocks,
                    );
                }
                if let Some(def) = &m.default {
                    child_args.clear();
                    child_args.push(decode_value(def));
                    h = fold_directive_header(
                        h,
                        depth + 1,
                        "default",
                        &child_args,
                        false,
                        total_dirs,
                        total_blocks,
                    );
                }
                for inc in &m.includes {
                    child_args.clear();
                    child_args.push(inc.clone());
                    h = fold_directive_header(
                        h,
                        depth + 1,
                        "include",
                        &child_args,
                        false,
                        total_dirs,
                        total_blocks,
                    );
                }
                for (pat, val) in &m.patterns {
                    let pat_str = match pat {
                        MapPattern::Exact(v) => v.clone(),
                        MapPattern::Suffix(v) => format!(".{v}"),
                        MapPattern::StarSuffix(v) => format!("*.{v}"),
                        MapPattern::StarPrefix(v) => format!("{v}.*"),
                        MapPattern::Regex(v) => format!("~{v}"),
                    };
                    child_args.clear();
                    child_args.push(decode_value(val));
                    h = fold_directive_header(
                        h,
                        depth + 1,
                        &pat_str,
                        &child_args,
                        false,
                        total_dirs,
                        total_blocks,
                    );
                }
            }
            Item::Listen(lst) => {
                match &lst.address {
                    Address::Ip(sa) => args.push(sa.to_string()),
                    Address::StarPort(p) => args.push(format!("*:{p}")),
                    Address::Port(p) => args.push(p.to_string()),
                    Address::Unix(p) => args.push(format!("unix:{}", p.display())),
                }
                if lst.default_server {
                    args.push("default_server".to_string());
                }
                if lst.ssl {
                    args.push("ssl".to_string());
                }
                match lst.ext {
                    Some(HttpExt::Http2) => args.push("http2".to_string()),
                    Some(HttpExt::Spdy) => args.push("spdy".to_string()),
                    None => {}
                }
                if lst.proxy_protocol {
                    args.push("proxy_protocol".to_string());
                }
                if let Some(v) = lst.setfib {
                    args.push(format!("setfib={v}"));
                }
                if let Some(v) = lst.fastopen {
                    args.push(format!("fastopen={v}"));
                }
                if let Some(v) = lst.backlog {
                    args.push(format!("backlog={v}"));
                }
                if let Some(v) = lst.rcvbuf {
                    args.push(format!("rcvbuf={v}"));
                }
                if let Some(v) = lst.sndbuf {
                    args.push(format!("sndbuf={v}"));
                }
                if lst.deferred {
                    args.push("deferred".to_string());
                }
                if lst.bind {
                    args.push("bind".to_string());
                }
                if let Some(v) = lst.ipv6only {
                    args.push(format!("ipv6only={}", if v { "on" } else { "off" }));
                }
                if lst.reuseport {
                    args.push("reuseport".to_string());
                }
                h = fold_directive_header(h, depth, name, &args, false, total_dirs, total_blocks);
            }
            Item::ProxySetHeader { field, value } => {
                args.push(decode_value(field));
                args.push(decode_value(value));
                h = fold_directive_header(h, depth, name, &args, false, total_dirs, total_blocks);
            }
            Item::ProxyHttpVersion(ver) => {
                args.push(match ver {
                    ProxyHttpVersion::V1_0 => "1.0".to_string(),
                    ProxyHttpVersion::V1_1 => "1.1".to_string(),
                });
                h = fold_directive_header(h, depth, name, &args, false, total_dirs, total_blocks);
            }
            Item::ProxyIgnoreHeaders(hs) => {
                for hdr in hs {
                    args.push(hdr.clone());
                }
                h = fold_directive_header(h, depth, name, &args, false, total_dirs, total_blocks);
            }
            Item::ProxyCacheValid(v) => {
                match v {
                    ProxyCacheValid::Normal(t) => args.push(decode_value(t)),
                    ProxyCacheValid::Specific(codes, t) => {
                        for c in codes {
                            args.push(c.to_string());
                        }
                        args.push(decode_value(t));
                    }
                    ProxyCacheValid::Any(t) => {
                        args.push("any".to_string());
                        args.push(decode_value(t));
                    }
                }
                h = fold_directive_header(h, depth, name, &args, false, total_dirs, total_blocks);
            }
            Item::ProxyNextUpstream(flags) => {
                for fl in flags {
                    args.push(
                        match fl {
                            ProxyNextUpstreamFlag::Error => "error",
                            ProxyNextUpstreamFlag::Timeout => "timeout",
                            ProxyNextUpstreamFlag::InvalidHeader => "invalid_header",
                            ProxyNextUpstreamFlag::Http500 => "http_500",
                            ProxyNextUpstreamFlag::Http502 => "http_502",
                            ProxyNextUpstreamFlag::Http503 => "http_503",
                            ProxyNextUpstreamFlag::Http504 => "http_504",
                            ProxyNextUpstreamFlag::Http403 => "http_403",
                            ProxyNextUpstreamFlag::Http404 => "http_404",
                            ProxyNextUpstreamFlag::Http429 => "http_429",
                            ProxyNextUpstreamFlag::NonIdempotent => "non_idempotent",
                            ProxyNextUpstreamFlag::Off => "off",
                        }
                        .to_string(),
                    );
                }
                h = fold_directive_header(h, depth, name, &args, false, total_dirs, total_blocks);
            }
            Item::GzipStatic(opt) => {
                args.push(
                    match opt {
                        GzipStatic::On => "on",
                        GzipStatic::Off => "off",
                        GzipStatic::Always => "always",
                    }
                    .to_string(),
                );
                h = fold_directive_header(h, depth, name, &args, false, total_dirs, total_blocks);
            }
            Item::GzipProxied(opts) => {
                for opt in opts {
                    args.push(
                        match opt {
                            GzipProxied::Off => "off",
                            GzipProxied::Expired => "expired",
                            GzipProxied::NoCache => "no-cache",
                            GzipProxied::NoStore => "no-store",
                            GzipProxied::Private => "private",
                            GzipProxied::NoLastModified => "no_last_modified",
                            GzipProxied::NoEtag => "no_etag",
                            GzipProxied::Auth => "auth",
                            GzipProxied::Any => "any",
                        }
                        .to_string(),
                    );
                }
                h = fold_directive_header(h, depth, name, &args, false, total_dirs, total_blocks);
            }
            Item::AddHeader(hdr) => {
                args.push(decode_value(&hdr.field));
                args.push(decode_value(&hdr.value));
                if hdr.always {
                    args.push("always".to_string());
                }
                h = fold_directive_header(h, depth, name, &args, false, total_dirs, total_blocks);
            }
            Item::Expires(exp) => {
                if exp.modified {
                    args.push("modified".to_string());
                }
                args.push(decode_value(&exp.value));
                h = fold_directive_header(h, depth, name, &args, false, total_dirs, total_blocks);
            }
            Item::ErrorPage(ep) => {
                for c in &ep.codes {
                    args.push(c.to_string());
                }
                match ep.response_code {
                    ErrorPageResponse::Target => {}
                    ErrorPageResponse::Replace(c) | ErrorPageResponse::Redirect(c) => {
                        args.push(format!("={c}"));
                    }
                    ErrorPageResponse::Keep => args.push("=".to_string()),
                }
                args.push(decode_value(&ep.uri));
                h = fold_directive_header(h, depth, name, &args, false, total_dirs, total_blocks);
            }
            Item::ErrorLog { file, level } => {
                args.push(decode_value(file));
                if let Some(lvl) = level {
                    args.push(
                        match lvl {
                            ErrorLevel::Debug => "debug",
                            ErrorLevel::Info => "info",
                            ErrorLevel::Notice => "notice",
                            ErrorLevel::Warn => "warn",
                            ErrorLevel::Error => "error",
                            ErrorLevel::Crit => "crit",
                            ErrorLevel::Alert => "alert",
                            ErrorLevel::Emerg => "emerg",
                        }
                        .to_string(),
                    );
                }
                h = fold_directive_header(h, depth, name, &args, false, total_dirs, total_blocks);
            }
            Item::Rewrite(rw) => {
                args.push(rw.regex.clone());
                args.push(decode_value(&rw.replacement));
                if let Some(fl) = &rw.flag {
                    args.push(
                        match fl {
                            RewriteFlag::Last => "last",
                            RewriteFlag::Break => "break",
                            RewriteFlag::Redirect => "redirect",
                            RewriteFlag::Permanent => "permanent",
                        }
                        .to_string(),
                    );
                }
                h = fold_directive_header(h, depth, name, &args, false, total_dirs, total_blocks);
            }
            Item::Return(ret) => {
                match ret {
                    Return::Redirect { code: None, url } => args.push(decode_value(url)),
                    Return::Redirect { code: Some(c), url } => {
                        args.push(c.to_string());
                        args.push(decode_value(url));
                    }
                    Return::Text { code, text } => {
                        args.push(code.to_string());
                        if let Some(t) = text {
                            args.push(decode_value(t));
                        }
                    }
                }
                h = fold_directive_header(h, depth, name, &args, false, total_dirs, total_blocks);
            }
            Item::TryFiles(tf) => {
                for opt in &tf.options {
                    args.push(decode_value(opt));
                }
                match &tf.last_option {
                    TryFilesLastOption::Uri(v) => args.push(decode_value(v)),
                    TryFilesLastOption::NamedLocation(loc) => args.push(format!("@{loc}")),
                    TryFilesLastOption::Code(c) => args.push(format!("={c}")),
                }
                h = fold_directive_header(h, depth, name, &args, false, total_dirs, total_blocks);
            }
            Item::ServerName(items) => {
                for sn in items {
                    match sn {
                        ServerName::Exact(v) => args.push(v.clone()),
                        ServerName::Suffix(v) => args.push(format!(".{v}")),
                        ServerName::StarSuffix(v) => args.push(format!("*.{v}")),
                        ServerName::StarPrefix(v) => args.push(format!("{v}.*")),
                        ServerName::Regex(v) => args.push(format!("~{v}")),
                    }
                }
                h = fold_directive_header(h, depth, name, &args, false, total_dirs, total_blocks);
            }
            Item::Set { variable, value } => {
                args.push(format!("${variable}"));
                args.push(decode_value(value));
                h = fold_directive_header(h, depth, name, &args, false, total_dirs, total_blocks);
            }
            Item::EmptyGif | Item::Internal => {
                h = fold_directive_header(h, depth, name, &args, false, total_dirs, total_blocks);
            }
            Item::KeepaliveTimeout(a, b) => {
                args.push(decode_value(a));
                if let Some(bv) = b {
                    args.push(decode_value(bv));
                }
                h = fold_directive_header(h, depth, name, &args, false, total_dirs, total_blocks);
            }
            Item::Allow(src) | Item::Deny(src) => {
                match src {
                    Source::All => args.push("all".to_string()),
                    Source::Unix => args.push("unix:".to_string()),
                    Source::Ip(ip) => args.push(ip.to_string()),
                    Source::Network(ip, bits) => args.push(format!("{ip}/{bits}")),
                }
                h = fold_directive_header(h, depth, name, &args, false, total_dirs, total_blocks);
            }
            Item::AccessLog(al) => {
                match al {
                    AccessLog::Off => args.push("off".to_string()),
                    AccessLog::On(opt) => {
                        args.push(decode_value(&opt.path));
                        if let Some(fmt) = &opt.format {
                            args.push(fmt.clone());
                        }
                        if let Some(buf) = &opt.buffer {
                            args.push(format!("buffer={buf}"));
                        }
                        if let Some(gz) = &opt.gzip {
                            if let Some(lvl) = gz {
                                args.push(format!("gzip={lvl}"));
                            } else {
                                args.push("gzip".to_string());
                            }
                        }
                        if let Some(fl) = &opt.flush {
                            args.push(format!("flush={fl}"));
                        }
                        if let Some(cond) = &opt.condition {
                            args.push(format!("if={}", decode_value(cond)));
                        }
                    }
                }
                h = fold_directive_header(h, depth, name, &args, false, total_dirs, total_blocks);
            }
            Item::SetRealIpFrom(src) => {
                match src {
                    RealIpFrom::Unix => args.push("unix:".to_string()),
                    RealIpFrom::Ip(ip) => args.push(ip.to_string()),
                    RealIpFrom::Network(ip, bits) => args.push(format!("{ip}/{bits}")),
                }
                h = fold_directive_header(h, depth, name, &args, false, total_dirs, total_blocks);
            }
            Item::Index(items) => {
                for it in items {
                    args.push(decode_value(it));
                }
                h = fold_directive_header(h, depth, name, &args, false, total_dirs, total_blocks);
            }
            Item::ProxyPass(v)
            | Item::ProxyMethod(v)
            | Item::ProxyReadTimeout(v)
            | Item::ProxyConnectTimeout(v)
            | Item::ProxyHideHeader(v)
            | Item::ProxyPassHeader(v)
            | Item::ProxyCache(v)
            | Item::ProxyCacheKey(v)
            | Item::ProxyNextUpstreamTries(v)
            | Item::ProxyNextUpstreamTimeout(v)
            | Item::Root(v)
            | Item::Alias(v)
            | Item::DefaultType(v)
            | Item::ClientMaxBodySize(v)
            | Item::Include(v)
            | Item::ServerTokens(v)
            | Item::SslCertificate(v)
            | Item::SslCertificateKey(v)
            | Item::RewriteByLuaFile(v)
            | Item::BalancerByLuaFile(v)
            | Item::AccessByLuaFile(v)
            | Item::HeaderFilterByLuaFile(v)
            | Item::ContentByLuaFile(v)
            | Item::BodyFilterByLuaFile(v)
            | Item::LogByLuaFile(v)
            | Item::LuaNeedRequestBody(v)
            | Item::SslCertificateByLuaFile(v)
            | Item::SslSessionFetchByLuaFile(v)
            | Item::SslSessionStoreByLuaFile(v)
            | Item::RealIpHeader(v) => {
                args.push(decode_value(v));
                h = fold_directive_header(h, depth, name, &args, false, total_dirs, total_blocks);
            }
        }
    }
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }
    let text = match std::str::from_utf8(data) {
        Ok(s) => s,
        Err(_) => return REJECTED,
    };
    let main: ast::Main = match nginx_config::parse_main(text) {
        Ok(m) => m,
        Err(_) => return REJECTED,
    };

    let mut total_dirs: u64 = 0;
    let mut total_blocks: u64 = 0;
    let mut h = fold_directives(&main.directives, 0, FNV_OFFSET, &mut total_dirs, &mut total_blocks);
    if total_dirs == 0 {
        return REJECTED;
    }
    h = mix(h, 0x45);
    h = mix(h, total_dirs);
    h = mix(h, total_blocks);
    h = mix(h, data.len() as u64);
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
