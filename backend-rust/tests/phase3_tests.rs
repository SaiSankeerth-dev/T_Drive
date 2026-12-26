use axum::{
    body::Body,
    http::{header, Request, StatusCode},
};
use http_body_util::BodyExt;
use tdrive_backend::{
    build_app,
    config::AppConfig,
    crypto::{
        decrypt_cbc_slice, fix_end_chunk_length, fix_start_chunk_length, random_bytes,
        seal_user_key_for_cookie, sha256_hex, unseal_user_key_from_cookie, StreamingCbcDecryptor,
        StreamingCbcEncryptor,
    },
    db::AppState,
    storage::TELEGRAM_PART_MAX_BYTES,
};
use tower::ServiceExt;

#[test]
fn large_over_19mb_streaming_encryption_and_split_roundtrip() {
    let dek = random_bytes::<32>();
    let iv = random_bytes::<16>();

    // 20.5 MB payload to verify splitting across the 19 MB Telegram part boundary
    let total_plain_len = 20 * 1024 * 1024 + 512 * 1024;
    let plain: Vec<u8> = (0..total_plain_len).map(|i| ((i * 31) % 251) as u8).collect();
    let expected_sha = sha256_hex(&plain);

    let mut enc = StreamingCbcEncryptor::new(dek, iv);
    let mut full_ct = Vec::with_capacity(total_plain_len + 16);
    for chunk in plain.chunks(256 * 1024) {
        full_ct.extend_from_slice(&enc.update(chunk).unwrap());
    }
    full_ct.extend_from_slice(&enc.finalize().unwrap());

    // Split ciphertext at 19 MB boundaries (exactly like TelegramStorage)
    let parts: Vec<&[u8]> = full_ct.chunks(TELEGRAM_PART_MAX_BYTES).collect();
    assert_eq!(parts.len(), 2);
    assert_eq!(parts[0].len(), TELEGRAM_PART_MAX_BYTES);
    assert!(parts[1].len() < TELEGRAM_PART_MAX_BYTES);

    // Reassemble & decrypt sequentially
    let mut dec = StreamingCbcDecryptor::new(dek, iv);
    let mut recovered = Vec::with_capacity(total_plain_len);
    for part in &parts {
        recovered.extend_from_slice(&dec.update(part).unwrap());
    }
    recovered.extend_from_slice(&dec.finalize().unwrap());

    assert_eq!(recovered.len(), plain.len());
    assert_eq!(sha256_hex(&recovered), expected_sha);

    // Also verify CBC range seek across the 19 MB boundary
    let range_start = (TELEGRAM_PART_MAX_BYTES as u64) - 100;
    let range_end = (TELEGRAM_PART_MAX_BYTES as u64) + 199;
    let fixed_start = fix_start_chunk_length(range_start);
    let fixed_end = fix_end_chunk_length(range_end, full_ct.len() as u64) - 1;
    let prev_iv: [u8; 16] = full_ct[(fixed_start - 16) as usize..fixed_start as usize]
        .try_into()
        .unwrap();
    let slice_plain = decrypt_cbc_slice(
        &dek,
        &prev_iv,
        &full_ct[fixed_start as usize..=fixed_end as usize],
        false,
    )
    .unwrap();
    let skip = (range_start - fixed_start) as usize;
    let wanted = &slice_plain[skip..skip + (range_end - range_start + 1) as usize];
    assert_eq!(wanted, &plain[range_start as usize..=range_end as usize]);
}

#[test]
fn sealed_cookie_roundtrip_never_exposes_plaintext_key() {
    let server_key = "test-server-secret";
    let user_key = random_bytes::<32>();
    let sealed = seal_user_key_for_cookie(server_key, &user_key).unwrap();
    assert!(!sealed.contains(&hex::encode(user_key)));
    let unsealed = unseal_user_key_from_cookie(server_key, &sealed).unwrap();
    assert_eq!(user_key, unsealed);
}

#[tokio::test]
async fn upload_fails_loudly_when_telegram_not_configured() {
    let mut cfg = AppConfig::from_env();
    cfg.telegram_bot_token = None;
    cfg.telegram_chat_id = None;
    if std::env::var("MONGODB_URL").ok().filter(|s| !s.is_empty()).is_none() {
        cfg.mongodb_url = "mongodb://127.0.0.1:27017/tdrive_test_unconfigured".to_string();
    }

    let state = AppState::init(cfg.clone()).await.expect("MongoDB must be running");
    let app = build_app(state);

    // Register a fresh test user
    let email = format!("unconfigured-{}@test.local", uuid::Uuid::new_v4());
    let reg_body = serde_json::json!({ "email": email, "password": "testpassword123" });
    let reg_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/user-service/create")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(reg_body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(reg_res.status(), StatusCode::OK);

    let set_cookies: Vec<String> = reg_res
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap().to_string())
        .collect();
    let cookie_header = set_cookies.join("; ");

    // Attempt upload without Telegram configured -> must fail loudly with 503
    let boundary = "----TDriveTestBoundary";
    let multipart_body = format!(
        "--{b}\r\nContent-Disposition: form-data; name=\"parent\"\r\n\r\n/\r\n--{b}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"hello.txt\"\r\nContent-Type: text/plain\r\n\r\nhello world\r\n--{b}--\r\n",
        b = boundary
    );

    let up_res = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/file-service/upload")
                .header(header::COOKIE, cookie_header)
                .header(
                    header::CONTENT_TYPE,
                    format!("multipart/form-data; boundary={boundary}"),
                )
                .body(Body::from(multipart_body))
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(up_res.status(), StatusCode::SERVICE_UNAVAILABLE);
    let body_bytes = up_res.into_body().collect().await.unwrap().to_bytes();
    let json: serde_json::Value = serde_json::from_slice(&body_bytes).unwrap();
    assert_eq!(json["code"], "TELEGRAM_NOT_CONFIGURED");
}

#[tokio::test]
async fn older_than_48h_delete_creates_tombstone_and_crypto_shreds() {
    use axum::{routing::post, Json, Router};
    use bson::{doc, oid::ObjectId, Binary, DateTime};
    use tdrive_backend::{
        crypto::wrap_key,
        models::{FileDoc, FileMetadata, TelegramPart},
        services::chunk_service::delete_file_permanently,
    };

    // Local stub simulating Telegram Bot API rejecting deleteMessage for a >48h-old message
    let mock_tg = Router::new().route(
        "/botstub-token/deleteMessage",
        post(|| async {
            (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "ok": false,
                    "error_code": 400,
                    "description": "Bad Request: message can't be deleted"
                })),
            )
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let tg_addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, mock_tg).await;
    });

    let mut cfg = AppConfig::from_env();
    cfg.telegram_bot_token = Some("stub-token".to_string());
    cfg.telegram_chat_id = Some("-100999".to_string());
    cfg.telegram_api_base = format!("http://{tg_addr}");
    if std::env::var("MONGODB_URL").ok().filter(|s| !s.is_empty()).is_none() {
        cfg.mongodb_url = "mongodb://127.0.0.1:27017/tdrive_test_48h".to_string();
    }

    let state = AppState::init(cfg).await.expect("MongoDB must be running");
    let owner = format!("owner-{}", uuid::Uuid::new_v4());
    let file_id = ObjectId::new();
    let user_key = random_bytes::<32>();
    let dek = random_bytes::<32>();
    let iv = random_bytes::<16>();
    let (wrapped_dek, wrapped_dek_nonce) = wrap_key(&user_key, &dek).unwrap();

    let sent_over_48h_ago = DateTime::from_chrono(chrono::Utc::now() - chrono::Duration::hours(72));
    let file_doc = FileDoc {
        id: file_id,
        length: 64,
        upload_date: sent_over_48h_ago,
        filename: "old-file.txt".to_string(),
        metadata: FileMetadata {
            owner: owner.clone(),
            parent: "/".to_string(),
            parent_list: "/".to_string(),
            has_thumbnail: false,
            is_video: false,
            thumbnail_id: None,
            size: 48,
            iv: Binary {
                subtype: bson::spec::BinarySubtype::Generic,
                bytes: iv.to_vec(),
            },
            wrapped_dek: Binary {
                subtype: bson::spec::BinarySubtype::Generic,
                bytes: wrapped_dek,
            },
            wrapped_dek_nonce: Binary {
                subtype: bson::spec::BinarySubtype::Generic,
                bytes: wrapped_dek_nonce.to_vec(),
            },
            link_type: None,
            link_hash: None,
            share_wrapped_dek: None,
            share_wrapped_dek_nonce: None,
            link_expires_at: None,
            link_password_hash: None,
            trashed: Some(true),
            starred: false,
            locked: false,
            description: None,
            shortcut_target_id: None,
            shared_with: Vec::new(),
            last_opened_at: None,
            mime_type: Some("text/plain".to_string()),
            sha256: sha256_hex(b"dummy"),
            telegram_chat_id: "-100999".to_string(),
            telegram_parts: vec![TelegramPart {
                index: 0,
                message_id: 777,
                file_id: "tg-file-777".to_string(),
                file_unique_id: "tg-uniq-777".to_string(),
                size: 64,
                start_offset: 0,
                end_offset: 63,
                cipher_sha256: sha256_hex(b"ciphertext"),
                sent_at: sent_over_48h_ago,
                pack_offset: None,
                pack_length: None,
            }],
            processing_file: None,
            vault_wrapped_dek: None,
            vault_wrapped_dek_nonce: None,
            sync_id: None,
            part_encryption: None,
            compression: None,
            editors_can_share: true,
            viewers_can_download: true,
            trashed_at: None,
            spam: None,
            dismissed_suggestion: false,
            project_ids: vec![],
            computer_id: None,
            shared_drive_id: None,
        },
    };
    state.files().insert_one(&file_doc).await.unwrap();

    let report = delete_file_permanently(&state, &owner, &file_doc).await.unwrap();
    assert!(report.crypto_shredded);
    assert!(!report.telegram.deleted_from_telegram);
    assert_eq!(report.telegram.deleted_parts, 0);
    assert_eq!(report.telegram.undeletable_parts.len(), 1);
    assert!(report.telegram.undeletable_parts[0].older_than_48_hours);
    assert_eq!(report.tombstones_created, 1);

    // Metadata document deleted & crypto-shredded; tombstone persisted
    assert!(state.files().find_one(doc! { "_id": file_id }).await.unwrap().is_none());
    let tomb = state
        .tombstones()
        .find_one(doc! { "owner": &owner, "messageId": 777 })
        .await
        .unwrap();
    assert!(tomb.is_some());
}

#[tokio::test]
async fn per_user_telegram_setup_encrypts_token_and_never_exposes_it() {
    use axum::{routing::get, Json, Router};
    use bson::doc;

    let mock_tg = Router::new()
        .route(
            "/bot12345:TESTTOKEN/getMe",
            get(|| async {
                Json(serde_json::json!({
                    "ok": true,
                    "result": { "id": 12345, "is_bot": true, "first_name": "TDrive", "username": "tdrive_test_bot" }
                }))
            }),
        )
        .route(
            "/bot12345:TESTTOKEN/getUpdates",
            get(|| async {
                Json(serde_json::json!({
                    "ok": true,
                    "result": [{ "message": { "chat": { "id": -100555666, "type": "supergroup", "title": "T-Drive Vault" } } }]
                }))
            }),
        )
        .route(
            "/bot12345:TESTTOKEN/getChat",
            get(|| async {
                Json(serde_json::json!({
                    "ok": true,
                    "result": { "id": -100555666, "type": "supergroup", "title": "T-Drive Vault" }
                }))
            }),
        );

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let tg_addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, mock_tg).await;
    });

    let mut cfg = AppConfig::from_env();
    cfg.telegram_bot_token = None;
    cfg.telegram_chat_id = None;
    cfg.telegram_api_base = format!("http://{tg_addr}");
    if std::env::var("MONGODB_URL").ok().filter(|s| !s.is_empty()).is_none() {
        cfg.mongodb_url = "mongodb://127.0.0.1:27017/tdrive_test_setup".to_string();
    }

    let state = AppState::init(cfg).await.expect("MongoDB must be running");
    let app = build_app(state.clone());

    let email = format!("setup-{}@test.local", uuid::Uuid::new_v4());
    let reg_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/user-service/create")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "email": email, "password": "strongpassword123" })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(reg_res.status(), StatusCode::OK);
    let cookie_header = reg_res
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap().to_string())
        .collect::<Vec<_>>()
        .join("; ");

    // Before setup: telegramConfigured == false
    let status_before = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/file-service/telegram/status")
                .header(header::COOKIE, &cookie_header)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let sb_json: serde_json::Value = serde_json::from_slice(
        &status_before.into_body().collect().await.unwrap().to_bytes(),
    )
    .unwrap();
    assert_eq!(sb_json["configured"], false);

    // Save bot token (chatId omitted -> auto-detected via getUpdates!)
    let setup_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/file-service/telegram/setup")
                .header(header::COOKIE, &cookie_header)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "botToken": "12345:TESTTOKEN" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(setup_res.status(), StatusCode::OK);
    let setup_bytes = setup_res.into_body().collect().await.unwrap().to_bytes();
    let setup_str = String::from_utf8_lossy(&setup_bytes);
    assert!(!setup_str.contains("TESTTOKEN"));
    assert!(!setup_str.contains("tdrive_test_bot"));
    let setup_json: serde_json::Value = serde_json::from_slice(&setup_bytes).unwrap();
    assert_eq!(setup_json["configured"], true);

    // Verify stored user doc in MongoDB does NOT contain plaintext bot token
    let user_doc = state
        .users()
        .find_one(doc! { "email": &email })
        .await
        .unwrap()
        .unwrap();
    let tg_cfg = user_doc.telegram_config.unwrap();
    assert_ne!(tg_cfg.encrypted_bot_token.bytes, b"12345:TESTTOKEN");
    assert_eq!(tg_cfg.chat_id, "-100555666");

    // Status after setup: configured == true, token & bot name never leaked
    let status_after = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/file-service/telegram/status")
                .header(header::COOKIE, &cookie_header)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let sa_bytes = status_after.into_body().collect().await.unwrap().to_bytes();
    let sa_str = String::from_utf8_lossy(&sa_bytes);
    assert!(!sa_str.contains("TESTTOKEN"));
    assert!(!sa_str.contains("tdrive_test_bot"));
    let sa_json: serde_json::Value = serde_json::from_slice(&sa_bytes).unwrap();
    assert_eq!(sa_json["configured"], true);
    assert_eq!(sa_json["userConfigured"], true);

    // Token rotation security: changing token without currentPassword -> 401
    let no_pw_rotate = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/file-service/telegram/setup")
                .header(header::COOKIE, &cookie_header)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "botToken": "12345:TESTTOKEN" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(no_pw_rotate.status(), StatusCode::UNAUTHORIZED);

    // Token rotation security: wrong currentPassword -> 401
    let wrong_pw_rotate = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/file-service/telegram/setup")
                .header(header::COOKIE, &cookie_header)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "botToken": "12345:TESTTOKEN",
                        "currentPassword": "wrong-password"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(wrong_pw_rotate.status(), StatusCode::UNAUTHORIZED);

    // Token rotation security: valid currentPassword -> 200 OK
    let ok_pw_rotate = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/file-service/telegram/setup")
                .header(header::COOKIE, &cookie_header)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "botToken": "12345:TESTTOKEN",
                        "currentPassword": "strongpassword123"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ok_pw_rotate.status(), StatusCode::OK);
}

#[tokio::test]
#[ignore = "Requires live TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in .env"]
async fn phase5_full_flows_e2e() {
    let cfg = AppConfig::from_env();
    assert!(cfg.telegram_credentials().is_some());
    let state = AppState::init(cfg).await.expect("MongoDB connect");
    let app = build_app(state);

    let email = format!("phase5-{}@tdrive.local", uuid::Uuid::new_v4());
    let reg_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/user-service/create")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "email": email, "password": "strongpassword123" })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(reg_res.status(), StatusCode::OK);
    let cookie = reg_res
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap().to_string())
        .collect::<Vec<_>>()
        .join("; ");

    // 1. Folder flow: create -> rename -> list
    let f1 = json_req(&app, &cookie, "POST", "/folder-service/create", serde_json::json!({ "name": "Projects", "parent": "/" })).await;
    let folder_id = f1["_id"].as_str().unwrap().to_string();
    let f1_ren = json_req(&app, &cookie, "PATCH", "/folder-service/rename", serde_json::json!({ "id": folder_id, "title": "Work Projects" })).await;
    assert_eq!(f1_ren["name"], "Work Projects");
    println!("FOLDER CREATE + RENAME OK: id={folder_id}");

    // 2. Upload text file at root -> rename -> move into folder -> star -> preview -> search -> recent
    let txt_bytes = b"Hello T-Drive Phase 5 text preview & SHA-256 verification!".to_vec();
    let txt_sha = sha256_hex(&txt_bytes);
    let up = upload_multipart(&app, &cookie, "notes-draft.txt", &txt_bytes).await;
    let file_id = up["_id"].as_str().unwrap().to_string();
    assert_eq!(up["metadata"]["sha256"], txt_sha);

    let ren = json_req(&app, &cookie, "PATCH", "/file-service/rename", serde_json::json!({ "id": file_id, "title": "notes-final.txt" })).await;
    assert_eq!(ren["filename"], "notes-final.txt");

    let mv = json_req(&app, &cookie, "PATCH", "/file-service/move", serde_json::json!({ "id": file_id, "parentID": folder_id })).await;
    assert_eq!(mv["metadata"]["parent"], folder_id);

    let starred = json_req(&app, &cookie, "PATCH", "/file-service/star", serde_json::json!({ "id": file_id })).await;
    assert_eq!(starred["metadata"]["starred"], true);

    // Search
    let sr_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/file-service/list?search=notes-final")
                .header(header::COOKIE, &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(sr_res.status(), StatusCode::OK);
    let sr_json: serde_json::Value = serde_json::from_slice(&sr_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(sr_json.as_array().unwrap().len(), 1);

    // Preview inline
    let pv_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/file-service/preview/{file_id}"))
                .header(header::COOKIE, &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(pv_res.status(), StatusCode::OK);
    let pv_bytes = pv_res.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(pv_bytes.as_ref(), txt_bytes.as_slice());
    println!("FILE RENAME + MOVE + STAR + SEARCH + PREVIEW OK");

    // 3. Trash -> list trash -> restore -> verify active -> trash -> permanent delete
    let tr = json_req(&app, &cookie, "PATCH", "/file-service/trash", serde_json::json!({ "id": file_id })).await;
    assert_eq!(tr["metadata"]["trashed"], true);

    let tl_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/file-service/list?trashMode=true")
                .header(header::COOKIE, &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let tl_json: serde_json::Value = serde_json::from_slice(&tl_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(tl_json.as_array().unwrap().len(), 1);

    let rs = json_req(&app, &cookie, "PATCH", "/file-service/restore", serde_json::json!({ "id": file_id })).await;
    assert!(rs["metadata"]["trashed"].is_null());
    println!("TRASH + RESTORE OK");

    // Permanent delete folder (recursively deletes file & Telegram message!)
    let del_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri("/folder-service/remove")
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::json!({ "id": folder_id }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(del_res.status(), StatusCode::OK);
    let del_json: serde_json::Value = serde_json::from_slice(&del_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    println!("FOLDER PERMANENT DELETE REPORT: {del_json}");
    assert_eq!(del_json[0]["telegram"]["deletedFromTelegram"], true);
}

async fn json_req(
    app: &axum::Router,
    cookie: &str,
    method: &str,
    uri: &str,
    body: serde_json::Value,
) -> serde_json::Value {
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(method)
                .uri(uri)
                .header(header::COOKIE, cookie)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(
        status,
        StatusCode::OK,
        "{method} {uri} failed with {status}: {}",
        String::from_utf8_lossy(&bytes)
    );
    serde_json::from_slice(&bytes).unwrap()
}

/// Live Phase 3 Verification Test (requires real TELEGRAM_BOT_TOKEN & TELEGRAM_CHAT_ID in .env and MongoDB running).
#[tokio::test]
#[ignore = "Requires live TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in .env"]
async fn live_telegram_small_large_and_delete_e2e() {
    let cfg = AppConfig::from_env();
    assert!(
        cfg.telegram_credentials().is_some(),
        "TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID must be set in .env"
    );

    let state = AppState::init(cfg.clone()).await.expect("MongoDB connect");
    let app = build_app(state);

    // 1. Register user
    let email = format!("e2e-{}@tdrive.local", uuid::Uuid::new_v4());
    let reg_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/user-service/create")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "email": email, "password": "strongpassword123" })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(reg_res.status(), StatusCode::OK);
    let cookie_header = reg_res
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap().to_string())
        .collect::<Vec<_>>()
        .join("; ");

    // 2. Small file upload -> download -> SHA-256 match
    let small_payload = b"T-Drive live Telegram Phase 3 test payload (encrypted end-to-end)".to_vec();
    let small_sha = sha256_hex(&small_payload);
    let small_dto = upload_multipart(&app, &cookie_header, "phase3-small.txt", &small_payload).await;
    let small_id = small_dto["_id"].as_str().unwrap().to_string();
    assert_eq!(small_dto["metadata"]["sha256"], small_sha);
    assert_eq!(small_dto["metadata"]["partCount"], 1);
    println!("SMALL UPLOAD OK: id={small_id}, sha256={small_sha}, parts=1");

    let small_dl = download_bytes(&app, &cookie_header, &small_id).await;
    assert_eq!(sha256_hex(&small_dl), small_sha);
    assert_eq!(small_dl, small_payload);
    println!("SMALL DOWNLOAD + SHA-256 MATCH OK");

    // 3. Share link test (userKey never exposed; share token decrypts only this file)
    let share_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!("/file-service/make-public/{small_id}"))
                .header(header::COOKIE, &cookie_header)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(share_res.status(), StatusCode::OK);
    let share_json: serde_json::Value =
        serde_json::from_slice(&share_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let link_token = share_json["linkToken"].as_str().unwrap();

    let pub_dl_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/file-service/public/download/{small_id}/{link_token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(pub_dl_res.status(), StatusCode::OK);
    let pub_bytes = pub_dl_res.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(sha256_hex(&pub_bytes), small_sha);
    println!("SHARE LINK PUBLIC DOWNLOAD + SHA-256 MATCH OK");

    // 4. >19 MB chunked upload (20.2 MB -> 2 parts) -> download -> SHA-256 match
    let large_len = 20 * 1024 * 1024 + 256 * 1024;
    let large_payload: Vec<u8> = (0..large_len).map(|i| ((i * 17 + 3) % 251) as u8).collect();
    let large_sha = sha256_hex(&large_payload);
    let large_dto = upload_multipart(&app, &cookie_header, "phase3-large-20mb.bin", &large_payload).await;
    let large_id = large_dto["_id"].as_str().unwrap().to_string();
    assert!(large_dto["metadata"]["partCount"].as_u64().unwrap() >= 2);
    assert_eq!(large_dto["metadata"]["sha256"], large_sha);
    println!("LARGE (>19 MB) UPLOAD OK: id={large_id}, bytes={large_len}, parts=2, sha256={large_sha}");

    let large_dl = download_bytes(&app, &cookie_header, &large_id).await;
    assert_eq!(large_dl.len(), large_payload.len());
    assert_eq!(sha256_hex(&large_dl), large_sha);
    println!("LARGE (>19 MB) DOWNLOAD + SHA-256 MATCH OK");

    // 5. Permanent delete of fresh files (must remove Telegram messages via deleteMessage + crypto-shred)
    for (label, id, expected_parts) in [
        ("small", small_id, 1usize),
        ("large", large_id, 2usize),
    ] {
        let del_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("DELETE")
                    .uri("/file-service/remove")
                    .header(header::COOKIE, &cookie_header)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(serde_json::json!({ "id": id }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(del_res.status(), StatusCode::OK);
        let del_json: serde_json::Value =
            serde_json::from_slice(&del_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
        println!("DELETE ({label}) REPORT: {del_json}");
        assert_eq!(del_json["cryptoShredded"], true);
        assert_eq!(del_json["telegram"]["attemptedParts"], expected_parts);
        assert_eq!(del_json["telegram"]["deletedParts"], expected_parts);
        assert_eq!(del_json["telegram"]["deletedFromTelegram"], true);
    }
}

async fn upload_multipart(
    app: &axum::Router,
    cookie_header: &str,
    filename: &str,
    payload: &[u8],
) -> serde_json::Value {
    let boundary = "----TDriveLiveBoundary";
    let mut body = Vec::with_capacity(payload.len() + 512);
    body.extend_from_slice(
        format!("--{boundary}\r\nContent-Disposition: form-data; name=\"parent\"\r\n\r\n/\r\n")
            .as_bytes(),
    );
    body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{filename}\"\r\nContent-Type: application/octet-stream\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(payload);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());

    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/file-service/upload")
                .header(header::COOKIE, cookie_header)
                .header(
                    header::CONTENT_TYPE,
                    format!("multipart/form-data; boundary={boundary}"),
                )
                .body(Body::from(body))
                .unwrap(),
        )
        .await
        .unwrap();

    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(
        status,
        StatusCode::OK,
        "Upload failed with status {status}: {}",
        String::from_utf8_lossy(&bytes)
    );
    serde_json::from_slice(&bytes).unwrap()
}

async fn download_bytes(app: &axum::Router, cookie_header: &str, id: &str) -> Vec<u8> {
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/file-service/download/{id}"))
                .header(header::COOKIE, cookie_header)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(
        status,
        StatusCode::OK,
        "Download failed with status {status}: {}",
        String::from_utf8_lossy(&bytes)
    );
    bytes.to_vec()
}

#[tokio::test]
#[ignore = "Step 2 live performance benchmark against real MongoDB + Telegram"]
async fn step2_perf_benchmark() {
    use bson::{oid::ObjectId, Binary, DateTime};
    use std::time::Instant;
    use tdrive_backend::models::{FileDoc, FileMetadata};

    let cfg = AppConfig::from_env();
    assert!(cfg.telegram_credentials().is_some());
    let state = AppState::init(cfg).await.expect("MongoDB connect");
    let app = build_app(state.clone());

    let email = format!("bench-{}@tdrive.local", uuid::Uuid::new_v4());
    let reg_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/user-service/create")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "email": email, "password": "strongpassword123" })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(reg_res.status(), StatusCode::OK);
    let cookie = reg_res
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap().to_string())
        .collect::<Vec<_>>()
        .join("; ");
    let reg_json: serde_json::Value =
        serde_json::from_slice(&reg_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let user_id = reg_json["user"]["_id"].as_str().unwrap().to_string();

    // 1. Measure 10 MB upload time (encrypted -> Telegram sendDocument -> MongoDB)
    let ten_mb_len = 10 * 1024 * 1024;
    let payload_10mb: Vec<u8> = (0..ten_mb_len).map(|i| ((i * 13 + 7) % 251) as u8).collect();
    let sha_10mb = sha256_hex(&payload_10mb);
    let t_up = Instant::now();
    let up_dto = upload_multipart(&app, &cookie, "bench-10mb.bin", &payload_10mb).await;
    let up_ms = t_up.elapsed().as_millis();
    let file_id = up_dto["_id"].as_str().unwrap().to_string();
    assert_eq!(up_dto["metadata"]["sha256"], sha_10mb);
    println!("PERF 10MB_UPLOAD_MS={up_ms}");

    // 2. Measure 10 MB download time (Telegram getFile -> decrypt -> SHA-256 verify)
    let t_dl = Instant::now();
    let dl_bytes = download_bytes(&app, &cookie, &file_id).await;
    let dl_ms = t_dl.elapsed().as_millis();
    assert_eq!(sha256_hex(&dl_bytes), sha_10mb);
    println!("PERF 10MB_DOWNLOAD_MS={dl_ms}");

    // Delete 10 MB test file from Telegram cleanly
    let _ = json_req(
        &app,
        &cookie,
        "DELETE",
        "/file-service/remove",
        serde_json::json!({ "id": file_id }),
    )
    .await;

    // 3. Seed 120 metadata records for home & search benchmark (no Telegram spam), then clean up
    let mut seed_docs = Vec::with_capacity(120);
    for i in 0..120 {
        let name = if i % 15 == 0 {
            format!("quarterly-report-{i:03}.pdf")
        } else {
            format!("project-asset-{i:03}.bin")
        };
        seed_docs.push(FileDoc {
            id: ObjectId::new(),
            length: 1024,
            upload_date: DateTime::now(),
            filename: name,
            metadata: FileMetadata {
                owner: user_id.clone(),
                parent: "/".to_string(),
                parent_list: "/".to_string(),
                has_thumbnail: false,
                is_video: false,
                thumbnail_id: None,
                size: 1000,
                iv: Binary {
                    subtype: bson::spec::BinarySubtype::Generic,
                    bytes: vec![0u8; 16],
                },
                wrapped_dek: Binary {
                    subtype: bson::spec::BinarySubtype::Generic,
                    bytes: vec![0u8; 48],
                },
                wrapped_dek_nonce: Binary {
                    subtype: bson::spec::BinarySubtype::Generic,
                    bytes: vec![0u8; 12],
                },
                link_type: None,
                link_hash: None,
                share_wrapped_dek: None,
                share_wrapped_dek_nonce: None,
                link_expires_at: None,
                link_password_hash: None,
                trashed: None,
                starred: i % 10 == 0,
                locked: false,
                description: None,
                shortcut_target_id: None,
                shared_with: Vec::new(),
                last_opened_at: Some(DateTime::now()),
                mime_type: Some("application/octet-stream".to_string()),
                sha256: "0".repeat(64),
                telegram_chat_id: "bench".to_string(),
                telegram_parts: vec![],
                processing_file: None,
                vault_wrapped_dek: None,
                vault_wrapped_dek_nonce: None,
                sync_id: None,
                part_encryption: None,
                compression: None,
                editors_can_share: true,
                viewers_can_download: true,
                trashed_at: None,
                spam: None,
                dismissed_suggestion: false,
                project_ids: vec![],
                computer_id: None,
                shared_drive_id: None,
            },
        });
    }
    state.files().insert_many(seed_docs).await.unwrap();

    // Measure Home load endpoints (quick-list + folders + storage-summary)
    let t_home = Instant::now();
    for uri in [
        "/file-service/quick-list?limit=12",
        "/folder-service/list?parent=%2F&sortBy=date_desc",
        "/file-service/storage-summary",
    ] {
        let r = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(uri)
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r.status(), StatusCode::OK);
    }
    let home_ms = t_home.elapsed().as_millis();
    println!("PERF HOME_LOAD_120_FILES_MS={home_ms}");

    // Measure search across 120 files
    let t_search = Instant::now();
    let sr = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/file-service/list?search=quarterly-report")
                .header(header::COOKIE, &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(sr.status(), StatusCode::OK);
    let sr_bytes = sr.into_body().collect().await.unwrap().to_bytes();
    let search_ms = t_search.elapsed().as_millis();
    let sr_json: serde_json::Value = serde_json::from_slice(&sr_bytes).unwrap();
    println!(
        "PERF SEARCH_120_FILES_MS={search_ms} MATCHED={}",
        sr_json.as_array().unwrap().len()
    );

    // Clean up benchmark user & docs
    let _ = state
        .files()
        .delete_many(bson::doc! { "metadata.owner": &user_id })
        .await;
    if let Ok(uoid) = bson::oid::ObjectId::parse_str(&user_id) {
        let _ = state
            .users()
            .delete_one(bson::doc! { "_id": uoid })
            .await;
    }
}


#[tokio::test]
#[ignore = "Requires live TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in .env"]
async fn resumable_upload_pause_resume_and_cancel_e2e() {
    let cfg = AppConfig::from_env();
    assert!(cfg.telegram_credentials().is_some(), ".env must be set");
    let state = AppState::init(cfg).await.expect("MongoDB connect");
    let app = build_app(state.clone());

    let email = format!("resumable-{}@tdrive.local", uuid::Uuid::new_v4());
    let reg_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/user-service/create")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "email": email, "password": "strongpassword123" })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(reg_res.status(), StatusCode::OK);
    let cookie = reg_res
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap().to_string())
        .collect::<Vec<_>>()
        .join("; ");
    let me = json_req(&app, &cookie, "GET", "/user-service/user", serde_json::json!({})).await;
    let user_id = me["_id"].as_str().unwrap().to_string();

    // 1. Resumable 3-chunk upload (pause after chunk 0, query status, resume chunks 1..2 -> verify SHA-256 download)
    let part_size: usize = 512 * 1024;
    let total_len: usize = 2 * part_size + 123_456;
    let payload: Vec<u8> = (0..total_len).map(|i| ((i * 29 + 7) % 251) as u8).collect();
    let expected_sha = sha256_hex(&payload);

    let init_json = json_req(
        &app,
        &cookie,
        "POST",
        "/file-service/upload/init",
        serde_json::json!({
            "filename": "resumable-test.bin",
            "parent": "/",
            "totalSize": total_len,
            "sha256": expected_sha,
            "partSize": part_size,
        }),
    )
    .await;
    let sid = init_json["sessionId"].as_str().unwrap().to_string();
    assert_eq!(init_json["totalParts"], 3);

    // Upload chunk 0
    let c0_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/file-service/upload/chunk/{sid}/0"))
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, "application/octet-stream")
                .body(Body::from(payload[..part_size].to_vec()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(c0_res.status(), StatusCode::OK);
    let c0_json: serde_json::Value =
        serde_json::from_slice(&c0_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(c0_json["done"], false);
    assert_eq!(c0_json["uploadedPartsCount"], 1);

    // Simulated PAUSE -> query server status before resuming
    let status_json = json_req(
        &app,
        &cookie,
        "GET",
        &format!("/file-service/upload/status/{sid}"),
        serde_json::json!({}),
    )
    .await;
    assert_eq!(status_json["uploadedPartsCount"], 1);
    assert_eq!(status_json["uploadedBytes"], part_size as u64);

    // RESUME chunks 1 & 2
    let c1_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/file-service/upload/chunk/{sid}/1"))
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, "application/octet-stream")
                .body(Body::from(payload[part_size..2 * part_size].to_vec()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(c1_res.status(), StatusCode::OK);

    let c2_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/file-service/upload/chunk/{sid}/2"))
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, "application/octet-stream")
                .body(Body::from(payload[2 * part_size..].to_vec()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(c2_res.status(), StatusCode::OK);
    let c2_json: serde_json::Value =
        serde_json::from_slice(&c2_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(c2_json["done"], true);
    let file_id = c2_json["file"]["_id"].as_str().unwrap().to_string();
    assert_eq!(c2_json["file"]["metadata"]["partCount"], 3);

    // Download & verify SHA-256 matches original bytes bit-for-bit
    let dl_bytes = download_bytes(&app, &cookie, &file_id).await;
    assert_eq!(dl_bytes.len(), payload.len());
    assert_eq!(sha256_hex(&dl_bytes), expected_sha);
    println!("RESUMABLE PAUSE + RESUME + DOWNLOAD SHA-256 OK");

    // 2. Resumable Cancel deletes partial Telegram chunk cleanly
    let cancel_init = json_req(
        &app,
        &cookie,
        "POST",
        "/file-service/upload/init",
        serde_json::json!({
            "filename": "cancel-test.bin",
            "parent": "/",
            "totalSize": part_size + 1000,
            "sha256": expected_sha,
            "partSize": part_size,
        }),
    )
    .await;
    let cancel_sid = cancel_init["sessionId"].as_str().unwrap().to_string();
    let _ = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/file-service/upload/chunk/{cancel_sid}/0"))
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, "application/octet-stream")
                .body(Body::from(payload[..part_size].to_vec()))
                .unwrap(),
        )
        .await
        .unwrap();
    let cancel_del = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri(format!("/file-service/upload/cancel/{cancel_sid}"))
                .header(header::COOKIE, &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cancel_del.status(), StatusCode::OK);
    let cancel_json: serde_json::Value =
        serde_json::from_slice(&cancel_del.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(cancel_json["deletedParts"], 1);
    println!("RESUMABLE CANCEL TELEGRAM CLEANUP OK");

    // Cleanup completed file & test user
    let _ = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri("/file-service/remove")
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::json!({ "id": file_id }).to_string()))
                .unwrap(),
        )
        .await;
    let _ = state
        .files()
        .delete_many(bson::doc! { "metadata.owner": &user_id })
        .await;
    if let Ok(uoid) = bson::oid::ObjectId::parse_str(&user_id) {
        let _ = state
            .users()
            .delete_one(bson::doc! { "_id": uoid })
            .await;
    }
}


#[tokio::test]
#[ignore = "Requires live TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in .env"]
async fn step3_features_e2e() {
    let cfg = AppConfig::from_env();
    assert!(cfg.telegram_credentials().is_some(), ".env must be set");
    let state = AppState::init(cfg.clone()).await.expect("MongoDB connect");
    let app = build_app(state.clone());

    let email = format!("step3-{}@tdrive.local", uuid::Uuid::new_v4());
    let reg_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/user-service/create")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "email": email, "password": "strongpassword123" })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(reg_res.status(), StatusCode::OK);
    let cookie = reg_res
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap().to_string())
        .collect::<Vec<_>>()
        .join("; ");
    let me = json_req(&app, &cookie, "GET", "/user-service/user", serde_json::json!({})).await;
    let user_id = me["_id"].as_str().unwrap().to_string();

    // 1. Upload active file + disposable file -> trash disposable -> Empty Trash -> active file MUST survive!
    let keep_bytes = b"Keep this active file safe during Empty Trash!".to_vec();
    let keep_sha = sha256_hex(&keep_bytes);
    let keep_dto = upload_multipart(&app, &cookie, "keep-me.txt", &keep_bytes).await;
    let keep_id = keep_dto["_id"].as_str().unwrap().to_string();

    let trash_dto = upload_multipart(&app, &cookie, "trash-me.txt", b"Trash payload").await;
    let trash_id = trash_dto["_id"].as_str().unwrap().to_string();
    json_req(&app, &cookie, "PATCH", "/file-service/trash", serde_json::json!({ "id": trash_id })).await;

    let empty_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri("/folder-service/remove-all")
                .header(header::COOKIE, &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(empty_res.status(), StatusCode::OK);

    // Confirm active file still exists & downloadable
    let dl_keep = download_bytes(&app, &cookie, &keep_id).await;
    assert_eq!(sha256_hex(&dl_keep), keep_sha);
    println!("EMPTY TRASH SAFETY OK: active file survived");

    // 2. Make a copy -> verify integrity -> search filters
    let copy_dto = json_req(&app, &cookie, "POST", "/file-service/copy", serde_json::json!({ "id": keep_id })).await;
    let copy_id = copy_dto["_id"].as_str().unwrap().to_string();
    assert_eq!(copy_dto["filename"], "Copy of keep-me.txt");
    assert_eq!(copy_dto["metadata"]["sha256"], keep_sha);

    let ver_dto = json_req(&app, &cookie, "POST", &format!("/file-service/verify/{copy_id}"), serde_json::json!({})).await;
    assert_eq!(ver_dto["ok"], true);
    assert_eq!(ver_dto["sha256"], keep_sha);
    println!("MAKE COPY + VERIFY INTEGRITY OK");

    let sr_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/file-service/list?typeFilter=text&dateFilter=today&minSize=10&maxSize=5000")
                .header(header::COOKIE, &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(sr_res.status(), StatusCode::OK);
    let sr_arr: serde_json::Value =
        serde_json::from_slice(&sr_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(sr_arr.as_array().unwrap().len(), 2);
    println!("SEARCH FILTERS OK");

    // 3. Share link with expiry + password
    let share_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!("/file-service/make-public/{keep_id}"))
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "expiresInHours": 2, "password": "pw99" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(share_res.status(), StatusCode::OK);
    let share_json: serde_json::Value =
        serde_json::from_slice(&share_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let tok = share_json["linkToken"].as_str().unwrap().to_string();
    assert_eq!(share_json["file"]["metadata"]["linkPasswordProtected"], true);

    let pub_info_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/file-service/public/info/{keep_id}/{tok}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(pub_info_res.status(), StatusCode::OK);
    let pub_info: serde_json::Value =
        serde_json::from_slice(&pub_info_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(pub_info["filename"], "Password-protected file");

    let no_pw_dl = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/file-service/public/download/{keep_id}/{tok}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(no_pw_dl.status(), StatusCode::UNAUTHORIZED);

    let unlocked = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/file-service/public/unlock/{keep_id}/{tok}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::json!({ "password": "pw99" }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unlocked.status(), StatusCode::OK);
    let unlocked_json: serde_json::Value =
        serde_json::from_slice(&unlocked.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(unlocked_json["filename"], "keep-me.txt");

    let pw_dl = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/file-service/public/download/{keep_id}/{tok}"))
                .header("X-Share-Password", "pw99")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(pw_dl.status(), StatusCode::OK);
    let pw_bytes = pw_dl.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(sha256_hex(&pw_bytes), keep_sha);
    println!("PASSWORD + EXPIRY SHARE LINK OK");

    // Cleanup Telegram parts + Mongo docs
    for fid in [&keep_id, &copy_id] {
        let _ = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("DELETE")
                    .uri("/file-service/remove")
                    .header(header::COOKIE, &cookie)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(serde_json::json!({ "id": fid }).to_string()))
                    .unwrap(),
            )
            .await;
    }
    let _ = state
        .files()
        .delete_many(bson::doc! { "metadata.owner": &user_id })
        .await;
    if let Ok(uoid) = bson::oid::ObjectId::parse_str(&user_id) {
        let _ = state
            .users()
            .delete_one(bson::doc! { "_id": uoid })
            .await;
    }
}

#[tokio::test]
#[ignore = "Requires live TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in .env"]
async fn parity_pass_e2e() {
    let cfg = AppConfig::from_env();
    assert!(cfg.telegram_credentials().is_some(), ".env must be set");
    let state = AppState::init(cfg).await.expect("MongoDB connect");
    let app = build_app(state.clone());

    let register_user = |email: String| {
        let app_c = app.clone();
        async move {
            let res = app_c
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/user-service/create")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            serde_json::json!({ "email": email, "password": "strongpassword123" })
                                .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::OK);
            let cookie = res
                .headers()
                .get_all(header::SET_COOKIE)
                .iter()
                .filter_map(|v| v.to_str().ok())
                .map(|s| s.split(';').next().unwrap().to_string())
                .collect::<Vec<_>>()
                .join("; ");
            let me = json_req(&app_c, &cookie, "GET", "/user-service/user", serde_json::json!({})).await;
            (cookie, me["_id"].as_str().unwrap().to_string())
        }
    };

    let email_a = format!("owner-{}@tdrive.local", uuid::Uuid::new_v4());
    let email_b = format!("collab-{}@tdrive.local", uuid::Uuid::new_v4());
    let (cookie_a, uid_a) = register_user(email_a.clone()).await;
    let (cookie_b, uid_b) = register_user(email_b.clone()).await;

    // 1. T-Drive Doc create + edit + SHA-256 verify
    let doc_json = json_req(
        &app,
        &cookie_a,
        "POST",
        "/file-service/doc/create",
        serde_json::json!({
            "title": "Architecture Notes",
            "parent": "/",
            "content": "# T-Drive\nInitial draft"
        }),
    )
    .await;
    let doc_id = doc_json["_id"].as_str().unwrap().to_string();
    assert_eq!(doc_json["filename"], "Architecture Notes.md");

    let updated_content = "# T-Drive\nUpdated specification text";
    let saved_json = json_req(
        &app,
        &cookie_a,
        "PUT",
        &format!("/file-service/doc/{doc_id}"),
        serde_json::json!({ "content": updated_content }),
    )
    .await;
    assert_eq!(saved_json["metadata"]["sha256"], sha256_hex(updated_content.as_bytes()));
    let dl_doc = download_bytes(&app, &cookie_a, &doc_id).await;
    assert_eq!(String::from_utf8_lossy(&dl_doc), updated_content);

    // 2. Lock prevents rename; Unlock restores rename + Description + Folder Color + Shortcut
    json_req(&app, &cookie_a, "PATCH", "/file-service/lock", serde_json::json!({ "id": doc_id, "locked": true })).await;
    let locked_ren = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri("/file-service/rename")
                .header(header::COOKIE, &cookie_a)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::json!({ "id": doc_id, "title": "Blocked.md" }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(locked_ren.status(), StatusCode::FORBIDDEN);

    json_req(&app, &cookie_a, "PATCH", "/file-service/lock", serde_json::json!({ "id": doc_id, "locked": false })).await;
    json_req(&app, &cookie_a, "PATCH", "/file-service/description", serde_json::json!({ "id": doc_id, "description": "Design notes" })).await;

    let fld = json_req(&app, &cookie_a, "POST", "/folder-service/create", serde_json::json!({ "name": "Colored", "parent": "/" })).await;
    let fid = fld["_id"].as_str().unwrap().to_string();
    let colored = json_req(&app, &cookie_a, "PATCH", "/folder-service/color", serde_json::json!({ "id": fid, "color": "#0B57D0" })).await;
    assert_eq!(colored["color"], "#0B57D0");

    let sc = json_req(&app, &cookie_a, "POST", "/file-service/shortcut", serde_json::json!({ "fileId": doc_id, "parentID": fid })).await;
    let sc_id = sc["_id"].as_str().unwrap().to_string();
    let sc_dl = download_bytes(&app, &cookie_a, &sc_id).await;
    assert_eq!(String::from_utf8_lossy(&sc_dl), updated_content);

    // 3. Multi-user Shared With Me (Viewer downloads, cannot rename -> Revoke)
    let sh = json_req(
        &app,
        &cookie_a,
        "POST",
        &format!("/file-service/share-user/{doc_id}"),
        serde_json::json!({ "email": email_b, "role": "viewer" }),
    )
    .await;
    assert_eq!(sh["metadata"]["sharedWith"][0]["email"], email_b);

    let swm_list = json_req(&app, &cookie_b, "GET", "/file-service/shared-with-me", serde_json::json!({})).await;
    assert_eq!(swm_list.as_array().unwrap().len(), 1);
    let b_dl = download_bytes(&app, &cookie_b, &doc_id).await;
    assert_eq!(String::from_utf8_lossy(&b_dl), updated_content);

    let viewer_ren = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri("/file-service/rename")
                .header(header::COOKIE, &cookie_b)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::json!({ "id": doc_id, "title": "Nope.md" }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(viewer_ren.status(), StatusCode::FORBIDDEN);

    let act_list = json_req(&app, &cookie_a, "GET", &format!("/file-service/activity/{doc_id}"), serde_json::json!({})).await;
    assert!(act_list.as_array().unwrap().len() >= 3);

    // Cleanup Telegram parts + test users
    let _ = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri("/file-service/remove")
                .header(header::COOKIE, &cookie_a)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::json!({ "id": sc_id }).to_string()))
                .unwrap(),
        )
        .await;
    let _ = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri("/file-service/remove")
                .header(header::COOKIE, &cookie_a)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::json!({ "id": doc_id }).to_string()))
                .unwrap(),
        )
        .await;
    let _ = state.files().delete_many(bson::doc! { "metadata.owner": &uid_a }).await;
    let _ = state.folders().delete_many(bson::doc! { "owner": &uid_a }).await;
    let _ = state.activities().delete_many(bson::doc! { "itemId": &doc_id }).await;
    for u in [&uid_a, &uid_b] {
        if let Ok(uoid) = bson::oid::ObjectId::parse_str(u) {
            let _ = state.users().delete_one(bson::doc! { "_id": uoid }).await;
        }
    }
    println!("PARITY PASS E2E OK");
}

#[tokio::test]
#[ignore = "Requires live TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in .env"]
async fn cross_device_vault_manifest_sync_e2e() {
    let cfg = AppConfig::from_env();
    let (token, chat_id) = match cfg.telegram_credentials() {
        Some((t, c)) => (t.to_string(), c.to_string()),
        None => return,
    };

    let state = AppState::init(cfg).await.expect("MongoDB connect");
    let app = build_app(state.clone());

    let register_user = |email: String| {
        let app_c = app.clone();
        async move {
            let res = app_c
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/user-service/create")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            serde_json::json!({ "email": email, "password": "strongpassword123" })
                                .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::OK);
            let cookie = res
                .headers()
                .get_all(header::SET_COOKIE)
                .iter()
                .filter_map(|v| v.to_str().ok())
                .map(|s| s.split(';').next().unwrap().to_string())
                .collect::<Vec<_>>()
                .join("; ");
            let me = json_req(&app_c, &cookie, "GET", "/user-service/user", serde_json::json!({})).await;
            (cookie, me["_id"].as_str().unwrap().to_string())
        }
    };

    // Account A simulates Device 1 creating a folder and encrypted doc, then pinning manifest
    let (cookie_a, uid_a) = register_user(format!("sync-a-{}@tdrive.local", uuid::Uuid::new_v4())).await;
    let folder = json_req(
        &app,
        &cookie_a,
        "POST",
        "/folder-service/create",
        serde_json::json!({ "name": "Synced Folder", "parent": "/" }),
    )
    .await;
    let folder_id = folder["_id"].as_str().unwrap().to_string();

    let created = json_req(
        &app,
        &cookie_a,
        "POST",
        "/file-service/doc/create",
        serde_json::json!({
            "title": "CrossDeviceNote",
            "parent": &folder_id,
            "content": "Cross-device encrypted Telegram sync payload!"
        }),
    )
    .await;
    let file_id_a = created["_id"].as_str().unwrap().to_string();

    // Publish manifest synchronously to ensure pinned message exists in Telegram before Device 2 syncs
    let user_a = state
        .users()
        .find_one(bson::doc! { "_id": bson::oid::ObjectId::parse_str(&uid_a).unwrap() })
        .await
        .unwrap()
        .unwrap();
    let uk_a = tdrive_backend::crypto::unwrap_key(
        &tdrive_backend::crypto::derive_kek("strongpassword123", &user_a.kdf_salt.bytes).unwrap(),
        &user_a.wrapped_user_key.bytes,
        &user_a.wrapped_user_key_nonce.bytes,
    )
    .unwrap();
    let creds = tdrive_backend::storage::TelegramCredentials {
        bot_token: token.clone(),
        chat_id: chat_id.clone(),
        api_base: state.config.telegram_api_base.clone(),
    };
    let pinned = tdrive_backend::services::vault_sync::publish_vault_manifest(&state, &uid_a, &uk_a, &creds)
        .await
        .unwrap();
    assert!(pinned, "Bot must have Pin Messages permission in the storage group");

    // Account B simulates Device 2 (fresh account / fresh local userKey) connecting the same bot token + chat_id
    let (cookie_b, uid_b) = register_user(format!("sync-b-{}@tdrive.local", uuid::Uuid::new_v4())).await;
    let setup_b = json_req(
        &app,
        &cookie_b,
        "POST",
        "/file-service/telegram/setup",
        serde_json::json!({ "botToken": &token, "chatId": &chat_id }),
    )
    .await;
    assert_eq!(setup_b["configured"], true);
    assert!(setup_b["syncedFiles"].as_u64().unwrap_or(0) >= 1);
    assert!(setup_b["syncedFolders"].as_u64().unwrap_or(0) >= 1);

    // Also calling POST /file-service/telegram/sync again should be idempotent (0 duplicates)
    let resync = json_req(&app, &cookie_b, "POST", "/file-service/telegram/sync", serde_json::json!({})).await;
    assert_eq!(resync["syncedFiles"].as_u64().unwrap(), 0);

    // Account B lists its synced files & downloads the file uploaded by Device 1
    let folders_b = json_req(&app, &cookie_b, "GET", "/folder-service/list?parent=%2F", serde_json::json!({})).await;
    let folder_b_id = folders_b
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["name"] == "Synced Folder")
        .expect("Synced Folder missing on Device 2")["_id"]
        .as_str()
        .unwrap()
        .to_string();

    let files_b = json_req(
        &app,
        &cookie_b,
        "GET",
        &format!("/file-service/list?parent={folder_b_id}"),
        serde_json::json!({}),
    )
    .await;
    let file_b_id = files_b
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["filename"] == "CrossDeviceNote.md")
        .expect("CrossDeviceNote.md missing on Device 2")["_id"]
        .as_str()
        .unwrap()
        .to_string();

    let dl_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(&format!("/file-service/download/{file_b_id}"))
                .header(header::COOKIE, &cookie_b)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(dl_resp.status(), StatusCode::OK);
    let dl_bytes = axum::body::to_bytes(dl_resp.into_body(), usize::MAX).await.unwrap();
    assert_eq!(&dl_bytes[..], b"Cross-device encrypted Telegram sync payload!");

    // Cleanup Telegram parts + pinned manifest + DB docs
    let _ = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri("/file-service/remove")
                .header(header::COOKIE, &cookie_a)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::json!({ "id": file_id_a }).to_string()))
                .unwrap(),
        )
        .await;
    tokio::time::sleep(std::time::Duration::from_millis(800)).await;
    if let Ok(chat_info) = state.storage.client().get_chat(&state.config.telegram_api_base, &token, &chat_id).await {
        if chat_info.pinned_caption.as_deref() == Some(tdrive_backend::services::vault_sync::VAULT_MANIFEST_CAPTION) {
            if let Some(mid) = chat_info.pinned_message_id {
                let _ = state.storage.client().delete_message(&creds, mid).await;
            }
        }
    }
    let _ = state.files().delete_many(bson::doc! { "metadata.owner": { "$in": [&uid_a, &uid_b] } }).await;
    let _ = state.folders().delete_many(bson::doc! { "owner": { "$in": [&uid_a, &uid_b] } }).await;
    let _ = state.activities().delete_many(bson::doc! { "itemId": &file_id_a }).await;
    for u in [&uid_a, &uid_b] {
        if let Ok(uoid) = bson::oid::ObjectId::parse_str(u) {
            let _ = state.users().delete_one(bson::doc! { "_id": uoid }).await;
        }
    }
    println!("CROSS-DEVICE VAULT SYNC E2E OK");
}

#[tokio::test]
#[ignore = "Requires live TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in .env"]
async fn parallel_resumable_upload_10mb_benchmark_and_sessions_e2e() {
    use std::time::Instant;
    let cfg = AppConfig::from_env();
    let (token, chat_id) = match cfg.telegram_credentials() {
        Some((t, c)) => (t.to_string(), c.to_string()),
        None => return,
    };
    let state = AppState::init(cfg).await.expect("MongoDB connect");
    let app = build_app(state.clone());

    let email = format!("parallel-10mb-{}@tdrive.local", uuid::Uuid::new_v4());
    let reg = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/user-service/create")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "email": email, "password": "strongpassword123" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(reg.status(), StatusCode::OK);
    let cookie = reg
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap().to_string())
        .collect::<Vec<_>>()
        .join("; ");
    let me = json_req(&app, &cookie, "GET", "/user-service/user", serde_json::json!({})).await;
    let uid = me["_id"].as_str().unwrap().to_string();

    // Create 10 MB pseudo-random payload
    let total_size = 10 * 1024 * 1024usize;
    let mut raw = vec![0u8; total_size];
    for (i, b) in raw.iter_mut().enumerate() {
        *b = ((i * 31 + (i >> 8)) & 0xFF) as u8;
    }
    let expected_sha = sha256_hex(&raw);

    let t_up = Instant::now();
    // Instant init WITHOUT blocking on pre-hash (parallel: true)
    let init_res = json_req(
        &app,
        &cookie,
        "POST",
        "/file-service/upload/init",
        serde_json::json!({
            "filename": "parallel-10mb.bin",
            "parent": "/",
            "totalSize": total_size,
            "parallel": true
        }),
    )
    .await;
    let sid = init_res["sessionId"].as_str().unwrap().to_string();
    let part_size = init_res["partSize"].as_u64().unwrap() as usize;
    let total_parts = init_res["totalParts"].as_u64().unwrap() as usize;
    assert_eq!(total_parts, 3);

    // Check reload-recovery endpoint lists unfinished session cleanly
    let sessions = json_req(&app, &cookie, "GET", "/file-service/upload/sessions", serde_json::json!({})).await;
    assert!(sessions.as_array().unwrap().iter().any(|s| s["sessionId"] == sid));

    // Upload chunks in reverse order (2, 1, 0) concurrently to prove out-of-order parallelism
    let mut futs = Vec::new();
    for idx in (0..total_parts).rev() {
        let start = idx * part_size;
        let end = (start + part_size).min(total_size);
        let chunk_bytes = raw[start..end].to_vec();
        let app_c = app.clone();
        let ck = cookie.clone();
        let s_id = sid.clone();
        futs.push(tokio::spawn(async move {
            let resp = app_c
                .oneshot(
                    Request::builder()
                        .method("PUT")
                        .uri(&format!("/file-service/upload/chunk/{s_id}/{idx}"))
                        .header(header::COOKIE, &ck)
                        .body(Body::from(chunk_bytes))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
        }));
    }
    for f in futs {
        f.await.unwrap();
    }

    // Finalize with computed SHA-256
    let fin = json_req(
        &app,
        &cookie,
        "POST",
        &format!("/file-service/upload/finalize/{sid}"),
        serde_json::json!({ "sha256": expected_sha }),
    )
    .await;
    assert_eq!(fin["done"], true);
    let upload_ms = t_up.elapsed().as_millis();
    let file_id = fin["file"]["_id"].as_str().unwrap().to_string();

    // Benchmark 10 MB parallel download
    let t_dl = Instant::now();
    let dl_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(&format!("/file-service/download/{file_id}"))
                .header(header::COOKIE, &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(dl_resp.status(), StatusCode::OK);
    let dl_bytes = axum::body::to_bytes(dl_resp.into_body(), usize::MAX).await.unwrap();
    let download_ms = t_dl.elapsed().as_millis();
    assert_eq!(sha256_hex(&dl_bytes), expected_sha);

    println!("PARALLEL_10MB_BENCH upload_ms={upload_ms} download_ms={download_ms}");

    // Cleanup Telegram parts + DB docs
    let _ = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri("/file-service/remove")
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::json!({ "id": file_id }).to_string()))
                .unwrap(),
        )
        .await;
    let _ = state.files().delete_many(bson::doc! { "metadata.owner": &uid }).await;
    if let Ok(uoid) = bson::oid::ObjectId::parse_str(&uid) {
        let _ = state.users().delete_one(bson::doc! { "_id": uoid }).await;
    }
    let _ = (token, chat_id);
}

#[tokio::test]
async fn tombstones_hygiene_and_session_cleanup_endpoints_work() {
    let cfg = AppConfig::from_env();
    let state = AppState::init(cfg).await.expect("MongoDB connect");
    let app = build_app(state.clone());

    let email = format!("tomb-{}@tdrive.local", uuid::Uuid::new_v4());
    let reg = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/user-service/create")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "email": email, "password": "strongpassword123" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(reg.status(), StatusCode::OK);
    let cookie = reg
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap().to_string())
        .collect::<Vec<_>>()
        .join("; ");
    let me = json_req(&app, &cookie, "GET", "/user-service/user", serde_json::json!({})).await;
    let uid = me["_id"].as_str().unwrap().to_string();

    // Seed a >48h tombstone record directly to verify GET + retry + dismiss/clear APIs
    let sent_over_48h = bson::DateTime::from_chrono(chrono::Utc::now() - chrono::Duration::hours(72));
    let tomb = tdrive_backend::models::DeletedTombstoneDoc {
        id: bson::oid::ObjectId::new(),
        owner: uid.clone(),
        file_id_ref: "test-file-ref".to_string(),
        chat_id: "-100999".to_string(),
        message_id: 987654,
        file_id: "tg-file-987".to_string(),
        sent_at: sent_over_48h,
        reason: "Bad Request: message can't be deleted for everyone".to_string(),
        attempts: 1,
        last_attempt_at: bson::DateTime::now(),
        created_at: bson::DateTime::now(),
    };
    state.tombstones().insert_one(&tomb).await.unwrap();

    let list = json_req(&app, &cookie, "GET", "/file-service/tombstones", serde_json::json!({})).await;
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["olderThan48Hours"], true);

    let tid = tomb.id.to_hex();
    let del = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri(&format!("/file-service/tombstones/{tid}"))
                .header(header::COOKIE, &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(del.status(), StatusCode::OK);

    let list_after = json_req(&app, &cookie, "GET", "/file-service/tombstones", serde_json::json!({})).await;
    assert_eq!(list_after.as_array().unwrap().len(), 0);

    // Cleanup abandoned upload sessions works even when empty
    let clean = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri("/file-service/upload/sessions/cleanup")
                .header(header::COOKIE, &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(clean.status(), StatusCode::OK);

    if let Ok(uoid) = bson::oid::ObjectId::parse_str(&uid) {
        let _ = state.users().delete_one(bson::doc! { "_id": uoid }).await;
    }
}

#[tokio::test]
async fn section2_collab_roles_comments_restrictions_and_live_e2e() {
    use axum::{
        extract::Path as AxPath,
        routing::{get, post},
        Json, Router,
    };
    use std::sync::{
        atomic::{AtomicI64, Ordering},
        Arc,
    };
    use tokio::sync::Mutex;

    let msg_seq = Arc::new(AtomicI64::new(500));
    let stored_blobs: Arc<Mutex<std::collections::HashMap<String, Vec<u8>>>> =
        Arc::new(Mutex::new(std::collections::HashMap::new()));

    let seq_clone = msg_seq.clone();
    let blobs_up = stored_blobs.clone();
    let blobs_dl = stored_blobs.clone();

    let mock_tg = Router::new()
        .route(
            "/botstub-token/sendDocument",
            post(move |mut mp: axum::extract::Multipart| {
                let seq = seq_clone.clone();
                let blobs = blobs_up.clone();
                async move {
                    let mut doc_bytes = Vec::new();
                    while let Ok(Some(field)) = mp.next_field().await {
                        if field.name() == Some("document") {
                            if let Ok(b) = field.bytes().await {
                                doc_bytes = b.to_vec();
                            }
                        }
                    }
                    let mid = seq.fetch_add(1, Ordering::SeqCst);
                    let fid = format!("tg_file_{mid}");
                    blobs.lock().await.insert(fid.clone(), doc_bytes);
                    Json(serde_json::json!({
                        "ok": true,
                        "result": {
                            "message_id": mid,
                            "date": chrono::Utc::now().timestamp(),
                            "document": {
                                "file_id": fid,
                                "file_unique_id": format!("uniq_{mid}"),
                                "file_size": 100
                            }
                        }
                    }))
                }
            }),
        )
        .route(
            "/botstub-token/getFile",
            get(
                |axum::extract::Query(q): axum::extract::Query<
                    std::collections::HashMap<String, String>,
                >| async move {
                    let fid = q.get("file_id").cloned().unwrap_or_default();
                    Json(serde_json::json!({
                        "ok": true,
                        "result": {
                            "file_id": fid,
                            "file_path": format!("docs/{fid}.enc")
                        }
                    }))
                },
            ),
        )
        .route(
            "/file/botstub-token/docs/:file_name",
            get(move |AxPath(file_name): AxPath<String>| {
                let blobs = blobs_dl.clone();
                async move {
                    let key = file_name.trim_end_matches(".enc").to_string();
                    let data = blobs.lock().await.get(&key).cloned().unwrap_or_default();
                    (StatusCode::OK, data)
                }
            }),
        )
        .route(
            "/botstub-token/deleteMessage",
            post(|| async {
                Json(serde_json::json!({ "ok": true, "result": true }))
            }),
        );

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let tg_addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, mock_tg).await;
    });

    let mut cfg = AppConfig::from_env();
    cfg.telegram_bot_token = Some("stub-token".to_string());
    cfg.telegram_chat_id = Some("-100999".to_string());
    cfg.telegram_api_base = format!("http://{tg_addr}");
    if std::env::var("MONGODB_URL").ok().filter(|s| !s.is_empty()).is_none() {
        cfg.mongodb_url = "mongodb://127.0.0.1:27017/tdrive_test_sec2".to_string();
    }

    let state = AppState::init(cfg).await.expect("MongoDB connect");
    let app = build_app(state.clone());

    let register_user = |prefix: &str| {
        let app = app.clone();
        let email = format!("{prefix}-{}@tdrive.local", uuid::Uuid::new_v4());
        async move {
            let res = app
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/user-service/create")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            serde_json::json!({ "email": email, "password": "strongpassword123" })
                                .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::OK);
            let cookie = res
                .headers()
                .get_all(header::SET_COOKIE)
                .iter()
                .filter_map(|v| v.to_str().ok())
                .map(|s| s.split(';').next().unwrap().to_string())
                .collect::<Vec<_>>()
                .join("; ");
            let body = res.into_body().collect().await.unwrap().to_bytes();
            let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
            (v["user"]["_id"].as_str().unwrap().to_string(), email, cookie)
        }
    };

    let (owner_id, _owner_email, owner_cookie) = register_user("s2-owner").await;
    let (editor_id, editor_email, editor_cookie) = register_user("s2-editor").await;
    let (commenter_id, commenter_email, commenter_cookie) = register_user("s2-comm").await;
    let (viewer_id, viewer_email, viewer_cookie) = register_user("s2-view").await;

    // 1. Owner creates a T-Drive Markdown document
    let created = json_req(
        &app,
        &owner_cookie,
        "POST",
        "/file-service/doc/create",
        serde_json::json!({ "title": "Spec", "parent": "/", "content": "Initial draft" }),
    )
    .await;
    let file_id = created["_id"].as_str().unwrap().to_string();

    // 2. Batch share commenter + viewer as viewer, then promote commenter & add editor
    let _ = json_req(
        &app,
        &owner_cookie,
        "POST",
        &format!("/file-service/share-user/{file_id}"),
        serde_json::json!({
            "email": format!("{commenter_email}, {viewer_email}"),
            "role": "viewer"
        }),
    )
    .await;
    let _ = json_req(
        &app,
        &owner_cookie,
        "POST",
        &format!("/file-service/share-user/{file_id}"),
        serde_json::json!({ "email": editor_email, "role": "editor" }),
    )
    .await;
    let after_roles = json_req(
        &app,
        &owner_cookie,
        "POST",
        &format!("/file-service/share-user/{file_id}"),
        serde_json::json!({ "email": commenter_email, "role": "commenter" }),
    )
    .await;
    assert_eq!(after_roles["metadata"]["sharedWith"].as_array().unwrap().len(), 3);

    // 3. Owner tightens sharing restrictions: editorsCanShare=false, viewersCanDownload=false
    let locked_acl = json_req(
        &app,
        &owner_cookie,
        "PATCH",
        &format!("/file-service/share-settings/{file_id}"),
        serde_json::json!({ "editorsCanShare": false, "viewersCanDownload": false }),
    )
    .await;
    assert_eq!(locked_acl["metadata"]["editorsCanShare"], false);
    assert_eq!(locked_acl["metadata"]["viewersCanDownload"], false);

    // Editor cannot share when editorsCanShare=false
    let ed_share = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(&format!("/file-service/share-user/{file_id}"))
                .header(header::COOKIE, &editor_cookie)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "email": "someone@tdrive.local", "role": "viewer" })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ed_share.status(), StatusCode::FORBIDDEN);

    // Viewer blocked from download and Make a copy, allowed inline preview
    let vw_dl = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(&format!("/file-service/download/{file_id}"))
                .header(header::COOKIE, &viewer_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(vw_dl.status(), StatusCode::FORBIDDEN);

    let vw_copy = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/file-service/copy")
                .header(header::COOKIE, &viewer_cookie)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::json!({ "id": &file_id }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(vw_copy.status(), StatusCode::FORBIDDEN);

    let vw_prev = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(&format!("/file-service/preview/{file_id}"))
                .header(header::COOKIE, &viewer_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(vw_prev.status(), StatusCode::OK);

    // 4. Commenter blocked from direct write, allowed to comment & suggest edits
    let cm_write = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(&format!("/file-service/doc/{file_id}"))
                .header(header::COOKIE, &commenter_cookie)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "content": "Illegal write" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cm_write.status(), StatusCode::FORBIDDEN);

    let suggestion = json_req(
        &app,
        &commenter_cookie,
        "POST",
        &format!("/file-service/comments/{file_id}"),
        serde_json::json!({
            "kind": "suggestion",
            "text": "Clarify header",
            "suggestedContent": "Accepted collaborative draft"
        }),
    )
    .await;
    let sug_id = suggestion["_id"].as_str().unwrap().to_string();

    // Editor accepts the suggestion -> updates encrypted doc bytes
    let accepted = json_req(
        &app,
        &editor_cookie,
        "PATCH",
        &format!("/file-service/comments/{file_id}/{sug_id}"),
        serde_json::json!({ "status": "accepted" }),
    )
    .await;
    assert_eq!(accepted["comment"]["status"], "accepted");

    let owner_dl = download_bytes(&app, &owner_cookie, &file_id).await;
    assert_eq!(
        String::from_utf8(owner_dl).unwrap(),
        "Accepted collaborative draft"
    );

    // 5. Live SSE co-editing patch from editor updates room draft; commenter blocked from patching
    let cm_patch = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(&format!("/file-service/doc/{file_id}/live"))
                .header(header::COOKIE, &commenter_cookie)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "content": "No", "clientId": "c-cm" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cm_patch.status(), StatusCode::FORBIDDEN);

    let ed_patch = json_req(
        &app,
        &editor_cookie,
        "POST",
        &format!("/file-service/doc/{file_id}/live"),
        serde_json::json!({ "content": "Live draft v2", "clientId": "c-ed" }),
    )
    .await;
    assert_eq!(ed_patch["ok"], true);
    assert_eq!(ed_patch["rev"], 2);

    // Cleanup test docs
    let _ = state.comments().delete_many(bson::doc! { "fileId": &file_id }).await;
    if let Ok(foid) = bson::oid::ObjectId::parse_str(&file_id) {
        let _ = state.files().delete_one(bson::doc! { "_id": foid }).await;
    }
    for uid in [owner_id, editor_id, commenter_id, viewer_id] {
        if let Ok(uoid) = bson::oid::ObjectId::parse_str(&uid) {
            let _ = state.users().delete_one(bson::doc! { "_id": uoid }).await;
        }
    }
}

#[tokio::test]
async fn section3_editors_forms_and_companion_e2e() {
    use axum::{routing::post, Json, Router};
    use std::sync::atomic::{AtomicI64, Ordering};
    use std::sync::Arc;

    let msg_seq = Arc::new(AtomicI64::new(900));
    let seq_clone = msg_seq.clone();
    let mock_tg = Router::new()
        .route(
            "/botstub-token/sendDocument",
            post(move || {
                let seq = seq_clone.clone();
                async move {
                    let mid = seq.fetch_add(1, Ordering::SeqCst);
                    Json(serde_json::json!({
                        "ok": true,
                        "result": {
                            "message_id": mid,
                            "date": chrono::Utc::now().timestamp(),
                            "document": {
                                "file_id": format!("tg_s3_{mid}"),
                                "file_unique_id": format!("u_s3_{mid}"),
                                "file_size": 128
                            }
                        }
                    }))
                }
            }),
        )
        .route(
            "/botstub-token/deleteMessage",
            post(|| async { Json(serde_json::json!({ "ok": true, "result": true })) }),
        );

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let tg_addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, mock_tg).await;
    });

    let mut cfg = AppConfig::from_env();
    cfg.telegram_bot_token = Some("stub-token".to_string());
    cfg.telegram_chat_id = Some("-100999".to_string());
    cfg.telegram_api_base = format!("http://{tg_addr}");
    if std::env::var("MONGODB_URL").ok().filter(|s| !s.is_empty()).is_none() {
        cfg.mongodb_url = "mongodb://127.0.0.1:27017/tdrive_test_sec3".to_string();
    }

    let state = AppState::init(cfg).await.expect("MongoDB connect");
    let app = build_app(state.clone());

    let register = |prefix: &str| {
        let app = app.clone();
        let email = format!("{prefix}-{}@tdrive.local", uuid::Uuid::new_v4());
        async move {
            let res = app
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/user-service/create")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            serde_json::json!({ "email": email, "password": "strongpassword123" })
                                .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::OK);
            let cookie = res
                .headers()
                .get_all(header::SET_COOKIE)
                .iter()
                .filter_map(|v| v.to_str().ok())
                .map(|s| s.split(';').next().unwrap().to_string())
                .collect::<Vec<_>>()
                .join("; ");
            let body = res.into_body().collect().await.unwrap().to_bytes();
            let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
            (v["user"]["_id"].as_str().unwrap().to_string(), email, cookie)
        }
    };

    let (owner_id, _owner_email, owner_cookie) = register("s3-owner").await;
    let (viewer_id, viewer_email, viewer_cookie) = register("s3-view").await;

    // 1. Multi-format built-in editors: Sheet, Slide, Form, Drawing, Vid
    let mut created_ids = Vec::new();
    for (title, ext, mime) in [
        ("Budget", ".tsheet", "application/vnd.tdrive-sheet"),
        ("Pitch", ".tslide", "application/vnd.tdrive-slide"),
        ("Feedback", ".tform", "application/vnd.tdrive-form"),
        ("Diagram", ".tdraw", "application/vnd.tdrive-drawing"),
        ("Demo", ".tvid", "application/vnd.tdrive-vid"),
    ] {
        let doc = json_req(
            &app,
            &owner_cookie,
            "POST",
            "/file-service/doc/create",
            serde_json::json!({
                "title": title,
                "parent": "/",
                "content": "{}",
                "extension": ext
            }),
        )
        .await;
        assert_eq!(doc["filename"], format!("{title}{ext}"));
        assert_eq!(doc["metadata"]["mimeType"], mime);
        created_ids.push((ext, doc["_id"].as_str().unwrap().to_string()));
    }

    // 2. Form response collection: share form with viewer -> viewer submits -> viewer blocked from listing -> owner sees & deletes
    let form_id = created_ids.iter().find(|(e, _)| *e == ".tform").unwrap().1.clone();
    let _ = json_req(
        &app,
        &owner_cookie,
        "POST",
        &format!("/file-service/share-user/{form_id}"),
        serde_json::json!({ "email": viewer_email, "role": "viewer" }),
    )
    .await;

    let sub = json_req(
        &app,
        &viewer_cookie,
        "POST",
        &format!("/file-service/forms/{form_id}/responses"),
        serde_json::json!({ "answers": { "q1": "Great UX!", "q2": 5 } }),
    )
    .await;
    let resp_id = sub["_id"].as_str().unwrap().to_string();

    let vw_list = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(&format!("/file-service/forms/{form_id}/responses"))
                .header(header::COOKIE, &viewer_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(vw_list.status(), StatusCode::FORBIDDEN);

    let owner_list = json_req(
        &app,
        &owner_cookie,
        "GET",
        &format!("/file-service/forms/{form_id}/responses"),
        serde_json::json!({}),
    )
    .await;
    assert_eq!(owner_list.as_array().unwrap().len(), 1);
    assert_eq!(owner_list[0]["answers"]["q1"], "Great UX!");

    let del_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri(&format!("/file-service/forms/{form_id}/responses/{resp_id}"))
                .header(header::COOKIE, &owner_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(del_resp.status(), StatusCode::OK);

    // 3. Companion Side Panel persistence (calendar, keep, task, contact, addon)
    let task = json_req(
        &app,
        &owner_cookie,
        "POST",
        "/companion-service/items",
        serde_json::json!({ "kind": "task", "title": "Ship Section 3", "dueAt": "2026-12-18" }),
    )
    .await;
    let task_id = task["_id"].as_str().unwrap().to_string();
    assert_eq!(task["completed"], false);

    let updated_task = json_req(
        &app,
        &owner_cookie,
        "PATCH",
        &format!("/companion-service/items/{task_id}"),
        serde_json::json!({ "completed": true }),
    )
    .await;
    assert_eq!(updated_task["completed"], true);

    let keep = json_req(
        &app,
        &owner_cookie,
        "POST",
        "/companion-service/items",
        serde_json::json!({ "kind": "keep", "title": "Release note", "body": "Zero cloud", "color": "#FEF7E0" }),
    )
    .await;
    let keep_id = keep["_id"].as_str().unwrap().to_string();

    let tasks_only = json_req(
        &app,
        &owner_cookie,
        "GET",
        "/companion-service/items?kind=task",
        serde_json::json!({}),
    )
    .await;
    assert_eq!(tasks_only.as_array().unwrap().len(), 1);

    let del_comp = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri(&format!("/companion-service/items/{keep_id}"))
                .header(header::COOKIE, &owner_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(del_comp.status(), StatusCode::OK);

    // Cleanup
    let _ = state.form_responses().delete_many(bson::doc! { "fileId": &form_id }).await;
    let _ = state.companion_items().delete_many(bson::doc! { "owner": &owner_id }).await;
    for (_, fid) in created_ids {
        if let Ok(foid) = bson::oid::ObjectId::parse_str(&fid) {
            let _ = state.files().delete_one(bson::doc! { "_id": foid }).await;
        }
    }
    for uid in [owner_id, viewer_id] {
        if let Ok(uoid) = bson::oid::ObjectId::parse_str(&uid) {
            let _ = state.users().delete_one(bson::doc! { "_id": uoid }).await;
        }
    }
}

#[tokio::test]
async fn section4_versions_search_filters_and_ai_e2e() {
    use axum::{
        extract::Path as AxPath,
        routing::{get, post},
        Json, Router,
    };
    use std::sync::{
        atomic::{AtomicI64, Ordering},
        Arc,
    };
    use tokio::sync::Mutex;

    let msg_seq = Arc::new(AtomicI64::new(1200));
    let stored_blobs: Arc<Mutex<std::collections::HashMap<String, Vec<u8>>>> =
        Arc::new(Mutex::new(std::collections::HashMap::new()));

    let seq_clone = msg_seq.clone();
    let blobs_up = stored_blobs.clone();
    let blobs_dl = stored_blobs.clone();

    let mock_tg = Router::new()
        .route(
            "/botstub-token/sendDocument",
            post(move |mut mp: axum::extract::Multipart| {
                let seq = seq_clone.clone();
                let blobs = blobs_up.clone();
                async move {
                    let mut doc_bytes = Vec::new();
                    while let Ok(Some(field)) = mp.next_field().await {
                        if field.name() == Some("document") {
                            if let Ok(b) = field.bytes().await {
                                doc_bytes = b.to_vec();
                            }
                        }
                    }
                    let mid = seq.fetch_add(1, Ordering::SeqCst);
                    let fid = format!("tg_s4_{mid}");
                    blobs.lock().await.insert(fid.clone(), doc_bytes);
                    Json(serde_json::json!({
                        "ok": true,
                        "result": {
                            "message_id": mid,
                            "date": chrono::Utc::now().timestamp(),
                            "document": {
                                "file_id": fid,
                                "file_unique_id": format!("u_s4_{mid}"),
                                "file_size": 100
                            }
                        }
                    }))
                }
            }),
        )
        .route(
            "/botstub-token/getFile",
            get(
                |axum::extract::Query(q): axum::extract::Query<
                    std::collections::HashMap<String, String>,
                >| async move {
                    let fid = q.get("file_id").cloned().unwrap_or_default();
                    Json(serde_json::json!({
                        "ok": true,
                        "result": {
                            "file_id": fid,
                            "file_path": format!("docs/{fid}.enc")
                        }
                    }))
                },
            ),
        )
        .route(
            "/file/botstub-token/docs/:file_name",
            get(move |AxPath(file_name): AxPath<String>| {
                let blobs = blobs_dl.clone();
                async move {
                    let key = file_name.trim_end_matches(".enc").to_string();
                    let data = blobs.lock().await.get(&key).cloned().unwrap_or_default();
                    (StatusCode::OK, data)
                }
            }),
        )
        .route(
            "/botstub-token/deleteMessage",
            post(|| async { Json(serde_json::json!({ "ok": true, "result": true })) }),
        );

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let tg_addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, mock_tg).await;
    });

    let mut cfg = AppConfig::from_env();
    cfg.telegram_bot_token = Some("stub-token".to_string());
    cfg.telegram_chat_id = Some("-100999".to_string());
    cfg.telegram_api_base = format!("http://{tg_addr}");
    if std::env::var("MONGODB_URL").ok().filter(|s| !s.is_empty()).is_none() {
        cfg.mongodb_url = "mongodb://127.0.0.1:27017/tdrive_test_sec4".to_string();
    }

    let state = AppState::init(cfg).await.expect("MongoDB connect");
    let app = build_app(state.clone());

    let email = format!("s4-owner-{}@tdrive.local", uuid::Uuid::new_v4());
    let collab_email = format!("s4-collab-{}@tdrive.local", uuid::Uuid::new_v4());

    let reg = |em: String| {
        let app = app.clone();
        async move {
            let res = app
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/user-service/create")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            serde_json::json!({ "email": em, "password": "strongpassword123" })
                                .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::OK);
            let cookie = res
                .headers()
                .get_all(header::SET_COOKIE)
                .iter()
                .filter_map(|v| v.to_str().ok())
                .map(|s| s.split(';').next().unwrap().to_string())
                .collect::<Vec<_>>()
                .join("; ");
            let body = res.into_body().collect().await.unwrap().to_bytes();
            let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
            (v["user"]["_id"].as_str().unwrap().to_string(), cookie)
        }
    };

    let (owner_id, owner_cookie) = reg(email.clone()).await;
    let (collab_id, collab_cookie) = reg(collab_email.clone()).await;

    // 1. Create Doc v1 -> edit to v2 -> list versions -> restore v1 -> verify decrypted content matches v1
    let doc = json_req(
        &app,
        &owner_cookie,
        "POST",
        "/file-service/doc/create",
        serde_json::json!({
            "title": "Roadmap",
            "parent": "/",
            "content": "Quarterly alpha target milestone"
        }),
    )
    .await;
    let file_id = doc["_id"].as_str().unwrap().to_string();

    let _ = json_req(
        &app,
        &owner_cookie,
        "PUT",
        &format!("/file-service/doc/{file_id}"),
        serde_json::json!({ "content": "Quarterly beta target milestone" }),
    )
    .await;

    let versions = json_req(
        &app,
        &owner_cookie,
        "GET",
        &format!("/file-service/versions/{file_id}"),
        serde_json::json!({}),
    )
    .await;
    assert_eq!(versions.as_array().unwrap().len(), 1);
    let ver1_id = versions[0]["_id"].as_str().unwrap().to_string();

    let restored = json_req(
        &app,
        &owner_cookie,
        "POST",
        &format!("/file-service/versions/{file_id}/{ver1_id}/restore"),
        serde_json::json!({}),
    )
    .await;
    assert_eq!(restored["_id"], file_id);

    let dl = download_bytes(&app, &owner_cookie, &file_id).await;
    assert_eq!(
        String::from_utf8(dl).unwrap(),
        "Quarterly alpha target milestone"
    );

    // 2. Rich search filters: description + titleOnly=false vs true, person, source=docs, todo=comments
    let _ = json_req(
        &app,
        &owner_cookie,
        "PATCH",
        "/file-service/description",
        serde_json::json!({ "id": &file_id, "description": "Secret phoenix architecture" }),
    )
    .await;
    let _ = json_req(
        &app,
        &owner_cookie,
        "POST",
        &format!("/file-service/share-user/{file_id}"),
        serde_json::json!({ "email": &collab_email, "role": "commenter" }),
    )
    .await;
    let _ = json_req(
        &app,
        &collab_cookie,
        "POST",
        &format!("/file-service/comments/{file_id}"),
        serde_json::json!({ "text": "Please review section 2" }),
    )
    .await;

    let desc_match = json_req(
        &app,
        &collab_cookie,
        "GET",
        &format!(
            "/file-service/list?search=phoenix&titleOnly=false&source=docs&location=shared&todo=comments&person={}",
            email
        ),
        serde_json::json!({}),
    )
    .await;
    assert_eq!(desc_match.as_array().unwrap().len(), 1);

    let title_only_miss = json_req(
        &app,
        &collab_cookie,
        "GET",
        "/file-service/list?search=phoenix&titleOnly=true&location=shared",
        serde_json::json!({}),
    )
    .await;
    assert_eq!(title_only_miss.as_array().unwrap().len(), 0);

    // 3. Ask T-Drive AI grounded search over decrypted file content + comments
    let ai = json_req(
        &app,
        &owner_cookie,
        "POST",
        "/file-service/ai/ask",
        serde_json::json!({ "question": "What milestones are in Roadmap?" }),
    )
    .await;
    assert_eq!(ai["citedFiles"].as_array().unwrap()[0]["filename"], "Roadmap.md");
    assert!(ai["citedFiles"][0]["excerpt"]
        .as_str()
        .unwrap()
        .contains("Quarterly alpha"));

    // Cleanup
    let _ = state.versions().delete_many(bson::doc! { "fileId": &file_id }).await;
    let _ = state.comments().delete_many(bson::doc! { "fileId": &file_id }).await;
    let _ = state.activities().delete_many(bson::doc! { "itemId": &file_id }).await;
    if let Ok(foid) = bson::oid::ObjectId::parse_str(&file_id) {
        let _ = state.files().delete_one(bson::doc! { "_id": foid }).await;
    }
    for uid in [owner_id, collab_id] {
        if let Ok(uoid) = bson::oid::ObjectId::parse_str(&uid) {
            let _ = state.users().delete_one(bson::doc! { "_id": uoid }).await;
        }
    }
}

#[tokio::test]
async fn section5_projects_computers_spam_purge_and_folder_acl_e2e() {
    use axum::{
        extract::Path as AxPath,
        routing::{get, post},
        Json, Router,
    };
    use std::sync::{
        atomic::{AtomicI64, Ordering},
        Arc,
    };
    use tokio::sync::Mutex;

    let msg_seq = Arc::new(AtomicI64::new(1500));
    let stored_blobs: Arc<Mutex<std::collections::HashMap<String, Vec<u8>>>> =
        Arc::new(Mutex::new(std::collections::HashMap::new()));

    let seq_clone = msg_seq.clone();
    let blobs_up = stored_blobs.clone();
    let blobs_dl = stored_blobs.clone();

    let mock_tg = Router::new()
        .route(
            "/botstub-token/sendDocument",
            post(move |mut mp: axum::extract::Multipart| {
                let seq = seq_clone.clone();
                let blobs = blobs_up.clone();
                async move {
                    let mut doc_bytes = Vec::new();
                    while let Ok(Some(field)) = mp.next_field().await {
                        if field.name() == Some("document") {
                            if let Ok(b) = field.bytes().await {
                                doc_bytes = b.to_vec();
                            }
                        }
                    }
                    let mid = seq.fetch_add(1, Ordering::SeqCst);
                    let fid = format!("tg_s5_{mid}");
                    blobs.lock().await.insert(fid.clone(), doc_bytes);
                    Json(serde_json::json!({
                        "ok": true,
                        "result": {
                            "message_id": mid,
                            "date": chrono::Utc::now().timestamp(),
                            "document": {
                                "file_id": fid,
                                "file_unique_id": format!("u_s5_{mid}"),
                                "file_size": 100
                            }
                        }
                    }))
                }
            }),
        )
        .route(
            "/botstub-token/getFile",
            get(
                |axum::extract::Query(q): axum::extract::Query<
                    std::collections::HashMap<String, String>,
                >| async move {
                    let fid = q.get("file_id").cloned().unwrap_or_default();
                    Json(serde_json::json!({
                        "ok": true,
                        "result": {
                            "file_id": fid,
                            "file_path": format!("docs/{fid}.enc")
                        }
                    }))
                },
            ),
        )
        .route(
            "/file/botstub-token/docs/:file_name",
            get(move |AxPath(file_name): AxPath<String>| {
                let blobs = blobs_dl.clone();
                async move {
                    let key = file_name.trim_end_matches(".enc").to_string();
                    let data = blobs.lock().await.get(&key).cloned().unwrap_or_default();
                    (StatusCode::OK, data)
                }
            }),
        )
        .route(
            "/botstub-token/deleteMessage",
            post(|| async { Json(serde_json::json!({ "ok": true, "result": true })) }),
        );

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let tg_addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, mock_tg).await;
    });

    let mut cfg = AppConfig::from_env();
    cfg.telegram_bot_token = Some("stub-token".to_string());
    cfg.telegram_chat_id = Some("-100999".to_string());
    cfg.telegram_api_base = format!("http://{tg_addr}");
    if std::env::var("MONGODB_URL").ok().filter(|s| !s.is_empty()).is_none() {
        cfg.mongodb_url = "mongodb://127.0.0.1:27017/tdrive_test_sec5".to_string();
    }

    let state = AppState::init(cfg).await.expect("MongoDB connect");
    let app = build_app(state.clone());

    let reg = |prefix: &str| {
        let app = app.clone();
        let email = format!("{prefix}-{}@tdrive.local", uuid::Uuid::new_v4());
        async move {
            let res = app
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/user-service/create")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            serde_json::json!({ "email": em_val(&email), "password": "strongpassword123" })
                                .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::OK);
            let cookie = res
                .headers()
                .get_all(header::SET_COOKIE)
                .iter()
                .filter_map(|v| v.to_str().ok())
                .map(|s| s.split(';').next().unwrap().to_string())
                .collect::<Vec<_>>()
                .join("; ");
            let body = res.into_body().collect().await.unwrap().to_bytes();
            let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
            (v["user"]["_id"].as_str().unwrap().to_string(), email, cookie)
        }
    };
    fn em_val(s: &str) -> &str { s }

    let (owner_id, _owner_email, owner_cookie) = reg("s5-owner").await;
    let (collab_id, collab_email, collab_cookie) = reg("s5-collab").await;

    // 1. Recursive Folder ACL Sharing
    let fld = json_req(
        &app,
        &owner_cookie,
        "POST",
        "/folder-service/create",
        serde_json::json!({ "name": "TeamFolder", "parent": "/" }),
    )
    .await;
    let folder_id = fld["_id"].as_str().unwrap().to_string();

    let child_doc = json_req(
        &app,
        &owner_cookie,
        "POST",
        "/file-service/doc/create",
        serde_json::json!({ "title": "Brief", "parent": &folder_id, "content": "Shared subtree doc" }),
    )
    .await;
    let child_id = child_doc["_id"].as_str().unwrap().to_string();

    let _ = json_req(
        &app,
        &owner_cookie,
        "POST",
        &format!("/folder-service/share-user/{folder_id}"),
        serde_json::json!({ "email": &collab_email, "role": "viewer" }),
    )
    .await;

    let shared_flds = json_req(
        &app,
        &collab_cookie,
        "GET",
        "/folder-service/shared-with-me",
        serde_json::json!({}),
    )
    .await;
    assert_eq!(shared_flds.as_array().unwrap().len(), 1);
    let dl_shared = download_bytes(&app, &collab_cookie, &child_id).await;
    assert_eq!(String::from_utf8(dl_shared).unwrap(), "Shared subtree doc");

    // 2. Projects + Suggestion Dismiss + Spam
    let proj = json_req(
        &app,
        &owner_cookie,
        "POST",
        "/project-service/create",
        serde_json::json!({ "name": "Q4 Launch" }),
    )
    .await;
    let proj_id = proj["_id"].as_str().unwrap().to_string();

    let _ = json_req(
        &app,
        &owner_cookie,
        "PATCH",
        "/project-service/assign",
        serde_json::json!({ "projectId": &proj_id, "itemId": &child_id, "itemType": "file", "assigned": true }),
    )
    .await;

    let proj_files = json_req(
        &app,
        &owner_cookie,
        "GET",
        &format!("/file-service/list?projectId={proj_id}"),
        serde_json::json!({}),
    )
    .await;
    assert_eq!(proj_files.as_array().unwrap().len(), 1);

    let _ = json_req(
        &app,
        &owner_cookie,
        "PATCH",
        "/file-service/dismiss-suggestion",
        serde_json::json!({ "id": &child_id, "dismissed": true }),
    )
    .await;
    let quick_after = json_req(
        &app,
        &owner_cookie,
        "GET",
        "/file-service/quick-list",
        serde_json::json!({}),
    )
    .await;
    assert!(quick_after
        .as_array()
        .unwrap()
        .iter()
        .all(|f| f["_id"].as_str() != Some(child_id.as_str())));

    let _ = json_req(
        &app,
        &owner_cookie,
        "PATCH",
        "/file-service/spam",
        serde_json::json!({ "id": &child_id, "spam": true }),
    )
    .await;
    let spam_list = json_req(
        &app,
        &owner_cookie,
        "GET",
        "/file-service/list?spamMode=true",
        serde_json::json!({}),
    )
    .await;
    assert_eq!(spam_list.as_array().unwrap().len(), 1);

    let _ = json_req(
        &app,
        &owner_cookie,
        "DELETE",
        "/file-service/spam-empty",
        serde_json::json!({}),
    )
    .await;

    // 3. 30-day automatic Trash purge
    let old_doc = json_req(
        &app,
        &owner_cookie,
        "POST",
        "/file-service/doc/create",
        serde_json::json!({ "title": "ExpiredTrash", "parent": "/", "content": "Old" }),
    )
    .await;
    let old_id = old_doc["_id"].as_str().unwrap().to_string();
    let old_oid = bson::oid::ObjectId::parse_str(&old_id).unwrap();
    let over_30d = bson::DateTime::from_chrono(chrono::Utc::now() - chrono::Duration::days(35));
    state
        .files()
        .update_one(
            bson::doc! { "_id": old_oid },
            bson::doc! { "$set": { "metadata.trashed": true, "metadata.trashedAt": over_30d } },
        )
        .await
        .unwrap();

    let purged = json_req(
        &app,
        &owner_cookie,
        "POST",
        "/file-service/trash/purge-expired",
        serde_json::json!({ "maxAgeDays": 30 }),
    )
    .await;
    assert_eq!(purged["purgedFiles"], 1);

    // 4. Computers + Desktop sync CLI download + User prefs
    let comp = json_req(
        &app,
        &owner_cookie,
        "POST",
        "/computer-service/devices",
        serde_json::json!({ "name": "Workstation", "folderName": "DocsSync" }),
    )
    .await;
    let dev_id = comp["_id"].as_str().unwrap().to_string();
    let _ = json_req(
        &app,
        &owner_cookie,
        "POST",
        &format!("/computer-service/devices/{dev_id}/sync-ping"),
        serde_json::json!({ "syncedFileCount": 3 }),
    )
    .await;

    let cli_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/computer-service/desktop-client")
                .header(header::COOKIE, &owner_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cli_res.status(), StatusCode::OK);

    let prefs_res = json_req(
        &app,
        &owner_cookie,
        "PATCH",
        "/user-service/preferences",
        serde_json::json!({ "emailNotifications": true, "preferredLanguage": "fr" }),
    )
    .await;
    assert_eq!(prefs_res["emailNotifications"], true);
    assert_eq!(prefs_res["preferredLanguage"], "fr");

    // Cleanup
    let _ = state.projects().delete_many(bson::doc! { "owner": &owner_id }).await;
    let _ = state.computers().delete_many(bson::doc! { "owner": &owner_id }).await;
    let _ = state.folders().delete_many(bson::doc! { "owner": &owner_id }).await;
    let _ = state.files().delete_many(bson::doc! { "metadata.owner": &owner_id }).await;
    let _ = state.activities().delete_many(bson::doc! { "itemId": &child_id }).await;
    for uid in [owner_id, collab_id] {
        if let Ok(uoid) = bson::oid::ObjectId::parse_str(&uid) {
            let _ = state.users().delete_one(bson::doc! { "_id": uoid }).await;
        }
    }
}

#[tokio::test]
async fn large_2gb_upload_chunk_sizing_and_cli_script() {
    let two_gib: u64 = 2 * 1024 * 1024 * 1024;

    // 1. Public Telegram Bot API -> 18 MB chunks -> 114 parts for 2 GiB
    let mut pub_cfg = AppConfig::from_env();
    pub_cfg.telegram_bot_token = Some("stub-token".to_string());
    pub_cfg.telegram_chat_id = Some("-100999".to_string());
    pub_cfg.telegram_api_base = "https://api.telegram.org".to_string();
    if std::env::var("MONGODB_URL").ok().filter(|s| !s.is_empty()).is_none() {
        pub_cfg.mongodb_url = "mongodb://127.0.0.1:27017/tdrive_test_2gb".to_string();
    }
    let pub_state = AppState::init(pub_cfg).await.expect("MongoDB connect");
    let pub_app = build_app(pub_state.clone());

    let pub_email = format!("2gb-pub-{}@tdrive.local", uuid::Uuid::new_v4());
    let reg_res = pub_app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/user-service/create")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "email": pub_email, "password": "strongpassword123" })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(reg_res.status(), StatusCode::OK);
    let pub_cookie = reg_res
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap().to_string())
        .collect::<Vec<_>>()
        .join("; ");
    let pub_user_val: serde_json::Value =
        serde_json::from_slice(&reg_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let pub_uid = pub_user_val["user"]["_id"].as_str().unwrap().to_string();

    let pub_init = json_req(
        &pub_app,
        &pub_cookie,
        "POST",
        "/file-service/upload/init",
        serde_json::json!({
            "filename": "movie-2gb.mp4",
            "parent": "/",
            "mimeType": "video/mp4",
            "totalSize": two_gib,
            "parallel": true,
        }),
    )
    .await;
    assert_eq!(pub_init["partSize"], 18 * 1024 * 1024);
    assert_eq!(pub_init["totalParts"], 114);
    assert_eq!(pub_init["partEncryption"], "per-part-cbc");
    let pub_sid = pub_init["sessionId"].as_str().unwrap().to_string();
    let _ = json_req(
        &pub_app,
        &pub_cookie,
        "DELETE",
        &format!("/file-service/upload/cancel/{pub_sid}"),
        serde_json::json!({}),
    )
    .await;

    // Also verify upgraded streaming desktop sync CLI script
    let cli_res = pub_app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/computer-service/desktop-client")
                .header(header::COOKIE, &pub_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cli_res.status(), StatusCode::OK);
    let cli_text = String::from_utf8(cli_res.into_body().collect().await.unwrap().to_bytes().to_vec()).unwrap();
    assert!(cli_text.contains("/file-service/upload/init"));
    assert!(cli_text.contains("/file-service/upload/chunk/"));
    assert!(cli_text.contains("compute_sha256_streaming"));
    assert!(cli_text.contains("hashlib.sha256()"));

    if let Ok(uoid) = bson::oid::ObjectId::parse_str(&pub_uid) {
        let _ = pub_state.users().delete_one(bson::doc! { "_id": uoid }).await;
    }

    // 2. Local Bot API server -> 128 MB chunks -> 16 parts for 2 GiB
    let mut local_cfg = AppConfig::from_env();
    local_cfg.telegram_bot_token = Some("stub-token".to_string());
    local_cfg.telegram_chat_id = Some("-100999".to_string());
    local_cfg.telegram_api_base = "http://127.0.0.1:8081".to_string();
    if std::env::var("MONGODB_URL").ok().filter(|s| !s.is_empty()).is_none() {
        local_cfg.mongodb_url = "mongodb://127.0.0.1:27017/tdrive_test_2gb".to_string();
    }
    let local_state = AppState::init(local_cfg).await.expect("MongoDB connect");
    let local_app = build_app(local_state.clone());

    let local_email = format!("2gb-loc-{}@tdrive.local", uuid::Uuid::new_v4());
    let lreg_res = local_app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/user-service/create")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "email": local_email, "password": "strongpassword123" })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(lreg_res.status(), StatusCode::OK);
    let local_cookie = lreg_res
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap().to_string())
        .collect::<Vec<_>>()
        .join("; ");
    let local_user_val: serde_json::Value =
        serde_json::from_slice(&lreg_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let local_uid = local_user_val["user"]["_id"].as_str().unwrap().to_string();

    let local_init = json_req(
        &local_app,
        &local_cookie,
        "POST",
        "/file-service/upload/init",
        serde_json::json!({
            "filename": "movie-2gb.mp4",
            "parent": "/",
            "mimeType": "video/mp4",
            "totalSize": two_gib,
            "parallel": true,
        }),
    )
    .await;
    assert_eq!(local_init["partSize"], 128 * 1024 * 1024);
    assert_eq!(local_init["totalParts"], 16);
    assert_eq!(local_init["partEncryption"], "per-part-cbc");
    let local_sid = local_init["sessionId"].as_str().unwrap().to_string();
    let _ = json_req(
        &local_app,
        &local_cookie,
        "DELETE",
        &format!("/file-service/upload/cancel/{local_sid}"),
        serde_json::json!({}),
    )
    .await;

    if let Ok(uoid) = bson::oid::ObjectId::parse_str(&local_uid) {
        let _ = local_state.users().delete_one(bson::doc! { "_id": uoid }).await;
    }
}

#[tokio::test]
async fn packed_folder_batch_upload_download_and_refcount_delete_e2e() {
    use axum::{
        extract::Path as AxPath,
        routing::{get, post},
        Json, Router,
    };
    use std::sync::{
        atomic::{AtomicI64, AtomicUsize, Ordering},
        Arc,
    };
    use tokio::sync::Mutex;

    let msg_seq = Arc::new(AtomicI64::new(9001));
    let send_count = Arc::new(AtomicUsize::new(0));
    let delete_count = Arc::new(AtomicUsize::new(0));
    let stored_blobs: Arc<Mutex<std::collections::HashMap<String, Vec<u8>>>> =
        Arc::new(Mutex::new(std::collections::HashMap::new()));

    let seq_c = msg_seq.clone();
    let send_c = send_count.clone();
    let blobs_up = stored_blobs.clone();
    let blobs_dl = stored_blobs.clone();
    let del_c = delete_count.clone();

    let mock_tg = Router::new()
        .route(
            "/botstub-token/sendDocument",
            post(move |mut mp: axum::extract::Multipart| {
                let seq = seq_c.clone();
                let sc = send_c.clone();
                let blobs = blobs_up.clone();
                async move {
                    let mut doc_bytes = Vec::new();
                    while let Ok(Some(field)) = mp.next_field().await {
                        if field.name() == Some("document") {
                            if let Ok(b) = field.bytes().await {
                                doc_bytes = b.to_vec();
                            }
                        }
                    }
                    sc.fetch_add(1, Ordering::SeqCst);
                    let mid = seq.fetch_add(1, Ordering::SeqCst);
                    let fid = format!("tg_pack_{mid}");
                    blobs.lock().await.insert(fid.clone(), doc_bytes);
                    Json(serde_json::json!({
                        "ok": true,
                        "result": {
                            "message_id": mid,
                            "date": chrono::Utc::now().timestamp(),
                            "document": {
                                "file_id": fid,
                                "file_unique_id": format!("u_pack_{mid}"),
                                "file_size": 100
                            }
                        }
                    }))
                }
            }),
        )
        .route(
            "/botstub-token/getFile",
            get(
                |axum::extract::Query(q): axum::extract::Query<
                    std::collections::HashMap<String, String>,
                >| async move {
                    let fid = q.get("file_id").cloned().unwrap_or_default();
                    Json(serde_json::json!({
                        "ok": true,
                        "result": {
                            "file_id": fid,
                            "file_path": format!("docs/{fid}.enc")
                        }
                    }))
                },
            ),
        )
        .route(
            "/file/botstub-token/docs/:file_name",
            get(move |AxPath(file_name): AxPath<String>| {
                let blobs = blobs_dl.clone();
                async move {
                    let key = file_name.trim_end_matches(".enc").to_string();
                    let data = blobs.lock().await.get(&key).cloned().unwrap_or_default();
                    (StatusCode::OK, data)
                }
            }),
        )
        .route(
            "/botstub-token/deleteMessage",
            post(move || {
                let dc = del_c.clone();
                async move {
                    dc.fetch_add(1, Ordering::SeqCst);
                    Json(serde_json::json!({ "ok": true, "result": true }))
                }
            }),
        );

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let tg_addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, mock_tg).await;
    });

    let mut cfg = AppConfig::from_env();
    cfg.telegram_bot_token = Some("stub-token".to_string());
    cfg.telegram_chat_id = Some("-100999".to_string());
    cfg.telegram_api_base = format!("http://{tg_addr}");
    if std::env::var("MONGODB_URL").ok().filter(|s| !s.is_empty()).is_none() {
        cfg.mongodb_url = "mongodb://127.0.0.1:27017/tdrive_test_pack".to_string();
    }

    let state = AppState::init(cfg).await.expect("MongoDB connect");
    let app = build_app(state.clone());

    let email = format!("pack-{}@tdrive.local", uuid::Uuid::new_v4());
    let reg_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/user-service/create")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "email": email, "password": "strongpassword123" })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(reg_res.status(), StatusCode::OK);
    let cookie = reg_res
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap().to_string())
        .collect::<Vec<_>>()
        .join("; ");
    let reg_val: serde_json::Value =
        serde_json::from_slice(&reg_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let uid = reg_val["user"]["_id"].as_str().unwrap().to_string();

    // 1. Pre-create folder tree in bulk
    let tree_res = json_req(
        &app,
        &cookie,
        "POST",
        "/folder-service/create-tree",
        serde_json::json!({
            "parent": "/",
            "paths": ["RepoA", "RepoA/src", "RepoA/assets/icons"]
        }),
    )
    .await;
    assert_eq!(tree_res["createdCount"], 4);
    let src_folder_id = tree_res["folderIdByPath"]["RepoA/src"].as_str().unwrap().to_string();
    let icons_folder_id = tree_res["folderIdByPath"]["RepoA/assets/icons"].as_str().unwrap().to_string();
    let root_folder_id = tree_res["folderIdByPath"]["RepoA"].as_str().unwrap().to_string();

    // 2. Pack 2 small files into ONE Telegram message via upload-pack-batch
    let f0_bytes = b"print('hello osintgram')\n".to_vec();
    let f1_bytes = vec![0xABu8; 64 * 1024 + 17];
    let manifest_json = serde_json::json!([
        { "index": 0, "name": "main.py", "parentId": &src_folder_id, "mimeType": "text/x-python" },
        { "index": 1, "name": "logo.bin", "parentId": &icons_folder_id, "mimeType": "application/octet-stream" }
    ])
    .to_string();

    let boundary = "----PackBatchBoundary";
    let mut mp_body = Vec::new();
    mp_body.extend_from_slice(
        format!("--{boundary}\r\nContent-Disposition: form-data; name=\"manifest\"\r\n\r\n{manifest_json}\r\n").as_bytes(),
    );
    for (idx, bytes) in [(0usize, &f0_bytes), (1usize, &f1_bytes)] {
        mp_body.extend_from_slice(
            format!("--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{idx}\"\r\nContent-Type: application/octet-stream\r\n\r\n").as_bytes(),
        );
        mp_body.extend_from_slice(bytes);
        mp_body.extend_from_slice(b"\r\n");
    }
    mp_body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());

    let pack_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/folder-service/upload-pack-batch")
                .header(header::COOKIE, &cookie)
                .header(
                    header::CONTENT_TYPE,
                    format!("multipart/form-data; boundary={boundary}"),
                )
                .body(Body::from(mp_body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(pack_res.status(), StatusCode::OK);
    let pack_json: serde_json::Value =
        serde_json::from_slice(&pack_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(pack_json["uploadedFiles"], 2);
    assert_eq!(pack_json["packCount"], 1);
    assert_eq!(send_count.load(Ordering::SeqCst), 1);

    let list_src = json_req(
        &app,
        &cookie,
        "GET",
        &format!("/file-service/list?parent={src_folder_id}"),
        serde_json::json!({}),
    )
    .await;
    let f0_id = list_src.as_array().unwrap()[0]["_id"].as_str().unwrap().to_string();

    let list_icons = json_req(
        &app,
        &cookie,
        "GET",
        &format!("/file-service/list?parent={icons_folder_id}"),
        serde_json::json!({}),
    )
    .await;
    let f1_id = list_icons.as_array().unwrap()[0]["_id"].as_str().unwrap().to_string();

    // 3. Download both packed files independently & verify exact bytes
    let dl0 = download_bytes(&app, &cookie, &f0_id).await;
    let dl1 = download_bytes(&app, &cookie, &f1_id).await;
    assert_eq!(dl0, f0_bytes);
    assert_eq!(dl1, f1_bytes);

    // 4. Delete FIRST file: must crypto-shred only, NOT delete shared Telegram pack yet!
    let _ = json_req(
        &app,
        &cookie,
        "DELETE",
        "/file-service/remove",
        serde_json::json!({ "id": &f0_id }),
    )
    .await;
    assert_eq!(delete_count.load(Ordering::SeqCst), 0);

    // Sibling in the same pack still downloads intact
    let dl1_after = download_bytes(&app, &cookie, &f1_id).await;
    assert_eq!(dl1_after, f1_bytes);

    // 5. Delete root folder -> removes remaining packed file -> reference count hits 0 -> Telegram deleteMessage runs once!
    let _ = json_req(
        &app,
        &cookie,
        "DELETE",
        "/folder-service/remove",
        serde_json::json!({ "id": &root_folder_id }),
    )
    .await;
    assert_eq!(delete_count.load(Ordering::SeqCst), 1);

    if let Ok(uoid) = bson::oid::ObjectId::parse_str(&uid) {
        let _ = state.users().delete_one(bson::doc! { "_id": uoid }).await;
    }
}

#[tokio::test]
async fn compression_and_sha256_dedup_instant_upload_e2e() {
    use axum::{
        extract::Path as AxPath,
        routing::{get, post},
        Json, Router,
    };
    use std::sync::{
        atomic::{AtomicI64, AtomicUsize, Ordering},
        Arc,
    };
    use tokio::sync::Mutex;

    let msg_seq = Arc::new(AtomicI64::new(11001));
    let send_count = Arc::new(AtomicUsize::new(0));
    let delete_count = Arc::new(AtomicUsize::new(0));
    let stored_blobs: Arc<Mutex<std::collections::HashMap<String, Vec<u8>>>> =
        Arc::new(Mutex::new(std::collections::HashMap::new()));

    let seq_c = msg_seq.clone();
    let send_c = send_count.clone();
    let blobs_up = stored_blobs.clone();
    let blobs_dl = stored_blobs.clone();
    let del_c = delete_count.clone();

    let mock_tg = Router::new()
        .route(
            "/botstub-token/sendDocument",
            post(move |mut mp: axum::extract::Multipart| {
                let seq = seq_c.clone();
                let sc = send_c.clone();
                let blobs = blobs_up.clone();
                async move {
                    let mut doc_bytes = Vec::new();
                    while let Ok(Some(field)) = mp.next_field().await {
                        if field.name() == Some("document") {
                            if let Ok(b) = field.bytes().await {
                                doc_bytes = b.to_vec();
                            }
                        }
                    }
                    sc.fetch_add(1, Ordering::SeqCst);
                    let mid = seq.fetch_add(1, Ordering::SeqCst);
                    let fid = format!("tg_cd_{mid}");
                    blobs.lock().await.insert(fid.clone(), doc_bytes);
                    Json(serde_json::json!({
                        "ok": true,
                        "result": {
                            "message_id": mid,
                            "date": chrono::Utc::now().timestamp(),
                            "document": {
                                "file_id": fid,
                                "file_unique_id": format!("u_cd_{mid}"),
                                "file_size": 100
                            }
                        }
                    }))
                }
            }),
        )
        .route(
            "/botstub-token/getFile",
            get(
                |axum::extract::Query(q): axum::extract::Query<
                    std::collections::HashMap<String, String>,
                >| async move {
                    let fid = q.get("file_id").cloned().unwrap_or_default();
                    Json(serde_json::json!({
                        "ok": true,
                        "result": {
                            "file_id": fid,
                            "file_path": format!("docs/{fid}.enc")
                        }
                    }))
                },
            ),
        )
        .route(
            "/file/botstub-token/docs/:file_name",
            get(move |AxPath(file_name): AxPath<String>| {
                let blobs = blobs_dl.clone();
                async move {
                    let key = file_name.trim_end_matches(".enc").to_string();
                    let data = blobs.lock().await.get(&key).cloned().unwrap_or_default();
                    (StatusCode::OK, data)
                }
            }),
        )
        .route(
            "/botstub-token/deleteMessage",
            post(move || {
                let dc = del_c.clone();
                async move {
                    dc.fetch_add(1, Ordering::SeqCst);
                    Json(serde_json::json!({ "ok": true, "result": true }))
                }
            }),
        );

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let tg_addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, mock_tg).await;
    });

    let mut cfg = AppConfig::from_env();
    cfg.telegram_bot_token = Some("stub-token".to_string());
    cfg.telegram_chat_id = Some("-100999".to_string());
    cfg.telegram_api_base = format!("http://{tg_addr}");
    if std::env::var("MONGODB_URL").ok().filter(|s| !s.is_empty()).is_none() {
        cfg.mongodb_url = "mongodb://127.0.0.1:27017/tdrive_test_cd".to_string();
    }

    let state = AppState::init(cfg).await.expect("MongoDB connect");
    let app = build_app(state.clone());

    let email = format!("dedup-{}@tdrive.local", uuid::Uuid::new_v4());
    let reg_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/user-service/create")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "email": email, "password": "strongpassword123" })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(reg_res.status(), StatusCode::OK);
    let cookie = reg_res
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap().to_string())
        .collect::<Vec<_>>()
        .join("; ");
    let reg_val: serde_json::Value =
        serde_json::from_slice(&reg_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let uid = reg_val["user"]["_id"].as_str().unwrap().to_string();

    // 1. Upload highly compressible repetitive Python/JSON payload via upload-pack-batch
    let big_text = "def tdrive_fast_line(): return {'status': 'compressed_and_encrypted'}\n"
        .repeat(400)
        .into_bytes();
    let text_sha = sha256_hex(&big_text);
    let manifest_json = serde_json::json!([
        { "index": 0, "name": "huge_script.py", "parentId": "/", "mimeType": "text/x-python" }
    ])
    .to_string();
    let boundary = "----CompBoundary";
    let mut mp_body = Vec::new();
    mp_body.extend_from_slice(
        format!("--{boundary}\r\nContent-Disposition: form-data; name=\"manifest\"\r\n\r\n{manifest_json}\r\n").as_bytes(),
    );
    mp_body.extend_from_slice(
        format!("--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"0\"\r\nContent-Type: text/plain\r\n\r\n").as_bytes(),
    );
    mp_body.extend_from_slice(&big_text);
    mp_body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());

    let pack_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/folder-service/upload-pack-batch")
                .header(header::COOKIE, &cookie)
                .header(
                    header::CONTENT_TYPE,
                    format!("multipart/form-data; boundary={boundary}"),
                )
                .body(Body::from(mp_body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(pack_res.status(), StatusCode::OK);
    assert_eq!(send_count.load(Ordering::SeqCst), 1);

    let list = json_req(&app, &cookie, "GET", "/file-service/list?parent=%2F", serde_json::json!({})).await;
    let orig_doc = &list.as_array().unwrap()[0];
    let orig_id = orig_doc["_id"].as_str().unwrap().to_string();
    assert_eq!(orig_doc["metadata"]["sha256"], text_sha);
    assert_eq!(orig_doc["metadata"]["size"], big_text.len() as u64);
    assert!(orig_doc["length"].as_u64().unwrap() < (big_text.len() as u64) / 4);

    // Download & verify transparent deflate decompression + SHA-256 verification
    let dl_orig = download_bytes(&app, &cookie, &orig_id).await;
    assert_eq!(dl_orig, big_text);

    // 2. Instant SHA-256 dedup via upload/init -> 0 extra Telegram sendDocument calls!
    let init_dedup = json_req(
        &app,
        &cookie,
        "POST",
        "/file-service/upload/init",
        serde_json::json!({
            "filename": "copy_via_single.py",
            "parent": "/",
            "totalSize": big_text.len(),
            "sha256": text_sha,
            "parallel": true
        }),
    )
    .await;
    assert_eq!(init_dedup["deduplicated"], true);
    assert_eq!(init_dedup["done"], true);
    assert_eq!(send_count.load(Ordering::SeqCst), 1);
    let copy1_id = init_dedup["file"]["_id"].as_str().unwrap().to_string();

    // 3. Instant SHA-256 dedup via folder-service/dedup-check -> still 0 extra Telegram calls!
    let batch_dedup = json_req(
        &app,
        &cookie,
        "POST",
        "/folder-service/dedup-check",
        serde_json::json!({
            "entries": [{
                "index": 0,
                "name": "copy_via_batch.py",
                "parentId": "/",
                "sha256": text_sha,
                "size": big_text.len()
            }]
        }),
    )
    .await;
    assert_eq!(batch_dedup["clonedIndices"], serde_json::json!([0]));
    assert_eq!(send_count.load(Ordering::SeqCst), 1);

    let list2 = json_req(&app, &cookie, "GET", "/file-service/list?parent=%2F", serde_json::json!({})).await;
    let copy2_id = list2
        .as_array()
        .unwrap()
        .iter()
        .find(|d| d["filename"] == "copy_via_batch.py")
        .unwrap()["_id"]
        .as_str()
        .unwrap()
        .to_string();

    // Verify both dedup copies download cleanly
    assert_eq!(download_bytes(&app, &cookie, &copy1_id).await, big_text);
    assert_eq!(download_bytes(&app, &cookie, &copy2_id).await, big_text);

    // 4. Ref-counted permanent deletion across dedup copies: delete first 2 -> Telegram stays alive; delete 3rd -> deletes Telegram msg!
    let _ = json_req(&app, &cookie, "DELETE", "/file-service/remove", serde_json::json!({ "id": orig_id })).await;
    assert_eq!(delete_count.load(Ordering::SeqCst), 0);
    let _ = json_req(&app, &cookie, "DELETE", "/file-service/remove", serde_json::json!({ "id": copy1_id })).await;
    assert_eq!(delete_count.load(Ordering::SeqCst), 0);
    assert_eq!(download_bytes(&app, &cookie, &copy2_id).await, big_text);

    let _ = json_req(&app, &cookie, "DELETE", "/file-service/remove", serde_json::json!({ "id": copy2_id })).await;
    assert_eq!(delete_count.load(Ordering::SeqCst), 1);

    if let Ok(uoid) = bson::oid::ObjectId::parse_str(&uid) {
        let _ = state.users().delete_one(bson::doc! { "_id": uoid }).await;
    }
}

#[tokio::test]
async fn stress_and_failure_modes_e2e() {
    use axum::{
        extract::Path as AxPath,
        routing::{get, post},
        Json, Router,
    };
    use std::sync::{
        atomic::{AtomicI64, AtomicUsize, Ordering},
        Arc,
    };
    use tokio::sync::Mutex;

    let msg_seq = Arc::new(AtomicI64::new(21001));
    let delete_count = Arc::new(AtomicUsize::new(0));
    let stored_blobs: Arc<Mutex<std::collections::HashMap<String, Vec<u8>>>> =
        Arc::new(Mutex::new(std::collections::HashMap::new()));

    let seq_c = msg_seq.clone();
    let blobs_up = stored_blobs.clone();
    let blobs_dl = stored_blobs.clone();
    let del_c = delete_count.clone();

    let mock_tg = Router::new()
        .route(
            "/botstub-token/sendDocument",
            post(move |mut mp: axum::extract::Multipart| {
                let seq = seq_c.clone();
                let blobs = blobs_up.clone();
                async move {
                    let mut doc_bytes = Vec::new();
                    while let Ok(Some(field)) = mp.next_field().await {
                        if field.name() == Some("document") {
                            if let Ok(b) = field.bytes().await {
                                doc_bytes = b.to_vec();
                            }
                        }
                    }
                    let mid = seq.fetch_add(1, Ordering::SeqCst);
                    let fid = format!("tg_fail_{mid}");
                    blobs.lock().await.insert(fid.clone(), doc_bytes);
                    Json(serde_json::json!({
                        "ok": true,
                        "result": {
                            "message_id": mid,
                            "date": chrono::Utc::now().timestamp(),
                            "document": {
                                "file_id": fid,
                                "file_unique_id": format!("u_fail_{mid}"),
                                "file_size": 100
                            }
                        }
                    }))
                }
            }),
        )
        .route(
            "/botstub-token/getFile",
            get(
                |axum::extract::Query(q): axum::extract::Query<
                    std::collections::HashMap<String, String>,
                >| async move {
                    let fid = q.get("file_id").cloned().unwrap_or_default();
                    Json(serde_json::json!({
                        "ok": true,
                        "result": {
                            "file_id": fid,
                            "file_path": format!("docs/{fid}.enc")
                        }
                    }))
                },
            ),
        )
        .route(
            "/file/botstub-token/docs/:file_name",
            get(move |AxPath(file_name): AxPath<String>| {
                let blobs = blobs_dl.clone();
                async move {
                    let key = file_name.trim_end_matches(".enc").to_string();
                    let data = blobs.lock().await.get(&key).cloned().unwrap_or_default();
                    (StatusCode::OK, data)
                }
            }),
        )
        .route(
            "/botstub-token/deleteMessage",
            post(move || {
                let dc = del_c.clone();
                async move {
                    dc.fetch_add(1, Ordering::SeqCst);
                    Json(serde_json::json!({ "ok": true, "result": true }))
                }
            }),
        );

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let tg_addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, mock_tg).await;
    });

    let mut cfg = AppConfig::from_env();
    cfg.telegram_bot_token = Some("stub-token".to_string());
    cfg.telegram_chat_id = Some("-100999".to_string());
    cfg.telegram_api_base = format!("http://{tg_addr}");
    if std::env::var("MONGODB_URL").ok().filter(|s| !s.is_empty()).is_none() {
        cfg.mongodb_url = "mongodb://127.0.0.1:27017/tdrive_test_failmodes".to_string();
    }

    let state = AppState::init(cfg).await.expect("MongoDB connect");
    let app = build_app(state.clone());

    let reg = |prefix: &str| {
        let app = app.clone();
        let email = format!("{prefix}-{}@tdrive.local", uuid::Uuid::new_v4());
        async move {
            let res = app
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/user-service/create")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            serde_json::json!({ "email": email, "password": "strongpassword123" })
                                .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(res.status(), StatusCode::OK);
            let cookie = res
                .headers()
                .get_all(header::SET_COOKIE)
                .iter()
                .filter_map(|v| v.to_str().ok())
                .map(|s| s.split(';').next().unwrap().to_string())
                .collect::<Vec<_>>()
                .join("; ");
            let v: serde_json::Value =
                serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
            (v["user"]["_id"].as_str().unwrap().to_string(), cookie)
        }
    };

    let (uid_a, cookie_a) = reg("fail-a").await;
    let (uid_b, cookie_b) = reg("fail-b").await;

    // 1. Pre-create folder tree & upload 0-byte file + tricky Unicode filename + compressible file
    let tree = json_req(
        &app,
        &cookie_a,
        "POST",
        "/folder-service/create-tree",
        serde_json::json!({ "parent": "/", "paths": ["EdgeBox", "EdgeBox/nested"] }),
    )
    .await;
    let root_fid = tree["folderIdByPath"]["EdgeBox"].as_str().unwrap().to_string();
    let nested_fid = tree["folderIdByPath"]["EdgeBox/nested"].as_str().unwrap().to_string();

    let tricky_name = "résumé 🚀 & #1?.py";
    let tricky_bytes = "print('edge test line')\n".repeat(120).into_bytes();
    let tricky_sha = sha256_hex(&tricky_bytes);
    let empty_bytes: Vec<u8> = vec![];
    let empty_sha = sha256_hex(&empty_bytes);

    let manifest = serde_json::json!([
        { "index": 0, "name": ".gitkeep", "parentId": &nested_fid },
        { "index": 1, "name": tricky_name, "parentId": &nested_fid, "mimeType": "text/x-python" }
    ])
    .to_string();
    let boundary = "----EdgePackBoundary";
    let mut mp_body = Vec::new();
    mp_body.extend_from_slice(
        format!("--{boundary}\r\nContent-Disposition: form-data; name=\"manifest\"\r\n\r\n{manifest}\r\n").as_bytes(),
    );
    for (idx, bytes) in [(0usize, &empty_bytes), (1usize, &tricky_bytes)] {
        mp_body.extend_from_slice(
            format!("--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{idx}\"\r\nContent-Type: application/octet-stream\r\n\r\n").as_bytes(),
        );
        mp_body.extend_from_slice(bytes);
        mp_body.extend_from_slice(b"\r\n");
    }
    mp_body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());

    let p_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/folder-service/upload-pack-batch")
                .header(header::COOKIE, &cookie_a)
                .header(header::CONTENT_TYPE, format!("multipart/form-data; boundary={boundary}"))
                .body(Body::from(mp_body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(p_res.status(), StatusCode::OK);

    // 2. Also upload a 0-byte file via resumable init->chunk->finalize
    let z_init = json_req(
        &app,
        &cookie_a,
        "POST",
        "/file-service/upload/init",
        serde_json::json!({
            "filename": "zero-resumable.bin",
            "parent": "/",
            "totalSize": 0,
            "parallel": true
        }),
    )
    .await;
    let z_sid = z_init["sessionId"].as_str().unwrap().to_string();
    let z_chunk = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/file-service/upload/chunk/{z_sid}/0"))
                .header(header::COOKIE, &cookie_a)
                .header(header::CONTENT_TYPE, "application/octet-stream")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(z_chunk.status(), StatusCode::OK);
    let z_fin = json_req(
        &app,
        &cookie_a,
        "POST",
        &format!("/file-service/upload/finalize/{z_sid}"),
        serde_json::json!({ "sha256": empty_sha }),
    )
    .await;
    let z_id = z_fin["file"]["_id"].as_str().unwrap().to_string();
    assert_eq!(download_bytes(&app, &cookie_a, &z_id).await, empty_bytes);

    let listed = json_req(
        &app,
        &cookie_a,
        "GET",
        &format!("/file-service/list?parent={nested_fid}"),
        serde_json::json!({}),
    )
    .await;
    let arr = listed.as_array().unwrap();
    let gitkeep_id = arr.iter().find(|f| f["filename"] == ".gitkeep").unwrap()["_id"].as_str().unwrap().to_string();
    let tricky_id = arr.iter().find(|f| f["filename"] == tricky_name).unwrap()["_id"].as_str().unwrap().to_string();
    assert_eq!(download_bytes(&app, &cookie_a, &gitkeep_id).await, empty_bytes);
    assert_eq!(download_bytes(&app, &cookie_a, &tricky_id).await, tricky_bytes);

    // 3. Range request on deflate-compressed file must return exact uncompressed slice!
    let range_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/file-service/stream-video/{tricky_id}"))
                .header(header::COOKIE, &cookie_a)
                .header(header::RANGE, "bytes=6-19")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(range_res.status(), StatusCode::PARTIAL_CONTENT);
    let range_bytes = range_res.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(&range_bytes[..], &tricky_bytes[6..=19]);

    // 4. ZIP download of packed + compressed + 0-byte folder must succeed (PK header)
    let zip_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/folder-service/download-zip?id={root_fid}"))
                .header(header::COOKIE, &cookie_a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(zip_res.status(), StatusCode::OK);
    let zip_bytes = zip_res.into_body().collect().await.unwrap().to_bytes();
    assert!(zip_bytes.starts_with(b"PK"));

    // 5. Public password share on packed + compressed file
    let pub_pw = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PATCH")
                .uri(format!("/file-service/make-public/{tricky_id}"))
                .header(header::COOKIE, &cookie_a)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::json!({ "password": "pw123" }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(pub_pw.status(), StatusCode::OK);
    let pub_v: serde_json::Value =
        serde_json::from_slice(&pub_pw.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let tok = pub_v["linkToken"].as_str().unwrap();

    let bad_pw = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/file-service/public/download/{tricky_id}/{tok}"))
                .header("X-Share-Password", "wrong")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_pw.status(), StatusCode::UNAUTHORIZED);

    let ok_pw = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/file-service/public/download/{tricky_id}/{tok}"))
                .header("X-Share-Password", "pw123")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ok_pw.status(), StatusCode::OK);
    assert_eq!(ok_pw.into_body().collect().await.unwrap().to_bytes(), tricky_bytes);

    // 6. Cross-user SHA-256 dedup isolation: User B MUST NOT dedup against User A's files!
    let cross_init = json_req(
        &app,
        &cookie_b,
        "POST",
        "/file-service/upload/init",
        serde_json::json!({
            "filename": "steal-attempt.py",
            "parent": "/",
            "totalSize": tricky_bytes.len(),
            "sha256": tricky_sha,
            "parallel": true
        }),
    )
    .await;
    assert_ne!(cross_init.get("deduplicated").and_then(|v| v.as_bool()), Some(true));
    let cross_sid = cross_init["sessionId"].as_str().unwrap().to_string();

    // 7. SHA-256 fraud checks: malformed fails finalize (400); mismatched 64-hex fails download & verify!
    let chunk_put = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/file-service/upload/chunk/{cross_sid}/0"))
                .header(header::COOKIE, &cookie_b)
                .header(header::CONTENT_TYPE, "application/octet-stream")
                .body(Body::from(tricky_bytes.clone()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(chunk_put.status(), StatusCode::OK);

    let malformed_fin = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/file-service/upload/finalize/{cross_sid}"))
                .header(header::COOKIE, &cookie_b)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::json!({ "sha256": "short-hex" }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(malformed_fin.status(), StatusCode::BAD_REQUEST);

    let wrong_fin = json_req(
        &app,
        &cookie_b,
        "POST",
        &format!("/file-service/upload/finalize/{cross_sid}"),
        serde_json::json!({ "sha256": "f".repeat(64) }),
    )
    .await;
    let bad_file_id = wrong_fin["file"]["_id"].as_str().unwrap().to_string();

    let mismatch_dl = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/file-service/download/{bad_file_id}"))
                .header(header::COOKIE, &cookie_b)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(mismatch_dl.status().is_client_error() || mismatch_dl.status().is_server_error());

    let mismatch_verify = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/file-service/verify/{bad_file_id}"))
                .header(header::COOKIE, &cookie_b)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(mismatch_verify.status().is_client_error() || mismatch_verify.status().is_server_error());
    let _ = json_req(&app, &cookie_b, "DELETE", "/file-service/remove", serde_json::json!({ "id": &bad_file_id })).await;

    let cross_batch_dedup = json_req(
        &app,
        &cookie_b,
        "POST",
        "/folder-service/dedup-check",
        serde_json::json!({
            "entries": [{
                "index": 0,
                "name": "steal-batch.py",
                "parentId": "/",
                "sha256": tricky_sha,
                "size": tricky_bytes.len()
            }]
        }),
    )
    .await;
    assert_eq!(cross_batch_dedup["clonedIndices"], serde_json::json!([]));

    // 8. Locked file inside folder MUST block bulk folder delete (403 Forbidden), then allow after unlock
    let _ = json_req(
        &app,
        &cookie_a,
        "PATCH",
        "/file-service/lock",
        serde_json::json!({ "id": &tricky_id, "locked": true }),
    )
    .await;
    let locked_del = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri("/folder-service/remove")
                .header(header::COOKIE, &cookie_a)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::json!({ "id": &root_fid }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(locked_del.status(), StatusCode::FORBIDDEN);
    // File must still exist and download cleanly!
    assert_eq!(download_bytes(&app, &cookie_a, &tricky_id).await, tricky_bytes);

    let _ = json_req(
        &app,
        &cookie_a,
        "PATCH",
        "/file-service/lock",
        serde_json::json!({ "id": &tricky_id, "locked": false }),
    )
    .await;

    // 9. Corrupt Telegram ciphertext blob -> download MUST fail loudly (never serve corrupt bytes!)
    {
        let mut map = stored_blobs.lock().await;
        for v in map.values_mut() {
            if !v.is_empty() {
                v[0] ^= 0xFF;
            }
        }
    }
    let corrupt_dl = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/file-service/download/{z_id}"))
                .header(header::COOKIE, &cookie_a)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(corrupt_dl.status().is_client_error() || corrupt_dl.status().is_server_error());

    // 10. Trashed file must NOT trigger dedup
    let _ = json_req(
        &app,
        &cookie_a,
        "PATCH",
        "/file-service/trash",
        serde_json::json!({ "id": &tricky_id }),
    )
    .await;
    let trash_dedup = json_req(
        &app,
        &cookie_a,
        "POST",
        "/folder-service/dedup-check",
        serde_json::json!({
            "entries": [{
                "index": 0,
                "name": "trashed-copy.py",
                "parentId": "/",
                "sha256": tricky_sha,
                "size": tricky_bytes.len()
            }]
        }),
    )
    .await;
    assert_eq!(trash_dedup["clonedIndices"], serde_json::json!([]));

    // Cleanup
    let _ = json_req(&app, &cookie_a, "DELETE", "/folder-service/remove", serde_json::json!({ "id": &root_fid })).await;
    let _ = json_req(&app, &cookie_a, "DELETE", "/file-service/remove", serde_json::json!({ "id": &z_id })).await;
    let _ = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri(format!("/file-service/upload/cancel/{cross_sid}"))
                .header(header::COOKIE, &cookie_b)
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    for uid in [uid_a, uid_b] {
        if let Ok(uoid) = bson::oid::ObjectId::parse_str(&uid) {
            let _ = state.users().delete_one(bson::doc! { "_id": uoid }).await;
        }
    }
}

#[tokio::test]
async fn security_vulnerability_regressions_e2e() {
    use axum::{
        extract::Path as AxPath,
        routing::{get, post},
        Json, Router,
    };
    use std::sync::{
        atomic::{AtomicI64, Ordering},
        Arc,
    };
    use tokio::sync::Mutex;

    let msg_seq = Arc::new(AtomicI64::new(31001));
    let stored_blobs: Arc<Mutex<std::collections::HashMap<String, Vec<u8>>>> =
        Arc::new(Mutex::new(std::collections::HashMap::new()));
    let seq_c = msg_seq.clone();
    let blobs_up = stored_blobs.clone();
    let blobs_dl = stored_blobs.clone();

    let mock_tg = Router::new()
        .route(
            "/botstub-token/sendDocument",
            post(move |mut mp: axum::extract::Multipart| {
                let seq = seq_c.clone();
                let blobs = blobs_up.clone();
                async move {
                    let mut doc_bytes = Vec::new();
                    while let Ok(Some(field)) = mp.next_field().await {
                        if field.name() == Some("document") {
                            if let Ok(b) = field.bytes().await {
                                doc_bytes = b.to_vec();
                            }
                        }
                    }
                    let mid = seq.fetch_add(1, Ordering::SeqCst);
                    let fid = format!("tg_sec_{mid}");
                    blobs.lock().await.insert(fid.clone(), doc_bytes);
                    Json(serde_json::json!({
                        "ok": true,
                        "result": {
                            "message_id": mid,
                            "date": chrono::Utc::now().timestamp(),
                            "document": { "file_id": fid, "file_unique_id": format!("u_sec_{mid}"), "file_size": 100 }
                        }
                    }))
                }
            }),
        )
        .route(
            "/botstub-token/getFile",
            get(|axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>| async move {
                let fid = q.get("file_id").cloned().unwrap_or_default();
                Json(serde_json::json!({ "ok": true, "result": { "file_id": fid, "file_path": format!("docs/{fid}.enc") } }))
            }),
        )
        .route(
            "/file/botstub-token/docs/:file_name",
            get(move |AxPath(file_name): AxPath<String>| {
                let blobs = blobs_dl.clone();
                async move {
                    let key = file_name.trim_end_matches(".enc").to_string();
                    let data = blobs.lock().await.get(&key).cloned().unwrap_or_default();
                    (StatusCode::OK, data)
                }
            }),
        )
        .route(
            "/botstub-token/deleteMessage",
            post(|| async { Json(serde_json::json!({ "ok": true, "result": true })) }),
        );

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let tg_addr = listener.local_addr().unwrap();
    tokio::spawn(async move { let _ = axum::serve(listener, mock_tg).await; });

    let mut cfg = AppConfig::from_env();
    cfg.telegram_bot_token = Some("stub-token".to_string());
    cfg.telegram_chat_id = Some("-100999".to_string());
    cfg.telegram_api_base = format!("http://{tg_addr}");
    if std::env::var("MONGODB_URL").ok().filter(|s| !s.is_empty()).is_none() {
        cfg.mongodb_url = "mongodb://127.0.0.1:27017/tdrive_test_sec".to_string();
    }

    let state = AppState::init(cfg).await.expect("MongoDB connect");
    let app = build_app(state.clone());

    let email = format!("sec-{}@tdrive.local", uuid::Uuid::new_v4());
    let reg_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/user-service/create")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::json!({ "email": &email, "password": "strongpassword123" }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(reg_res.status(), StatusCode::OK);
    let cookie = reg_res
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap().to_string())
        .collect::<Vec<_>>()
        .join("; ");
    let reg_val: serde_json::Value =
        serde_json::from_slice(&reg_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let uid = reg_val["user"]["_id"].as_str().unwrap().to_string();

    // 1. SSRF checks (including obfuscated IPs) & Bot Token injection checks on setup_telegram
    for bad_url in [
        "http://169.254.169.254",
        "http://127.0.0.1:27017",
        "http://10.0.0.1:8080",
        "https://192.168.1.10",
        "https://evil.com@api.telegram.org",
        "https://api.telegram.org/extra/path",
        "https://2130706433",
        "https://0x7f000001",
        "https://0177.0.0.1",
        "https://127.1",
    ] {
        let ssrf_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/file-service/telegram/setup")
                    .header(header::COOKIE, &cookie)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "botToken": "123456:TESTTOKEN_VALID_LEN",
                            "chatId": "-100999",
                            "apiBase": bad_url
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ssrf_res.status(), StatusCode::BAD_REQUEST, "SSRF URL should be rejected: {bad_url}");
    }

    let bad_tok_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/file-service/telegram/setup")
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "botToken": "123456:evil/../../admin?x=1",
                        "chatId": "-100999"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_tok_res.status(), StatusCode::BAD_REQUEST);

    // Detect-chat MUST NOT disclose server's global bot token updates to unconfigured users
    let detect_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/file-service/telegram/detect-chat")
                .header(header::COOKIE, &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(detect_res.status(), StatusCode::SERVICE_UNAVAILABLE);

    // 2. Stored XSS inline SVG/HTML prevention + global security headers
    let svg_payload = b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>";
    let svg_sha = sha256_hex(svg_payload);
    let svg_init = json_req(
        &app,
        &cookie,
        "POST",
        "/file-service/upload/init",
        serde_json::json!({
            "filename": "xss-test.svg",
            "parent": "/",
            "mimeType": "image/svg+xml",
            "totalSize": svg_payload.len(),
            "sha256": svg_sha,
            "parallel": true
        }),
    )
    .await;
    let svg_sid = svg_init["sessionId"].as_str().unwrap().to_string();
    let _ = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/file-service/upload/chunk/{svg_sid}/0"))
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, "application/octet-stream")
                .body(Body::from(svg_payload.to_vec()))
                .unwrap(),
        )
        .await
        .unwrap();
    let svg_fin = json_req(
        &app,
        &cookie,
        "POST",
        &format!("/file-service/upload/finalize/{svg_sid}"),
        serde_json::json!({ "sha256": svg_sha }),
    )
    .await;
    let svg_id = svg_fin["file"]["_id"].as_str().unwrap().to_string();

    let prev_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/file-service/preview/{svg_id}"))
                .header(header::COOKIE, &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(prev_res.status(), StatusCode::OK);
    let ct_hdr = prev_res.headers().get(header::CONTENT_TYPE).unwrap().to_str().unwrap();
    assert!(ct_hdr.starts_with("text/plain"), "Unsafe inline content-type served: {ct_hdr}");
    assert_eq!(prev_res.headers().get("x-content-type-options").unwrap(), "nosniff");
    assert_eq!(prev_res.headers().get("x-frame-options").unwrap(), "SAMEORIGIN");
    assert_eq!(prev_res.headers().get("referrer-policy").unwrap(), "no-referrer");
    assert!(prev_res
        .headers()
        .get("content-security-policy")
        .unwrap()
        .to_str()
        .unwrap()
        .contains("script-src 'none'"));

    // 3. Brute-force rate limiting on /user-service/login and public share password unlock
    for _ in 0..10 {
        let fail_login = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/user-service/login")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(serde_json::json!({ "email": &email, "password": "wrongpassword" }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(fail_login.status(), StatusCode::UNAUTHORIZED);
    }
    let blocked_login = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/user-service/login")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::json!({ "email": &email, "password": "strongpassword123" }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(blocked_login.status(), StatusCode::TOO_MANY_REQUESTS);

    let pub_pw = json_req(
        &app,
        &cookie,
        "PATCH",
        &format!("/file-service/make-public/{svg_id}"),
        serde_json::json!({ "password": "rightpw" }),
    )
    .await;
    let tok = pub_pw["linkToken"].as_str().unwrap();
    for _ in 0..10 {
        let r = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/file-service/public/unlock/{svg_id}/{tok}"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(serde_json::json!({ "password": "badpw" }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    }
    let blocked_share = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/file-service/public/unlock/{svg_id}/{tok}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::json!({ "password": "rightpw" }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(blocked_share.status(), StatusCode::TOO_MANY_REQUESTS);

    // 4. Public Share Info PII Minimization & One-Time Share Atomic Burn
    let pub_info_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/file-service/public/info/{svg_id}/{tok}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(pub_info_res.status(), StatusCode::OK);
    let pub_info_str = String::from_utf8_lossy(
        &pub_info_res.into_body().collect().await.unwrap().to_bytes(),
    )
    .to_string();
    let pub_info_json: serde_json::Value = serde_json::from_str(&pub_info_str).unwrap();
    assert_eq!(pub_info_json["filename"], "Password-protected file");
    assert!(pub_info_json["metadata"].get("owner").is_none());
    assert!(pub_info_json["metadata"].get("sharedWith").is_none());
    assert!(pub_info_json["metadata"].get("sha256").is_none());
    assert!(pub_info_json["metadata"].get("parentList").is_none());

    let one_res = json_req(
        &app,
        &cookie,
        "PATCH",
        &format!("/file-service/make-one/{svg_id}"),
        serde_json::json!({}),
    )
    .await;
    let one_tok = one_res["linkToken"].as_str().unwrap();
    let one_dl1 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/file-service/public/download/{svg_id}/{one_tok}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(one_dl1.status(), StatusCode::OK);
    let one_dl2 = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/file-service/public/download/{svg_id}/{one_tok}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(one_dl2.status(), StatusCode::UNAUTHORIZED);

    // 5. CSRF Origin & Sec-Fetch-Site blocking on mutating cookie requests
    let csrf_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/folder-service/create")
                .header(header::COOKIE, &cookie)
                .header(header::ORIGIN, "https://attacker.example")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::json!({ "name": "csrf-folder", "parent": "/" }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(csrf_res.status(), StatusCode::FORBIDDEN);

    let csrf_fetch = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/folder-service/create")
                .header(header::COOKIE, &cookie)
                .header("sec-fetch-site", "cross-site")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::json!({ "name": "csrf-folder", "parent": "/" }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(csrf_fetch.status(), StatusCode::FORBIDDEN);

    // 6. Zip-Slip '..' folder creation blocked
    let dotdot_fld = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/folder-service/create")
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::json!({ "name": "..", "parent": "/" }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(dotdot_fld.status(), StatusCode::BAD_REQUEST);

    // 7. Cross-Tenant Folder IDOR, Unshare Subtree Revocation, and Cross-Tenant Comments Isolation
    let email_b = format!("sec-b-{}@tdrive.local", uuid::Uuid::new_v4());
    let reg_b = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/user-service/create")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::json!({ "email": &email_b, "password": "strongpassword123" }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let cookie_b = reg_b
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap().to_string())
        .collect::<Vec<_>>()
        .join("; ");
    let reg_b_val: serde_json::Value =
        serde_json::from_slice(&reg_b.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let uid_b = reg_b_val["user"]["_id"].as_str().unwrap().to_string();

    let priv_fld = json_req(&app, &cookie_b, "POST", "/folder-service/create", serde_json::json!({ "name": "SecretBFolder", "parent": "/" })).await;
    let priv_fid = priv_fld["_id"].as_str().unwrap().to_string();
    let _ = json_req(&app, &cookie_b, "PATCH", "/folder-service/star", serde_json::json!({ "id": &priv_fid })).await;

    let shared_root = json_req(&app, &cookie_b, "POST", "/folder-service/create", serde_json::json!({ "name": "SharedRoot", "parent": "/" })).await;
    let shared_root_id = shared_root["_id"].as_str().unwrap().to_string();
    let shared_sub = json_req(&app, &cookie_b, "POST", "/folder-service/create", serde_json::json!({ "name": "NestedSub", "parent": &shared_root_id })).await;
    let shared_sub_id = shared_sub["_id"].as_str().unwrap().to_string();
    let _ = json_req(&app, &cookie_b, "POST", &format!("/folder-service/share-user/{shared_root_id}"), serde_json::json!({ "email": &email, "role": "viewer" })).await;

    // Attack: Attacker uses shared_root_id + starredMode=true trying to dump SecretBFolder!
    let idor_list = json_req(&app, &cookie, "GET", &format!("/folder-service/list?parent={shared_root_id}&starredMode=true"), serde_json::json!({})).await;
    assert!(
        !idor_list.as_array().unwrap().iter().any(|f| f["_id"] == priv_fid),
        "Cross-tenant folder IDOR exposed unshared starred folder!"
    );

    // Unshare MUST revoke nested subfolder access too
    let _ = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri(format!("/folder-service/share-user/{shared_root_id}/{uid}"))
                .header(header::COOKIE, &cookie_b)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let sub_after_unshare = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri(format!("/folder-service/info/{shared_sub_id}"))
                .header(header::COOKIE, &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(sub_after_unshare.status(), StatusCode::NOT_FOUND);

    // Locked file blocked on delete-multi and spam
    let _ = json_req(&app, &cookie, "PATCH", "/file-service/lock", serde_json::json!({ "id": &svg_id, "locked": true })).await;
    let locked_del_multi = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri("/file-service/remove-multi")
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::json!({ "items": [{ "id": &svg_id, "type": "file" }] }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(locked_del_multi.status(), StatusCode::FORBIDDEN);
    let _ = json_req(&app, &cookie, "PATCH", "/file-service/lock", serde_json::json!({ "id": &svg_id, "locked": false })).await;

    // 8. logout-all MUST immediately revoke existing access-token JWTs (tokenVersion check)
    let before_logout = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/user-service/user")
                .header(header::COOKIE, &cookie_b)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(before_logout.status(), StatusCode::OK);
    let _ = json_req(&app, &cookie_b, "POST", "/user-service/logout-all", serde_json::json!({})).await;
    let after_logout = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/user-service/user")
                .header(header::COOKIE, &cookie_b)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(after_logout.status(), StatusCode::UNAUTHORIZED);

    // Cleanup
    let _ = json_req(&app, &cookie, "DELETE", "/file-service/remove", serde_json::json!({ "id": &svg_id })).await;
    let _ = state.folders().delete_many(bson::doc! { "owner": &uid_b }).await;
    for u in [uid, uid_b] {
        if let Ok(uoid) = bson::oid::ObjectId::parse_str(&u) {
            let _ = state.users().delete_one(bson::doc! { "_id": uoid }).await;
        }
    }
}

#[tokio::test]
async fn parity_plus_2fa_shared_drives_and_search_e2e() {
    let cfg = AppConfig::from_env();
    let state = AppState::init(cfg).await.expect("MongoDB connect");
    let app = build_app(state.clone());

    let email = format!("parity2fa-{}@tdrive.local", uuid::Uuid::new_v4());
    let pass = "strongpassword123";
    let reg = json_req(
        &app,
        "",
        "POST",
        "/user-service/create",
        serde_json::json!({ "email": email, "password": pass }),
    )
    .await;
    let uid = reg["user"]["_id"].as_str().unwrap().to_string();

    // Login to get session cookie
    let login_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/user-service/login")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::json!({ "email": email, "password": pass }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(login_res.status(), StatusCode::OK);
    let cookie = login_res
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap().to_string())
        .collect::<Vec<_>>()
        .join("; ");

    // 1. TOTP 2FA setup + verify + login requires2fa + verify code + disable
    let setup = json_req(&app, &cookie, "POST", "/user-service/2fa/setup", serde_json::json!({})).await;
    let secret = setup["secret"].as_str().unwrap().to_string();
    assert_eq!(setup["recoveryCodes"].as_array().unwrap().len(), 8);

    let secret_bytes = tdrive_backend::crypto::base32_decode(&secret).unwrap();
    let now_step = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs()
        / 30;
    let code = format!(
        "{:06}",
        tdrive_backend::crypto::compute_totp_at(&secret_bytes, now_step)
    );
    let verified = json_req(
        &app,
        &cookie,
        "POST",
        "/user-service/2fa/verify",
        serde_json::json!({ "code": code }),
    )
    .await;
    assert_eq!(verified["totpEnabled"], true);

    let req2fa = json_req(
        &app,
        "",
        "POST",
        "/user-service/login",
        serde_json::json!({ "email": email, "password": pass }),
    )
    .await;
    assert_eq!(req2fa["requires2fa"], true);

    let ok2fa = json_req(
        &app,
        "",
        "POST",
        "/user-service/login",
        serde_json::json!({ "email": email, "password": pass, "totpCode": code }),
    )
    .await;
    assert_eq!(ok2fa["user"]["totpEnabled"], true);

    let disabled = json_req(
        &app,
        &cookie,
        "POST",
        "/user-service/2fa/disable",
        serde_json::json!({ "password": pass, "code": code }),
    )
    .await;
    assert_eq!(disabled["totpEnabled"], false);

    // 2. Forgot password + reset password
    let forgot = json_req(
        &app,
        "",
        "POST",
        "/user-service/forgot-password",
        serde_json::json!({ "email": email }),
    )
    .await;
    let reset_tok = forgot["resetToken"].as_str().unwrap().to_string();
    let reset_res = json_req(
        &app,
        "",
        "POST",
        "/user-service/reset-password",
        serde_json::json!({ "email": email, "token": reset_tok, "newPassword": "newpassword456" }),
    )
    .await;
    assert_eq!(reset_res["ok"], true);

    let login_new_res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/user-service/login")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "email": email, "password": "newpassword456" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(login_new_res.status(), StatusCode::OK);
    let cookie = login_new_res
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap().to_string())
        .collect::<Vec<_>>()
        .join("; ");

    // 3. Shared Drives CRUD
    let sd = json_req(
        &app,
        &cookie,
        "POST",
        "/shared-drive-service/create",
        serde_json::json!({ "name": "Engineering Team" }),
    )
    .await;
    let sd_id = sd["_id"].as_str().unwrap().to_string();
    let list_sd = json_req(&app, &cookie, "GET", "/shared-drive-service/list", serde_json::json!({})).await;
    assert!(list_sd.as_array().unwrap().iter().any(|x| x["_id"] == sd_id));
    let del_sd = app
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri(format!("/shared-drive-service/{sd_id}"))
                .header(header::COOKIE, &cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(del_sd.status(), StatusCode::OK);

    // 4. Text & PDF extraction sanity check
    let extracted_txt = tdrive_backend::services::chunk_service::extract_indexable_text(
        "notes.md",
        Some("text/markdown"),
        b"Project Apollo launch checklist",
    )
    .unwrap();
    assert!(extracted_txt.contains("Apollo"));

    let fake_pdf = b"%PDF-1.4\n1 0 obj\n<< /Length 30 >>\nstream\nBT (Invoice 2026 Quarterly) Tj ET\nendstream\nendobj\n%%EOF";
    let extracted_pdf = tdrive_backend::services::chunk_service::extract_indexable_text(
        "invoice.pdf",
        Some("application/pdf"),
        fake_pdf,
    )
    .unwrap();
    assert!(extracted_pdf.contains("Invoice 2026 Quarterly"));

    // 5. Vault backup export -> verify valid -> verify tampered mismatch
    let backup_json = json_req(
        &app,
        &cookie,
        "GET",
        "/file-service/vault/backup",
        serde_json::json!({}),
    )
    .await;
    let verify_ok = json_req(
        &app,
        &cookie,
        "POST",
        "/file-service/vault/backup/verify",
        backup_json.clone(),
    )
    .await;
    assert_eq!(verify_ok["valid"], true);

    let mut tampered = backup_json;
    tampered["data"]["ownerEmail"] = serde_json::json!("tampered@evil.local");
    let verify_bad = json_req(
        &app,
        &cookie,
        "POST",
        "/file-service/vault/backup/verify",
        tampered,
    )
    .await;
    assert_eq!(verify_bad["valid"], false);

    // 6. Account audit log endpoint returns 200 JSON array
    let audit = json_req(
        &app,
        &cookie,
        "GET",
        "/file-service/audit-log?limit=20&action=upload",
        serde_json::json!({}),
    )
    .await;
    assert!(audit.is_array());

    // Cleanup
    if let Ok(uoid) = bson::oid::ObjectId::parse_str(&uid) {
        let _ = state.users().delete_one(bson::doc! { "_id": uoid }).await;
    }
}
