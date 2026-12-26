use std::net::SocketAddr;
use tdrive_backend::{build_app, config::AppConfig, db::AppState};
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let config = AppConfig::from_env();
    let port = config.http_port;
    let bind_ip: std::net::IpAddr = config
        .bind_addr
        .parse()
        .unwrap_or(std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST));
    let addr = SocketAddr::from((bind_ip, port));

    tracing::info!(
        mongodb = %config.mongodb_url,
        telegram_configured = config.telegram_credentials().is_some(),
        "Starting T-Drive Rust backend"
    );

    let state = AppState::init(config)
        .await
        .expect("Failed to initialize MongoDB connection");

    // 30-day automatic Trash / Bin purge scheduler (runs hourly)
    let purge_state = state.clone();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(3600));
        loop {
            interval.tick().await;
            match tdrive_backend::routes::file::purge_expired_trash_all(&purge_state, 30).await {
                Ok((f_cnt, d_cnt)) if f_cnt > 0 || d_cnt > 0 => {
                    tracing::info!(purged_files = f_cnt, purged_folders = d_cnt, "30-day Trash auto-purge completed");
                }
                Err(e) => {
                    tracing::warn!(error = %e, "30-day Trash auto-purge pass failed");
                }
                _ => {}
            }
        }
    });

    let app = build_app(state);
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("Failed to bind TCP listener");
    tracing::info!("T-Drive Rust backend listening on http://{addr}");
    axum::serve(listener, app)
        .await
        .expect("Server exited with error");
}
