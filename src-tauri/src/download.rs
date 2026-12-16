use std::collections::BTreeMap;
use std::io::Write;
use std::time::Duration;
use std::sync::{Mutex, OnceLock};
use tauri::Emitter;

#[derive(Clone, serde::Serialize)]
pub struct Transfer { received: u64, total: Option<u64>, background: bool }
#[derive(Clone, Default, serde::Serialize)]
pub struct DownloadSnapshot { revision: u64, transfers: BTreeMap<u64, Transfer> }
static ACTIVITY: Mutex<DownloadSnapshot> = Mutex::new(DownloadSnapshot { revision: 0, transfers: BTreeMap::new() });
static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
pub fn initialize(app: tauri::AppHandle) { let _ = APP.set(app); }
#[tauri::command]
pub fn download_snapshot() -> DownloadSnapshot { ACTIVITY.lock().unwrap_or_else(|e| e.into_inner()).clone() }
fn activity_change(change: impl FnOnce(&mut DownloadSnapshot)) {
    let value = { let mut state = ACTIVITY.lock().unwrap_or_else(|e| e.into_inner());
        change(&mut state); state.revision += 1; state.clone() };
    if let Some(app) = APP.get() { let _ = app.emit("application-downloads", value); }
}
pub(super) struct ActiveTransfer { id: u64, last: std::time::Instant, background: bool }
impl ActiveTransfer {
    pub(super) fn begin() -> Self { Self::start(false) }
    /// Reports progress for indicators the caller holds; never opens the download screen.
    pub(super) fn begin_background() -> Self { Self::start(true) }
    fn start(background: bool) -> Self {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let id = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        activity_change(|s| { s.transfers.insert(id, Transfer { received: 0, total: None, background }); });
        Self { id, last: std::time::Instant::now(), background }
    }
    pub(super) fn progress(&mut self, received: u64, total: Option<u64>) {
        if received != 0 && Some(received) != total && self.last.elapsed() < Duration::from_millis(50) { return; }
        self.last = std::time::Instant::now();
        let background = self.background;
        activity_change(|s| { s.transfers.insert(self.id, Transfer { received, total, background }); });
    }
}
impl Drop for ActiveTransfer { fn drop(&mut self) { activity_change(|s| { s.transfers.remove(&self.id); }); } }

const ATTEMPTS: usize = 3;

pub struct DownloadError {
    pub message: String,
    summary: String,
    /// What failed, for the page to tell an unreachable network from a bad answer (DownloadFailureKind in
    /// services/downloadError.ts): timeout, connection, request, interrupted, http-status or local.
    kind: &'static str,
    retryable: bool,
    retry_after: Option<Duration>,
}

impl DownloadError {
    fn network(error: reqwest::Error) -> Self {
        let retryable = error.is_timeout() || error.is_connect() || error.is_body() || error.is_decode() || error.is_request();
        let summary = if error.is_timeout() { "网络连接超时，请检查网络后重试。" }
            else if error.is_connect() { "无法连接服务器，请检查网络后重试。" }
            else if error.is_body() || error.is_decode() { "下载中断，请检查网络后重试。" }
            else { "网络请求失败，请检查网络后重试。" }.to_owned();
        let kind = request_error_kind(&error);
        Self { message: super::describe_request_error(error), summary, kind, retryable, retry_after: None }
    }

    pub(super) fn local(error: std::io::Error) -> Self {
        Self { message: format!("download destination failed: {error}"), summary: "无法写入本地文件，请检查存储空间和权限。".to_owned(),
            kind: "local", retryable: false, retry_after: None }
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandError {
    message: String,
    user_message: Option<String>,
    /// Present for a failed download: DownloadError's kind.
    #[serde(skip_serializing_if = "Option::is_none")]
    kind: Option<&'static str>,
}

/// What failed in a request that got no usable answer, as a DownloadError kind.
fn request_error_kind(error: &reqwest::Error) -> &'static str {
    if error.is_timeout() { "timeout" }
    else if error.is_connect() { "connection" }
    else if error.is_body() || error.is_decode() { "interrupted" }
    else { "request" }
}

impl CommandError {
    /// A single request (no retries, no summary for the user) that failed without a usable answer.
    pub(super) fn request(error: reqwest::Error) -> Self {
        let kind = request_error_kind(&error);
        Self { message: super::describe_request_error(error), user_message: None, kind: Some(kind) }
    }

    /// An answer whose HTTP status is an error.
    pub(super) fn http_status(message: String) -> Self {
        Self { message, user_message: None, kind: Some("http-status") }
    }

    /// A failure with a reason written for the user; `message` stays the diagnostic for the log.
    pub(super) fn for_user(message: String, user_message: &str) -> Self {
        Self { message, user_message: Some(user_message.to_owned()), kind: None }
    }
}

impl From<String> for CommandError {
    fn from(message: String) -> Self { Self { message, user_message: None, kind: None } }
}

impl From<&str> for CommandError {
    fn from(message: &str) -> Self { message.to_string().into() }
}

impl From<DownloadError> for CommandError {
    fn from(error: DownloadError) -> Self {
        Self { message: error.message, user_message: Some(error.summary), kind: Some(error.kind) }
    }
}

fn endpoint(url: &str) -> String {
    reqwest::Url::parse(url).map(|mut url| {
        url.set_query(None);
        url.set_fragment(None);
        let _ = url.set_username("");
        let _ = url.set_password(None);
        url.to_string()
    }).unwrap_or_else(|_| "invalid endpoint".to_owned())
}

// Each attempt gets a fresh destination, so interrupted bodies never append to
// earlier bytes. Only idempotent GET consumers call this function.
pub async fn get<W: Write>(
    client: &reqwest::Client,
    url: &str,
    cookie: Option<&str>,
    destination: impl FnMut() -> std::io::Result<W>,
) -> Result<W, DownloadError> {
    receive(client, url, cookie, destination, false, None, ATTEMPTS).await
}

/// `get`, reported as a background transfer when `background`: progress only, never the download screen.
pub async fn get_in<W: Write>(
    client: &reqwest::Client,
    url: &str,
    cookie: Option<&str>,
    destination: impl FnMut() -> std::io::Result<W>,
    background: bool,
) -> Result<W, DownloadError> {
    receive(client, url, cookie, destination, background, None, ATTEMPTS).await
}

/// A conditional GET: with the ETag of a stored copy, the server answers 304 when it still holds.
pub struct Conditional<'a> { pub if_none_match: Option<&'a str>, pub etag: Option<String>, pub not_modified: bool }
/// Reported as a background transfer when `background`: progress only, never the download screen.
pub async fn get_conditional_in<W: Write>(
    client: &reqwest::Client,
    url: &str,
    cookie: Option<&str>,
    conditional: &mut Conditional<'_>,
    destination: impl FnMut() -> std::io::Result<W>,
    background: bool,
) -> Result<W, DownloadError> {
    receive(client, url, cookie, destination, background, Some(conditional), ATTEMPTS).await
}

pub(super) async fn receive<W: Write>(
    client: &reqwest::Client,
    url: &str,
    cookie: Option<&str>,
    mut destination: impl FnMut() -> std::io::Result<W>,
    background: bool,
    mut conditional: Option<&mut Conditional<'_>>,
    attempts: usize,
) -> Result<W, DownloadError> {
    let mut activity = if background { ActiveTransfer::begin_background() } else { ActiveTransfer::begin() };
    for attempt in 1..=attempts {
        activity.progress(0, None);
        let result = async {
            let mut request = super::with_optional_cookie_header(client.get(url), cookie);
            if let Some(etag) = conditional.as_ref().and_then(|c| c.if_none_match) {
                request = request.header(reqwest::header::IF_NONE_MATCH, etag);
            }
            let mut response = request.send().await.map_err(DownloadError::network)?;
            let status = response.status();
            if let Some(conditional) = conditional.as_mut() {
                // 304 is an answer only to a request that named a stored copy.
                conditional.not_modified = status == reqwest::StatusCode::NOT_MODIFIED && conditional.if_none_match.is_some();
                conditional.etag = response.headers().get(reqwest::header::ETAG)
                    .and_then(|value| value.to_str().ok()).map(str::to_owned);
                if conditional.not_modified { return destination().map_err(DownloadError::local); }
            }
            if !status.is_success() {
                let retry_after = response.headers().get(reqwest::header::RETRY_AFTER)
                    .and_then(|value| value.to_str().ok())
                    .and_then(|value| value.parse::<u64>().ok().map(Duration::from_secs)
                        .or_else(|| httpdate::parse_http_date(value).ok()
                            .map(|time| time.duration_since(std::time::SystemTime::now()).unwrap_or_default())));
                let retryable = matches!(status.as_u16(), 408 | 429 | 500 | 502 | 503 | 504);
                // The server asked for a wait longer than this action waits (see the retry below).
                let busy = retryable && attempt < attempts && retry_after.is_some_and(|delay| delay > Duration::from_secs(30));
                let summary = if busy { format!("服务器繁忙（HTTP {}），请稍后再试。", status.as_u16()) }
                    else { format!("服务器返回异常（HTTP {}），请稍后重试。", status.as_u16()) };
                return Err(DownloadError { message: format!("http status {status} at {}", endpoint(url)),
                    summary, kind: "http-status", retryable, retry_after });
            }
            let mut output = destination().map_err(DownloadError::local)?;
            let total = response.content_length();
            let mut received = 0;
            activity.progress(0, total);
            while let Some(chunk) = response.chunk().await.map_err(DownloadError::network)? {
                output.write_all(&chunk).map_err(DownloadError::local)?;
                received += chunk.len() as u64;
                activity.progress(received, total);
            }
            output.flush().map_err(DownloadError::local)?;
            Ok(output)
        }.await;
        match result {
            Ok(output) => {
                if attempt > 1 { log::info!(target: "garupa::download", "recovered attempt={attempt}/{attempts} endpoint={}", endpoint(url)); }
                return Ok(output);
            }
            Err(mut error) => {
                let delay = error.retry_after.unwrap_or(Duration::from_secs(1 << (attempt - 1)));
                // Do not retry before Retry-After, or keep an action waiting indefinitely.
                if !error.retryable || attempt == attempts || delay > Duration::from_secs(30) {
                    error.message = format!("{}; attempts={attempt}/{attempts}", error.message);
                    log::error!(target: "garupa::download", "failed endpoint={} {}", endpoint(url), error.message);
                    return Err(error);
                }
                log::warn!(target: "garupa::download", "retry attempt={attempt}/{attempts} delay_ms={} endpoint={} reason={}", delay.as_millis(), endpoint(url), error.message);
                tokio::time::sleep(delay).await;
            }
        }
    }
    unreachable!()
}
