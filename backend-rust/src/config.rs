use std::env;

#[derive(Clone, Debug)]
pub struct AppConfig {
    pub mongodb_url: String,
    pub telegram_bot_token: Option<String>,
    pub telegram_chat_id: Option<String>,
    pub telegram_api_base: String,
    pub server_key: String,
    pub password_access: String,
    pub password_refresh: String,
    pub password_cookie: String,
    pub http_port: u16,
    pub bind_addr: String,
    pub frontend_origin: String,
    pub secure_cookies: bool,
    pub block_create_account: bool,
}

impl AppConfig {
    pub fn from_env() -> Self {
        let _ = dotenvy::dotenv();

        let mongodb_url = env::var("MONGODB_URL")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| "mongodb://127.0.0.1:27017/tdrive".to_string());

        let telegram_bot_token = env::var("TELEGRAM_BOT_TOKEN")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty());

        let telegram_chat_id = env::var("TELEGRAM_CHAT_ID")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty());

        let telegram_api_base = env::var("TELEGRAM_API_BASE")
            .ok()
            .map(|v| v.trim().trim_end_matches('/').to_string())
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| "https://api.telegram.org".to_string());

        let server_key = env::var("KEY")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| {
                tracing::warn!("KEY env var not set; using ephemeral development key (sessions invalidate on restart)");
                uuid::Uuid::new_v4().to_string()
            });

        let password_access = env::var("PASSWORD_ACCESS")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| format!("{server_key}-access"));

        let password_refresh = env::var("PASSWORD_REFRESH")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| format!("{server_key}-refresh"));

        let password_cookie = env::var("PASSWORD_COOKIE")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| format!("{server_key}-cookie"));

        let http_port = env::var("HTTP_PORT")
            .or_else(|_| env::var("PORT"))
            .ok()
            .and_then(|v| v.parse::<u16>().ok())
            .unwrap_or(3000);

        let bind_addr = env::var("URL")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| "127.0.0.1".to_string());

        let frontend_origin = env::var("FRONTEND_ORIGIN")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| "http://localhost:5173".to_string());

        let secure_cookies = env::var("SECURE_COOKIES")
            .map(|v| v == "true")
            .unwrap_or(false);

        let block_create_account = env::var("BLOCK_CREATE_ACCOUNT")
            .map(|v| v == "true")
            .unwrap_or(false);

        Self {
            mongodb_url,
            telegram_bot_token,
            telegram_chat_id,
            telegram_api_base,
            server_key,
            password_access,
            password_refresh,
            password_cookie,
            http_port,
            bind_addr,
            frontend_origin,
            secure_cookies,
            block_create_account,
        }
    }

    pub fn telegram_credentials(&self) -> Option<(&str, &str)> {
        match (&self.telegram_bot_token, &self.telegram_chat_id) {
            (Some(t), Some(c)) => Some((t.as_str(), c.as_str())),
            _ => None,
        }
    }
}
