//! Level uploads to the NotGarupa! server (sonolus-notgarupa-server
//! docs/UPLOAD.md). An upload is made with the signed-in Bestdori account: its
//! session goes in `X-NotGarupa-Bestdori-Session`, which the server checks
//! with Bestdori, and this GarupaEditor's version in `X-NotGarupa-Client`. The
//! server only accepts uploads signed with its upload key: an HMAC-SHA256 over
//! the client, the session's SHA-256 and the SHA-256 of every part, sent in
//! three headers. The key is injected when this backend is built
//! (`NOTGARUPA_UPLOAD_KEY`) and the session stays in this backend, so the
//! frontend sees neither.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::download::CommandError;

const UPLOAD_URL: &str = "https://notgarupa.sov8.cn/api/levels";
const UPLOAD_KEY: Option<&str> = option_env!("NOTGARUPA_UPLOAD_KEY");
/// `X-NotGarupa-Client`: the server refuses versions older than it accepts.
const CLIENT: &str = concat!("GarupaEditor/", env!("CARGO_PKG_VERSION"));
/// The server reads an upload for at most a minute; leave room to connect.
const UPLOAD_TIMEOUT: Duration = Duration::from_secs(90);
/// The signed fields and files, in signing order.
const SIGNED_FIELDS: [&str; 9] = [
    "title", "rating", "artists", "author", "description", "tags", "hidden", "difficulty", "fullLength",
];
const SIGNED_FILES: [&str; 5] = ["chart", "bgm", "cover", "preview", "illustBackground"];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotGarupaUploadParams {
    fields: HashMap<String, String>,
    files: Vec<NotGarupaUploadFile>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NotGarupaUploadFile {
    field_name: String,
    file_name: String,
    file_base64: Option<String>,
    upload_token: Option<String>,
    mime_type: Option<String>,
}

/// The server's answer: its status, its JSON body (`{"uid", "status"}` or
/// `{"error", "code"}`) and, for 429 and 503, the seconds to wait. Without a
/// Bestdori login nothing is sent and the answer is the server's
/// `login_required`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotGarupaUploadResponse {
    status: u16,
    body: Option<serde_json::Value>,
    retry_after: Option<u64>,
}

#[tauri::command]
pub async fn notgarupa_upload_level(
    app: tauri::AppHandle,
    auth_state: tauri::State<'_, crate::BestdoriAuthState>,
    params: NotGarupaUploadParams,
) -> Result<NotGarupaUploadResponse, CommandError> {
    // Every file the page staged for this upload goes when the command returns, used or not.
    let _uploads = crate::uploaded_files(&app, params.files.iter().map(|file| file.upload_token.as_deref()));
    let key = UPLOAD_KEY.filter(|key| !key.is_empty()).ok_or_else(|| CommandError::for_user(
        "this GarupaEditor build has no NotGarupa upload key".to_string(),
        "当前为非正式构建版本，不支持上传到 NotGarupa。",
    ))?;
    let Some(session) = crate::get_bestdori_cookie_header(&auth_state)?.filter(|session| !session.trim().is_empty()) else {
        return Ok(NotGarupaUploadResponse {
            status: 401,
            body: Some(serde_json::json!({ "error": "请先登录 Bestdori 账号后再上传。", "code": "login_required" })),
            retry_after: None,
        });
    };
    for name in params.fields.keys() {
        if !SIGNED_FIELDS.contains(&name.as_str()) {
            return Err(format!("unknown NotGarupa upload field {name}").into());
        }
    }
    let mut files = HashMap::new();
    for file in params.files {
        if !SIGNED_FILES.contains(&file.field_name.as_str()) {
            return Err(format!("unknown NotGarupa upload file {}", file.field_name).into());
        }
        let bytes = crate::sent_bytes(&app, file.file_base64.as_deref(), file.upload_token.as_deref())?;
        if bytes.is_empty() {
            return Err(CommandError::for_user(
                format!("NotGarupa upload file {} is empty", file.field_name),
                "待上传的文件内容为空，请重新导入对应文件后重试。",
            ));
        }
        if files.insert(file.field_name.clone(), (file, bytes)).is_some() {
            return Err("each NotGarupa upload file is sent once".into());
        }
    }

    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| CommandError::for_user(
            format!("system clock is before 1970: {error}"),
            "设备系统时间异常，请校准系统时间后重试。",
        ))?
        .as_secs()
        .to_string();
    let nonce = new_nonce();
    let mut message = format!(
        "NotGarupa-Upload-2\n{timestamp}\n{nonce}\n{CLIENT}\n{}",
        hex(&Sha256::digest(session.as_bytes()))
    );
    for name in SIGNED_FIELDS {
        let value = params.fields.get(name).map(String::as_bytes).unwrap_or_default();
        message.push('\n');
        message.push_str(&hex(&Sha256::digest(value)));
    }
    for name in SIGNED_FILES {
        let bytes = files.get(name).map(|(_, bytes)| bytes.as_slice()).unwrap_or_default();
        message.push('\n');
        message.push_str(&hex(&Sha256::digest(bytes)));
    }
    let signature = hex(&hmac_sha256(key.as_bytes(), message.as_bytes()));

    let mut form = reqwest::multipart::Form::new();
    for name in SIGNED_FIELDS {
        if let Some(value) = params.fields.get(name) {
            form = form.text(name, value.clone());
        }
    }
    for name in SIGNED_FILES {
        let Some((file, bytes)) = files.remove(name) else { continue };
        let mut part = reqwest::multipart::Part::bytes(bytes).file_name(file.file_name);
        if let Some(mime_type) = crate::normalize_mime_type(file.mime_type) {
            part = part
                .mime_str(&mime_type)
                .map_err(|error| format!("invalid multipart mime type: {error}"))?;
        }
        form = form.part(name, part);
    }

    let response = crate::build_bestdori_http_client()?
        .post(UPLOAD_URL)
        .timeout(UPLOAD_TIMEOUT)
        .header("X-NotGarupa-Client", CLIENT)
        .header("X-NotGarupa-Bestdori-Session", session)
        .header("X-NotGarupa-Timestamp", timestamp)
        .header("X-NotGarupa-Nonce", nonce)
        .header("X-NotGarupa-Signature", signature)
        .multipart(form)
        .send()
        .await
        .map_err(crate::download::CommandError::request)?;
    let status = response.status().as_u16();
    let retry_after = response
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.trim().parse::<u64>().ok());
    let bytes = response.bytes().await.map_err(crate::download::CommandError::request)?;
    Ok(NotGarupaUploadResponse {
        status,
        body: serde_json::from_slice(&bytes).ok(),
        retry_after,
    })
}

/// A nonce unique to this upload (the server rejects a repeated one); it
/// needs to be unique, not secret.
fn new_nonce() -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let mut hasher = Sha256::new();
    hasher.update(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
            .to_le_bytes(),
    );
    hasher.update(std::process::id().to_le_bytes());
    hasher.update(COUNTER.fetch_add(1, Ordering::Relaxed).to_le_bytes());
    hex(&hasher.finalize()[..16])
}

fn hmac_sha256(key: &[u8], message: &[u8]) -> [u8; 32] {
    const BLOCK: usize = 64;
    let mut block = [0u8; BLOCK];
    if key.len() > BLOCK {
        block[..32].copy_from_slice(&Sha256::digest(key));
    } else {
        block[..key.len()].copy_from_slice(key);
    }
    let pad = |byte: u8| block.map(|value| value ^ byte);
    let inner = Sha256::new().chain_update(pad(0x36)).chain_update(message).finalize();
    Sha256::new().chain_update(pad(0x5c)).chain_update(inner).finalize().into()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

