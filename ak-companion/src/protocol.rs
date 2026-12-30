use std::borrow::Cow;
use std::env;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;

use serde_json::Value;
use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
use wry::http::{header, Method, Request, Response, StatusCode};
use wry::RequestAsyncResponder;

const MAX_OPEN_RANGE_BYTES: u64 = 4 * 1024 * 1024; // 4 MiB chunk for open-ended video ranges
const MAX_EXPLICIT_RANGE_BYTES: u64 = 16 * 1024 * 1024; // 16 MiB cap for explicit & suffix ranges
const MAX_FULL_RESPONSE_BYTES: u64 = 64 * 1024 * 1024; // 64 MiB cap for non-Range full GET responses
const PROTOCOL_WORKERS: usize = 4;
const PROTOCOL_QUEUE_CAPACITY: usize = 64;

fn looks_like_repo_root(dir: &Path) -> bool {
    let has_scripts = dir.join("scripts").is_dir();
    let has_ui = dir.join("ak-launcher-ui").is_dir();
    let has_server = dir.join("ak-server").is_dir();
    let has_companion = dir.join("ak-companion").is_dir();
    has_scripts && (has_ui || has_server || has_companion)
}

fn find_repo_root_from(start: &Path) -> Option<PathBuf> {
    let mut cur = Some(start);
    let mut depth = 0usize;
    while let Some(dir) = cur {
        if looks_like_repo_root(dir) {
            return Some(dir.to_path_buf());
        }
        depth += 1;
        if depth >= 8 {
            break;
        }
        cur = dir.parent();
    }
    None
}

/// Resolve the ArknightsCS repository root by walking up from `current_exe()`,
/// falling back to `current_dir()`.
pub fn resolve_repo_root() -> PathBuf {
    if let Ok(exe) = env::current_exe() {
        if let Some(parent) = exe.parent() {
            if let Some(root) = find_repo_root_from(parent) {
                return root;
            }
        }
    }
    if let Ok(cwd) = env::current_dir() {
        if let Some(root) = find_repo_root_from(&cwd) {
            return root;
        }
        return cwd;
    }
    PathBuf::from(".")
}

pub fn custom_backgrounds_dir(repo_root: &Path) -> PathBuf {
    repo_root.join("ak-companion").join("custom_backgrounds")
}

/// Returns `%LOCALAPPDATA%\ArknightsCS\custom_media\bgm` used for user-imported BGM tracks.
pub fn custom_bgm_dir() -> PathBuf {
    let base = env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(env::temp_dir);
    base.join("ArknightsCS").join("custom_media").join("bgm")
}

pub fn is_supported_bgm_ext(ext_lower: &str) -> bool {
    matches!(
        ext_lower,
        "mp3" | "ogg" | "oga" | "wav" | "flac" | "m4a"
    )
}

/// Returns `%LOCALAPPDATA%\ArknightsCS\asset_cache` used for on-demand extracted
/// official Arknights Spine models, static portraits, home backgrounds, and voice clips.
pub fn asset_cache_dir() -> PathBuf {
    let base = env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(env::temp_dir);
    base.join("ArknightsCS").join("asset_cache")
}

/// Returns `<repo_root>/ak-launcher-ui/assets/bundled_cache` containing the
/// lightweight default bundled Spine + Terra scenes preview pack (~6.9 MB).
pub fn bundled_cache_dir(repo_root: &Path) -> PathBuf {
    repo_root
        .join("ak-launcher-ui")
        .join("assets")
        .join("bundled_cache")
}

/// Returns candidate directories for custom operator illustrations.
/// Primary is `<repo_root>/assets/custom_illusts` (used by setup-pc.ps1 and slots_and_illusts.py),
/// with `<repo_root>/ak-server/assets/custom_illusts` checked as a fallback.
pub fn custom_illusts_dirs(repo_root: &Path) -> Vec<PathBuf> {
    vec![
        repo_root.join("assets").join("custom_illusts"),
        repo_root
            .join("ak-server")
            .join("assets")
            .join("custom_illusts"),
    ]
}

pub fn primary_custom_illusts_dir(repo_root: &Path) -> PathBuf {
    let primary = repo_root.join("assets").join("custom_illusts");
    if primary.is_dir() {
        return primary;
    }
    let secondary = repo_root
        .join("ak-server")
        .join("assets")
        .join("custom_illusts");
    if secondary.is_dir() {
        return secondary;
    }
    primary
}

pub fn encode_uri_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.as_bytes() {
        let ch = *b;
        let is_unreserved = ch.is_ascii_alphanumeric()
            || matches!(ch, b'-' | b'_' | b'.' | b'~');
        if is_unreserved {
            out.push(ch as char);
        } else {
            out.push_str(&format!("%{:02X}", ch));
        }
    }
    out
}

/// Percent-encode each segment of a relative path (preserving `/` separators)
/// so IDs containing `#` or spaces become valid URL paths under `/cache/`.
pub fn encode_rel_url_path(rel_path: &str, trailing_slash: bool) -> Option<String> {
    let normalized = rel_path.replace('\\', "/");
    let mut encoded = Vec::new();
    for seg in normalized.split('/').filter(|s| !s.is_empty()) {
        if !is_safe_segment(seg) {
            return None;
        }
        encoded.push(encode_uri_component(seg));
    }
    if encoded.is_empty() {
        return None;
    }
    let mut out = encoded.join("/");
    if trailing_slash && !out.ends_with('/') {
        out.push('/');
    }
    Some(out)
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn percent_decode_path(raw: &str) -> Option<String> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hi = hex_val(bytes[i + 1])?;
            let lo = hex_val(bytes[i + 2])?;
            let val = (hi << 4) | lo;
            if val == 0 {
                return None;
            }
            out.push(val);
            i += 3;
        } else {
            if bytes[i] == 0 {
                return None;
            }
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn is_safe_segment(seg: &str) -> bool {
    !seg.is_empty()
        && seg != "."
        && seg != ".."
        && !seg.contains('\0')
        && !seg.contains('\\')
        && !seg.contains('/')
        && !seg.contains(':')
}

fn is_reparse_or_symlink(path: &Path) -> bool {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            meta.file_type().is_symlink()
                || (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
        }
        Err(_) => false,
    }
}

const ALLOWED_CACHE_BUCKETS: [&str; 5] = ["dynchars", "chararts", "homebgs", "voices", "bgms"];

fn is_allowed_cache_bucket(bucket: &str) -> bool {
    ALLOWED_CACHE_BUCKETS.contains(&bucket)
}

fn is_custom_bgm_ancestry_safe(bgm_dir: &Path) -> bool {
    if is_reparse_or_symlink(bgm_dir) {
        return false;
    }
    if let Some(custom_media_dir) = bgm_dir.parent() {
        let is_cm = custom_media_dir
            .file_name()
            .and_then(|s| s.to_str())
            .map(|n| n.eq_ignore_ascii_case("custom_media"))
            .unwrap_or(false);
        if is_cm && is_reparse_or_symlink(custom_media_dir) {
            return false;
        }
        if let Some(app_dir) = custom_media_dir.parent() {
            let is_app = app_dir
                .file_name()
                .and_then(|s| s.to_str())
                .map(|n| n.eq_ignore_ascii_case("ArknightsCS"))
                .unwrap_or(false);
            if is_app && is_reparse_or_symlink(app_dir) {
                return false;
            }
        }
    }
    true
}

fn has_valid_manifest_v1(dir: &Path) -> bool {
    if is_reparse_or_symlink(dir) {
        return false;
    }
    let manifest_path = dir.join("manifest.json");
    if is_reparse_or_symlink(&manifest_path) {
        return false;
    }
    let Ok(raw) = fs::read_to_string(&manifest_path) else {
        return false;
    };
    let Ok(val) = serde_json::from_str::<Value>(&raw) else {
        return false;
    };
    val.get("schema_version").and_then(|v| v.as_u64()) == Some(1)
}

fn valid_bgm_manifest_audio_file(dir: &Path) -> Option<String> {
    if is_reparse_or_symlink(dir) {
        return None;
    }
    let manifest_path = dir.join("manifest.json");
    if is_reparse_or_symlink(&manifest_path) {
        return None;
    }
    let raw = fs::read_to_string(&manifest_path).ok()?;
    let val = serde_json::from_str::<Value>(&raw).ok()?;
    if let Some(ver) = val.get("schema").or_else(|| val.get("schema_version")) {
        if ver.as_u64() != Some(1) {
            return None;
        }
    }
    if val.get("kind").and_then(|v| v.as_str()) != Some("bgm") {
        return None;
    }
    let audio_file = val
        .get("audio_file")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty() && is_safe_segment(s))?;
    Some(audio_file.to_string())
}

fn resolve_contained_file(base_dir: &Path, rel_segments: &[&str]) -> Result<Option<PathBuf>, ()> {
    if rel_segments.is_empty() || !rel_segments.iter().all(|s| is_safe_segment(s)) {
        return Err(());
    }
    if is_reparse_or_symlink(base_dir) {
        return Err(());
    }
    let canon_base = match fs::canonicalize(base_dir) {
        Ok(p) => p,
        Err(_) => return Ok(None),
    };
    let mut candidate = base_dir.to_path_buf();
    for seg in rel_segments {
        candidate.push(seg);
        if is_reparse_or_symlink(&candidate) {
            return Err(());
        }
    }
    if !candidate.exists() {
        return Ok(None);
    }
    let canon_target = match fs::canonicalize(&candidate) {
        Ok(p) => p,
        Err(_) => return Ok(None),
    };
    if !canon_target.starts_with(&canon_base) {
        return Err(());
    }
    if !canon_target.is_file() {
        return Ok(None);
    }
    Ok(Some(canon_target))
}

fn mime_for_path(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "application/javascript; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "atlas" => "text/plain; charset=utf-8",
        "skel" => "application/octet-stream",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "ico" => "image/x-icon",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "wav" => "audio/wav",
        "ogg" | "oga" => "audio/ogg",
        "m4a" | "mp4a" => "audio/mp4",
        "aac" => "audio/aac",
        "flac" => "audio/flac",
        "mp3" => "audio/mpeg",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        _ => "application/octet-stream",
    }
}

fn text_response(status: StatusCode, body: &'static str) -> Response<Cow<'static, [u8]>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-cache")
        .body(Cow::Borrowed(body.as_bytes()))
        .unwrap()
}

fn parse_byte_range(range_header: &str, file_len: u64) -> Option<(u64, u64)> {
    let spec = range_header.trim().strip_prefix("bytes=")?;
    // Only handle first range spec
    let first = spec.split(',').next()?.trim();
    let (start_str, end_str) = first.split_once('-')?;
    if file_len == 0 {
        return None;
    }
    if start_str.is_empty() {
        // Suffix byte-range: bytes=-N (capped to MAX_EXPLICIT_RANGE_BYTES)
        let suffix_len: u64 = end_str.trim().parse().ok()?;
        if suffix_len == 0 {
            return None;
        }
        let capped_suffix = suffix_len.min(file_len).min(MAX_EXPLICIT_RANGE_BYTES);
        let start = file_len - capped_suffix;
        let end = file_len - 1;
        return Some((start, end));
    }
    let start: u64 = start_str.trim().parse().ok()?;
    if start >= file_len {
        return None;
    }
    let end = if end_str.trim().is_empty() {
        let capped = start.saturating_add(MAX_OPEN_RANGE_BYTES - 1);
        capped.min(file_len - 1)
    } else {
        let req_end: u64 = end_str.trim().parse().ok()?;
        if req_end < start {
            return None;
        }
        let capped = start.saturating_add(MAX_EXPLICIT_RANGE_BYTES - 1);
        req_end.min(file_len - 1).min(capped)
    };
    Some((start, end))
}

fn serve_file(path: &Path, req: &Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
    serve_file_with_limit(path, req, MAX_FULL_RESPONSE_BYTES)
}

fn serve_file_with_limit(
    path: &Path,
    req: &Request<Vec<u8>>,
    max_full_bytes: u64,
) -> Response<Cow<'static, [u8]>> {
    let mime = mime_for_path(path);
    let mut file = match File::open(path) {
        Ok(f) => f,
        Err(_) => return text_response(StatusCode::NOT_FOUND, "Not found"),
    };
    let file_len = match file.metadata() {
        Ok(m) => m.len(),
        Err(_) => return text_response(StatusCode::INTERNAL_SERVER_ERROR, "Metadata error"),
    };

    if req.method() == Method::HEAD {
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, mime)
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CONTENT_LENGTH, file_len.to_string())
            .header(header::CACHE_CONTROL, "no-cache")
            .body(Cow::Borrowed(&[][..]))
            .unwrap();
    }

    if let Some(range_val) = req.headers().get(header::RANGE) {
        if let Ok(range_str) = range_val.to_str() {
            match parse_byte_range(range_str, file_len) {
                Some((start, end)) => {
                    let chunk_len = (end - start + 1) as usize;
                    if file.seek(SeekFrom::Start(start)).is_err() {
                        return text_response(
                            StatusCode::INTERNAL_SERVER_ERROR,
                            "Failed to seek media file",
                        );
                    }
                    let mut buf = vec![0u8; chunk_len];
                    if file.read_exact(&mut buf).is_err() {
                        return text_response(
                            StatusCode::INTERNAL_SERVER_ERROR,
                            "Failed to read media chunk",
                        );
                    }
                    return Response::builder()
                        .status(StatusCode::PARTIAL_CONTENT)
                        .header(header::CONTENT_TYPE, mime)
                        .header(header::ACCEPT_RANGES, "bytes")
                        .header(
                            header::CONTENT_RANGE,
                            format!("bytes {start}-{end}/{file_len}"),
                        )
                        .header(header::CONTENT_LENGTH, chunk_len.to_string())
                        .header(header::CACHE_CONTROL, "no-cache")
                        .body(Cow::Owned(buf))
                        .unwrap();
                }
                None => {
                    return Response::builder()
                        .status(StatusCode::RANGE_NOT_SATISFIABLE)
                        .header(header::CONTENT_RANGE, format!("bytes */{file_len}"))
                        .header(header::ACCEPT_RANGES, "bytes")
                        .body(Cow::Borrowed(&[][..]))
                        .unwrap();
                }
            }
        }
    }

    if file_len > max_full_bytes {
        return Response::builder()
            .status(StatusCode::PAYLOAD_TOO_LARGE)
            .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CACHE_CONTROL, "no-cache")
            .body(Cow::Borrowed(
                &b"File exceeds maximum buffered GET size; use Range requests"[..],
            ))
            .unwrap();
    }

    let mut data = Vec::with_capacity(file_len.min(max_full_bytes) as usize);
    let mut limited = file.take(max_full_bytes.saturating_add(1));
    if limited.read_to_end(&mut data).is_err() {
        return text_response(StatusCode::INTERNAL_SERVER_ERROR, "Failed to read file");
    }
    if (data.len() as u64) > max_full_bytes {
        return Response::builder()
            .status(StatusCode::PAYLOAD_TOO_LARGE)
            .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CACHE_CONTROL, "no-cache")
            .body(Cow::Borrowed(
                &b"File exceeds maximum buffered GET size; use Range requests"[..],
            ))
            .unwrap();
    }

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, data.len().to_string())
        .header(header::CACHE_CONTROL, "no-cache")
        .body(Cow::Owned(data))
        .unwrap()
}

struct ProtocolTask {
    repo_root: PathBuf,
    req: Request<Vec<u8>>,
    responder: RequestAsyncResponder,
}

/// Bounded worker pool for asynchronous custom protocol disk I/O so WebView2 UI
/// callbacks never block on large media reads.
#[derive(Clone)]
pub struct ProtocolWorkerPool {
    tx: mpsc::SyncSender<ProtocolTask>,
}

impl ProtocolWorkerPool {
    pub fn new() -> Self {
        let (tx, rx) = mpsc::sync_channel::<ProtocolTask>(PROTOCOL_QUEUE_CAPACITY);
        let shared_rx = Arc::new(Mutex::new(rx));
        for idx in 0..PROTOCOL_WORKERS {
            let rx_clone = Arc::clone(&shared_rx);
            let _ = thread::Builder::new()
                .name(format!("ak-proto-{idx}"))
                .spawn(move || loop {
                    let task = {
                        let Ok(guard) = rx_clone.lock() else {
                            break;
                        };
                        guard.recv()
                    };
                    match task {
                        Ok(t) => {
                            let resp = handle_aklauncher_request(&t.repo_root, t.req);
                            t.responder.respond(resp);
                        }
                        Err(_) => break,
                    }
                });
        }
        Self { tx }
    }

    pub fn dispatch(
        &self,
        repo_root: PathBuf,
        req: Request<Vec<u8>>,
        responder: RequestAsyncResponder,
    ) {
        let task = ProtocolTask {
            repo_root,
            req,
            responder,
        };
        if let Err(err) = self.tx.try_send(task) {
            let returned = match err {
                mpsc::TrySendError::Full(t) | mpsc::TrySendError::Disconnected(t) => t,
            };
            returned.responder.respond(text_response(
                StatusCode::SERVICE_UNAVAILABLE,
                "Protocol worker queue busy",
            ));
        }
    }
}

/// Custom protocol handler for `aklauncher` (`http://aklauncher.localhost/...`).
pub fn handle_aklauncher_request(
    repo_root: &Path,
    req: Request<Vec<u8>>,
) -> Response<Cow<'static, [u8]>> {
    handle_aklauncher_request_with_dirs(repo_root, &asset_cache_dir(), &custom_bgm_dir(), req)
}

/// Custom protocol handler with explicit `cache_dir` (for `/cache/<rest>` routing & isolated tests).
#[cfg(test)]
pub fn handle_aklauncher_request_with_cache(
    repo_root: &Path,
    cache_dir: &Path,
    req: Request<Vec<u8>>,
) -> Response<Cow<'static, [u8]>> {
    handle_aklauncher_request_with_dirs(repo_root, cache_dir, &custom_bgm_dir(), req)
}

/// Custom protocol handler with explicit `cache_dir` and `bgm_dir`.
pub fn handle_aklauncher_request_with_dirs(
    repo_root: &Path,
    cache_dir: &Path,
    bgm_dir: &Path,
    req: Request<Vec<u8>>,
) -> Response<Cow<'static, [u8]>> {
    let raw_path = req.uri().path();
    let trimmed_raw = raw_path.trim_start_matches('/');
    let decoded_segments: Vec<String> = if trimmed_raw.is_empty() {
        vec!["index.html".to_string()]
    } else {
        let mut segs = Vec::new();
        for raw_seg in trimmed_raw.split('/') {
            let Some(dec) = percent_decode_path(raw_seg) else {
                return text_response(StatusCode::BAD_REQUEST, "Invalid URI encoding");
            };
            if dec.contains('\0') || dec.contains('\\') || dec.contains('/') || dec.contains(':') {
                return text_response(StatusCode::FORBIDDEN, "Forbidden path");
            }
            if !is_safe_segment(&dec) {
                return text_response(StatusCode::FORBIDDEN, "Invalid path segment");
            }
            segs.push(dec);
        }
        segs
    };

    let segments: Vec<&str> = decoded_segments.iter().map(|s| s.as_str()).collect();

    let resolved: Result<Option<PathBuf>, ()> = match segments.as_slice() {
        ["custom", filename] => resolve_contained_file(&custom_backgrounds_dir(repo_root), &[filename]),
        ["custom", ..] => Err(()),
        ["custom-bgm", filename] => {
            let ext = Path::new(filename)
                .extension()
                .and_then(|e| e.to_str())
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_default();
            if !is_supported_bgm_ext(&ext) || !is_custom_bgm_ancestry_safe(bgm_dir) {
                Err(())
            } else {
                resolve_contained_file(bgm_dir, &[filename])
            }
        }
        ["custom-bgm", ..] => Err(()),
        ["illusts", filename] => {
            let mut found = Ok(None);
            for dir in custom_illusts_dirs(repo_root) {
                match resolve_contained_file(&dir, &[filename]) {
                    Ok(Some(p)) => {
                        found = Ok(Some(p));
                        break;
                    }
                    Ok(None) => {}
                    Err(()) => {
                        found = Err(());
                        break;
                    }
                }
            }
            found
        }
        ["illusts", ..] => Err(()),
        ["bundled-cache", rest @ ..] => {
            if rest.is_empty() || !is_allowed_cache_bucket(rest[0]) {
                Err(())
            } else if rest[0] == "bgms" {
                if rest.len() != 3 {
                    Err(())
                } else {
                    let bdir = bundled_cache_dir(repo_root);
                    let item_dir = bdir.join("bgms").join(rest[1]);
                    if !item_dir.exists() {
                        Ok(None)
                    } else if let Some(audio_file) = valid_bgm_manifest_audio_file(&item_dir) {
                        if rest[2] == audio_file || rest[2] == "manifest.json" {
                            resolve_contained_file(&bdir, rest)
                        } else {
                            Err(())
                        }
                    } else {
                        Err(())
                    }
                }
            } else {
                resolve_contained_file(&bundled_cache_dir(repo_root), rest)
            }
        }
        ["cache", rest @ ..] => {
            if rest.is_empty() || !is_allowed_cache_bucket(rest[0]) {
                Err(())
            } else if rest[0] == "bgms" {
                if rest.len() != 3 {
                    Err(())
                } else {
                    let bundled_dir = bundled_cache_dir(repo_root);
                    let user_item_dir = cache_dir.join("bgms").join(rest[1]);
                    let bundled_item_dir = bundled_dir.join("bgms").join(rest[1]);
                    if let Some(audio_file) = valid_bgm_manifest_audio_file(&user_item_dir) {
                        if rest[2] == audio_file || rest[2] == "manifest.json" {
                            resolve_contained_file(cache_dir, rest)
                        } else {
                            Err(())
                        }
                    } else if let Some(audio_file) = valid_bgm_manifest_audio_file(&bundled_item_dir) {
                        if rest[2] == audio_file || rest[2] == "manifest.json" {
                            resolve_contained_file(&bundled_dir, rest)
                        } else {
                            Err(())
                        }
                    } else if user_item_dir.exists() || bundled_item_dir.exists() {
                        Err(())
                    } else {
                        Ok(None)
                    }
                }
            } else {
                let bundled_dir = bundled_cache_dir(repo_root);
                if rest.len() >= 3 {
                    let user_item_dir = cache_dir.join(rest[0]).join(rest[1]);
                    let bundled_item_dir = bundled_dir.join(rest[0]).join(rest[1]);
                    let user_manifest_ok = has_valid_manifest_v1(&user_item_dir);
                    let bundled_manifest_ok = has_valid_manifest_v1(&bundled_item_dir);
                    if user_manifest_ok {
                        // Complete user asset: resolve strictly from user cache so files never mix across roots.
                        resolve_contained_file(cache_dir, rest)
                    } else if bundled_manifest_ok {
                        // Incomplete/unmanifested user dir must not shadow a valid bundled asset.
                        resolve_contained_file(&bundled_dir, rest)
                    } else {
                        match resolve_contained_file(cache_dir, rest) {
                            Ok(Some(p)) => Ok(Some(p)),
                            Ok(None) => resolve_contained_file(&bundled_dir, rest),
                            Err(()) => Err(()),
                        }
                    }
                } else {
                    match resolve_contained_file(cache_dir, rest) {
                        Ok(Some(p)) => Ok(Some(p)),
                        Ok(None) => resolve_contained_file(&bundled_dir, rest),
                        Err(()) => Err(()),
                    }
                }
            }
        }
        _ => resolve_contained_file(&repo_root.join("ak-launcher-ui"), &segments),
    };

    match resolved {
        Ok(Some(path)) => serve_file(&path, &req),
        Ok(None) => text_response(StatusCode::NOT_FOUND, "Not found"),
        Err(()) => text_response(StatusCode::FORBIDDEN, "Forbidden path"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_repo() -> PathBuf {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = env::temp_dir().join(format!("akcs_proto_test_{ts}"));
        fs::create_dir_all(dir.join("ak-launcher-ui")).unwrap();
        fs::create_dir_all(dir.join("ak-companion").join("custom_backgrounds")).unwrap();
        fs::create_dir_all(dir.join("assets").join("custom_illusts")).unwrap();
        fs::write(dir.join("ak-launcher-ui").join("index.html"), b"<html>OK</html>").unwrap();
        fs::write(
            dir.join("ak-companion")
                .join("custom_backgrounds")
                .join("clip.mp4"),
            b"0123456789ABCDEF",
        )
        .unwrap();
        fs::write(
            dir.join("assets")
                .join("custom_illusts")
                .join("illust_char_002_amiya_2.png"),
            b"\x89PNG\r\n\x1a\nTEST",
        )
        .unwrap();
        dir
    }

    #[test]
    fn serves_ui_custom_and_illusts_with_mimes() {
        let root = make_temp_repo();

        let req = Request::builder()
            .uri("aklauncher://localhost/")
            .body(Vec::new())
            .unwrap();
        let res = handle_aklauncher_request(&root, req);
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(res.headers()[header::CONTENT_TYPE], "text/html; charset=utf-8");
        assert_eq!(&res.body()[..], b"<html>OK</html>");

        let req_illust = Request::builder()
            .uri("aklauncher://localhost/illusts/illust_char_002_amiya_2.png")
            .body(Vec::new())
            .unwrap();
        let res_illust = handle_aklauncher_request(&root, req_illust);
        assert_eq!(res_illust.status(), StatusCode::OK);
        assert_eq!(res_illust.headers()[header::CONTENT_TYPE], "image/png");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn supports_video_byte_ranges_and_rejects_bad_range() {
        let root = make_temp_repo();

        let req = Request::builder()
            .uri("aklauncher://localhost/custom/clip.mp4")
            .header(header::RANGE, "bytes=4-9")
            .body(Vec::new())
            .unwrap();
        let res = handle_aklauncher_request(&root, req);
        assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(res.headers()[header::CONTENT_TYPE], "video/mp4");
        assert_eq!(res.headers()[header::ACCEPT_RANGES], "bytes");
        assert_eq!(res.headers()[header::CONTENT_RANGE], "bytes 4-9/16");
        assert_eq!(&res.body()[..], b"456789");

        let req_bad = Request::builder()
            .uri("aklauncher://localhost/custom/clip.mp4")
            .header(header::RANGE, "bytes=999-1000")
            .body(Vec::new())
            .unwrap();
        let res_bad = handle_aklauncher_request(&root, req_bad);
        assert_eq!(res_bad.status(), StatusCode::RANGE_NOT_SATISFIABLE);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn blocks_path_traversal_and_nul_bytes() {
        let root = make_temp_repo();
        for bad_uri in [
            "aklauncher://localhost/../Cargo.toml",
            "aklauncher://localhost/%2e%2e/Cargo.toml",
            "aklauncher://localhost/custom/..%2F..%2FCargo.toml",
            "aklauncher://localhost/custom/%2e%2e%2fmain.rs",
            "aklauncher://localhost/custom/a%5cb.png",
            "aklauncher://localhost/..%5cCargo.toml",
            "aklauncher://localhost/custom/sub/clip.mp4",
            "aklauncher://localhost/C:/Windows/win.ini",
            "aklauncher://localhost/index.html%00.png",
        ] {
            let req = Request::builder().uri(bad_uri).body(Vec::new()).unwrap();
            let res = handle_aklauncher_request(&root, req);
            assert!(
                res.status() == StatusCode::FORBIDDEN || res.status() == StatusCode::BAD_REQUEST,
                "Expected 403/400 for {bad_uri}, got {}",
                res.status()
            );
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn serves_cache_spine_audio_mimes_and_wav_ranges() {
        let root = make_temp_repo();
        let cache = root.join("_test_asset_cache");
        let dyn_dir = cache.join("dynchars").join("char_1037_amiya3_sale#13");
        let voice_dir = cache.join("voices").join("char_1037_amiya3_cn");
        fs::create_dir_all(&dyn_dir).unwrap();
        fs::create_dir_all(&voice_dir).unwrap();
        fs::write(dyn_dir.join("char.skel"), b"\x01\x02SKEL_BIN").unwrap();
        fs::write(dyn_dir.join("char.atlas"), b"page.png\nsize: 1024,1024\n").unwrap();
        fs::write(voice_dir.join("CN_001.wav"), b"RIFF01234567WAVEfmt ").unwrap();
        fs::write(voice_dir.join("CN_002.ogg"), b"OggS_DATA").unwrap();
        fs::write(voice_dir.join("CN_003.mp3"), b"ID3_DATA").unwrap();

        let req_skel = Request::builder()
            .uri("aklauncher://localhost/cache/dynchars/char_1037_amiya3_sale%2313/char.skel?v=1")
            .body(Vec::new())
            .unwrap();
        let res_skel = handle_aklauncher_request_with_cache(&root, &cache, req_skel);
        assert_eq!(res_skel.status(), StatusCode::OK);
        assert_eq!(res_skel.headers()[header::CONTENT_TYPE], "application/octet-stream");
        assert_eq!(&res_skel.body()[..], b"\x01\x02SKEL_BIN");

        let req_atlas = Request::builder()
            .uri("aklauncher://localhost/cache/dynchars/char_1037_amiya3_sale%2313/char.atlas")
            .body(Vec::new())
            .unwrap();
        let res_atlas = handle_aklauncher_request_with_cache(&root, &cache, req_atlas);
        assert_eq!(res_atlas.status(), StatusCode::OK);
        assert_eq!(res_atlas.headers()[header::CONTENT_TYPE], "text/plain; charset=utf-8");

        let req_wav_range = Request::builder()
            .uri("aklauncher://localhost/cache/voices/char_1037_amiya3_cn/CN_001.wav")
            .header(header::RANGE, "bytes=4-11")
            .body(Vec::new())
            .unwrap();
        let res_wav_range = handle_aklauncher_request_with_cache(&root, &cache, req_wav_range);
        assert_eq!(res_wav_range.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(res_wav_range.headers()[header::CONTENT_TYPE], "audio/wav");
        assert_eq!(res_wav_range.headers()[header::ACCEPT_RANGES], "bytes");
        assert_eq!(res_wav_range.headers()[header::CONTENT_RANGE], "bytes 4-11/20");
        assert_eq!(&res_wav_range.body()[..], b"01234567");

        let req_wav_bad_range = Request::builder()
            .uri("aklauncher://localhost/cache/voices/char_1037_amiya3_cn/CN_001.wav")
            .header(header::RANGE, "bytes=999-")
            .body(Vec::new())
            .unwrap();
        let res_wav_bad = handle_aklauncher_request_with_cache(&root, &cache, req_wav_bad_range);
        assert_eq!(res_wav_bad.status(), StatusCode::RANGE_NOT_SATISFIABLE);

        let req_ogg = Request::builder()
            .uri("aklauncher://localhost/cache/voices/char_1037_amiya3_cn/CN_002.ogg")
            .body(Vec::new())
            .unwrap();
        let res_ogg = handle_aklauncher_request_with_cache(&root, &cache, req_ogg);
        assert_eq!(res_ogg.status(), StatusCode::OK);
        assert_eq!(res_ogg.headers()[header::CONTENT_TYPE], "audio/ogg");

        let req_mp3 = Request::builder()
            .uri("aklauncher://localhost/cache/voices/char_1037_amiya3_cn/CN_003.mp3")
            .body(Vec::new())
            .unwrap();
        let res_mp3 = handle_aklauncher_request_with_cache(&root, &cache, req_mp3);
        assert_eq!(res_mp3.status(), StatusCode::OK);
        assert_eq!(res_mp3.headers()[header::CONTENT_TYPE], "audio/mpeg");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn blocks_cache_traversal_and_invalid_segments() {
        let root = make_temp_repo();
        let cache = root.join("_test_asset_cache");
        fs::create_dir_all(&cache).unwrap();
        fs::write(root.join("secret.txt"), b"TOP_SECRET").unwrap();

        for bad_uri in [
            "aklauncher://localhost/cache",
            "aklauncher://localhost/cache/",
            "aklauncher://localhost/cache/../secret.txt",
            "aklauncher://localhost/cache/%2e%2e/secret.txt",
            "aklauncher://localhost/cache/dynchars/..%2f..%2fsecret.txt",
            "aklauncher://localhost/cache/dynchars/%2e%2e%2fsecret.txt",
            "aklauncher://localhost/cache/voices/a%5cb.wav",
            "aklauncher://localhost/cache/..%5csecret.txt",
            "aklauncher://localhost/cache/voices/CN_001.wav%00.txt",
            "aklauncher://localhost/cache/C:/Windows/win.ini",
        ] {
            let req = Request::builder().uri(bad_uri).body(Vec::new()).unwrap();
            let res = handle_aklauncher_request_with_cache(&root, &cache, req);
            assert!(
                res.status() == StatusCode::FORBIDDEN || res.status() == StatusCode::BAD_REQUEST,
                "Expected 403/400 for {bad_uri}, got {}",
                res.status()
            );
        }
        assert_eq!(
            encode_rel_url_path("dynchars/char_1037_amiya3_sale#13/", true).as_deref(),
            Some("dynchars/char_1037_amiya3_sale%2313/")
        );
        assert_eq!(encode_rel_url_path("../evil", false), None);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn serves_bundled_cache_fallback_and_prefers_user_cache() {
        let root = make_temp_repo();
        let user_cache = root.join("_test_user_cache");
        let bundled = bundled_cache_dir(&root).join("homebgs").join("bg_laterano_1");
        fs::create_dir_all(&user_cache).unwrap();
        fs::create_dir_all(&bundled).unwrap();
        fs::write(bundled.join("bg.webp"), b"BUNDLED_WEBP").unwrap();

        // Missing from user cache -> falls back cleanly to bundled_cache
        let req1 = Request::builder()
            .uri("aklauncher://localhost/cache/homebgs/bg_laterano_1/bg.webp")
            .body(Vec::new())
            .unwrap();
        let res1 = handle_aklauncher_request_with_cache(&root, &user_cache, req1);
        assert_eq!(res1.status(), StatusCode::OK);
        assert_eq!(&res1.body()[..], b"BUNDLED_WEBP");

        // Present in user cache -> prefers user cache over bundled_cache
        let user_bg = user_cache.join("homebgs").join("bg_laterano_1");
        fs::create_dir_all(&user_bg).unwrap();
        fs::write(user_bg.join("bg.webp"), b"USER_WEBP").unwrap();
        let req2 = Request::builder()
            .uri("aklauncher://localhost/cache/homebgs/bg_laterano_1/bg.webp")
            .body(Vec::new())
            .unwrap();
        let res2 = handle_aklauncher_request_with_cache(&root, &user_cache, req2);
        assert_eq!(res2.status(), StatusCode::OK);
        assert_eq!(&res2.body()[..], b"USER_WEBP");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn resolves_repo_root_directly_when_exe_lives_in_repo_root() {
        let root = make_temp_repo();
        fs::create_dir_all(root.join("scripts")).unwrap();
        let nested_build = root.join("ak-companion").join("build");
        let nested_target = root
            .join("ak-companion")
            .join("target")
            .join("release");
        fs::create_dir_all(&nested_build).unwrap();
        fs::create_dir_all(&nested_target).unwrap();

        // Primary case: ArknightsCS.exe placed directly at <repo_root>\ArknightsCS.exe
        let root_exe = root.join("ArknightsCS.exe");
        let root_exe_dir = root_exe.parent().unwrap();
        assert!(looks_like_repo_root(root_exe_dir));
        assert_eq!(find_repo_root_from(root_exe_dir), Some(root.clone()));

        // Secondary case: ak-companion\build\ArknightsCS.exe
        let build_exe = nested_build.join("ArknightsCS.exe");
        assert_eq!(
            find_repo_root_from(build_exe.parent().unwrap()),
            Some(root.clone())
        );

        // Cargo build dir case: ak-companion\target\release\ak-companion.exe
        let target_exe = nested_target.join("ak-companion.exe");
        assert_eq!(
            find_repo_root_from(target_exe.parent().unwrap()),
            Some(root.clone())
        );

        // Unrelated directory without scripts/ should not match
        let unrelated = env::temp_dir().join(format!(
            "akcs_not_repo_{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(unrelated.join("ak-launcher-ui")).unwrap();
        assert!(!looks_like_repo_root(&unrelated));
        assert_eq!(find_repo_root_from(&unrelated), None);

        let _ = fs::remove_dir_all(&unrelated);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn caps_suffix_ranges_and_full_get_response_size() {
        let huge_len = 100 * 1024 * 1024;
        // Suffix range exceeding 16 MiB must be capped to MAX_EXPLICIT_RANGE_BYTES
        let (start, end) = parse_byte_range("bytes=-999999999", huge_len).unwrap();
        assert_eq!(end, huge_len - 1);
        assert_eq!(end - start + 1, MAX_EXPLICIT_RANGE_BYTES);

        // Zero suffix is unsatisfiable
        assert_eq!(parse_byte_range("bytes=-0", huge_len), None);

        // Full GET exceeding buffer limit returns 413 Payload Too Large
        let root = make_temp_repo();
        let big_file = root.join("ak-companion").join("custom_backgrounds").join("big.mp4");
        fs::write(&big_file, vec![0xABu8; 2048]).unwrap();
        let req = Request::builder()
            .uri("aklauncher://localhost/custom/big.mp4")
            .body(Vec::new())
            .unwrap();
        let res = serve_file_with_limit(&big_file, &req, 1024);
        assert_eq!(res.status(), StatusCode::PAYLOAD_TOO_LARGE);
        assert_eq!(res.headers()[header::ACCEPT_RANGES], "bytes");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn registers_ogg_and_m4a_audio_mimes() {
        assert_eq!(mime_for_path(Path::new("voice.ogg")), "audio/ogg");
        assert_eq!(mime_for_path(Path::new("voice.m4a")), "audio/mp4");
        assert_eq!(mime_for_path(Path::new("voice.wav")), "audio/wav");
        assert_eq!(mime_for_path(Path::new("voice.mp3")), "audio/mpeg");
    }

    #[test]
    fn isolates_bundled_cache_from_incomplete_user_cache() {
        let root = make_temp_repo();
        let user_cache = root.join("_test_user_cache");
        let bundled_dyn = bundled_cache_dir(&root)
            .join("dynchars")
            .join("char_1037_amiya3_sale__13");
        let user_dyn = user_cache
            .join("dynchars")
            .join("char_1037_amiya3_sale__13");
        fs::create_dir_all(&bundled_dyn).unwrap();
        fs::create_dir_all(&user_dyn).unwrap();

        fs::write(bundled_dyn.join("manifest.json"), r#"{"schema_version":1}"#).unwrap();
        fs::write(bundled_dyn.join("page_0.png"), b"BUNDLED_PAGE").unwrap();
        fs::write(bundled_dyn.join("model.skel"), b"BUNDLED_SKEL").unwrap();

        // Simulate interrupted user extraction: partial page_0.png without manifest.json
        fs::write(user_dyn.join("page_0.png"), b"PARTIAL_USER_PAGE").unwrap();

        // /bundled-cache/ always serves bundled directly
        let req_b = Request::builder()
            .uri("aklauncher://localhost/bundled-cache/dynchars/char_1037_amiya3_sale__13/page_0.png")
            .body(Vec::new())
            .unwrap();
        let res_b = handle_aklauncher_request_with_cache(&root, &user_cache, req_b);
        assert_eq!(res_b.status(), StatusCode::OK);
        assert_eq!(&res_b.body()[..], b"BUNDLED_PAGE");

        // /cache/ must NOT let partial unmanifested user file shadow valid bundled asset
        let req_c = Request::builder()
            .uri("aklauncher://localhost/cache/dynchars/char_1037_amiya3_sale__13/page_0.png")
            .body(Vec::new())
            .unwrap();
        let res_c = handle_aklauncher_request_with_cache(&root, &user_cache, req_c);
        assert_eq!(res_c.status(), StatusCode::OK);
        assert_eq!(&res_c.body()[..], b"BUNDLED_PAGE");

        // Once user extraction completes with manifest.json, /cache/ serves ONLY user cache
        // and does NOT mix in bundled files when a file is absent from user cache.
        fs::write(user_dyn.join("manifest.json"), r#"{"schema_version":1}"#).unwrap();
        let req_u = Request::builder()
            .uri("aklauncher://localhost/cache/dynchars/char_1037_amiya3_sale__13/page_0.png")
            .body(Vec::new())
            .unwrap();
        let res_u = handle_aklauncher_request_with_cache(&root, &user_cache, req_u);
        assert_eq!(res_u.status(), StatusCode::OK);
        assert_eq!(&res_u.body()[..], b"PARTIAL_USER_PAGE");

        let req_u_missing = Request::builder()
            .uri("aklauncher://localhost/cache/dynchars/char_1037_amiya3_sale__13/model.skel")
            .body(Vec::new())
            .unwrap();
        let res_u_missing = handle_aklauncher_request_with_cache(&root, &user_cache, req_u_missing);
        assert_eq!(res_u_missing.status(), StatusCode::NOT_FOUND);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn serves_custom_bgm_and_cache_bgms_with_range_and_blocks_traversal() {
        let root = make_temp_repo();
        let user_cache = root.join("_test_user_cache");
        let bgm_dir = root.join("ArknightsCS").join("custom_media").join("bgm");
        fs::create_dir_all(&user_cache).unwrap();
        fs::create_dir_all(&bgm_dir).unwrap();

        fs::write(bgm_dir.join("lone_trail.flac"), b"fLaC0123456789ABCDEF").unwrap();
        fs::write(bgm_dir.join("theme.oga"), b"OggS_OGA_STREAM").unwrap();
        fs::write(bgm_dir.join("evil.html"), b"<script>alert(1)</script>").unwrap();

        // /custom-bgm/<filename> full GET & HTTP Range support
        let req_flac = Request::builder()
            .uri("aklauncher://localhost/custom-bgm/lone_trail.flac")
            .header(header::RANGE, "bytes=4-13")
            .body(Vec::new())
            .unwrap();
        let res_flac = handle_aklauncher_request_with_dirs(&root, &user_cache, &bgm_dir, req_flac);
        assert_eq!(res_flac.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(res_flac.headers()[header::CONTENT_TYPE], "audio/flac");
        assert_eq!(res_flac.headers()[header::CONTENT_RANGE], "bytes 4-13/20");
        assert_eq!(&res_flac.body()[..], b"0123456789");

        let req_oga = Request::builder()
            .uri("aklauncher://localhost/custom-bgm/theme.oga")
            .body(Vec::new())
            .unwrap();
        let res_oga = handle_aklauncher_request_with_dirs(&root, &user_cache, &bgm_dir, req_oga);
        assert_eq!(res_oga.status(), StatusCode::OK);
        assert_eq!(res_oga.headers()[header::CONTENT_TYPE], "audio/ogg");

        // Disallowed extension & path traversal on /custom-bgm/ must be rejected
        for bad_uri in [
            "aklauncher://localhost/custom-bgm",
            "aklauncher://localhost/custom-bgm/",
            "aklauncher://localhost/custom-bgm/evil.html",
            "aklauncher://localhost/custom-bgm/sub/lone_trail.flac",
            "aklauncher://localhost/custom-bgm/..%2f..%2fCargo.toml",
            "aklauncher://localhost/custom-bgm/%2e%2e/lone_trail.flac",
            "aklauncher://localhost/custom-bgm/a%5cb.mp3",
            "aklauncher://localhost/custom-bgm/lone_trail.flac%00.mp3",
        ] {
            let req = Request::builder().uri(bad_uri).body(Vec::new()).unwrap();
            let res = handle_aklauncher_request_with_dirs(&root, &user_cache, &bgm_dir, req);
            assert!(
                res.status() == StatusCode::FORBIDDEN || res.status() == StatusCode::BAD_REQUEST,
                "Expected 403/400 for {bad_uri}, got {}",
                res.status()
            );
        }

        // /cache/bgms/<safe_id>/<audio_file> requires valid manifest.json (kind == "bgm", non-empty audio_file)
        let bgm_item = user_cache.join("bgms").join("m_sys_void");
        fs::create_dir_all(&bgm_item).unwrap();
        fs::write(bgm_item.join("track.ogg"), b"OggS_OFFICIAL_BGM").unwrap();
        fs::write(bgm_item.join("unlisted.ogg"), b"OggS_UNLISTED").unwrap();

        // Missing manifest.json -> Forbidden
        let req_no_mf = Request::builder()
            .uri("aklauncher://localhost/cache/bgms/m_sys_void/track.ogg")
            .body(Vec::new())
            .unwrap();
        let res_no_mf = handle_aklauncher_request_with_dirs(&root, &user_cache, &bgm_dir, req_no_mf);
        assert_eq!(res_no_mf.status(), StatusCode::FORBIDDEN);

        // Wrong kind or empty audio_file -> Forbidden
        fs::write(
            bgm_item.join("manifest.json"),
            r#"{"schema_version":1,"kind":"voice","audio_file":"track.ogg"}"#,
        )
        .unwrap();
        let req_bad_kind = Request::builder()
            .uri("aklauncher://localhost/cache/bgms/m_sys_void/track.ogg")
            .body(Vec::new())
            .unwrap();
        assert_eq!(
            handle_aklauncher_request_with_dirs(&root, &user_cache, &bgm_dir, req_bad_kind).status(),
            StatusCode::FORBIDDEN
        );

        fs::write(
            bgm_item.join("manifest.json"),
            r#"{"schema_version":1,"kind":"bgm","audio_file":""}"#,
        )
        .unwrap();
        let req_empty_af = Request::builder()
            .uri("aklauncher://localhost/cache/bgms/m_sys_void/track.ogg")
            .body(Vec::new())
            .unwrap();
        assert_eq!(
            handle_aklauncher_request_with_dirs(&root, &user_cache, &bgm_dir, req_empty_af).status(),
            StatusCode::FORBIDDEN
        );

        // Valid manifest -> 200 OK for declared audio_file, 403 for undeclared sibling file & unknown bucket
        fs::write(
            bgm_item.join("manifest.json"),
            r#"{"schema_version":1,"kind":"bgm","bgm_id":"m_sys_void","audio_file":"track.ogg"}"#,
        )
        .unwrap();
        let req_ok = Request::builder()
            .uri("aklauncher://localhost/cache/bgms/m_sys_void/track.ogg")
            .body(Vec::new())
            .unwrap();
        let res_ok = handle_aklauncher_request_with_dirs(&root, &user_cache, &bgm_dir, req_ok);
        assert_eq!(res_ok.status(), StatusCode::OK);
        assert_eq!(res_ok.headers()[header::CONTENT_TYPE], "audio/ogg");
        assert_eq!(&res_ok.body()[..], b"OggS_OFFICIAL_BGM");

        let req_unlisted = Request::builder()
            .uri("aklauncher://localhost/cache/bgms/m_sys_void/unlisted.ogg")
            .body(Vec::new())
            .unwrap();
        assert_eq!(
            handle_aklauncher_request_with_dirs(&root, &user_cache, &bgm_dir, req_unlisted).status(),
            StatusCode::FORBIDDEN
        );

        let req_unknown_bucket = Request::builder()
            .uri("aklauncher://localhost/cache/evil_bucket/m_sys_void/track.ogg")
            .body(Vec::new())
            .unwrap();
        assert_eq!(
            handle_aklauncher_request_with_dirs(&root, &user_cache, &bgm_dir, req_unknown_bucket).status(),
            StatusCode::FORBIDDEN
        );

        let _ = fs::remove_dir_all(&root);
    }
}
