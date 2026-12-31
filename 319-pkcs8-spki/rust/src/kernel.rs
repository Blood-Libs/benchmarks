use pkcs8::der::pem::{self, LineEnding};
use pkcs8::der::{Decode, Encode, ErrorKind, PemWriter};
use pkcs8::pkcs5::pbes2;
use pkcs8::{
    AlgorithmIdentifierRef, EncryptedPrivateKeyInfoRef, Error, PrivateKeyInfoRef,
    SubjectPublicKeyInfoRef, Version,
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

const LABEL_PRIVATE_KEY: &str = "PRIVATE KEY";
const LABEL_PUBLIC_KEY: &str = "PUBLIC KEY";
const LABEL_ENCRYPTED_PRIVATE_KEY: &str = "ENCRYPTED PRIVATE KEY";

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, b: &[u8]) -> u64 {
    for &byte in b {
        h = (h ^ u64::from(byte)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn fold_len_bytes(h: u64, b: &[u8]) -> u64 {
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline(always)]
fn read_u32_le(data: &[u8], at: usize) -> usize {
    u32::from_le_bytes([data[at], data[at + 1], data[at + 2], data[at + 3]]) as usize
}

#[inline]
fn fold_alg(h0: u64, alg: AlgorithmIdentifierRef<'_>) -> u64 {
    let h = fold_len_bytes(h0, alg.oid.as_bytes());
    match alg.parameters {
        None => mix(h, 0),
        Some(p) => {
            if p.is_null() {
                mix(h, 1)
            } else {
                fold_len_bytes(mix(h, 2), p.value())
            }
        }
    }
}

#[inline]
fn fold_pki_fields(h0: u64, pk: &PrivateKeyInfoRef<'_>) -> u64 {
    let ver: u64 = match pk.version() {
        Version::V1 => 0,
        Version::V2 => 1,
    };
    let mut h = mix(h0, ver);
    h = fold_alg(h, pk.algorithm);
    h = fold_len_bytes(h, pk.private_key.as_bytes());
    match pk.public_key {
        None => mix(h, 0),
        Some(bs) => {
            let h1 = mix(mix(h, 1), u64::from(bs.unused_bits()));
            fold_len_bytes(h1, bs.raw_bytes())
        }
    }
}

#[inline]
fn fold_spki_fields(h0: u64, spki: &SubjectPublicKeyInfoRef<'_>) -> u64 {
    let h = fold_alg(h0, spki.algorithm);
    let h1 = mix(h, u64::from(spki.subject_public_key.unused_bits()));
    fold_len_bytes(h1, spki.subject_public_key.raw_bytes())
}

#[inline]
fn fold_epki_fields(h0: u64, epki: &EncryptedPrivateKeyInfoRef<'_>) -> Result<u64, Error> {
    let mut h = fold_len_bytes(h0, epki.encryption_algorithm.oid().as_bytes());
    let pbes2 = epki
        .encryption_algorithm
        .pbes2()
        .ok_or(Error::ParametersMalformed)?;
    let kp = pbes2
        .kdf
        .pbkdf2()
        .ok_or(Error::ParametersMalformed)?;
    h = fold_len_bytes(h, kp.salt.as_ref());
    h = mix(h, u64::from(kp.iteration_count));
    let prf_id: u64 = match kp.prf {
        pbes2::Pbkdf2Prf::HmacWithSha1 => 1,
        pbes2::Pbkdf2Prf::HmacWithSha256 => 256,
        pbes2::Pbkdf2Prf::HmacWithSha384 => 384,
        pbes2::Pbkdf2Prf::HmacWithSha512 => 512,
        _ => return Err(Error::ParametersMalformed),
    };
    h = mix(h, prf_id);
    let (cipher_id, iv): (u64, &[u8]) = match &pbes2.encryption {
        pbes2::EncryptionScheme::Aes128Cbc { iv } => (128, &iv[..]),
        pbes2::EncryptionScheme::Aes192Cbc { iv } => (192, &iv[..]),
        pbes2::EncryptionScheme::Aes256Cbc { iv } => (256, &iv[..]),
        _ => return Err(Error::ParametersMalformed),
    };
    h = mix(h, cipher_id);
    h = fold_len_bytes(h, iv);
    Ok(fold_len_bytes(h, epki.encrypted_data.as_bytes()))
}

fn process_kind0(
    payload: &[u8],
    sub: u8,
    enc_buf: &mut [u8; 2048],
    pem_buf: &mut [u8; 4096],
    h0: u64,
) -> Result<u64, Error> {
    let mut h = mix(mix(h0, 0), u64::from(sub));
    let pk = PrivateKeyInfoRef::from_der(payload)?;
    h = fold_pki_fields(h, &pk);
    let re = pk.encode_to_slice(enc_buf)?;
    if re != payload {
        return Ok(REJECTED);
    }
    h = mix(h, re.len() as u64);
    let mut pw = PemWriter::new(LABEL_PRIVATE_KEY, LineEnding::LF, pem_buf)?;
    pk.encode(&mut pw)?;
    let pem_len = pw.finish()?;
    Ok(fold_len_bytes(h, &pem_buf[..pem_len]))
}

fn process_kind1(
    payload: &[u8],
    sub: u8,
    enc_buf: &mut [u8; 2048],
    pem_buf: &mut [u8; 4096],
    h0: u64,
) -> Result<u64, Error> {
    let mut h = mix(mix(h0, 1), u64::from(sub));
    let (label, der) = pem::decode_vec(payload)?;
    if label != LABEL_PRIVATE_KEY {
        return Err(Error::from(ErrorKind::Failed));
    }
    let pk = PrivateKeyInfoRef::from_der(&der)?;
    h = fold_pki_fields(h, &pk);
    let re = pk.encode_to_slice(enc_buf)?;
    if re != der.as_slice() {
        return Ok(REJECTED);
    }
    h = mix(h, re.len() as u64);
    let mut pw = PemWriter::new(LABEL_PRIVATE_KEY, LineEnding::LF, pem_buf)?;
    pk.encode(&mut pw)?;
    let pem_len = pw.finish()?;
    if &pem_buf[..pem_len] != payload {
        return Ok(REJECTED);
    }
    Ok(mix(h, pem_len as u64))
}

fn process_kind2(
    payload: &[u8],
    sub: u8,
    enc_buf: &mut [u8; 2048],
    pem_buf: &mut [u8; 4096],
    h0: u64,
) -> Result<u64, Error> {
    let mut h = mix(mix(h0, 2), u64::from(sub));
    let spki = SubjectPublicKeyInfoRef::from_der(payload)?;
    h = fold_spki_fields(h, &spki);
    let re = spki.encode_to_slice(enc_buf)?;
    if re != payload {
        return Ok(REJECTED);
    }
    h = mix(h, re.len() as u64);
    let mut pw = PemWriter::new(LABEL_PUBLIC_KEY, LineEnding::LF, pem_buf)?;
    spki.encode(&mut pw)?;
    let pem_len = pw.finish()?;
    Ok(fold_len_bytes(h, &pem_buf[..pem_len]))
}

fn process_kind3(
    payload: &[u8],
    sub: u8,
    enc_buf: &mut [u8; 2048],
    pem_buf: &mut [u8; 4096],
    h0: u64,
) -> Result<u64, Error> {
    let mut h = mix(mix(h0, 3), u64::from(sub));
    let (label, der) = pem::decode_vec(payload)?;
    if label != LABEL_PUBLIC_KEY {
        return Err(Error::from(ErrorKind::Failed));
    }
    let spki = SubjectPublicKeyInfoRef::from_der(&der)?;
    h = fold_spki_fields(h, &spki);
    let re = spki.encode_to_slice(enc_buf)?;
    if re != der.as_slice() {
        return Ok(REJECTED);
    }
    h = mix(h, re.len() as u64);
    let mut pw = PemWriter::new(LABEL_PUBLIC_KEY, LineEnding::LF, pem_buf)?;
    spki.encode(&mut pw)?;
    let pem_len = pw.finish()?;
    if &pem_buf[..pem_len] != payload {
        return Ok(REJECTED);
    }
    Ok(mix(h, pem_len as u64))
}

fn process_kind4(
    payload: &[u8],
    sub: u8,
    enc_buf: &mut [u8; 2048],
    pem_buf: &mut [u8; 4096],
    h0: u64,
) -> Result<u64, Error> {
    let mut h = mix(mix(h0, 4), u64::from(sub));
    let epki = EncryptedPrivateKeyInfoRef::from_der(payload)?;
    h = fold_epki_fields(h, &epki)?;
    let re = epki.encode_to_slice(enc_buf)?;
    if re != payload {
        return Ok(REJECTED);
    }
    h = mix(h, re.len() as u64);
    let mut pw = PemWriter::new(LABEL_ENCRYPTED_PRIVATE_KEY, LineEnding::LF, pem_buf)?;
    epki.encode(&mut pw)?;
    let pem_len = pw.finish()?;
    Ok(fold_len_bytes(h, &pem_buf[..pem_len]))
}

fn process_kind5(
    payload: &[u8],
    sub: u8,
    enc_buf: &mut [u8; 2048],
    pem_buf: &mut [u8; 4096],
    h0: u64,
) -> Result<u64, Error> {
    let mut h = mix(mix(h0, 5), u64::from(sub));
    let (label, der) = pem::decode_vec(payload)?;
    if label != LABEL_ENCRYPTED_PRIVATE_KEY {
        return Err(Error::from(ErrorKind::Failed));
    }
    let epki = EncryptedPrivateKeyInfoRef::from_der(&der)?;
    h = fold_epki_fields(h, &epki)?;
    let re = epki.encode_to_slice(enc_buf)?;
    if re != der.as_slice() {
        return Ok(REJECTED);
    }
    h = mix(h, re.len() as u64);
    let mut pw = PemWriter::new(LABEL_ENCRYPTED_PRIVATE_KEY, LineEnding::LF, pem_buf)?;
    epki.encode(&mut pw)?;
    let pem_len = pw.finish()?;
    if &pem_buf[..pem_len] != payload {
        return Ok(REJECTED);
    }
    Ok(mix(h, pem_len as u64))
}

fn try_decode_malformed(payload: &[u8], sub: u8) -> Result<(), Error> {
    match sub {
        0 => {
            let _ = PrivateKeyInfoRef::from_der(payload)?;
            Ok(())
        }
        1 => {
            let (label, der) = pem::decode_vec(payload)?;
            if label != LABEL_PRIVATE_KEY {
                return Err(Error::from(ErrorKind::Failed));
            }
            let _ = PrivateKeyInfoRef::from_der(&der)?;
            Ok(())
        }
        2 => {
            let _ = SubjectPublicKeyInfoRef::from_der(payload)?;
            Ok(())
        }
        3 => {
            let (label, der) = pem::decode_vec(payload)?;
            if label != LABEL_PUBLIC_KEY {
                return Err(Error::from(ErrorKind::Failed));
            }
            let _ = SubjectPublicKeyInfoRef::from_der(&der)?;
            Ok(())
        }
        4 => {
            let _ = EncryptedPrivateKeyInfoRef::from_der(payload)?;
            Ok(())
        }
        _ => {
            let (label, der) = pem::decode_vec(payload)?;
            if label != LABEL_ENCRYPTED_PRIVATE_KEY {
                return Err(Error::from(ErrorKind::Failed));
            }
            let _ = EncryptedPrivateKeyInfoRef::from_der(&der)?;
            Ok(())
        }
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 16 || &data[0..4] != b"PK81" {
        return REJECTED;
    }
    let count = read_u32_le(data, 4);
    if count == 0 {
        return REJECTED;
    }

    let mut pos = 16usize;
    let mut h = FNV_OFFSET;
    let mut ok_count = 0u64;
    let mut err_count = 0u64;
    let mut enc_buf = [0u8; 2048];
    let mut pem_buf = [0u8; 4096];

    for _ in 0..count {
        if pos + 8 > n {
            return REJECTED;
        }
        let kind = data[pos];
        let sub = data[pos + 1];
        let plen = read_u32_le(data, pos + 4);
        pos += 8;
        if plen > n - pos {
            return REJECTED;
        }
        let payload = &data[pos..pos + plen];
        pos += plen;

        match kind {
            0 => match process_kind0(payload, sub, &mut enc_buf, &mut pem_buf, h) {
                Ok(nh) if nh != REJECTED => {
                    h = nh;
                    ok_count += 1;
                }
                _ => return REJECTED,
            },
            1 => match process_kind1(payload, sub, &mut enc_buf, &mut pem_buf, h) {
                Ok(nh) if nh != REJECTED => {
                    h = nh;
                    ok_count += 1;
                }
                _ => return REJECTED,
            },
            2 => match process_kind2(payload, sub, &mut enc_buf, &mut pem_buf, h) {
                Ok(nh) if nh != REJECTED => {
                    h = nh;
                    ok_count += 1;
                }
                _ => return REJECTED,
            },
            3 => match process_kind3(payload, sub, &mut enc_buf, &mut pem_buf, h) {
                Ok(nh) if nh != REJECTED => {
                    h = nh;
                    ok_count += 1;
                }
                _ => return REJECTED,
            },
            4 => match process_kind4(payload, sub, &mut enc_buf, &mut pem_buf, h) {
                Ok(nh) if nh != REJECTED => {
                    h = nh;
                    ok_count += 1;
                }
                _ => return REJECTED,
            },
            5 => match process_kind5(payload, sub, &mut enc_buf, &mut pem_buf, h) {
                Ok(nh) if nh != REJECTED => {
                    h = nh;
                    ok_count += 1;
                }
                _ => return REJECTED,
            },
            6 => match try_decode_malformed(payload, sub) {
                Ok(()) => return REJECTED,
                Err(_) => {
                    err_count += 1;
                    h = mix(mix(h, 0xEE), u64::from(sub));
                }
            },
            _ => return REJECTED,
        }
    }

    if pos != n || ok_count == 0 {
        return REJECTED;
    }
    h = mix(mix(h, ok_count), err_count);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h = 0u64;
    for i in 0..iters {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ u64::from(seed) ^ u64::from(i));
    }
    h
}
