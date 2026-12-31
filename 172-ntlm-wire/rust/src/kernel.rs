use hmac::{Hmac, Mac};
use md5::Md5;
use ntlmclient::{ChallengeResponse, Credentials, Flags, Message};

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

fn one_call_opt(data: &[u8]) -> Option<u64> {
    let n = data.len();
    let mut pos: usize = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut sessions: u64 = 0;

    let auth_flags = Flags::NEGOTIATE_UNICODE
        | Flags::NEGOTIATE_NTLM
        | Flags::NEGOTIATE_NTLM2_KEY
        | Flags::NEGOTIATE_TARGET_INFO
        | Flags::NEGOTIATE_128BIT
        | Flags::NEGOTIATE_56BIT;

    while pos < n {
        // Type 1 frame
        if n - pos < 2 {
            return None;
        }
        let t1_len = u16::from_be_bytes([data[pos], data[pos + 1]]) as usize;
        pos += 2;
        if t1_len > n - pos {
            return None;
        }
        let t1 = &data[pos..pos + t1_len];
        pos += t1_len;

        // Type 2 frame
        if n - pos < 2 {
            return None;
        }
        let t2_len = u16::from_be_bytes([data[pos], data[pos + 1]]) as usize;
        pos += 2;
        if t2_len > n - pos {
            return None;
        }
        let t2 = &data[pos..pos + t2_len];
        pos += t2_len;

        // Credentials: user, domain, password, workstation
        if n - pos < 1 {
            return None;
        }
        let u_len = data[pos] as usize;
        pos += 1;
        if u_len > n - pos {
            return None;
        }
        let user_str = std::str::from_utf8(&data[pos..pos + u_len]).ok()?;
        pos += u_len;

        if n - pos < 1 {
            return None;
        }
        let d_len = data[pos] as usize;
        pos += 1;
        if d_len > n - pos {
            return None;
        }
        let dom_str = std::str::from_utf8(&data[pos..pos + d_len]).ok()?;
        pos += d_len;

        if n - pos < 1 {
            return None;
        }
        let p_len = data[pos] as usize;
        pos += 1;
        if p_len > n - pos {
            return None;
        }
        let pass_str = std::str::from_utf8(&data[pos..pos + p_len]).ok()?;
        pos += p_len;

        if n - pos < 1 {
            return None;
        }
        let w_len = data[pos] as usize;
        pos += 1;
        if w_len > n - pos {
            return None;
        }
        let ws_str = std::str::from_utf8(&data[pos..pos + w_len]).ok()?;
        pos += w_len;

        // client_challenge (8B) + timestamp (8B LE) + t3_len (2B BE)
        if n - pos < 18 {
            return None;
        }
        let client_chall: [u8; 8] = data[pos..pos + 8].try_into().ok()?;
        pos += 8;
        let timestamp = u64::from_le_bytes(data[pos..pos + 8].try_into().ok()?);
        pos += 8;
        let t3_len = u16::from_be_bytes([data[pos], data[pos + 1]]) as usize;
        pos += 2;
        if t3_len > n - pos {
            return None;
        }
        let t3 = &data[pos..pos + t3_len];
        pos += t3_len;

        // 1. Parse & fold Type 1 Negotiate
        let m1 = match Message::try_from(t1).ok()? {
            Message::Negotiate(m) => m,
            _ => return None,
        };
        h = mix(h, 1);
        h = mix(h, m1.flags.bits() as u64);
        h = fold_slice(h, m1.supplied_domain.as_bytes());
        h = fold_slice(h, m1.supplied_workstation.as_bytes());
        h = mix(h, m1.os_version.major_version as u64);
        h = mix(h, m1.os_version.minor_version as u64);
        h = mix(h, m1.os_version.build_number as u64);
        h = mix(h, m1.os_version.ntlm_revision as u64);

        // 2. Parse & fold Type 2 Challenge + target_information
        let m2 = match Message::try_from(t2).ok()? {
            Message::Challenge(m) => m,
            _ => return None,
        };
        h = mix(h, 2);
        h = mix(h, m2.flags.bits() as u64);
        h = fold_bytes(h, &m2.challenge);
        h = fold_slice(h, m2.target_name.as_bytes());
        h = mix(h, m2.os_version.major_version as u64);
        h = mix(h, m2.os_version.minor_version as u64);
        h = mix(h, m2.os_version.build_number as u64);
        h = mix(h, m2.os_version.ntlm_revision as u64);

        let mut av_count: u64 = 0;
        let mut target_info_bytes: Vec<u8> = Vec::new();
        for entry in &m2.target_information {
            let raw_id: u16 = entry.entry_type.into();
            h = mix(h, raw_id as u64);
            h = fold_slice(h, &entry.data);
            target_info_bytes.extend_from_slice(&entry.to_bytes());
            av_count += 1;
        }
        h = mix(h, av_count);

        // 3. Parse & fold Type 3 Authenticate
        let m3 = match Message::try_from(t3).ok()? {
            Message::Authenticate(m) => m,
            _ => return None,
        };
        h = mix(h, 3);
        h = mix(h, m3.flags.bits() as u64);
        h = fold_slice(h, m3.domain_name.as_bytes());
        h = fold_slice(h, m3.user_name.as_bytes());
        h = fold_slice(h, m3.workstation_name.as_bytes());
        h = fold_slice(h, &m3.lm_response);
        h = fold_slice(h, &m3.ntlm_response);
        h = fold_slice(h, &m3.session_key);

        // 4. Compute deterministic NTLMv2 crypto (ntlmclient::ntlm_v2_password_func + HMAC-MD5)
        //    and serialize Type 3 via ntlmclient::ChallengeResponse::to_message().to_bytes()
        let creds = Credentials {
            username: user_str.to_owned(),
            password: pass_str.to_owned(),
            domain: dom_str.to_owned(),
        };
        let ntlm_key = ntlmclient::ntlm_v2_password_func(&creds);

        let mut temp = Vec::with_capacity(28 + target_info_bytes.len() + 4);
        temp.push(0x01);
        temp.push(0x01);
        temp.extend_from_slice(&[0u8; 6]);
        temp.extend_from_slice(&timestamp.to_le_bytes());
        temp.extend_from_slice(&client_chall);
        temp.extend_from_slice(&[0u8; 4]);
        temp.extend_from_slice(&target_info_bytes);
        temp.extend_from_slice(&[0u8; 4]);

        let nt_proof_str: [u8; 16] = {
            let mut mac: Hmac<Md5> = <Hmac<Md5> as Mac>::new_from_slice(&ntlm_key).ok()?;
            mac.update(&m2.challenge);
            mac.update(&temp);
            let mut ps = [0u8; 16];
            ps.copy_from_slice(mac.finalize().into_bytes().as_slice());
            ps
        };

        let mut ntlm_response = Vec::with_capacity(16 + temp.len());
        ntlm_response.extend_from_slice(&nt_proof_str);
        ntlm_response.extend_from_slice(&temp);

        let mut lm_response = Vec::with_capacity(24);
        {
            let mut mac: Hmac<Md5> = <Hmac<Md5> as Mac>::new_from_slice(&ntlm_key).ok()?;
            mac.update(&m2.challenge);
            mac.update(&client_chall);
            lm_response.extend_from_slice(mac.finalize().into_bytes().as_slice());
        }
        lm_response.extend_from_slice(&client_chall);

        let session_key_arr: [u8; 16] = {
            let mut mac: Hmac<Md5> = <Hmac<Md5> as Mac>::new_from_slice(&ntlm_key).ok()?;
            mac.update(&nt_proof_str);
            let mut sk = [0u8; 16];
            sk.copy_from_slice(mac.finalize().into_bytes().as_slice());
            sk
        };

        let cr = ChallengeResponse {
            lm_response: lm_response.clone(),
            ntlm_response,
            session_key: session_key_arr.to_vec(),
        };
        let rebuilt = cr.to_message(&creds, ws_str, auth_flags).to_bytes().ok()?;
        if rebuilt.as_slice() != t3 {
            return None;
        }

        h = fold_bytes(h, &ntlm_key);
        h = fold_bytes(h, &nt_proof_str);
        h = fold_bytes(h, &lm_response);
        h = fold_bytes(h, &session_key_arr);
        h = fold_slice(h, &rebuilt);

        sessions += 1;
    }

    if sessions == 0 {
        return None;
    }
    h = mix(h, sessions);
    Some(if h == REJECTED { h ^ 1 } else { h })
}

pub fn one_call(data: &[u8]) -> u64 {
    one_call_opt(data).unwrap_or(REJECTED)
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
