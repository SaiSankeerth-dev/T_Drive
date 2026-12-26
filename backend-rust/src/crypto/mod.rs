use aes::cipher::{
    block_padding::{NoPadding, Pkcs7},
    BlockDecryptMut, BlockEncryptMut, KeyIvInit,
};
use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use argon2::{
    password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
    Argon2, Params,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use rand::RngCore;
use sha2::{Digest, Sha256};

use crate::error::AppError;

type Aes256CbcEnc = cbc::Encryptor<aes::Aes256>;
type Aes256CbcDec = cbc::Decryptor<aes::Aes256>;

pub fn random_bytes<const N: usize>() -> [u8; N] {
    let mut buf = [0u8; N];
    rand::thread_rng().fill_bytes(&mut buf);
    buf
}

pub fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(data);
    hasher.finalize().into()
}

pub fn sha256_hex(data: &[u8]) -> String {
    hex::encode(sha256_bytes(data))
}

pub fn hash_password(password: &str) -> Result<String, AppError> {
    let salt = SaltString::generate(&mut rand::thread_rng());
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| AppError::Internal(format!("Password hashing failed: {e}")))
}

pub fn verify_password(password: &str, hash: &str) -> Result<bool, AppError> {
    let parsed = PasswordHash::new(hash)
        .map_err(|e| AppError::Internal(format!("Invalid stored password hash: {e}")))?;
    Ok(Argon2::default()
        .verify_password(password.as_bytes(), &parsed)
        .is_ok())
}

pub fn derive_kek(password: &str, salt: &[u8]) -> Result<[u8; 32], AppError> {
    let params = Params::new(19456, 2, 1, Some(32))
        .map_err(|e| AppError::Internal(format!("Argon2 params error: {e}")))?;
    let argon2 = Argon2::new(argon2::Algorithm::Argon2id, argon2::Version::V0x13, params);
    let mut out = [0u8; 32];
    argon2
        .hash_password_into(password.as_bytes(), salt, &mut out)
        .map_err(|e| AppError::Internal(format!("KDF failed: {e}")))?;
    Ok(out)
}

pub fn wrap_bytes(kek: &[u8; 32], plaintext: &[u8]) -> Result<(Vec<u8>, [u8; 12]), AppError> {
    let cipher = Aes256Gcm::new_from_slice(kek)
        .map_err(|e| AppError::Internal(format!("GCM init failed: {e}")))?;
    let nonce_bytes = random_bytes::<12>();
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(nonce, plaintext)
        .map_err(|e| AppError::Internal(format!("Byte wrap failed: {e}")))?;
    Ok((ciphertext, nonce_bytes))
}

pub fn unwrap_bytes(
    kek: &[u8; 32],
    wrapped: &[u8],
    nonce_bytes: &[u8],
) -> Result<Vec<u8>, AppError> {
    if nonce_bytes.len() != 12 {
        return Err(AppError::Forbidden("Invalid wrap nonce".to_string()));
    }
    let cipher = Aes256Gcm::new_from_slice(kek)
        .map_err(|e| AppError::Internal(format!("GCM init failed: {e}")))?;
    let nonce = Nonce::from_slice(nonce_bytes);
    cipher
        .decrypt(nonce, wrapped)
        .map_err(|_| AppError::Forbidden("Failed to unwrap encrypted secret".to_string()))
}

pub fn wrap_key(kek: &[u8; 32], key_to_wrap: &[u8; 32]) -> Result<(Vec<u8>, [u8; 12]), AppError> {
    wrap_bytes(kek, key_to_wrap.as_slice())
}

pub fn unwrap_key(
    kek: &[u8; 32],
    wrapped: &[u8],
    nonce_bytes: &[u8],
) -> Result<[u8; 32], AppError> {
    let plaintext = unwrap_bytes(kek, wrapped, nonce_bytes)?;
    plaintext
        .try_into()
        .map_err(|_| AppError::Forbidden("Unwrapped key has invalid length".to_string()))
}

pub fn seal_user_key_for_cookie(server_key: &str, user_key: &[u8; 32]) -> Result<String, AppError> {
    let kek = sha256_bytes(server_key.as_bytes());
    let (ct, nonce) = wrap_key(&kek, user_key)?;
    let mut combined = Vec::with_capacity(12 + ct.len());
    combined.extend_from_slice(&nonce);
    combined.extend_from_slice(&ct);
    Ok(URL_SAFE_NO_PAD.encode(combined))
}

pub fn unseal_user_key_from_cookie(
    server_key: &str,
    sealed: &str,
) -> Result<[u8; 32], AppError> {
    let raw = URL_SAFE_NO_PAD
        .decode(sealed)
        .map_err(|_| AppError::Unauthorized("Invalid session encryption cookie".to_string()))?;
    if raw.len() <= 12 {
        return Err(AppError::Unauthorized(
            "Malformed session encryption cookie".to_string(),
        ));
    }
    let (nonce, ct) = raw.split_at(12);
    let kek = sha256_bytes(server_key.as_bytes());
    unwrap_key(&kek, ct, nonce)
}

pub fn generate_share_token() -> String {
    let bytes = random_bytes::<32>();
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn share_kek(share_token: &str) -> [u8; 32] {
    sha256_bytes(share_token.as_bytes())
}

pub fn shared_acl_kek(server_key: &str, recipient_user_id: &str, file_id: &str) -> [u8; 32] {
    sha256_bytes(format!("tdrive-acl:{server_key}:{recipient_user_id}:{file_id}").as_bytes())
}

/// Derives the 256-bit Vault Sync Key from the Telegram Bot Token and Chat ID.
/// Never stored in MongoDB or exposed in links; requires knowing both secrets.
pub fn telegram_vault_kek(bot_token: &str, chat_id: &str) -> [u8; 32] {
    sha256_bytes(format!("tdrive-vault-sync-v1:{}:{}", bot_token.trim(), chat_id.trim()).as_bytes())
}

/// Derives an independent 16-byte IV for chunk `part_index` in `per-part-cbc` mode,
/// allowing chunks `0..N-1` to encrypt and upload in parallel in any order.
pub fn derive_part_iv(file_iv: &[u8; 16], part_index: u32) -> [u8; 16] {
    let mut input = Vec::with_capacity(15 + 16 + 4);
    input.extend_from_slice(b"tdrive-part-iv:");
    input.extend_from_slice(file_iv);
    input.extend_from_slice(&part_index.to_be_bytes());
    let digest = sha256_bytes(&input);
    let mut iv = [0u8; 16];
    iv.copy_from_slice(&digest[..16]);
    iv
}

/// Encrypts a plaintext slice for resumable chunked CBC continuity.
/// Intermediate chunks (`!is_eof`) must be 16-byte aligned and return the next chaining IV.
pub fn encrypt_cbc_slice(
    dek: &[u8; 32],
    iv: &[u8; 16],
    plaintext: &[u8],
    is_eof: bool,
) -> Result<(Vec<u8>, [u8; 16]), AppError> {
    if !is_eof {
        if plaintext.len() % 16 != 0 {
            return Err(AppError::BadRequest(
                "Intermediate upload chunk must be a multiple of 16 bytes".to_string(),
            ));
        }
        if plaintext.is_empty() {
            return Ok((Vec::new(), *iv));
        }
        let encryptor = Aes256CbcEnc::new_from_slices(dek, iv)
            .map_err(|e| AppError::Internal(format!("CBC init error: {e}")))?;
        let mut buf = plaintext.to_vec();
        let ct = encryptor
            .encrypt_padded_mut::<NoPadding>(&mut buf, plaintext.len())
            .map_err(|e| AppError::Internal(format!("CBC slice encrypt error: {e}")))?
            .to_vec();
        let next_iv: [u8; 16] = ct[ct.len() - 16..].try_into().unwrap();
        Ok((ct, next_iv))
    } else {
        let ct = encrypt_cbc_full(dek, iv, plaintext)?;
        Ok((ct, [0u8; 16]))
    }
}

/// Encrypts a full plaintext buffer with AES-256-CBC + PKCS7 padding.
pub fn encrypt_cbc_full(dek: &[u8; 32], iv: &[u8; 16], plaintext: &[u8]) -> Result<Vec<u8>, AppError> {
    let encryptor = Aes256CbcEnc::new_from_slices(dek, iv)
        .map_err(|e| AppError::Internal(format!("CBC init error: {e}")))?;
    let mut buf = vec![0u8; plaintext.len() + 16];
    buf[..plaintext.len()].copy_from_slice(plaintext);
    let ct = encryptor
        .encrypt_padded_mut::<Pkcs7>(&mut buf, plaintext.len())
        .map_err(|e| AppError::Internal(format!("CBC pad error: {e}")))?;
    Ok(ct.to_vec())
}

/// Decrypts a full ciphertext buffer with AES-256-CBC + PKCS7 padding.
pub fn decrypt_cbc_full(
    dek: &[u8; 32],
    iv: &[u8; 16],
    ciphertext: &[u8],
) -> Result<Vec<u8>, AppError> {
    let decryptor = Aes256CbcDec::new_from_slices(dek, iv)
        .map_err(|e| AppError::Internal(format!("CBC init error: {e}")))?;
    let mut buf = ciphertext.to_vec();
    let plain = decryptor
        .decrypt_padded_mut::<Pkcs7>(&mut buf)
        .map_err(|_| AppError::IntegrityMismatch("Decryption padding check failed".to_string()))?;
    Ok(plain.to_vec())
}

/// Decrypts a block-aligned ciphertext slice where `is_eof` controls PKCS7 unpadding vs raw blocks.
pub fn decrypt_cbc_slice(
    dek: &[u8; 32],
    iv: &[u8; 16],
    ciphertext: &[u8],
    is_eof: bool,
) -> Result<Vec<u8>, AppError> {
    if ciphertext.len() % 16 != 0 {
        return Err(AppError::IntegrityMismatch(
            "Ciphertext slice is not 16-byte aligned".to_string(),
        ));
    }
    let decryptor = Aes256CbcDec::new_from_slices(dek, iv)
        .map_err(|e| AppError::Internal(format!("CBC init error: {e}")))?;
    let mut buf = ciphertext.to_vec();
    if is_eof {
        let plain = decryptor
            .decrypt_padded_mut::<Pkcs7>(&mut buf)
            .map_err(|_| AppError::IntegrityMismatch("CBC EOF padding invalid".to_string()))?;
        Ok(plain.to_vec())
    } else {
        let plain = decryptor
            .decrypt_padded_mut::<NoPadding>(&mut buf)
            .map_err(|_| AppError::IntegrityMismatch("CBC block decryption failed".to_string()))?;
        Ok(plain.to_vec())
    }
}

/// Streaming AES-256-CBC encryptor that processes chunks incrementally with bounded RAM.
pub struct StreamingCbcEncryptor {
    dek: [u8; 32],
    next_iv: [u8; 16],
    pending: Vec<u8>,
}

impl StreamingCbcEncryptor {
    pub fn new(dek: [u8; 32], iv: [u8; 16]) -> Self {
        Self {
            dek,
            next_iv: iv,
            pending: Vec::with_capacity(64 * 1024),
        }
    }

    pub fn update(&mut self, data: &[u8]) -> Result<Vec<u8>, AppError> {
        self.pending.extend_from_slice(data);
        let full_blocks_len = (self.pending.len() / 16) * 16;
        if full_blocks_len == 0 {
            return Ok(Vec::new());
        }

        let mut block_buf = self.pending.drain(..full_blocks_len).collect::<Vec<u8>>();
        let encryptor = Aes256CbcEnc::new_from_slices(&self.dek, &self.next_iv)
            .map_err(|e| AppError::Internal(format!("CBC init error: {e}")))?;
        let out = encryptor
            .encrypt_padded_mut::<NoPadding>(&mut block_buf, full_blocks_len)
            .map_err(|e| AppError::Internal(format!("CBC encrypt error: {e}")))?
            .to_vec();

        if out.len() >= 16 {
            self.next_iv.copy_from_slice(&out[out.len() - 16..]);
        }
        Ok(out)
    }

    pub fn finalize(self) -> Result<Vec<u8>, AppError> {
        let encryptor = Aes256CbcEnc::new_from_slices(&self.dek, &self.next_iv)
            .map_err(|e| AppError::Internal(format!("CBC init error: {e}")))?;
        let msg_len = self.pending.len();
        let mut buf = vec![0u8; msg_len + 16];
        buf[..msg_len].copy_from_slice(&self.pending);
        let ct = encryptor
            .encrypt_padded_mut::<Pkcs7>(&mut buf, msg_len)
            .map_err(|e| AppError::Internal(format!("CBC pad finalize error: {e}")))?;
        Ok(ct.to_vec())
    }
}

/// Streaming AES-256-CBC decryptor that decrypts across part boundaries without buffering whole file.
pub struct StreamingCbcDecryptor {
    dek: [u8; 32],
    next_iv: [u8; 16],
    pending: Vec<u8>,
}

impl StreamingCbcDecryptor {
    pub fn new(dek: [u8; 32], iv: [u8; 16]) -> Self {
        Self {
            dek,
            next_iv: iv,
            pending: Vec::new(),
        }
    }

    /// Decrypts full blocks while keeping at least 16 bytes buffered until `finalize` so PKCS7 unpadding works cleanly.
    pub fn update(&mut self, ciphertext_chunk: &[u8]) -> Result<Vec<u8>, AppError> {
        self.pending.extend_from_slice(ciphertext_chunk);
        if self.pending.len() <= 16 {
            return Ok(Vec::new());
        }

        let process_len = ((self.pending.len() - 16) / 16) * 16;
        if process_len == 0 {
            return Ok(Vec::new());
        }

        let mut blocks = self.pending.drain(..process_len).collect::<Vec<u8>>();
        let last_ct_block: [u8; 16] = blocks[blocks.len() - 16..].try_into().unwrap();
        let decryptor = Aes256CbcDec::new_from_slices(&self.dek, &self.next_iv)
            .map_err(|e| AppError::Internal(format!("CBC init error: {e}")))?;
        let plain = decryptor
            .decrypt_padded_mut::<NoPadding>(&mut blocks)
            .map_err(|_| AppError::IntegrityMismatch("CBC stream decryption failed".to_string()))?
            .to_vec();
        self.next_iv = last_ct_block;
        Ok(plain)
    }

    pub fn finalize(mut self) -> Result<Vec<u8>, AppError> {
        if self.pending.len() % 16 != 0 || self.pending.is_empty() {
            return Err(AppError::IntegrityMismatch(
                "Final ciphertext block has invalid length".to_string(),
            ));
        }
        let decryptor = Aes256CbcDec::new_from_slices(&self.dek, &self.next_iv)
            .map_err(|e| AppError::Internal(format!("CBC init error: {e}")))?;
        let plain = decryptor
            .decrypt_padded_mut::<Pkcs7>(&mut self.pending)
            .map_err(|_| AppError::IntegrityMismatch("Invalid final PKCS7 padding".to_string()))?;
        Ok(plain.to_vec())
    }
}

/// Aligns a byte offset for CBC range decryption (same math as myDrive's fixStartChunkLength).
pub fn fix_start_chunk_length(offset: u64) -> u64 {
    if offset == 0 {
        0
    } else if offset % 16 == 0 {
        offset
    } else {
        (offset / 16) * 16
    }
}

pub fn fix_end_chunk_length(offset: u64, total_ciphertext_len: u64) -> u64 {
    let aligned = ((offset / 16) + 1) * 16;
    aligned.min(total_ciphertext_len)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn streaming_cbc_roundtrip_matches_full_and_across_parts() {
        let dek = random_bytes::<32>();
        let iv = random_bytes::<16>();
        let input: Vec<u8> = (0..100_003).map(|i| (i % 251) as u8).collect();

        let full_ct = encrypt_cbc_full(&dek, &iv, &input).unwrap();

        let mut enc = StreamingCbcEncryptor::new(dek, iv);
        let mut streamed_ct = Vec::new();
        for chunk in input.chunks(777) {
            streamed_ct.extend_from_slice(&enc.update(chunk).unwrap());
        }
        streamed_ct.extend_from_slice(&enc.finalize().unwrap());
        assert_eq!(full_ct, streamed_ct);

        let mut dec = StreamingCbcDecryptor::new(dek, iv);
        let mut plain = Vec::new();
        for chunk in streamed_ct.chunks(513) {
            plain.extend_from_slice(&dec.update(chunk).unwrap());
        }
        plain.extend_from_slice(&dec.finalize().unwrap());
        assert_eq!(input, plain);
    }

    #[test]
    fn user_key_wrap_and_share_dek_wrap_work() {
        let salt = random_bytes::<16>();
        let kek = derive_kek("super-secret-pass", &salt).unwrap();
        let user_key = random_bytes::<32>();
        let (wrapped_uk, uk_nonce) = wrap_key(&kek, &user_key).unwrap();
        let unwrapped_uk = unwrap_key(&kek, &wrapped_uk, &uk_nonce).unwrap();
        assert_eq!(user_key, unwrapped_uk);

        let file_dek = random_bytes::<32>();
        let share_tok = generate_share_token();
        let skek = share_kek(&share_tok);
        let (sw_dek, sw_nonce) = wrap_key(&skek, &file_dek).unwrap();
        let unwrapped_dek = unwrap_key(&skek, &sw_dek, &sw_nonce).unwrap();
        assert_eq!(file_dek, unwrapped_dek);
    }

    #[test]
    fn resumable_cbc_slice_matches_full_ciphertext() {
        let dek = random_bytes::<32>();
        let iv = random_bytes::<16>();
        let input: Vec<u8> = (0..100_003).map(|i| (i % 199) as u8).collect();
        let full_ct = encrypt_cbc_full(&dek, &iv, &input).unwrap();

        let split1 = 32_768; // 16-byte aligned
        let split2 = 65_536; // 16-byte aligned
        let (c1, iv1) = encrypt_cbc_slice(&dek, &iv, &input[..split1], false).unwrap();
        let (c2, iv2) = encrypt_cbc_slice(&dek, &iv1, &input[split1..split2], false).unwrap();
        let (c3, _) = encrypt_cbc_slice(&dek, &iv2, &input[split2..], true).unwrap();

        let mut combined = Vec::new();
        combined.extend_from_slice(&c1);
        combined.extend_from_slice(&c2);
        combined.extend_from_slice(&c3);
        assert_eq!(full_ct, combined);
    }

    #[test]
    fn per_part_cbc_out_of_order_roundtrip_matches() {
        let dek = random_bytes::<32>();
        let iv = random_bytes::<16>();
        let input: Vec<u8> = (0..131_085).map(|i| (i % 251) as u8).collect();
        let part_size = 65_536; // 16-byte aligned

        // Encrypt part 2, then part 0, then part 1 out-of-order using derive_part_iv
        let iv2 = derive_part_iv(&iv, 2);
        let (ct2, _) = encrypt_cbc_slice(&dek, &iv2, &input[2 * part_size..], true).unwrap();
        let iv0 = derive_part_iv(&iv, 0);
        let (ct0, _) = encrypt_cbc_slice(&dek, &iv0, &input[..part_size], false).unwrap();
        let iv1 = derive_part_iv(&iv, 1);
        let (ct1, _) =
            encrypt_cbc_slice(&dek, &iv1, &input[part_size..2 * part_size], false).unwrap();

        let mut plain = Vec::new();
        plain.extend_from_slice(&decrypt_cbc_slice(&dek, &iv0, &ct0, false).unwrap());
        plain.extend_from_slice(&decrypt_cbc_slice(&dek, &iv1, &ct1, false).unwrap());
        plain.extend_from_slice(&decrypt_cbc_slice(&dek, &iv2, &ct2, true).unwrap());
        assert_eq!(plain, input);
    }

    #[test]
    fn totp_rfc6238_roundtrip_works() {
        let sec = generate_totp_secret();
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs();
        let bytes = base32_decode(&sec).unwrap();
        let code = format!("{:06}", compute_totp_at(&bytes, now / 30));
        assert!(verify_totp_code(&sec, &code, 1));
        assert!(!verify_totp_code(&sec, "000000", 0) || code == "000000");
    }
}

const B32_ALPHABET: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

pub fn base32_encode(data: &[u8]) -> String {
    let mut out = String::new();
    let mut buf: u32 = 0;
    let mut bits: u8 = 0;
    for &b in data {
        buf = (buf << 8) | b as u32;
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            out.push(B32_ALPHABET[((buf >> bits) & 0x1F) as usize] as char);
        }
    }
    if bits > 0 {
        out.push(B32_ALPHABET[((buf << (5 - bits)) & 0x1F) as usize] as char);
    }
    out
}

pub fn base32_decode(s: &str) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut buf: u32 = 0;
    let mut bits: u8 = 0;
    for ch in s.bytes() {
        if ch == b'=' || ch == b' ' || ch == b'-' {
            continue;
        }
        let val = match ch.to_ascii_uppercase() {
            b'A'..=b'Z' => ch.to_ascii_uppercase() - b'A',
            b'2'..=b'7' => 26 + (ch - b'2'),
            _ => return None,
        };
        buf = (buf << 5) | val as u32;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xFF) as u8);
        }
    }
    Some(out)
}

fn sha1_digest(data: &[u8]) -> [u8; 20] {
    let mut h0: u32 = 0x67452301;
    let mut h1: u32 = 0xEFCDAB89;
    let mut h2: u32 = 0x98BADCFE;
    let mut h3: u32 = 0x10325476;
    let mut h4: u32 = 0xC3D2E1F0;
    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut msg = data.to_vec();
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());
    for chunk in msg.chunks_exact(64) {
        let mut w = [0u32; 80];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let (mut a, mut b, mut c, mut d, mut e) = (h0, h1, h2, h3, h4);
        for i in 0..80 {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5A827999),
                20..=39 => (b ^ c ^ d, 0x6ED9EBA1),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1BBCDC),
                _ => (b ^ c ^ d, 0xCA62C1D6),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(w[i]);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }
        h0 = h0.wrapping_add(a);
        h1 = h1.wrapping_add(b);
        h2 = h2.wrapping_add(c);
        h3 = h3.wrapping_add(d);
        h4 = h4.wrapping_add(e);
    }
    let mut out = [0u8; 20];
    for (i, h) in [h0, h1, h2, h3, h4].iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&h.to_be_bytes());
    }
    out
}

fn hmac_sha1(key: &[u8], msg: &[u8]) -> [u8; 20] {
    let mut k_block = [0u8; 64];
    if key.len() > 64 {
        let kh = sha1_digest(key);
        k_block[..20].copy_from_slice(&kh);
    } else {
        k_block[..key.len()].copy_from_slice(key);
    }
    let mut ipad = [0x36u8; 64];
    let mut opad = [0x5Cu8; 64];
    for i in 0..64 {
        ipad[i] ^= k_block[i];
        opad[i] ^= k_block[i];
    }
    let mut inner = Vec::with_capacity(64 + msg.len());
    inner.extend_from_slice(&ipad);
    inner.extend_from_slice(msg);
    let inner_hash = sha1_digest(&inner);
    let mut outer = Vec::with_capacity(64 + 20);
    outer.extend_from_slice(&opad);
    outer.extend_from_slice(&inner_hash);
    sha1_digest(&outer)
}

pub fn generate_totp_secret() -> String {
    let raw = random_bytes::<20>();
    base32_encode(&raw)
}

pub fn compute_totp_at(secret_bytes: &[u8], counter: u64) -> u32 {
    let mac = hmac_sha1(secret_bytes, &counter.to_be_bytes());
    let offset = (mac[19] & 0x0F) as usize;
    let bin = ((mac[offset] as u32 & 0x7F) << 24)
        | ((mac[offset + 1] as u32) << 16)
        | ((mac[offset + 2] as u32) << 8)
        | (mac[offset + 3] as u32);
    bin % 1_000_000
}

pub fn verify_totp_code(secret_b32: &str, code: &str, window_steps: i64) -> bool {
    let clean: String = code.chars().filter(|c| c.is_ascii_digit()).collect();
    if clean.len() != 6 {
        return false;
    }
    let Ok(input_num) = clean.parse::<u32>() else {
        return false;
    };
    let Some(secret_bytes) = base32_decode(secret_b32) else {
        return false;
    };
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let step = (now / 30) as i64;
    let mut matched = false;
    for delta in -window_steps..=window_steps {
        let s = step + delta;
        if s >= 0 && compute_totp_at(&secret_bytes, s as u64) == input_num {
            matched = true;
        }
    }
    matched
}
