pub mod config;
pub mod crypto;
pub mod db;
pub mod error;
pub mod middleware;
pub mod models;
pub mod routes;
pub mod services;
pub mod storage;

use axum::{
    body::Body,
    extract::State,
    http::{header, HeaderValue, Method, Request, StatusCode},
    middleware::{from_fn, from_fn_with_state, Next},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use std::path::PathBuf;
use tower_http::{
    cors::CorsLayer,
    services::{ServeDir, ServeFile},
    trace::TraceLayer,
};

use crate::db::AppState;

pub fn build_app(state: AppState) -> Router {
    let origin = state
        .config
        .frontend_origin
        .parse::<HeaderValue>()
        .unwrap_or_else(|_| HeaderValue::from_static("http://localhost:5173"));

    let cors = CorsLayer::new()
        .allow_origin(origin)
        .allow_credentials(true)
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PATCH,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers([
            header::CONTENT_TYPE,
            header::AUTHORIZATION,
            header::RANGE,
            header::HeaderName::from_static("uuid"),
        ]);

    let mut router = Router::new()
        .route("/health", get(health_check))
        .merge(routes::user::router())
        .merge(routes::file::router())
        .merge(routes::folder::router());

    let dist_dir = std::env::var("FRONTEND_DIST_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("../dist-frontend"));
    let index_file = dist_dir.join("index.html");
    if index_file.exists() {
        let serve = ServeDir::new(&dist_dir).fallback(ServeFile::new(index_file));
        router = router.fallback_service(serve);
    }

    router
        .layer(from_fn_with_state(state.clone(), csrf_origin_guard))
        .layer(from_fn(security_headers))
        .layer(cors)
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

async fn health_check() -> Json<serde_json::Value> {
    Json(serde_json::json!({ "ok": true, "service": "tdrive-backend-rust" }))
}

async fn csrf_origin_guard(
    State(state): State<AppState>,
    req: Request<Body>,
    next: Next,
) -> Response {
    let method = req.method();
    let is_mutating = matches!(
        *method,
        Method::POST | Method::PUT | Method::PATCH | Method::DELETE
    );
    let path = req.uri().path();
    let has_cookie = req
        .headers()
        .get(header::COOKIE)
        .and_then(|v| v.to_str().ok())
        .map(|c| c.contains("access-token=") || c.contains("refresh-token="))
        .unwrap_or(false);
    let has_bearer = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.starts_with("Bearer "))
        .unwrap_or(false);

    if is_mutating && has_cookie && !has_bearer && !path.starts_with("/file-service/public/") {
        if let Some(sec_site) = req
            .headers()
            .get("sec-fetch-site")
            .and_then(|v| v.to_str().ok())
        {
            if sec_site.eq_ignore_ascii_case("cross-site") {
                return (
                    StatusCode::FORBIDDEN,
                    Json(serde_json::json!({
                        "error": "Blocked cross-site state-changing request",
                        "code": "CSRF_BLOCKED"
                    })),
                )
                    .into_response();
            }
        }
        if let Some(origin_hdr) = req.headers().get(header::ORIGIN).and_then(|v| v.to_str().ok()) {
            let host_hdr = req
                .headers()
                .get(header::HOST)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("");
            let origin_clean = origin_hdr.trim().trim_end_matches('/');
            let expected_frontend = state.config.frontend_origin.trim().trim_end_matches('/');
            let matches_host = !host_hdr.is_empty()
                && (origin_clean.eq_ignore_ascii_case(&format!("http://{host_hdr}"))
                    || origin_clean.eq_ignore_ascii_case(&format!("https://{host_hdr}")));
            if !origin_clean.eq_ignore_ascii_case(expected_frontend) && !matches_host {
                return (
                    StatusCode::FORBIDDEN,
                    Json(serde_json::json!({
                        "error": "Untrusted Origin for cookie-authenticated request",
                        "code": "CSRF_BLOCKED"
                    })),
                )
                    .into_response();
            }
        }
    }

    next.run(req).await
}

async fn security_headers(req: Request<Body>, next: Next) -> Response {
    let mut res = next.run(req).await;
    let headers = res.headers_mut();
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::X_FRAME_OPTIONS,
        HeaderValue::from_static("SAMEORIGIN"),
    );
    headers.insert(
        header::HeaderName::from_static("referrer-policy"),
        HeaderValue::from_static("no-referrer"),
    );
    if !headers.contains_key(header::CONTENT_SECURITY_POLICY) {
        headers.insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static(
                "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; frame-src 'self' blob:; object-src 'self' blob:; base-uri 'self'; frame-ancestors 'self'",
            ),
        );
    }
    let is_html = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|ct| ct.starts_with("text/html"))
        .unwrap_or(false);
    if is_html {
        headers.insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-store, must-revalidate"),
        );
    }
    res
}
