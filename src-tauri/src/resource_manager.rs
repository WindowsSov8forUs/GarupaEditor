use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Manager;
use unicode_normalization::UnicodeNormalization;

const STORAGE_SCHEMA: u32 = 2;
const WORKSPACE_STORAGE_SCHEMA: u32 = 1;
const RESOURCE_DIRECTORY: &str = "resources";
const INDEX_FILE: &str = "index.json";
const RAW_MEDIA_CHUNK_LIMIT: usize = 8 * 1024 * 1024;
/// Starts the reconciliation error that lists, comma-separated, the media whose stored file is unavailable.
/// The editor reads it (WORKSPACE_MEDIA_UNAVAILABLE_PREFIX in resources/contracts.ts).
const WORKSPACE_MEDIA_UNAVAILABLE_PREFIX: &str = "workspace-media-unavailable:";
const WORKSPACE_MEDIA_DIRECTORY: &str = "project-media";

#[derive(Default)]
struct ResourceRuntimeState {
    initialized: bool,
    open_snapshots: HashMap<String, usize>,
    snapshots: HashMap<String, Arc<StoredSnapshot>>,
    released_snapshots: HashSet<String>,
    pending_workspace_imports: HashMap<String, PendingWorkspaceMediaImport>,
    /// Downloads written straight into the transactions directory, by token, until a package install takes them.
    staged_downloads: HashMap<String, StagedDownload>,
    pending_custom_card_installs: HashMap<String, PendingCustomCardInstall>,
}

struct PendingCustomCardMedia {
    sha256: String,
    byte_length: u64,
    media_type: String,
    staged_path: Option<PathBuf>,
}

struct PendingCustomCardInstall {
    card_id: String,
    title: String,
    manifest_json: String,
    now_ms: Option<u64>,
    transaction_dir: PathBuf,
    media: Vec<PendingCustomCardMedia>,
}

struct StagedDownload {
    path: PathBuf,
    integrity: ObservedIntegrityDto,
}

struct PendingWorkspaceMediaImport {
    purpose: String,
    file_name: String,
    media_type: String,
    path: PathBuf,
    workspace_provenance: Option<Value>,
}

#[derive(Default)]
pub struct ApplicationResourceState {
    runtime: Mutex<ResourceRuntimeState>,
    records: Mutex<HashMap<String, StoredResourceRecord>>,
    sequence: AtomicU64,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceRefDto {
    pub id: String,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ObservedIntegrityDto {
    pub byte_length: u64,
    pub sha256: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceFileRecordDto {
    pub logical_path: String,
    pub media_type: String,
    pub integrity: ObservedIntegrityDto,
}

/// What the page is told of stored files: everything but which blob holds each.
fn file_record_dtos(files: &[StoredResourceFile]) -> Vec<ResourceFileRecordDto> {
    files.iter().map(|file| ResourceFileRecordDto {
        logical_path: file.logical_path.clone(),
        media_type: file.media_type.clone(),
        integrity: file.integrity.clone(),
    }).collect()
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredResourceRecordDto {
    pub revision: String,
    pub descriptor: Value,
    pub files: Vec<ResourceFileRecordDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomCardManifestEntryDto {
    pub descriptor: Value,
    pub manifest_json: Option<String>,
    pub read_error: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredResourceFile {
    logical_path: String,
    media_type: String,
    integrity: ObservedIntegrityDto,
    blob: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredResourceRecord {
    storage_schema: u32,
    revision: String,
    descriptor: Value,
    files: Vec<StoredResourceFile>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyStoredResourceRecordV1 {
    storage_schema: u32,
    descriptor: Value,
    files: Vec<StoredResourceFile>,
}

impl StoredResourceRecord {
    fn dto(&self) -> StoredResourceRecordDto {
        StoredResourceRecordDto {
            revision: self.revision.clone(),
            descriptor: self.descriptor.clone(),
            files: file_record_dtos(&self.files),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceInstallFileInput {
    pub logical_path: String,
    pub media_type: String,
    /// The file's bytes as base64 text, or
    #[serde(default)]
    pub base64_data: Option<String>,
    /// the token of a download already staged here (resource_stage_download).
    #[serde(default)]
    pub staged_token: Option<String>,
}

/// One file of a package being committed, with where its bytes are.
struct InstallFile {
    logical_path: String,
    media_type: String,
    content: InstallContent,
}

enum InstallContent {
    Bytes(Vec<u8>),
    /// A file in the transactions directory whose content was already observed; the commit moves it.
    Staged(StagedDownload),
    ExistingBlob(ObservedIntegrityDto),
}

/// The files of an install request, with the staged downloads they name taken out of `runtime`. A request that
/// fails here leaves the downloads it named to `discard_staged_downloads`.
fn take_install_files(
    runtime: &mut ResourceRuntimeState,
    files: Vec<ResourceInstallFileInput>,
) -> Result<Vec<InstallFile>, String> {
    files.into_iter().map(|file| {
        let content = match (file.base64_data, file.staged_token) {
            (Some(text), None) => InstallContent::Bytes(base64::engine::general_purpose::STANDARD
                .decode(text)
                .map_err(|error| format!("decode resource file failed: {error}"))?),
            (None, Some(token)) => InstallContent::Staged(runtime.staged_downloads.remove(&token)
                .ok_or_else(|| format!("staged download is unavailable: {}", file.logical_path))?),
            _ => return Err(format!("resource file needs either its bytes or a staged download: {}", file.logical_path)),
        };
        Ok(InstallFile { logical_path: file.logical_path, media_type: file.media_type, content })
    }).collect()
}

fn staged_tokens(files: &[ResourceInstallFileInput]) -> Vec<String> {
    files.iter().filter_map(|file| file.staged_token.clone()).collect()
}

/// Forgets the staged downloads under `tokens` and removes whatever is left of their files.
fn discard_staged_downloads(root: &Path, state: &ApplicationResourceState, tokens: &[String]) {
    if let Ok(mut runtime) = state.runtime.lock() {
        for token in tokens { runtime.staged_downloads.remove(token); }
    }
    for token in tokens {
        // A token is an identity this module issued; anything else names no directory of its own.
        if token.starts_with("download-") && normalize_segment(token, "staged download").as_deref() == Ok(token.as_str()) {
            let _ = fs::remove_dir_all(root.join("transactions").join(token));
        }
    }
}

/// A new place in the transactions directory for a download to be written to: its token and file path.
/// One media file of a project archive: the resource that holds it and what the project says its content is.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectArchiveMedia {
    resource_id: String,
    sha256: String,
    byte_length: u64,
}

/// Writes a project archive (.gcp) to `target`: `manifest` as project.json, then each media file as
/// media/<sha256>, copied from the resource store without passing through the webview. Every media file is
/// hashed as it is copied and must be the content the project names.
pub(crate) fn write_project_archive(
    app: &tauri::AppHandle,
    target: &Path,
    manifest: &str,
    media: &[ProjectArchiveMedia],
) -> Result<(), String> {
    let root = resource_root(app)?;
    let workspace = workspace_media_root(app)?;
    let mut sources = Vec::new();
    for item in media {
        let resource_id = normalize_resource_id(&item.resource_id)?;
        let record = read_any_record(&root, &workspace, &resource_id)?;
        let [file] = record.files.as_slice() else {
            return Err("project media must be one file".to_string());
        };
        if !file.integrity.sha256.eq_ignore_ascii_case(&item.sha256) || file.integrity.byte_length != item.byte_length {
            return Err("project media differs from the saved project".to_string());
        }
        if !item.sha256.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err("project media digest is invalid".to_string());
        }
        sources.push((format!("media/{}", item.sha256), root.join("blobs").join(&file.blob), item));
    }
    let mut output = fs::File::create(target).map_err(|error| format!("create project archive failed: {error}"))?;
    let mut archive = StoredZipWriter::new(&mut output);
    archive.entry("project.json", &mut manifest.as_bytes(), |_| Ok(()))?;
    for (name, blob, item) in &sources {
        let mut source = fs::File::open(blob).map_err(|error| format!("read project media failed: {error}"))?;
        let mut hasher = Sha256::new();
        let written = archive.entry(name, &mut source, |chunk| { hasher.update(chunk); Ok(()) })?;
        if written != item.byte_length || !format!("{:X}", hasher.finalize()).eq_ignore_ascii_case(&item.sha256) {
            return Err("project media content does not match its digest".to_string());
        }
    }
    archive.finish()?;
    output.sync_all().map_err(|error| format!("flush project archive failed: {error}"))
}

/// A ZIP of stored (uncompressed) entries, as the editor's own export writes: media is already compressed. Entries
/// carry a fixed date (2000-01-01), so the same project exports to the same bytes.
struct StoredZipWriter<'a, W: Write + std::io::Seek> {
    output: &'a mut W,
    /// (name, crc32, size, offset of the local header)
    entries: Vec<(String, u32, u32, u32)>,
}

const ZIP_DOS_DATE: u16 = ((2000 - 1980) << 9) | (1 << 5) | 1;

impl<'a, W: Write + std::io::Seek> StoredZipWriter<'a, W> {
    fn new(output: &'a mut W) -> Self { Self { output, entries: Vec::new() } }

    fn local_header(name: &str, crc: u32, size: u32) -> Vec<u8> {
        let mut header = Vec::with_capacity(30 + name.len());
        header.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        header.extend_from_slice(&20u16.to_le_bytes()); // version needed
        header.extend_from_slice(&0u16.to_le_bytes()); // flags
        header.extend_from_slice(&0u16.to_le_bytes()); // stored
        header.extend_from_slice(&0u16.to_le_bytes()); // time
        header.extend_from_slice(&ZIP_DOS_DATE.to_le_bytes());
        header.extend_from_slice(&crc.to_le_bytes());
        header.extend_from_slice(&size.to_le_bytes());
        header.extend_from_slice(&size.to_le_bytes());
        header.extend_from_slice(&(name.len() as u16).to_le_bytes());
        header.extend_from_slice(&0u16.to_le_bytes()); // extra
        header.extend_from_slice(name.as_bytes());
        header
    }

    /// Copies `source` in as one entry; `observe` sees each chunk. Returns the entry's size.
    fn entry(
        &mut self,
        name: &str,
        source: &mut impl std::io::Read,
        mut observe: impl FnMut(&[u8]) -> Result<(), String>,
    ) -> Result<u64, String> {
        let fail = |error: std::io::Error| format!("write project archive failed: {error}");
        if !name.is_ascii() || name.len() > u16::MAX as usize {
            return Err("project archive entry name is invalid".to_string());
        }
        let offset = self.output.stream_position().map_err(fail)?;
        // The checksum and size are known only after the copy: the header is written again in place then.
        self.output.write_all(&Self::local_header(name, 0, 0)).map_err(fail)?;
        let mut crc = crc32fast::Hasher::new();
        let mut size = 0u64;
        let mut buffer = vec![0u8; 1 << 20];
        loop {
            let read = source.read(&mut buffer).map_err(|error| format!("read project media failed: {error}"))?;
            if read == 0 { break; }
            crc.update(&buffer[..read]);
            observe(&buffer[..read])?;
            self.output.write_all(&buffer[..read]).map_err(fail)?;
            size += read as u64;
        }
        let end = self.output.stream_position().map_err(fail)?;
        // The format the editor reads has 32-bit sizes and offsets.
        let (Ok(size32), Ok(offset32), true) = (u32::try_from(size), u32::try_from(offset), end <= u32::MAX as u64) else {
            return Err("project archive exceeds 4 GiB".to_string());
        };
        let crc = crc.finalize();
        self.output.seek(std::io::SeekFrom::Start(offset)).map_err(fail)?;
        self.output.write_all(&Self::local_header(name, crc, size32)).map_err(fail)?;
        self.output.seek(std::io::SeekFrom::Start(end)).map_err(fail)?;
        self.entries.push((name.to_string(), crc, size32, offset32));
        Ok(size)
    }

    fn finish(self) -> Result<(), String> {
        let fail = |error: std::io::Error| format!("write project archive failed: {error}");
        let start = self.output.stream_position().map_err(fail)?;
        let mut directory = Vec::new();
        for (name, crc, size, offset) in &self.entries {
            directory.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
            directory.extend_from_slice(&20u16.to_le_bytes()); // version made by
            directory.extend_from_slice(&20u16.to_le_bytes()); // version needed
            directory.extend_from_slice(&0u16.to_le_bytes()); // flags
            directory.extend_from_slice(&0u16.to_le_bytes()); // stored
            directory.extend_from_slice(&0u16.to_le_bytes()); // time
            directory.extend_from_slice(&ZIP_DOS_DATE.to_le_bytes());
            directory.extend_from_slice(&crc.to_le_bytes());
            directory.extend_from_slice(&size.to_le_bytes());
            directory.extend_from_slice(&size.to_le_bytes());
            directory.extend_from_slice(&(name.len() as u16).to_le_bytes());
            directory.extend_from_slice(&[0u8; 12]); // extra, comment, disk, internal and external attributes
            directory.extend_from_slice(&offset.to_le_bytes());
            directory.extend_from_slice(name.as_bytes());
        }
        let (Ok(start32), Ok(length32)) = (u32::try_from(start), u32::try_from(directory.len())) else {
            return Err("project archive exceeds 4 GiB".to_string());
        };
        if start + directory.len() as u64 + 22 > u32::MAX as u64 {
            return Err("project archive exceeds 4 GiB".to_string());
        }
        let count = self.entries.len() as u16;
        directory.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
        directory.extend_from_slice(&[0u8; 4]); // disk numbers
        directory.extend_from_slice(&count.to_le_bytes());
        directory.extend_from_slice(&count.to_le_bytes());
        directory.extend_from_slice(&length32.to_le_bytes());
        directory.extend_from_slice(&start32.to_le_bytes());
        directory.extend_from_slice(&0u16.to_le_bytes()); // comment
        self.output.write_all(&directory).map_err(fail)
    }
}

pub(crate) fn begin_staged_download(app: &tauri::AppHandle) -> Result<(String, PathBuf), String> {
    let state = app.state::<ApplicationResourceState>();
    let root = resource_root(app)?;
    let token = next_identity(state.inner(), "download");
    let directory = root.join("transactions").join(&token);
    fs::create_dir_all(&directory).map_err(|error| format!("create download transaction failed: {error}"))?;
    Ok((token, directory.join("download.bin")))
}

/// Observes a finished download and keeps it for the install that names its token. Returns its length.
pub(crate) fn finish_staged_download(app: &tauri::AppHandle, token: &str, path: &Path) -> Result<u64, String> {
    let state = app.state::<ApplicationResourceState>();
    let staged = observe_synced_file(path).and_then(|integrity| {
        let byte_length = integrity.byte_length;
        state.runtime.lock().map_err(|error| format!("lock resource state failed: {error}"))?
            .staged_downloads.insert(token.to_string(), StagedDownload { path: path.to_path_buf(), integrity });
        Ok(byte_length)
    });
    if staged.is_err() { abandon_staged_download(path); }
    staged
}

/// Removes a download that never finished.
pub(crate) fn abandon_staged_download(path: &Path) {
    if let Some(directory) = path.parent() { let _ = fs::remove_dir_all(directory); }
}

/// Drops staged downloads no install will take: the package's other files failed to download.
#[tauri::command]
pub async fn resource_discard_staged_downloads(app: tauri::AppHandle, tokens: Vec<String>) -> Result<(), String> {
    blocking(move || {
        let state = app.state::<ApplicationResourceState>();
        discard_staged_downloads(&resource_root(&app)?, state.inner(), &tokens);
        Ok(())
    }).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceInstallNetworkInput {
    pub descriptor: Value,
    pub files: Vec<ResourceInstallFileInput>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceBeginWorkspaceMediaImportInput {
    pub purpose: String,
    pub file_name: String,
    pub media_type: String,
    pub provenance: Value,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyMediaRecoveryStatusDto {
    pub completed: bool,
    pub migrated_active_count: usize,
    pub archived_user_count: usize,
    pub removed_provider_media_count: usize,
    pub blocked_count: usize,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedResourceSnapshotDto {
    pub snapshot_id: String,
    pub slots: HashMap<String, ResourceRefDto>,
    pub revisions: HashMap<String, String>,
    pub files_by_slot: HashMap<String, Vec<ResourceFileRecordDto>>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredSnapshot {
    storage_schema: u32,
    snapshot_id: String,
    slots: HashMap<String, ResourceRefDto>,
    revisions: HashMap<String, String>,
    files_by_slot: HashMap<String, Vec<StoredResourceFile>>,
}

impl StoredSnapshot {
    fn dto(&self) -> OpenedResourceSnapshotDto {
        OpenedResourceSnapshotDto {
            snapshot_id: self.snapshot_id.clone(),
            slots: self.slots.clone(),
            revisions: self.revisions.clone(),
            files_by_slot: self
                .files_by_slot
                .iter()
                .map(|(slot, files)| {
                    (
                        slot.clone(),
                        file_record_dtos(files),
                    )
                })
                .collect(),
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ResourceIndex {
    storage_schema: u32,
    resource_ids: Vec<String>,
}

impl Default for ResourceIndex {
    fn default() -> Self {
        Self {
            storage_schema: STORAGE_SCHEMA,
            resource_ids: Vec::new(),
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceMediaIndex {
    storage_schema: u32,
    resource_ids: Vec<String>,
}

impl Default for WorkspaceMediaIndex {
    fn default() -> Self {
        Self {
            storage_schema: WORKSPACE_STORAGE_SCHEMA,
            resource_ids: Vec::new(),
        }
    }
}

/// Runs a command's file work on the blocking pool: neither the main thread nor an async worker waits on the disk.
pub(crate) async fn blocking<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|error| format!("blocking command task failed: {error}"))?
}

#[tauri::command]
pub async fn resource_initialize(app: tauri::AppHandle) -> Result<Vec<StoredResourceRecordDto>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ApplicationResourceState>();
        initialize_resources(&app, state)
    })
    .await
    .map_err(|error| format!("resource initialization task failed: {error}"))?
}

fn initialize_resources(
    app: &tauri::AppHandle,
    state: tauri::State<'_, ApplicationResourceState>,
) -> Result<Vec<StoredResourceRecordDto>, String> {
    let root = resource_root(&app)?;
    let mut runtime = state
        .runtime
        .lock()
        .map_err(|error| format!("lock resource state failed: {error}"))?;
    if runtime.initialized {
        return Ok(state.records.lock().map_err(|e| e.to_string())?.values()
            .filter(|record| record.descriptor.get("origin").and_then(Value::as_str) != Some("workspace"))
            .map(|record| record.dto()).collect());
    }
    ensure_layout_without_index(&root)?;
    remove_directory_contents(&root.join("transactions"))?;
    remove_directory_contents(&root.join("snapshots"))?;
    migrate_storage_schema_v1(&root, state.inner())?;
    migrate_resource_ids_to_logical(&root, state.inner())?;
    ensure_layout(&root)?;
    ensure_workspace_layout(&workspace_media_root(&app)?)?;
    migrate_legacy_bestdori_cache(&app, &root, state.inner())?;
    remove_projection_mirrors(&root.join("library"))?;
    runtime.open_snapshots.clear();
    runtime.snapshots.clear();
    runtime.released_snapshots.clear();
    runtime.pending_workspace_imports.clear();
    runtime.staged_downloads.clear();
    runtime.pending_custom_card_installs.clear();
    let index = read_index(&root)?;
    let mut records = Vec::new();
    for resource_id in index.resource_ids {
        match read_record(&root, &resource_id) {
            Ok(record) => {
                let projection = projection_resource_path(&root, &record.descriptor)?;
                if !projection.join("current.json").exists() {
                    publish_projection(&root, &projection, &resource_id, &record.revision,
                        &next_identity(state.inner(), "projection-recovery"))?;
                }
                state.records.lock().map_err(|e| e.to_string())?.insert(resource_id.clone(), record.clone());
                records.push(record.dto());
            },
            Err(error) => crate::application_log::record("warn", "resources.record.invalid", serde_json::json!({"resourceId":resource_id,"error":error})),
        }
    }
    runtime.initialized = true;
    Ok(records)
}

pub fn resource_shutdown(
    app: &tauri::AppHandle,
    state: &ApplicationResourceState,
) -> Result<(), String> {
    let root = resource_root(app)?;
    let workspace = workspace_media_root(app)?;
    let mut runtime = state
        .runtime
        .lock()
        .map_err(|error| format!("lock resource state for shutdown failed: {error}"))?;
    if !runtime.initialized {
        return Ok(());
    }
    runtime.open_snapshots.clear();
    runtime.snapshots.clear();
    runtime.released_snapshots.clear();
    runtime.pending_workspace_imports.clear();
    runtime.initialized = false;
    state.records.lock().map_err(|e| e.to_string())?.clear();
    remove_directory_contents(&root.join("snapshots"))?;
    remove_directory_contents(&root.join("transactions"))?;
    drop(runtime);
    collect_garbage_after(&root, &workspace, "close");
    Ok(())
}

#[tauri::command]
pub fn resource_list_records(
    app: tauri::AppHandle,
) -> Result<Vec<StoredResourceRecordDto>, String> {
    let root = resource_root(&app)?;
    ensure_layout(&root)?;
    let index = read_index(&root)?;
    index
        .resource_ids
        .iter()
        .map(|id| read_record(&root, id).map(|record| record.dto()))
        .collect()
}

/// Reads installed custom card manifests straight from blobs without creating snapshot files on disk.
#[tauri::command]
pub async fn resource_read_custom_card_manifests(
    app: tauri::AppHandle,
) -> Result<Vec<CustomCardManifestEntryDto>, String> {
    blocking(move || read_custom_card_manifests_blocking(&resource_root(&app)?)).await
}

fn fallback_custom_card_descriptor(card_id: &str) -> Value {
    serde_json::json!({
        "ref": { "id": format!("user/cards/{card_id}") },
        "origin": "user",
        "kind": "package",
        "title": "",
        "availability": "installed",
        "files": null,
        "catalogObservedAt": null,
        "purpose": "custom-card",
        "fileName": "card.json",
        "logicalPlacement": {
            "provider": "user",
            "server": null,
            "canonicalPath": format!("cards/{card_id}"),
            "identityClass": "user-media"
        }
    })
}

fn read_custom_card_manifests_blocking(root: &Path) -> Result<Vec<CustomCardManifestEntryDto>, String> {
    ensure_layout(root)?;
    let index = read_index(root)?;
    let mut entries = Vec::new();
    for id in &index.resource_ids {
        let Some(card_id) = id.strip_prefix("user/cards/") else {
            continue;
        };
        let record = match read_record(root, id) {
            Ok(record) => record,
            Err(error) => {
                crate::application_log::record(
                    "warn",
                    "cards.library.record-read-failed",
                    serde_json::json!({ "resourceId": id, "error": error }),
                );
                entries.push(CustomCardManifestEntryDto {
                    descriptor: fallback_custom_card_descriptor(card_id),
                    manifest_json: None,
                    read_error: Some(error),
                });
                continue;
            }
        };
        if record.descriptor.get("purpose").and_then(Value::as_str) != Some("custom-card") {
            continue;
        }
        let manifest_file = record.files.iter().find(|file| file.logical_path == "card.json");
        let (manifest_json, read_error) = match manifest_file {
            None => (None, Some("missing card.json".to_string())),
            Some(file) => match fs::read(root.join("blobs").join(&file.blob)) {
                Err(error) => (None, Some(format!("read card.json failed: {error}"))),
                Ok(bytes) => {
                    let mut hasher = Sha256::new();
                    hasher.update(&bytes);
                    let digest = format!("{:X}", hasher.finalize());
                    if bytes.len() as u64 != file.integrity.byte_length || !digest.eq_ignore_ascii_case(&file.integrity.sha256) {
                        (None, Some("card.json integrity mismatch".to_string()))
                    } else {
                        match String::from_utf8(bytes) {
                            Ok(text) => (Some(text), None),
                            Err(error) => (None, Some(format!("invalid card.json utf-8: {error}"))),
                        }
                    }
                }
            },
        };
        entries.push(CustomCardManifestEntryDto {
            descriptor: record.descriptor,
            manifest_json,
            read_error,
        });
    }
    Ok(entries)
}

#[tauri::command]
pub fn resource_read_record(
    app: tauri::AppHandle,
    reference: ResourceRefDto,
    state: tauri::State<'_, ApplicationResourceState>,
) -> Result<StoredResourceRecordDto, String> {
    let root = resource_root(&app)?;
    let workspace = workspace_media_root(&app)?;
    let resource_id = normalize_resource_id(&reference.id)?;
    let record = read_cached_record(&root, &workspace, &resource_id, state.inner()).map_err(|error| {
        if record_path(&root, &resource_id).exists() || workspace_record_path(&workspace, &resource_id).exists() {
            crate::application_log::record("warn", "resources.record.read.failed", serde_json::json!({"resourceId":resource_id,"error":error}));
        }
        error
    })?;
    state.records.lock().map_err(|e| e.to_string())?.insert(descriptor_resource_id(&record.descriptor)?, record.clone());
    Ok(record.dto())
}

#[tauri::command]
pub fn resource_load_catalog_snapshot(
    app: tauri::AppHandle,
    provider: String,
) -> Result<Option<Value>, String> {
    let root = resource_root(&app)?;
    ensure_layout(&root)?;
    let provider = normalize_segment(&provider, "provider")?;
    let path = root.join("catalogs").join(format!("{provider}.json"));
    if !path.exists() {
        return Ok(None);
    }
    let bytes = fs::read(path).map_err(|error| format!("read catalog snapshot failed: {error}"))?;
    let value = serde_json::from_slice(&bytes)
        .map_err(|error| format!("parse catalog snapshot failed: {error}"))?;
    Ok(Some(value))
}

#[tauri::command]
pub fn resource_commit_catalog_snapshot(
    app: tauri::AppHandle,
    provider: String,
    snapshot: Value,
    state: tauri::State<'_, ApplicationResourceState>,
) -> Result<(), String> {
    let _guard = state
        .runtime
        .lock()
        .map_err(|error| format!("lock resource state failed: {error}"))?;
    let root = resource_root(&app)?;
    ensure_layout(&root)?;
    let provider = normalize_segment(&provider, "provider")?;
    if snapshot
        .get("provider")
        .and_then(Value::as_str)
        .map(str::trim)
        != Some(provider.as_str())
    {
        return Err(
            "catalog snapshot provider identity does not match command provider".to_string(),
        );
    }
    let bytes = serde_json::to_vec(&snapshot)
        .map_err(|error| format!("serialize catalog snapshot failed: {error}"))?;
    atomic_write(
        &root,
        &root.join("catalogs").join(format!("{provider}.json")),
        &bytes,
        &next_identity(state.inner(), "catalog"),
    )
}

#[tauri::command]
pub async fn resource_install_builtin_package(app: tauri::AppHandle, input: ResourceInstallNetworkInput) -> Result<StoredResourceRecordDto, String> {
    blocking(move || {
        let state = app.state::<ApplicationResourceState>();
        resource_install_builtin_package_blocking(app.clone(), input, state)
    }).await
}

fn resource_install_builtin_package_blocking(
    app: tauri::AppHandle,
    input: ResourceInstallNetworkInput,
    state: tauri::State<'_, ApplicationResourceState>,
) -> Result<StoredResourceRecordDto, String> {
    let mut runtime = state
        .runtime
        .lock()
        .map_err(|error| format!("lock resource state failed: {error}"))?;
    if input.descriptor.get("origin").and_then(Value::as_str) != Some("builtin") {
        return Err("builtin install descriptor origin must be builtin".to_string());
    }
    let root = resource_root(&app)?;
    let record = commit_resource(
        &root,
        input.descriptor,
        take_install_files(&mut runtime, input.files)?,
        &next_identity(state.inner(), "builtin"),
    )?;
    state.records.lock().map_err(|e| e.to_string())?.insert(descriptor_resource_id(&record.descriptor)?, record.clone());
    Ok(record.dto())
}

/// One file of a builtin resource, read from the application's own payload.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuiltinAssetFileInput {
    logical_path: String,
    media_type: String,
    asset_path: String,
    byte_length: u64,
    sha256: String,
}

/// Installs a builtin resource from the payload the application was built with, each file checked against the
/// length and digest the page registered for it. Fails, installing nothing, when a file is not in the payload
/// (a development build serves it from a development server instead) or differs.
#[tauri::command]
pub async fn resource_install_builtin_assets(
    app: tauri::AppHandle,
    descriptor: Value,
    files: Vec<BuiltinAssetFileInput>,
) -> Result<StoredResourceRecordDto, String> {
    blocking(move || {
        if descriptor.get("origin").and_then(Value::as_str) != Some("builtin") {
            return Err("builtin install descriptor origin must be builtin".to_string());
        }
        let resolver = app.asset_resolver();
        let mut install = Vec::with_capacity(files.len());
        for file in files {
            let asset = resolver.get(file.asset_path.clone())
                .ok_or_else(|| format!("builtin asset is not in the application payload: {}", file.asset_path))?;
            let observed = observe_bytes(&asset.bytes);
            if observed.byte_length != file.byte_length || !observed.sha256.eq_ignore_ascii_case(&file.sha256) {
                return Err(format!("builtin asset differs from its manifest: {}", file.asset_path));
            }
            install.push(InstallFile { logical_path: file.logical_path, media_type: file.media_type,
                content: InstallContent::Bytes(asset.bytes) });
        }
        let state = app.state::<ApplicationResourceState>();
        let _runtime = state.runtime.lock().map_err(|error| format!("lock resource state failed: {error}"))?;
        let record = commit_resource(&resource_root(&app)?, descriptor, install, &next_identity(state.inner(), "builtin"))?;
        state.records.lock().map_err(|e| e.to_string())?.insert(descriptor_resource_id(&record.descriptor)?, record.clone());
        Ok(record.dto())
    }).await
}

#[tauri::command]
pub async fn resource_install_network_package(app: tauri::AppHandle, input: ResourceInstallNetworkInput) -> Result<StoredResourceRecordDto, String> {
    blocking(move || {
        let state = app.state::<ApplicationResourceState>();
        resource_install_network_package_blocking(app.clone(), input, state)
    }).await
}

fn resource_install_network_package_blocking(
    app: tauri::AppHandle,
    input: ResourceInstallNetworkInput,
    state: tauri::State<'_, ApplicationResourceState>,
) -> Result<StoredResourceRecordDto, String> {
    // Whatever the outcome, the downloads this request names end here: committed files were moved into the
    // store, and the rest must not outlive the request.
    let tokens = staged_tokens(&input.files);
    let result = install_network_package(&app, input, state.inner());
    if !tokens.is_empty() {
        if let Ok(root) = resource_root(&app) { discard_staged_downloads(&root, state.inner(), &tokens); }
    }
    result
}

fn install_network_package(
    app: &tauri::AppHandle,
    input: ResourceInstallNetworkInput,
    state: &ApplicationResourceState,
) -> Result<StoredResourceRecordDto, String> {
    let mut runtime = state
        .runtime
        .lock()
        .map_err(|error| format!("lock resource state failed: {error}"))?;
    if input.descriptor.get("origin").and_then(Value::as_str) != Some("network") {
        return Err("network install descriptor origin must be network".to_string());
    }
    if input
        .descriptor
        .get("source")
        .and_then(Value::as_object)
        .and_then(|source| source.get("family"))
        .and_then(Value::as_str)
        .is_some_and(|family| family.starts_with("media-"))
    {
        return Err("chart media cannot be installed as a global network record".to_string());
    }
    let root = resource_root(app)?;
    let record = commit_resource(
        &root,
        input.descriptor,
        take_install_files(&mut runtime, input.files)?,
        &next_identity(state, "network"),
    )?;
    state.records.lock().map_err(|e| e.to_string())?.insert(descriptor_resource_id(&record.descriptor)?, record.clone());
    Ok(record.dto())
}

fn is_protected_user_resource(resource_id: &str, purpose: Option<&str>) -> bool {
    if matches!(
        purpose,
        Some("display-image" | "card-display-portrait" | "card-light-background" | "custom-card")
    ) {
        return true;
    }
    matches!(
        resource_id,
        "user/application/display-image"
            | "user/application/card-display-portrait"
            | "user/application/card-light-background"
    ) || resource_id.starts_with("user/cards/")
}

fn user_image_spec(purpose: &str) -> Result<(&'static str, &'static str, Value), String> {
    let (id, file_name, canonical, title) = match purpose {
        "display-image" => (
            "user/application/display-image",
            "display.png",
            "application/display-image",
            "首页与结算展示图片",
        ),
        "card-display-portrait" => (
            "user/application/card-display-portrait",
            "display-portrait.png",
            "application/card-display-portrait",
            "卡牌展示立绘",
        ),
        "card-light-background" => (
            "user/application/card-light-background",
            "light-background.png",
            "application/card-light-background",
            "卡牌轻量模式背景",
        ),
        _ => return Err(format!("unsupported user image purpose: {purpose}")),
    };
    let descriptor = serde_json::json!({
        "ref": { "id": id },
        "origin": "user", "kind": "image", "title": title,
        "availability": "installed", "files": null, "catalogObservedAt": null,
        "purpose": purpose, "fileName": file_name,
        "logicalPlacement": { "provider": "user", "server": null,
            "canonicalPath": canonical, "identityClass": "user-media" }
    });
    Ok((id, file_name, descriptor))
}

fn is_lowercase_uuid(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 36 { return false; }
    for (index, byte) in bytes.iter().enumerate() {
        if matches!(index, 8 | 13 | 18 | 23) {
            if *byte != b'-' { return false; }
        } else if !(byte.is_ascii_digit() || (b'a'..=b'f').contains(byte)) {
            return false;
        }
    }
    true
}

fn is_uppercase_sha256(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_digit() || (b'A'..=b'F').contains(&byte))
}

fn commit_with_rollback(
    root: &Path,
    descriptor: Value,
    files: Vec<InstallFile>,
    transaction: &str,
) -> Result<StoredResourceRecord, String> {
    let resource_id = descriptor_resource_id(&descriptor)?;
    let paths = [
        record_path(root, &resource_id),
        projection_resource_path(root, &descriptor)?.join("current.json"),
        root.join(INDEX_FILE),
    ];
    let previous = paths.iter().map(|path| match fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("read previous resource state failed: {error}")),
    }).collect::<Result<Vec<_>, String>>()?;
    match commit_resource(root, descriptor, files, transaction) {
        Ok(record) => Ok(record),
        Err(error) => {
            let mut rollback_errors = Vec::new();
            for (index, (path, bytes)) in paths.iter().zip(previous).enumerate() {
                let restored = if let Some(bytes) = bytes {
                    atomic_write(root, path, &bytes, &format!("{transaction}-rollback-{index}"))
                } else if path.exists() {
                    fs::remove_file(path).map_err(|err| err.to_string())
                } else { Ok(()) };
                if let Err(err) = restored { rollback_errors.push(err); }
            }
            if rollback_errors.is_empty() { Err(error) }
            else { Err(format!("{error}; rollback failed: {}", rollback_errors.join("; "))) }
        }
    }
}

fn install_user_image_at(
    root: &Path,
    purpose: &str,
    bytes: Vec<u8>,
    transaction: &str,
) -> Result<StoredResourceRecord, String> {
    if !bytes.starts_with(&[137, 80, 78, 71, 13, 10, 26, 10]) {
        return Err("display image PNG signature is invalid".to_string());
    }
    let (_id, file_name, descriptor) = user_image_spec(purpose)?;
    let file = InstallFile {
        logical_path: file_name.to_string(),
        media_type: "image/png".to_string(),
        content: InstallContent::Bytes(bytes),
    };
    commit_with_rollback(root, descriptor, vec![file], transaction)
}

#[tauri::command]
pub async fn resource_install_user_image(
    app: tauri::AppHandle,
    purpose: String,
    file: ResourceInstallFileInput,
    upload_token: Option<String>,
) -> Result<StoredResourceRecordDto, String> {
    blocking(move || {
        let _uploads = crate::uploaded_files(&app, [upload_token.as_deref()]);
        let (_id, expected_file, _desc) = user_image_spec(&purpose)?;
        if file.logical_path != expected_file || file.media_type != "image/png" {
            return Err("user image must be a decoded PNG".to_string());
        }
        let bytes = crate::sent_bytes(&app, file.base64_data.as_deref(), upload_token.as_deref())
            .map_err(|error| format!("decode user image failed: {error}"))?;
        let state = app.state::<ApplicationResourceState>();
        resource_install_user_image_blocking(app.clone(), purpose, bytes, state)
    }).await
}

#[tauri::command]
pub async fn resource_install_user_image_bytes(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<StoredResourceRecordDto, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("user image bytes require a binary body".to_string());
    };
    let purpose = request
        .headers()
        .get("x-image-purpose")
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| "user image bytes require x-image-purpose".to_string())?
        .to_string();
    let bytes = bytes.clone();
    blocking(move || {
        let state = app.state::<ApplicationResourceState>();
        resource_install_user_image_blocking(app.clone(), purpose, bytes, state)
    }).await
}

fn resource_install_user_image_blocking(
    app: tauri::AppHandle,
    purpose: String,
    bytes: Vec<u8>,
    state: tauri::State<'_, ApplicationResourceState>,
) -> Result<StoredResourceRecordDto, String> {
    let _guard = state.runtime.lock().map_err(|error| format!("lock resource state failed: {error}"))?;
    let root = resource_root(&app)?;
    let transaction = next_identity(state.inner(), &purpose);
    let record = install_user_image_at(&root, &purpose, bytes, &transaction)?;
    state.records.lock().map_err(|e| e.to_string())?.insert(descriptor_resource_id(&record.descriptor)?, record.clone());
    Ok(record.dto())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomCardInstallMediaInput {
    sha256: String,
    byte_length: u64,
    media_type: String,
    has_bytes: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomCardBeginInstallInput {
    card_id: String,
    title: String,
    manifest_json: String,
    now_ms: Option<u64>,
    media: Vec<CustomCardInstallMediaInput>,
}

fn collect_manifest_media_refs(manifest: &Value) -> Result<Vec<(String, u64)>, String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut push_ref = |node: Option<&Value>| -> Result<(), String> {
        let Some(node) = node else { return Ok(()); };
        let sha = node.get("sha256").and_then(Value::as_str).ok_or_else(|| "card media ref missing sha256".to_string())?;
        let byte_length = node.get("byteLength").and_then(Value::as_u64).ok_or_else(|| "card media ref missing byteLength".to_string())?;
        if !is_uppercase_sha256(sha) || byte_length == 0 {
            return Err("card media ref integrity is invalid".to_string());
        }
        if seen.insert(sha.to_string()) {
            out.push((sha.to_string(), byte_length));
        }
        Ok(())
    };
    if let Some(variants) = manifest.get("variants").and_then(Value::as_object) {
        for key in ["normal", "after_training"] {
            if let Some(variant) = variants.get(key) {
                push_ref(variant.get("fullArt"))?;
                push_ref(variant.get("standingTrim"))?;
                push_ref(variant.get("squareThumb"))?;
            }
        }
    }
    if let Some(band) = manifest.get("band") {
        push_ref(band.get("emblem"))?;
    }
    if let Some(cut_in) = manifest.get("cutIn") {
        push_ref(cut_in.get("voice"))?;
    }
    Ok(out)
}

fn validate_card_manifest_json(card_id: &str, manifest_json: &str) -> Result<Value, String> {
    if !is_lowercase_uuid(card_id) {
        return Err("custom card id must be a lowercase UUID".to_string());
    }
    let manifest: Value = serde_json::from_str(manifest_json)
        .map_err(|error| format!("parse custom card manifest failed: {error}"))?;
    let obj = manifest.as_object().ok_or_else(|| "custom card manifest must be an object".to_string())?;
    if obj.get("format").and_then(Value::as_str) != Some("GarupaEditor.CustomCard") {
        return Err("unsupported custom card format".to_string());
    }
    if obj.get("schemaVersion").and_then(Value::as_u64) != Some(1) {
        return Err("unsupported custom card schemaVersion".to_string());
    }
    if obj.get("cardId").and_then(Value::as_str) != Some(card_id) {
        return Err("custom card manifest cardId mismatch".to_string());
    }
    if obj.contains_key("addedAt") || obj.contains_key("updatedAt") {
        return Err("custom card manifest must not contain local timestamps".to_string());
    }
    Ok(manifest)
}

fn current_epoch_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn verify_file_integrity(path: &Path, expected_sha256: &str, expected_len: u64) -> Result<(), String> {
    let mut file = fs::File::open(path).map_err(|error| format!("open card media failed: {error}"))?;
    let mut hasher = Sha256::new();
    let mut total = 0u64;
    let mut buffer = vec![0u8; 1 << 16];
    loop {
        let read = std::io::Read::read(&mut file, &mut buffer)
            .map_err(|error| format!("read card media failed: {error}"))?;
        if read == 0 { break; }
        total += read as u64;
        hasher.update(&buffer[..read]);
    }
    if total != expected_len || format!("{:X}", hasher.finalize()) != expected_sha256 {
        return Err(format!("card media integrity mismatch: {expected_sha256}"));
    }
    Ok(())
}

fn commit_custom_card_at(
    root: &Path,
    pending: PendingCustomCardInstall,
    transaction_id: &str,
) -> Result<StoredResourceRecord, String> {
    ensure_layout(root)?;
    let manifest = validate_card_manifest_json(&pending.card_id, &pending.manifest_json)?;
    let required = collect_manifest_media_refs(&manifest)?;
    let required_map: HashMap<String, u64> = required.into_iter().collect();

    let mut media_by_sha: HashMap<String, PendingCustomCardMedia> = HashMap::new();
    for item in pending.media {
        let expected_len = required_map.get(&item.sha256)
            .ok_or_else(|| format!("undeclared custom card media: {}", item.sha256))?;
        if *expected_len != item.byte_length {
            return Err(format!("custom card media length mismatch: {}", item.sha256));
        }
        media_by_sha.entry(item.sha256.clone()).or_insert(item);
    }
    if media_by_sha.len() != required_map.len() {
        return Err("custom card install is missing declared media".to_string());
    }

    let mut install_files = Vec::with_capacity(1 + media_by_sha.len());
    install_files.push(InstallFile {
        logical_path: "card.json".to_string(),
        media_type: "application/json".to_string(),
        content: InstallContent::Bytes(pending.manifest_json.into_bytes()),
    });

    let mut sorted_hashes: Vec<String> = media_by_sha.keys().cloned().collect();
    sorted_hashes.sort();
    for sha in sorted_hashes {
        let item = media_by_sha.remove(&sha).unwrap();
        let content = if let Some(staged_path) = item.staged_path {
            verify_file_integrity(&staged_path, &item.sha256, item.byte_length)?;
            InstallContent::Staged(StagedDownload {
                path: staged_path,
                integrity: ObservedIntegrityDto { byte_length: item.byte_length, sha256: item.sha256.clone() },
            })
        } else {
            let blob_path = root.join("blobs").join(&item.sha256);
            if !blob_path.exists() {
                return Err(format!("reused custom card blob is missing: {}", item.sha256));
            }
            verify_file_integrity(&blob_path, &item.sha256, item.byte_length)?;
            InstallContent::ExistingBlob(ObservedIntegrityDto { byte_length: item.byte_length, sha256: item.sha256.clone() })
        };
        install_files.push(InstallFile {
            logical_path: format!("media/{}", item.sha256),
            media_type: item.media_type,
            content,
        });
    }

    let resource_id = format!("user/cards/{}", pending.card_id);
    let now_ms = pending.now_ms.unwrap_or_else(current_epoch_ms);
    let added_at = read_record(root, &resource_id)
        .ok()
        .and_then(|record| record.descriptor.get("addedAt").and_then(Value::as_u64))
        .unwrap_or(now_ms);
    let descriptor = serde_json::json!({
        "ref": { "id": resource_id },
        "origin": "user",
        "kind": "package",
        "title": pending.title,
        "availability": "installed",
        "files": null,
        "catalogObservedAt": null,
        "purpose": "custom-card",
        "fileName": "card.json",
        "addedAt": added_at,
        "updatedAt": now_ms,
        "logicalPlacement": {
            "provider": "user",
            "server": null,
            "canonicalPath": format!("cards/{}", pending.card_id),
            "identityClass": "user-media"
        }
    });
    commit_with_rollback(root, descriptor, install_files, transaction_id)
}

#[tauri::command]
pub fn resource_begin_custom_card_install(
    app: tauri::AppHandle,
    input: CustomCardBeginInstallInput,
    state: tauri::State<'_, ApplicationResourceState>,
) -> Result<String, String> {
    let manifest = validate_card_manifest_json(&input.card_id, &input.manifest_json)?;
    let _required = collect_manifest_media_refs(&manifest)?;
    let transaction_id = next_identity(state.inner(), "custom-card");
    let root = resource_root(&app)?;
    ensure_layout(&root)?;
    let transaction_dir = root.join("transactions").join(&transaction_id);
    fs::create_dir_all(&transaction_dir)
        .map_err(|error| format!("create custom card transaction failed: {error}"))?;
    let mut media = Vec::with_capacity(input.media.len());
    let mut seen = HashSet::new();
    for item in input.media {
        if !is_uppercase_sha256(&item.sha256) || item.byte_length == 0 {
            let _ = fs::remove_dir_all(&transaction_dir);
            return Err("custom card media descriptor is invalid".to_string());
        }
        if !seen.insert(item.sha256.clone()) { continue; }
        let media_type = match normalize_media_type(&item.media_type) {
            Ok(mt) => mt,
            Err(error) => { let _ = fs::remove_dir_all(&transaction_dir); return Err(error); }
        };
        let staged_path = if item.has_bytes {
            let path = transaction_dir.join(format!("blob-{}", item.sha256));
            if let Err(error) = write_synced(&path, &[]) {
                let _ = fs::remove_dir_all(&transaction_dir);
                return Err(error);
            }
            Some(path)
        } else {
            None
        };
        media.push(PendingCustomCardMedia {
            sha256: item.sha256,
            byte_length: item.byte_length,
            media_type,
            staged_path,
        });
    }
    let mut runtime = state.runtime.lock().map_err(|error| format!("lock resource state failed: {error}"))?;
    runtime.pending_custom_card_installs.insert(transaction_id.clone(), PendingCustomCardInstall {
        card_id: input.card_id,
        title: input.title,
        manifest_json: input.manifest_json,
        now_ms: input.now_ms,
        transaction_dir,
        media,
    });
    Ok(transaction_id)
}

fn pending_custom_card_blob_path(
    state: &ApplicationResourceState,
    transaction_id: &str,
    sha256: &str,
) -> Result<PathBuf, String> {
    let runtime = state.runtime.lock().map_err(|error| format!("lock resource state failed: {error}"))?;
    let pending = runtime.pending_custom_card_installs.get(transaction_id)
        .ok_or_else(|| "custom card install transaction is unavailable".to_string())?;
    pending.media.iter()
        .find(|item| item.sha256 == sha256)
        .and_then(|item| item.staged_path.clone())
        .ok_or_else(|| "custom card staged blob is unavailable".to_string())
}

#[tauri::command]
pub fn resource_append_custom_card_blob_chunk(
    transaction_id: String,
    sha256: String,
    chunk_base64: String,
    state: tauri::State<'_, ApplicationResourceState>,
) -> Result<(), String> {
    let chunk = base64::engine::general_purpose::STANDARD
        .decode(chunk_base64)
        .map_err(|error| format!("decode custom card chunk failed: {error}"))?;
    if chunk.is_empty() || chunk.len() > 512 * 1024 {
        return Err("custom card chunk must contain 1..524288 bytes".to_string());
    }
    let path = pending_custom_card_blob_path(&state, &transaction_id, &sha256)?;
    append_workspace_media(&path, &chunk)
}

#[tauri::command]
pub async fn resource_append_custom_card_blob_bytes(
    request: tauri::ipc::Request<'_>,
    state: tauri::State<'_, ApplicationResourceState>,
) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(chunk) = request.body() else {
        return Err("custom card blob bytes require a binary body".to_string());
    };
    if chunk.is_empty() || chunk.len() > RAW_MEDIA_CHUNK_LIMIT {
        return Err("custom card blob chunk must contain 1..8388608 bytes".to_string());
    }
    let transaction_id = request.headers().get("x-transaction-id")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| "custom card blob bytes require x-transaction-id".to_string())?
        .to_string();
    let sha256 = request.headers().get("x-blob-sha256")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| "custom card blob bytes require x-blob-sha256".to_string())?
        .to_string();
    let path = pending_custom_card_blob_path(&state, &transaction_id, &sha256)?;
    let chunk = chunk.clone();
    blocking(move || append_workspace_media(&path, &chunk)).await
}

#[tauri::command]
pub async fn resource_commit_custom_card_install(
    app: tauri::AppHandle,
    transaction_id: String,
) -> Result<StoredResourceRecordDto, String> {
    blocking(move || {
        let state = app.state::<ApplicationResourceState>();
        let pending = {
            let mut runtime = state.runtime.lock().map_err(|error| format!("lock resource state failed: {error}"))?;
            runtime.pending_custom_card_installs.remove(&transaction_id)
                .ok_or_else(|| "custom card install transaction is unavailable".to_string())?
        };
        let _guard = state.runtime.lock().map_err(|error| format!("lock resource state failed: {error}"))?;
        let root = resource_root(&app)?;
        let tx_dir = pending.transaction_dir.clone();
        let result = commit_custom_card_at(&root, pending, &transaction_id);
        let _ = fs::remove_dir_all(&tx_dir);
        let record = result?;
        state.records.lock().map_err(|e| e.to_string())?.insert(descriptor_resource_id(&record.descriptor)?, record.clone());
        Ok(record.dto())
    }).await
}

#[tauri::command]
pub fn resource_abort_custom_card_install(
    transaction_id: String,
    state: tauri::State<'_, ApplicationResourceState>,
) -> Result<(), String> {
    let pending = state.runtime.lock()
        .map_err(|error| format!("lock resource state failed: {error}"))?
        .pending_custom_card_installs
        .remove(&transaction_id);
    if let Some(pending) = pending {
        let _ = fs::remove_dir_all(&pending.transaction_dir);
    }
    Ok(())
}

/// Streams one stored custom card into a deterministic stored `.gccard` archive without sending media bytes to the webview.
pub(crate) fn write_custom_card_archive_for_app(
    app: &tauri::AppHandle,
    card_id: &str,
    target: &Path,
    manifest_json: &str,
) -> Result<(), String> {
    let state = app.state::<ApplicationResourceState>();
    let _guard = state.runtime.lock().map_err(|error| format!("lock resource state failed: {error}"))?;
    let root = resource_root(app)?;
    write_custom_card_archive(&root, card_id, target, manifest_json)
}

fn write_custom_card_archive(
    root: &Path,
    card_id: &str,
    target: &Path,
    manifest_json: &str,
) -> Result<(), String> {
    let manifest = validate_card_manifest_json(card_id, manifest_json)?;
    let required = collect_manifest_media_refs(&manifest)?;
    let resource_id = format!("user/cards/{card_id}");
    let record = read_record(root, &resource_id)?;
    let by_path: HashMap<&str, &StoredResourceFile> = record.files.iter()
        .map(|file| (file.logical_path.as_str(), file))
        .collect();
    let mut sources = Vec::with_capacity(required.len());
    let mut sorted_required = required;
    sorted_required.sort_by(|left, right| left.0.cmp(&right.0));
    for (sha, byte_length) in sorted_required {
        let entry_name = format!("media/{sha}");
        let file = by_path.get(entry_name.as_str())
            .ok_or_else(|| format!("stored custom card is missing media {entry_name}"))?;
        if file.integrity.sha256 != sha || file.integrity.byte_length != byte_length {
            return Err(format!("stored custom card media differs from manifest: {entry_name}"));
        }
        sources.push((entry_name, root.join("blobs").join(&file.blob), sha, byte_length));
    }
    let mut output = fs::File::create(target).map_err(|error| format!("create custom card archive failed: {error}"))?;
    let mut archive = StoredZipWriter::new(&mut output);
    archive.entry("card.json", &mut manifest_json.as_bytes(), |_| Ok(()))?;
    for (name, blob_path, sha, byte_length) in &sources {
        let mut source = fs::File::open(blob_path).map_err(|error| format!("read custom card media failed: {error}"))?;
        let mut hasher = Sha256::new();
        let written = archive.entry(name, &mut source, |chunk| { hasher.update(chunk); Ok(()) })?;
        if written != *byte_length || format!("{:X}", hasher.finalize()) != *sha {
            return Err(format!("custom card media content does not match digest: {name}"));
        }
    }
    archive.finish()?;
    output.sync_all().map_err(|error| format!("flush custom card archive failed: {error}"))
}

#[tauri::command]
pub fn resource_begin_workspace_media_import(
    app: tauri::AppHandle,
    input: ResourceBeginWorkspaceMediaImportInput,
    state: tauri::State<'_, ApplicationResourceState>,
) -> Result<String, String> {
    let purpose = normalize_user_media_purpose(&input.purpose)?;
    let file_name = normalize_file_name(&input.file_name)?;
    let media_type = normalize_media_type(&input.media_type)?;
    let provenance = normalize_workspace_provenance(&input.provenance)?;
    let transaction_id = next_identity(state.inner(), "workspace-stream");
    let root = resource_root(&app)?;
    ensure_layout(&root)?;
    let path = root
        .join("transactions")
        .join(&transaction_id)
        .join("workspace-media.bin");
    write_synced(&path, &[])?;
    let mut runtime = state
        .runtime
        .lock()
        .map_err(|error| format!("lock resource state failed: {error}"))?;
    runtime.pending_workspace_imports.insert(
        transaction_id.clone(),
        PendingWorkspaceMediaImport {
            purpose,
            file_name,
            media_type,
            path,
            workspace_provenance: Some(provenance),
        },
    );
    Ok(transaction_id)
}

#[tauri::command]
pub fn resource_append_workspace_media_chunk(
    transaction_id: String,
    chunk_base64: String,
    state: tauri::State<'_, ApplicationResourceState>,
) -> Result<(), String> {
    let chunk = base64::engine::general_purpose::STANDARD
        .decode(chunk_base64)
        .map_err(|error| format!("decode workspace media chunk failed: {error}"))?;
    if chunk.is_empty() || chunk.len() > 512 * 1024 {
        return Err("workspace media chunks must contain 1..524288 bytes".to_string());
    }
    append_workspace_media(&pending_workspace_import_path(&state, &transaction_id)?, &chunk)
}

/// The chunk as the request body itself, its transaction named by a header. For webviews whose IPC carries a
/// binary body (every platform but Android, which uses resource_append_workspace_media_chunk).
#[tauri::command]
pub async fn resource_append_workspace_media_bytes(
    request: tauri::ipc::Request<'_>,
    state: tauri::State<'_, ApplicationResourceState>,
) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(chunk) = request.body() else {
        return Err("workspace media bytes require a binary body".to_string());
    };
    if chunk.is_empty() || chunk.len() > RAW_MEDIA_CHUNK_LIMIT {
        return Err("workspace media byte chunks must contain 1..8388608 bytes".to_string());
    }
    let transaction_id = request
        .headers()
        .get("x-transaction-id")
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| "workspace media bytes require a transaction".to_string())?
        .to_string();
    let path = pending_workspace_import_path(&state, &transaction_id)?;
    let chunk = chunk.clone();
    blocking(move || append_workspace_media(&path, &chunk)).await
}

fn pending_workspace_import_path(state: &ApplicationResourceState, transaction_id: &str) -> Result<PathBuf, String> {
    let runtime = state
        .runtime
        .lock()
        .map_err(|error| format!("lock resource state failed: {error}"))?;
    runtime
        .pending_workspace_imports
        .get(transaction_id)
        .map(|pending| pending.path.clone())
        .ok_or_else(|| "workspace media import transaction is unavailable".to_string())
}

fn append_workspace_media(path: &Path, chunk: &[u8]) -> Result<(), String> {
    let mut file = fs::OpenOptions::new()
        .append(true)
        .open(path)
        .map_err(|error| format!("open workspace media transaction failed: {error}"))?;
    file.write_all(chunk)
        .map_err(|error| format!("append workspace media chunk failed: {error}"))
}

#[tauri::command]
pub async fn resource_commit_workspace_media_import(app: tauri::AppHandle, transaction_id: String) -> Result<StoredResourceRecordDto, String> {
    blocking(move || {
        let state = app.state::<ApplicationResourceState>();
        resource_commit_workspace_media_import_blocking(app.clone(), transaction_id, state)
    }).await
}

fn resource_commit_workspace_media_import_blocking(
    app: tauri::AppHandle,
    transaction_id: String,
    state: tauri::State<'_, ApplicationResourceState>,
) -> Result<StoredResourceRecordDto, String> {
    let pending = state
        .runtime
        .lock()
        .map_err(|error| format!("lock resource state failed: {error}"))?
        .pending_workspace_imports
        .remove(&transaction_id)
        .ok_or_else(|| "workspace media import transaction is unavailable".to_string())?;
    let provenance = pending
        .workspace_provenance
        .ok_or_else(|| "workspace media transaction has no provenance".to_string())?;
    // Hashing a whole MV takes a while and touches nothing shared: the transaction is this command's alone now.
    let integrity = observe_synced_file(&pending.path)?;
    if integrity.byte_length == 0 {
        return Err("workspace media transaction is empty".to_string());
    }
    let root = resource_root(&app)?;
    // Compared now, outside the lock, for the same reason (see StagedWorkspaceMedia::existing_matched).
    let existing_matched = blob_matches(&root.join("blobs").join(&integrity.sha256), &integrity);
    // Held from here to the end: the commit reads and rewrites the workspace index, which reconciliation also
    // rewrites.
    let _runtime = state
        .runtime
        .lock()
        .map_err(|error| format!("lock resource state failed: {error}"))?;
    let resource_id = format!(
        "workspace/current/chart-media/{}/{}",
        pending.purpose,
        integrity.sha256.to_ascii_lowercase()
    );
    let descriptor = workspace_media_descriptor(
        &resource_id,
        &pending.purpose,
        &pending.file_name,
        provenance,
    )?;
    let workspace = workspace_media_root(&app)?;
    let record = commit_workspace_resource(
        &root,
        &workspace,
        descriptor,
        StagedWorkspaceMedia { path: pending.path.clone(), media_type: pending.media_type, integrity, existing_matched },
        &transaction_id,
    )?;
    if let Some(directory) = pending.path.parent() {
        let _ = fs::remove_dir_all(directory);
    }
    state.records.lock().map_err(|e| e.to_string())?.insert(descriptor_resource_id(&record.descriptor)?, record.clone());
    Ok(record.dto())
}

/// The media type of a media file by its content, as the page's detectUserMediaType finds it
/// (src/resources/userMediaFormat.ts): the same formats in the same order, or None for any other content.
fn detect_media_type(path: &Path) -> Result<Option<&'static str>, String> {
    use std::io::Read;
    let fail = |error: std::io::Error| format!("read media file failed: {error}");
    let mut file = fs::File::open(path).map_err(fail)?;
    let length = file.metadata().map_err(fail)?.len();
    let mut head = [0u8; 12];
    let mut read = 0;
    while read < head.len() {
        let count = file.read(&mut head[read..]).map_err(fail)?;
        if count == 0 { break; }
        read += count;
    }
    let head = &head[..read];
    let at = |offset: usize, text: &[u8]| head.len() >= offset + text.len() && &head[offset..offset + text.len()] == text;
    let byte = |index: usize| head.get(index).copied();
    Ok(if at(0, &[137, 80, 78, 71, 13, 10, 26, 10]) { Some("image/png") }
    else if byte(0) == Some(0xff) && byte(1) == Some(0xd8) { Some("image/jpeg") }
    else if at(0, b"RIFF") && at(8, b"WEBP") { Some("image/webp") }
    else if at(0, b"GIF8") { Some("image/gif") }
    else if at(0, b"ID3") || (byte(0) == Some(0xff) && byte(1).is_some_and(|value| value & 0xe0 == 0xe0)) { Some("audio/mpeg") }
    else if at(0, b"RIFF") && at(8, b"WAVE") { Some("audio/wav") }
    else if at(0, b"OggS") { Some("audio/ogg") }
    else if head.len() >= 12 && at(4, b"ftyp") {
        // An MP4 container is audio only when every track's handler is sound.
        if mp4_is_audio_only(&mut file, length)? { Some("audio/mp4") } else { Some("video/mp4") }
    }
    else if at(0, &[0x1a, 0x45, 0xdf, 0xa3]) { Some("video/webm") }
    else { None })
}

/// One box header read by `mp4_box_headers`: its name, where its payload starts and where it ends, its size, and
/// whether the header gave that size in 64 bits.
struct Mp4Box {
    kind: [u8; 4],
    payload_start: u64,
    end: u64,
    size: u64,
    large: bool,
}

/// The boxes that follow one another from `start` up to `end` of an ISO BMFF file, read by their headers only. The
/// walk stops at a header that does not fit (cut short, smaller than itself, or reaching past `end`) and at a box
/// `accept` refuses; `complete` is whether it reached `end` exactly without stopping. A size of 0 runs to `end`.
fn mp4_box_headers<F: std::io::Read + std::io::Seek>(file: &mut F, start: u64, end: u64,
    accept: impl Fn(&Mp4Box) -> bool) -> std::io::Result<(Vec<Mp4Box>, bool)> {
    use std::io::SeekFrom;
    let mut boxes = Vec::new();
    let mut offset = start;
    while offset + 8 <= end {
        let mut header = [0u8; 16];
        file.seek(SeekFrom::Start(offset))?;
        file.read_exact(&mut header[..8])?;
        let mut size = u32::from_be_bytes(header[..4].try_into().unwrap()) as u64;
        let (mut header_length, mut large) = (8, false);
        if size == 1 {
            if offset + 16 > end { return Ok((boxes, false)); }
            file.read_exact(&mut header[8..])?;
            size = u64::from_be_bytes(header[8..].try_into().unwrap());
            (header_length, large) = (16, true);
        } else if size == 0 {
            size = end - offset;
        }
        if size < header_length || size > end - offset { return Ok((boxes, false)); }
        let found = Mp4Box { kind: header[4..8].try_into().unwrap(), payload_start: offset + header_length,
            end: offset + size, size, large };
        if !accept(&found) { return Ok((boxes, false)); }
        boxes.push(found);
        offset += size;
    }
    Ok((boxes, offset == end))
}

/// The payload ranges of the child boxes named `kind` within one range of an ISO BMFF file.
fn mp4_boxes(file: &mut fs::File, start: u64, end: u64, kind: &[u8; 4]) -> Result<Vec<(u64, u64)>, String> {
    let (boxes, _) = mp4_box_headers(file, start, end, |_| true)
        .map_err(|error| format!("read media file failed: {error}"))?;
    Ok(boxes.into_iter().filter(|found| &found.kind == kind).map(|found| (found.payload_start, found.end)).collect())
}

fn mp4_is_audio_only(file: &mut fs::File, length: u64) -> Result<bool, String> {
    use std::io::{Read, Seek, SeekFrom};
    let fail = |error: std::io::Error| format!("read media file failed: {error}");
    let Some(&(moov_start, moov_end)) = mp4_boxes(file, 0, length, b"moov")?.first() else { return Ok(false) };
    let tracks = mp4_boxes(file, moov_start, moov_end, b"trak")?;
    if tracks.is_empty() { return Ok(false); }
    for (start, end) in tracks {
        let Some(&(mdia_start, mdia_end)) = mp4_boxes(file, start, end, b"mdia")?.first() else { return Ok(false) };
        let Some(&(hdlr_start, hdlr_end)) = mp4_boxes(file, mdia_start, mdia_end, b"hdlr")?.first() else { return Ok(false) };
        // hdlr payload: version and flags (4), pre_defined (4), handler_type (4).
        if hdlr_start + 12 > hdlr_end { return Ok(false); }
        let mut handler = [0u8; 4];
        file.seek(SeekFrom::Start(hdlr_start + 8)).map_err(fail)?;
        file.read_exact(&mut handler).map_err(fail)?;
        if &handler != b"soun" { return Ok(false); }
    }
    Ok(true)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StagedWorkspaceMediaInput {
    purpose: String,
    file_name: String,
    provenance: Value,
    staged_token: String,
}

/// Imports a download staged in the store (bestdori_fetch_to_resource_stage) as workspace media, its bytes
/// never entering the page. The checks the page makes on media it holds are made here on the file: it must be
/// of a format the purpose takes, found by its content.
#[tauri::command]
pub async fn resource_import_staged_workspace_media(app: tauri::AppHandle, input: StagedWorkspaceMediaInput) -> Result<StoredResourceRecordDto, String> {
    blocking(move || {
        let state = app.state::<ApplicationResourceState>();
        let root = resource_root(&app)?;
        let tokens = [input.staged_token.clone()];
        let imported = (|| {
            let purpose = normalize_user_media_purpose(&input.purpose)?;
            let file_name = normalize_file_name(&input.file_name)?;
            let provenance = normalize_workspace_provenance(&input.provenance)?;
            let staged = state.runtime.lock().map_err(|error| format!("lock resource state failed: {error}"))?
                .staged_downloads.remove(&input.staged_token)
                .ok_or_else(|| "staged download is unavailable".to_string())?;
            if staged.integrity.byte_length == 0 {
                return Err("workspace media is empty".to_string());
            }
            let media_type = detect_media_type(&staged.path)?;
            let class = match purpose.as_str() { "bgm" => "audio/", "mv" => "video/", _ => "image/" };
            let Some(media_type) = media_type.filter(|value| value.starts_with(class)) else {
                return Err(format!("Media validation failed: purpose={purpose}, detected={}, bytes={}.",
                    media_type.unwrap_or("unknown"), staged.integrity.byte_length));
            };
            let existing_matched = blob_matches(&root.join("blobs").join(&staged.integrity.sha256), &staged.integrity);
            let _runtime = state.runtime.lock().map_err(|error| format!("lock resource state failed: {error}"))?;
            let resource_id = format!("workspace/current/chart-media/{purpose}/{}", staged.integrity.sha256.to_ascii_lowercase());
            let descriptor = workspace_media_descriptor(&resource_id, &purpose, &file_name, provenance)?;
            let record = commit_workspace_resource(&root, &workspace_media_root(&app)?, descriptor,
                StagedWorkspaceMedia { path: staged.path, media_type: media_type.to_string(), integrity: staged.integrity,
                    existing_matched },
                &next_identity(state.inner(), "workspace-staged"))?;
            state.records.lock().map_err(|e| e.to_string())?.insert(descriptor_resource_id(&record.descriptor)?, record.clone());
            Ok(record.dto())
        })();
        // Whatever is left of the download (its directory, or the whole file after a failure) goes.
        discard_staged_downloads(&root, state.inner(), &tokens);
        imported
    }).await
}

/// Takes a file the page uploaded through the Android byte channel as the whole content of an import, in place
/// of chunks appended to it.
#[tauri::command]
pub async fn resource_adopt_workspace_media_upload(app: tauri::AppHandle, transaction_id: String, upload_token: String) -> Result<(), String> {
    blocking(move || {
        let state = app.state::<ApplicationResourceState>();
        let path = pending_workspace_import_path(&state, &transaction_id)?;
        crate::move_uploaded_file(&app, &upload_token, &path)
    }).await
}

#[tauri::command]
pub fn resource_abort_workspace_media_import(
    transaction_id: String,
    state: tauri::State<'_, ApplicationResourceState>,
) -> Result<(), String> {
    let pending = state
        .runtime
        .lock()
        .map_err(|error| format!("lock resource state failed: {error}"))?
        .pending_workspace_imports
        .remove(&transaction_id);
    if let Some(pending) = pending {
        if let Some(directory) = pending.path.parent() {
            let _ = fs::remove_dir_all(directory);
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn resource_reconcile_workspace_media(
    app: tauri::AppHandle,
    refs: Vec<ResourceRefDto>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ApplicationResourceState>();
        reconcile_workspace_media(
            &resource_root(&app)?,
            &workspace_media_root(&app)?,
            &crate::resolve_session_cache_root(&app)?,
            refs,
            state.inner(),
        )
    })
    .await
    .map_err(|error| format!("workspace reconciliation task failed: {error}"))?
}

fn reconcile_workspace_media(
    root: &Path,
    workspace: &Path,
    session: &Path,
    refs: Vec<ResourceRefDto>,
    state: &ApplicationResourceState,
) -> Result<(), String> {
    let _guard = state
        .runtime
        .lock()
        .map_err(|error| format!("lock resource state failed: {error}"))?;
    ensure_layout(&root)?;
    ensure_workspace_layout(&workspace)?;
    let mut retained = HashSet::new();
    // Media whose record or file is gone or cut short. Importing the same media again writes both back, so
    // these are reported together, by identity, for the editor to name; any other failure is reported as it is.
    let mut unavailable = Vec::new();
    for reference in refs {
        let resource_id = normalize_resource_id(&reference.id)?;
        if !resource_id.starts_with("workspace/current/chart-media/")
            || !retained.insert(resource_id.clone())
        {
            return Err(
                "workspace reconciliation requires unique current chart-media refs".to_string(),
            );
        }
        if !workspace_record_path(&workspace, &resource_id).exists() {
            unavailable.push(resource_id);
            continue;
        }
        let record = read_workspace_record(&workspace, &resource_id)?;
        if !record_blobs_intact(&root, &record) {
            unavailable.push(resource_id);
            continue;
        }
        verify_workspace_record(&root, &record)?;
    }
    if !unavailable.is_empty() {
        return Err(format!("{WORKSPACE_MEDIA_UNAVAILABLE_PREFIX}{}", unavailable.join(",")));
    }
    // Retain both published project revisions: the backup must remain recoverable
    // even when the editor has already selected new media or another project.
    for name in [crate::CHART_CACHE_FILE_NAME, crate::CHART_CACHE_BACKUP_FILE_NAME] {
        if let Ok(text) = fs::read_to_string(session.join(name)) {
            if let Ok(document) = serde_json::from_str::<Value>(&text) {
                if document.get("format").and_then(Value::as_str) == Some("GarupaEditor.ChartProject") {
                    if let Some(media) = document.get("media").and_then(Value::as_object) {
                        for entry in media.values() {
                            if let Some(id) = entry.pointer("/ref/id").and_then(Value::as_str) {
                                if id.starts_with("workspace/current/chart-media/") { retained.insert(id.to_string()); }
                            }
                        }
                    }
                }
            }
        }
    }
    let previous = read_workspace_index(&workspace)?;
    let mut resource_ids: Vec<String> = retained.into_iter().collect();
    resource_ids.sort();
    write_workspace_index(
        &root,
        &workspace,
        &WorkspaceMediaIndex {
            storage_schema: WORKSPACE_STORAGE_SCHEMA,
            resource_ids: resource_ids.clone(),
        },
        &next_identity(state, "workspace-reconcile"),
    )?;
    for resource_id in previous.resource_ids {
        if !resource_ids.contains(&resource_id) {
            state.records.lock().map_err(|e| e.to_string())?.remove(&resource_id);
            let path = workspace_record_path(&workspace, &resource_id);
            if path.exists() {
                fs::remove_file(path).map_err(|error| {
                    format!("remove unreachable workspace record failed: {error}")
                })?;
            }
        }
    }
    // Autosave only reconciles project references. Global blob/projection GC
    // traverses the entire downloaded library; keep it in the existing explicit
    // collection and shutdown paths, not on every chart save.
    Ok(())
}

#[tauri::command]
pub fn resource_finalize_legacy_media_migration(
    app: tauri::AppHandle,
    migrated_active_refs: Vec<ResourceRefDto>,
    state: tauri::State<'_, ApplicationResourceState>,
) -> Result<LegacyMediaRecoveryStatusDto, String> {
    let _guard = state
        .runtime
        .lock()
        .map_err(|error| format!("lock resource state failed: {error}"))?;
    let root = resource_root(&app)?;
    let workspace = workspace_media_root(&app)?;
    let recovery = legacy_user_media_recovery_root(&app)?;
    ensure_layout(&root)?;
    ensure_workspace_layout(&workspace)?;
    fs::create_dir_all(recovery.join("files"))
        .map_err(|error| format!("create legacy media recovery failed: {error}"))?;
    let manifest_path = recovery.join("manifest.json");
    if manifest_path.exists() {
        let bytes = fs::read(&manifest_path)
            .map_err(|error| format!("read legacy media recovery manifest failed: {error}"))?;
        let value: Value = serde_json::from_slice(&bytes)
            .map_err(|error| format!("parse legacy media recovery manifest failed: {error}"))?;
        return serde_json::from_value(
            value
                .get("status")
                .cloned()
                .ok_or_else(|| "legacy media recovery status is missing".to_string())?,
        )
        .map_err(|error| format!("parse legacy media recovery status failed: {error}"));
    }
    let active: HashSet<String> = migrated_active_refs
        .into_iter()
        .map(|reference| normalize_resource_id(&reference.id))
        .collect::<Result<_, _>>()?;
    let mut index = read_index(&root)?;
    let mut retained_ids = Vec::new();
    let mut removable_ids = Vec::new();
    let mut archived = Vec::new();
    let mut blocked = Vec::new();
    let mut migrated_active_count = 0;
    let mut removed_provider_media_count = 0;
    for resource_id in &index.resource_ids {
        let record = read_record(&root, resource_id)?;
        let origin = record.descriptor.get("origin").and_then(Value::as_str);
        let provider_media = origin == Some("network")
            && record
                .descriptor
                .get("source")
                .and_then(Value::as_object)
                .and_then(|source| source.get("family"))
                .and_then(Value::as_str)
                .is_some_and(|family| family.starts_with("media-"));
        let purpose = record.descriptor.get("purpose").and_then(Value::as_str);
        if origin == Some("user") && !is_protected_user_resource(resource_id, purpose) {
            if active.contains(resource_id) {
                migrated_active_count += 1;
                removable_ids.push(resource_id.clone());
                continue;
            }
            match archive_legacy_user_record(&root, &recovery, resource_id, &record) {
                Ok(entry) => {
                    archived.push(entry);
                    removable_ids.push(resource_id.clone());
                }
                Err(error) => {
                    blocked.push(serde_json::json!({ "resourceId": resource_id, "error": error }));
                    retained_ids.push(resource_id.clone());
                }
            }
        } else if provider_media {
            removed_provider_media_count += 1;
            removable_ids.push(resource_id.clone());
        } else {
            retained_ids.push(resource_id.clone());
        }
    }
    index.resource_ids = retained_ids;
    write_index(
        &root,
        &index,
        &next_identity(state.inner(), "legacy-media-index"),
    )?;
    for resource_id in removable_ids {
        if let Ok(record) = read_record(&root, &resource_id) {
            if let Ok(projection) = projection_resource_path(&root, &record.descriptor) {
                let current = projection.join("current.json");
                if current.exists() {
                    let _ = fs::remove_file(current);
                }
            }
        }
        let path = record_path(&root, &resource_id);
        if path.exists() {
            fs::remove_file(path)
                .map_err(|error| format!("remove migrated legacy media record failed: {error}"))?;
        }
    }
    if blocked.is_empty() {
        let user_library = root.join("library/user");
        if user_library.exists() && !index.resource_ids.iter().any(|id| is_protected_user_resource(id, None)) {
            fs::remove_dir_all(user_library).map_err(|error| {
                format!("remove legacy user library projection failed: {error}")
            })?;
        }
    }
    let status = LegacyMediaRecoveryStatusDto {
        completed: blocked.is_empty(),
        migrated_active_count,
        archived_user_count: archived.len(),
        removed_provider_media_count,
        blocked_count: blocked.len(),
    };
    let manifest = serde_json::to_vec(&serde_json::json!({
        "schemaVersion": 1,
        "status": status,
        "archived": archived,
        "blocked": blocked,
    }))
    .map_err(|error| format!("serialize legacy media recovery manifest failed: {error}"))?;
    atomic_write(
        &root,
        &manifest_path,
        &manifest,
        &next_identity(state.inner(), "legacy-media-recovery"),
    )?;
    collect_garbage_after(&root, &workspace, "legacy-media-recovery");
    Ok(status)
}

#[tauri::command]
pub async fn resource_create_snapshot(app: tauri::AppHandle, slots: HashMap<String, ResourceRefDto>) -> Result<OpenedResourceSnapshotDto, String> {
    blocking(move || {
        let state = app.state::<ApplicationResourceState>();
        resource_create_snapshot_blocking(app.clone(), slots, state)
    }).await
}

fn resource_create_snapshot_blocking(
    app: tauri::AppHandle,
    slots: HashMap<String, ResourceRefDto>,
    state: tauri::State<'_, ApplicationResourceState>,
) -> Result<OpenedResourceSnapshotDto, String> {
    let mut runtime = state
        .runtime
        .lock()
        .map_err(|error| format!("lock resource state failed: {error}"))?;
    if slots.is_empty() {
        return Err("resource snapshot requires at least one selected slot".to_string());
    }
    let root = resource_root(&app)?;
    ensure_layout(&root)?;
    let mut normalized_slots = HashMap::new();
    let mut revisions = HashMap::new();
    let mut files_by_slot = HashMap::new();
    for (slot, reference) in slots {
        let slot = normalize_slot(&slot)?;
        let resource_id = normalize_resource_id(&reference.id)?;
        normalized_slots.insert(
            slot.clone(),
            ResourceRefDto {
                id: resource_id.clone(),
            },
        );
        let workspace = workspace_media_root(&app)?;
        let record = read_cached_record(&root, &workspace, &resource_id, state.inner())?;
        revisions.insert(slot.clone(), record.revision);
        files_by_slot.insert(slot, record.files);
    }
    let snapshot_id = format!("snapshot/{}", next_identity(state.inner(), "snapshot"));
    let snapshot = StoredSnapshot {
        storage_schema: STORAGE_SCHEMA,
        snapshot_id: snapshot_id.clone(),
        slots: normalized_slots,
        revisions,
        files_by_slot,
    };
    let bytes = serde_json::to_vec(&snapshot)
        .map_err(|error| format!("serialize resource snapshot failed: {error}"))?;
    atomic_write(
        &root,
        &snapshot_path(&root, &snapshot_id),
        &bytes,
        &next_identity(state.inner(), "snapshot-write"),
    )?;
    let dto = snapshot.dto();
    runtime.snapshots.insert(snapshot_id, Arc::new(snapshot));
    Ok(dto)
}

#[tauri::command]
pub fn resource_open_snapshot(
    app: tauri::AppHandle,
    snapshot_id: String,
    state: tauri::State<'_, ApplicationResourceState>,
) -> Result<OpenedResourceSnapshotDto, String> {
    let snapshot_id = normalize_snapshot_id(&snapshot_id)?;
    let root = resource_root(&app)?;
    let mut runtime = state.runtime.lock().map_err(|error| format!("lock resource state failed: {error}"))?;
    let snapshot = match runtime.snapshots.get(&snapshot_id) {
        Some(snapshot) => Arc::clone(snapshot),
        None => {
            let snapshot = Arc::new(read_snapshot(&root, &snapshot_id)?);
            runtime.snapshots.insert(snapshot_id.clone(), Arc::clone(&snapshot));
            snapshot
        }
    };
    runtime.released_snapshots.remove(&snapshot_id);
    *runtime.open_snapshots.entry(snapshot_id).or_insert(0) += 1;
    Ok(snapshot.dto())
}

#[tauri::command]
/// The file's bytes as the response body itself: base64 text made the webview decode a whole MV on its main thread.
pub async fn resource_read_snapshot_file(app: tauri::AppHandle, snapshot_id: String, slot: String, logical_path: String) -> Result<tauri::ipc::Response, String> {
    blocking(move || {
        let state = app.state::<ApplicationResourceState>();
        resource_read_snapshot_file_blocking(app.clone(), snapshot_id, slot, logical_path, state)
    }).await
}

/// The bytes as the response body. Not on Android: its webview takes every response through an evaluated script,
/// where binary data is spelled as a number array several times its size; base64 text is the smaller script.
#[cfg(not(target_os = "android"))]
pub(crate) fn binary_response(bytes: Vec<u8>) -> tauri::ipc::Response {
    tauri::ipc::Response::new(bytes)
}

/// The response of a command that had no bytes to give: JSON null.
pub(crate) fn absent_binary_response() -> tauri::ipc::Response {
    tauri::ipc::Response::new("null".to_string())
}

#[cfg(target_os = "android")]
pub(crate) fn binary_response(bytes: Vec<u8>) -> tauri::ipc::Response {
    let mut text = String::with_capacity(bytes.len() / 3 * 4 + 6);
    text.push('"');
    base64::engine::general_purpose::STANDARD.encode_string(bytes, &mut text);
    text.push('"');
    // A JSON string: the base64 alphabet needs no escaping.
    tauri::ipc::Response::new(text)
}

fn resource_read_snapshot_file_blocking(
    app: tauri::AppHandle,
    snapshot_id: String,
    slot: String,
    logical_path: String,
    state: tauri::State<'_, ApplicationResourceState>,
) -> Result<tauri::ipc::Response, String> {
    let file = snapshot_file_record(state.inner(), &snapshot_id, &slot, &logical_path)
        .map_err(SnapshotFileError::into_message)?;
    let bytes = read_resource_blob(&resource_root(&app)?, &file)?;
    Ok(binary_response(bytes))
}

/// Why a file of a snapshot cannot be read: the text a command returns, and the status the snapshot scheme answers.
enum SnapshotFileError {
    BadName(String),
    NotOpen,
    Unavailable,
    NoFile,
    Failed(String),
}

impl SnapshotFileError {
    fn into_message(self) -> String {
        match self {
            Self::BadName(message) | Self::Failed(message) => message,
            Self::NotOpen => "resource snapshot is not open".to_string(),
            Self::Unavailable => "resource snapshot is unavailable".to_string(),
            Self::NoFile => "resource snapshot file is unavailable".to_string(),
        }
    }

    fn into_status(self) -> (u16, String) {
        let status = match self {
            Self::BadName(_) => 400,
            Self::NotOpen | Self::Unavailable => 403,
            Self::NoFile => 404,
            Self::Failed(_) => 500,
        };
        (status, self.into_message())
    }
}

/// The record of one file of a snapshot: only a snapshot some consumer holds open is read, and only the files it
/// froze. The names are checked before the lock is taken.
fn snapshot_file_record(state: &ApplicationResourceState, snapshot_id: &str, slot: &str, logical_path: &str)
    -> Result<StoredResourceFile, SnapshotFileError> {
    let snapshot_id = normalize_snapshot_id(snapshot_id).map_err(SnapshotFileError::BadName)?;
    let slot = normalize_slot(slot).map_err(SnapshotFileError::BadName)?;
    let logical_path = normalize_logical_path(logical_path).map_err(SnapshotFileError::BadName)?;
    let snapshot = {
        let runtime = state.runtime.lock()
            .map_err(|error| SnapshotFileError::Failed(format!("lock resource state failed: {error}")))?;
        if runtime.open_snapshots.get(&snapshot_id).copied().unwrap_or(0) == 0 {
            return Err(SnapshotFileError::NotOpen);
        }
        Arc::clone(runtime.snapshots.get(&snapshot_id).ok_or(SnapshotFileError::Unavailable)?)
    };
    snapshot.files_by_slot.get(&slot)
        .and_then(|files| files.iter().find(|file| file.logical_path == logical_path))
        .cloned()
        .ok_or(SnapshotFileError::NoFile)
}

/// A snapshot file's blob, opened, with its length: a blob whose length is not its record's is refused.
fn open_snapshot_blob(root: &Path, file: &StoredResourceFile) -> Result<(fs::File, u64), SnapshotFileError> {
    let failed = |error: std::io::Error| SnapshotFileError::Failed(format!("read resource blob failed: {error}"));
    let blob = fs::File::open(root.join("blobs").join(&file.blob)).map_err(failed)?;
    let total = blob.metadata().map_err(failed)?.len();
    if total != file.integrity.byte_length {
        return Err(SnapshotFileError::Failed("resource blob length differs from its record".to_string()));
    }
    Ok((blob, total))
}

/// The URI scheme that serves the files of open snapshots: `<scheme>://localhost/<file>` (on Windows and Android
/// `http://<scheme>.localhost/<file>`), where `<file>` is unpadded URL-safe base64 of the JSON array
/// `[snapshotId, slot, logicalPath]`. A webview reads through it what the IPC would deliver as one message: on
/// Android that message is base64 text decoded on the page's main thread.
pub const SNAPSHOT_FILE_SCHEME: &str = "garupa-snapshot";
/// The most bytes one response carries: a response body is held whole in memory, twice on Android.
const SNAPSHOT_FILE_PIECE_LIMIT: u64 = 16 * 1024 * 1024;

pub fn snapshot_file_protocol(
    context: tauri::UriSchemeContext<'_, tauri::Wry>,
    request: tauri::http::Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    let app = context.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (status, headers, body) = match snapshot_file_piece(&app, &request) {
            Ok(piece) => piece,
            Err((status, message)) => (status, Vec::new(), message.into_bytes()),
        };
        // Every answer may be read by the page: its own origin differs from this scheme's.
        let mut response = tauri::http::Response::builder().status(status)
            .header("Access-Control-Allow-Origin", "*")
            .header("Cache-Control", "no-store");
        for (name, value) in headers { response = response.header(name, value); }
        responder.respond(response.body(body).unwrap_or_else(|_| tauri::http::Response::new(Vec::new())));
    });
}

type SnapshotFilePiece = (u16, Vec<(&'static str, String)>, Vec<u8>);

/// The requested part of one file of an open snapshot: `offset` and `length` in the query, or the whole file when
/// it fits one response (the page reads in pieces this way; nothing sends a Range header).
fn snapshot_file_piece(app: &tauri::AppHandle, request: &tauri::http::Request<Vec<u8>>) -> Result<SnapshotFilePiece, (u16, String)> {
    if request.method() != tauri::http::Method::GET {
        return Err((405, "snapshot files are read with GET".to_string()));
    }
    let named: Vec<String> = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(request.uri().path().trim_start_matches('/'))
        .ok()
        .and_then(|json| serde_json::from_slice(&json).ok())
        .ok_or((400, "snapshot file name is malformed".to_string()))?;
    let [snapshot_id, slot, logical_path] = <[String; 3]>::try_from(named)
        .map_err(|_| (400, "snapshot file name is malformed".to_string()))?;
    let state = app.state::<ApplicationResourceState>();
    let file = snapshot_file_record(state.inner(), &snapshot_id, &slot, &logical_path)
        .map_err(SnapshotFileError::into_status)?;
    let root = resource_root(app).map_err(|error| (500, error))?;
    let (mut blob, total) = open_snapshot_blob(&root, &file).map_err(SnapshotFileError::into_status)?;
    let failed = |error: std::io::Error| (500, format!("read resource blob failed: {error}"));
    let (start, length) = snapshot_file_part(request, total)?;
    let mut body = vec![0; length as usize];
    std::io::Seek::seek(&mut blob, std::io::SeekFrom::Start(start)).map_err(failed)?;
    std::io::Read::read_exact(&mut blob, &mut body).map_err(failed)?;
    let headers = vec![
        ("Content-Type", file.media_type.clone()),
        ("Content-Length", length.to_string()),
    ];
    Ok((200, headers, body))
}

/// Which movie container a snapshot file is, "mp4" or "webm", or null when it is neither. The page cannot look
/// for itself without holding the whole movie in memory.
#[tauri::command]
pub async fn resource_inspect_snapshot_movie(app: tauri::AppHandle, snapshot_id: String, slot: String, logical_path: String) -> Result<Option<&'static str>, String> {
    blocking(move || {
        let state = app.state::<ApplicationResourceState>();
        let file = snapshot_file_record(state.inner(), &snapshot_id, &slot, &logical_path)
            .map_err(SnapshotFileError::into_message)?;
        let (mut blob, _) = open_snapshot_blob(&resource_root(&app)?, &file).map_err(SnapshotFileError::into_message)?;
        inspect_movie_container(&mut blob).map_err(|error| format!("read resource blob failed: {error}"))
    }).await
}

/// The same test the simulator applies to a movie it holds as bytes (inspectMovieContainer in
/// simulator/backends/movieValidation.ts), read from the file in pieces. MP4: top-level boxes that tile the file
/// exactly, `ftyp` first with a known major brand, a `moov` and an `mdat`, and a video sample entry's name
/// somewhere in the file. WebM: the EBML magic, "webm" in the first 256 bytes, a video codec id and a Cluster
/// id somewhere in the file.
fn inspect_movie_container(file: &mut (impl std::io::Read + std::io::Seek)) -> std::io::Result<Option<&'static str>> {
    use std::io::SeekFrom;
    let total = file.seek(SeekFrom::End(0))?;
    if total < 16 { return Ok(None); }
    let read_at = |file: &mut dyn ReadSeek, offset: u64, buffer: &mut [u8]| -> std::io::Result<()> {
        file.seek(SeekFrom::Start(offset))?;
        file.read_exact(buffer)
    };
    // Top-level boxes with printable names, none given a 64-bit size of 4 GiB or more, that tile the file exactly.
    let mp4_boxes = {
        let (boxes, complete) = mp4_box_headers(file, 0, total, |found| {
            found.kind.iter().all(|byte| (0x20..=0x7e).contains(byte)) && !(found.large && found.size >> 32 != 0)
        })?;
        complete.then(|| boxes.into_iter().map(|found| found.kind).collect::<Vec<_>>())
    };
    let mut head = [0u8; 256];
    let head_length = total.min(256) as usize;
    read_at(file, 0, &mut head[..head_length])?;
    let head = &head[..head_length];
    let mp4_shape = mp4_boxes.is_some_and(|kinds| kinds.first() == Some(b"ftyp")
        && kinds.iter().any(|kind| kind == b"moov") && kinds.iter().any(|kind| kind == b"mdat"))
        && [b"isom", b"iso2", b"mp41", b"mp42", b"M4V ", b"avc1"].iter().any(|brand| &head[8..12] == *brand);
    let webm_shape = head.starts_with(&[0x1a, 0x45, 0xdf, 0xa3])
        && head.to_ascii_lowercase().windows(4).any(|window| window == b"webm");
    if !mp4_shape && !webm_shape { return Ok(None); }
    // What must appear somewhere in the file: any one of each group.
    let groups: &[&[&[u8]]] = if mp4_shape { &[&[b"avc1", b"hvc1", b"hev1", b"vp09", b"av01"]] }
        else { &[&[b"V_VP8", b"V_VP9", b"V_AV1"], &[&[0x1f, 0x43, 0xb6, 0x75]]] };
    let mut found = vec![false; groups.len()];
    // Each piece is searched with the last bytes of the one before it, so a name across the boundary is seen.
    const OVERLAP: usize = 4;
    let mut buffer = vec![0u8; OVERLAP + 1024 * 1024];
    let mut carried = 0;
    file.seek(SeekFrom::Start(0))?;
    loop {
        let read = file.read(&mut buffer[carried..])?;
        if read == 0 { break; }
        let filled = carried + read;
        for (group, found) in groups.iter().zip(found.iter_mut()) {
            *found = *found || group.iter().any(|name| buffer[..filled].windows(name.len()).any(|window| window == *name));
        }
        if found.iter().all(|found| *found) { break; }
        carried = filled.min(OVERLAP);
        buffer.copy_within(filled - carried..filled, 0);
    }
    Ok(found.iter().all(|found| *found).then_some(if mp4_shape { "mp4" } else { "webm" }))
}

trait ReadSeek: std::io::Read + std::io::Seek {}
impl<T: std::io::Read + std::io::Seek> ReadSeek for T {}

/// Which bytes of a file of `total` bytes a request asks for: the first byte and the count.
fn snapshot_file_part(request: &tauri::http::Request<Vec<u8>>, total: u64) -> Result<(u64, u64), (u16, String)> {
    let query = request.uri().query().unwrap_or_default();
    if query.is_empty() {
        return if total <= SNAPSHOT_FILE_PIECE_LIMIT { Ok((0, total)) }
            else { Err((400, "a file this large is read in parts".to_string())) };
    }
    let number = |name: &str| query.split('&')
        .find_map(|pair| pair.strip_prefix(name).and_then(|rest| rest.strip_prefix('=')))
        .and_then(|digits| digits.parse::<u64>().ok());
    match (number("offset"), number("length")) {
        (Some(offset), Some(length)) if length > 0 && length <= SNAPSHOT_FILE_PIECE_LIMIT
            && offset.checked_add(length).is_some_and(|end| end <= total) => Ok((offset, length)),
        _ => Err((400, "snapshot file part is outside the file or over the piece limit".to_string())),
    }
}

#[tauri::command]
pub fn resource_release_snapshot(
    app: tauri::AppHandle,
    snapshot_id: String,
    state: tauri::State<'_, ApplicationResourceState>,
) -> Result<(), String> {
    let snapshot_id = normalize_snapshot_id(&snapshot_id)?;
    let remove_snapshot = {
        let mut runtime = state
            .runtime
            .lock()
            .map_err(|error| format!("lock resource state failed: {error}"))?;
        let remove = release_snapshot_runtime(&mut runtime, &snapshot_id)?;
        if remove { runtime.snapshots.remove(&snapshot_id); }
        remove
    };
    if remove_snapshot {
        let root = resource_root(&app)?;
        let path = snapshot_path(&root, &snapshot_id);
        // Garbage collection runs at shutdown/removal, not for each read lease.
        if path.exists() {
            fs::remove_file(path)
                .map_err(|error| format!("remove released resource snapshot failed: {error}"))?;
        }
    }
    Ok(())
}

fn release_snapshot_runtime(
    runtime: &mut ResourceRuntimeState,
    snapshot_id: &str,
) -> Result<bool, String> {
    let Some(count) = runtime.open_snapshots.get_mut(snapshot_id) else {
        return if runtime.released_snapshots.contains(snapshot_id) {
            Ok(false)
        } else {
            Err("resource snapshot was not opened".to_string())
        };
    };
    *count -= 1;
    if *count == 0 {
        runtime.open_snapshots.remove(snapshot_id);
        runtime.released_snapshots.insert(snapshot_id.to_string());
        Ok(true)
    } else {
        Ok(false)
    }
}

#[tauri::command]
pub fn resource_verify(app: tauri::AppHandle, reference: ResourceRefDto) -> Result<Value, String> {
    let root = resource_root(&app)?;
    let workspace = workspace_media_root(&app)?;
    let resource_id = normalize_resource_id(&reference.id)?;
    let record = read_any_record(&root, &workspace, &resource_id)?;
    verify_any_record(&root, &record)?;
    Ok(record.descriptor)
}

#[tauri::command]
pub async fn resource_remove(app: tauri::AppHandle, reference: ResourceRefDto) -> Result<(), String> {
    blocking(move || {
        let state = app.state::<ApplicationResourceState>();
        resource_remove_blocking(app.clone(), reference, state)
    }).await
}

fn resource_remove_blocking(
    app: tauri::AppHandle,
    reference: ResourceRefDto,
    state: tauri::State<'_, ApplicationResourceState>,
) -> Result<(), String> {
    let _guard = state
        .runtime
        .lock()
        .map_err(|error| format!("lock resource state failed: {error}"))?;
    let resource_id = normalize_resource_id(&reference.id)?;
    state.records.lock().map_err(|e| e.to_string())?.remove(&resource_id);
    if resource_id.starts_with("builtin/") {
        return Err("builtin resources cannot be removed".to_string());
    }
    let root = resource_root(&app)?;
    if resource_id.starts_with("workspace/current/chart-media/") {
        let workspace = workspace_media_root(&app)?;
        let path = workspace_record_path(&workspace, &resource_id);
        if path.exists() {
            fs::remove_file(path)
                .map_err(|error| format!("remove workspace media record failed: {error}"))?;
        }
        let mut index = read_workspace_index(&workspace)?;
        index.resource_ids.retain(|id| id != &resource_id);
        write_workspace_index(
            &root,
            &workspace,
            &index,
            &next_identity(state.inner(), "workspace-remove"),
        )?;
        collect_garbage_after(&root, &workspace, "workspace-remove");
        return Ok(());
    }
    remove_resource_at(&root, &resource_id, &next_identity(state.inner(), "remove"))
}

fn remove_resource_at(root: &Path, resource_id: &str, transaction_id: &str) -> Result<(), String> {
    let record = read_record(root, resource_id).ok();
    let path = record_path(root, resource_id);
    if path.exists() {
        fs::remove_file(path).map_err(|error| format!("remove resource record failed: {error}"))?;
    }
    let projection = match record {
        Some(record) => Some(projection_resource_path(root, &record.descriptor)?),
        None => resource_id
            .strip_prefix("user/cards/")
            .and_then(|card_id| projection_resource_path(root, &fallback_custom_card_descriptor(card_id)).ok()),
    };
    if let Some(projection) = projection {
        let current = projection.join("current.json");
        if current.exists() {
            fs::remove_file(current)
                .map_err(|error| format!("remove projection current pointer failed: {error}"))?;
        }
    }
    let mut index = read_index(root)?;
    index.resource_ids.retain(|id| id != resource_id);
    write_index(root, &index, transaction_id)
}

#[tauri::command]
pub async fn resource_collect_garbage(app: tauri::AppHandle) -> Result<(), String> {
    blocking(move || {
        let state = app.state::<ApplicationResourceState>();
        resource_collect_garbage_blocking(app.clone(), state)
    }).await
}

fn resource_collect_garbage_blocking(
    app: tauri::AppHandle,
    state: tauri::State<'_, ApplicationResourceState>,
) -> Result<(), String> {
    let _guard = state
        .runtime
        .lock()
        .map_err(|error| format!("lock resource state failed: {error}"))?;
    let root = resource_root(&app)?;
    let workspace = workspace_media_root(&app)?;
    collect_garbage_paths(&root, &workspace)
}

/// Copies the current project's media into a session backup: the workspace media index and records into
/// `<backup>/project-media/`, and every blob they name into `<backup>/blobs/` (a hard link where the volume allows,
/// otherwise a copy). A new project drops these records and garbage collection then deletes their blobs, so a
/// backup without them keeps a chart whose media is gone. Runs under the resource lock, so no collection or import
/// runs meanwhile.
pub(crate) fn backup_workspace_media(app: &tauri::AppHandle, backup: &Path) -> Result<(), String> {
    let state = app.state::<ApplicationResourceState>();
    let _guard = state
        .runtime
        .lock()
        .map_err(|error| format!("lock resource state failed: {error}"))?;
    copy_workspace_media(&resource_root(app)?, &workspace_media_root(app)?, backup)
}

fn copy_workspace_media(root: &Path, workspace: &Path, backup: &Path) -> Result<(), String> {
    let target = backup.join(WORKSPACE_MEDIA_DIRECTORY);
    let blobs = backup.join("blobs");
    for directory in [target.join("records"), blobs.clone()] {
        fs::create_dir_all(&directory).map_err(|error| format!("create media backup directory failed: {error}"))?;
    }
    let index = read_workspace_index(workspace)?;
    fs::copy(workspace.join(INDEX_FILE), target.join(INDEX_FILE))
        .map_err(|error| format!("back up workspace media index failed: {error}"))?;
    // The backup is the way out of a start that cannot restore its session, so what is already lost or damaged is
    // noted and passed over instead of failing it. (Garbage collection stops at a damaged record instead: it must
    // delete nothing it cannot account for.) Only failing to keep what is there fails the backup.
    for resource_id in &index.resource_ids {
        let source = workspace_record_path(workspace, resource_id);
        if !source.exists() {
            continue;
        }
        fs::copy(&source, workspace_record_path(&target, resource_id))
            .map_err(|error| format!("back up workspace media record {resource_id} failed: {error}"))?;
        let record = match read_workspace_record(workspace, resource_id) {
            Ok(record) => record,
            Err(error) => {
                crate::application_log::record("warn", "session.backup-record-unreadable", serde_json::json!({
                    "resourceId": resource_id, "error": error,
                    "note": "the record file is kept as it is; the media files it names are unknown and not kept" }));
                continue;
            }
        };
        for file in record.files {
            let (from, to) = (root.join("blobs").join(&file.blob), blobs.join(&file.blob));
            if to.exists() || fs::hard_link(&from, &to).is_ok() {
                continue;
            }
            match fs::copy(&from, &to) {
                Ok(_) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    crate::application_log::record("warn", "session.backup-media-missing",
                        serde_json::json!({ "resourceId": resource_id, "blob": file.blob }));
                }
                Err(error) => return Err(format!("back up media file {} failed: {error}", file.blob)),
            }
        }
    }
    Ok(())
}

fn archive_legacy_user_record(
    root: &Path,
    recovery: &Path,
    resource_id: &str,
    record: &StoredResourceRecord,
) -> Result<Value, String> {
    verify_record(root, record)?;
    let target_root = recovery.join("files").join(digest_text(resource_id));
    for file in &record.files {
        let target = target_root.join(&file.logical_path);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("create legacy recovery parent failed: {error}"))?;
        }
        if target.exists() {
            continue;
        }
        let blob = root.join("blobs").join(&file.blob);
        if fs::hard_link(&blob, &target).is_err() {
            fs::copy(&blob, &target)
                .map_err(|error| format!("copy legacy recovery media failed: {error}"))?;
        }
    }
    Ok(serde_json::json!({
        "resourceId": resource_id,
        "purpose": record.descriptor.get("purpose").cloned().unwrap_or(Value::Null),
        "fileName": record.descriptor.get("fileName").cloned().unwrap_or(Value::Null),
        "files": record.files.iter().map(|file| serde_json::json!({
            "logicalPath": file.logical_path,
            "byteLength": file.integrity.byte_length,
            "sha256": file.integrity.sha256,
        })).collect::<Vec<_>>(),
    }))
}

/// Collection after an operation that has already done its work (removing a media record, closing, a migration): a
/// collection that stops (an unreadable record still owns blobs nobody can name) is logged, not reported as the
/// operation failing. The blobs wait for a later collection.
fn collect_garbage_after(root: &Path, workspace: &Path, operation: &str) {
    if let Err(error) = collect_garbage_paths(root, workspace) {
        crate::application_log::record("warn", "resources.gc.stopped",
            serde_json::json!({"operation": operation, "error": error}));
    }
}

fn collect_garbage_paths(root: &Path, workspace: &Path) -> Result<(), String> {
    ensure_layout(root)?;
    ensure_workspace_layout(workspace)?;
    let mut retained = HashSet::new();
    // A record that exists but cannot be read still owns its blobs; deleting them as orphans would turn a
    // recoverable record into lost data, so collection stops instead. A record whose file is gone owns nothing.
    for resource_id in read_index(root)?.resource_ids {
        match read_record(root, &resource_id) {
            Ok(record) => retained.extend(record.files.into_iter().map(|file| file.blob)),
            Err(_) if !record_path(root, &resource_id).exists() => {}
            Err(error) => return Err(format!("garbage collection stopped at unreadable record {resource_id}: {error}")),
        }
    }
    for resource_id in read_workspace_index(workspace)?.resource_ids {
        match read_workspace_record(workspace, &resource_id) {
            Ok(record) => retained.extend(record.files.into_iter().map(|file| file.blob)),
            Err(_) if !workspace_record_path(workspace, &resource_id).exists() => {}
            Err(error) => return Err(format!("garbage collection stopped at unreadable record {resource_id}: {error}")),
        }
    }
    for entry in fs::read_dir(root.join("snapshots"))
        .map_err(|error| format!("read snapshots directory failed: {error}"))?
    {
        let path = entry
            .map_err(|error| format!("read snapshot directory entry failed: {error}"))?
            .path();
        if !path.is_file() {
            continue;
        }
        // A lease released meanwhile removes its snapshot file: gone is not unreadable.
        let bytes = match fs::read(&path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(format!("garbage collection stopped at unreadable snapshot: {error}")),
        };
        let snapshot = serde_json::from_slice::<StoredSnapshot>(&bytes)
            .map_err(|error| format!("garbage collection stopped at unreadable snapshot: {error}"))?;
        for files in snapshot.files_by_slot.into_values() {
            retained.extend(files.into_iter().map(|file| file.blob));
        }
    }
    for entry in fs::read_dir(root.join("blobs"))
        .map_err(|error| format!("read blobs directory failed: {error}"))?
    {
        let path = entry
            .map_err(|error| format!("read blob directory entry failed: {error}"))?
            .path();
        let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
            continue;
        };
        if path.is_file() && !retained.contains(name) {
            fs::remove_file(path)
                .map_err(|error| format!("remove orphan resource blob failed: {error}"))?;
        }
    }
    remove_projection_mirrors(&root.join("library"))
}

/// Removes the file mirrors earlier versions kept beside each placement's pointer (`revisions/<digest>/files`).
fn remove_projection_mirrors(directory: &Path) -> Result<(), String> {
    if !directory.exists() {
        return Ok(());
    }
    for entry in fs::read_dir(directory)
        .map_err(|error| format!("read projection directory failed: {error}"))?
    {
        let path = entry
            .map_err(|error| format!("read projection entry failed: {error}"))?
            .path();
        if !path.is_dir() {
            continue;
        }
        if path.file_name().and_then(|value| value.to_str()) == Some("revisions") {
            fs::remove_dir_all(&path)
                .map_err(|error| format!("remove projection file mirror failed: {error}"))?;
        } else {
            remove_projection_mirrors(&path)?;
        }
    }
    Ok(())
}

/// Media already written to a file in the transactions directory, with what its content was observed to be.
struct StagedWorkspaceMedia {
    path: PathBuf,
    media_type: String,
    integrity: ObservedIntegrityDto,
    /// Whether the blob store already held these bytes, checked before the resource lock was taken (hashing a large
    /// MV takes seconds, and every snapshot read waits for the lock).
    existing_matched: bool,
}

/// Publishes one staged media file as a workspace record. The file is moved into the blob store, not copied.
fn commit_workspace_resource(
    root: &Path,
    workspace: &Path,
    mut descriptor: Value,
    staged: StagedWorkspaceMedia,
    transaction_id: &str,
) -> Result<StoredResourceRecord, String> {
    ensure_layout(root)?;
    ensure_workspace_layout(workspace)?;
    let resource_id = descriptor_resource_id(&descriptor)?;
    if !resource_id.starts_with("workspace/current/chart-media/") || staged.integrity.byte_length == 0 {
        return Err(
            "workspace media transaction requires one current chart-media identity and file"
                .to_string(),
        );
    }
    let transaction = root.join("transactions").join(transaction_id);
    fs::create_dir_all(&transaction)
        .map_err(|error| format!("create workspace transaction failed: {error}"))?;
    let result = (|| {
        let media_type = normalize_media_type(&staged.media_type)?;
        let blob_path = root.join("blobs").join(&staged.integrity.sha256);
        publish_checked_resource_blob(&staged.path, &blob_path, &staged.integrity, staged.existing_matched)?;
        let mut stored_files = vec![StoredResourceFile {
            logical_path: "workspace-media.bin".to_string(),
            media_type,
            blob: staged.integrity.sha256.clone(),
            integrity: staged.integrity,
        }];
        stored_files.sort_by(|left, right| left.logical_path.cmp(&right.logical_path));
        let revision = record_revision(&resource_id, &stored_files);
        let public_files: Vec<ResourceFileRecordDto> = file_record_dtos(&stored_files);
        let descriptor_object = descriptor
            .as_object_mut()
            .ok_or_else(|| "workspace descriptor must be an object".to_string())?;
        descriptor_object.insert(
            "availability".to_string(),
            Value::String("installed".to_string()),
        );
        descriptor_object.insert(
            "files".to_string(),
            serde_json::to_value(&public_files)
                .map_err(|error| format!("serialize workspace file records failed: {error}"))?,
        );
        let record = StoredResourceRecord {
            storage_schema: WORKSPACE_STORAGE_SCHEMA,
            revision,
            descriptor,
            files: stored_files,
        };
        verify_workspace_record(root, &record)?;
        let encoded = serde_json::to_vec(&record)
            .map_err(|error| format!("serialize workspace record failed: {error}"))?;
        atomic_write(
            root,
            &workspace_record_path(workspace, &resource_id),
            &encoded,
            transaction_id,
        )?;
        let mut index = read_workspace_index(workspace)?;
        if !index.resource_ids.iter().any(|id| id == &resource_id) {
            index.resource_ids.push(resource_id);
            index.resource_ids.sort();
        }
        write_workspace_index(root, workspace, &index, transaction_id)?;
        Ok(record)
    })();
    let _ = fs::remove_dir_all(&transaction);
    result
}

fn commit_resource(
    root: &Path,
    mut descriptor: Value,
    files: Vec<InstallFile>,
    transaction_id: &str,
) -> Result<StoredResourceRecord, String> {
    ensure_layout(root)?;
    let resource_id = descriptor_resource_id(&descriptor)?;
    let projection_root = projection_resource_path(root, &descriptor)?;
    if files.is_empty() {
        return Err("resource transaction requires at least one file".to_string());
    }
    let transaction = root.join("transactions").join(transaction_id);
    fs::create_dir_all(&transaction)
        .map_err(|error| format!("create resource transaction failed: {error}"))?;
    let result = (|| {
        let mut seen = HashSet::new();
        let mut stored_files = Vec::new();
        for (index, file) in files.into_iter().enumerate() {
            let logical_path = normalize_logical_path(&file.logical_path)?;
            let collision_key = logical_path.to_lowercase();
            if !seen.insert(collision_key) {
                return Err(format!(
                    "duplicate or case-colliding resource package path: {logical_path}"
                ));
            }
            let media_type = normalize_media_type(&file.media_type)?;
            let (temp_path, integrity) = match file.content {
                InstallContent::Bytes(bytes) => {
                    let temp_path = transaction.join(format!("file-{index}"));
                    write_synced(&temp_path, &bytes)?;
                    (temp_path, observe_bytes(&bytes))
                }
                InstallContent::Staged(staged) => (staged.path, staged.integrity),
                InstallContent::ExistingBlob(integrity) => {
                    stored_files.push(StoredResourceFile {
                        logical_path,
                        media_type,
                        blob: integrity.sha256.clone(),
                        integrity,
                    });
                    continue;
                }
            };
            if integrity.byte_length == 0 {
                return Err(format!("resource file is empty: {logical_path}"));
            }
            let blob_path = root.join("blobs").join(&integrity.sha256);
            publish_resource_blob(&temp_path, &blob_path, &integrity)?;
            stored_files.push(StoredResourceFile {
                logical_path,
                media_type,
                blob: integrity.sha256.clone(),
                integrity,
            });
        }
        stored_files.sort_by(|left, right| left.logical_path.cmp(&right.logical_path));
        let revision = record_revision(&resource_id, &stored_files);
        let public_files: Vec<ResourceFileRecordDto> = file_record_dtos(&stored_files);
        let descriptor_object = descriptor
            .as_object_mut()
            .ok_or_else(|| "resource descriptor must be an object".to_string())?;
        let availability =
            if descriptor_object.get("origin").and_then(Value::as_str) == Some("builtin") {
                "builtin-ready"
            } else {
                "installed"
            };
        descriptor_object.insert(
            "availability".to_string(),
            Value::String(availability.to_string()),
        );
        descriptor_object.insert(
            "files".to_string(),
            serde_json::to_value(&public_files)
                .map_err(|error| format!("serialize resource file records failed: {error}"))?,
        );
        let record = StoredResourceRecord {
            storage_schema: STORAGE_SCHEMA,
            revision: revision.clone(),
            descriptor,
            files: stored_files,
        };
        let bytes = serde_json::to_vec(&record)
            .map_err(|error| format!("serialize resource record failed: {error}"))?;
        atomic_write(
            root,
            &record_path(root, &resource_id),
            &bytes,
            transaction_id,
        )?;
        publish_projection(
            root,
            &projection_root,
            &resource_id,
            &revision,
            transaction_id,
        )?;
        let mut index = read_index(root)?;
        if !index.resource_ids.iter().any(|id| id == &resource_id) {
            index.resource_ids.push(resource_id);
            index.resource_ids.sort();
        }
        write_index(root, &index, transaction_id)?;
        Ok(record)
    })();
    let _ = fs::remove_dir_all(&transaction);
    result
}

fn read_record(root: &Path, resource_id: &str) -> Result<StoredResourceRecord, String> {
    read_stored_record(&record_path(root, resource_id), resource_id, STORAGE_SCHEMA, "resource",
        "resource record identity or storage schema is invalid")
}

fn read_workspace_record(
    workspace: &Path,
    resource_id: &str,
) -> Result<StoredResourceRecord, String> {
    read_stored_record(&workspace_record_path(workspace, resource_id), resource_id, WORKSPACE_STORAGE_SCHEMA,
        "workspace media", "workspace media record identity or schema is invalid")
}

/// A record file, accepted only when it is of `schema`, names `resource_id` and carries the revision its files give.
fn read_stored_record(
    path: &Path,
    resource_id: &str,
    schema: u32,
    label: &str,
    invalid: &str,
) -> Result<StoredResourceRecord, String> {
    let bytes = fs::read(path).map_err(|error| format!("read {label} record failed: {error}"))?;
    let record: StoredResourceRecord = serde_json::from_slice(&bytes)
        .map_err(|error| format!("parse {label} record failed: {error}"))?;
    if record.storage_schema != schema
        || descriptor_resource_id(&record.descriptor)? != resource_id
        || record.revision != record_revision(resource_id, &record.files)
    {
        return Err(invalid.to_string());
    }
    Ok(record)
}

fn read_cached_record(root: &Path, workspace: &Path, id: &str, state: &ApplicationResourceState) -> Result<StoredResourceRecord, String> {
    let mut records = state.records.lock().map_err(|e| e.to_string())?;
    if let Some(record) = records.get(id) { return Ok(record.clone()); }
    let record = read_any_record(root, workspace, id)?;
    records.insert(id.to_string(), record.clone());
    Ok(record)
}

fn read_any_record(
    root: &Path,
    workspace: &Path,
    resource_id: &str,
) -> Result<StoredResourceRecord, String> {
    if resource_id.starts_with("workspace/current/chart-media/") {
        read_workspace_record(workspace, resource_id)
    } else {
        read_record(root, resource_id)
    }
}

fn verify_any_record(root: &Path, record: &StoredResourceRecord) -> Result<(), String> {
    if record.descriptor.get("origin").and_then(Value::as_str) == Some("workspace") {
        verify_workspace_record(root, record)
    } else {
        verify_record(root, record)
    }
}

fn verify_workspace_record(root: &Path, record: &StoredResourceRecord) -> Result<(), String> {
    if record.storage_schema != WORKSPACE_STORAGE_SCHEMA
        || record.descriptor.get("origin").and_then(Value::as_str) != Some("workspace")
        || record.descriptor.get("logicalPlacement").is_some()
        || record.files.len() != 1
    {
        return Err("workspace media record shape is invalid".to_string());
    }
    let resource_id = descriptor_resource_id(&record.descriptor)?;
    let purpose = record
        .descriptor
        .get("purpose")
        .and_then(Value::as_str)
        .ok_or_else(|| "workspace media purpose is missing".to_string())?;
    // Media imported before the custom background was renamed keeps its
    // stage-backdrop identity; new imports use illust-background.
    if purpose != "stage-backdrop" {
        normalize_user_media_purpose(purpose)?;
    }
    normalize_workspace_provenance(
        record
            .descriptor
            .get("provenance")
            .ok_or_else(|| "workspace media provenance is missing".to_string())?,
    )?;
    let expected_prefix = format!("workspace/current/chart-media/{purpose}/");
    let digest = resource_id
        .strip_prefix(&expected_prefix)
        .ok_or_else(|| "workspace media record identity is invalid".to_string())?;
    if digest != record.files[0].integrity.sha256.to_ascii_lowercase() {
        return Err("workspace media identity does not match content digest".to_string());
    }
    verify_record_files(root, record)
}

fn verify_record(root: &Path, record: &StoredResourceRecord) -> Result<(), String> {
    if record.files.is_empty() {
        return Err("stored resource record has no files".to_string());
    }
    projection_resource_path(root, &record.descriptor)?;
    verify_record_files(root, record)
}

fn verify_record_files(root: &Path, record: &StoredResourceRecord) -> Result<(), String> {
    let mut seen = HashSet::new();
    for file in &record.files {
        normalize_logical_path(&file.logical_path)?;
        if !seen.insert(file.logical_path.to_lowercase()) {
            return Err(format!(
                "stored resource record duplicates {}",
                file.logical_path
            ));
        }
        if !blob_intact(root, file) {
            return Err(format!("stored resource file {} is missing or truncated", file.logical_path));
        }
    }
    Ok(())
}

/// Length only: this runs on every autosave reconciliation, where hashing whole media files is too slow.
fn blob_intact(root: &Path, file: &StoredResourceFile) -> bool {
    fs::metadata(root.join("blobs").join(&file.blob)).map(|metadata| metadata.len()).ok()
        == Some(file.integrity.byte_length)
}

fn record_blobs_intact(root: &Path, record: &StoredResourceRecord) -> bool {
    record.files.iter().all(|file| blob_intact(root, file))
}

fn read_resource_blob(root: &Path, file: &StoredResourceFile) -> Result<Vec<u8>, String> {
    let path = root.join("blobs").join(&file.blob);
    fs::read(path).map_err(|error| format!("read resource blob failed: {error}"))
}

fn publish_resource_blob(temp: &Path, target: &Path, expected: &ObservedIntegrityDto) -> Result<(), String> {
    if blob_matches(target, expected) {
        return fs::remove_file(temp).map_err(|error| format!("remove duplicate resource blob failed: {error}"));
    }
    // Absent, or present with other content (a damaged blob): the verified bytes replace it.
    fs::rename(temp, target).map_err(|error| format!("publish resource blob failed: {error}"))
}

/// publish_resource_blob for a blob compared before the lock was taken: under the lock only that it is still there
/// at its length is confirmed. A blob collected meanwhile (or one that did not match) is replaced by the staged file.
fn publish_checked_resource_blob(temp: &Path, target: &Path, expected: &ObservedIntegrityDto, existing_matched: bool)
    -> Result<(), String> {
    let still_there = existing_matched
        && fs::metadata(target).map(|metadata| metadata.len() == expected.byte_length).unwrap_or(false);
    if still_there {
        return fs::remove_file(temp).map_err(|error| format!("remove duplicate resource blob failed: {error}"));
    }
    fs::rename(temp, target).map_err(|error| format!("publish resource blob failed: {error}"))
}

fn blob_matches(path: &Path, expected: &ObservedIntegrityDto) -> bool {
    let Ok(mut file) = fs::File::open(path) else { return false };
    if file.metadata().map(|metadata| metadata.len()).ok() != Some(expected.byte_length) {
        return false;
    }
    let mut hasher = Sha256::new();
    std::io::copy(&mut file, &mut hasher).is_ok()
        && format!("{:X}", hasher.finalize()).eq_ignore_ascii_case(&expected.sha256)
}

/// The length and digest of a file read in pieces (never held whole in memory), flushed to disk on the way.
fn observe_synced_file(path: &Path) -> Result<ObservedIntegrityDto, String> {
    // Opened for writing as well: Windows refuses to flush a file through a read-only handle.
    let mut file = fs::OpenOptions::new().read(true).write(true).open(path)
        .map_err(|error| format!("read staged resource file failed: {error}"))?;
    let mut hasher = Sha256::new();
    let byte_length = std::io::copy(&mut file, &mut hasher)
        .map_err(|error| format!("read staged resource file failed: {error}"))?;
    file.sync_all().map_err(|error| format!("flush staged resource file failed: {error}"))?;
    Ok(ObservedIntegrityDto { byte_length, sha256: format!("{:X}", hasher.finalize()) })
}

fn observe_bytes(bytes: &[u8]) -> ObservedIntegrityDto {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    ObservedIntegrityDto {
        byte_length: bytes.len() as u64,
        sha256: format!("{:X}", hasher.finalize()),
    }
}

fn record_revision(resource_id: &str, files: &[StoredResourceFile]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(resource_id.as_bytes());
    hasher.update([0]);
    for file in files {
        hasher.update(file.logical_path.as_bytes());
        hasher.update([0]);
        hasher.update(file.media_type.as_bytes());
        hasher.update([0]);
        hasher.update(file.integrity.byte_length.to_le_bytes());
        hasher.update(file.integrity.sha256.as_bytes());
        hasher.update([0]);
    }
    format!("record/{:X}", hasher.finalize())
}

fn projection_resource_path(root: &Path, descriptor: &Value) -> Result<PathBuf, String> {
    let origin = descriptor
        .get("origin")
        .and_then(Value::as_str)
        .ok_or_else(|| "resource descriptor is missing origin".to_string())?;
    let placement = descriptor
        .get("logicalPlacement")
        .and_then(Value::as_object)
        .ok_or_else(|| "resource descriptor is missing logicalPlacement".to_string())?;
    let provider = normalize_segment(
        placement
            .get("provider")
            .and_then(Value::as_str)
            .unwrap_or_default(),
        "logical placement provider",
    )?;
    let server = match placement.get("server") {
        Some(Value::String(value)) => Some(normalize_segment(value, "logical placement server")?),
        Some(Value::Null) => None,
        _ => return Err("logical placement server must be string or null".to_string()),
    };
    let canonical_path = normalize_logical_path(
        placement
            .get("canonicalPath")
            .and_then(Value::as_str)
            .unwrap_or_default(),
    )?;
    let identity_class = placement
        .get("identityClass")
        .and_then(Value::as_str)
        .ok_or_else(|| "logical placement identityClass is missing".to_string())?;
    let mut path = root.join("library");
    match origin {
        "builtin"
            if provider == "application"
                && server.is_none()
                && identity_class == "application-builtin" =>
        {
            path.push("builtin");
        }
        "network" if identity_class == "provider-package" || identity_class == "provider-media" => {
            let source = descriptor
                .get("source")
                .and_then(Value::as_object)
                .ok_or_else(|| "network descriptor source is missing".to_string())?;
            if source.get("provider").and_then(Value::as_str) != Some(provider.as_str())
                || source.get("server").and_then(Value::as_str) != server.as_deref()
            {
                return Err("network source and logical placement disagree".to_string());
            }
            path.push(&provider);
            path.push(
                server.ok_or_else(|| "network logical placement requires server".to_string())?,
            );
        }
        "user" if provider == "user" && server.is_none() && identity_class == "user-media" => {
            path.push("user");
        }
        _ => return Err("resource origin and logical placement are incompatible".to_string()),
    }
    for part in canonical_path.split('/') {
        path.push(part);
    }
    Ok(path)
}

/// Points a resource's logical placement at its current revision. The files are read from `blobs` only: the
/// placement keeps no copy of them (Android forbids the hard links a copy-free mirror would need, so every file was
/// stored twice).
fn publish_projection(
    root: &Path,
    projection_root: &Path,
    resource_id: &str,
    revision: &str,
    transaction_id: &str,
) -> Result<(), String> {
    let pointer = serde_json::to_vec(&serde_json::json!({
        "storageSchema": STORAGE_SCHEMA,
        "resourceId": resource_id,
        "revision": revision,
    }))
    .map_err(|error| format!("serialize projection current pointer failed: {error}"))?;
    // Keep an unchanged pointer instead of publishing the same bytes again for every resource on startup.
    let pointer_path = projection_root.join("current.json");
    if fs::read(&pointer_path).is_ok_and(|current| current == pointer) {
        return Ok(());
    }
    atomic_write(
        root,
        &pointer_path,
        &pointer,
        &format!("projection-{transaction_id}"),
    )
}

fn resource_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let mut root = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("resolve app data directory failed: {error}"))?;
    root.push(RESOURCE_DIRECTORY);
    Ok(root)
}

#[tauri::command]
/// The thumbnail's bytes in the form of `binary_response`, or null when there is none.
pub async fn resource_read_skin_thumbnail(app: tauri::AppHandle, key: String) -> Result<tauri::ipc::Response, String> {
    blocking(move || {
        resource_read_skin_thumbnail_blocking(app, key)
    }).await
}

fn resource_read_skin_thumbnail_blocking(
    app: tauri::AppHandle,
    key: String,
) -> Result<tauri::ipc::Response, String> {
    let path = resource_root(&app)?
        .join("derived/skin-thumbnails")
        .join(format!("{}.png", digest_text(&key)));
    match fs::read(path) {
        Ok(bytes) => Ok(binary_response(bytes)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(absent_binary_response()),
        Err(error) => Err(format!("read skin thumbnail failed: {error}")),
    }
}

#[tauri::command]
pub async fn resource_write_skin_thumbnail(app: tauri::AppHandle, key: String, base64_data: Option<String>, upload_token: Option<String>) -> Result<(), String> {
    blocking(move || {
        let bytes = crate::sent_bytes(&app, base64_data.as_deref(), upload_token.as_deref())
            .map_err(|error| format!("decode skin thumbnail failed: {error}"))?;
        let state = app.state::<ApplicationResourceState>();
        resource_write_skin_thumbnail_blocking(app.clone(), state, key, bytes)
    }).await
}

/// The thumbnail as the request body itself, its key (UTF-8, as base64) in a header. For webviews whose IPC
/// carries a binary body (every platform but Android, which uses resource_write_skin_thumbnail).
#[tauri::command]
pub async fn resource_write_skin_thumbnail_bytes(app: tauri::AppHandle, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("skin thumbnail bytes require a binary body".to_string());
    };
    let key = request.headers().get("x-thumbnail-key")
        .and_then(|value| base64::engine::general_purpose::STANDARD.decode(value.as_bytes()).ok())
        .and_then(|key| String::from_utf8(key).ok())
        .ok_or_else(|| "skin thumbnail bytes require a key".to_string())?;
    let bytes = bytes.clone();
    blocking(move || {
        let state = app.state::<ApplicationResourceState>();
        resource_write_skin_thumbnail_blocking(app.clone(), state, key, bytes)
    }).await
}

fn resource_write_skin_thumbnail_blocking(
    app: tauri::AppHandle,
    state: tauri::State<'_, ApplicationResourceState>,
    key: String,
    bytes: Vec<u8>,
) -> Result<(), String> {
    let root = resource_root(&app)?;
    let path = root
        .join("derived/skin-thumbnails")
        .join(format!("{}.png", digest_text(&key)));
    atomic_write(
        &root,
        &path,
        &bytes,
        &next_identity(state.inner(), "skin-thumbnail"),
    )
}

fn legacy_user_media_recovery_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let mut root = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("resolve recovery app data directory failed: {error}"))?;
    root.push("recovery");
    root.push("legacy-user-media-v1");
    Ok(root)
}

fn workspace_media_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let mut root = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("resolve workspace app data directory failed: {error}"))?;
    root.push("cache");
    root.push("session");
    root.push(WORKSPACE_MEDIA_DIRECTORY);
    Ok(root)
}

fn ensure_workspace_layout(workspace: &Path) -> Result<(), String> {
    fs::create_dir_all(workspace.join("records"))
        .map_err(|error| format!("create workspace media layout failed: {error}"))?;
    if !workspace.join(INDEX_FILE).exists() {
        let bytes = serde_json::to_vec(&WorkspaceMediaIndex::default())
            .map_err(|error| format!("serialize workspace index failed: {error}"))?;
        write_synced(&workspace.join(INDEX_FILE), &bytes)?;
    }
    Ok(())
}

fn ensure_layout(root: &Path) -> Result<(), String> {
    ensure_layout_without_index(root)?;
    if !root.join(INDEX_FILE).exists() {
        write_index(root, &ResourceIndex::default(), "initialize")?;
    }
    Ok(())
}

fn read_index(root: &Path) -> Result<ResourceIndex, String> {
    ensure_layout_without_index(root)?;
    let path = root.join(INDEX_FILE);
    if !path.exists() {
        return Ok(ResourceIndex::default());
    }
    let bytes = fs::read(path).map_err(|error| format!("read resource index failed: {error}"))?;
    let index: ResourceIndex = serde_json::from_slice(&bytes)
        .map_err(|error| format!("parse resource index failed: {error}"))?;
    if index.storage_schema != STORAGE_SCHEMA {
        return Err("unsupported resource storage schema".to_string());
    }
    Ok(index)
}

fn read_workspace_index(workspace: &Path) -> Result<WorkspaceMediaIndex, String> {
    ensure_workspace_layout(workspace)?;
    let bytes = fs::read(workspace.join(INDEX_FILE))
        .map_err(|error| format!("read workspace media index failed: {error}"))?;
    let index: WorkspaceMediaIndex = serde_json::from_slice(&bytes)
        .map_err(|error| format!("parse workspace media index failed: {error}"))?;
    if index.storage_schema != WORKSPACE_STORAGE_SCHEMA {
        return Err("unsupported workspace media schema".to_string());
    }
    Ok(index)
}

fn write_workspace_index(
    root: &Path,
    workspace: &Path,
    index: &WorkspaceMediaIndex,
    identity: &str,
) -> Result<(), String> {
    let bytes = serde_json::to_vec(index)
        .map_err(|error| format!("serialize workspace media index failed: {error}"))?;
    atomic_write(root, &workspace.join(INDEX_FILE), &bytes, identity)
}

fn write_index(root: &Path, index: &ResourceIndex, identity: &str) -> Result<(), String> {
    let bytes = serde_json::to_vec(index)
        .map_err(|error| format!("serialize resource index failed: {error}"))?;
    atomic_write(root, &root.join(INDEX_FILE), &bytes, identity)
}

fn ensure_layout_without_index(root: &Path) -> Result<(), String> {
    fs::create_dir_all(root).map_err(|error| format!("create resource root failed: {error}"))?;
    for name in [
        "catalogs",
        "records",
        "blobs",
        "snapshots",
        "transactions",
        "library",
    ] {
        fs::create_dir_all(root.join(name))
            .map_err(|error| format!("create resource {name} directory failed: {error}"))?;
    }
    Ok(())
}

fn atomic_write(root: &Path, target: &Path, bytes: &[u8], identity: &str) -> Result<(), String> {
    let transaction = root.join("transactions").join(format!("write-{identity}"));
    fs::create_dir_all(&transaction)
        .map_err(|error| format!("create atomic write transaction failed: {error}"))?;
    let temp = transaction.join("payload.tmp");
    write_synced(&temp, bytes)?;
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("create atomic write target directory failed: {error}"))?;
    }
    // rename replaces an existing target in one step on every supported platform, so the target is never
    // absent: staging the previous file aside first would lose it if the process died between the two renames.
    let published = fs::rename(&temp, target)
        .map_err(|error| format!("publish atomic resource record failed: {error}"));
    let _ = fs::remove_dir_all(transaction);
    published
}

fn write_synced(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("create resource file parent failed: {error}"))?;
    }
    let mut file =
        fs::File::create(path).map_err(|error| format!("create resource file failed: {error}"))?;
    file.write_all(bytes)
        .map_err(|error| format!("write resource file failed: {error}"))?;
    file.sync_all()
        .map_err(|error| format!("sync resource file failed: {error}"))
}

fn record_path(root: &Path, resource_id: &str) -> PathBuf {
    root.join("records")
        .join(format!("{}.json", digest_text(resource_id)))
}

fn workspace_record_path(workspace: &Path, resource_id: &str) -> PathBuf {
    workspace
        .join("records")
        .join(format!("{}.json", digest_text(resource_id)))
}

fn snapshot_path(root: &Path, snapshot_id: &str) -> PathBuf {
    root.join("snapshots")
        .join(format!("{}.json", digest_text(snapshot_id)))
}

fn read_snapshot(root: &Path, snapshot_id: &str) -> Result<StoredSnapshot, String> {
    let bytes = fs::read(snapshot_path(root, snapshot_id))
        .map_err(|error| format!("read resource snapshot failed: {error}"))?;
    let snapshot: StoredSnapshot = serde_json::from_slice(&bytes)
        .map_err(|error| format!("parse resource snapshot failed: {error}"))?;
    if snapshot.storage_schema != STORAGE_SCHEMA || snapshot.snapshot_id != snapshot_id {
        return Err("resource snapshot identity or storage schema is invalid".to_string());
    }
    Ok(snapshot)
}

fn descriptor_resource_id(descriptor: &Value) -> Result<String, String> {
    let id = descriptor
        .get("ref")
        .and_then(Value::as_object)
        .and_then(|reference| reference.get("id"))
        .and_then(Value::as_str)
        .ok_or_else(|| "resource descriptor is missing ref.id".to_string())?;
    normalize_resource_id(id)
}

fn normalize_resource_id(value: &str) -> Result<String, String> {
    let trimmed = value.trim();
    let valid_prefix = trimmed.starts_with("builtin/")
        || trimmed.starts_with("bestdori/")
        || trimmed.starts_with("official-music/")
        || trimmed.starts_with("workspace/")
        || trimmed.starts_with("user/");
    if !valid_prefix || trimmed.contains("//") || trimmed.len() > 1024 {
        return Err("resource id is invalid".to_string());
    }
    if !trimmed.chars().all(|ch| {
        ch.is_ascii_alphanumeric()
            || matches!(
                ch,
                '.' | '_'
                    | '~'
                    | '!'
                    | '$'
                    | '&'
                    | '\''
                    | '('
                    | ')'
                    | '*'
                    | '+'
                    | ','
                    | ';'
                    | '='
                    | ':'
                    | '@'
                    | '%'
                    | '/'
                    | '-'
            )
    }) {
        return Err("resource id contains unsupported characters".to_string());
    }
    Ok(trimmed.to_string())
}

fn normalize_snapshot_id(value: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if !trimmed.starts_with("snapshot/")
        || trimmed.contains("//")
        || !trimmed
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '/' | '_' | '-'))
    {
        return Err("resource snapshot id is invalid".to_string());
    }
    Ok(trimmed.to_string())
}

fn normalize_segment(value: &str, label: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.is_empty()
        || !trimmed
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-'))
    {
        return Err(format!("{label} contains unsupported characters"));
    }
    Ok(trimmed.to_string())
}

fn normalize_slot(value: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.is_empty()
        || trimmed.len() > 256
        || !trimmed
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-' | ':' | '/'))
    {
        return Err("resource slot is invalid".to_string());
    }
    Ok(trimmed.to_string())
}

fn normalize_logical_path(value: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.contains('\\') || trimmed.nfc().collect::<String>() != trimmed
    {
        return Err("resource logical path is invalid or not NFC-normalized".to_string());
    }
    let path = Path::new(trimmed);
    if path.is_absolute()
        || path
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err(
            "resource logical path must contain only normal relative components".to_string(),
        );
    }
    for part in trimmed.split('/') {
        let upper = part
            .split('.')
            .next()
            .unwrap_or_default()
            .to_ascii_uppercase();
        if part.is_empty()
            || part.ends_with('.')
            || part.ends_with(' ')
            || matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || (upper.len() == 4
                && (upper.starts_with("COM") || upper.starts_with("LPT"))
                && upper[3..]
                    .parse::<u8>()
                    .is_ok_and(|number| (1..=9).contains(&number)))
        {
            return Err("resource logical path contains a reserved segment".to_string());
        }
    }
    Ok(trimmed.to_string())
}

fn normalize_user_media_purpose(value: &str) -> Result<String, String> {
    match value {
        "bgm" | "cover" | "mv" | "illust-background" => Ok(value.to_string()),
        _ => Err("user media purpose is not allowed".to_string()),
    }
}

fn normalize_workspace_provenance(value: &Value) -> Result<Value, String> {
    let object = value
        .as_object()
        .ok_or_else(|| "workspace provenance must be an object".to_string())?;
    match object.get("kind").and_then(Value::as_str) {
        Some("user-upload") if object.len() == 1 => {
            Ok(serde_json::json!({ "kind": "user-upload" }))
        }
        Some("network") if object.len() == 2 => {
            let source_id = object
                .get("sourceRef")
                .and_then(Value::as_object)
                .and_then(|reference| reference.get("id"))
                .and_then(Value::as_str)
                .ok_or_else(|| "workspace network provenance requires sourceRef.id".to_string())?;
            let source_id = normalize_resource_id(source_id)?;
            if !source_id.starts_with("bestdori/") {
                return Err("workspace network provenance must identify Bestdori".to_string());
            }
            Ok(serde_json::json!({ "kind": "network", "sourceRef": { "id": source_id } }))
        }
        _ => Err("workspace provenance shape is invalid".to_string()),
    }
}

fn workspace_media_descriptor(
    resource_id: &str,
    purpose: &str,
    file_name: &str,
    provenance: Value,
) -> Result<Value, String> {
    let kind = match purpose {
        "bgm" => "audio",
        "mv" => "video",
        "cover" | "illust-background" => "image",
        _ => return Err("workspace media purpose is invalid".to_string()),
    };
    Ok(serde_json::json!({
        "ref": { "id": normalize_resource_id(resource_id)? },
        "origin": "workspace",
        "kind": kind,
        "title": file_name,
        "availability": "installed",
        "files": null,
        "catalogObservedAt": null,
        "purpose": purpose,
        "fileName": file_name,
        "provenance": normalize_workspace_provenance(&provenance)?,
    }))
}

fn user_purpose_directory(purpose: &str) -> &'static str {
    match purpose {
        "bgm" => "sound/custom",
        "cover" => "musicjacket/custom",
        "mv" => "movie/custom",
        _ => "stage/custom",
    }
}

fn normalize_file_name(value: &str) -> Result<String, String> {
    let normalized = normalize_logical_path(value)?;
    if normalized.contains('/') {
        return Err("user media filename cannot contain directories".to_string());
    }
    Ok(normalized)
}

fn normalize_media_type(value: &str) -> Result<String, String> {
    let trimmed = value.trim().to_ascii_lowercase();
    if trimmed.is_empty()
        || trimmed.len() > 255
        || !trimmed
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '/' | '.' | '+' | '-' | '_'))
    {
        return Err("resource media type is invalid".to_string());
    }
    Ok(trimmed)
}

fn digest_text(value: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(value.as_bytes());
    format!("{:X}", hasher.finalize())
}

fn next_identity(state: &ApplicationResourceState, label: &str) -> String {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let sequence = state.sequence.fetch_add(1, Ordering::Relaxed);
    format!("{label}-{now:x}-{sequence:x}")
}

fn migrate_storage_schema_v1(root: &Path, state: &ApplicationResourceState) -> Result<(), String> {
    let index_path = root.join(INDEX_FILE);
    if !index_path.exists() {
        write_index(
            root,
            &ResourceIndex::default(),
            &next_identity(state, "schema-initialize"),
        )?;
        return Ok(());
    }
    let index_bytes = fs::read(&index_path)
        .map_err(|error| format!("read legacy resource index failed: {error}"))?;
    let index_value: Value = serde_json::from_slice(&index_bytes)
        .map_err(|error| format!("parse legacy resource index failed: {error}"))?;
    let schema = index_value
        .get("storageSchema")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    if schema == STORAGE_SCHEMA as u64 {
        return Ok(());
    }
    if schema != 1 {
        return Err("unsupported resource storage schema".to_string());
    }
    let resource_ids = index_value
        .get("resourceIds")
        .and_then(Value::as_array)
        .ok_or_else(|| "legacy resource index has no resourceIds".to_string())?
        .iter()
        .map(|value| {
            value
                .as_str()
                .ok_or_else(|| "legacy resource id is invalid".to_string())
        })
        .collect::<Result<Vec<_>, _>>()?;
    for resource_id in &resource_ids {
        let resource_id = normalize_resource_id(resource_id)?;
        let path = record_path(root, &resource_id);
        let bytes = fs::read(&path)
            .map_err(|error| format!("read legacy resource record failed: {error}"))?;
        let legacy: LegacyStoredResourceRecordV1 = serde_json::from_slice(&bytes)
            .map_err(|error| format!("parse legacy resource record failed: {error}"))?;
        if legacy.storage_schema != 1 || descriptor_resource_id(&legacy.descriptor)? != resource_id
        {
            return Err("legacy resource record identity is invalid".to_string());
        }
        let mut descriptor = legacy.descriptor;
        install_inferred_logical_placement(&mut descriptor, &resource_id)?;
        let mut files = legacy.files;
        files.sort_by(|left, right| left.logical_path.cmp(&right.logical_path));
        let revision = record_revision(&resource_id, &files);
        let record = StoredResourceRecord {
            storage_schema: STORAGE_SCHEMA,
            revision: revision.clone(),
            descriptor,
            files,
        };
        let encoded = serde_json::to_vec(&record)
            .map_err(|error| format!("serialize migrated resource record failed: {error}"))?;
        atomic_write(
            root,
            &path,
            &encoded,
            &next_identity(state, "schema-record"),
        )?;
        // The shared startup recovery rebuilds valid projections after all records migrate.
    }
    let migrated = ResourceIndex {
        storage_schema: STORAGE_SCHEMA,
        resource_ids: resource_ids.into_iter().map(str::to_string).collect(),
    };
    write_index(root, &migrated, &next_identity(state, "schema-index"))?;
    let report = serde_json::to_vec(&serde_json::json!({
        "fromStorageSchema": 1,
        "toStorageSchema": STORAGE_SCHEMA,
        "resourceCount": migrated.resource_ids.len(),
    }))
    .map_err(|error| format!("serialize schema migration report failed: {error}"))?;
    atomic_write(
        root,
        &root.join("storage-migration.json"),
        &report,
        &next_identity(state, "schema-report"),
    )
}

fn install_inferred_logical_placement(
    descriptor: &mut Value,
    resource_id: &str,
) -> Result<(), String> {
    let object = descriptor
        .as_object_mut()
        .ok_or_else(|| "legacy descriptor is not an object".to_string())?;
    if object.contains_key("logicalPlacement") {
        return Ok(());
    }
    let origin = object
        .get("origin")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let placement = match origin {
        "builtin" => serde_json::json!({
            "provider": "application",
            "server": null,
            "canonicalPath": format!("application/{}", resource_id.trim_start_matches("builtin/")),
            "identityClass": "application-builtin",
        }),
        "network" => {
            let source = object
                .get("source")
                .and_then(Value::as_object)
                .ok_or_else(|| "legacy network source is unavailable".to_string())?;
            let provider = source
                .get("provider")
                .and_then(Value::as_str)
                .unwrap_or("bestdori");
            let server = source.get("server").and_then(Value::as_str).unwrap_or("jp");
            let family = source
                .get("family")
                .and_then(Value::as_str)
                .unwrap_or("unknown");
            let native_id = source
                .get("nativeId")
                .and_then(Value::as_str)
                .unwrap_or("unknown");
            let canonical = legacy_network_canonical_path(family, native_id, resource_id);
            serde_json::json!({
                "provider": provider,
                "server": server,
                "canonicalPath": canonical,
                "identityClass": if family.starts_with("media-") { "provider-media" } else { "provider-package" },
            })
        }
        "user" => {
            let purpose = object
                .get("purpose")
                .and_then(Value::as_str)
                .unwrap_or("stage-backdrop");
            serde_json::json!({
                "provider": "user",
                "server": null,
                "canonicalPath": format!("{}/{}", user_purpose_directory(purpose), resource_id.trim_start_matches("user/media/")),
                "identityClass": "user-media",
            })
        }
        _ => return Err("legacy descriptor origin is invalid".to_string()),
    };
    object.insert("logicalPlacement".to_string(), placement);
    Ok(())
}

/// Where a Bestdori skin or sound package of `family` sits under its server; None for any other family.
fn package_family_logical_path(family: &str, native_id: &str) -> Option<String> {
    match family {
        "noteskin" | "fieldskin" | "bgskin" | "judgeskin" | "tapeffect" | "stageskin" => {
            Some(format!("ingameskin/{family}/{native_id}"))
        }
        "tapseskin" => Some(format!("sound/tapseskin/{native_id}")),
        "sound-common" => Some("sound/common".to_string()),
        _ => None,
    }
}

fn legacy_network_canonical_path(family: &str, native_id: &str, resource_id: &str) -> String {
    if let Some(path) = package_family_logical_path(family, native_id) {
        return path;
    }
    match family {
        "media-bgm" => format!("legacy-media/bgm/{}", digest_text(resource_id)),
        "media-cover" => format!("legacy-media/cover/{}", digest_text(resource_id)),
        "media-mv" => format!("legacy-media/mv/{}", digest_text(resource_id)),
        "media-stage-backdrop" => format!("legacy-media/stage/{}", digest_text(resource_id)),
        _ => format!("legacy-package/{}/{}", family, digest_text(resource_id)),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LegacyMigrationReport {
    storage_schema: u32,
    completed_at_unix_milliseconds: u128,
    imported: Vec<String>,
    skipped: Vec<String>,
}

fn migrate_resource_ids_to_logical(
    root: &Path,
    state: &ApplicationResourceState,
) -> Result<(), String> {
    let mut index = read_index(root)?;
    let mut migrated = Vec::new();
    let mut skipped = Vec::new();
    let old_ids = index.resource_ids.clone();
    for old_id in old_ids {
        let record = match read_record(root, &old_id) {
            Ok(record) => record,
            Err(error) => {
                skipped.push(format!("{old_id}: {error}"));
                continue;
            }
        };
        let Some(new_id) = canonical_record_resource_id(&record.descriptor, &old_id) else {
            if old_id.starts_with("bestdori/") {
                skipped.push(old_id);
            }
            continue;
        };
        if new_id == old_id {
            continue;
        }
        if record_path(root, &new_id).exists() {
            skipped.push(format!("{old_id}: target exists"));
            continue;
        }
        let old_projection = projection_resource_path(root, &record.descriptor).ok();
        let mut descriptor = record.descriptor;
        descriptor["ref"]["id"] = Value::String(new_id.clone());
        install_logical_placement_for_canonical_id(&mut descriptor, &new_id)?;
        let revision = record_revision(&new_id, &record.files);
        let migrated_record = StoredResourceRecord {
            storage_schema: STORAGE_SCHEMA,
            revision: revision.clone(),
            descriptor,
            files: record.files,
        };
        let encoded = serde_json::to_vec(&migrated_record)
            .map_err(|error| format!("serialize identity-migrated record failed: {error}"))?;
        atomic_write(
            root,
            &record_path(root, &new_id),
            &encoded,
            &next_identity(state, "identity-record"),
        )?;
        // Startup projection recovery owns file validation and defers damaged packages for repair.
        let old_path = record_path(root, &old_id);
        if old_path.exists() {
            fs::remove_file(old_path)
                .map_err(|error| format!("remove old identity record failed: {error}"))?;
        }
        if let Some(old_projection) = old_projection {
            let current = old_projection.join("current.json");
            if current.exists() {
                let _ = fs::remove_file(current);
            }
        }
        index.resource_ids.retain(|id| id != &old_id);
        index.resource_ids.push(new_id.clone());
        migrated.push(format!("{old_id} -> {new_id}"));
    }
    index.resource_ids.sort();
    index.resource_ids.dedup();
    write_index(root, &index, &next_identity(state, "identity-index"))?;
    let report = serde_json::to_vec(&serde_json::json!({
        "storageSchema": STORAGE_SCHEMA,
        "migrated": migrated,
        "skipped": skipped,
    }))
    .map_err(|error| format!("serialize identity migration report failed: {error}"))?;
    atomic_write(
        root,
        &root.join("identity-migration.json"),
        &report,
        &next_identity(state, "identity-report"),
    )
}

fn canonical_record_resource_id(descriptor: &Value, old_id: &str) -> Option<String> {
    if !old_id.starts_with("bestdori/") {
        return Some(old_id.to_string());
    }
    let source = descriptor.get("source")?.as_object()?;
    let provider = source.get("provider")?.as_str()?;
    let server = source.get("server")?.as_str()?;
    if provider != "bestdori" {
        return None;
    }
    let family = source.get("family")?.as_str()?;
    let native = source.get("nativeId")?.as_str()?;
    let logical = match package_family_logical_path(family, native) {
        Some(path) => path,
        None if family.starts_with("media-") => {
            logical_path_from_bestdori_asset_url(source.get("assetBaseUrl")?.as_str()?, server)?
        }
        None => return None,
    };
    Some(format!("bestdori/{server}/{logical}"))
}

fn logical_path_from_bestdori_asset_url(value: &str, server: &str) -> Option<String> {
    let prefix = format!("https://bestdori.com/assets/{server}/");
    let path = value.strip_prefix(&prefix)?.split(['?', '#']).next()?;
    let mut parts: Vec<String> = path.split('/').map(str::to_string).collect();
    if parts.len() < 2
        || parts
            .iter()
            .any(|part| part.is_empty() || part == "." || part == "..")
    {
        return None;
    }
    let package = parts.len() - 2;
    if let Some(value) = parts[package].strip_suffix("_rip") {
        parts[package] = value.to_string();
    }
    Some(parts.join("/"))
}

fn install_logical_placement_for_canonical_id(
    descriptor: &mut Value,
    resource_id: &str,
) -> Result<(), String> {
    let object = descriptor
        .as_object_mut()
        .ok_or_else(|| "resource descriptor must be object".to_string())?;
    let source = object
        .get("source")
        .and_then(Value::as_object)
        .ok_or_else(|| "network source missing".to_string())?;
    let server = source
        .get("server")
        .and_then(Value::as_str)
        .ok_or_else(|| "network server missing".to_string())?;
    let prefix = format!("bestdori/{server}/");
    let canonical = resource_id
        .strip_prefix(&prefix)
        .ok_or_else(|| "canonical resource id/server mismatch".to_string())?;
    object.insert("logicalPlacement".to_string(), serde_json::json!({
        "provider": "bestdori",
        "server": server,
        "canonicalPath": canonical,
        "identityClass": if source.get("family").and_then(Value::as_str).is_some_and(|value| value.starts_with("media-")) { "provider-media" } else { "provider-package" },
    }));
    Ok(())
}

fn migrate_legacy_bestdori_cache(
    app: &tauri::AppHandle,
    resource_root: &Path,
    state: &ApplicationResourceState,
) -> Result<(), String> {
    let marker = resource_root.join("migration.json");
    if marker.exists() {
        return Ok(());
    }
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("resolve app data directory for migration failed: {error}"))?;
    let candidates = [
        (app_data.join("assets/game/noteskin"), "noteskin"),
        (app_data.join("assets/game/fieldskin"), "fieldskin"),
        (app_data.join("assets/game/bgskin"), "bgskin"),
        (app_data.join("assets/game/judgeskin"), "judgeskin"),
        (app_data.join("assets/sound/tapseskin"), "tapseskin"),
        (app_data.join("assets/sound/common_rip"), "sound-common"),
    ];
    let mut report = LegacyMigrationReport {
        storage_schema: STORAGE_SCHEMA,
        completed_at_unix_milliseconds: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis(),
        imported: Vec::new(),
        skipped: Vec::new(),
    };
    for (directory, family) in candidates {
        if !directory.exists() {
            continue;
        }
        let entries = match fs::read_dir(&directory) {
            Ok(entries) => entries,
            Err(error) => {
                report
                    .skipped
                    .push(format!("{}: {error}", directory.to_string_lossy()));
                continue;
            }
        };
        for entry in entries {
            let entry = match entry {
                Ok(entry) => entry,
                Err(error) => {
                    report.skipped.push(format!("{family}: {error}"));
                    continue;
                }
            };
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            let Some((server, native_id)) = parse_legacy_package_name(&name, family) else {
                report.skipped.push(format!(
                    "{family}/{name}: ambiguous legacy package identity"
                ));
                continue;
            };
            let logical_path = legacy_network_canonical_path(family, &native_id, "legacy-import");
            let resource_id = format!("bestdori/{server}/{logical_path}");
            if record_path(resource_root, &resource_id).exists() {
                continue;
            }
            match import_legacy_package(
                resource_root,
                &path,
                &resource_id,
                &server,
                family,
                &native_id,
                &next_identity(state, "legacy"),
            ) {
                Ok(()) => report.imported.push(resource_id),
                Err(error) => report.skipped.push(format!("{family}/{name}: {error}")),
            }
        }
    }
    let bytes = serde_json::to_vec(&report)
        .map_err(|error| format!("serialize resource migration report failed: {error}"))?;
    atomic_write(
        resource_root,
        &marker,
        &bytes,
        &next_identity(state, "migration-report"),
    )
}

fn parse_legacy_package_name(name: &str, family: &str) -> Option<(String, String)> {
    for server in ["jp", "en", "tw", "cn", "kr"] {
        let prefix = format!("{server}-{family}-");
        if let Some(native_id) = name.strip_prefix(&prefix) {
            if !native_id.is_empty()
                && native_id
                    .chars()
                    .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-'))
            {
                return Some((server.to_string(), native_id.to_string()));
            }
        }
    }
    None
}

fn import_legacy_package(
    resource_root: &Path,
    package_root: &Path,
    resource_id: &str,
    server: &str,
    family: &str,
    native_id: &str,
    transaction_id: &str,
) -> Result<(), String> {
    let canonical_root = package_root
        .canonicalize()
        .map_err(|error| format!("canonicalize legacy package failed: {error}"))?;
    let mut files = Vec::new();
    collect_legacy_files(&canonical_root, &canonical_root, &mut files)?;
    if files.is_empty() {
        return Err("legacy package has no importable files".to_string());
    }
    let (section, manifest_section) = if family == "tapseskin" || family == "sound-common" {
        ("sound", "sound")
    } else {
        ("ingameskin", "ingameskin")
    };
    let remote_family = if family == "sound-common" {
        "common"
    } else {
        family
    };
    let asset_suffix = if family == "sound-common" {
        "common_rip".to_string()
    } else {
        format!("{native_id}_rip")
    };
    let manifest_name = if family == "sound-common" {
        "common".to_string()
    } else {
        native_id.to_string()
    };
    let logical_path = legacy_network_canonical_path(family, native_id, resource_id);
    let descriptor = serde_json::json!({
        "ref": { "id": resource_id },
        "origin": "network",
        "kind": "package",
        "title": native_id,
        "availability": "installed",
        "files": null,
        "catalogObservedAt": null,
        "source": {
            "provider": "bestdori",
            "server": server,
            "family": family,
            "nativeId": native_id,
            "manifestUrl": format!("https://bestdori.com/api/explorer/{server}/assets/{manifest_section}/{remote_family}/{manifest_name}.json"),
            "assetBaseUrl": format!("https://bestdori.com/assets/{server}/{section}/{remote_family}/{asset_suffix}"),
        },
        "logicalPlacement": {
            "provider": "bestdori",
            "server": server,
            "canonicalPath": logical_path,
            "identityClass": "provider-package"
        }
    });
    commit_resource(resource_root, descriptor, files, transaction_id)?;
    Ok(())
}

fn collect_legacy_files(
    package_root: &Path,
    directory: &Path,
    output: &mut Vec<InstallFile>,
) -> Result<(), String> {
    for entry in fs::read_dir(directory)
        .map_err(|error| format!("read legacy package directory failed: {error}"))?
    {
        let entry = entry.map_err(|error| format!("read legacy package entry failed: {error}"))?;
        let file_type = entry
            .file_type()
            .map_err(|error| format!("read legacy package file type failed: {error}"))?;
        if file_type.is_symlink() {
            return Err("legacy package contains a symbolic link".to_string());
        }
        let path = entry.path();
        if file_type.is_dir() {
            collect_legacy_files(package_root, &path, output)?;
            continue;
        }
        if !file_type.is_file() || entry.file_name() == ".manifest.json" {
            continue;
        }
        let canonical = path
            .canonicalize()
            .map_err(|error| format!("canonicalize legacy package file failed: {error}"))?;
        if !canonical.starts_with(package_root) {
            return Err("legacy package file escapes its package root".to_string());
        }
        let logical_path = canonical
            .strip_prefix(package_root)
            .map_err(|error| format!("derive legacy package path failed: {error}"))?
            .to_string_lossy()
            .replace('\\', "/");
        let logical_path = normalize_logical_path(&logical_path)?;
        let bytes = fs::read(&canonical)
            .map_err(|error| format!("read legacy package file failed: {error}"))?;
        if bytes.is_empty() {
            return Err(format!("legacy package file is empty: {logical_path}"));
        }
        output.push(InstallFile {
            media_type: media_type_for_legacy_path(&logical_path).to_string(),
            logical_path,
            content: InstallContent::Bytes(bytes),
        });
    }
    Ok(())
}

fn media_type_for_legacy_path(path: &str) -> &'static str {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".mp3") {
        "audio/mpeg"
    } else if lower.ends_with(".mp4") {
        "video/mp4"
    } else if lower.ends_with(".webm") {
        "video/webm"
    } else if lower.ends_with(".json")
        || lower.ends_with(".bundle")
        || lower.ends_with(".asset")
        || lower.ends_with(".sprites")
    {
        "application/json"
    } else {
        "application/octet-stream"
    }
}

fn remove_directory_contents(directory: &Path) -> Result<(), String> {
    fs::create_dir_all(directory)
        .map_err(|error| format!("create cleanup directory failed: {error}"))?;
    for entry in fs::read_dir(directory)
        .map_err(|error| format!("read cleanup directory failed: {error}"))?
    {
        let path = entry
            .map_err(|error| format!("read cleanup entry failed: {error}"))?
            .path();
        if path.is_dir() {
            fs::remove_dir_all(path)
                .map_err(|error| format!("remove stale resource directory failed: {error}"))?;
        } else {
            fs::remove_file(path)
                .map_err(|error| format!("remove stale resource file failed: {error}"))?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod projection_tests {
    use super::*;

    #[test]
    fn removes_file_mirrors_and_keeps_pointers() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let library = std::env::temp_dir().join(format!("garupa-projection-{}-{nanos}", std::process::id()));
        let placement = library.join("official").join("jp").join("songs").join("001");
        let mirror = placement.join("revisions").join("abc").join("files").join("bgm.mp3");
        fs::create_dir_all(mirror.parent().unwrap()).unwrap();
        fs::write(&mirror, b"audio").unwrap();
        fs::write(placement.join("current.json"), b"{}").unwrap();

        remove_projection_mirrors(&library).unwrap();

        assert!(!placement.join("revisions").exists());
        assert!(placement.join("current.json").exists());
        fs::remove_dir_all(&library).unwrap();
    }
}

#[cfg(test)]
mod storage_safety_tests {
    use super::*;

    fn scratch(label: &str) -> PathBuf {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let root = std::env::temp_dir().join(format!("garupa-{label}-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    fn atomic_write_replaces_an_existing_target() {
        let root = scratch("atomic");
        let target = root.join("index.json");
        atomic_write(&root, &target, b"first", "a").unwrap();
        atomic_write(&root, &target, b"second", "b").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"second");
        assert!(!root.join("transactions").join("write-b").exists());
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn publishing_a_blob_repairs_damaged_content_and_keeps_intact_content() {
        let root = scratch("blob");
        let integrity = observe_bytes(b"payload");
        let target = root.join(&integrity.sha256);
        let temp = root.join("temp");

        fs::write(&target, b"damaged").unwrap();
        fs::write(&temp, b"payload").unwrap();
        publish_resource_blob(&temp, &target, &integrity).unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"payload");

        fs::write(&temp, b"payload").unwrap();
        publish_resource_blob(&temp, &target, &integrity).unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"payload");
        assert!(!temp.exists());
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn reconciliation_names_media_whose_file_is_gone_and_passes_once_it_is_back() {
        let root = scratch("reconcile");
        let (workspace, session) = (root.join("workspace"), root.join("session"));
        let state = ApplicationResourceState::default();
        let import = |bytes: &[u8], purpose: &str, transaction: &str| {
            let id = format!("workspace/current/chart-media/{purpose}/{}", observe_bytes(bytes).sha256.to_ascii_lowercase());
            let descriptor = workspace_media_descriptor(&id, purpose, "file.bin", serde_json::json!({ "kind": "user-upload" })).unwrap();
            let path = root.join("transactions").join(format!("staged-{transaction}"));
            write_synced(&path, bytes).unwrap();
            let integrity = observe_synced_file(&path).unwrap();
            assert!(integrity == observe_bytes(bytes));
            commit_workspace_resource(&root, &workspace, descriptor,
                StagedWorkspaceMedia { path: path.clone(), media_type: "image/png".to_string(),
                    existing_matched: blob_matches(&root.join("blobs").join(&integrity.sha256), &integrity), integrity },
                transaction).unwrap();
            assert!(!path.exists());
            id
        };
        let cover = import(b"cover", "cover", "a");
        let audio = import(b"audio", "bgm", "b");
        let refs = || vec![ResourceRefDto { id: cover.clone() }, ResourceRefDto { id: audio.clone() }];
        reconcile_workspace_media(&root, &workspace, &session, refs(), &state).unwrap();

        fs::remove_file(root.join("blobs").join(observe_bytes(b"cover").sha256)).unwrap();
        let error = reconcile_workspace_media(&root, &workspace, &session, refs(), &state).unwrap_err();
        assert_eq!(error, format!("{WORKSPACE_MEDIA_UNAVAILABLE_PREFIX}{cover}"));

        import(b"cover", "cover", "c");
        reconcile_workspace_media(&root, &workspace, &session, refs(), &state).unwrap();
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn a_session_backup_keeps_the_project_media_through_garbage_collection() {
        let root = scratch("backup-media");
        let (workspace, session, backup) = (root.join("workspace"), root.join("session"), root.join("backup"));
        let state = ApplicationResourceState::default();
        let mut ids = Vec::new();
        for (bytes, purpose) in [(&b"cover"[..], "cover"), (&b"audio"[..], "bgm")] {
            let id = format!("workspace/current/chart-media/{purpose}/{}", observe_bytes(bytes).sha256.to_ascii_lowercase());
            let descriptor = workspace_media_descriptor(&id, purpose, "file.bin", serde_json::json!({ "kind": "user-upload" })).unwrap();
            let path = root.join("transactions").join(format!("staged-{purpose}"));
            write_synced(&path, bytes).unwrap();
            let integrity = observe_synced_file(&path).unwrap();
            commit_workspace_resource(&root, &workspace, descriptor,
                StagedWorkspaceMedia { path, media_type: "image/png".to_string(),
                    existing_matched: blob_matches(&root.join("blobs").join(&integrity.sha256), &integrity), integrity },
                purpose).unwrap();
            ids.push(id);
        }
        copy_workspace_media(&root, &workspace, &backup).unwrap();

        // The new project drops the records, and collection deletes their blobs from the resource root.
        reconcile_workspace_media(&root, &workspace, &session, Vec::new(), &state).unwrap();
        collect_garbage_paths(&root, &workspace).unwrap();
        for bytes in [&b"cover"[..], &b"audio"[..]] {
            let blob = observe_bytes(bytes).sha256;
            assert!(!root.join("blobs").join(&blob).exists());
            assert_eq!(fs::read(backup.join("blobs").join(&blob)).unwrap(), bytes);
        }
        let backed_up = backup.join(WORKSPACE_MEDIA_DIRECTORY);
        assert_eq!(read_workspace_index(&backed_up).unwrap().resource_ids.len(), 2);
        for id in &ids {
            let record = read_workspace_record(&backed_up, id).unwrap();
            assert!(record.files.iter().all(|file| backup.join("blobs").join(&file.blob).exists()));
        }

        // Media already lost and a damaged record do not stop a backup: the rest is kept, the damaged record as it is.
        let backup = root.join("backup-damaged");
        for (bytes, purpose) in [(&b"cover"[..], "cover"), (&b"audio"[..], "bgm")] {
            let id = format!("workspace/current/chart-media/{purpose}/{}", observe_bytes(bytes).sha256.to_ascii_lowercase());
            let descriptor = workspace_media_descriptor(&id, purpose, "file.bin", serde_json::json!({ "kind": "user-upload" })).unwrap();
            let path = root.join("transactions").join(format!("staged-again-{purpose}"));
            write_synced(&path, bytes).unwrap();
            let integrity = observe_synced_file(&path).unwrap();
            commit_workspace_resource(&root, &workspace, descriptor,
                StagedWorkspaceMedia { path, media_type: "image/png".to_string(),
                    existing_matched: blob_matches(&root.join("blobs").join(&integrity.sha256), &integrity), integrity },
                &format!("again-{purpose}")).unwrap();
        }
        fs::remove_file(root.join("blobs").join(observe_bytes(b"cover").sha256)).unwrap();
        let damaged = "workspace/current/chart-media/mv/damaged";
        let mut index = read_workspace_index(&workspace).unwrap();
        index.resource_ids.push(damaged.to_string());
        write_workspace_index(&root, &workspace, &index, "damaged").unwrap();
        fs::write(workspace_record_path(&workspace, damaged), b"{ truncated").unwrap();
        copy_workspace_media(&root, &workspace, &backup).unwrap();
        assert!(!backup.join("blobs").join(observe_bytes(b"cover").sha256).exists());
        assert_eq!(fs::read(backup.join("blobs").join(observe_bytes(b"audio").sha256)).unwrap(), b"audio");
        assert_eq!(fs::read(workspace_record_path(&backup.join(WORKSPACE_MEDIA_DIRECTORY), damaged)).unwrap(), b"{ truncated");
        assert_eq!(read_workspace_index(&backup.join(WORKSPACE_MEDIA_DIRECTORY)).unwrap().resource_ids.len(), 3);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn a_package_takes_staged_downloads_and_bytes_alike() {
        let root = scratch("staged");
        let state = ApplicationResourceState::default();
        let staged_path = root.join("transactions").join("download-a").join("download.bin");
        write_synced(&staged_path, b"staged").unwrap();
        let integrity = observe_synced_file(&staged_path).unwrap();
        state.runtime.lock().unwrap().staged_downloads
            .insert("download-a".to_string(), StagedDownload { path: staged_path.clone(), integrity });
        let input = |logical_path: &str, base64_data: Option<&str>, staged_token: Option<&str>| ResourceInstallFileInput {
            logical_path: logical_path.to_string(), media_type: "image/png".to_string(),
            base64_data: base64_data.map(str::to_string), staged_token: staged_token.map(str::to_string),
        };
        let descriptor = serde_json::json!({
            "ref": { "id": "bestdori/jp/ingameskin/noteskin/skin00" }, "origin": "network", "kind": "package",
            "source": { "provider": "bestdori", "server": "jp" },
            "logicalPlacement": { "provider": "bestdori", "server": "jp",
                "canonicalPath": "ingameskin/noteskin/skin00", "identityClass": "provider-package" }
        });
        // "Ynl0ZXM=" is base64 of "bytes".
        let files = take_install_files(&mut state.runtime.lock().unwrap(),
            vec![input("a.png", None, Some("download-a")), input("b.png", Some("Ynl0ZXM="), None)]).unwrap();
        let record = commit_resource(&root, descriptor, files, "t").unwrap();
        assert!(!staged_path.exists());
        assert_eq!(read_resource_blob(&root, &record.files[0]).unwrap(), b"staged");
        assert_eq!(read_resource_blob(&root, &record.files[1]).unwrap(), b"bytes");
        verify_record(&root, &record).unwrap();

        // A token is taken once, and a file names exactly one source.
        let mut runtime = state.runtime.lock().unwrap();
        assert!(take_install_files(&mut runtime, vec![input("a.png", None, Some("download-a"))]).is_err());
        assert!(take_install_files(&mut runtime, vec![input("a.png", None, None)]).is_err());
        drop(runtime);
        discard_staged_downloads(&root, &state, &["download-a".to_string(), "../blobs".to_string()]);
        assert!(!root.join("transactions").join("download-a").exists());
        assert!(root.join("blobs").exists());
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn a_snapshot_file_request_names_one_bounded_part() {
        let part = |uri: &str, total: u64| {
            snapshot_file_part(&tauri::http::Request::builder().uri(uri).body(Vec::new()).unwrap(), total)
                .map_err(|(status, _)| status)
        };
        let file = "garupa-snapshot://localhost/name";
        let limit = SNAPSHOT_FILE_PIECE_LIMIT;
        assert_eq!(part(&format!("{file}?offset=10&length=20"), 30), Ok((10, 20)));
        assert_eq!(part(&format!("{file}?offset=11&length=20"), 30), Err(400));
        assert_eq!(part(&format!("{file}?offset=0&length=0"), 30), Err(400));
        assert_eq!(part(&format!("{file}?offset=0&length={}", limit + 1), limit * 2), Err(400));
        assert_eq!(part(&format!("{file}?offset=18446744073709551615&length=2"), 30), Err(400));
        assert_eq!(part(file, 30), Ok((0, 30)));
        assert_eq!(part(file, limit + 1), Err(400));
    }

    #[test]
    fn a_movie_container_is_recognised_from_its_structure() {
        let inspect = |bytes: &[u8]| inspect_movie_container(&mut std::io::Cursor::new(bytes.to_vec())).unwrap();
        let boxed = |kind: &[u8; 4], content: &[u8]| {
            let mut bytes = ((content.len() + 8) as u32).to_be_bytes().to_vec();
            bytes.extend_from_slice(kind);
            bytes.extend_from_slice(content);
            bytes
        };
        let mp4 = |brand: &[u8; 4], sample_entry: &[u8], media_length: usize| [
            boxed(b"ftyp", &[brand.as_slice(), &[0; 4]].concat()),
            boxed(b"mdat", &vec![0; media_length]),
            boxed(b"moov", sample_entry),
        ].concat();
        assert_eq!(inspect(&mp4(b"isom", b"....avc1....", 64)), Some("mp4"));
        // The sample entry's name lies across the boundary between two pieces of the search.
        let piece = 1024 * 1024;
        let across = mp4(b"mp42", b"hvc1", piece + 4 - 16 - 8 - 8 - 2);
        assert_eq!(across.windows(4).position(|window| window == b"hvc1"), Some(piece + 4 - 2));
        assert_eq!(inspect(&across), Some("mp4"));
        assert_eq!(inspect(&mp4(b"qt  ", b"avc1", 64)), None);
        assert_eq!(inspect(&mp4(b"isom", b"mp4a", 64)), None);
        assert_eq!(inspect(&[mp4(b"isom", b"avc1", 64), vec![0; 3]].concat()), None);
        assert_eq!(inspect(&[boxed(b"ftyp", b"isom\0\0\0\0"), boxed(b"moov", b"avc1")].concat()), None);
        assert_eq!(inspect(&[boxed(b"free", b"12345678"), mp4(b"isom", b"avc1", 64)].concat()), None);
        // A final box of size 0 runs to the end of the file.
        let mut open_ended = [boxed(b"ftyp", b"isom\0\0\0\0"), boxed(b"moov", b"av01")].concat();
        open_ended.extend_from_slice(&[0, 0, 0, 0, b'm', b'd', b'a', b't', 1, 2, 3]);
        assert_eq!(inspect(&open_ended), Some("mp4"));

        let webm = |codec: &[u8], cluster: &[u8]| [&[0x1a, 0x45, 0xdf, 0xa3][..], b"\x42\x82\x84WebM", &[0; 300], codec, &[0; 40], cluster].concat();
        assert_eq!(inspect(&webm(b"V_VP9", &[0x1f, 0x43, 0xb6, 0x75])), Some("webm"));
        assert_eq!(inspect(&webm(b"V_VP9", &[])), None);
        assert_eq!(inspect(&webm(b"A_OPUS", &[0x1f, 0x43, 0xb6, 0x75])), None);
        assert_eq!(inspect(b"ID3\x04 an mp3 renamed to mp4 ....."), None);
        assert_eq!(inspect(b"short"), None);
    }

    #[test]
    fn mp4_box_rules_hold_for_both_readers() {
        let root = scratch("mp4-rules");
        let detect = |bytes: &[u8]| {
            let path = root.join("file");
            fs::write(&path, bytes).unwrap();
            detect_media_type(&path).unwrap()
        };
        let inspect = |bytes: &[u8]| inspect_movie_container(&mut std::io::Cursor::new(bytes.to_vec())).unwrap();
        let boxed = |kind: &[u8; 4], payload: &[u8]| {
            let mut bytes = ((payload.len() + 8) as u32).to_be_bytes().to_vec();
            bytes.extend_from_slice(kind); bytes.extend_from_slice(payload); bytes
        };
        // A box whose header gives its size in 64 bits (size field 1).
        let large = |kind: &[u8; 4], size: u64, payload: &[u8]| {
            let mut bytes = 1u32.to_be_bytes().to_vec();
            bytes.extend_from_slice(kind); bytes.extend_from_slice(&size.to_be_bytes()); bytes.extend_from_slice(payload); bytes
        };
        let sound = {
            let mut hdlr = vec![0u8; 8]; hdlr.extend_from_slice(b"soun"); hdlr.extend_from_slice(&[0u8; 12]);
            boxed(b"trak", &boxed(b"mdia", &boxed(b"hdlr", &hdlr)))
        };
        let ftyp = boxed(b"ftyp", b"isom\0\0\0\0");
        let audio_moov = boxed(b"moov", &sound);
        let movie_moov = boxed(b"moov", b"....avc1....");

        // Audio detection: an ordinary sound-only file.
        assert_eq!(detect(&[ftyp.clone(), boxed(b"mdat", &[7; 40]), audio_moov.clone()].concat()), Some("audio/mp4"));
        // A box with an unprintable name is walked past.
        assert_eq!(detect(&[ftyp.clone(), boxed(&[0, 1, 2, 3], &[7; 8]), audio_moov.clone()].concat()), Some("audio/mp4"));
        // A 64-bit size that fits is followed.
        assert_eq!(detect(&[ftyp.clone(), large(b"mdat", 24, &[7; 8]), audio_moov.clone()].concat()), Some("audio/mp4"));
        // A 64-bit size past the end stops the walk before moov: not known to be audio.
        assert_eq!(detect(&[ftyp.clone(), large(b"mdat", (1 << 32) + 24, &[7; 8]), audio_moov.clone()].concat()), Some("video/mp4"));
        // A moov cut short is not read.
        let mut cut = [ftyp.clone(), boxed(b"mdat", &[7; 40]), audio_moov.clone()].concat();
        cut.truncate(cut.len() - 4);
        assert_eq!(detect(&cut), Some("video/mp4"));

        // Movie inspection: an ordinary file.
        assert_eq!(inspect(&[ftyp.clone(), boxed(b"mdat", &[0; 64]), movie_moov.clone()].concat()), Some("mp4"));
        // An unprintable top-level name, or a 64-bit size of 4 GiB or more, and the file is not a movie.
        assert_eq!(inspect(&[ftyp.clone(), boxed(&[0, 1, 2, 3], &[0; 8]), boxed(b"mdat", &[0; 64]), movie_moov.clone()].concat()), None);
        assert_eq!(inspect(&[ftyp.clone(), large(b"mdat", (1 << 32) + 24, &[0; 8]), movie_moov.clone()].concat()), None);
        // A 64-bit size below 4 GiB that tiles is accepted.
        assert_eq!(inspect(&[ftyp.clone(), large(b"mdat", 24, &[0; 8]), movie_moov.clone()].concat()), Some("mp4"));
        // A last box cut short does not tile the file.
        let mut cut = [ftyp.clone(), boxed(b"mdat", &[0; 64]), movie_moov.clone()].concat();
        cut.truncate(cut.len() - 2);
        assert_eq!(inspect(&cut), None);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn stored_zip_lists_each_entry_with_its_checksum_and_place() {
        let mut output = std::io::Cursor::new(Vec::new());
        let mut archive = StoredZipWriter::new(&mut output);
        let media: Vec<u8> = (0..3_000_000u32).map(|value| (value % 251) as u8).collect();
        assert_eq!(archive.entry("project.json", &mut &b"{\"a\":1}"[..], |_| Ok(())).unwrap(), 7);
        assert_eq!(archive.entry("media/ABC", &mut media.as_slice(), |_| Ok(())).unwrap(), media.len() as u64);
        archive.finish().unwrap();
        let bytes = output.into_inner();
        let u32_at = |at: usize| u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap());
        // End record: two entries, and where the directory starts.
        let end = bytes.len() - 22;
        assert_eq!(u32_at(end), 0x0605_4b50);
        assert_eq!(u16::from_le_bytes(bytes[end + 10..end + 12].try_into().unwrap()), 2);
        let second = u32_at(end + 16) as usize + 46 + "project.json".len();
        assert_eq!(u32_at(second), 0x0201_4b50);
        assert_eq!(u32_at(second + 16), crc32fast::hash(&media));
        assert_eq!(u32_at(second + 24) as usize, media.len());
        let local = u32_at(second + 42) as usize;
        assert_eq!(u32_at(local), 0x0403_4b50);
        assert_eq!(u32_at(local + 14), crc32fast::hash(&media));
        let data = local + 30 + "media/ABC".len();
        assert_eq!(&bytes[data..data + media.len()], media.as_slice());
        assert_eq!(&bytes[30 + "project.json".len()..][..7], b"{\"a\":1}");
    }

    #[test]
    fn media_type_is_found_by_content_as_the_page_finds_it() {
        let root = scratch("media-type");
        let detect = |bytes: &[u8]| {
            let path = root.join("file");
            fs::write(&path, bytes).unwrap();
            detect_media_type(&path).unwrap()
        };
        let boxed = |kind: &[u8; 4], payload: &[u8]| {
            let mut bytes = ((payload.len() + 8) as u32).to_be_bytes().to_vec();
            bytes.extend_from_slice(kind); bytes.extend_from_slice(payload); bytes
        };
        let track = |handler: &[u8; 4]| {
            let mut hdlr = vec![0u8; 8]; hdlr.extend_from_slice(handler); hdlr.extend_from_slice(&[0u8; 12]);
            boxed(b"trak", &boxed(b"mdia", &boxed(b"hdlr", &hdlr)))
        };
        let mp4 = |tracks: &[Vec<u8>]| {
            let mut bytes = boxed(b"ftyp", b"isom\0\0\0\0");
            bytes.extend(boxed(b"mdat", &[7u8; 40]));
            bytes.extend(boxed(b"moov", &tracks.concat()));
            bytes
        };
        assert_eq!(detect(&[137, 80, 78, 71, 13, 10, 26, 10, 0]), Some("image/png"));
        assert_eq!(detect(&[0xff, 0xd8, 0xff]), Some("image/jpeg"));
        assert_eq!(detect(b"RIFF\0\0\0\0WEBPVP8 "), Some("image/webp"));
        assert_eq!(detect(b"RIFF\0\0\0\0WAVEfmt "), Some("audio/wav"));
        assert_eq!(detect(b"ID3\x04"), Some("audio/mpeg"));
        assert_eq!(detect(&[0xff, 0xfb, 0x90]), Some("audio/mpeg"));
        assert_eq!(detect(b"OggS\0"), Some("audio/ogg"));
        assert_eq!(detect(&[0x1a, 0x45, 0xdf, 0xa3]), Some("video/webm"));
        assert_eq!(detect(&mp4(&[track(b"soun")])), Some("audio/mp4"));
        assert_eq!(detect(&mp4(&[track(b"vide"), track(b"soun")])), Some("video/mp4"));
        assert_eq!(detect(&mp4(&[])), Some("video/mp4"));
        assert_eq!(detect(b"plain text"), None);
        assert_eq!(detect(b""), None);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn garbage_collection_stops_at_an_unreadable_record() {
        let root = scratch("gc");
        let workspace = root.join("workspace");
        ensure_layout(&root).unwrap();
        ensure_workspace_layout(&workspace).unwrap();
        let blob = root.join("blobs").join("ORPHAN-OR-OWNED");
        fs::write(&blob, b"media").unwrap();
        let resource_id = "network/bestdori/jp/songs/001";
        write_index(&root, &ResourceIndex { storage_schema: STORAGE_SCHEMA, resource_ids: vec![resource_id.to_string()] }, "t").unwrap();

        fs::write(record_path(&root, resource_id), b"{ truncated").unwrap();
        assert!(collect_garbage_paths(&root, &workspace).is_err());
        assert!(blob.exists());

        fs::remove_file(record_path(&root, resource_id)).unwrap();
        collect_garbage_paths(&root, &workspace).unwrap();
        assert!(!blob.exists());
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn custom_card_install_preserves_added_at_rolls_back_on_error_exports_and_survives_gc() {
        let root = scratch("custom-card");
        let workspace = root.join("workspace");
        ensure_layout(&root).unwrap();
        ensure_workspace_layout(&workspace).unwrap();

        let png1 = [137u8, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4];
        let png2 = [137u8, 80, 78, 71, 13, 10, 26, 10, 5, 6, 7, 8];
        let i1 = observe_bytes(&png1);
        let i2 = observe_bytes(&png2);
        let card_id = "00000000-0000-4000-8000-000000000547";
        let manifest_v1 = serde_json::json!({
            "format": "GarupaEditor.CustomCard",
            "schemaVersion": 1,
            "cardId": card_id,
            "title": "v1",
            "variants": {
                "normal": {
                    "fullArt": { "sha256": i1.sha256, "byteLength": i1.byte_length, "mimeType": "image/png", "fileName": "full-art-normal.png" },
                    "squareThumb": { "sha256": i1.sha256, "byteLength": i1.byte_length, "mimeType": "image/png", "fileName": "square-thumb-normal.png" }
                }
            }
        }).to_string();

        let tx1 = root.join("transactions").join("card-tx1");
        fs::create_dir_all(&tx1).unwrap();
        let staged1 = tx1.join("blob1");
        fs::write(&staged1, &png1).unwrap();
        let rec1 = commit_custom_card_at(&root, PendingCustomCardInstall {
            card_id: card_id.to_string(),
            title: "v1".to_string(),
            manifest_json: manifest_v1.clone(),
            now_ms: Some(1_000),
            transaction_dir: tx1,
            media: vec![PendingCustomCardMedia {
                sha256: i1.sha256.clone(),
                byte_length: i1.byte_length,
                media_type: "image/png".to_string(),
                staged_path: Some(staged1),
            }],
        }, "card-tx1").unwrap();
        assert_eq!(rec1.descriptor["addedAt"].as_u64(), Some(1_000));
        assert_eq!(rec1.descriptor["updatedAt"].as_u64(), Some(1_000));

        // Failed update (missing reused blob i2) leaves v1 completely intact.
        let manifest_bad = serde_json::json!({
            "format": "GarupaEditor.CustomCard",
            "schemaVersion": 1,
            "cardId": card_id,
            "title": "bad",
            "variants": {
                "normal": {
                    "fullArt": { "sha256": i2.sha256, "byteLength": i2.byte_length, "mimeType": "image/png", "fileName": "full-art-normal.png" },
                    "squareThumb": { "sha256": i2.sha256, "byteLength": i2.byte_length, "mimeType": "image/png", "fileName": "square-thumb-normal.png" }
                }
            }
        }).to_string();
        assert!(commit_custom_card_at(&root, PendingCustomCardInstall {
            card_id: card_id.to_string(),
            title: "bad".to_string(),
            manifest_json: manifest_bad,
            now_ms: Some(2_000),
            transaction_dir: root.join("transactions").join("card-bad"),
            media: vec![PendingCustomCardMedia {
                sha256: i2.sha256.clone(),
                byte_length: i2.byte_length,
                media_type: "image/png".to_string(),
                staged_path: None,
            }],
        }, "card-bad").is_err());
        let still_v1 = read_record(&root, &format!("user/cards/{card_id}")).unwrap();
        assert_eq!(still_v1.descriptor["title"].as_str(), Some("v1"));
        assert_eq!(still_v1.descriptor["updatedAt"].as_u64(), Some(1_000));

        // Valid update reusing existing blob preserves addedAt and refreshes updatedAt.
        let manifest_v2 = manifest_v1.replace("\"v1\"", "\"v2\"");
        let rec2 = commit_custom_card_at(&root, PendingCustomCardInstall {
            card_id: card_id.to_string(),
            title: "v2".to_string(),
            manifest_json: manifest_v2.clone(),
            now_ms: Some(5_000),
            transaction_dir: root.join("transactions").join("card-tx2"),
            media: vec![PendingCustomCardMedia {
                sha256: i1.sha256.clone(),
                byte_length: i1.byte_length,
                media_type: "image/png".to_string(),
                staged_path: None,
            }],
        }, "card-tx2").unwrap();
        assert_eq!(rec2.descriptor["addedAt"].as_u64(), Some(1_000));
        assert_eq!(rec2.descriptor["updatedAt"].as_u64(), Some(5_000));

        // Install independent user display image and derived images; GC keeps all of them and deletes orphan blob.
        install_user_image_at(&root, "display-image", png1.to_vec(), "u1").unwrap();
        install_user_image_at(&root, "card-display-portrait", png2.to_vec(), "u2").unwrap();
        install_user_image_at(&root, "card-light-background", png2.to_vec(), "u3").unwrap();
        let orphan = root.join("blobs").join("ORPHAN000");
        fs::write(&orphan, b"garbage").unwrap();
        collect_garbage_paths(&root, &workspace).unwrap();
        assert!(!orphan.exists());
        assert!(root.join("blobs").join(&i1.sha256).exists());
        assert!(root.join("blobs").join(&i2.sha256).exists());

        // Zero-snapshot manifest listing reads the card without creating snapshot files.
        let listed_manifests = read_custom_card_manifests_blocking(&root).unwrap();
        assert_eq!(listed_manifests.len(), 1);
        assert!(listed_manifests[0].manifest_json.as_deref().unwrap().contains(card_id));
        assert!(listed_manifests[0].read_error.is_none());
        let snaps_dir = root.join("snapshots");
        assert!(!snaps_dir.exists() || fs::read_dir(&snaps_dir).unwrap().next().is_none());

        // Streamed .gccard export succeeds and excludes local timestamps.
        let out_gccard = root.join("export.gccard");
        write_custom_card_archive(&root, card_id, &out_gccard, &manifest_v2).unwrap();
        let exported = fs::read(&out_gccard).unwrap();
        let text = String::from_utf8_lossy(&exported);
        assert!(text.contains("card.json"));
        assert!(text.contains(&format!("media/{}", i1.sha256)));
        assert!(!text.contains("addedAt"));
        assert!(!text.contains("updatedAt"));

        // Protected predicate covers custom cards and all 3 managed user images.
        assert!(is_protected_user_resource("user/application/display-image", None));
        assert!(is_protected_user_resource("user/application/card-display-portrait", None));
        assert!(is_protected_user_resource("user/application/card-light-background", None));
        assert!(is_protected_user_resource(&format!("user/cards/{card_id}"), Some("custom-card")));
        assert!(!is_protected_user_resource("user/legacy/foo", Some("bgm")));

        // Corrupting the blob causes archive export to fail loudly.
        fs::write(root.join("blobs").join(&i1.sha256), b"tampered!!!!").unwrap();
        assert!(write_custom_card_archive(&root, card_id, &root.join("bad.gccard"), &manifest_v2).is_err());

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn broken_custom_card_record_is_isolated_and_removable() {
        let root = scratch("custom-card-broken-record");
        ensure_layout(&root).unwrap();
        let card_a = "11111111-1111-4111-8111-111111111111";
        let card_b = "22222222-2222-4222-8222-222222222222";
        let png = [
            0x89u8, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
            0x00, 0x00, 0x00, 0x0d, b'I', b'H', b'D', b'R',
            0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
            8, 6, 0, 0, 0, 0x1f, 0x15, 0xc4, 0x89,
            0x00, 0x00, 0x00, 0x0a, b'I', b'D', b'A', b'T',
            0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01,
            0x0d, 0x0a, 0x2d, 0xb4,
            0x00, 0x00, 0x00, 0x00, b'I', b'E', b'N', b'D',
            0xae, 0x42, 0x60, 0x82,
        ];
        let info = observe_bytes(&png);
        let mk_manifest = |id: &str, title: &str| {
            serde_json::json!({
                "format": "GarupaEditor.CustomCard",
                "schemaVersion": 1,
                "cardId": id,
                "title": title,
                "character": { "kind": "official", "characterId": 1 },
                "band": { "kind": "official", "bandId": 1 },
                "rarity": 4,
                "attribute": "happy",
                "activeVariant": "normal",
                "variants": {
                    "normal": {
                        "fullArt": { "sha256": info.sha256, "byteLength": info.byte_length, "mimeType": "image/png", "fileName": "full.png" },
                        "squareThumb": { "sha256": info.sha256, "byteLength": info.byte_length, "mimeType": "image/png", "fileName": "thumb.png" }
                    }
                },
                "stats": { "performance": 10000, "technique": 10000, "visual": 10000 }
            }).to_string()
        };
        for (idx, (id, title)) in [(card_a, "A"), (card_b, "B")].into_iter().enumerate() {
            let tx_id = format!("broken-tx-{idx}");
            let tx_dir = root.join("transactions").join(&tx_id);
            fs::create_dir_all(&tx_dir).unwrap();
            let staged_path = tx_dir.join("blob.png");
            fs::write(&staged_path, png).unwrap();
            commit_custom_card_at(&root, PendingCustomCardInstall {
                card_id: id.to_string(),
                title: title.to_string(),
                manifest_json: mk_manifest(id, title),
                now_ms: Some(1_000 + idx as u64),
                transaction_dir: tx_dir,
                media: vec![PendingCustomCardMedia {
                    sha256: info.sha256.clone(),
                    byte_length: info.byte_length,
                    media_type: "image/png".to_string(),
                    staged_path: Some(staged_path),
                }],
            }, &tx_id).unwrap();
        }

        let id_a = format!("user/cards/{card_a}");
        let id_b = format!("user/cards/{card_b}");
        let rec_a = record_path(&root, &id_a);
        let proj_a = projection_resource_path(&root, &fallback_custom_card_descriptor(card_a)).unwrap().join("current.json");
        assert!(proj_a.exists());
        fs::write(&rec_a, b"{corrupt json").unwrap();

        let listed = read_custom_card_manifests_blocking(&root).unwrap();
        assert_eq!(listed.len(), 2);
        let entry_a = listed.iter().find(|e| e.descriptor["ref"]["id"] == id_a).unwrap();
        let entry_b = listed.iter().find(|e| e.descriptor["ref"]["id"] == id_b).unwrap();
        assert!(entry_a.manifest_json.is_none());
        assert!(entry_a.read_error.is_some());
        assert_eq!(entry_a.descriptor["purpose"].as_str(), Some("custom-card"));
        assert!(entry_b.manifest_json.as_deref().unwrap().contains(card_b));
        assert!(entry_b.read_error.is_none());

        remove_resource_at(&root, &id_a, "rm-broken").unwrap();
        assert!(!rec_a.exists());
        assert!(!proj_a.exists());
        let index = read_index(&root).unwrap();
        assert!(!index.resource_ids.contains(&id_a));
        assert!(index.resource_ids.contains(&id_b));

        let remaining = read_custom_card_manifests_blocking(&root).unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].descriptor["ref"]["id"], id_b);
        assert!(remaining[0].read_error.is_none());

        fs::remove_dir_all(&root).unwrap();
    }
}
