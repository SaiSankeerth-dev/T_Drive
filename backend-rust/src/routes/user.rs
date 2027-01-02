use axum::{
    extract::State,
    http::HeaderMap,
    routing::{get, patch, post},
    Json, Router,
};
use axum_extra::extract::CookieJar;
use bson::{doc, oid::ObjectId, Binary, DateTime};
use futures_util::TryStreamExt;
use serde::{Deserialize, Serialize};

use crate::{
    crypto::{
        derive_kek, generate_totp_secret, hash_password, random_bytes, seal_user_key_for_cookie,
        sha256_hex, unwrap_key, verify_password, verify_totp_code, wrap_key,
    },
    db::AppState,
    error::AppError,
    middleware::auth::{
        build_access_and_key_cookies, build_auth_cookies, clear_auth_cookies, sign_access_token,
        sign_refresh_token, verify_refresh_token, AuthUser, AuthUserWithKey, COOKIE_REFRESH_TOKEN,
    },
    models::{PasswordResetTokenDoc, RefreshTokenEntry, UserDoc, UserPublicDto},
};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/user-service/user", get(get_user))
        .route("/user-service/user-detailed", get(get_user_detailed))
        .route("/user-service/create", post(create_user))
        .route("/user-service/login", post(login))
        .route("/user-service/guest-session", post(guest_session))
        .route("/user-service/logout", post(logout))
        .route("/user-service/logout-all", post(logout_all))
        .route("/user-service/get-token", post(refresh_token))
        .route("/user-service/change-password", patch(change_password))
        .route("/user-service/preferences", patch(update_preferences))
        .route("/user-service/2fa/setup", post(setup_2fa))
        .route("/user-service/2fa/verify", post(verify_2fa))
        .route("/user-service/2fa/disable", post(disable_2fa))
        .route("/user-service/forgot-password", post(forgot_password))
        .route("/user-service/reset-password", post(reset_password))
}

#[derive(Deserialize)]
struct AuthCredsBody {
    email: String,
    password: String,
    #[serde(rename = "totpCode")]
    totp_code: Option<String>,
    #[serde(rename = "recoveryCode")]
    recovery_code: Option<String>,
}

#[derive(Deserialize)]
struct ChangePasswordBody {
    #[serde(rename = "oldPassword")]
    old_password: String,
    #[serde(rename = "newPassword")]
    new_password: String,
}

#[derive(Serialize)]
struct AuthResponse {
    user: UserPublicDto,
    #[serde(rename = "accessToken")]
    access_token: String,
}

#[derive(Serialize)]
struct UserDetailedResponse {
    user: UserPublicDto,
    #[serde(rename = "storageUsedBytes")]
    storage_used_bytes: u64,
    #[serde(rename = "encryptedStorageBytes")]
    encrypted_storage_bytes: u64,
    #[serde(rename = "fileCount")]
    file_count: u64,
    #[serde(rename = "telegramConfigured")]
    telegram_configured: bool,
    #[serde(rename = "storageLabel")]
    storage_label: &'static str,
}

fn validate_email_password(email: &str, password: &str) -> Result<String, AppError> {
    let trimmed = email.trim().to_ascii_lowercase();
    if trimmed.len() < 3 || trimmed.len() > 320 || !trimmed.contains('@') || !trimmed.contains('.')
    {
        return Err(AppError::BadRequest("Invalid email address".to_string()));
    }
    if password.len() < 6 || password.len() > 256 {
        return Err(AppError::BadRequest(
            "Password must be between 6 and 256 characters".to_string(),
        ));
    }
    Ok(trimmed)
}

fn extract_uuid_header(headers: &HeaderMap) -> String {
    headers
        .get("uuid")
        .and_then(|v| v.to_str().ok())
        .filter(|v| !v.is_empty())
        .unwrap_or("unknown")
        .chars()
        .take(128)
        .collect()
}

fn extract_client_key(headers: &HeaderMap) -> String {
    headers
        .get("x-forwarded-for")
        .or_else(|| headers.get("x-real-ip"))
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(',').next())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("local")
        .chars()
        .take(64)
        .collect()
}

async fn create_user(
    State(state): State<AppState>,
    headers: HeaderMap,
    jar: CookieJar,
    Json(body): Json<AuthCredsBody>,
) -> Result<(CookieJar, Json<AuthResponse>), AppError> {
    if state.config.block_create_account {
        return Err(AppError::Forbidden(
            "Account creation is disabled by server configuration".to_string(),
        ));
    }

    let email = validate_email_password(&body.email, &body.password)?;
    let client_ip = extract_client_key(&headers);
    let create_rl_key = format!("create_acct:{client_ip}");
    state.check_rate_limit(&create_rl_key, 20, 60).await?;
    state.record_failed_attempt(&create_rl_key, 60).await;

    if state
        .users()
        .find_one(doc! { "email": &email })
        .await?
        .is_some()
    {
        return Err(AppError::Conflict("Email already registered".to_string()));
    }

    let password_hash = hash_password(&body.password)?;
    let kdf_salt = random_bytes::<16>();
    let user_key = random_bytes::<32>();
    let kek = derive_kek(&body.password, &kdf_salt)?;
    let (wrapped_uk, wrapped_uk_nonce) = wrap_key(&kek, &user_key)?;

    let user_id = ObjectId::new();
    let user_id_hex = user_id.to_hex();
    let req_uuid = extract_uuid_header(&headers);
    let now_ms = chrono::Utc::now().timestamp_millis();

    let access_token =
        sign_access_token(&state.config.password_access, &user_id_hex, &email, 0)?;
    let refresh_token =
        sign_refresh_token(&state.config.password_refresh, &user_id_hex, &req_uuid, now_ms)?;

    let now = DateTime::now();
    let user_doc = UserDoc {
        id: user_id,
        email: email.clone(),
        password_hash,
        kdf_salt: Binary {
            subtype: bson::spec::BinarySubtype::Generic,
            bytes: kdf_salt.to_vec(),
        },
        wrapped_user_key: Binary {
            subtype: bson::spec::BinarySubtype::Generic,
            bytes: wrapped_uk,
        },
        wrapped_user_key_nonce: Binary {
            subtype: bson::spec::BinarySubtype::Generic,
            bytes: wrapped_uk_nonce.to_vec(),
        },
        telegram_config: None,
        tokens: vec![RefreshTokenEntry {
            uuid: req_uuid,
            token_hash: sha256_hex(refresh_token.as_bytes()),
            time: now_ms,
        }],
        temp_tokens: vec![],
        token_version: 0,
        email_notifications: false,
        preferred_language: None,
        email_verified: false,
        totp_enabled: false,
        totp_secret: None,
        totp_recovery_hashes: vec![],
        telegram_bot_update_offset: 0,
        created_at: now,
        updated_at: now,
    };

    state.users().insert_one(&user_doc).await?;

    let sealed_key = seal_user_key_for_cookie(&state.config.server_key, &user_key)?;
    let (c_access, c_refresh, c_key) = build_auth_cookies(
        access_token.clone(),
        refresh_token,
        sealed_key,
        state.config.secure_cookies,
    );
    let jar = jar.add(c_access).add(c_refresh).add(c_key);

    Ok((
        jar,
        Json(AuthResponse {
            user: UserPublicDto::from(&user_doc),
            access_token,
        }),
    ))
}

async fn guest_session(
    State(state): State<AppState>,
    headers: HeaderMap,
    jar: CookieJar,
) -> Result<(CookieJar, Json<AuthResponse>), AppError> {
    let email = "vault@tdrive.local".to_string();
    let req_uuid = extract_uuid_header(&headers);
    let now_ms = chrono::Utc::now().timestamp_millis();
    let user_key: [u8; 32] = {
        use sha2::{Digest, Sha256};
        let mut h = Sha256::new();
        h.update(b"tdrive-guest-vault-key:");
        h.update(state.config.server_key.as_bytes());
        h.finalize().into()
    };

    let existing = state.users().find_one(doc! { "email": &email }).await?;
    let user_doc = if let Some(u) = existing {
        u
    } else {
        let rand_pass = hex::encode(random_bytes::<24>());
        let password_hash = hash_password(&rand_pass)?;
        let kdf_salt = random_bytes::<16>();
        let kek = derive_kek(&rand_pass, &kdf_salt)?;
        let (wrapped_uk, wrapped_uk_nonce) = wrap_key(&kek, &user_key)?;
        let now = DateTime::now();
        let doc = UserDoc {
            id: ObjectId::new(),
            email: email.clone(),
            password_hash,
            kdf_salt: Binary {
                subtype: bson::spec::BinarySubtype::Generic,
                bytes: kdf_salt.to_vec(),
            },
            wrapped_user_key: Binary {
                subtype: bson::spec::BinarySubtype::Generic,
                bytes: wrapped_uk,
            },
            wrapped_user_key_nonce: Binary {
                subtype: bson::spec::BinarySubtype::Generic,
                bytes: wrapped_uk_nonce.to_vec(),
            },
            telegram_config: None,
            tokens: vec![],
            temp_tokens: vec![],
            token_version: 0,
            email_notifications: false,
            preferred_language: None,
            email_verified: true,
            totp_enabled: false,
            totp_secret: None,
            totp_recovery_hashes: vec![],
            telegram_bot_update_offset: 0,
            created_at: now,
            updated_at: now,
        };
        let _ = state.users().insert_one(&doc).await;
        state
            .users()
            .find_one(doc! { "email": &email })
            .await?
            .unwrap_or(doc)
    };

    let user_id_hex = user_doc.id.to_hex();
    let access_token = sign_access_token(
        &state.config.password_access,
        &user_id_hex,
        &user_doc.email,
        user_doc.token_version,
    )?;
    let refresh_token =
        sign_refresh_token(&state.config.password_refresh, &user_id_hex, &req_uuid, now_ms)?;
    let entry = RefreshTokenEntry {
        uuid: req_uuid,
        token_hash: sha256_hex(refresh_token.as_bytes()),
        time: now_ms,
    };
    let _ = state
        .users()
        .update_one(
            doc! { "_id": user_doc.id },
            doc! {
                "$push": { "tokens": bson::to_bson(&entry).map_err(|e| AppError::Internal(e.to_string()))? },
                "$set": { "updatedAt": DateTime::now() }
            },
        )
        .await;

    let sealed_key = seal_user_key_for_cookie(&state.config.server_key, &user_key)?;
    let (c_access, c_refresh, c_key) = build_auth_cookies(
        access_token.clone(),
        refresh_token,
        sealed_key,
        state.config.secure_cookies,
    );
    let jar = jar.add(c_access).add(c_refresh).add(c_key);

    Ok((
        jar,
        Json(AuthResponse {
            user: UserPublicDto::from(&user_doc),
            access_token,
        }),
    ))
}

async fn login(
    State(state): State<AppState>,
    headers: HeaderMap,
    jar: CookieJar,
    Json(body): Json<AuthCredsBody>,
) -> Result<(CookieJar, Json<serde_json::Value>), AppError> {
    let email = validate_email_password(&body.email, &body.password)?;
    let rl_key = format!("login:{email}");
    let ip_rl_key = format!("login_ip:{}", extract_client_key(&headers));
    state.check_rate_limit(&rl_key, 10, 60).await?;
    state.check_rate_limit(&ip_rl_key, 30, 60).await?;

    let user = match state.users().find_one(doc! { "email": &email }).await? {
        Some(u) => u,
        None => {
            state.record_failed_attempt(&rl_key, 60).await;
            state.record_failed_attempt(&ip_rl_key, 60).await;
            return Err(AppError::Unauthorized("Invalid email or password".to_string()));
        }
    };

    if !verify_password(&body.password, &user.password_hash)? {
        state.record_failed_attempt(&rl_key, 60).await;
        state.record_failed_attempt(&ip_rl_key, 60).await;
        return Err(AppError::Unauthorized(
            "Invalid email or password".to_string(),
        ));
    }

    if user.totp_enabled {
        let totp_input = body.totp_code.as_deref().map(str::trim).unwrap_or("");
        let rec_input = body.recovery_code.as_deref().map(str::trim).unwrap_or("");
        if totp_input.is_empty() && rec_input.is_empty() {
            return Ok((
                jar,
                Json(serde_json::json!({
                    "requires2fa": true,
                    "email": &email,
                })),
            ));
        }
        let mut verified_2fa = false;
        if !totp_input.is_empty() {
            if let Some(ref sec) = user.totp_secret {
                if verify_totp_code(sec, totp_input, 1) {
                    verified_2fa = true;
                }
            }
        }
        if !verified_2fa && !rec_input.is_empty() {
            let rec_hash = sha256_hex(rec_input.to_ascii_uppercase().as_bytes());
            if user.totp_recovery_hashes.contains(&rec_hash) {
                verified_2fa = true;
                let _ = state
                    .users()
                    .update_one(
                        doc! { "_id": user.id },
                        doc! { "$pull": { "totpRecoveryHashes": &rec_hash } },
                    )
                    .await;
            }
        }
        if !verified_2fa {
            state.record_failed_attempt(&rl_key, 60).await;
            state.record_failed_attempt(&ip_rl_key, 60).await;
            return Err(AppError::Unauthorized(
                "Invalid 2FA authenticator or recovery code".to_string(),
            ));
        }
    }

    state.clear_rate_limit(&rl_key).await;
    state.clear_rate_limit(&ip_rl_key).await;

    let kek = derive_kek(&body.password, &user.kdf_salt.bytes)?;
    let user_key = unwrap_key(
        &kek,
        &user.wrapped_user_key.bytes,
        &user.wrapped_user_key_nonce.bytes,
    )?;

    let user_id_hex = user.id.to_hex();
    let req_uuid = extract_uuid_header(&headers);
    let now_ms = chrono::Utc::now().timestamp_millis();

    let access_token = sign_access_token(
        &state.config.password_access,
        &user_id_hex,
        &email,
        user.token_version,
    )?;
    let refresh_token =
        sign_refresh_token(&state.config.password_refresh, &user_id_hex, &req_uuid, now_ms)?;
    let entry = RefreshTokenEntry {
        uuid: req_uuid,
        token_hash: sha256_hex(refresh_token.as_bytes()),
        time: now_ms,
    };

    state
        .users()
        .update_one(
            doc! { "_id": user.id },
            doc! {
                "$push": { "tokens": bson::to_bson(&entry).unwrap() },
                "$set": { "updatedAt": DateTime::now() }
            },
        )
        .await?;

    let sealed_key = seal_user_key_for_cookie(&state.config.server_key, &user_key)?;
    let (c_access, c_refresh, c_key) = build_auth_cookies(
        access_token.clone(),
        refresh_token,
        sealed_key,
        state.config.secure_cookies,
    );
    let jar = jar.add(c_access).add(c_refresh).add(c_key);

    Ok((
        jar,
        Json(serde_json::json!({
            "user": UserPublicDto::from(&user),
            "accessToken": access_token,
        })),
    ))
}

async fn get_user(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<UserPublicDto>, AppError> {
    let oid = ObjectId::parse_str(&auth.user_id)?;
    let user = state
        .users()
        .find_one(doc! { "_id": oid })
        .await?
        .ok_or_else(|| AppError::NotFound("User not found".to_string()))?;
    Ok(Json(UserPublicDto::from(&user)))
}

async fn get_user_detailed(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<UserDetailedResponse>, AppError> {
    let oid = ObjectId::parse_str(&auth.user_id)?;
    let user = state
        .users()
        .find_one(doc! { "_id": oid })
        .await?
        .ok_or_else(|| AppError::NotFound("User not found".to_string()))?;

    let mut cursor = state
        .files()
        .find(doc! { "metadata.owner": &auth.user_id })
        .await?;

    let mut plain_total: u64 = 0;
    let mut enc_total: u64 = 0;
    let mut count: u64 = 0;

    while let Some(file) = cursor.try_next().await? {
        plain_total += file.metadata.size;
        enc_total += file.length;
        count += 1;
    }

    Ok(Json(UserDetailedResponse {
        user: UserPublicDto::from(&user),
        storage_used_bytes: plain_total,
        encrypted_storage_bytes: enc_total,
        file_count: count,
        telegram_configured: user.telegram_config.is_some()
            || state.config.telegram_credentials().is_some(),
        storage_label: "Stored free on Telegram",
    }))
}

async fn refresh_token(
    State(state): State<AppState>,
    jar: CookieJar,
) -> Result<(CookieJar, Json<AuthResponse>), AppError> {
    let rt = jar
        .get(COOKIE_REFRESH_TOKEN)
        .map(|c| c.value().to_string())
        .filter(|v| !v.is_empty())
        .ok_or_else(|| AppError::Unauthorized("Missing refresh token".to_string()))?;

    let claims = verify_refresh_token(&state.config.password_refresh, &rt)?;
    let oid = ObjectId::parse_str(&claims.sub)?;
    let token_hash = sha256_hex(rt.as_bytes());

    let user = state
        .users()
        .find_one(doc! { "_id": oid, "tokens.token_hash": &token_hash })
        .await?
        .ok_or_else(|| AppError::Unauthorized("Refresh token revoked".to_string()))?;

    let access_token = sign_access_token(
        &state.config.password_access,
        &claims.sub,
        &user.email,
        user.token_version,
    )?;
    let c_access = cookie::Cookie::build((crate::middleware::auth::COOKIE_ACCESS_TOKEN, access_token.clone()))
        .path("/")
        .http_only(true)
        .same_site(cookie::SameSite::Lax)
        .secure(state.config.secure_cookies)
        .max_age(cookie::time::Duration::minutes(21))
        .build();

    let jar = jar.add(c_access);
    Ok((
        jar,
        Json(AuthResponse {
            user: UserPublicDto::from(&user),
            access_token,
        }),
    ))
}

async fn logout(
    State(state): State<AppState>,
    jar: CookieJar,
) -> Result<(CookieJar, Json<serde_json::Value>), AppError> {
    if let Some(rt) = jar.get(COOKIE_REFRESH_TOKEN).map(|c| c.value().to_string()) {
        if !rt.is_empty() {
            if let Ok(claims) = verify_refresh_token(&state.config.password_refresh, &rt) {
                if let Ok(oid) = ObjectId::parse_str(&claims.sub) {
                    let hash = sha256_hex(rt.as_bytes());
                    let _ = state
                        .users()
                        .update_one(
                            doc! { "_id": oid },
                            doc! { "$pull": { "tokens": { "token_hash": hash } } },
                        )
                        .await;
                }
            }
        }
    }

    let (c1, c2, c3) = clear_auth_cookies(state.config.secure_cookies);
    Ok((jar.add(c1).add(c2).add(c3), Json(serde_json::json!({ "ok": true }))))
}

async fn logout_all(
    State(state): State<AppState>,
    auth: AuthUser,
    jar: CookieJar,
) -> Result<(CookieJar, Json<serde_json::Value>), AppError> {
    let oid = ObjectId::parse_str(&auth.user_id)?;
    let updated = state
        .users()
        .find_one_and_update(
            doc! { "_id": oid },
            doc! {
                "$set": { "tokens": [], "updatedAt": DateTime::now() },
                "$inc": { "tokenVersion": 1i64 }
            },
        )
        .return_document(mongodb::options::ReturnDocument::After)
        .await?;
    if let Some(u) = updated {
        state
            .set_token_version_cache(&auth.user_id, u.token_version)
            .await;
    }
    let (c1, c2, c3) = clear_auth_cookies(state.config.secure_cookies);
    Ok((jar.add(c1).add(c2).add(c3), Json(serde_json::json!({ "ok": true }))))
}

async fn change_password(
    State(state): State<AppState>,
    auth: AuthUserWithKey,
    jar: CookieJar,
    Json(body): Json<ChangePasswordBody>,
) -> Result<(CookieJar, Json<serde_json::Value>), AppError> {
    if body.new_password.len() < 6 || body.new_password.len() > 256 {
        return Err(AppError::BadRequest(
            "New password must be between 6 and 256 characters".to_string(),
        ));
    }
    let rl_key = format!("pw_change:{}", auth.user_id);
    state.check_rate_limit(&rl_key, 10, 60).await?;

    let oid = ObjectId::parse_str(&auth.user_id)?;
    let user = state
        .users()
        .find_one(doc! { "_id": oid })
        .await?
        .ok_or_else(|| AppError::NotFound("User not found".to_string()))?;

    if !verify_password(&body.old_password, &user.password_hash)? {
        state.record_failed_attempt(&rl_key, 60).await;
        return Err(AppError::Unauthorized("Current password is incorrect".to_string()));
    }
    state.clear_rate_limit(&rl_key).await;

    // Re-wrap the existing userKey with a new Argon2id KEK derived from the new password
    // so existing files in Telegram remain decryptable without re-uploading!
    let new_salt = random_bytes::<16>();
    let new_kek = derive_kek(&body.new_password, &new_salt)?;
    let (wrapped_uk, wrapped_uk_nonce) = wrap_key(&new_kek, &auth.user_key)?;
    let new_password_hash = hash_password(&body.new_password)?;

    let updated = state
        .users()
        .find_one_and_update(
            doc! { "_id": oid },
            doc! {
                "$set": {
                    "passwordHash": new_password_hash,
                    "kdfSalt": Binary { subtype: bson::spec::BinarySubtype::Generic, bytes: new_salt.to_vec() },
                    "wrappedUserKey": Binary { subtype: bson::spec::BinarySubtype::Generic, bytes: wrapped_uk },
                    "wrappedUserKeyNonce": Binary { subtype: bson::spec::BinarySubtype::Generic, bytes: wrapped_uk_nonce.to_vec() },
                    "tokens": [],
                    "updatedAt": DateTime::now(),
                },
                "$inc": { "tokenVersion": 1i64 }
            },
        )
        .return_document(mongodb::options::ReturnDocument::After)
        .await?;

    let new_tv = updated
        .as_ref()
        .map(|u| u.token_version)
        .unwrap_or(user.token_version + 1);
    state.set_token_version_cache(&auth.user_id, new_tv).await;

    let access_token = sign_access_token(
        &state.config.password_access,
        &auth.user_id,
        &auth.email,
        new_tv,
    )?;
    let (c_access, c_key) = build_access_and_key_cookies(
        &state.config.server_key,
        access_token,
        &auth.user_key,
        state.config.secure_cookies,
    )?;
    let jar = jar.add(c_access).add(c_key);

    Ok((jar, Json(serde_json::json!({ "ok": true }))))
}

#[derive(Deserialize)]
struct UpdatePrefsBody {
    #[serde(rename = "emailNotifications")]
    email_notifications: Option<bool>,
    #[serde(rename = "preferredLanguage")]
    preferred_language: Option<String>,
}

async fn update_preferences(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<UpdatePrefsBody>,
) -> Result<Json<UserPublicDto>, AppError> {
    let oid = ObjectId::parse_str(&auth.user_id)?;
    let mut set_doc = doc! { "updatedAt": DateTime::now() };
    if let Some(v) = body.email_notifications {
        set_doc.insert("emailNotifications", v);
    }
    if let Some(ref lang) = body.preferred_language {
        let clean = lang.trim().to_ascii_lowercase();
        if !matches!(clean.as_str(), "en" | "es" | "fr" | "de" | "hi") {
            return Err(AppError::BadRequest("Unsupported language code".to_string()));
        }
        set_doc.insert("preferredLanguage", clean);
    }
    let updated = state
        .users()
        .find_one_and_update(doc! { "_id": oid }, doc! { "$set": set_doc })
        .return_document(mongodb::options::ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::NotFound("User not found".to_string()))?;
    Ok(Json(UserPublicDto::from(&updated)))
}

async fn setup_2fa(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<serde_json::Value>, AppError> {
    let oid = ObjectId::parse_str(&auth.user_id)?;
    let user = state
        .users()
        .find_one(doc! { "_id": oid })
        .await?
        .ok_or_else(|| AppError::NotFound("User not found".to_string()))?;
    if user.totp_enabled {
        return Err(AppError::BadRequest(
            "2FA is already enabled on this account".to_string(),
        ));
    }
    let secret = generate_totp_secret();
    let mut recovery_codes = Vec::with_capacity(8);
    let mut recovery_hashes = Vec::with_capacity(8);
    for _ in 0..8 {
        let code_raw = hex::encode(random_bytes::<5>()).to_ascii_uppercase();
        let code = format!("{}-{}", &code_raw[..5], &code_raw[5..]);
        recovery_hashes.push(sha256_hex(code.as_bytes()));
        recovery_codes.push(code);
    }

    state
        .users()
        .update_one(
            doc! { "_id": oid },
            doc! {
                "$set": {
                    "totpSecret": &secret,
                    "totpRecoveryHashes": &recovery_hashes,
                    "updatedAt": DateTime::now(),
                }
            },
        )
        .await?;

    let issuer = "T-Drive";
    let raw_label = format!("{issuer}:{}", user.email);
    let label = urlencoding::encode(&raw_label);
    let otpauth_url = format!(
        "otpauth://totp/{label}?secret={secret}&issuer={}&algorithm=SHA1&digits=6&period=30",
        urlencoding::encode(issuer)
    );

    Ok(Json(serde_json::json!({
        "secret": secret,
        "otpauthUrl": otpauth_url,
        "recoveryCodes": recovery_codes,
    })))
}

#[derive(Deserialize)]
struct Verify2faBody {
    code: String,
}

async fn verify_2fa(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<Verify2faBody>,
) -> Result<Json<UserPublicDto>, AppError> {
    let oid = ObjectId::parse_str(&auth.user_id)?;
    let user = state
        .users()
        .find_one(doc! { "_id": oid })
        .await?
        .ok_or_else(|| AppError::NotFound("User not found".to_string()))?;
    let Some(ref secret) = user.totp_secret else {
        return Err(AppError::BadRequest(
            "Run 2FA setup first before verifying a code".to_string(),
        ));
    };
    if !verify_totp_code(secret, body.code.trim(), 1) {
        return Err(AppError::BadRequest(
            "Invalid 6-digit authenticator code".to_string(),
        ));
    }
    let updated = state
        .users()
        .find_one_and_update(
            doc! { "_id": oid },
            doc! { "$set": { "totpEnabled": true, "updatedAt": DateTime::now() } },
        )
        .return_document(mongodb::options::ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::NotFound("User not found".to_string()))?;
    Ok(Json(UserPublicDto::from(&updated)))
}

#[derive(Deserialize)]
struct Disable2faBody {
    password: String,
    code: String,
}

async fn disable_2fa(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<Disable2faBody>,
) -> Result<Json<UserPublicDto>, AppError> {
    let oid = ObjectId::parse_str(&auth.user_id)?;
    let user = state
        .users()
        .find_one(doc! { "_id": oid })
        .await?
        .ok_or_else(|| AppError::NotFound("User not found".to_string()))?;
    if !verify_password(&body.password, &user.password_hash)? {
        return Err(AppError::Unauthorized("Incorrect password".to_string()));
    }
    let trimmed = body.code.trim();
    let totp_ok = user
        .totp_secret
        .as_deref()
        .map(|s| verify_totp_code(s, trimmed, 1))
        .unwrap_or(false);
    let rec_hash = sha256_hex(trimmed.to_ascii_uppercase().as_bytes());
    let rec_ok = user.totp_recovery_hashes.contains(&rec_hash);
    if !totp_ok && !rec_ok {
        return Err(AppError::Unauthorized(
            "Invalid 2FA or recovery code".to_string(),
        ));
    }
    let updated = state
        .users()
        .find_one_and_update(
            doc! { "_id": oid },
            doc! {
                "$set": {
                    "totpEnabled": false,
                    "totpSecret": bson::Bson::Null,
                    "totpRecoveryHashes": Vec::<String>::new(),
                    "updatedAt": DateTime::now(),
                }
            },
        )
        .return_document(mongodb::options::ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::NotFound("User not found".to_string()))?;
    Ok(Json(UserPublicDto::from(&updated)))
}

#[derive(Deserialize)]
struct ForgotPasswordBody {
    email: String,
}

async fn forgot_password(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<ForgotPasswordBody>,
) -> Result<Json<serde_json::Value>, AppError> {
    let email = body.email.trim().to_ascii_lowercase();
    let rl_key = format!("forgot:{}", extract_client_key(&headers));
    state.check_rate_limit(&rl_key, 10, 60).await?;
    state.record_failed_attempt(&rl_key, 60).await;

    let Some(user) = state.users().find_one(doc! { "email": &email }).await? else {
        return Ok(Json(serde_json::json!({
            "ok": true,
            "message": "If an account exists for that email, a reset token has been generated."
        })));
    };

    let raw_token = hex::encode(random_bytes::<20>());
    let token_hash = sha256_hex(raw_token.as_bytes());
    let expires_at = DateTime::from_millis(chrono::Utc::now().timestamp_millis() + 30 * 60 * 1000);
    let doc_row = PasswordResetTokenDoc {
        id: ObjectId::new(),
        user_id: user.id.to_hex(),
        email: user.email,
        token_hash,
        expires_at,
        used: false,
        created_at: DateTime::now(),
    };
    state.password_resets().insert_one(&doc_row).await?;

    Ok(Json(serde_json::json!({
        "ok": true,
        "message": "Reset token generated (valid for 30 minutes). Because this self-hosted instance has no external SMTP server, enter this token in the Reset Password form.",
        "resetToken": raw_token,
    })))
}

#[derive(Deserialize)]
struct ResetPasswordBody {
    email: String,
    token: String,
    #[serde(rename = "newPassword")]
    new_password: String,
}

async fn reset_password(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<ResetPasswordBody>,
) -> Result<Json<serde_json::Value>, AppError> {
    let email = validate_email_password(&body.email, &body.new_password)?;
    let rl_key = format!("reset:{}", extract_client_key(&headers));
    state.check_rate_limit(&rl_key, 10, 60).await?;
    state.record_failed_attempt(&rl_key, 60).await;

    let token_hash = sha256_hex(body.token.trim().as_bytes());
    let now = DateTime::now();
    let Some(tok) = state
        .password_resets()
        .find_one(doc! {
            "email": &email,
            "tokenHash": &token_hash,
            "used": false,
            "expiresAt": { "$gt": now },
        })
        .await?
    else {
        return Err(AppError::BadRequest(
            "Invalid or expired password reset token".to_string(),
        ));
    };

    let oid = ObjectId::parse_str(&tok.user_id)?;
    let new_hash = hash_password(&body.new_password)?;
    let new_salt = random_bytes::<16>();
    let new_kek = derive_kek(&body.new_password, &new_salt)?;
    let new_user_key = random_bytes::<32>();
    let (wrapped_uk, wrapped_uk_nonce) = wrap_key(&new_kek, &new_user_key)?;

    let updated = state
        .users()
        .find_one_and_update(
            doc! { "_id": oid },
            doc! {
                "$set": {
                    "passwordHash": new_hash,
                    "kdfSalt": Binary { subtype: bson::spec::BinarySubtype::Generic, bytes: new_salt.to_vec() },
                    "wrappedUserKey": Binary { subtype: bson::spec::BinarySubtype::Generic, bytes: wrapped_uk },
                    "wrappedUserKeyNonce": Binary { subtype: bson::spec::BinarySubtype::Generic, bytes: wrapped_uk_nonce.to_vec() },
                    "tokens": Vec::<bson::Bson>::new(),
                    "updatedAt": DateTime::now(),
                },
                "$inc": { "tokenVersion": 1i64 }
            },
        )
        .return_document(mongodb::options::ReturnDocument::After)
        .await?
        .ok_or_else(|| AppError::NotFound("User not found".to_string()))?;

    state
        .set_token_version_cache(&updated.id.to_hex(), updated.token_version)
        .await;
    state
        .password_resets()
        .update_one(doc! { "_id": tok.id }, doc! { "$set": { "used": true } })
        .await?;

    Ok(Json(serde_json::json!({
        "ok": true,
        "message": "Password has been reset. You can now sign in with your new password."
    })))
}
