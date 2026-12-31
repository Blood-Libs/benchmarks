use std::time::{Duration, SystemTime};

use aws_credential_types::Credentials;
use aws_sigv4::http_request::{
    sign, PayloadChecksumKind, PercentEncodingMode, SessionTokenMode, SignableBody,
    SignableRequest, SignatureLocation, SigningParams, SigningSettings, UriPathNormalizationMode,
};
use aws_sigv4::sign::v4;
use aws_smithy_runtime_api::client::identity::Identity;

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
fn read_u8(data: &[u8], pos: &mut usize) -> Option<u8> {
    let b = *data.get(*pos)?;
    *pos += 1;
    Some(b)
}

#[inline]
fn read_u16_le(data: &[u8], pos: &mut usize) -> Option<usize> {
    let end = pos.checked_add(2)?;
    let s = data.get(*pos..end)?;
    *pos = end;
    Some(u16::from_le_bytes([s[0], s[1]]) as usize)
}

#[inline]
fn read_u32_le(data: &[u8], pos: &mut usize) -> Option<u32> {
    let end = pos.checked_add(4)?;
    let s = data.get(*pos..end)?;
    *pos = end;
    Some(u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}

#[inline]
fn read_u64_le(data: &[u8], pos: &mut usize) -> Option<u64> {
    let end = pos.checked_add(8)?;
    let s = data.get(*pos..end)?;
    *pos = end;
    Some(u64::from_le_bytes([
        s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7],
    ]))
}

#[inline]
fn read_str16<'a>(data: &'a [u8], pos: &mut usize) -> Option<&'a str> {
    let len = read_u16_le(data, pos)?;
    let end = pos.checked_add(len)?;
    let s = data.get(*pos..end)?;
    *pos = end;
    std::str::from_utf8(s).ok()
}

#[inline]
fn read_bytes32<'a>(data: &'a [u8], pos: &mut usize) -> Option<&'a [u8]> {
    let len = read_u32_le(data, pos)? as usize;
    let end = pos.checked_add(len)?;
    let s = data.get(*pos..end)?;
    *pos = end;
    Some(s)
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 8 || &data[0..4] != b"ASV4" {
        return REJECTED;
    }
    let mut pos: usize = 4;
    let Some(n_reqs_u32) = read_u32_le(data, &mut pos) else {
        return REJECTED;
    };
    let n_reqs = n_reqs_u32 as usize;
    if n_reqs == 0 {
        return REJECTED;
    }

    let mut hdrs: Vec<(&str, &str)> = Vec::with_capacity(16);
    let mut h: u64 = FNV_OFFSET;

    for _ in 0..n_reqs {
        let Some(flags) = read_u8(data, &mut pos) else {
            return REJECTED;
        };
        let Some(body_kind) = read_u8(data, &mut pos) else {
            return REJECTED;
        };
        let Some(time_secs) = read_u64_le(data, &mut pos) else {
            return REJECTED;
        };
        let Some(expires_secs) = read_u32_le(data, &mut pos) else {
            return REJECTED;
        };

        let Some(method) = read_str16(data, &mut pos) else {
            return REJECTED;
        };
        let Some(uri) = read_str16(data, &mut pos) else {
            return REJECTED;
        };
        let Some(region) = read_str16(data, &mut pos) else {
            return REJECTED;
        };
        let Some(service) = read_str16(data, &mut pos) else {
            return REJECTED;
        };
        let Some(akid) = read_str16(data, &mut pos) else {
            return REJECTED;
        };
        let Some(secret) = read_str16(data, &mut pos) else {
            return REJECTED;
        };
        let Some(token) = read_str16(data, &mut pos) else {
            return REJECTED;
        };

        let Some(n_hdrs) = read_u16_le(data, &mut pos) else {
            return REJECTED;
        };
        hdrs.clear();
        for _ in 0..n_hdrs {
            let Some(hk) = read_str16(data, &mut pos) else {
                return REJECTED;
            };
            let Some(hv) = read_str16(data, &mut pos) else {
                return REJECTED;
            };
            hdrs.push((hk, hv));
        }

        let Some(body_slice) = read_bytes32(data, &mut pos) else {
            return REJECTED;
        };

        let is_query = (flags & 0x01) != 0;
        let single_enc = (flags & 0x02) != 0;
        let no_norm = (flags & 0x04) != 0;
        let add_sha256 = (flags & 0x08) != 0;
        let excl_tok = (flags & 0x10) != 0;
        let s3_express_hdr = (flags & 0x20) != 0 && !is_query;

        let mut settings = SigningSettings::default();
        settings.signature_location = if is_query {
            SignatureLocation::QueryParams
        } else {
            SignatureLocation::Headers
        };
        settings.percent_encoding_mode = if single_enc {
            PercentEncodingMode::Single
        } else {
            PercentEncodingMode::Double
        };
        settings.uri_path_normalization_mode = if no_norm {
            UriPathNormalizationMode::Disabled
        } else {
            UriPathNormalizationMode::Enabled
        };
        settings.payload_checksum_kind = if add_sha256 {
            PayloadChecksumKind::XAmzSha256
        } else {
            PayloadChecksumKind::NoHeader
        };
        settings.session_token_mode = if excl_tok {
            SessionTokenMode::Exclude
        } else {
            SessionTokenMode::Include
        };
        if is_query {
            settings.expires_in = Some(Duration::from_secs(expires_secs as u64));
        }
        if s3_express_hdr {
            settings.session_token_name_override = Some("x-amz-s3session-token");
        }

        let body = match body_kind {
            0 => SignableBody::Bytes(body_slice),
            1 => SignableBody::UnsignedPayload,
            2 => {
                let Ok(digest) = std::str::from_utf8(body_slice) else {
                    return REJECTED;
                };
                SignableBody::Precomputed(digest.to_owned())
            }
            3 => SignableBody::StreamingUnsignedPayloadTrailer,
            4 => SignableBody::StreamingSignedPayloadTrailer,
            _ => return REJECTED,
        };

        let token_opt = if token.is_empty() {
            None
        } else {
            Some(token.to_owned())
        };
        let identity: Identity = Credentials::new(akid, secret, token_opt, None, "bench").into();
        let time = SystemTime::UNIX_EPOCH + Duration::from_secs(time_secs);

        let params: SigningParams<'_> = match v4::SigningParams::builder()
            .identity(&identity)
            .region(region)
            .name(service)
            .time(time)
            .settings(settings)
            .build()
        {
            Ok(p) => p.into(),
            Err(_) => return REJECTED,
        };

        let req = match SignableRequest::new(method, uri, hdrs.iter().copied(), body) {
            Ok(r) => r,
            Err(_) => return REJECTED,
        };

        let out = match sign(req, &params) {
            Ok(o) => o,
            Err(_) => return REJECTED,
        };

        let (instructions, signature) = out.into_parts();
        let sig_b = signature.as_bytes();
        h = fold_bytes(mix(h, sig_b.len() as u64), sig_b);

        let (out_headers, out_params) = instructions.into_parts();
        if !is_query {
            h = mix(h, 1);
            h = mix(h, out_headers.len() as u64);
            for hdr in &out_headers {
                let kb = hdr.name().as_bytes();
                let vb = hdr.value().as_bytes();
                h = fold_bytes(mix(h, kb.len() as u64), kb);
                h = fold_bytes(mix(h, vb.len() as u64), vb);
            }
        } else {
            h = mix(h, 2);
            h = mix(h, out_params.len() as u64);
            for (k, v) in &out_params {
                let kb = k.as_bytes();
                let vb = v.as_bytes();
                h = fold_bytes(mix(h, kb.len() as u64), kb);
                h = fold_bytes(mix(h, vb.len() as u64), vb);
            }
        }
    }

    if pos != n {
        return REJECTED;
    }
    mix(h, n_reqs as u64)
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
