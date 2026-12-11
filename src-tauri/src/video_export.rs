//! The file a video export writes. The page encodes the video and sends it here in chunks, each with the byte
//! position it belongs at (an MP4 writer goes back to fill in sizes once it knows them). The file is written beside
//! its destination and renamed over it when the export finishes, so a cancelled or failed export leaves nothing.

use std::collections::HashMap;
use std::fs;
use std::io::{Seek, SeekFrom, Write};
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

struct OpenExport {
    temp: PathBuf,
    target: PathBuf,
    file: fs::File,
}

fn exports() -> &'static Mutex<HashMap<String, OpenExport>> {
    static EXPORTS: OnceLock<Mutex<HashMap<String, OpenExport>>> = OnceLock::new();
    EXPORTS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Where the video goes. On desktop the user chooses it now (None when they cancel); on Android it is staged in the
/// share cache and handed to the system "save as" afterwards.
#[tauri::command]
pub async fn video_export_open(app: tauri::AppHandle, window: tauri::WebviewWindow, file_name: String)
    -> Result<Option<String>, String> {
    let file_name = crate::ensure_extension(PathBuf::from(crate::sanitize_share_file_name(&file_name, "chart")), "mp4")
        .to_string_lossy().to_string();
    crate::resource_manager::blocking(move || {
        #[cfg(not(mobile))]
        let target = {
            let _ = &app;
            let dialog = rfd::FileDialog::new().add_filter("MP4", &["mp4"]).set_file_name(&file_name);
            // Owned by the window that asked, so on Windows it opens in front of the app (and keeps it until
            // answered) instead of possibly behind it, where it was easy to miss.
            #[cfg(windows)]
            let dialog = dialog.set_parent(&window);
            #[cfg(not(windows))]
            let _ = &window;
            let Some(path) = dialog.save_file() else { return Ok(None); };
            crate::ensure_extension(path, "mp4")
        };
        #[cfg(mobile)]
        let target = {
            let _ = &window;
            let root = crate::resolve_share_cache_root(&app)?;
            remove_stale_video_files(&root);
            root.join(&file_name)
        };
        crate::ensure_parent_directory(&target)?;
        let id = uuid_like();
        let temp = target.with_extension(format!("mp4.{id}.tmp"));
        let file = fs::OpenOptions::new().create_new(true).read(true).write(true).open(&temp)
            .map_err(|error| format!("create video file failed: {error}"))?;
        exports().lock().map_err(|e| e.to_string())?.insert(id.clone(), OpenExport { temp, target, file });
        Ok(Some(id))
    }).await
}

/// The video files of exports the app was closed in the middle of (Android stages them in the share cache, which
/// nothing else clears); a file an export still has open is kept.
#[cfg(mobile)]
fn remove_stale_video_files(root: &std::path::Path) {
    let open: Vec<PathBuf> = exports().lock().map(|exports| exports.values().map(|open| open.temp.clone()).collect())
        .unwrap_or_default();
    let Ok(entries) = fs::read_dir(root) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let path = entry.path();
        if name.ends_with(".tmp") && name.contains(".mp4.") && !open.contains(&path) {
            let _ = fs::remove_file(&path);
        }
    }
}

fn write_at(id: &str, position: u64, bytes: &[u8]) -> Result<(), String> {
    let mut exports = exports().lock().map_err(|e| e.to_string())?;
    let open = exports.get_mut(id).ok_or_else(|| "video export is not open".to_string())?;
    open.file.seek(SeekFrom::Start(position)).map_err(|error| format!("seek video file failed: {error}"))?;
    open.file.write_all(bytes).map_err(|error| format!("write video file failed: {error}"))
}

/// A chunk as the request body (every platform but Android), its export and position in headers.
#[tauri::command]
pub async fn video_export_write_bytes(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("video bytes require a binary body".to_string());
    };
    let header = |name: &str| request.headers().get(name).and_then(|value| value.to_str().ok()).map(str::to_string);
    let id = header("x-export-id").ok_or_else(|| "video bytes require an export".to_string())?;
    let position = header("x-position").and_then(|value| value.parse::<u64>().ok())
        .ok_or_else(|| "video bytes require a position".to_string())?;
    let bytes = bytes.clone();
    crate::resource_manager::blocking(move || write_at(&id, position, &bytes)).await
}

/// A chunk the page sent through the Android byte channel first; the uploaded file is consumed.
#[tauri::command]
pub async fn video_export_write_upload(app: tauri::AppHandle, id: String, position: u64, upload_token: String) -> Result<(), String> {
    crate::resource_manager::blocking(move || {
        let bytes = crate::sent_bytes(&app, None, Some(&upload_token))?;
        write_at(&id, position, &bytes)
    }).await
}

/// Publishes the finished video at its destination and returns its path.
#[tauri::command]
pub async fn video_export_finish(id: String) -> Result<String, String> {
    crate::resource_manager::blocking(move || {
        let OpenExport { temp, target, file } = exports().lock().map_err(|e| e.to_string())?.remove(&id)
            .ok_or_else(|| "video export is not open".to_string())?;
        let flushed = file.sync_all();
        drop(file);
        if let Err(error) = flushed {
            let _ = fs::remove_file(&temp);
            return Err(format!("flush video file failed: {error}"));
        }
        publish(&temp, &target).map(|path| path.to_string_lossy().to_string())
    }).await
}

/// Moves the finished video to its destination. When that name cannot be taken (on Windows, a player still has the
/// file it replaces open), the video goes next to it as "name (1).mp4" and so on, then "name <ms>.mp4"; only if no name
/// can be taken does it stay where it was written (the error says where), so a finished recording is never thrown away.
fn publish(temp: &std::path::Path, target: &std::path::Path) -> Result<PathBuf, String> {
    let error = match fs::rename(temp, target) { Ok(()) => return Ok(target.to_path_buf()), Err(error) => error };
    let stem = target.file_stem().map(|stem| stem.to_string_lossy().to_string()).unwrap_or_else(|| "video".to_string());
    for n in 1..100 {
        let other = target.with_file_name(format!("{stem} ({n}).mp4"));
        if other.exists() { continue; }
        if fs::rename(temp, &other).is_ok() { return Ok(other); }
    }
    // Last, a name no earlier file has: the time it was saved.
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let other = target.with_file_name(format!("{stem} {stamp}.mp4"));
    if fs::rename(temp, &other).is_ok() { return Ok(other); }
    Err(format!("publish video file failed: {error}; the video is kept at {}", temp.display()))
}

/// Ends an export without a video: what was written is removed.
#[tauri::command]
pub async fn video_export_abort(id: String) -> Result<(), String> {
    crate::resource_manager::blocking(move || {
        if let Some(open) = exports().lock().map_err(|e| e.to_string())?.remove(&id) {
            drop(open.file);
            let _ = fs::remove_file(&open.temp);
        }
        Ok(())
    }).await
}

fn uuid_like() -> String {
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    format!("{nanos:x}{:x}", COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed))
}
