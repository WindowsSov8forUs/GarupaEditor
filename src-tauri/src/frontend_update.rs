//! Front-end updates without reinstalling (热更新). A release build knows its back end by a fingerprint (the git tree
//! of `src-tauri` it was built from, GARUPA_BACKEND_FINGERPRINT). A published version whose fingerprint is the same
//! changed only the front end: its files are downloaded into the app data (`frontend/blobs`, by SHA-256) and served
//! in place of the embedded ones, from the same origin, so the web storage stays. A version with another back end
//! needs the whole application (the updater, or the release page).
//!
//! The front-end manifest (`frontend-<channel>.json`, an asset of the release `updater`) is signed with the updater's
//! key and checked against its public key (tauri.conf.json); each file is checked against its hash in the manifest.
//! A front end switched to is `trying` until it reaches the title (frontend_update_confirm): a launch that finds it
//! still trying drops it and serves the embedded one.

use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::Duration;

use base64::Engine;
use sha2::{Digest, Sha256};
use tauri::utils::assets::{AssetKey, AssetsIter, CspHash};
use tauri::{Manager, Runtime};

use crate::download::{ActiveTransfer, CommandError};

/// This build's back end; absent in a local build, which neither checks nor serves front-end updates.
const BACKEND: Option<&str> = option_env!("GARUPA_BACKEND_FINGERPRINT");
const BASE: &str = "https://github.com/WindowsSov8forUs/GarupaEditor/releases/download/updater";
/// The embedded front end's own file list (scripts/release.mjs frontend-files): what an update need not download.
const EMBEDDED_LIST: &str = "/garupa-files.json";

#[derive(Clone, serde::Deserialize, serde::Serialize)]
struct FileEntry { sha256: String, size: u64 }

#[derive(Clone, serde::Deserialize, serde::Serialize)]
struct Manifest { version: String, backend: String, #[serde(default)] notes: String, files: BTreeMap<String, FileEntry> }

#[derive(Clone, Copy, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
enum Status { Trying, Confirmed }

#[derive(serde::Deserialize, serde::Serialize)]
struct State { manifest: Manifest, status: Status }

/// The front end served instead of the embedded one: each path's file by its hash (a file the embedded front end
/// has with the same hash is not stored, and served from it).
struct Active { blobs: PathBuf, files: HashMap<String, String> }

static ACTIVE: RwLock<Option<Active>> = RwLock::new(None);
static ROOT: OnceLock<PathBuf> = OnceLock::new();
static EMBEDDED: OnceLock<HashMap<String, String>> = OnceLock::new();
/// The manifest the last check verified, which frontend_update_download installs.
static CHECKED: Mutex<Option<Manifest>> = Mutex::new(None);
/// Why the stored front end was not used at this launch, for the front end to log.
static DROPPED: OnceLock<String> = OnceLock::new();

/// Puts the front-end overlay in front of the context's embedded assets.
pub fn install<R: Runtime>(context: &mut tauri::Context<R>) {
    let embedded = context.set_assets(Box::new(NoAssets));
    context.set_assets(Box::new(OverlayAssets { inner: embedded }));
}

struct NoAssets;
impl<R: Runtime> tauri::Assets<R> for NoAssets {
    fn get(&self, _key: &AssetKey) -> Option<Cow<'_, [u8]>> { None }
    fn iter(&self) -> Box<AssetsIter<'_>> { Box::new(std::iter::empty()) }
    fn csp_hashes(&self, _html_path: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> { Box::new(std::iter::empty()) }
}

struct OverlayAssets<R: Runtime> { inner: Box<dyn tauri::Assets<R>> }

impl<R: Runtime> tauri::Assets<R> for OverlayAssets<R> {
    fn setup(&self, app: &tauri::App<R>) {
        self.inner.setup(app);
        if let Some(list) = self.inner.get(&AssetKey::from(EMBEDDED_LIST)) {
            if let Ok(files) = serde_json::from_slice::<BTreeMap<String, FileEntry>>(&list) {
                let _ = EMBEDDED.set(files.into_iter().map(|(path, entry)| (path, entry.sha256)).collect());
            }
        }
        let Some(backend) = BACKEND else { return };
        let Ok(data) = app.path().app_data_dir() else { return };
        let root = data.join("frontend");
        let _ = ROOT.set(root.clone());
        if let Err(reason) = activate_stored(&root, backend) {
            let _ = fs::remove_file(root.join("state.json"));
            let _ = DROPPED.set(reason);
        }
    }

    fn get(&self, key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        let path = key.as_ref();
        if path != EMBEDDED_LIST {
            if let Some(active) = ACTIVE.read().unwrap_or_else(|e| e.into_inner()).as_ref() {
                // Not stored: the embedded file has the same content (checked when it was installed). A path the
                // update lacks (a page the web view kept from before) gets the embedded file rather than nothing.
                if let Some(sha) = active.files.get(path) {
                    if let Ok(bytes) = fs::read(active.blobs.join(sha)) { return Some(Cow::Owned(bytes)); }
                }
            }
        }
        self.inner.get(key)
    }

    fn iter(&self) -> Box<AssetsIter<'_>> { self.inner.iter() }

    fn csp_hashes(&self, html_path: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> { self.inner.csp_hashes(html_path) }
}

fn newer(a: &str, b: &str) -> bool {
    match (semver::Version::parse(a), semver::Version::parse(b)) { (Ok(a), Ok(b)) => a > b, _ => false }
}

/// Serves the stored front end when it suits this build: the same back end, newer than the embedded front end, and
/// not left unconfirmed by the last launch. Err: why it was dropped.
fn activate_stored(root: &Path, backend: &str) -> Result<(), String> {
    let text = match fs::read_to_string(root.join("state.json")) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("read state failed: {error}")),
    };
    let state: State = serde_json::from_str(&text).map_err(|error| format!("state unreadable: {error}"))?;
    let version = &state.manifest.version;
    if state.manifest.backend != backend { return Err(format!("{version} was made for another back end")); }
    if !newer(version, env!("CARGO_PKG_VERSION")) { return Err(format!("{version} is not newer than the installed front end")); }
    if state.status == Status::Trying {
        // Not offered again: the embedded front end would install it at the title and fail the same way.
        let _ = fs::write(root.join("rejected.txt"), version);
        return Err(format!("{version} did not reach the title at the last launch"));
    }
    set_active(root, &state.manifest);
    Ok(())
}

fn set_active(root: &Path, manifest: &Manifest) {
    let files = manifest.files.iter().map(|(path, entry)| (path.clone(), entry.sha256.clone())).collect();
    *ACTIVE.write().unwrap_or_else(|e| e.into_inner()) = Some(Active { blobs: root.join("blobs"), files });
}

fn write_state(root: &Path, state: &State) -> Result<(), String> {
    let temporary = root.join("state.json.tmp");
    let text = serde_json::to_vec(state).map_err(|error| format!("encode state failed: {error}"))?;
    fs::write(&temporary, text).map_err(|error| format!("write state failed: {error}"))?;
    fs::rename(&temporary, root.join("state.json")).map_err(|error| format!("replace state failed: {error}"))
}

/// The updater's public key (tauri.conf.json plugins.updater.pubkey) checks the manifest's minisign signature.
fn verify<R: Runtime>(app: &tauri::AppHandle<R>, data: &[u8], signature: &str) -> Result<(), String> {
    let decode = |text: &str| base64::engine::general_purpose::STANDARD.decode(text.trim()).ok()
        .and_then(|bytes| String::from_utf8(bytes).ok());
    let key = app.config().plugins.0.get("updater").and_then(|value| value.get("pubkey")).and_then(|value| value.as_str())
        .and_then(decode).ok_or("updater public key missing")?;
    let key = minisign_verify::PublicKey::decode(&key).map_err(|error| format!("public key invalid: {error}"))?;
    let signature = decode(signature).ok_or("signature is not base64 text")?;
    let signature = minisign_verify::Signature::decode(&signature).map_err(|error| format!("signature invalid: {error}"))?;
    key.verify(data, &signature, true).map_err(|error| format!("signature does not match: {error}"))
}

fn client() -> Result<reqwest::Client, CommandError> {
    crate::system_proxy::apply(reqwest::Client::builder())
        .connect_timeout(Duration::from_secs(10)).read_timeout(Duration::from_secs(30))
        .build().map_err(|error| CommandError::from(error.to_string()))
}

/// The files of `manifest` neither stored nor embedded with the same content, once per hash.
fn missing(root: &Path, manifest: &Manifest) -> Vec<FileEntry> {
    let embedded = EMBEDDED.get();
    let mut seen = HashSet::new();
    manifest.files.iter()
        .filter(|(path, entry)| embedded.and_then(|files| files.get(path.as_str())) != Some(&entry.sha256))
        .filter(|(_, entry)| fs::metadata(root.join("blobs").join(&entry.sha256)).map(|meta| meta.len() != entry.size).unwrap_or(true))
        .filter(|(_, entry)| seen.insert(entry.sha256.clone()))
        .map(|(_, entry)| entry.clone())
        .collect()
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Available {
    version: String,
    notes: String,
    /// Only the front end changed: it updates in place. Otherwise the application has to be updated.
    backend_matches: bool,
    /// What updating the front end downloads.
    download_bytes: u64,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus { enabled: bool, dropped: Option<String> }

/// Whether this build updates its front end, and why a stored front end was not used at this launch.
#[tauri::command]
pub fn frontend_update_status() -> UpdateStatus { UpdateStatus { enabled: BACKEND.is_some(), dropped: DROPPED.get().cloned() } }

/// An asset of the release `updater`; None when it is not there.
async fn fetch(client: &reqwest::Client, name: &str) -> Result<Option<Vec<u8>>, CommandError> {
    let response = client.get(format!("{BASE}/{name}")).send().await.map_err(CommandError::request)?;
    if response.status() == reqwest::StatusCode::NOT_FOUND { return Ok(None); }
    if !response.status().is_success() { return Err(CommandError::http_status(format!("{name}: HTTP {}", response.status()))); }
    response.bytes().await.map(|bytes| Some(bytes.to_vec())).map_err(CommandError::request)
}

/// The newest published front end of this build's channel (betas for a beta build), verified; None in a local build
/// or when none is published. The caller compares its version with its own.
#[tauri::command]
pub async fn frontend_update_check(app: tauri::AppHandle) -> Result<Option<Available>, CommandError> {
    let (Some(backend), Some(root)) = (BACKEND, ROOT.get()) else { return Ok(None) };
    let channel = if app.package_info().version.pre.is_empty() { "stable" } else { "beta" };
    let client = client()?;
    let Some(manifest) = fetch(&client, &format!("frontend-{channel}.json")).await? else { return Ok(None) };
    let Some(signature) = fetch(&client, &format!("frontend-{channel}.json.sig")).await? else { return Ok(None) };
    verify(&app, &manifest, &String::from_utf8_lossy(&signature))?;
    let manifest: Manifest = serde_json::from_slice(&manifest).map_err(|error| format!("manifest unreadable: {error}"))?;
    if fs::read_to_string(root.join("rejected.txt")).is_ok_and(|rejected| rejected.trim() == manifest.version) { return Ok(None); }
    let backend_matches = manifest.backend == backend;
    let download_bytes = if backend_matches { missing(root, &manifest).iter().map(|entry| entry.size).sum() } else { 0 };
    let available = Available { version: manifest.version.clone(), notes: manifest.notes.clone(), backend_matches, download_bytes };
    *CHECKED.lock().unwrap_or_else(|e| e.into_inner()) = Some(manifest);
    Ok(Some(available))
}

/// Counts what a download writes into the update's one transfer (the download screen's progress).
struct Counting { file: fs::File, written: Arc<AtomicU64>, transfer: Arc<Mutex<ActiveTransfer>>, before: u64, total: u64 }
impl Write for Counting {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let count = self.file.write(buf)?;
        let written = self.written.fetch_add(count as u64, Ordering::Relaxed) + count as u64;
        self.transfer.lock().unwrap_or_else(|e| e.into_inner()).progress(self.before + written, Some(self.total));
        Ok(count)
    }
    fn flush(&mut self) -> std::io::Result<()> { self.file.flush() }
}

fn sha256_of(path: &Path) -> std::io::Result<String> {
    let mut file = fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0; 1 << 16];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 { break; }
        hasher.update(&buffer[..count]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// Downloads the files the last checked front end lacks, checks each, then serves it (trying until the title
/// confirms it). The caller reloads the page.
#[tauri::command]
pub async fn frontend_update_download() -> Result<(), CommandError> {
    let manifest = CHECKED.lock().unwrap_or_else(|e| e.into_inner()).clone().ok_or("no front-end update checked")?;
    let root = ROOT.get().ok_or("front-end updates are off in this build")?;
    if Some(manifest.backend.as_str()) != BACKEND { return Err("the front end needs another back end".into()); }
    let blobs = root.join("blobs");
    fs::create_dir_all(&blobs).map_err(|error| format!("create front-end store failed: {error}"))?;
    let missing = missing(root, &manifest);
    let total: u64 = missing.iter().map(|entry| entry.size).sum();
    let transfer = Arc::new(Mutex::new(ActiveTransfer::begin()));
    transfer.lock().unwrap_or_else(|e| e.into_inner()).progress(0, Some(total));
    let client = client()?;
    let mut done = 0;
    for entry in missing {
        let part = blobs.join(format!("{}.part", entry.sha256));
        let written = Arc::new(AtomicU64::new(0));
        let file = crate::download::get_in(&client, &format!("{BASE}/f-{}", entry.sha256), None, || {
            written.store(0, Ordering::Relaxed);
            fs::File::create(&part).map(|file| Counting { file, written: written.clone(), transfer: transfer.clone(), before: done, total })
        }, true).await?;
        let mut file = file;
        file.flush().map_err(|error| format!("write front-end file failed: {error}"))?;
        drop(file);
        let size = fs::metadata(&part).map(|meta| meta.len()).unwrap_or(0);
        let sha = sha256_of(&part).map_err(|error| format!("read front-end file failed: {error}"))?;
        if size != entry.size || sha != entry.sha256 {
            let _ = fs::remove_file(&part);
            return Err(CommandError::for_user(format!("front-end file {} does not match its manifest", entry.sha256), "更新文件校验失败，请稍后重试。"));
        }
        fs::rename(&part, blobs.join(&entry.sha256)).map_err(|error| format!("store front-end file failed: {error}"))?;
        done += entry.size;
        transfer.lock().unwrap_or_else(|e| e.into_inner()).progress(done, Some(total));
    }
    write_state(root, &State { manifest: manifest.clone(), status: Status::Trying })?;
    set_active(root, &manifest);
    crate::application_log::record("info", "frontend-update.installed", serde_json::json!({"version": manifest.version, "downloaded": total}));
    Ok(())
}

/// The front end reached the title: a trying one is kept from now on, and files no longer in it are removed.
#[tauri::command]
pub fn frontend_update_confirm() -> Result<(), CommandError> {
    let Some(root) = ROOT.get() else { return Ok(()) };
    let Ok(text) = fs::read_to_string(root.join("state.json")) else { return Ok(()) };
    let Ok(mut state) = serde_json::from_str::<State>(&text) else { return Ok(()) };
    if ACTIVE.read().unwrap_or_else(|e| e.into_inner()).is_none() { return Ok(()); }
    if state.status == Status::Trying {
        state.status = Status::Confirmed;
        write_state(root, &state)?;
    }
    let keep: HashSet<&str> = state.manifest.files.values().map(|entry| entry.sha256.as_str()).collect();
    if let Ok(entries) = fs::read_dir(root.join("blobs")) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            if !keep.contains(name.to_string_lossy().as_ref()) { let _ = fs::remove_file(entry.path()); }
        }
    }
    Ok(())
}
