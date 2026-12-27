use base64::Engine;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::net::{IpAddr, Ipv4Addr};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use tauri::Manager;

mod application_log;
mod download;
mod frontend_update;
mod notgarupa_upload;
mod official_music;
mod resource_manager;
mod system_proxy;
mod video_encoder_hardware;
mod video_export;
use resource_manager::{resource_read_skin_thumbnail, resource_write_skin_thumbnail};
use resource_manager::{
    resource_abort_custom_card_install, resource_append_custom_card_blob_bytes,
    resource_append_custom_card_blob_chunk, resource_begin_custom_card_install,
    resource_commit_custom_card_install, resource_discard_staged_downloads, resource_read_custom_card_manifests,
    resource_inspect_snapshot_movie,
    resource_install_user_image, resource_install_user_image_bytes,
    resource_write_skin_thumbnail_bytes,
};
use resource_manager::{
    resource_abort_workspace_media_import, resource_adopt_workspace_media_upload, resource_install_builtin_assets, resource_import_staged_workspace_media, resource_append_workspace_media_bytes,
    resource_append_workspace_media_chunk,
    resource_begin_workspace_media_import, resource_collect_garbage,
    resource_commit_catalog_snapshot, resource_commit_workspace_media_import,
    resource_create_snapshot, resource_finalize_legacy_media_migration,
    resource_initialize, resource_install_builtin_package, resource_install_network_package,
    resource_list_records, resource_load_catalog_snapshot, resource_open_snapshot,
    resource_read_record, resource_read_snapshot_file, resource_reconcile_workspace_media,
    resource_release_snapshot, resource_remove, resource_shutdown, resource_verify,
    ApplicationResourceState,
};

const BESTDORI_LOGIN_API: &str = "https://bestdori.com/api/user/login";
const BESTDORI_ME_API: &str = "https://bestdori.com/api/user/me";
const SESSION_DIR_NAME: &str = "session";
const SESSION_FILE_NAME: &str = "session.v1.json";
const SESSION_BACKUP_FILE_NAME: &str = "session.v1.bak.json";
const CHART_CACHE_FILE_NAME: &str = "chart.v2.json";
const CHART_CACHE_BACKUP_FILE_NAME: &str = "chart.v2.bak.json";
const CHART_CACHE_TEMP_FILE_NAME: &str = "chart.v2.tmp.json";
const SETTINGS_CACHE_FILE_NAME: &str = "settings.v2.json";
const SETTINGS_CACHE_BACKUP_FILE_NAME: &str = "settings.v2.bak.json";
const SETTINGS_CACHE_TEMP_FILE_NAME: &str = "settings.v2.tmp.json";
const BESTDORI_AUTH_CACHE_FILE_NAME: &str = "bestdori-auth.v1.json";
const SESSION_RESOURCES_DIR_NAME: &str = "resources";
const SESSION_RESOURCES_META_NAME: &str = "resources.v1.json";
const SESSION_COVER_FILE_NAME: &str = "cover.bin";
const SESSION_AUDIO_FILE_NAME: &str = "audio.bin";
const CHART_RESOURCES_DIR_NAME: &str = "chart-resources";
const CHART_RESOURCES_META_NAME: &str = "chart-resources.v2.json";
const CHART_RESOURCE_REFS_META_NAME: &str = "chart-resources.v5.json";
const CHART_RESOURCE_REFS_BACKUP_NAME: &str = "chart-resources.v5.bak.json";
const LEGACY_V4_CHART_RESOURCE_REFS_META_NAME: &str = "chart-resources.v4.json";
const LEGACY_V4_CHART_RESOURCE_REFS_BACKUP_NAME: &str = "chart-resources.v4.bak.json";
const LEGACY_CHART_RESOURCE_REFS_META_NAME: &str = "chart-resources.v3.json";
const LEGACY_CHART_RESOURCE_REFS_BACKUP_NAME: &str = "chart-resources.v3.bak.json";
const CHART_RESOURCE_REFS_MIGRATION_REPORT: &str = "chart-resources.v5.migration.json";
const CHART_COVER_FILE_NAME: &str = "cover.bin";
const CHART_AUDIO_FILE_NAME: &str = "audio.bin";
const CHART_MV_FILE_NAME: &str = "mv.bin";
const SHARE_DIR_NAME: &str = "shared";
#[derive(Default)]
struct BestdoriAuthState {
    cookie_header: Mutex<Option<String>>,
    user_me: Mutex<Option<BestdoriUserMeResponse>>,
}

/// The account responses as the Bestdori front end reads them. /api/user/login answers
/// {result:true} or {result:false, code}; /api/user/me answers the signed-in account
/// (username, nickname, titles, email, messageCount) or {result:false, code} (LOGIN_REQUIRED).
/// nickname, titles and email are null for an account without them, as for post authors.
fn bestdori_account_object(bytes: &[u8], label: &str) -> Result<serde_json::Map<String, serde_json::Value>, String> {
    match serde_json::from_slice::<serde_json::Value>(bytes) {
        Ok(serde_json::Value::Object(object)) => Ok(object),
        Ok(_) => Err(format!("{label} 响应不是对象")),
        Err(error) => Err(format!("{label} 响应不是 JSON：{error}")),
    }
}
fn bestdori_account_result(object: &serde_json::Map<String, serde_json::Value>, label: &str) -> Result<Result<(), String>, String> {
    match object.get("result") {
        Some(serde_json::Value::Bool(true)) => Ok(Ok(())),
        Some(serde_json::Value::Bool(false)) => match object.get("code") {
            Some(serde_json::Value::String(code)) => Ok(Err(code.clone())),
            _ => Err(format!("{label} 响应字段 code 不符合数据模型：应为字符串")),
        },
        _ => Err(format!("{label} 响应字段 result 不符合数据模型：应为布尔值")),
    }
}
fn parse_bestdori_login(bytes: &[u8]) -> Result<Result<(), String>, String> {
    bestdori_account_result(&bestdori_account_object(bytes, "bestdori login")?, "bestdori login")
}
fn parse_bestdori_user_me(bytes: &[u8]) -> Result<BestdoriUserMeResponse, String> {
    let label = "bestdori me";
    let object = bestdori_account_object(bytes, label)?;
    let field = |name: &str, expected: &str| format!("{label} 响应字段 {name} 不符合数据模型：应为{expected}");
    if bestdori_account_result(&object, label)?.is_err() {
        return Ok(BestdoriUserMeResponse { result: false, username: None, nickname: None, titles: Vec::new(), email: None, message_count: None });
    }
    let nullable_text = |name: &str| match object.get(name) {
        None | Some(serde_json::Value::Null) => Ok(None),
        Some(serde_json::Value::String(text)) => Ok(Some(text.clone())),
        Some(_) => Err(field(name, "字符串或 null")),
    };
    let username = match object.get("username") {
        Some(serde_json::Value::String(text)) => text.clone(),
        _ => return Err(field("username", "字符串")),
    };
    let titles = match object.get("titles") {
        None | Some(serde_json::Value::Null) => Vec::new(),
        Some(value) => serde_json::from_value::<Vec<BestdoriUserTitle>>(value.clone()).map_err(|_| field("titles", "称号数组或 null"))?,
    };
    let message_count = match object.get("messageCount") {
        None | Some(serde_json::Value::Null) => None,
        Some(value) => Some(value.as_i64().filter(|count| *count >= 0).ok_or_else(|| field("messageCount", "非负整数"))?),
    };
    Ok(BestdoriUserMeResponse { result: true, username: Some(username), nickname: nullable_text("nickname")?,
        titles, email: nullable_text("email")?, message_count })
}

#[derive(Serialize, Deserialize, Clone)]
struct BestdoriUserTitle {
    id: i64,
    #[serde(rename = "type")]
    kind: String,
    server: i64,
}

fn deserialize_user_titles_or_default<'de, D>(
    deserializer: D,
) -> Result<Vec<BestdoriUserTitle>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let parsed = Option::<Vec<BestdoriUserTitle>>::deserialize(deserializer)?;
    Ok(parsed.unwrap_or_default())
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct BestdoriUserMeResponse {
    result: bool,
    username: Option<String>,
    nickname: Option<String>,
    #[serde(default, deserialize_with = "deserialize_user_titles_or_default")]
    titles: Vec<BestdoriUserTitle>,
    email: Option<String>,
    message_count: Option<i64>,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct BestdoriAuthCache {
    cookie_header: Option<String>,
    user_me: Option<BestdoriUserMeResponse>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShareFileParams {
    file_name: String,
    mime_type: String,
    base64_data: Option<String>,
    upload_token: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PreparedShareFile {
    path: String,
    file_name: String,
    mime_type: String,
}

fn encode_base64(bytes: impl AsRef<[u8]>) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// Where the Android byte channel (MainActivity's GarupaBytes listener) writes what a page sends it:
/// <app data>/cache/uploads/<token>.bin, the token a UUID the page chose.
fn uploaded_file_path(app: &tauri::AppHandle, token: &str) -> Result<PathBuf, String> {
    if token.len() != 36 || !token.bytes().all(|byte| byte.is_ascii_hexdigit() || byte == b'-') {
        return Err("uploaded file token is invalid".to_string());
    }
    let path = resolve_app_storage_root(app)?.join("cache").join("uploads").join(format!("{token}.bin"));
    if !path.is_file() {
        return Err("uploaded file is unavailable".to_string());
    }
    Ok(path)
}

/// The bytes a page sent with a command: base64 text in the command itself, or a file it uploaded through the
/// byte channel first, which is consumed here.
pub(crate) fn sent_bytes(app: &tauri::AppHandle, base64: Option<&str>, upload_token: Option<&str>) -> Result<Vec<u8>, String> {
    match (base64, upload_token) {
        (Some(text), None) => decode_base64(text),
        (None, Some(token)) => {
            let path = uploaded_file_path(app, token)?;
            let bytes = fs::read(&path).map_err(|error| format!("read uploaded file failed: {error}"));
            let _ = fs::remove_file(&path);
            bytes
        }
        _ => Err("a sent file needs either its bytes or an uploaded file".to_string()),
    }
}

/// The files a command's request staged through the byte channel. Whatever the command did not take (it returned
/// before reaching them: a check failed, the user is signed out) is removed when the guard goes, however it returns.
pub(crate) struct UploadedFiles(Vec<PathBuf>);

impl Drop for UploadedFiles {
    fn drop(&mut self) {
        for path in &self.0 { let _ = fs::remove_file(path); }
    }
}

pub(crate) fn uploaded_files<'a>(app: &tauri::AppHandle, tokens: impl IntoIterator<Item = Option<&'a str>>) -> UploadedFiles {
    UploadedFiles(tokens.into_iter().flatten().filter_map(|token| uploaded_file_path(app, token).ok()).collect())
}

/// Moves an uploaded file to `target` (replacing it): a rename where both are on one volume, else a copy.
pub(crate) fn move_uploaded_file(app: &tauri::AppHandle, token: &str, target: &Path) -> Result<(), String> {
    let path = uploaded_file_path(app, token)?;
    let moved = fs::rename(&path, target).or_else(|_| fs::copy(&path, target).map(|_| ()))
        .map_err(|error| format!("take uploaded file failed: {error}"));
    let _ = fs::remove_file(&path);
    moved
}

/// Removes uploaded files no command took: the operation they were sent for failed first.
#[tauri::command]
fn discard_uploaded_files(app: tauri::AppHandle, tokens: Vec<String>) {
    for token in tokens {
        if let Ok(path) = uploaded_file_path(&app, &token) { let _ = fs::remove_file(path); }
    }
}

fn decode_base64(value: &str) -> Result<Vec<u8>, String> {
    base64::engine::general_purpose::STANDARD
        .decode(value)
        .map_err(|error| format!("decode base64 failed: {error}"))
}

fn resolve_app_storage_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("resolve app data dir failed: {error}"))?;
    fs::create_dir_all(&directory)
        .map_err(|error| format!("create app data dir failed: {error}"))?;
    Ok(directory)
}

fn resolve_session_cache_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let mut directory = resolve_app_storage_root(app)?;
    directory.push("cache");
    directory.push(SESSION_DIR_NAME);
    fs::create_dir_all(&directory)
        .map_err(|error| format!("create session cache dir failed: {error}"))?;
    Ok(directory)
}

fn resolve_share_cache_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let mut directory = resolve_app_storage_root(app)?;
    directory.push("cache");
    directory.push(SHARE_DIR_NAME);
    fs::create_dir_all(&directory)
        .map_err(|error| format!("create share cache dir failed: {error}"))?;
    Ok(directory)
}

fn resolve_session_resources_root(root: &Path) -> Result<PathBuf, String> {
    let directory = root.join(SESSION_RESOURCES_DIR_NAME);
    fs::create_dir_all(&directory)
        .map_err(|error| format!("create session resources dir failed: {error}"))?;
    Ok(directory)
}

fn resolve_chart_resources_root(root: &Path) -> Result<PathBuf, String> {
    let directory = root.join(CHART_RESOURCES_DIR_NAME);
    fs::create_dir_all(&directory)
        .map_err(|error| format!("create chart resources dir failed: {error}"))?;
    Ok(directory)
}

fn resolve_bestdori_auth_cache_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let root = resolve_session_cache_root(app)?;
    Ok(root.join(BESTDORI_AUTH_CACHE_FILE_NAME))
}

fn normalize_login_value(value: &str, label: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(format!("{label} cannot be empty"));
    }
    Ok(trimmed.to_string())
}

fn extract_cookie_header_from_response(response: &reqwest::Response) -> Result<String, String> {
    let mut cookie_parts: Vec<String> = Vec::new();
    for value in response
        .headers()
        .get_all(reqwest::header::SET_COOKIE)
        .iter()
    {
        let raw = value
            .to_str()
            .map_err(|error| format!("parse Set-Cookie header failed: {error}"))?;
        let Some(pair) = raw.split(';').next() else {
            continue;
        };
        let trimmed = pair.trim();
        if trimmed.is_empty() {
            continue;
        }
        cookie_parts.push(trimmed.to_string());
    }
    if cookie_parts.is_empty() {
        return Err("login response does not contain cookies".to_string());
    }
    Ok(cookie_parts.join("; "))
}

fn get_bestdori_cookie_header(
    state: &tauri::State<BestdoriAuthState>,
) -> Result<Option<String>, String> {
    let guard = state
        .cookie_header
        .lock()
        .map_err(|error| format!("lock bestdori auth state failed: {error}"))?;
    Ok(guard.clone())
}

fn set_bestdori_cookie_header_inner(
    state: &BestdoriAuthState,
    value: Option<String>,
) -> Result<(), String> {
    let mut guard = state
        .cookie_header
        .lock()
        .map_err(|error| format!("lock bestdori auth state failed: {error}"))?;
    *guard = value;
    Ok(())
}

fn get_bestdori_user_me(
    state: &tauri::State<BestdoriAuthState>,
) -> Result<Option<BestdoriUserMeResponse>, String> {
    let guard = state
        .user_me
        .lock()
        .map_err(|error| format!("lock bestdori auth state failed: {error}"))?;
    Ok(guard.clone())
}

fn set_bestdori_user_me_inner(
    state: &BestdoriAuthState,
    value: Option<BestdoriUserMeResponse>,
) -> Result<(), String> {
    let mut guard = state
        .user_me
        .lock()
        .map_err(|error| format!("lock bestdori auth state failed: {error}"))?;
    *guard = value;
    Ok(())
}

fn clear_bestdori_auth_state_and_persist(
    app: &tauri::AppHandle,
    state: &tauri::State<BestdoriAuthState>,
) -> Result<(), String> {
    replace_bestdori_auth_state(app, state.inner(), None, None)
}

// Keep both in-memory fields unchanged when saving the candidate fails.
fn replace_bestdori_auth_state(
    app: &tauri::AppHandle,
    state: &BestdoriAuthState,
    cookie: Option<String>,
    me: Option<BestdoriUserMeResponse>,
) -> Result<(), String> {
    let mut cookie_guard = state.cookie_header.lock()
        .map_err(|error| format!("lock bestdori auth state failed: {error}"))?;
    let mut me_guard = state.user_me.lock()
        .map_err(|error| format!("lock bestdori auth state failed: {error}"))?;
    let candidate = BestdoriAuthCache { cookie_header: cookie, user_me: me };
    persist_bestdori_auth_cache(app, &candidate)?;
    *cookie_guard = candidate.cookie_header;
    *me_guard = candidate.user_me;
    Ok(())
}

fn persist_bestdori_user_me_state(
    app: &tauri::AppHandle,
    state: &tauri::State<BestdoriAuthState>,
    user_me: &BestdoriUserMeResponse,
) -> Result<(), String> {
    let cookie = get_bestdori_cookie_header(state)?;
    replace_bestdori_auth_state(app, state.inner(), cookie, Some(user_me.clone()))
}

fn persist_bestdori_auth_cache(app: &tauri::AppHandle, snapshot: &BestdoriAuthCache) -> Result<(), String> {
    let cache_path = resolve_bestdori_auth_cache_path(app)?;
    let has_cookie = snapshot
        .cookie_header
        .as_deref()
        .map(str::trim)
        .map(|value| !value.is_empty())
        .unwrap_or(false);
    if !has_cookie && snapshot.user_me.is_none() {
        remove_file_if_exists(&cache_path)?;
        return Ok(());
    }

    ensure_parent_directory(&cache_path)?;
    let text = serde_json::to_string(&snapshot)
        .map_err(|error| format!("serialize bestdori auth cache failed: {error}"))?;
    // Written beside the cache and renamed over it: a write cut short would leave a file that the next start
    // discards as damaged, signing the user out.
    let temp_path = cache_path.with_extension("tmp");
    fs::write(&temp_path, text)
        .and_then(|()| fs::OpenOptions::new().write(true).open(&temp_path)?.sync_all())
        .and_then(|()| fs::rename(&temp_path, &cache_path))
        .map_err(|error| format!("write bestdori auth cache failed: {error}"))
}

fn restore_bestdori_auth_state(app: &tauri::AppHandle, state: &BestdoriAuthState) -> Result<(), String> {
    let cache_path = resolve_bestdori_auth_cache_path(app)?;
    if !cache_path.exists() {
        return Ok(());
    }

    let text = fs::read_to_string(&cache_path)
        .map_err(|error| format!("read bestdori auth cache failed: {error}"))?;
    if text.trim().is_empty() {
        remove_file_if_exists(&cache_path)?;
        return Ok(());
    }

    let parsed = match serde_json::from_str::<BestdoriAuthCache>(&text) {
        Ok(value) => value,
        Err(_) => {
            remove_file_if_exists(&cache_path)?;
            return Ok(());
        }
    };

    set_bestdori_cookie_header_inner(state, parsed.cookie_header)?;
    set_bestdori_user_me_inner(state, parsed.user_me)?;
    Ok(())
}

fn ensure_parent_directory(path: &Path) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("create parent dir failed: {error}"))?;
    }
    Ok(())
}

fn remove_file_if_exists(path: &Path) -> Result<(), String> {
    if path.exists() {
        fs::remove_file(path).map_err(|error| format!("remove file failed: {error}"))?;
    }
    Ok(())
}

fn ensure_extension(path: PathBuf, expected_extension: &str) -> PathBuf {
    match path.extension().and_then(|value| value.to_str()) {
        Some(ext) if ext.eq_ignore_ascii_case(expected_extension) => path,
        _ => {
            let mut with_extension = path;
            with_extension.set_extension(expected_extension);
            with_extension
        }
    }
}

fn ensure_json_extension(path: PathBuf) -> PathBuf {
    ensure_extension(path, "json")
}

fn ensure_png_extension(path: PathBuf) -> PathBuf {
    ensure_extension(path, "png")
}

fn write_text_with_backup(
    path: &Path,
    backup_path: &Path,
    temp_path: &Path,
    text: &str,
) -> Result<(), String> {
    ensure_parent_directory(path)?;

    if path.exists() {
        fs::copy(path, backup_path)
            .map_err(|error| format!("backup session file failed: {error}"))?;
    }

    fs::write(temp_path, text)
        .map_err(|error| format!("write session temp file failed: {error}"))?;

    fs::OpenOptions::new().write(true).open(temp_path).and_then(|file| file.sync_all())
        .map_err(|error| format!("flush session temp file failed: {error}"))?;
    fs::rename(temp_path, path).map_err(|error| format!("replace session file failed: {error}"))?;
    Ok(())
}

fn read_json_text_if_valid(path: &Path) -> Result<Option<String>, String> {
    if !path.exists() {
        return Ok(None);
    }

    let text =
        fs::read_to_string(path).map_err(|error| format!("read session file failed: {error}"))?;
    if serde_json::from_str::<serde_json::Value>(&text).is_err() {
        return Ok(None);
    }
    Ok(Some(text))
}

fn load_json_text_with_backup(primary_path: &Path, backup_path: &Path) -> Result<Option<String>, String> {
    if let Some(primary_text) = read_json_text_if_valid(primary_path)? {
        return Ok(Some(primary_text));
    }

    if let Some(backup_text) = read_json_text_if_valid(backup_path)? {
        fs::write(primary_path, &backup_text)
            .map_err(|error| format!("restore cache file from backup failed: {error}"))?;
        return Ok(Some(backup_text));
    }

    Ok(None)
}

fn normalize_mime_type(value: Option<String>) -> Option<String> {
    value
        .map(|raw| raw.trim().to_string())
        .filter(|trimmed| !trimmed.is_empty())
}

fn sanitize_share_file_name(value: &str, fallback: &str) -> String {
    let normalized = value
        .trim()
        .chars()
        .map(|ch| match ch {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            ch if ch.is_control() => '_',
            ch => ch,
        })
        .collect::<String>();
    let trimmed = normalized.trim_matches(['.', ' ']).to_string();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed
    }
}

fn read_file_as_base64_if_exists(path: &Path, read_error_label: &str) -> Result<Option<String>, String> {
    if !path.exists() {
        return Ok(None);
    }
    let bytes = fs::read(path).map_err(|error| format!("{read_error_label}: {error}"))?;
    Ok(Some(encode_base64(bytes)))
}

fn read_file_as_data_url_if_exists(
    path: &Path,
    mime_type: Option<&str>,
    default_mime_type: &str,
    read_error_label: &str,
) -> Result<Option<String>, String> {
    if !path.exists() {
        return Ok(None);
    }
    let bytes = fs::read(path).map_err(|error| format!("{read_error_label}: {error}"))?;
    let mime = mime_type
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(default_mime_type);
    Ok(Some(format!("data:{};base64,{}", mime, encode_base64(bytes))))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BestdoriPostMultipartFileParams {
    url: String,
    files: Vec<BestdoriPostMultipartFileItem>,
    fields: Option<HashMap<String, String>>,
    host_scope: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BestdoriPostMultipartFileItem {
    field_name: String,
    file_name: String,
    file_base64: Option<String>,
    upload_token: Option<String>,
    mime_type: Option<String>,
}

fn normalize_url(value: &str, label: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(format!("{label} cannot be empty"));
    }
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err(format!("{label} must start with http:// or https://"));
    }
    Ok(trimmed.trim_end_matches('/').to_string())
}

#[derive(Copy, Clone)]
enum RemoteHostScope {
    Bestdori,
    Sonolus,
    /// Song media of community chart posts hosted outside Bestdori, as the Bestdori front end
    /// resolves them: osu! covers and audio, and LLSIF assets (card.niconi.co.ni/asset/ now
    /// redirects to card.ganbaru.by/asset/). Requests carry no Bestdori cookie.
    CommunityMedia,
}

impl RemoteHostScope {
    fn from_optional(value: Option<&str>) -> Result<Self, String> {
        let normalized = value.unwrap_or("bestdori").trim().to_ascii_lowercase();
        match normalized.as_str() {
            "" | "bestdori" => Ok(Self::Bestdori),
            "sonolus" => Ok(Self::Sonolus),
            "community-media" => Ok(Self::CommunityMedia),
            _ => Err(format!("unsupported host scope: {normalized}")),
        }
    }

    fn allows_host(self, host: &str) -> bool {
        match self {
            Self::Bestdori => host == "bestdori.com" || host == "www.bestdori.com",
            Self::Sonolus => host == "sonolus.ayachan.fun" || host == "chengdu.sov8.cn" || host == "notgarupa.sov8.cn",
            Self::CommunityMedia => host == "assets.ppy.sh" || host == "beatconnect.io" || host == "card.ganbaru.by",
        }
    }

    fn expected_host(self) -> &'static str {
        match self {
            Self::Bestdori => "bestdori.com",
            Self::Sonolus => "notgarupa.sov8.cn",
            Self::CommunityMedia => "assets.ppy.sh, beatconnect.io or card.ganbaru.by",
        }
    }
}

fn normalize_scoped_remote_url(
    value: &str,
    label: &str,
    host_scope: Option<&str>,
) -> Result<String, String> {
    let normalized = normalize_url(value, label)?;
    let scope = RemoteHostScope::from_optional(host_scope)?;
    let parsed = reqwest::Url::parse(&normalized)
        .map_err(|error| format!("{label} parse failed: {error}"))?;
    let host = parsed
        .host_str()
        .ok_or_else(|| format!("{label} host is missing"))?
        .to_ascii_lowercase();
    if !scope.allows_host(&host) {
        return Err(format!(
            "{label} host must be {} for selected host scope",
            scope.expected_host()
        ));
    }
    Ok(normalized)
}

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct SessionResourcesMeta {
    cover_mime_type: Option<String>,
    audio_mime_type: Option<String>,
    audio_file_name: Option<String>,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct ChartResourcesMeta {
    cover_mime_type: Option<String>,
    audio_mime_type: Option<String>,
    audio_file_name: Option<String>,
    mv_mime_type: Option<String>,
    mv_file_name: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LoadedEditorChartCache {
    chart_json: String,
    resource_refs: Option<serde_json::Value>,
    resource_refs_schema_version: Option<u32>,
    cover_data_url: Option<String>,
    audio_base64: Option<String>,
    audio_mime_type: Option<String>,
    audio_file_name: Option<String>,
    mv_data_url: Option<String>,
    mv_file_name: Option<String>,
}

fn read_session_resources_meta(path: &Path) -> Result<SessionResourcesMeta, String> {
    read_json_file_or_default(path, "read session resources meta failed")
}

fn read_chart_resources_meta(path: &Path) -> Result<ChartResourcesMeta, String> {
    read_json_file_or_default(path, "read chart resources meta failed")
}

fn read_json_file_or_default<T>(path: &Path, read_error_prefix: &str) -> Result<T, String>
where
    T: DeserializeOwned + Default,
{
    if !path.exists() {
        return Ok(T::default());
    }

    let raw = fs::read_to_string(path)
        .map_err(|error| format!("{read_error_prefix}: {error}"))?;
    match serde_json::from_str::<T>(&raw) {
        Ok(parsed) => Ok(parsed),
        Err(_) => Ok(T::default()),
    }
}

fn build_bestdori_http_client() -> Result<reqwest::Client, String> {
    static CLIENT: std::sync::OnceLock<Result<reqwest::Client, String>> = std::sync::OnceLock::new();
    CLIENT.get_or_init(|| system_proxy::apply(reqwest::Client::builder())
        .local_address(IpAddr::V4(Ipv4Addr::UNSPECIFIED))
        .http1_only()
        .connect_timeout(Duration::from_secs(15))
        // Idle, not total: an MV or a song downloads for minutes on a slow link while data keeps arriving.
        .read_timeout(Duration::from_secs(45))
        .user_agent("GarupaEditor/0.1.0")
        .build()
        .map_err(|error| format!("build http client failed: {error}"))).clone()
}

fn with_optional_cookie_header(
    mut request: reqwest::RequestBuilder,
    cookie_header: Option<&str>,
) -> reqwest::RequestBuilder {
    if let Some(cookie_value) = cookie_header {
        if !cookie_value.trim().is_empty() {
            request = request.header(reqwest::header::COOKIE, cookie_value);
        }
    }
    request
}

fn describe_request_error(error: reqwest::Error) -> String {
    let endpoint = error.url().map(|url| format!("{}://{}{}", url.scheme(), url.host_str().unwrap_or(""), url.path()))
        .unwrap_or_else(|| "unknown endpoint".to_string());
    let kind = if error.is_timeout() { "timeout" } else if error.is_connect() { "connection" }
        else if error.is_body() { "body" } else if error.is_decode() { "decode" } else { "request" };
    let error = error.without_url();
    let mut details = vec![error.to_string()];
    let mut source = std::error::Error::source(&error);
    while let Some(cause) = source {
        details.push(cause.to_string());
        source = cause.source();
    }
    format!("request failed [{kind}] at {endpoint}: {}", details.join("; caused by: "))
}

fn build_http_status_error(status: reqwest::StatusCode, url: &str, body_bytes: &[u8]) -> String {
    let body = String::from_utf8_lossy(body_bytes);
    format!("http status {} for {} body: {}", status, url, body)
}

fn parse_json_value_for_url(bytes: &[u8], url: &str) -> Result<serde_json::Value, String> {
    serde_json::from_slice::<serde_json::Value>(bytes)
        .map_err(|error| format!("parse json failed for {}: {error}", url))
}

async fn send_request_expect_json(
    request: reqwest::RequestBuilder,
    url: &str,
    progress: bool,
) -> Result<serde_json::Value, download::CommandError> {
    let mut activity = progress.then(download::ActiveTransfer::begin);
    let mut response = request
        .send()
        .await
        .map_err(download::CommandError::request)?;
    let status = response.status();
    let total = response.content_length();
    if let Some(owner) = &mut activity { owner.progress(0, total); }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(download::CommandError::request)? {
        bytes.extend_from_slice(&chunk);
        if let Some(owner) = &mut activity { owner.progress(bytes.len() as u64, total); }
    }
    if !status.is_success() {
        return Err(download::CommandError::http_status(build_http_status_error(status, url, &bytes)));
    }
    Ok(parse_json_value_for_url(&bytes, url)?)
}

fn build_scoped_request_context(
    auth_state: &tauri::State<'_, BestdoriAuthState>,
    url: &str,
    label: &str,
    host_scope: Option<&str>,
) -> Result<(String, reqwest::Client, Option<String>), String> {
    let normalized_url = normalize_scoped_remote_url(url, label, host_scope)?;
    let client = build_bestdori_http_client()?;
    // Only Bestdori itself receives the Bestdori login; the test servers and community media
    // hosts need no login.
    let cookie_header = match RemoteHostScope::from_optional(host_scope)? {
        RemoteHostScope::Bestdori => get_bestdori_cookie_header(auth_state)?,
        RemoteHostScope::Sonolus | RemoteHostScope::CommunityMedia => None,
    };
    Ok((normalized_url, client, cookie_header))
}

async fn download_url_bytes(
    client: &reqwest::Client,
    url: &str,
    cookie_header: Option<&str>,
) -> Result<Vec<u8>, String> {
    download::get(client, url, cookie_header, || Ok(Vec::new()))
        .await.map_err(|error| error.message)
}

#[tauri::command]
async fn bestdori_fetch_json(
    auth_state: tauri::State<'_, BestdoriAuthState>,
    url: String,
    host_scope: Option<String>,
    background: Option<bool>,
) -> Result<serde_json::Value, download::CommandError> {
    let (normalized_url, client, cookie_header) =
        build_scoped_request_context(&auth_state, &url, "url", host_scope.as_deref())?;
    let bytes = download::get_in(&client, &normalized_url, cookie_header.as_deref(), || Ok(Vec::new()),
        background.unwrap_or(false)).await?;
    parse_json_value_for_url(&bytes, &normalized_url).map_err(Into::into)
}

/// A JSON resource revalidated against a stored copy: not-modified (304 to the stored ETag), or
/// fetched with the body and its new ETag.
#[derive(Serialize)]
#[serde(tag = "status", rename_all = "kebab-case")]
enum ConditionalJson { NotModified, Fetched { etag: Option<String>, body: serde_json::Value } }

#[tauri::command]
async fn bestdori_fetch_json_conditional(
    auth_state: tauri::State<'_, BestdoriAuthState>,
    url: String,
    host_scope: Option<String>,
    etag: Option<String>,
    background: Option<bool>,
) -> Result<ConditionalJson, download::CommandError> {
    let (normalized_url, client, cookie_header) =
        build_scoped_request_context(&auth_state, &url, "url", host_scope.as_deref())?;
    let mut conditional = download::Conditional { if_none_match: etag.as_deref(), etag: None, not_modified: false };
    let bytes = download::get_conditional_in(&client, &normalized_url, cookie_header.as_deref(), &mut conditional, || Ok(Vec::new()),
        background.unwrap_or(false)).await?;
    if conditional.not_modified { return Ok(ConditionalJson::NotModified); }
    let body = parse_json_value_for_url(&bytes, &normalized_url)?;
    Ok(ConditionalJson::Fetched { etag: conditional.etag, body })
}

#[tauri::command]
async fn bestdori_post_json(
    auth_state: tauri::State<'_, BestdoriAuthState>,
    url: String,
    payload: serde_json::Value,
    host_scope: Option<String>,
    // Whether the response is a download the application shows progress for (the caller knows; the URL does not say).
    progress: Option<bool>,
) -> Result<serde_json::Value, download::CommandError> {
    let (normalized_url, client, cookie_header) =
        build_scoped_request_context(&auth_state, &url, "url", host_scope.as_deref())?;
    let payload_bytes =
        serde_json::to_vec(&payload).map_err(|error| format!("serialize payload failed: {error}"))?;
    let request = client
        .post(&normalized_url)
        .header(reqwest::header::CONTENT_TYPE, "application/json;charset=UTF-8")
        .body(payload_bytes);
    let request = with_optional_cookie_header(request, cookie_header.as_deref());
    send_request_expect_json(request, &normalized_url, progress.unwrap_or(false)).await
}

#[tauri::command]
async fn bestdori_post_multipart_file(
    app: tauri::AppHandle,
    auth_state: tauri::State<'_, BestdoriAuthState>,
    params: BestdoriPostMultipartFileParams,
) -> Result<serde_json::Value, download::CommandError> {
    let _uploads = uploaded_files(&app, params.files.iter().map(|file| file.upload_token.as_deref()));
    let (normalized_url, client, cookie_header) = build_scoped_request_context(
        &auth_state,
        &params.url,
        "url",
        params.host_scope.as_deref(),
    )?;
    let mut form = reqwest::multipart::Form::new();
    if let Some(fields) = params.fields {
        for (key, value) in fields {
            let normalized_key = normalize_login_value(&key, "multipart field key")?;
            form = form.text(normalized_key, value);
        }
    }
    let files = params.files;
    if files.is_empty() {
        return Err("multipart files cannot be empty".to_string().into());
    }
    for file in files {
        let field_name = normalize_login_value(&file.field_name, "field_name")?;
        let file_name = normalize_login_value(&file.file_name, "file_name")?;
        let file_bytes = sent_bytes(&app, file.file_base64.as_deref(), file.upload_token.as_deref())?;
        if file_bytes.is_empty() {
            return Err("multipart file content cannot be empty".to_string().into());
        }

        let mut file_part = reqwest::multipart::Part::bytes(file_bytes).file_name(file_name);
        if let Some(mime_type) = normalize_mime_type(file.mime_type) {
            file_part = file_part
                .mime_str(&mime_type)
                .map_err(|error| format!("invalid multipart mime type: {error}"))?;
        }
        form = form.part(field_name, file_part);
    }

    let request = with_optional_cookie_header(client.post(&normalized_url).multipart(form), cookie_header.as_deref());
    send_request_expect_json(request, &normalized_url, false).await
}

#[tauri::command]
async fn bestdori_fetch_binary(
    auth_state: tauri::State<'_, BestdoriAuthState>,
    url: String,
    host_scope: Option<String>,
    background: Option<bool>,
) -> Result<tauri::ipc::Response, download::CommandError> {
    let (normalized_url, client, cookie_header) =
        build_scoped_request_context(&auth_state, &url, "url", host_scope.as_deref())?;
    let bytes = download::get_in(&client, &normalized_url, cookie_header.as_deref(), || Ok(Vec::new()),
        background.unwrap_or(false)).await?;
    Ok(resource_manager::binary_response(bytes))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StagedDownloadResponse {
    token: String,
    byte_length: u64,
}

/// Downloads a file of a resource package straight into the resource store's transactions directory, so its
/// bytes never pass through the webview. The install that follows names the returned token.
#[tauri::command]
async fn bestdori_fetch_to_resource_stage(
    app: tauri::AppHandle,
    auth_state: tauri::State<'_, BestdoriAuthState>,
    url: String,
    host_scope: Option<String>,
    background: Option<bool>,
) -> Result<StagedDownloadResponse, download::CommandError> {
    let (normalized_url, client, cookie_header) =
        build_scoped_request_context(&auth_state, &url, "url", host_scope.as_deref())?;
    let (token, path) = resource_manager::begin_staged_download(&app)?;
    // Each attempt truncates the file: an interrupted body never precedes the retried one.
    let downloaded = download::get_in(&client, &normalized_url, cookie_header.as_deref(),
        || fs::File::create(&path).map(std::io::BufWriter::new), background.unwrap_or(false)).await
        .and_then(|writer| writer.into_inner().map(drop).map_err(|error| download::DownloadError::local(error.into_error())));
    if let Err(error) = downloaded {
        resource_manager::abandon_staged_download(&path);
        return Err(error.into());
    }
    let byte_length = {
        let (app, token) = (app.clone(), token.clone());
        resource_manager::blocking(move || resource_manager::finish_staged_download(&app, &token, &path)).await?
    };
    Ok(StagedDownloadResponse { token, byte_length })
}

// Cancellation for background fetches, keyed by the caller's request id. Either side may
// arrive first: a cancel stores a permit that the fetch consumes when it registers.
type BackgroundFetchCancels = Mutex<HashMap<String, std::sync::Arc<tokio::sync::Notify>>>;
fn background_fetch_cancels() -> &'static BackgroundFetchCancels {
    static CANCELS: std::sync::OnceLock<BackgroundFetchCancels> = std::sync::OnceLock::new();
    CANCELS.get_or_init(Default::default)
}
fn background_fetch_cancel(request_id: &str) -> std::sync::Arc<tokio::sync::Notify> {
    background_fetch_cancels().lock().unwrap_or_else(|e| e.into_inner())
        .entry(request_id.to_owned()).or_default().clone()
}
fn background_fetch_release(request_id: &str) {
    background_fetch_cancels().lock().unwrap_or_else(|e| e.into_inner()).remove(request_id);
}

/// Like bestdori_fetch_binary, but without the download screen and abortable: a cancel drops
/// the in-flight request (closing its connection) and the command resolves to null.
#[tauri::command]
async fn bestdori_fetch_binary_background(
    auth_state: tauri::State<'_, BestdoriAuthState>,
    url: String,
    host_scope: Option<String>,
    request_id: String,
) -> Result<tauri::ipc::Response, download::CommandError> {
    let cancel = background_fetch_cancel(&request_id);
    let outcome = async {
        let (normalized_url, client, cookie_header) =
            build_scoped_request_context(&auth_state, &url, "url", host_scope.as_deref())?;
        let mut download = std::pin::pin!(download::get_in(&client, &normalized_url, cookie_header.as_deref(), || Ok(Vec::new()), true));
        let mut cancelled = std::pin::pin!(cancel.notified());
        let bytes = std::future::poll_fn(|cx| {
            if std::future::Future::poll(cancelled.as_mut(), cx).is_ready() { return std::task::Poll::Ready(None); }
            std::future::Future::poll(download.as_mut(), cx).map(Some)
        }).await;
        Ok::<_, download::CommandError>(match bytes {
            None => resource_manager::absent_binary_response(),
            Some(bytes) => resource_manager::binary_response(bytes?),
        })
    }.await;
    background_fetch_release(&request_id);
    outcome
}

#[tauri::command]
fn bestdori_cancel_background_fetch(request_id: String) {
    background_fetch_cancel(&request_id).notify_one();
}

async fn request_bestdori_me(
    client: &reqwest::Client,
    cookie_header: &str,
) -> Result<BestdoriUserMeResponse, String> {
    let bytes = download_url_bytes(client, BESTDORI_ME_API, Some(cookie_header)).await?;
    parse_bestdori_user_me(&bytes)
}

#[tauri::command]
async fn bestdori_login(
    app: tauri::AppHandle,
    auth_state: tauri::State<'_, BestdoriAuthState>,
    username: String,
    password: String,
) -> Result<BestdoriUserMeResponse, String> {
    let username = normalize_login_value(&username, "username")?;
    let password = normalize_login_value(&password, "password")?;
    let client = build_bestdori_http_client()?;
    let login_body = serde_json::json!({
        "username": username,
        "password": password,
    })
    .to_string();

    let login_response = client
        .post(BESTDORI_LOGIN_API)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(login_body)
        .send()
        .await
        .map_err(|error| format!("request bestdori login failed: {error}"))?;

    if !login_response.status().is_success() {
        return Err(format!(
            "bestdori login http status {} for {}",
            login_response.status(),
            BESTDORI_LOGIN_API
        ));
    }

    let cookie_header = extract_cookie_header_from_response(&login_response)?;
    let login_bytes = login_response
        .bytes()
        .await
        .map_err(|error| format!("read bestdori login response failed: {error}"))?;
    if let Err(code) = parse_bestdori_login(&login_bytes)? {
        return Err(format!("bestdori login failed: code={code}"));
    }

    // Validate the candidate session before replacing the current account.
    let me_payload = request_bestdori_me(&client, &cookie_header).await?;
    if !me_payload.result {
        return Err("bestdori login failed: /api/user/me returned result=false".to_string());
    }
    replace_bestdori_auth_state(&app, auth_state.inner(), Some(cookie_header), Some(me_payload.clone()))?;
    Ok(me_payload)
}

/// The stored Bestdori login as the server sees it now. A login the server no longer accepts
/// (/api/user/me answers result false) is cleared; when the server cannot be reached the stored
/// account is returned unverified.
#[derive(Serialize)]
#[serde(tag = "status", rename_all = "kebab-case")]
enum BestdoriSession {
    SignedIn { me: BestdoriUserMeResponse },
    SignedOut,
    Expired,
    Unverified { me: Option<BestdoriUserMeResponse>, error: String },
}

#[tauri::command]
async fn bestdori_get_me(
    app: tauri::AppHandle,
    auth_state: tauri::State<'_, BestdoriAuthState>,
) -> Result<BestdoriSession, String> {
    let Some(cookie_header) = get_bestdori_cookie_header(&auth_state)? else {
        return Ok(BestdoriSession::SignedOut);
    };
    let client = build_bestdori_http_client()?;
    let me_payload = match request_bestdori_me(&client, &cookie_header).await {
        Ok(payload) => payload,
        Err(error) => return Ok(BestdoriSession::Unverified { me: get_bestdori_user_me(&auth_state)?, error }),
    };
    if !me_payload.result {
        clear_bestdori_auth_state_and_persist(&app, &auth_state)?;
        application_log::record("warn", "auth.session-expired", serde_json::json!({}));
        return Ok(BestdoriSession::Expired);
    }
    persist_bestdori_user_me_state(&app, &auth_state, &me_payload)?;
    Ok(BestdoriSession::SignedIn { me: me_payload })
}

#[tauri::command]
fn bestdori_logout(
    app: tauri::AppHandle,
    auth_state: tauri::State<'_, BestdoriAuthState>,
) -> Result<(), String> {
    clear_bestdori_auth_state_and_persist(&app, &auth_state)
}

#[tauri::command]
async fn save_editor_chart_cache(app: tauri::AppHandle, chart_json: String) -> Result<(), String> {
    resource_manager::blocking(move || {
        save_editor_chart_cache_blocking(app, chart_json)
    }).await
}

fn save_editor_chart_cache_blocking(app: tauri::AppHandle, chart_json: String) -> Result<(), String> {
    let document = serde_json::from_str::<serde_json::Value>(&chart_json)
        .map_err(|error| format!("chart json invalid: {error}"))?;
    // A project publishes chart and media references in this single atomic document.
    if document.get("format").and_then(|v| v.as_str()) != Some("GarupaEditor.ChartProject") {
        return Err("chart cache accepts only a chart project document".to_string());
    }
    let root = resolve_session_cache_root(&app)?;
    // The first autosave after a start republishes the restored project unchanged. Rewriting it would
    // replace the backup, the previous revision, with a second copy of the current one.
    if fs::read_to_string(root.join(CHART_CACHE_FILE_NAME)).is_ok_and(|current| current == chart_json) {
        return Ok(());
    }
    write_text_with_backup(
        &root.join(CHART_CACHE_FILE_NAME),
        &root.join(CHART_CACHE_BACKUP_FILE_NAME),
        &root.join(CHART_CACHE_TEMP_FILE_NAME),
        &chart_json,
    )
}

/// Moves the auto-saved chart (and the older session files it may come from) out of the session cache into
/// `session-backups/<time>/`, so that a cache which cannot be restored no longer blocks the start: the next start
/// finds nothing to restore and begins a new project. The project's media is kept with it (`project-media/` and
/// `blobs/`, see `resource_manager::backup_workspace_media`). The settings cache stays. Returns the backup directory.
#[tauri::command]
async fn backup_editor_chart_cache(app: tauri::AppHandle) -> Result<String, String> {
    resource_manager::blocking(move || backup_editor_chart_cache_blocking(app)).await
}

fn backup_editor_chart_cache_blocking(app: tauri::AppHandle) -> Result<String, String> {
    let root = resolve_session_cache_root(&app)?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|error| format!("read system time failed: {error}"))?
        .as_millis();
    let backup = resolve_app_storage_root(&app)?.join("session-backups").join(stamp.to_string());
    fs::create_dir_all(&backup).map_err(|error| format!("create session backup dir failed: {error}"))?;
    // The chart's media goes first: once the chart has moved, a new project begins and its media would be collected.
    // If it cannot be kept, nothing moves and the start reports that the backup failed.
    if let Err(error) = resource_manager::backup_workspace_media(&app, &backup) {
        let _ = fs::remove_dir_all(&backup);
        return Err(error);
    }
    for name in [
        CHART_CACHE_FILE_NAME,
        CHART_CACHE_BACKUP_FILE_NAME,
        CHART_CACHE_TEMP_FILE_NAME,
        SESSION_FILE_NAME,
        SESSION_BACKUP_FILE_NAME,
        SESSION_RESOURCES_DIR_NAME,
        CHART_RESOURCES_DIR_NAME,
    ] {
        let source = root.join(name);
        if !source.exists() {
            continue;
        }
        fs::rename(&source, backup.join(name))
            .map_err(|error| format!("move {name} into session backup failed: {error}"))?;
    }
    application_log::record("warn", "session.cache-backed-up", serde_json::json!({ "backup": backup.to_string_lossy() }));
    Ok(backup.to_string_lossy().to_string())
}

#[tauri::command]
async fn load_editor_chart_cache(app: tauri::AppHandle) -> Result<Option<LoadedEditorChartCache>, String> {
    resource_manager::blocking(move || {
        load_editor_chart_cache_blocking(app)
    }).await
}

fn load_editor_chart_cache_blocking(app: tauri::AppHandle) -> Result<Option<LoadedEditorChartCache>, String> {
    let root = resolve_session_cache_root(&app)?;
    let chart_path = root.join(CHART_CACHE_FILE_NAME);
    let chart_backup_path = root.join(CHART_CACHE_BACKUP_FILE_NAME);

    let chart_json = match load_json_text_with_backup(&chart_path, &chart_backup_path)? {
        Some(text) => text,
        None => {
            let legacy_primary_path = root.join(SESSION_FILE_NAME);
            let legacy_backup_path = root.join(SESSION_BACKUP_FILE_NAME);
            let Some(legacy_json) = load_json_text_with_backup(&legacy_primary_path, &legacy_backup_path)? else {
                return Ok(None);
            };
            let legacy_resources_root = resolve_session_resources_root(&root)?;
            let legacy_meta_path = legacy_resources_root.join(SESSION_RESOURCES_META_NAME);
            let legacy_meta = read_session_resources_meta(&legacy_meta_path)?;

            let legacy_cover_path = legacy_resources_root.join(SESSION_COVER_FILE_NAME);
            let cover_data_url = read_file_as_data_url_if_exists(
                &legacy_cover_path,
                legacy_meta.cover_mime_type.as_deref(),
                "image/png",
                "read legacy cover cache failed",
            )?;

            let legacy_audio_path = legacy_resources_root.join(SESSION_AUDIO_FILE_NAME);
            let audio_base64 =
                read_file_as_base64_if_exists(&legacy_audio_path, "read legacy audio cache failed")?;

            return Ok(Some(LoadedEditorChartCache {
                chart_json: legacy_json,
                resource_refs: None,
                resource_refs_schema_version: Some(2),
                cover_data_url,
                audio_base64,
                audio_mime_type: legacy_meta.audio_mime_type,
                audio_file_name: legacy_meta.audio_file_name,
                mv_data_url: None,
                mv_file_name: None,
            }));
        }
    };

    if serde_json::from_str::<serde_json::Value>(&chart_json).ok()
        .and_then(|v| v.get("format").and_then(|f| f.as_str()).map(str::to_owned))
        .as_deref() == Some("GarupaEditor.ChartProject") {
        return Ok(Some(LoadedEditorChartCache {
            chart_json, resource_refs: None, resource_refs_schema_version: None,
            cover_data_url: None, audio_base64: None, audio_mime_type: None,
            audio_file_name: None, mv_data_url: None, mv_file_name: None,
        }));
    }

    let resources_root = resolve_chart_resources_root(&root)?;
    let refs_path = resources_root.join(CHART_RESOURCE_REFS_META_NAME);
    let (resource_refs, resource_refs_schema_version) = match load_json_text_with_backup(
        &refs_path,
        &resources_root.join(CHART_RESOURCE_REFS_BACKUP_NAME),
    )? {
        Some(text) => (Some(serde_json::from_str(&text)
            .map_err(|error| format!("parse chart resource refs failed: {error}"))?), Some(5)),
        None => {
            let legacy_v4 = load_json_text_with_backup(
                &resources_root.join(LEGACY_V4_CHART_RESOURCE_REFS_META_NAME),
                &resources_root.join(LEGACY_V4_CHART_RESOURCE_REFS_BACKUP_NAME),
            )?;
            match legacy_v4 {
                Some(text) => (Some(serde_json::from_str(&text)
                    .map_err(|error| format!("parse v4 chart resource refs failed: {error}"))?), Some(4)),
                None => (migrate_chart_resource_refs_v3(&resources_root)?, Some(3)),
            }
        }
    };
    let meta_path = resources_root.join(CHART_RESOURCES_META_NAME);
    let meta = read_chart_resources_meta(&meta_path)?;

    let cover_path = resources_root.join(CHART_COVER_FILE_NAME);
    let cover_data_url = read_file_as_data_url_if_exists(
        &cover_path,
        meta.cover_mime_type.as_deref(),
        "image/png",
        "read chart cover cache failed",
    )?;

    let audio_path = resources_root.join(CHART_AUDIO_FILE_NAME);
    let audio_base64 = read_file_as_base64_if_exists(&audio_path, "read chart audio cache failed")?;

    let mv_path = resources_root.join(CHART_MV_FILE_NAME);
    let mv_data_url = read_file_as_data_url_if_exists(
        &mv_path,
        meta.mv_mime_type.as_deref(),
        "video/mp4",
        "read chart mv cache failed",
    )?;

    Ok(Some(LoadedEditorChartCache {
        chart_json,
        resource_refs,
        resource_refs_schema_version,
        cover_data_url,
        audio_base64,
        audio_mime_type: meta.audio_mime_type,
        audio_file_name: meta.audio_file_name,
        mv_data_url,
        mv_file_name: meta.mv_file_name,
    }))
}

fn migrate_chart_resource_refs_v3(resources_root: &Path) -> Result<Option<serde_json::Value>, String> {
    let legacy_path = resources_root.join(LEGACY_CHART_RESOURCE_REFS_META_NAME);
    let Some(text) = load_json_text_with_backup(
        &legacy_path,
        &resources_root.join(LEGACY_CHART_RESOURCE_REFS_BACKUP_NAME),
    )? else {
        return Ok(None);
    };
    let value: serde_json::Value = serde_json::from_str(&text)
        .map_err(|error| format!("parse legacy chart resource refs failed: {error}"))?;
    let object = value.as_object().ok_or_else(|| "legacy chart resource refs root must be an object".to_string())?;
    let mut migrated = serde_json::Map::new();
    let mut skipped = Vec::new();
    for (slot, raw) in object {
        if raw.is_null() {
            migrated.insert(slot.clone(), serde_json::Value::Null);
            continue;
        }
        let id = raw.get("id").and_then(serde_json::Value::as_str);
        let mapped = id.and_then(migrate_resource_id_v3);
        match mapped {
            Some(id) => {
                migrated.insert(slot.clone(), serde_json::json!({ "id": id }));
            }
            None => {
                skipped.push(format!("{slot}:{}", id.unwrap_or("invalid")));
                migrated.insert(slot.clone(), serde_json::Value::Null);
            }
        }
    }
    let migrated_value = serde_json::Value::Object(migrated);
    let report = serde_json::to_string(&serde_json::json!({
        "fromSchema": 3,
        "targetSchema": 5,
        "status": "pending-workspace-adoption",
        "skipped": skipped,
    })).map_err(|error| format!("serialize chart resource migration report failed: {error}"))?;
    fs::write(resources_root.join(CHART_RESOURCE_REFS_MIGRATION_REPORT), report)
        .map_err(|error| format!("write chart resource migration report failed: {error}"))?;
    Ok(Some(migrated_value))
}

fn migrate_resource_id_v3(value: &str) -> Option<String> {
    if value.starts_with("builtin/") || value.starts_with("user/") {
        return Some(value.to_string());
    }
    let parts: Vec<&str> = value.split('/').collect();
    if parts.len() < 4 || parts[0] != "bestdori" {
        return None;
    }
    let server = parts[1];
    if !matches!(server, "jp" | "en" | "tw" | "cn" | "kr") {
        return None;
    }
    if matches!(parts[2], "ingameskin" | "sound" | "musicjacket" | "movie") {
        return Some(value.to_string());
    }
    let family = parts[2];
    let native = parts[3..].join("/");
    let logical = match family {
        "noteskin" | "fieldskin" | "bgskin" | "judgeskin" | "tapeffect" | "stageskin" => format!("ingameskin/{family}/{native}"),
        "tapseskin" => format!("sound/tapseskin/{native}"),
        "sound-common" => "sound/common".to_string(),
        value if value.starts_with("media-") => {
            let decoded = percent_decode(&native)?;
            logical_path_from_bestdori_url(&decoded, server)?
        }
        _ => return None,
    };
    Some(format!("bestdori/{server}/{logical}"))
}

fn logical_path_from_bestdori_url(value: &str, expected_server: &str) -> Option<String> {
    let url_start = value.find("https://")?;
    let url = &value[url_start..];
    if !url.starts_with("https://bestdori.com/") && !url.starts_with("https://www.bestdori.com/") {
        return None;
    }
    let marker = format!("/assets/{expected_server}/");
    let start = url.find(&marker)? + marker.len();
    let path = url[start..].split(['?', '#']).next()?;
    let mut parts: Vec<String> = path.split('/').map(str::to_string).collect();
    if parts.len() < 2 || parts.iter().any(|part| part.is_empty() || part == "." || part == "..") {
        return None;
    }
    let package_index = parts.len() - 2;
    // Same rule as the record migration (logical_path_from_bestdori_asset_url): a package without the
    // suffix keeps its name, so a migrated reference still names the record migrated from the same media.
    if let Some(package) = parts[package_index].strip_suffix("_rip") {
        parts[package_index] = package.to_string();
    }
    Some(parts.join("/"))
}

fn percent_decode(value: &str) -> Option<String> {
    let bytes = value.as_bytes();
    let mut output = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            if index + 2 >= bytes.len() { return None; }
            let high = (bytes[index + 1] as char).to_digit(16)?;
            let low = (bytes[index + 2] as char).to_digit(16)?;
            output.push(((high << 4) | low) as u8);
            index += 3;
        } else {
            output.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(output).ok()
}

#[tauri::command]
fn save_editor_settings_cache(app: tauri::AppHandle, settings_json: String) -> Result<(), String> {
    serde_json::from_str::<serde_json::Value>(&settings_json)
        .map_err(|error| format!("settings json invalid: {error}"))?;

    let root = resolve_session_cache_root(&app)?;
    let settings_path = root.join(SETTINGS_CACHE_FILE_NAME);
    let settings_backup_path = root.join(SETTINGS_CACHE_BACKUP_FILE_NAME);
    let settings_temp_path = root.join(SETTINGS_CACHE_TEMP_FILE_NAME);
    write_text_with_backup(
        &settings_path,
        &settings_backup_path,
        &settings_temp_path,
        &settings_json,
    )?;
    Ok(())
}

#[tauri::command]
fn load_editor_settings_cache(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let root = resolve_session_cache_root(&app)?;
    let settings_path = root.join(SETTINGS_CACHE_FILE_NAME);
    let settings_backup_path = root.join(SETTINGS_CACHE_BACKUP_FILE_NAME);
    load_json_text_with_backup(&settings_path, &settings_backup_path)
}

/// 导出工程文件: writes the project archive from `manifest_json` and the media the resource store holds, so no
/// media passes through the webview. On desktop the user picks the file, and the saved path (or null when
/// cancelled) is returned; on mobile the archive goes to the share cache and its path is returned for the system
/// "save as".
#[tauri::command]
async fn export_chart_project(
    app: tauri::AppHandle,
    file_name: String,
    manifest_json: String,
    media: Vec<resource_manager::ProjectArchiveMedia>,
) -> Result<Option<String>, String> {
    let file_name = ensure_extension(PathBuf::from(sanitize_share_file_name(&file_name, "chart")), "gcp")
        .to_string_lossy().to_string();
    resource_manager::blocking(move || {
        #[cfg(not(mobile))]
        let path = {
            let Some(path) = rfd::FileDialog::new().add_filter("GarupaEditor 工程文件", &["gcp"])
                .set_file_name(&file_name).save_file() else { return Ok(None); };
            ensure_extension(path, "gcp")
        };
        #[cfg(mobile)]
        let path = resolve_share_cache_root(&app)?.join(&file_name);
        ensure_parent_directory(&path)?;
        // Written beside the target and renamed over it: a failed export leaves an existing file as it was.
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e| e.to_string())?.as_nanos();
        let temp = path.with_extension(format!("gcp.{stamp}.tmp"));
        let result = resource_manager::write_project_archive(&app, &temp, &manifest_json, &media)
            .and_then(|()| fs::rename(&temp, &path).map_err(|error| format!("publish project archive failed: {error}")));
        if result.is_err() { let _ = fs::remove_file(&temp); }
        result?;
        Ok(Some(path.to_string_lossy().to_string()))
    }).await
}


#[tauri::command]
async fn export_custom_card(
    app: tauri::AppHandle,
    card_id: String,
    file_name: String,
    manifest_json: String,
) -> Result<Option<String>, String> {
    let file_name = ensure_extension(PathBuf::from(sanitize_share_file_name(&file_name, "card")), "gccard")
        .to_string_lossy().to_string();
    resource_manager::blocking(move || {
        #[cfg(not(mobile))]
        let path = {
            let Some(path) = rfd::FileDialog::new().add_filter("GarupaEditor 卡牌文件", &["gccard"])
                .set_file_name(&file_name).save_file() else { return Ok(None); };
            ensure_extension(path, "gccard")
        };
        #[cfg(mobile)]
        let path = resolve_share_cache_root(&app)?.join(&file_name);
        ensure_parent_directory(&path)?;
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e| e.to_string())?.as_nanos();
        let temp = path.with_extension(format!("gccard.{stamp}.tmp"));
        let result = resource_manager::write_custom_card_archive_for_app(&app, &card_id, &temp, &manifest_json)
            .and_then(|()| fs::rename(&temp, &path).map_err(|error| format!("publish custom card archive failed: {error}")));
        if result.is_err() { let _ = fs::remove_file(&temp); }
        result?;
        Ok(Some(path.to_string_lossy().to_string()))
    }).await
}

#[tauri::command]
#[cfg(not(mobile))]
fn save_chart_json_via_dialog(
    default_file_name: String,
    json_text: String,
) -> Result<Option<String>, String> {
    let suggested = if default_file_name.trim().is_empty() {
        "chart.json".to_string()
    } else {
        default_file_name
    };

    let selected_path = rfd::FileDialog::new()
        .add_filter("JSON", &["json"])
        .set_file_name(&suggested)
        .save_file();

    let Some(path) = selected_path else {
        return Ok(None);
    };

    let final_path = ensure_json_extension(path);
    ensure_parent_directory(&final_path)?;
    fs::write(&final_path, json_text)
        .map_err(|error| format!("save chart json failed: {error}"))?;

    Ok(Some(final_path.to_string_lossy().to_string()))
}

#[tauri::command]
#[cfg(mobile)]
fn save_chart_json_via_dialog(
    _default_file_name: String,
    _json_text: String,
) -> Result<Option<String>, String> {
    Err("desktop file dialog is not available on mobile".to_string())
}

#[tauri::command]
#[cfg(not(mobile))]
fn save_chart_png_via_dialog(
    default_file_name: String,
    png_base64: String,
) -> Result<Option<String>, String> {
    let suggested = if default_file_name.trim().is_empty() {
        "chart.png".to_string()
    } else {
        default_file_name
    };

    let selected_path = rfd::FileDialog::new()
        .add_filter("PNG", &["png"])
        .set_file_name(&suggested)
        .save_file();

    let Some(path) = selected_path else {
        return Ok(None);
    };

    let png_bytes = decode_base64(&png_base64)?;
    if png_bytes.is_empty() {
        return Err("png data is empty".to_string());
    }

    let final_path = ensure_png_extension(path);
    ensure_parent_directory(&final_path)?;
    fs::write(&final_path, png_bytes).map_err(|error| format!("save chart png failed: {error}"))?;
    Ok(Some(final_path.to_string_lossy().to_string()))
}

#[tauri::command]
#[cfg(mobile)]
fn save_chart_png_via_dialog(
    _default_file_name: String,
    _png_base64: String,
) -> Result<Option<String>, String> {
    Err("desktop file dialog is not available on mobile".to_string())
}

#[tauri::command]
fn share_file(app: tauri::AppHandle, params: ShareFileParams) -> Result<PreparedShareFile, String> {
    let file_name = sanitize_share_file_name(&params.file_name, "shared-file.bin");
    let mime_type = normalize_mime_type(Some(params.mime_type))
        .unwrap_or_else(|| "application/octet-stream".to_string());
    let root = resolve_share_cache_root(&app)?;
    let path = root.join(&file_name);
    ensure_parent_directory(&path)?;
    if let (None, Some(token)) = (&params.base64_data, &params.upload_token) {
        move_uploaded_file(&app, token, &path)?;
        if fs::metadata(&path).map(|metadata| metadata.len()).unwrap_or(0) == 0 {
            let _ = fs::remove_file(&path);
            return Err("shared file data is empty".to_string());
        }
    } else {
        let bytes = sent_bytes(&app, params.base64_data.as_deref(), params.upload_token.as_deref())?;
        if bytes.is_empty() {
            return Err("shared file data is empty".to_string());
        }
        fs::write(&path, bytes).map_err(|error| format!("write shared file failed: {error}"))?;
    }
    Ok(PreparedShareFile {
        path: path.to_string_lossy().to_string(),
        file_name,
        mime_type,
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut context = tauri::generate_context!();
    // A downloaded front end, when there is one for this build, is served in place of the embedded one.
    frontend_update::install(&mut context);
    tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        .manage(BestdoriAuthState::default())
        .manage(ApplicationResourceState::default())
        .register_asynchronous_uri_scheme_protocol(resource_manager::SNAPSHOT_FILE_SCHEME, resource_manager::snapshot_file_protocol)
        .setup(|app| {
            let app_handle = app.handle().clone();
            if let Err(error) = app_handle.plugin(application_log::plugin()) {
                eprintln!("initialize application log failed: {error}");
            }
            // Updates installed from the app (检查更新), desktop only: Android has no updater.
            #[cfg(desktop)]
            {
                app_handle.plugin(tauri_plugin_updater::Builder::new().build())?;
                app_handle.plugin(tauri_plugin_process::init())?;
            }
            application_log::initialize(&app_handle);
            download::initialize(app_handle.clone());
            if let Ok(directory) = resolve_app_storage_root(&app_handle) { system_proxy::initialize(&directory); }
            let state = app_handle.state::<BestdoriAuthState>();
            if let Err(error) = restore_bestdori_auth_state(&app_handle, state.inner()) {
                application_log::record("warn", "auth.restore.failed", serde_json::json!({"error": error}));
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            video_encoder_hardware::video_encoder_hardware,
            video_export::video_export_open,
            video_export::video_export_write_bytes,
            video_export::video_export_write_upload,
            video_export::video_export_finish,
            video_export::video_export_abort,
            application_log::application_log_batch,
            download::download_snapshot,
            official_music::official_music_request,
            official_music::official_store_version,
            bestdori_login,
            bestdori_get_me,
            bestdori_logout,
            bestdori_fetch_json,
            bestdori_fetch_json_conditional,
            bestdori_post_json,
            bestdori_post_multipart_file,
            notgarupa_upload::notgarupa_upload_level,
            bestdori_fetch_binary,
            bestdori_fetch_binary_background,
            bestdori_fetch_to_resource_stage,
            bestdori_cancel_background_fetch,
            save_editor_chart_cache,
            load_editor_chart_cache,
            backup_editor_chart_cache,
            save_editor_settings_cache,
            load_editor_settings_cache,
            save_chart_json_via_dialog,
            export_chart_project,
            export_custom_card,
            save_chart_png_via_dialog,
            share_file,
            discard_uploaded_files,
            resource_initialize,
            resource_read_skin_thumbnail,
            resource_write_skin_thumbnail,
            resource_write_skin_thumbnail_bytes,
            resource_list_records,
            resource_read_record,
            resource_load_catalog_snapshot,
            resource_commit_catalog_snapshot,
            resource_install_builtin_package,
            resource_install_builtin_assets,
            resource_import_staged_workspace_media,
            resource_install_network_package,
            resource_install_user_image,
            resource_install_user_image_bytes,
            resource_begin_custom_card_install,
            resource_append_custom_card_blob_bytes,
            resource_append_custom_card_blob_chunk,
            resource_commit_custom_card_install,
            resource_abort_custom_card_install,
            resource_read_custom_card_manifests,
            resource_discard_staged_downloads,
            resource_begin_workspace_media_import,
            resource_append_workspace_media_bytes,
            resource_append_workspace_media_chunk,
            resource_commit_workspace_media_import,
            resource_reconcile_workspace_media,
            resource_finalize_legacy_media_migration,
            resource_abort_workspace_media_import,
            resource_adopt_workspace_media_upload,
            resource_create_snapshot,
            resource_open_snapshot,
            resource_read_snapshot_file,
            resource_inspect_snapshot_movie,
            resource_release_snapshot,
            resource_verify,
            resource_remove,
            resource_collect_garbage,
            frontend_update::frontend_update_status,
            frontend_update::frontend_update_check,
            frontend_update::frontend_update_download,
            frontend_update::frontend_update_confirm
        ])
        .build(context)
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                let state = app_handle.state::<ApplicationResourceState>();
                if let Err(error) = resource_shutdown(app_handle, state.inner()) {
                    application_log::record("error", "resources.shutdown.failed", serde_json::json!({"error": error}));
                }
                application_log::shutdown();
            }
        });
}
