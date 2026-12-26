use async_trait::async_trait;
use axum::{
    extract::FromRequestParts,
    http::{header, request::Parts},
};
use axum_extra::extract::CookieJar;
use cookie::{Cookie, SameSite};
use jsonwebtoken::{decode, encode, DecodingKey, EncodingKey, Header, Validation};
use serde::{Deserialize, Serialize};

use crate::{
    crypto::{seal_user_key_for_cookie, unseal_user_key_from_cookie},
    db::AppState,
    error::AppError,
};

pub const COOKIE_ACCESS_TOKEN: &str = "access-token";
pub const COOKIE_REFRESH_TOKEN: &str = "refresh-token";
pub const COOKIE_KEY_SESSION: &str = "tdrive-key-session";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccessClaims {
    pub sub: String,
    pub email: String,
    #[serde(default)]
    pub tv: u64,
    pub exp: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RefreshClaims {
    pub sub: String,
    pub uuid: String,
    pub time: i64,
    pub exp: usize,
}

#[derive(Debug, Clone)]
pub struct AuthUser {
    pub user_id: String,
    pub email: String,
}

#[derive(Debug, Clone)]
pub struct AuthUserWithKey {
    pub user_id: String,
    pub email: String,
    pub user_key: [u8; 32],
}

pub fn sign_access_token(
    secret: &str,
    user_id: &str,
    email: &str,
    token_version: u64,
) -> Result<String, AppError> {
    let exp = (chrono::Utc::now() + chrono::Duration::minutes(20)).timestamp() as usize;
    let claims = AccessClaims {
        sub: user_id.to_string(),
        email: email.to_string(),
        tv: token_version,
        exp,
    };
    encode(
        &Header::default(),
        &claims,
        &EncodingKey::from_secret(secret.as_bytes()),
    )
    .map_err(|e| AppError::Internal(format!("JWT sign error: {e}")))
}

pub fn sign_refresh_token(
    secret: &str,
    user_id: &str,
    uuid: &str,
    time: i64,
) -> Result<String, AppError> {
    let exp = (chrono::Utc::now() + chrono::Duration::days(30)).timestamp() as usize;
    let claims = RefreshClaims {
        sub: user_id.to_string(),
        uuid: uuid.to_string(),
        time,
        exp,
    };
    encode(
        &Header::default(),
        &claims,
        &EncodingKey::from_secret(secret.as_bytes()),
    )
    .map_err(|e| AppError::Internal(format!("Refresh JWT sign error: {e}")))
}

pub fn verify_access_token(secret: &str, token: &str) -> Result<AccessClaims, AppError> {
    decode::<AccessClaims>(
        token,
        &DecodingKey::from_secret(secret.as_bytes()),
        &Validation::default(),
    )
    .map(|d| d.claims)
    .map_err(|_| AppError::Unauthorized("Invalid or expired access token".to_string()))
}

pub fn verify_refresh_token(secret: &str, token: &str) -> Result<RefreshClaims, AppError> {
    decode::<RefreshClaims>(
        token,
        &DecodingKey::from_secret(secret.as_bytes()),
        &Validation::default(),
    )
    .map(|d| d.claims)
    .map_err(|_| AppError::Unauthorized("Invalid or expired refresh token".to_string()))
}

pub fn build_auth_cookies(
    access_token: String,
    refresh_token: String,
    sealed_user_key: String,
    secure: bool,
) -> (Cookie<'static>, Cookie<'static>, Cookie<'static>) {
    let access = Cookie::build((COOKIE_ACCESS_TOKEN, access_token))
        .path("/")
        .http_only(true)
        .same_site(SameSite::Lax)
        .secure(secure)
        .max_age(cookie::time::Duration::minutes(21))
        .build();

    let refresh = Cookie::build((COOKIE_REFRESH_TOKEN, refresh_token))
        .path("/")
        .http_only(true)
        .same_site(SameSite::Lax)
        .secure(secure)
        .max_age(cookie::time::Duration::days(30))
        .build();

    let key_cookie = Cookie::build((COOKIE_KEY_SESSION, sealed_user_key))
        .path("/")
        .http_only(true)
        .same_site(SameSite::Lax)
        .secure(secure)
        .max_age(cookie::time::Duration::days(30))
        .build();

    (access, refresh, key_cookie)
}

pub fn build_access_and_key_cookies(
    server_key: &str,
    access_token: String,
    user_key: &[u8; 32],
    secure: bool,
) -> Result<(Cookie<'static>, Cookie<'static>), AppError> {
    let sealed = seal_user_key_for_cookie(server_key, user_key)?;
    let access = Cookie::build((COOKIE_ACCESS_TOKEN, access_token))
        .path("/")
        .http_only(true)
        .same_site(SameSite::Lax)
        .secure(secure)
        .max_age(cookie::time::Duration::minutes(21))
        .build();
    let key_cookie = Cookie::build((COOKIE_KEY_SESSION, sealed))
        .path("/")
        .http_only(true)
        .same_site(SameSite::Lax)
        .secure(secure)
        .max_age(cookie::time::Duration::days(30))
        .build();
    Ok((access, key_cookie))
}

pub fn clear_auth_cookies(secure: bool) -> (Cookie<'static>, Cookie<'static>, Cookie<'static>) {
    let clear = |name: &'static str| {
        Cookie::build((name, ""))
            .path("/")
            .http_only(true)
            .same_site(SameSite::Lax)
            .secure(secure)
            .max_age(cookie::time::Duration::seconds(0))
            .build()
    };
    (
        clear(COOKIE_ACCESS_TOKEN),
        clear(COOKIE_REFRESH_TOKEN),
        clear(COOKIE_KEY_SESSION),
    )
}

fn extract_access_token(parts: &Parts, jar: &CookieJar) -> Option<String> {
    if let Some(c) = jar.get(COOKIE_ACCESS_TOKEN) {
        if !c.value().is_empty() {
            return Some(c.value().to_string());
        }
    }
    if let Some(auth_hdr) = parts.headers.get(header::AUTHORIZATION) {
        if let Ok(s) = auth_hdr.to_str() {
            if let Some(tok) = s.strip_prefix("Bearer ") {
                if !tok.is_empty() {
                    return Some(tok.to_string());
                }
            }
        }
    }
    None
}

#[async_trait]
impl FromRequestParts<AppState> for AuthUser {
    type Rejection = AppError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let jar = CookieJar::from_headers(&parts.headers);
        let token = extract_access_token(parts, &jar)
            .ok_or_else(|| AppError::Unauthorized("Authentication required".to_string()))?;
        let claims = verify_access_token(&state.config.password_access, &token)?;
        let current_tv = state
            .get_user_token_version(&claims.sub)
            .await?
            .ok_or_else(|| AppError::Unauthorized("Account no longer exists".to_string()))?;
        if claims.tv < current_tv {
            return Err(AppError::Unauthorized(
                "Session has been revoked; please sign in again".to_string(),
            ));
        }
        Ok(AuthUser {
            user_id: claims.sub,
            email: claims.email,
        })
    }
}

#[async_trait]
impl FromRequestParts<AppState> for AuthUserWithKey {
    type Rejection = AppError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let jar = CookieJar::from_headers(&parts.headers);
        let token = extract_access_token(parts, &jar)
            .ok_or_else(|| AppError::Unauthorized("Authentication required".to_string()))?;
        let claims = verify_access_token(&state.config.password_access, &token)?;
        let current_tv = state
            .get_user_token_version(&claims.sub)
            .await?
            .ok_or_else(|| AppError::Unauthorized("Account no longer exists".to_string()))?;
        if claims.tv < current_tv {
            return Err(AppError::Unauthorized(
                "Session has been revoked; please sign in again".to_string(),
            ));
        }

        let sealed_cookie = jar
            .get(COOKIE_KEY_SESSION)
            .map(|c| c.value())
            .filter(|v| !v.is_empty())
            .ok_or_else(|| {
                AppError::Unauthorized("Missing encryption session cookie; please sign in again".to_string())
            })?;

        let user_key = unseal_user_key_from_cookie(&state.config.server_key, sealed_cookie)?;
        Ok(AuthUserWithKey {
            user_id: claims.sub,
            email: claims.email,
            user_key,
        })
    }
}
