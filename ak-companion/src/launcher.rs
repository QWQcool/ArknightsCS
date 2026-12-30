use std::collections::{HashMap, HashSet};
use std::env;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::os::windows::fs::MetadataExt;
use std::os::windows::io::AsRawHandle;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, RwLock};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{json, Map, Value};
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE};
use windows_sys::Win32::Storage::FileSystem::{
    LockFileEx, MoveFileExW, UnlockFileEx, FILE_ATTRIBUTE_REPARSE_POINT, LOCKFILE_EXCLUSIVE_LOCK,
    MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::IO::OVERLAPPED;
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::{
    OpenProcess, TerminateProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE,
};
use windows_sys::Win32::UI::Controls::Dialogs::{
    GetOpenFileNameW, OFN_EXPLORER, OFN_FILEMUSTEXIST, OFN_NOCHANGEDIR, OFN_PATHMUSTEXIST,
    OPENFILENAMEW,
};
use windows_sys::Win32::UI::Shell::ShellExecuteW;
use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

use crate::protocol::{
    asset_cache_dir, bundled_cache_dir, custom_backgrounds_dir, custom_bgm_dir,
    custom_illusts_dirs, encode_rel_url_path, encode_uri_component, is_supported_bgm_ext,
    primary_custom_illusts_dir,
};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const MAX_IMPORT_BYTES: u64 = 200 * 1024 * 1024; // 200 MiB safety limit
const MAX_HTTP_RESPONSE_BYTES: usize = 4 * 1024 * 1024; // 4 MiB cap for local JSON HTTP responses
const MAX_JSON_STDOUT_BYTES: usize = 8 * 1024 * 1024; // 8 MiB cap for helper JSON stdout
const MAX_STDERR_LINE_BYTES: u64 = 64 * 1024; // 64 KiB per stderr line read chunk
const MAX_STDERR_TAIL_LINES: usize = 12;
const MAX_STDERR_LINE_CHARS: usize = 512;
const MAX_STDERR_LOG_LINES: usize = 2000;
const DROP_TOKEN_TTL: Duration = Duration::from_secs(600);
const MAX_PENDING_DROPS: usize = 64;

static TMP_FILE_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Copy)]
pub struct CompanionSnapshot {
    pub console_visible: bool,
    pub rail_visible: bool,
    pub hud_visible: bool,
    pub hud_locked: bool,
}

impl CompanionSnapshot {
    pub fn to_json(self) -> Value {
        json!({
            "console_visible": self.console_visible,
            "rail_visible": self.rail_visible,
            "hud_visible": self.hud_visible,
            "hud_locked": self.hud_locked,
        })
    }
}

#[derive(Debug, Clone)]
pub struct ActiveTask {
    pub id: u64,
    pub name: String,
}

struct SettingsWriteJob {
    repo_root: PathBuf,
    patch: Map<String, Value>,
    on_done: Box<dyn FnOnce(Result<(Map<String, Value>, u64), String>) + Send + 'static>,
}

/// Tracks launcher-owned child processes:
/// - Transient helpers/extractors/maintenance tasks live in a Windows Job Object with
///   `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` so launcher exit/crash terminates them reliably.
/// - Pre-flight launch scripts are tracked separately and removed from cancellation as soon as
///   the game reaches confirmed readiness (or when `-KeepServer` is enabled), preserving live
///   game sessions and intentional background servers.
pub struct ChildProcessTracker {
    transient_job: Mutex<Option<usize>>,
    transient_pids: Mutex<HashSet<u32>>,
    pending_launch_pids: Mutex<HashMap<u64, u32>>,
}

impl ChildProcessTracker {
    fn new() -> Self {
        let job_handle = unsafe {
            let h = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if h.is_null() || h == INVALID_HANDLE_VALUE {
                None
            } else {
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let ok = SetInformationJobObject(
                    h,
                    JobObjectExtendedLimitInformation,
                    &info as *const _ as *const _,
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                );
                if ok == 0 {
                    CloseHandle(h);
                    None
                } else {
                    Some(h as usize)
                }
            }
        };
        Self {
            transient_job: Mutex::new(job_handle),
            transient_pids: Mutex::new(HashSet::new()),
            pending_launch_pids: Mutex::new(HashMap::new()),
        }
    }

    fn register_transient(&self, child: &Child) {
        let pid = child.id();
        if let Ok(mut pids) = self.transient_pids.lock() {
            pids.insert(pid);
        }
        if let Ok(guard) = self.transient_job.lock() {
            if let Some(raw_job) = *guard {
                unsafe {
                    let _ = AssignProcessToJobObject(
                        raw_job as HANDLE,
                        child.as_raw_handle() as HANDLE,
                    );
                }
            }
        }
    }

    fn unregister_transient(&self, pid: u32) {
        if let Ok(mut pids) = self.transient_pids.lock() {
            pids.remove(&pid);
        }
    }

    fn register_pending_launch(&self, task_id: u64, pid: u32) {
        if let Ok(mut map) = self.pending_launch_pids.lock() {
            map.insert(task_id, pid);
        }
    }

    fn mark_launch_retained(&self, task_id: u64) {
        if let Ok(mut map) = self.pending_launch_pids.lock() {
            map.remove(&task_id);
        }
    }

    pub fn shutdown(&self) {
        if let Ok(mut guard) = self.transient_job.lock() {
            if let Some(raw_job) = guard.take() {
                unsafe {
                    let h = raw_job as HANDLE;
                    let _ = TerminateJobObject(h, 1);
                    let _ = CloseHandle(h);
                }
            }
        }
        let leftover_transient: Vec<u32> = self
            .transient_pids
            .lock()
            .map(|mut s| s.drain().collect())
            .unwrap_or_default();
        for pid in leftover_transient {
            terminate_pid_best_effort(pid);
        }
        let leftover_launches: Vec<u32> = self
            .pending_launch_pids
            .lock()
            .map(|mut m| m.drain().map(|(_, pid)| pid).collect())
            .unwrap_or_default();
        for pid in leftover_launches {
            let _ = Command::new("taskkill")
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .creation_flags(CREATE_NO_WINDOW)
                .status();
            terminate_pid_best_effort(pid);
        }
    }
}

impl Drop for ChildProcessTracker {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.transient_job.lock() {
            if let Some(raw_job) = guard.take() {
                unsafe {
                    let _ = CloseHandle(raw_job as HANDLE);
                }
            }
        }
    }
}

fn terminate_pid_best_effort(pid: u32) {
    if pid == 0 {
        return;
    }
    unsafe {
        let h = OpenProcess(PROCESS_TERMINATE, 0, pid);
        if !h.is_null() && h != INVALID_HANDLE_VALUE {
            let _ = TerminateProcess(h, 1);
            let _ = CloseHandle(h);
        }
    }
}

struct FileLockGuard {
    file: File,
}

impl FileLockGuard {
    fn acquire(lock_path: &Path) -> Result<Self, String> {
        if let Some(parent) = lock_path.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("无法创建锁目录 {}: {e}", parent.display()))?;
        }
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .open(lock_path)
            .map_err(|e| format!("无法打开锁文件 {}: {e}", lock_path.display()))?;
        let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
        let ok = unsafe {
            LockFileEx(
                file.as_raw_handle() as HANDLE,
                LOCKFILE_EXCLUSIVE_LOCK,
                0,
                1,
                0,
                &mut overlapped,
            )
        };
        if ok == 0 {
            return Err(format!(
                "无法获取跨进程文件锁 {}: {}",
                lock_path.display(),
                io::Error::last_os_error()
            ));
        }
        Ok(Self { file })
    }
}

impl Drop for FileLockGuard {
    fn drop(&mut self) {
        let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
        unsafe {
            let _ = UnlockFileEx(
                self.file.as_raw_handle() as HANDLE,
                0,
                1,
                0,
                &mut overlapped,
            );
        }
    }
}

#[derive(Clone)]
pub struct LauncherContext {
    pub repo_root: PathBuf,
    pub cli_bridge_url: Option<String>,
    pub active_task: Arc<Mutex<Option<ActiveTask>>>,
    pub next_task_id: Arc<AtomicU64>,
    pub settings_lock: Arc<Mutex<()>>,
    pub settings_rev: Arc<AtomicU64>,
    settings_tx: mpsc::Sender<SettingsWriteJob>,
    pub asset_cache_rw: Arc<RwLock<()>>,
    pub asset_key_locks: Arc<Mutex<HashMap<String, Arc<Mutex<()>>>>>,
    pub child_tracker: Arc<ChildProcessTracker>,
    pub runtime_ports: Arc<Mutex<Option<(u16, u16)>>>,
    pub version_check_running: Arc<AtomicBool>,
    pub verify_symbols_running: Arc<AtomicBool>,
    pub cached_version_status: Arc<Mutex<Option<Value>>>,
    pending_drops: Arc<Mutex<HashMap<String, (Vec<PathBuf>, Instant)>>>,
    next_drop_id: Arc<AtomicU64>,
}

impl LauncherContext {
    pub fn new(repo_root: PathBuf, cli_bridge_url: Option<String>) -> Self {
        let sanitized_cli_bridge = cli_bridge_url
            .as_deref()
            .and_then(normalize_loopback_origin);
        let settings_lock = Arc::new(Mutex::new(()));
        let settings_rev = Arc::new(AtomicU64::new(0));
        let (settings_tx, settings_rx) = mpsc::channel::<SettingsWriteJob>();

        let worker_lock = Arc::clone(&settings_lock);
        let worker_rev = Arc::clone(&settings_rev);
        let _ = thread::Builder::new()
            .name("ak-settings-writer".to_string())
            .spawn(move || {
                while let Ok(job) = settings_rx.recv() {
                    let res = save_settings_patch_locked(
                        &job.repo_root,
                        &worker_lock,
                        &worker_rev,
                        &job.patch,
                    );
                    (job.on_done)(res);
                }
            });

        Self {
            repo_root,
            cli_bridge_url: sanitized_cli_bridge,
            active_task: Arc::new(Mutex::new(None)),
            next_task_id: Arc::new(AtomicU64::new(1)),
            settings_lock,
            settings_rev,
            settings_tx,
            asset_cache_rw: Arc::new(RwLock::new(())),
            asset_key_locks: Arc::new(Mutex::new(HashMap::new())),
            child_tracker: Arc::new(ChildProcessTracker::new()),
            runtime_ports: Arc::new(Mutex::new(None)),
            version_check_running: Arc::new(AtomicBool::new(false)),
            verify_symbols_running: Arc::new(AtomicBool::new(false)),
            cached_version_status: Arc::new(Mutex::new(None)),
            pending_drops: Arc::new(Mutex::new(HashMap::new())),
            next_drop_id: Arc::new(AtomicU64::new(1)),
        }
    }

    pub fn shutdown_children(&self) {
        self.child_tracker.shutdown();
    }

    pub fn set_runtime_ports(&self, server_port: u16, admin_port: u16) {
        if server_port == 0 {
            return;
        }
        if let Ok(mut guard) = self.runtime_ports.lock() {
            *guard = Some((server_port, admin_port));
        }
    }

    pub fn mint_drop_token(&self, raw_paths: &[PathBuf]) -> Option<(String, Vec<PathBuf>)> {
        let mut canonical_paths = Vec::new();
        for p in raw_paths {
            if let Ok(canon) = validate_dropped_media_source(p) {
                canonical_paths.push(canon);
            }
        }
        if canonical_paths.is_empty() {
            return None;
        }

        let seq = self.next_drop_id.fetch_add(1, Ordering::Relaxed);
        let now_nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0);
        let pid = std::process::id() as u64;
        let addr_entropy = (&canonical_paths as *const Vec<PathBuf> as usize) as u64;
        let mixed = now_nanos
            .wrapping_mul(0x9E37_79B9_7F4A_7C15)
            ^ pid.wrapping_mul(0xBF58_476D_1CE4_E5B9)
            ^ seq.wrapping_mul(0x94D0_49BB_1331_11EB)
            ^ addr_entropy.rotate_left(17);
        let token = format!("drop_{seq}_{mixed:016x}");

        let now = Instant::now();
        if let Ok(mut map) = self.pending_drops.lock() {
            map.retain(|_, (_, ts)| now.duration_since(*ts) <= DROP_TOKEN_TTL);
            while map.len() >= MAX_PENDING_DROPS {
                if let Some(oldest_key) = map
                    .iter()
                    .min_by_key(|(_, (_, ts))| *ts)
                    .map(|(k, _)| k.clone())
                {
                    map.remove(&oldest_key);
                } else {
                    break;
                }
            }
            map.insert(token.clone(), (canonical_paths.clone(), now));
        }

        Some((token, canonical_paths))
    }

    pub fn consume_drop_token(
        &self,
        drop_token: Option<&str>,
        requested_path: &str,
    ) -> Result<PathBuf, String> {
        let now = Instant::now();
        let mut map = self
            .pending_drops
            .lock()
            .map_err(|_| "拖放状态锁异常".to_string())?;
        map.retain(|_, (_, ts)| now.duration_since(*ts) <= DROP_TOKEN_TTL);

        let token_trimmed = drop_token.map(str::trim).filter(|s| !s.is_empty());
        if let Some(tok) = token_trimmed {
            let Some((paths, _)) = map.remove(tok) else {
                return Err("拖放令牌无效或已过期，请重新拖入文件".to_string());
            };
            if requested_path.trim().is_empty() {
                return paths
                    .into_iter()
                    .next()
                    .ok_or_else(|| "拖放令牌不包含有效文件".to_string());
            }
            let req_canon = validate_dropped_media_source(Path::new(requested_path))?;
            if paths.iter().any(|p| paths_equal_ci(p, &req_canon)) {
                return Ok(req_canon);
            }
            return Err("请求的路径与原生拖放文件不匹配".to_string());
        }

        // Backward-compatible fallback: still requires matching a real pending native drop
        // and consumes it one-time so arbitrary IPC paths can never be imported.
        if requested_path.trim().is_empty() {
            return Err("缺少拖放文件路径或令牌".to_string());
        }
        let req_canon = validate_dropped_media_source(Path::new(requested_path))?;
        let matched_key = map
            .iter()
            .find(|(_, (paths, _))| paths.iter().any(|p| paths_equal_ci(p, &req_canon)))
            .map(|(k, _)| k.clone());
        match matched_key {
            Some(k) => {
                map.remove(&k);
                Ok(req_canon)
            }
            None => Err("未验证的拖放来源（请重新拖入素材文件）".to_string()),
        }
    }

    fn lock_for_asset_key(&self, key: &str) -> Arc<Mutex<()>> {
        let mut map = self
            .asset_key_locks
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        map.entry(key.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }
}

#[derive(Debug, Clone)]
pub enum LauncherEffect {
    Push(Value),
    AutoOpen { hud: bool, rail: bool, web_gm: bool },
    RefreshState,
}

pub fn local_app_data_dir() -> PathBuf {
    let base = env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(env::temp_dir);
    let dir = base.join("ArknightsCS");
    let _ = fs::create_dir_all(&dir);
    dir
}

pub fn is_pid_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if !h.is_null() {
            CloseHandle(h);
            true
        } else {
            false
        }
    }
}

pub fn is_reparse_point(path: &Path) -> bool {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            meta.file_type().is_symlink()
                || (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
        }
        Err(_) => false,
    }
}

fn strip_verbatim_prefix(path: &Path) -> Option<PathBuf> {
    let s = path.to_string_lossy();
    if s.starts_with(r"\\?\UNC\") || s.starts_with(r"\\?\unc\") {
        return None;
    }
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        Some(PathBuf::from(rest))
    } else {
        Some(path.to_path_buf())
    }
}

fn paths_equal_ci(a: &Path, b: &Path) -> bool {
    a.to_string_lossy().eq_ignore_ascii_case(&b.to_string_lossy())
}

fn has_unc_or_device_prefix(raw: &str) -> bool {
    raw.starts_with(r"\\") || raw.starts_with("//")
}

/// Validates that `raw` refers to a canonical, local, non-reparse-point `Arknights.exe`.
pub fn validate_arknights_exe_path(raw: &str) -> Result<PathBuf, String> {
    let cleaned = raw.trim().trim_matches('"').trim();
    if cleaned.is_empty() || cleaned.contains('\0') {
        return Err("Arknights.exe 路径为空或包含非法字符".to_string());
    }
    if has_unc_or_device_prefix(cleaned) {
        return Err("禁止使用网络共享或设备路径作为 Arknights.exe".to_string());
    }
    let p = Path::new(cleaned);
    let sym_meta = fs::symlink_metadata(p)
        .map_err(|_| format!("未找到游戏程序: {cleaned}"))?;
    if sym_meta.file_type().is_symlink()
        || (sym_meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
    {
        return Err("禁止选择符号链接或重解析点作为 Arknights.exe".to_string());
    }
    if !sym_meta.file_type().is_file() {
        return Err("所选路径不是有效文件".to_string());
    }
    let canon = fs::canonicalize(p)
        .map_err(|e| format!("无法规范化游戏路径: {e}"))?;
    let local = strip_verbatim_prefix(&canon)
        .ok_or_else(|| "禁止使用 UNC 网络路径作为 Arknights.exe".to_string())?;
    let fname = local
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    if !fname.eq_ignore_ascii_case("Arknights.exe") {
        return Err(format!("所选程序必须是 Arknights.exe（当前为 {fname}）"));
    }
    if is_reparse_point(&local) {
        return Err("规范化后的 Arknights.exe 路径为重解析点".to_string());
    }
    Ok(local)
}

fn validate_dropped_media_source(src_path: &Path) -> Result<PathBuf, String> {
    let raw = src_path.to_string_lossy();
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err("拖放文件路径无效".to_string());
    }
    if has_unc_or_device_prefix(trimmed) {
        return Err("禁止导入网络共享路径".to_string());
    }
    let sym_meta = fs::symlink_metadata(src_path)
        .map_err(|_| format!("文件不存在: {}", src_path.display()))?;
    if sym_meta.file_type().is_symlink()
        || (sym_meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
    {
        return Err("禁止导入符号链接或重解析点文件".to_string());
    }
    if !sym_meta.file_type().is_file() {
        return Err("拖放目标不是常规文件".to_string());
    }
    let ext = src_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if media_kind_for_ext(&ext).is_none() {
        return Err(format!(
            "不支持的媒体格式 .{ext}（仅支持 PNG/JPG/WebP/GIF/MP4/WebM/MP3/OGG/WAV/FLAC/M4A）"
        ));
    }
    let canon = fs::canonicalize(src_path)
        .map_err(|e| format!("无法规范化拖放路径: {e}"))?;
    let local = strip_verbatim_prefix(&canon)
        .ok_or_else(|| "禁止导入 UNC 网络文件".to_string())?;
    if is_reparse_point(&local) {
        return Err("禁止导入重解析点文件".to_string());
    }
    Ok(local)
}

/// Parse an HTTP loopback URI (`http://127.0.0.1:<port>...` or `http://localhost:<port>...`)
/// into `(lowercase_host, port)`. Rejects userinfo, non-HTTP schemes, and non-loopback hosts.
pub fn extract_loopback_origin_from_uri(raw: &str) -> Option<(String, u16)> {
    let trimmed = raw.trim();
    if trimmed.len() < 8
        || trimmed
            .bytes()
            .any(|b| b.is_ascii_control() || b.is_ascii_whitespace() || b == b'\\')
    {
        return None;
    }
    let scheme = trimmed.get(..7)?;
    if !scheme.eq_ignore_ascii_case("http://") {
        return None;
    }
    let rest = &trimmed[7..];
    let auth_end = rest
        .find(|c| matches!(c, '/' | '?' | '#'))
        .unwrap_or(rest.len());
    let authority = &rest[..auth_end];
    if authority.is_empty() || authority.contains('@') {
        return None;
    }
    let (host, port_str) = authority.rsplit_once(':')?;
    let host_lower = host.to_ascii_lowercase();
    if host_lower != "127.0.0.1" && host_lower != "localhost" {
        return None;
    }
    if port_str.is_empty() || !port_str.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let port: u16 = port_str.parse().ok()?;
    if port == 0 {
        return None;
    }
    Some((host_lower, port))
}

/// Strict base-origin normalizer for `--url` and `bridge_state.json`:
/// accepts only `http://127.0.0.1:<port>` or `http://localhost:<port>` (with optional trailing `/`).
pub fn normalize_loopback_origin(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    let (host, port) = extract_loopback_origin_from_uri(trimmed)?;
    let expected_len = "http://".len() + host.len() + 1 + port.to_string().len();
    if trimmed.len() != expected_len {
        return None;
    }
    Some(format!("http://{host}:{port}"))
}

/// Returns true iff `uri` belongs strictly to the trusted launcher custom protocol origin
/// (`http://aklauncher.localhost/...`).
pub fn is_trusted_launcher_uri(uri: &str) -> bool {
    let trimmed = uri.trim();
    if trimmed.len() < 7
        || trimmed
            .bytes()
            .any(|b| b.is_ascii_control() || b.is_ascii_whitespace() || b == b'\\')
    {
        return false;
    }
    let Some(scheme) = trimmed.get(..7) else {
        return false;
    };
    if !scheme.eq_ignore_ascii_case("http://") {
        return false;
    }
    let rest = &trimmed[7..];
    let auth_end = rest
        .find(|c| matches!(c, '/' | '?' | '#'))
        .unwrap_or(rest.len());
    let authority = &rest[..auth_end];
    if authority.contains('@') || authority.contains(':') {
        return false;
    }
    authority.eq_ignore_ascii_case("aklauncher.localhost")
}

/// Returns true iff `uri` belongs strictly to the active loopback companion bridge origin.
pub fn is_trusted_companion_uri(uri: &str, active_base_url: &str) -> bool {
    let Some((uri_host, uri_port)) = extract_loopback_origin_from_uri(uri) else {
        return false;
    };
    let Some((base_host, base_port)) = extract_loopback_origin_from_uri(active_base_url) else {
        return false;
    };
    uri_host == base_host && uri_port == base_port
}

/// Returns true iff `url` is a loopback HTTP URL targeting one of the active local Server/Admin ports.
pub fn is_allowed_companion_external_url(url: &str, server_port: u16, admin_port: u16) -> bool {
    let Some((_, port)) = extract_loopback_origin_from_uri(url) else {
        return false;
    };
    (server_port != 0 && port == server_port) || (admin_port != 0 && port == admin_port)
}

pub fn is_companion_allowlisted_action(kind: &str) -> bool {
    matches!(
        kind,
        "toggle_rail"
            | "toggle_hud"
            | "toggle_hud_lock"
            | "set_hud_lock"
            | "drag_hud"
            | "start_drag"
            | "resize_hud"
            | "set_rail_side"
            | "snap_rail"
            | "show_console"
            | "open_console"
            | "show_launcher"
            | "open_launcher"
            | "set_theme"
            | "set_hud_opacity"
            | "open_external_url"
    )
}

pub fn discover_bridge_url(cli_override: &Option<String>) -> String {
    if let Some(u) = cli_override {
        if let Some(clean) = normalize_loopback_origin(u) {
            return clean;
        }
    }
    let state_path = local_app_data_dir().join("bridge_state.json");
    if let Ok(raw) = fs::read_to_string(&state_path) {
        if let Ok(v) = serde_json::from_str::<Value>(&raw) {
            let pid = v.get("pid").and_then(|x| x.as_u64()).unwrap_or(0) as u32;
            if is_pid_alive(pid) {
                if let Some(url) = v.get("url").and_then(|x| x.as_str()) {
                    if let Some(clean) = normalize_loopback_origin(url) {
                        return clean;
                    }
                }
            }
        }
    }
    "http://127.0.0.1:18445".to_string()
}

/// Probe the loopback companion bridge `/api/live/status` endpoint to verify that an authentic
/// ArknightsCS local bridge (not an unrelated service) is listening and ready.
pub fn probe_bridge_ready(base_url: &str) -> bool {
    let Some((_, port)) = extract_loopback_origin_from_uri(base_url) else {
        return false;
    };
    match http_localhost_json_checked("GET", port, "/api/live/status", None, 150) {
        Ok((200, val)) => {
            val.get("ok").and_then(|v| v.as_bool()) == Some(true)
                && val.get("schema").and_then(|v| v.as_u64()) == Some(1)
                && val.get("port").and_then(|v| v.as_u64()) == Some(port as u64)
        }
        _ => false,
    }
}

pub fn discover_bridge_status(cli_override: &Option<String>) -> (String, bool) {
    let url = discover_bridge_url(cli_override);
    let ready = probe_bridge_ready(&url);
    (url, ready)
}

pub fn find_arknights_pids() -> Vec<u32> {
    let mut pids = Vec::new();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE || snap.is_null() {
            return pids;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        if Process32FirstW(snap, &mut entry) != 0 {
            loop {
                let len = entry
                    .szExeFile
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.szExeFile.len());
                let name = String::from_utf16_lossy(&entry.szExeFile[..len]);
                if name.eq_ignore_ascii_case("Arknights.exe") {
                    pids.push(entry.th32ProcessID);
                }
                if Process32NextW(snap, &mut entry) == 0 {
                    break;
                }
            }
        }
        CloseHandle(snap);
    }
    pids
}

fn config_file_path() -> PathBuf {
    local_app_data_dir().join("launcher_config.json")
}

fn default_settings_map() -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("exe_path".into(), json!(""));
    m.insert("mode".into(), json!("Native"));
    m.insert("theme".into(), json!("sky_academy"));
    m.insert("visual_mode".into(), json!("ak_spine"));
    m.insert("ak_dynchar_id".into(), json!("char_1037_amiya3_sale#13"));
    m.insert("ak_charart_id".into(), json!("char_1037_amiya3"));
    m.insert("ak_charart_variant".into(), json!(""));
    m.insert("ak_homebg_id".into(), json!("bg_laterano_1"));
    m.insert("glass_tone".into(), json!("auto"));
    m.insert("voice_enabled".into(), json!(true));
    m.insert("voice_lang".into(), json!("cn"));
    m.insert("voice_volume".into(), json!(0.85));
    m.insert("spine_anim_speed".into(), json!(1.0));
    m.insert("custom_bg_url".into(), json!(""));
    m.insert("custom_bg_kind".into(), json!(""));
    m.insert("custom_hero_url".into(), json!(""));
    m.insert("hide_hero".into(), json!(false));
    m.insert("popout_enabled".into(), json!(false));
    m.insert("sidebar_default_open".into(), json!(false));
    m.insert("parallax_enabled".into(), json!(true));
    m.insert("particles_enabled".into(), json!(true));
    m.insert("bg_blur".into(), json!(0));
    m.insert("bg_brightness".into(), json!(100));
    m.insert(
        "hero_transform".into(),
        json!({ "x": 0.0, "y": 0.0, "scale": 1.0, "flip_x": false }),
    );
    m.insert("disable_imgui".into(), json!(false));
    m.insert("no_battle_trainer".into(), json!(false));
    m.insert("no_admin".into(), json!(false));
    m.insert("keep_server".into(), json!(false));
    m.insert("auto_open_hud".into(), json!(false));
    m.insert("auto_open_rail".into(), json!(false));
    m.insert("auto_open_web_gm".into(), json!(false));
    m.insert("close_to_tray".into(), json!(true));
    m.insert("auto_companion_on_game".into(), json!(true));
    m.insert("favorite_operators".into(), json!([]));
    m.insert("random_fav_on_start".into(), json!(false));
    m.insert("carousel_interval_sec".into(), json!(0));
    m.insert("bgm_enabled".into(), json!(false));
    m.insert("bgm_volume".into(), json!(0.45));
    m.insert("bgm_track".into(), json!("synth_terra"));
    m.insert("mute_bgm_in_game".into(), json!(true));
    m
}

fn sanitize_favorite_operators_array(arr: &[Value]) -> Vec<Value> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for item in arr {
        let Some(s) = item.as_str() else {
            continue;
        };
        let trimmed = s.trim();
        if trimmed.is_empty() || trimmed.len() > 160 || trimmed.contains('\0') {
            continue;
        }
        if seen.insert(trimmed.to_string()) {
            out.push(Value::String(trimmed.to_string()));
            if out.len() >= 200 {
                break;
            }
        }
    }
    out
}

fn sanitize_shell_and_bgm_settings(
    settings: &mut Map<String, Value>,
    fallback: Option<&Map<String, Value>>,
) {
    for (key, def) in [
        ("close_to_tray", true),
        ("auto_companion_on_game", true),
        ("auto_open_rail", false),
        ("random_fav_on_start", false),
        ("bgm_enabled", false),
        ("mute_bgm_in_game", true),
    ] {
        let val = settings
            .get(key)
            .and_then(|v| v.as_bool())
            .or_else(|| fallback.and_then(|fb| fb.get(key)).and_then(|v| v.as_bool()))
            .unwrap_or(def);
        settings.insert(key.into(), json!(val));
    }

    let favs = if let Some(arr) = settings.get("favorite_operators").and_then(|v| v.as_array()) {
        sanitize_favorite_operators_array(arr)
    } else if let Some(arr) = fallback
        .and_then(|fb| fb.get("favorite_operators"))
        .and_then(|v| v.as_array())
    {
        sanitize_favorite_operators_array(arr)
    } else {
        Vec::new()
    };
    settings.insert("favorite_operators".into(), Value::Array(favs));

    let parse_sec = |v: &Value| -> Option<u32> {
        if let Some(u) = v.as_u64() {
            Some(u.min(3600) as u32)
        } else if let Some(i) = v.as_i64() {
            Some(i.clamp(0, 3600) as u32)
        } else if let Some(f) = v.as_f64() {
            if f.is_finite() {
                Some(f.round().clamp(0.0, 3600.0) as u32)
            } else {
                None
            }
        } else {
            None
        }
    };
    let carousel_sec = settings
        .get("carousel_interval_sec")
        .and_then(parse_sec)
        .or_else(|| {
            fallback
                .and_then(|fb| fb.get("carousel_interval_sec"))
                .and_then(parse_sec)
        })
        .unwrap_or(0);
    settings.insert("carousel_interval_sec".into(), json!(carousel_sec));

    let parse_vol = |v: &Value| -> Option<f64> {
        v.as_f64()
            .filter(|n| n.is_finite())
            .map(|n| n.clamp(0.0, 1.0))
    };
    let bgm_vol = settings
        .get("bgm_volume")
        .and_then(parse_vol)
        .or_else(|| fallback.and_then(|fb| fb.get("bgm_volume")).and_then(parse_vol))
        .unwrap_or(0.45);
    settings.insert("bgm_volume".into(), json!(bgm_vol));

    let parse_track = |v: &Value| -> Option<String> {
        let s = v.as_str()?.trim();
        if s.is_empty() || s.contains('\0') {
            return None;
        }
        Some(s.chars().take(256).collect())
    };
    let bgm_track = settings
        .get("bgm_track")
        .and_then(parse_track)
        .or_else(|| fallback.and_then(|fb| fb.get("bgm_track")).and_then(parse_track))
        .unwrap_or_else(|| "synth_terra".to_string());
    settings.insert("bgm_track".into(), json!(bgm_track));
}

fn sanitize_hero_transform(raw: Option<&Value>, base: Option<&Value>) -> Value {
    let base_obj = base.and_then(|v| v.as_object());
    let raw_obj = raw.and_then(|v| v.as_object());

    let pick_f64 = |key: &str, default: f64| -> f64 {
        raw_obj
            .and_then(|m| m.get(key))
            .and_then(|v| v.as_f64())
            .filter(|n| n.is_finite())
            .or_else(|| {
                base_obj
                    .and_then(|m| m.get(key))
                    .and_then(|v| v.as_f64())
                    .filter(|n| n.is_finite())
            })
            .unwrap_or(default)
    };

    let x = pick_f64("x", 0.0).clamp(-500.0, 500.0);
    let y = pick_f64("y", 0.0).clamp(-500.0, 500.0);
    let scale = pick_f64("scale", 1.0).clamp(0.40, 2.40);
    let flip_x = raw_obj
        .and_then(|m| m.get("flip_x"))
        .and_then(|v| v.as_bool())
        .or_else(|| {
            base_obj
                .and_then(|m| m.get("flip_x"))
                .and_then(|v| v.as_bool())
        })
        .unwrap_or(false);

    json!({
        "x": x,
        "y": y,
        "scale": scale,
        "flip_x": flip_x,
    })
}

/// Strictly resolves launch mode to `"Native"` or `"Standalone"`.
/// Legacy `"Both"` / `"Frida"` and any unrecognized value normalize to `"Native"`.
fn resolve_launch_mode(raw: Option<&str>) -> &'static str {
    match raw.map(str::trim) {
        Some(s) if s.eq_ignore_ascii_case("Standalone") => "Standalone",
        _ => "Native",
    }
}

/// Silently migrates legacy Frida/Both launch settings and strips deprecated `frida_compat`.
fn normalize_settings_mode(settings: &mut Map<String, Value>, prefer_launch_mode: bool) {
    settings.remove("frida_compat");
    let raw = if prefer_launch_mode {
        settings
            .get("launch_mode")
            .and_then(|v| v.as_str())
            .or_else(|| settings.get("mode").and_then(|v| v.as_str()))
    } else {
        settings
            .get("mode")
            .and_then(|v| v.as_str())
            .or_else(|| settings.get("launch_mode").and_then(|v| v.as_str()))
    };
    let normalized = resolve_launch_mode(raw);
    settings.insert("mode".into(), json!(normalized));
    if settings.contains_key("launch_mode") {
        settings.insert("launch_mode".into(), json!(normalized));
    }
}

fn merge_settings_with_defaults(existing: Option<Map<String, Value>>) -> Map<String, Value> {
    let mut merged = default_settings_map();
    let mut has_explicit_mode = false;
    let mut has_legacy_launch_mode = false;
    if let Some(obj) = existing {
        has_explicit_mode = obj.contains_key("mode");
        has_legacy_launch_mode = obj.contains_key("launch_mode");
        for (k, v) in obj {
            if k == "frida_compat" {
                continue;
            }
            merged.insert(k, v);
        }
    }
    normalize_settings_mode(&mut merged, !has_explicit_mode && has_legacy_launch_mode);
    let sanitized_ht = sanitize_hero_transform(merged.get("hero_transform"), None);
    merged.insert("hero_transform".into(), sanitized_ht);
    sanitize_shell_and_bgm_settings(&mut merged, None);
    merged
}

fn apply_settings_patch(mut base: Map<String, Value>, patch: &Map<String, Value>) -> Map<String, Value> {
    let prev_base = base.clone();
    let prefer_launch_mode = patch.contains_key("launch_mode") && !patch.contains_key("mode");
    for (k, v) in patch {
        if k == "frida_compat" {
            continue;
        }
        if k == "hero_transform" {
            let sanitized_ht = sanitize_hero_transform(Some(v), base.get("hero_transform"));
            base.insert(k.clone(), sanitized_ht);
        } else {
            base.insert(k.clone(), v.clone());
        }
    }
    normalize_settings_mode(&mut base, prefer_launch_mode);
    let sanitized_ht = sanitize_hero_transform(base.get("hero_transform"), None);
    base.insert("hero_transform".into(), sanitized_ht);
    sanitize_shell_and_bgm_settings(&mut base, Some(&prev_base));
    base
}

pub fn load_settings_map(ctx: &LauncherContext) -> Map<String, Value> {
    let _guard = ctx.settings_lock.lock().ok();
    let path = config_file_path();
    let existing = fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|v| match v {
            Value::Object(obj) => Some(obj),
            _ => None,
        });
    merge_settings_with_defaults(existing)
}

fn atomic_write_file_windows(dest: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = dest
        .parent()
        .ok_or_else(|| format!("无效的目标路径: {}", dest.display()))?;
    fs::create_dir_all(parent).map_err(|e| format!("无法创建目录 {}: {e}", parent.display()))?;
    let stem = dest
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("config.json");
    let pid = std::process::id();

    let mut chosen_tmp: Option<(PathBuf, File)> = None;
    for attempt in 0..16u32 {
        let seq = TMP_FILE_COUNTER.fetch_add(1, Ordering::Relaxed);
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let cand = parent.join(format!(".{stem}.{pid}.{seq}.{nanos}.{attempt}.tmp"));
        match OpenOptions::new().write(true).create_new(true).open(&cand) {
            Ok(f) => {
                chosen_tmp = Some((cand, f));
                break;
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("无法创建临时文件: {e}")),
        }
    }
    let (tmp_path, mut tmp_file) =
        chosen_tmp.ok_or_else(|| "无法分配唯一临时配置文件名".to_string())?;

    let write_res = (|| -> io::Result<()> {
        tmp_file.write_all(bytes)?;
        tmp_file.sync_all()?;
        Ok(())
    })();
    drop(tmp_file);
    if let Err(e) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("写入临时配置失败: {e}"));
    }

    let src_w = to_wide_null(&tmp_path.to_string_lossy());
    let dst_w = to_wide_null(&dest.to_string_lossy());
    let mut last_err = io::Error::other("MoveFileExW failed");
    for attempt in 0..6u32 {
        let ok = unsafe {
            MoveFileExW(
                src_w.as_ptr(),
                dst_w.as_ptr(),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        };
        if ok != 0 {
            return Ok(());
        }
        last_err = io::Error::last_os_error();
        if attempt < 5 {
            thread::sleep(Duration::from_millis(15 * (attempt as u64 + 1)));
        }
    }
    let _ = fs::remove_file(&tmp_path);
    Err(format!("原子替换配置文件失败: {last_err}"))
}

fn save_settings_patch_at_path(
    repo_root: &Path,
    path: &Path,
    lock_path: &Path,
    settings_lock: &Mutex<()>,
    settings_rev: &AtomicU64,
    patch: &Map<String, Value>,
) -> Result<(Map<String, Value>, u64), String> {
    let _guard = settings_lock.lock().unwrap_or_else(|e| e.into_inner());
    let _file_lock = FileLockGuard::acquire(lock_path)?;

    let existing = fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|v| match v {
            Value::Object(obj) => Some(obj),
            _ => None,
        });
    let base = merge_settings_with_defaults(existing);

    let prev_exe = base
        .get("exe_path")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();

    let mut sanitized_patch = patch.clone();
    if let Some(new_exe_val) = sanitized_patch.get("exe_path").and_then(|v| v.as_str()) {
        let trimmed = new_exe_val.trim().trim_matches('"').trim();
        if trimmed.is_empty() {
            sanitized_patch.insert("exe_path".into(), json!(""));
        } else if !trimmed.eq_ignore_ascii_case(&prev_exe) {
            let valid = validate_arknights_exe_path(trimmed)?;
            sanitized_patch.insert("exe_path".into(), json!(valid.to_string_lossy().to_string()));
        }
    }

    let merged = apply_settings_patch(base, &sanitized_patch);

    let serialized = serde_json::to_string_pretty(&Value::Object(merged.clone()))
        .map_err(|e| format!("Failed to serialize settings: {e}"))?;

    atomic_write_file_windows(path, serialized.as_bytes())?;
    let rev = settings_rev.fetch_add(1, Ordering::SeqCst) + 1;

    if let Some(new_exe) = merged.get("exe_path").and_then(|v| v.as_str()) {
        let trimmed = new_exe.trim();
        if !trimmed.is_empty() && !trimmed.eq_ignore_ascii_case(&prev_exe) {
            let _ = write_saved_exe_file(repo_root, trimmed);
        }
    }

    Ok((merged, rev))
}

fn save_settings_patch_locked(
    repo_root: &Path,
    settings_lock: &Mutex<()>,
    settings_rev: &AtomicU64,
    patch: &Map<String, Value>,
) -> Result<(Map<String, Value>, u64), String> {
    let path = config_file_path();
    let lock_path = local_app_data_dir().join("launcher_config.lock");
    save_settings_patch_at_path(
        repo_root,
        &path,
        &lock_path,
        settings_lock,
        settings_rev,
        patch,
    )
}

pub fn enqueue_settings_save<F>(ctx: &LauncherContext, patch: Map<String, Value>, on_done: F)
where
    F: FnOnce(Result<(Map<String, Value>, u64), String>) + Send + 'static,
{
    let job = SettingsWriteJob {
        repo_root: ctx.repo_root.clone(),
        patch,
        on_done: Box::new(on_done),
    };
    if let Err(err) = ctx.settings_tx.send(job) {
        let fallback_job = err.0;
        let res = save_settings_patch_locked(
            &fallback_job.repo_root,
            &ctx.settings_lock,
            &ctx.settings_rev,
            &fallback_job.patch,
        );
        (fallback_job.on_done)(res);
    }
}

pub fn save_settings_patch(
    ctx: &LauncherContext,
    patch: &Map<String, Value>,
) -> Result<Map<String, Value>, String> {
    let (tx, rx) = mpsc::sync_channel(1);
    enqueue_settings_save(ctx, patch.clone(), move |res| {
        let _ = tx.send(res);
    });
    match rx.recv() {
        Ok(Ok((saved, _))) => Ok(saved),
        Ok(Err(e)) => Err(e),
        Err(_) => Err("设置写入队列已关闭".to_string()),
    }
}

fn write_saved_exe_file(repo_root: &Path, exe_path: &str) -> Result<(), String> {
    let target = repo_root.join("ak_exe_filepath.txt");
    fs::write(&target, exe_path.as_bytes())
        .map_err(|e| format!("Failed to update ak_exe_filepath.txt: {e}"))
}

fn read_trimmed_file(path: &Path) -> Option<String> {
    let raw = fs::read_to_string(path).ok()?;
    let cleaned = raw
        .trim()
        .trim_start_matches('\u{feff}')
        .trim_matches('"')
        .trim();
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned.to_string())
    }
}

fn classify_client_type(exe_path: &str, exists: bool) -> &'static str {
    if !exists || exe_path.trim().is_empty() {
        return "";
    }
    if exe_path.to_ascii_lowercase().contains("bilibili") {
        "Bilibili PC"
    } else {
        "Official/Windows PC"
    }
}

fn discover_exe_path(repo_root: &Path, settings: &Map<String, Value>) -> (String, bool) {
    let saved_in_cfg = settings
        .get("exe_path")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().trim_matches('"').to_string())
        .unwrap_or_default();

    if !saved_in_cfg.is_empty() {
        if let Ok(valid) = validate_arknights_exe_path(&saved_in_cfg) {
            return (valid.to_string_lossy().to_string(), true);
        }
    }

    let txt = repo_root.join("ak_exe_filepath.txt");
    if let Some(p) = read_trimmed_file(&txt) {
        if let Ok(valid) = validate_arknights_exe_path(&p) {
            return (valid.to_string_lossy().to_string(), true);
        }
    }

    let common_explicit = [
        r"D:\Arknights bilibili\games\Arknights\Arknights.exe",
        r"C:\Program Files\Hypergryph\Arknights\Arknights.exe",
        r"C:\Program Files\Hypergryph Launcher\games\Arknights\Arknights.exe",
        r"C:\Program Files\Arknights bilibili\games\Arknights\Arknights.exe",
    ];
    for cand in common_explicit {
        if let Ok(valid) = validate_arknights_exe_path(cand) {
            return (valid.to_string_lossy().to_string(), true);
        }
    }

    let rel_paths = [
        r"Arknights bilibili\games\Arknights\Arknights.exe",
        r"Hypergryph Launcher\games\Arknights\Arknights.exe",
        r"Program Files\Arknights bilibili\games\Arknights\Arknights.exe",
        r"Program Files\Hypergryph Launcher\games\Arknights\Arknights.exe",
        r"Program Files (x86)\Arknights bilibili\games\Arknights\Arknights.exe",
        r"Program Files (x86)\Hypergryph Launcher\games\Arknights\Arknights.exe",
        r"Games\Arknights\Arknights.exe",
        r"Arknights\Arknights.exe",
    ];
    for drive in ['C', 'D', 'E', 'F', 'G'] {
        for rel in rel_paths {
            let cand = format!("{drive}:\\{rel}");
            if let Ok(valid) = validate_arknights_exe_path(&cand) {
                return (valid.to_string_lossy().to_string(), true);
            }
        }
    }

    (saved_in_cfg, false)
}

pub fn read_configured_ports(repo_root: &Path) -> (u16, u16) {
    let mut game_port = 8443u16;
    let mut admin_port = 8444u16;
    let cfg_path = repo_root.join("ak-server").join("conf").join("config.json");
    if let Ok(raw) = fs::read_to_string(&cfg_path) {
        if let Ok(v) = serde_json::from_str::<Value>(&raw) {
            if let Some(p) = v.get("port").and_then(|x| x.as_u64()) {
                if (1..=65535).contains(&p) {
                    game_port = p as u16;
                }
            }
            if let Some(p) = v.get("admin_port").and_then(|x| x.as_u64()) {
                if (1..=65535).contains(&p) {
                    admin_port = p as u16;
                }
            }
        }
    }
    (game_port, admin_port)
}

pub fn parse_runtime_ports_line(line: &str) -> Option<(u16, u16)> {
    let rest = line.trim().strip_prefix("[AK_RUNTIME_PORTS]")?.trim();
    let mut server_port: Option<u16> = None;
    let mut admin_port: Option<u16> = None;
    for tok in rest.split_whitespace() {
        if let Some(v) = tok.strip_prefix("server=") {
            let p: u16 = v.parse().ok()?;
            if p == 0 {
                return None;
            }
            server_port = Some(p);
        } else if let Some(v) = tok.strip_prefix("admin=") {
            admin_port = Some(v.parse().ok()?);
        }
    }
    Some((server_port?, admin_port.unwrap_or(0)))
}

fn read_runtime_ports_from_path(path: &Path) -> Option<(u16, u16)> {
    if is_reparse_point(path) {
        return None;
    }
    let raw = fs::read_to_string(path).ok()?;
    let v: Value = serde_json::from_str(&raw).ok()?;
    if v.get("schema").and_then(|x| x.as_u64()) != Some(1) {
        return None;
    }
    let server_port = v
        .get("server_port")
        .and_then(|x| x.as_u64())
        .filter(|p| (1..=65535).contains(p))? as u16;
    let admin_port = v
        .get("admin_port")
        .and_then(|x| x.as_u64())
        .filter(|p| *p <= 65535)
        .unwrap_or(0) as u16;

    // Ignore stale runtime_ports.json when recorded owner PIDs are all dead and neither port is live.
    let pids = [
        v.get("server_pid").and_then(|x| x.as_u64()).unwrap_or(0) as u32,
        v.get("admin_pid").and_then(|x| x.as_u64()).unwrap_or(0) as u32,
        v.get("launcher_pid").and_then(|x| x.as_u64()).unwrap_or(0) as u32,
    ];
    let any_pid_recorded = pids.iter().any(|&p| p != 0);
    let any_pid_alive = pids.iter().any(|&p| p != 0 && is_pid_alive(p));
    if any_pid_recorded && !any_pid_alive {
        let server_live = probe_tcp_local(server_port);
        let admin_live = admin_port != 0 && probe_admin_ready(admin_port);
        if !server_live && !admin_live {
            return None;
        }
    }
    Some((server_port, admin_port))
}

pub fn probe_admin_ready(port: u16) -> bool {
    if port == 0 {
        return false;
    }
    match http_localhost_json_checked("GET", port, "/api/admin/status", None, 180) {
        Ok((200, val)) => {
            val.get("ok").and_then(|v| v.as_bool()) == Some(true)
                && val.get("admin_port").and_then(|v| v.as_u64()).is_some()
        }
        _ => false,
    }
}

/// Resolves the live `(server_port, admin_port)` preferring dynamically negotiated runtime ports
/// from `[AK_RUNTIME_PORTS]` / `%LOCALAPPDATA%\ArknightsCS\runtime_ports.json`, falling back
/// to `ak-server/conf/config.json`.
pub fn resolve_active_ports(ctx: &LauncherContext) -> (u16, u16) {
    let (cfg_game, cfg_admin) = read_configured_ports(&ctx.repo_root);
    let runtime_file = local_app_data_dir().join("runtime_ports.json");
    let candidates = [
        ctx.runtime_ports.lock().ok().and_then(|g| *g),
        read_runtime_ports_from_path(&runtime_file),
    ];

    for cand in candidates.into_iter().flatten() {
        let (sp, ap) = cand;
        let effective_admin = if ap != 0 { ap } else { cfg_admin };
        let admin_live = ap != 0 && probe_admin_ready(ap);
        let server_live = probe_tcp_local(sp);
        if admin_live || server_live {
            return (sp, effective_admin);
        }
    }
    (cfg_game, cfg_admin)
}

fn probe_tcp_local(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&addr, Duration::from_millis(40)).is_ok()
}

fn media_kind_for_ext(ext_lower: &str) -> Option<&'static str> {
    match ext_lower {
        "png" | "jpg" | "jpeg" | "webp" | "gif" => Some("image"),
        "mp4" | "webm" => Some("video"),
        "mp3" | "ogg" | "oga" | "wav" | "flac" | "m4a" => Some("bgm"),
        _ => None,
    }
}

fn scan_custom_media(repo_root: &Path) -> Vec<Value> {
    let dir = custom_backgrounds_dir(repo_root);
    let Ok(entries) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut rows: Vec<(u128, String, Value)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(filename) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();
        let Some(kind) = media_kind_for_ext(&ext) else {
            continue;
        };
        if !matches!(kind, "image" | "video") {
            continue;
        }
        let mtime = entry
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let url = format!("/custom/{}", encode_uri_component(filename));
        rows.push((
            mtime,
            filename.to_string(),
            json!({
                "filename": filename,
                "url": url,
                "kind": kind,
            }),
        ));
    }
    rows.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    rows.into_iter().map(|r| r.2).collect()
}

fn extract_char_hint(filename: &str) -> String {
    let stem = Path::new(filename)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(filename);
    let stripped = stem.strip_prefix("illust_").unwrap_or(stem);
    if let Some(idx) = stripped.find("char_") {
        let tail = &stripped[idx..];
        let mut parts = tail.split('_');
        if let (Some(p0), Some(p1), Some(p2)) = (parts.next(), parts.next(), parts.next()) {
            let p2_clean: String = p2
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric())
                .collect();
            if p1.chars().all(|c| c.is_ascii_digit()) && !p2_clean.is_empty() {
                return format!("{p0}_{p1}_{p2_clean}");
            }
        }
    }
    stripped.to_string()
}

fn scan_illust_gallery(repo_root: &Path) -> Vec<Value> {
    let mut seen = HashSet::new();
    let mut rows: Vec<(String, Value)> = Vec::new();
    for dir in custom_illusts_dirs(repo_root) {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let Some(filename) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            if filename.eq_ignore_ascii_case("_placeholder.png") {
                continue;
            }
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_default();
            if !matches!(ext.as_str(), "png" | "webp" | "jpg" | "jpeg") {
                continue;
            }
            let key = filename.to_ascii_lowercase();
            if !seen.insert(key) {
                continue;
            }
            let url = format!("/illusts/{}", encode_uri_component(filename));
            let char_hint = extract_char_hint(filename);
            rows.push((
                filename.to_string(),
                json!({
                    "filename": filename,
                    "url": url,
                    "char_hint": char_hint,
                }),
            ));
        }
    }
    rows.sort_by(|a, b| a.0.cmp(&b.0));
    rows.into_iter().map(|r| r.1).collect()
}

pub fn build_state_payload(
    ctx: &LauncherContext,
    companion: CompanionSnapshot,
) -> Value {
    let mut settings = load_settings_map(ctx);
    let (exe_path, exe_exists) = discover_exe_path(&ctx.repo_root, &settings);
    if settings
        .get("exe_path")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .is_empty()
        && exe_exists
    {
        settings.insert("exe_path".into(), json!(exe_path));
    }

    let client_type = classify_client_type(&exe_path, exe_exists);
    let server_venv_ok = ctx
        .repo_root
        .join("ak-server")
        .join(".venv")
        .join("Scripts")
        .join("python.exe")
        .is_file();
    let gamedata_ok = ctx
        .repo_root
        .join("ak-server")
        .join("res")
        .join("excel")
        .join("character_table.json")
        .is_file();
    let native_build = ctx.repo_root.join("ak-native").join("build");
    let dll_boot_ok = native_build.join("ak_bootstrap.dll").is_file();
    let dll_mod_ok = native_build.join("ak_mod.dll").is_file();

    let dll_patched_in_game = if exe_exists {
        Path::new(&exe_path)
            .parent()
            .map(|dir| {
                dir.join(".ak_patch_manifest.json").is_file()
                    || dir.join("ak_bootstrap.dll").is_file()
            })
            .unwrap_or(false)
    } else {
        false
    };

    let (game_port, admin_port) = resolve_active_ports(ctx);
    let (bridge_url, bridge_running) = discover_bridge_status(&ctx.cli_bridge_url);

    let server_running = probe_tcp_local(game_port);
    let admin_running = probe_admin_ready(admin_port);
    let game_running = !find_arknights_pids().is_empty();

    let active_task = ctx
        .active_task
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|t| t.name.clone()));
    let cached_version_status = ctx
        .cached_version_status
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .unwrap_or(Value::Null);

    let custom_media = scan_custom_media(&ctx.repo_root);
    let custom_bgms = scan_custom_bgm_tracks_in_dir(&custom_bgm_dir());
    let illust_gallery = scan_illust_gallery(&ctx.repo_root);
    let ak_cache_bytes = dir_size_bytes(&asset_cache_dir());
    let ak_client_assets_ready = detect_client_assets_ready(&exe_path, exe_exists);
    let ak_bundled_assets_ready = detect_bundled_assets_ready(&ctx.repo_root);
    let settings_rev = ctx.settings_rev.load(Ordering::SeqCst);

    json!({
        "repo_root": ctx.repo_root.to_string_lossy(),
        "exe_path": exe_path,
        "exe_exists": exe_exists,
        "client_type": client_type,
        "server_venv_ok": server_venv_ok,
        "gamedata_ok": gamedata_ok,
        "dll_boot_ok": dll_boot_ok,
        "dll_mod_ok": dll_mod_ok,
        "dll_patched_in_game": dll_patched_in_game,
        "server_running": server_running,
        "admin_running": admin_running,
        "server_port": game_port,
        "admin_port": admin_port,
        "bridge_url": bridge_url,
        "bridge_running": bridge_running,
        "game_running": game_running,
        "active_task": active_task,
        "version_status": cached_version_status,
        "ak_cache_bytes": ak_cache_bytes,
        "ak_client_assets_ready": ak_client_assets_ready,
        "ak_bundled_assets_ready": ak_bundled_assets_ready,
        "settings_rev": settings_rev,
        "settings": Value::Object(settings),
        "custom_media": custom_media,
        "custom_bgms": custom_bgms,
        "illust_gallery": illust_gallery,
        "companion": companion.to_json(),
    })
}

fn to_wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn open_native_file_dialog(title: &str, filter_pairs: &[(&str, &str)], initial_dir: Option<&Path>) -> Option<PathBuf> {
    let mut filter_w: Vec<u16> = Vec::new();
    for (label, pattern) in filter_pairs {
        filter_w.extend(label.encode_utf16());
        filter_w.push(0);
        filter_w.extend(pattern.encode_utf16());
        filter_w.push(0);
    }
    filter_w.push(0);

    let title_w = to_wide_null(title);
    let init_dir_w = initial_dir
        .filter(|p| p.is_dir())
        .map(|p| to_wide_null(&p.to_string_lossy()));

    let mut file_buf = vec![0u16; 4096];
    let mut ofn: OPENFILENAMEW = unsafe { std::mem::zeroed() };
    ofn.lStructSize = std::mem::size_of::<OPENFILENAMEW>() as u32;
    ofn.hwndOwner = std::ptr::null_mut();
    ofn.lpstrFilter = filter_w.as_ptr();
    ofn.nFilterIndex = 1;
    ofn.lpstrFile = file_buf.as_mut_ptr();
    ofn.nMaxFile = file_buf.len() as u32;
    ofn.lpstrTitle = title_w.as_ptr();
    ofn.lpstrInitialDir = init_dir_w
        .as_ref()
        .map(|v| v.as_ptr())
        .unwrap_or(std::ptr::null());
    ofn.Flags = OFN_EXPLORER | OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR;

    let ok = unsafe { GetOpenFileNameW(&mut ofn) };
    if ok == 0 {
        return None;
    }
    let len = file_buf
        .iter()
        .position(|&c| c == 0)
        .unwrap_or(file_buf.len());
    if len == 0 {
        return None;
    }
    Some(PathBuf::from(String::from_utf16_lossy(&file_buf[..len])))
}

pub fn shell_open_target(target: &str) -> Result<(), String> {
    let op = to_wide_null("open");
    let file = to_wide_null(target);
    let rc = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            op.as_ptr(),
            file.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    if (rc as isize) > 32 {
        Ok(())
    } else {
        Err(format!("ShellExecuteW failed (code={})", rc as isize))
    }
}

fn sanitize_filename_stem(raw_stem: &str) -> String {
    let mut out = String::with_capacity(raw_stem.len());
    let mut prev_sep = false;
    for ch in raw_stem.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' {
            out.push(ch);
            prev_sep = false;
        } else if !prev_sep && !out.is_empty() {
            out.push('_');
            prev_sep = true;
        }
        if out.len() >= 48 {
            break;
        }
    }
    out.trim_matches('_').to_string()
}

pub fn import_media_file(
    repo_root: &Path,
    src_path: &Path,
    requested_target: &str,
) -> Result<(String, String, &'static str, String), String> {
    let validated_src = validate_dropped_media_source(src_path)?;
    let meta = fs::symlink_metadata(&validated_src)
        .map_err(|e| format!("无法读取文件信息: {e}"))?;
    if meta.file_type().is_symlink()
        || (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
        || !meta.file_type().is_file()
    {
        return Err("禁止导入符号链接或重解析点文件".to_string());
    }
    if meta.len() == 0 {
        return Err("文件为空".to_string());
    }
    if meta.len() > MAX_IMPORT_BYTES {
        return Err("文件过大（上限 200 MB）".to_string());
    }

    let ext = validated_src
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let Some(kind) = media_kind_for_ext(&ext).filter(|k| matches!(*k, "image" | "video")) else {
        return Err(format!(
            "不支持的媒体格式 .{ext}（仅支持 PNG/JPG/WebP/GIF/MP4/WebM）"
        ));
    };

    let dest_dir = custom_backgrounds_dir(repo_root);
    if dest_dir.exists() && is_reparse_point(&dest_dir) {
        return Err("自定义素材目录为重解析点，已拒绝写入".to_string());
    }
    fs::create_dir_all(&dest_dir).map_err(|e| format!("无法创建自定义素材目录: {e}"))?;
    if is_reparse_point(&dest_dir) {
        return Err("自定义素材目录为重解析点，已拒绝写入".to_string());
    }

    let stem = validated_src
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("media");
    let clean_stem = sanitize_filename_stem(stem);
    let ts_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);

    let base_stem = if clean_stem.is_empty() {
        format!("media_{ts_ms}")
    } else {
        clean_stem
    };

    let mut filename = format!("{base_stem}.{ext}");
    let mut dest_path = dest_dir.join(&filename);
    if dest_path.exists() {
        filename = format!("{base_stem}_{}.{}", ts_ms % 1_000_000, ext);
        dest_path = dest_dir.join(&filename);
    }

    fs::copy(&validated_src, &dest_path).map_err(|e| format!("复制媒体文件失败: {e}"))?;

    let effective_target = match requested_target {
        "bg" | "hero" => requested_target.to_string(),
        _ => "bg".to_string(),
    };
    let url = format!("/custom/{}", encode_uri_component(&filename));
    Ok((filename, url, kind, effective_target))
}

pub fn delete_custom_media_file(repo_root: &Path, filename: &str) -> Result<(), String> {
    if filename.is_empty()
        || filename == "."
        || filename == ".."
        || filename.contains('/')
        || filename.contains('\\')
        || filename.contains('\0')
        || filename.contains(':')
    {
        return Err("非法文件名".to_string());
    }
    let ext = Path::new(filename)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !matches!(media_kind_for_ext(&ext), Some("image" | "video")) {
        return Err("仅允许删除受支持的自定义媒体文件".to_string());
    }

    let dir = custom_backgrounds_dir(repo_root);
    if !dir.exists() {
        return Err("素材目录不存在".to_string());
    }
    if is_reparse_point(&dir) {
        return Err("素材目录为重解析点，已拒绝删除".to_string());
    }

    let target = dir.join(filename);
    if target.parent() != Some(dir.as_path()) {
        return Err("禁止访问目录外文件".to_string());
    }
    let sym_meta = fs::symlink_metadata(&target).map_err(|_| "目标文件不存在".to_string())?;
    if sym_meta.file_type().is_symlink()
        || (sym_meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
    {
        return Err("拒绝删除符号链接或重解析点条目".to_string());
    }
    if !sym_meta.file_type().is_file() {
        return Err("目标不是常规媒体文件".to_string());
    }
    // Unlink the verified original directory entry directly (never a canonicalized symlink target).
    fs::remove_file(&target).map_err(|e| format!("删除文件失败: {e}"))
}

fn is_windows_reserved_device_stem(stem: &str) -> bool {
    let upper = stem.trim().to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

fn sanitize_bgm_filename_stem(raw_stem: &str) -> String {
    let mut out = String::with_capacity(raw_stem.len());
    let mut prev_sep = false;
    for ch in raw_stem.chars() {
        if ch.is_alphanumeric() || matches!(ch, '_' | '-' | '(' | ')' | '[' | ']') {
            out.push(ch);
            prev_sep = false;
        } else if !prev_sep && !out.is_empty() {
            out.push('_');
            prev_sep = true;
        }
        if out.chars().count() >= 64 {
            break;
        }
    }
    let cleaned = out
        .trim_matches(|c: char| c == '_' || c == '.' || c.is_whitespace())
        .to_string();
    if is_windows_reserved_device_stem(&cleaned) {
        String::new()
    } else {
        cleaned
    }
}

fn verify_custom_bgm_dir_safe(bgm_dir: &Path) -> Result<(), String> {
    if let Some(custom_media_dir) = bgm_dir.parent() {
        if let Some(app_dir) = custom_media_dir.parent() {
            let is_app = app_dir
                .file_name()
                .and_then(|s| s.to_str())
                .map(|n| n.eq_ignore_ascii_case("ArknightsCS"))
                .unwrap_or(false);
            if is_app && app_dir.exists() && is_reparse_point(app_dir) {
                return Err("应用数据目录为重解析点，已拒绝访问自定义 BGM".to_string());
            }
        }
        let is_cm = custom_media_dir
            .file_name()
            .and_then(|s| s.to_str())
            .map(|n| n.eq_ignore_ascii_case("custom_media"))
            .unwrap_or(false);
        if is_cm && custom_media_dir.exists() && is_reparse_point(custom_media_dir) {
            return Err("custom_media 目录为重解析点，已拒绝访问自定义 BGM".to_string());
        }
    }
    if bgm_dir.exists() && is_reparse_point(bgm_dir) {
        return Err("自定义 BGM 目录为重解析点，已拒绝访问".to_string());
    }
    Ok(())
}

pub fn import_custom_bgm_file_to_dir(bgm_dir: &Path, src_path: &Path) -> Result<Value, String> {
    let validated_src = validate_dropped_media_source(src_path)?;
    let meta = fs::symlink_metadata(&validated_src)
        .map_err(|e| format!("无法读取音频文件信息: {e}"))?;
    if meta.file_type().is_symlink()
        || (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
        || !meta.file_type().is_file()
    {
        return Err("禁止导入符号链接或重解析点音频文件".to_string());
    }
    if meta.len() == 0 {
        return Err("音频文件为空".to_string());
    }
    if meta.len() > MAX_IMPORT_BYTES {
        return Err("音频文件过大（上限 200 MB）".to_string());
    }

    let ext = validated_src
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !is_supported_bgm_ext(&ext) {
        return Err(format!(
            "不支持的音频格式 .{ext}（仅支持 MP3/OGG/WAV/FLAC/M4A）"
        ));
    }

    verify_custom_bgm_dir_safe(bgm_dir)?;
    fs::create_dir_all(bgm_dir).map_err(|e| format!("无法创建自定义 BGM 目录: {e}"))?;
    verify_custom_bgm_dir_safe(bgm_dir)?;

    let raw_stem = validated_src
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("bgm");
    let clean_stem = sanitize_bgm_filename_stem(raw_stem);
    let ts_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);

    let base_stem = if clean_stem.is_empty() {
        format!("bgm_{ts_ms}")
    } else {
        clean_stem
    };

    let mut final_stem = base_stem.clone();
    let mut filename = format!("{final_stem}.{ext}");
    let mut dest_path = bgm_dir.join(&filename);
    if dest_path.exists() || fs::symlink_metadata(&dest_path).is_ok() {
        final_stem = format!("{base_stem}_{}", ts_ms % 1_000_000);
        filename = format!("{final_stem}.{ext}");
        dest_path = bgm_dir.join(&filename);
    }

    fs::copy(&validated_src, &dest_path).map_err(|e| format!("复制音频文件失败: {e}"))?;

    let url = format!("/custom-bgm/{}", encode_uri_component(&filename));
    Ok(json!({
        "id": format!("custom:{filename}"),
        "filename": filename,
        "name": final_stem,
        "url": url,
    }))
}

pub fn scan_custom_bgm_tracks_in_dir(bgm_dir: &Path) -> Vec<Value> {
    if !bgm_dir.exists() || verify_custom_bgm_dir_safe(bgm_dir).is_err() {
        return Vec::new();
    }
    let Ok(entries) = fs::read_dir(bgm_dir) else {
        return Vec::new();
    };
    let mut rows: Vec<(u128, String, Value)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(sym_meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if sym_meta.file_type().is_symlink()
            || (sym_meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
            || !sym_meta.file_type().is_file()
        {
            continue;
        }
        let Some(filename) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();
        if !is_supported_bgm_ext(&ext) {
            continue;
        }
        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(filename);
        let mtime = sym_meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let url = format!("/custom-bgm/{}", encode_uri_component(filename));
        rows.push((
            mtime,
            filename.to_string(),
            json!({
                "id": format!("custom:{filename}"),
                "filename": filename,
                "name": stem,
                "url": url,
            }),
        ));
    }
    rows.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    rows.into_iter().map(|r| r.2).collect()
}

pub fn delete_custom_bgm_file_in_dir(bgm_dir: &Path, filename: &str) -> Result<(), String> {
    if filename.is_empty()
        || filename == "."
        || filename == ".."
        || filename.contains('/')
        || filename.contains('\\')
        || filename.contains('\0')
        || filename.contains(':')
    {
        return Err("非法音频文件名".to_string());
    }
    let ext = Path::new(filename)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !is_supported_bgm_ext(&ext) {
        return Err("仅允许删除受支持的自定义音频文件".to_string());
    }

    if !bgm_dir.exists() {
        return Err("自定义 BGM 目录不存在".to_string());
    }
    verify_custom_bgm_dir_safe(bgm_dir)?;

    let target = bgm_dir.join(filename);
    if target.parent() != Some(bgm_dir) {
        return Err("禁止访问自定义 BGM 目录外文件".to_string());
    }
    let sym_meta = fs::symlink_metadata(&target).map_err(|_| "目标音频文件不存在".to_string())?;
    if sym_meta.file_type().is_symlink()
        || (sym_meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
    {
        return Err("拒绝删除符号链接或重解析点条目".to_string());
    }
    if !sym_meta.file_type().is_file() {
        return Err("目标不是常规音频文件".to_string());
    }
    fs::remove_file(&target).map_err(|e| format!("删除音频文件失败: {e}"))
}

// ---------------------------------------------------------------------------
// Minimal zero-crate HTTP/1.1 localhost JSON client (for Admin / Bridge APIs)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
enum HttpLocalError {
    ConnectFailed(String),
    WriteFailed(String),
    ReadFailed(String),
    MalformedResponse(String),
    ResponseTooLarge,
}

fn decode_chunked_body(raw: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    let mut saw_zero_chunk = false;

    while pos < raw.len() {
        let rel_end = raw[pos..].windows(2).position(|w| w == b"\r\n")?;
        let size_line_end = pos.checked_add(rel_end)?;
        let size_str = std::str::from_utf8(&raw[pos..size_line_end]).ok()?;
        let size_hex = size_str.split(';').next()?.trim();
        if size_hex.is_empty() || !size_hex.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        let chunk_size = usize::from_str_radix(size_hex, 16).ok()?;
        pos = size_line_end.checked_add(2)?;

        if chunk_size == 0 {
            saw_zero_chunk = true;
            // Require valid empty trailer (`\r\n`) or trailer headers ending with `\r\n\r\n`.
            let rem = &raw[pos..];
            if rem == b"\r\n" {
                break;
            }
            if rem.len() >= 4 && rem.ends_with(b"\r\n\r\n") {
                break;
            }
            return None;
        }

        let chunk_end = pos.checked_add(chunk_size)?;
        let after_crlf = chunk_end.checked_add(2)?;
        if after_crlf > raw.len() {
            return None;
        }
        if &raw[chunk_end..after_crlf] != b"\r\n" {
            return None;
        }
        let next_total = out.len().checked_add(chunk_size)?;
        if next_total > MAX_HTTP_RESPONSE_BYTES {
            return None;
        }
        out.extend_from_slice(&raw[pos..chunk_end]);
        pos = after_crlf;
    }

    if !saw_zero_chunk {
        return None;
    }
    Some(out)
}

fn http_localhost_json_checked(
    method: &str,
    port: u16,
    path: &str,
    body_json: Option<&str>,
    timeout_ms: u64,
) -> Result<(u16, Value), HttpLocalError> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(timeout_ms.min(250)))
        .map_err(|e| HttpLocalError::ConnectFailed(e.to_string()))?;
    let rw_timeout = Duration::from_millis(timeout_ms);
    let _ = stream.set_read_timeout(Some(rw_timeout));
    let _ = stream.set_write_timeout(Some(rw_timeout));

    let body_bytes = body_json.map(|s| s.as_bytes()).unwrap_or(&[]);
    let mut req = format!(
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAccept: application/json\r\nConnection: close\r\n"
    );
    if body_json.is_some() {
        req.push_str(&format!(
            "Content-Type: application/json\r\nContent-Length: {}\r\n",
            body_bytes.len()
        ));
    }
    req.push_str("\r\n");

    stream
        .write_all(req.as_bytes())
        .map_err(|e| HttpLocalError::WriteFailed(e.to_string()))?;
    if !body_bytes.is_empty() {
        stream
            .write_all(body_bytes)
            .map_err(|e| HttpLocalError::WriteFailed(e.to_string()))?;
    }
    stream
        .flush()
        .map_err(|e| HttpLocalError::WriteFailed(e.to_string()))?;

    let mut resp_bytes = Vec::new();
    let mut buf = [0u8; 8192];
    loop {
        match stream.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                let next_len = resp_bytes
                    .len()
                    .checked_add(n)
                    .ok_or(HttpLocalError::ResponseTooLarge)?;
                if next_len > MAX_HTTP_RESPONSE_BYTES {
                    return Err(HttpLocalError::ResponseTooLarge);
                }
                resp_bytes.extend_from_slice(&buf[..n]);
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(HttpLocalError::ReadFailed(e.to_string())),
        }
    }

    let header_end = resp_bytes
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .ok_or_else(|| HttpLocalError::MalformedResponse("missing HTTP header terminator".into()))?;
    let header_str = std::str::from_utf8(&resp_bytes[..header_end])
        .map_err(|_| HttpLocalError::MalformedResponse("invalid UTF-8 HTTP headers".into()))?;
    let mut lines = header_str.lines();
    let status_line = lines
        .next()
        .ok_or_else(|| HttpLocalError::MalformedResponse("missing HTTP status line".into()))?;
    let status_code: u16 = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| HttpLocalError::MalformedResponse("invalid HTTP status code".into()))?;

    let mut is_chunked = false;
    let mut content_length: Option<usize> = None;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim();
            if key.eq_ignore_ascii_case("transfer-encoding")
                && v.to_ascii_lowercase().contains("chunked")
            {
                is_chunked = true;
            } else if key.eq_ignore_ascii_case("content-length") {
                let parsed = v.trim().parse::<usize>().map_err(|_| {
                    HttpLocalError::MalformedResponse("invalid Content-Length".into())
                })?;
                if parsed > MAX_HTTP_RESPONSE_BYTES {
                    return Err(HttpLocalError::ResponseTooLarge);
                }
                content_length = Some(parsed);
            }
        }
    }

    let raw_body = &resp_bytes[header_end + 4..];
    let body = if is_chunked {
        decode_chunked_body(raw_body)
            .ok_or_else(|| HttpLocalError::MalformedResponse("malformed chunked body".into()))?
    } else if let Some(cl) = content_length {
        if raw_body.len() < cl {
            return Err(HttpLocalError::MalformedResponse(
                "truncated HTTP body".into(),
            ));
        }
        raw_body[..cl].to_vec()
    } else {
        raw_body.to_vec()
    };
    let parsed: Value = serde_json::from_slice(&body)
        .map_err(|e| HttpLocalError::MalformedResponse(format!("invalid JSON body: {e}")))?;
    Ok((status_code, parsed))
}

fn http_localhost_json(
    method: &str,
    port: u16,
    path: &str,
    body_json: Option<&str>,
    timeout_ms: u64,
) -> Option<(u16, Value)> {
    http_localhost_json_checked(method, port, path, body_json, timeout_ms).ok()
}

// ---------------------------------------------------------------------------
// Save Slot Discovery & Quick-Switch
// ---------------------------------------------------------------------------

fn is_safe_slot_id(slot_id: &str) -> bool {
    !slot_id.is_empty()
        && slot_id.len() <= 120
        && slot_id != "."
        && slot_id != ".."
        && !slot_id.contains("..")
        && slot_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
}

fn discover_offline_player_id(repo_root: &Path) -> String {
    let server_dir = repo_root.join("ak-server");
    let cfg_path = server_dir.join("conf").join("config.json");
    let mut multi_user = true;
    if let Ok(raw) = fs::read_to_string(&cfg_path) {
        if let Ok(v) = serde_json::from_str::<Value>(&raw) {
            if let Some(mu) = v.get("multi_user").and_then(|x| x.as_bool()) {
                multi_user = mu;
            }
        }
    }
    if !multi_user {
        return "default".to_string();
    }

    let mut best: Option<(u128, String)> = None;
    let multi_sav = server_dir.join("multi_sav");
    if let Ok(entries) = fs::read_dir(&multi_sav) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            if name == "replay" {
                continue;
            }
            let mut latest = 0u128;
            let mut has_save = false;
            for fn_name in ["pending_delta.json", "delta.json", "extra.json"] {
                let sf = path.join(fn_name);
                if sf.is_file() {
                    has_save = true;
                    let mt = fs::metadata(&sf)
                        .ok()
                        .and_then(|m| m.modified().ok())
                        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                        .map(|d| d.as_millis())
                        .unwrap_or(0);
                    if mt > latest {
                        latest = mt;
                    }
                }
            }
            if has_save {
                let replace = match &best {
                    None => true,
                    Some((prev_t, prev_n)) => {
                        latest > *prev_t || (latest == *prev_t && name > prev_n.as_str())
                    }
                };
                if replace {
                    best = Some((latest, name.to_string()));
                }
            }
        }
    }
    if let Some((_, pid)) = best {
        return pid;
    }

    // Fallback: inspect profile_slots directory for any existing player subfolder
    let slots_root = server_dir.join("save").join("profile_slots");
    if let Ok(entries) = fs::read_dir(&slots_root) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                if let Some(name) = path.file_name().and_then(|s| s.to_str()) {
                    if !name.is_empty() {
                        return name.to_string();
                    }
                }
            }
        }
    }

    "0".to_string()
}

fn scan_offline_slots(repo_root: &Path, player_id: &str) -> Vec<Value> {
    let dir = repo_root
        .join("ak-server")
        .join("save")
        .join("profile_slots")
        .join(player_id);
    let Ok(entries) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut rows: Vec<(u64, u64, String, Value)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let is_json = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.eq_ignore_ascii_case("json"))
            .unwrap_or(false);
        if !is_json {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&path) else {
            continue;
        };
        let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let fallback_id = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("slot")
            .to_string();
        let slot_id = obj
            .get("slot_id")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or(&fallback_id)
            .to_string();
        let name = obj
            .get("name")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or(&slot_id)
            .to_string();
        let kind = obj
            .get("kind")
            .and_then(|v| v.as_str())
            .unwrap_or("snapshot")
            .to_string();
        let note = obj
            .get("note")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let char_count = obj
            .get("char_count")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let created_at = obj
            .get("created_at")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let updated_at = obj
            .get("updated_at")
            .and_then(|v| v.as_u64())
            .unwrap_or(created_at);
        let u_ms = obj
            .get("updated_at_ms")
            .and_then(|v| v.as_u64())
            .unwrap_or(updated_at * 1000);
        let c_ms = obj
            .get("created_at_ms")
            .and_then(|v| v.as_u64())
            .unwrap_or(created_at * 1000);

        rows.push((
            u_ms,
            c_ms,
            slot_id.clone(),
            json!({
                "slot_id": slot_id,
                "name": name,
                "kind": kind,
                "note": note,
                "char_count": char_count,
                "created_at": created_at,
                "updated_at": updated_at,
            }),
        ));
    }
    rows.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| b.1.cmp(&a.1))
            .then_with(|| b.2.cmp(&a.2))
    });
    rows.into_iter().map(|r| r.3).collect()
}

fn list_slots_sync(ctx: &LauncherContext) -> (String, Vec<Value>, String) {
    let settings = load_settings_map(ctx);
    let active_slot_id = settings
        .get("active_slot_id")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let (_, admin_port) = resolve_active_ports(ctx);

    let (player_id, mut slots) = if admin_port != 0 {
        if let Some((200, val)) =
            http_localhost_json("GET", admin_port, "/api/admin/slots", None, 400)
        {
            let pid = val
                .get("player_id")
                .and_then(|v| v.as_str())
                .unwrap_or("default")
                .to_string();
            let arr = val
                .get("slots")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            (pid, arr)
        } else {
            let pid = discover_offline_player_id(&ctx.repo_root);
            let arr = scan_offline_slots(&ctx.repo_root, &pid);
            (pid, arr)
        }
    } else {
        let pid = discover_offline_player_id(&ctx.repo_root);
        let arr = scan_offline_slots(&ctx.repo_root, &pid);
        (pid, arr)
    };

    for slot in &mut slots {
        if let Some(obj) = slot.as_object_mut() {
            let sid = obj.get("slot_id").and_then(|v| v.as_str()).unwrap_or("");
            obj.insert("active".into(), json!(!active_slot_id.is_empty() && sid == active_slot_id));
        }
    }

    (player_id, slots, active_slot_id)
}

fn activate_slot_via_admin_or_classify(
    admin_port: u16,
    slot_id: &str,
    player_id: Option<&str>,
    timeout_ms: u64,
) -> Result<Option<(String, String)>, String> {
    if admin_port == 0 {
        return Ok(None);
    }
    let body = json!({
        "player_id": player_id.filter(|s| !s.trim().is_empty()),
        "create_backup": true,
    })
    .to_string();
    let api_path = format!("/api/admin/slots/{}/activate", encode_uri_component(slot_id));

    match http_localhost_json_checked("POST", admin_port, &api_path, Some(&body), timeout_ms) {
        Ok((status, val)) => {
            if status == 200 && val.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
                let backup_id = val
                    .get("backup_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let msg = if backup_id.is_empty() {
                    "存档槽位已热切换".to_string()
                } else {
                    format!("存档槽位已切换（自动备份: {backup_id}）")
                };
                Ok(Some((slot_id.to_string(), msg)))
            } else {
                let detail = val
                    .get("detail")
                    .or_else(|| val.get("error"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("Admin 接口返回错误");
                Err(detail.to_string())
            }
        }
        // Only fall back to offline activation when TCP connection failed BEFORE sending request bytes.
        Err(HttpLocalError::ConnectFailed(_)) => Ok(None),
        Err(HttpLocalError::WriteFailed(e))
        | Err(HttpLocalError::ReadFailed(e))
        | Err(HttpLocalError::MalformedResponse(e)) => Err(format!(
            "Admin 切档请求发送后未收到完整响应（{e}）；服务端可能已完成切换，已阻止离线重放以防重复覆盖，请刷新槽位状态确认"
        )),
        Err(HttpLocalError::ResponseTooLarge) => Err(
            "Admin 切档响应超出安全大小上限；已阻止离线重放，请刷新槽位状态确认".to_string(),
        ),
    }
}

fn activate_slot_sync(
    ctx: &LauncherContext,
    slot_id: &str,
    player_id: Option<&str>,
) -> Result<(String, String), String> {
    if !is_safe_slot_id(slot_id) {
        return Err("无效的存档槽位 ID".to_string());
    }

    let (_, admin_port) = resolve_active_ports(ctx);
    if let Some((sid, msg)) =
        activate_slot_via_admin_or_classify(admin_port, slot_id, player_id, 8000)?
    {
        let mut patch = Map::new();
        patch.insert("active_slot_id".into(), json!(sid));
        let _ = save_settings_patch(ctx, &patch);
        return Ok((sid, msg));
    }

    // Offline activation via ak-server venv Python (hidden window, safe argv passing, tracked in Job Object)
    let server_dir = ctx.repo_root.join("ak-server");
    let py_exe = server_dir.join(".venv").join("Scripts").join("python.exe");
    if !py_exe.is_file() {
        return Err("未找到 ak-server/.venv Python 环境，无法离线切换存档".to_string());
    }
    let py_code = concat!(
        "import asyncio, json, sys\n",
        "from openbachelors.admin.slots_and_illusts import activate_profile_slot\n",
        "slot_id = sys.argv[1]\n",
        "pid = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2] else None\n",
        "res = asyncio.run(activate_profile_slot(pid, slot_id, create_backup=True))\n",
        "print(json.dumps(res, ensure_ascii=False))\n",
    );
    let pid_arg = player_id.unwrap_or("");
    let child = Command::new(&py_exe)
        .current_dir(&server_dir)
        .env("PYTHONPATH", server_dir.join("src"))
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUTF8", "1")
        .args(["-c", py_code, slot_id, pid_arg])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("启动 Python 切档助手失败: {e}"))?;
    let child_pid = child.id();
    ctx.child_tracker.register_transient(&child);
    let output_res = child.wait_with_output();
    ctx.child_tracker.unregister_transient(child_pid);
    let output = output_res.map_err(|e| format!("等待 Python 切档助手失败: {e}"))?;

    let stdout_str = String::from_utf8_lossy(&output.stdout);
    let stderr_str = String::from_utf8_lossy(&output.stderr);
    if !output.status.success() {
        let err_line = stderr_str
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("切换存档失败");
        return Err(err_line.to_string());
    }

    let last_json = stdout_str
        .lines()
        .rev()
        .find_map(|l| serde_json::from_str::<Value>(l.trim()).ok());
    if let Some(val) = last_json {
        if val.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
            let mut patch = Map::new();
            patch.insert("active_slot_id".into(), json!(slot_id));
            let _ = save_settings_patch(ctx, &patch);
            let backup_id = val
                .get("backup_id")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let msg = if backup_id.is_empty() {
                "存档槽位已切换（离线直写）".to_string()
            } else {
                format!("存档槽位已切换（离线直写 · 备份: {backup_id}）")
            };
            return Ok((slot_id.to_string(), msg));
        }
    }
    Err("切档脚本未返回有效结果".to_string())
}

// ---------------------------------------------------------------------------
// Hidden-Window Process Runner & Live Progress Streaming
// ---------------------------------------------------------------------------

fn find_powershell_exe() -> String {
    if let Ok(path_var) = env::var("PATH") {
        for dir in env::split_paths(&path_var) {
            let cand = dir.join("pwsh.exe");
            if cand.is_file() {
                return cand.to_string_lossy().to_string();
            }
        }
    }
    "powershell.exe".to_string()
}

fn classify_log_level(line: &str, is_stderr: bool) -> &'static str {
    let upper = line.to_ascii_uppercase();
    if is_stderr
        || upper.contains("[ERROR]")
        || upper.contains("[FAIL]")
        || upper.contains("[MISSING]")
        || upper.contains("FAILED")
        || upper.contains("EXCEPTION")
        || upper.contains("TRACEBACK")
    {
        "error"
    } else if upper.contains("[WARN]") || upper.contains("WARNING") {
        "warn"
    } else if upper.contains("[OK]") || line.contains("游戏已启动") || upper.contains("SUCCESS") {
        "ok"
    } else {
        "info"
    }
}

fn detect_launch_progress(line: &str) -> Option<(u8, &'static str, bool)> {
    let trimmed = line.trim();
    if trimmed.starts_with("[AK_LAUNCH_READY]") {
        Some((100, "游戏已启动", true))
    } else if line.contains("正在以纯原生模式直接启动 Arknights.exe")
        || line.contains("正在以官服独立模式启动 Arknights.exe")
    {
        Some((94, "正在启动 Arknights.exe...", false))
    } else if line.contains("虚拟环境") {
        Some((20, "虚拟环境检查完成", false))
    } else if line.contains("游戏数据表") || line.contains("sync-gamedata") {
        Some((35, "检查游戏数据表", false))
    } else if line.contains("原生 C++") || line.contains("build-native") {
        Some((45, "检查原生注入 DLL", false))
    } else if line.contains("检测到游戏客户端") {
        Some((55, "已定位游戏客户端", false))
    } else if line.contains("补丁") || line.contains("setup-pc") {
        Some((68, "同步客户端补丁", false))
    } else if line.contains("启动 ak-server") || line.contains("游戏服务端") {
        Some((82, "启动本地服务端", false))
    } else if line.contains("隔离 Web GM") {
        Some((90, "Web GM 控制台就绪", false))
    } else {
        None
    }
}

fn try_acquire_task(ctx: &LauncherContext, task_name: &str) -> Result<u64, String> {
    let mut guard = ctx
        .active_task
        .lock()
        .map_err(|_| "内部任务锁异常".to_string())?;
    if let Some(cur) = guard.as_ref() {
        return Err(format!("已有任务 ({}) 正在执行，请稍候", cur.name));
    }
    let id = ctx.next_task_id.fetch_add(1, Ordering::SeqCst);
    *guard = Some(ActiveTask {
        id,
        name: task_name.to_string(),
    });
    Ok(id)
}

fn release_task(ctx: &LauncherContext, task_id: u64) -> bool {
    if let Ok(mut guard) = ctx.active_task.lock() {
        if guard.as_ref().map(|t| t.id) == Some(task_id) {
            *guard = None;
            return true;
        }
    }
    false
}

fn run_streaming_command<F>(
    ctx: LauncherContext,
    task_id: u64,
    task_name: String,
    req_id: Option<String>,
    mut cmd: Command,
    is_launch: bool,
    keep_server: bool,
    auto_open: (bool, bool, bool),
    emit: F,
) where
    F: Fn(LauncherEffect) + Send + Sync + 'static,
{
    let emit = Arc::new(emit);
    thread::spawn(move || {
        emit(LauncherEffect::Push(json!({
            "type": "task_progress",
            "task": task_name,
            "percent": 10,
            "label": if is_launch { "正在初始化启动环境..." } else { "正在启动任务..." },
        })));

        cmd.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .creation_flags(CREATE_NO_WINDOW);

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                release_task(&ctx, task_id);
                emit(LauncherEffect::Push(json!({
                    "type": "task_log",
                    "task": task_name,
                    "line": format!("启动子进程失败: {e}"),
                    "level": "error",
                })));
                emit(LauncherEffect::Push(json!({
                    "type": "task_done",
                    "reqId": req_id,
                    "task": task_name,
                    "ok": false,
                    "exit_code": -1,
                    "message": format!("启动子进程失败: {e}"),
                    "error": format!("启动子进程失败: {e}"),
                })));
                return;
            }
        };

        let child_pid = child.id();
        if !is_launch {
            ctx.child_tracker.register_transient(&child);
        } else if !keep_server {
            ctx.child_tracker.register_pending_launch(task_id, child_pid);
        }

        let launched_signaled = Arc::new(AtomicBool::new(false));
        let task_released = Arc::new(AtomicBool::new(false));
        let mut handles = Vec::new();

        if let Some(stdout) = child.stdout.take() {
            let emit_out = Arc::clone(&emit);
            let task_out = task_name.clone();
            let req_out = req_id.clone();
            let ctx_out = ctx.clone();
            let sig_out = Arc::clone(&launched_signaled);
            let rel_out = Arc::clone(&task_released);
            handles.push(thread::spawn(move || {
                let mut reader = BufReader::new(stdout);
                let mut line = String::new();
                while let Ok(n) = reader.read_line(&mut line) {
                    if n == 0 {
                        break;
                    }
                    let clean = line.trim_end_matches(&['\r', '\n'][..]).to_string();
                    line.clear();
                    if clean.is_empty() {
                        continue;
                    }
                    if let Some((sp, ap)) = parse_runtime_ports_line(&clean) {
                        ctx_out.set_runtime_ports(sp, ap);
                    }
                    let level = classify_log_level(&clean, false);
                    emit_out(LauncherEffect::Push(json!({
                        "type": "task_log",
                        "task": task_out,
                        "line": clean,
                        "level": level,
                    })));
                    if is_launch {
                        if let Some((pct, label, is_live)) = detect_launch_progress(&clean) {
                            emit_out(LauncherEffect::Push(json!({
                                "type": "task_progress",
                                "task": task_out,
                                "percent": pct,
                                "label": label,
                            })));
                            if is_live && !sig_out.swap(true, Ordering::SeqCst) {
                                ctx_out.child_tracker.mark_launch_retained(task_id);
                                if !rel_out.swap(true, Ordering::SeqCst) {
                                    release_task(&ctx_out, task_id);
                                }
                                emit_out(LauncherEffect::AutoOpen {
                                    hud: auto_open.0,
                                    rail: auto_open.1,
                                    web_gm: auto_open.2,
                                });
                                emit_out(LauncherEffect::Push(json!({
                                    "type": "task_done",
                                    "reqId": req_out,
                                    "task": task_out,
                                    "ok": true,
                                    "ready": true,
                                    "phase": "launched",
                                    "exit_code": 0,
                                })));
                                emit_out(LauncherEffect::RefreshState);
                            }
                        }
                    }
                }
            }));
        }

        if let Some(stderr) = child.stderr.take() {
            let emit_err = Arc::clone(&emit);
            let task_err = task_name.clone();
            handles.push(thread::spawn(move || {
                let mut reader = BufReader::new(stderr);
                let mut line = String::new();
                while let Ok(n) = reader.read_line(&mut line) {
                    if n == 0 {
                        break;
                    }
                    let clean = line.trim_end_matches(&['\r', '\n'][..]).to_string();
                    line.clear();
                    if clean.is_empty() {
                        continue;
                    }
                    let level = classify_log_level(&clean, true);
                    emit_err(LauncherEffect::Push(json!({
                        "type": "task_log",
                        "task": task_err,
                        "line": clean,
                        "level": level,
                    })));
                }
            }));
        }

        let exit_code = match child.wait() {
            Ok(status) => status.code().unwrap_or(-1),
            Err(_) => -1,
        };
        if !is_launch {
            ctx.child_tracker.unregister_transient(child_pid);
        } else {
            ctx.child_tracker.mark_launch_retained(task_id);
        }
        for h in handles {
            let _ = h.join();
        }

        if !task_released.swap(true, Ordering::SeqCst) {
            release_task(&ctx, task_id);
        }
        let already_signaled = launched_signaled.load(Ordering::SeqCst);

        if !already_signaled {
            let ok = exit_code == 0;
            if ok {
                emit(LauncherEffect::Push(json!({
                    "type": "task_progress",
                    "task": task_name,
                    "percent": 100,
                    "label": "任务已完成",
                })));
                if is_launch {
                    emit(LauncherEffect::AutoOpen {
                        hud: auto_open.0,
                        rail: auto_open.1,
                        web_gm: auto_open.2,
                    });
                }
            }
            emit(LauncherEffect::Push(json!({
                "type": "task_done",
                "reqId": req_id,
                "task": task_name,
                "ok": ok,
                "phase": "exited",
                "exit_code": exit_code,
            })));
        } else if exit_code != 0 {
            let err_msg = format!("客户端启动器或游戏进程异常退出 (exit {exit_code})");
            emit(LauncherEffect::Push(json!({
                "type": "task_log",
                "task": task_name,
                "line": err_msg,
                "level": "error",
            })));
            emit(LauncherEffect::Push(json!({
                "type": "task_done",
                "reqId": req_id,
                "task": task_name,
                "ok": false,
                "phase": "exited",
                "exit_code": exit_code,
                "message": err_msg,
                "error": err_msg,
            })));
        }

        emit(LauncherEffect::RefreshState);
    });
}

fn build_ps_script_command(
    repo_root: &Path,
    script_path: &Path,
    params: Map<String, Value>,
) -> Command {
    let ps_exe = find_powershell_exe();
    let runner_code = concat!(
        "$ErrorActionPreference = 'Stop'; ",
        "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); ",
        "$OutputEncoding = [Console]::OutputEncoding; ",
        "$sp = $env:AK_RUNNER_SCRIPT; ",
        "$raw = $env:AK_RUNNER_PARAMS_JSON; ",
        "$ht = @{}; ",
        "if ($raw) { $obj = $raw | ConvertFrom-Json; foreach ($p in $obj.PSObject.Properties) { $ht[$p.Name] = $p.Value } }; ",
        "& $sp @ht; ",
        "if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE } else { exit 0 }"
    );

    let params_json = Value::Object(params).to_string();
    let mut cmd = Command::new(ps_exe);
    cmd.current_dir(repo_root)
        .env("AK_RUNNER_SCRIPT", script_path.as_os_str())
        .env("AK_RUNNER_PARAMS_JSON", params_json)
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUTF8", "1")
        .args([
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            runner_code,
        ]);
    cmd
}

// ---------------------------------------------------------------------------
// On-Demand Local Arknights Official Asset Extractor Runner & Cache Helpers
// ---------------------------------------------------------------------------

fn is_safe_asset_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 160
        && id != "."
        && id != ".."
        && !id.contains("..")
        && !id.contains('/')
        && !id.contains('\\')
        && !id.contains('\0')
        && !id.contains(':')
}

fn is_safe_voice_lang(lang: &str) -> bool {
    !lang.is_empty()
        && lang.len() <= 24
        && lang
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
}

fn compute_safe_id(raw: &str) -> String {
    let replaced = raw.trim().replace('#', "__");
    let mut out = String::with_capacity(replaced.len());
    let mut in_invalid_run = false;
    for ch in replaced.chars() {
        if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-') {
            out.push(ch);
            in_invalid_run = false;
        } else if !in_invalid_run {
            out.push('_');
            in_invalid_run = true;
        }
    }
    out.trim_matches(|c| c == '.' || c == '_').to_string()
}

fn is_safe_manifest_filename(name: &str) -> bool {
    !name.is_empty()
        && name != "."
        && name != ".."
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains('\0')
        && !name.contains(':')
}

fn read_manifest_v1(dir: &Path) -> Option<Value> {
    let raw = fs::read_to_string(dir.join("manifest.json")).ok()?;
    let val: Value = serde_json::from_str(&raw).ok()?;
    if val.get("schema_version").and_then(|v| v.as_u64()) != Some(1) {
        return None;
    }
    Some(val)
}

fn try_cached_dynchar(cache_dir: &Path, id: &str, bundled: bool) -> Option<(String, String, Value)> {
    let safe_id = compute_safe_id(id);
    if !is_safe_manifest_filename(&safe_id) {
        return None;
    }
    let dir = cache_dir.join("dynchars").join(&safe_id);
    let manifest = read_manifest_v1(&dir)?;
    let skel_file = manifest.get("skel_file").and_then(|v| v.as_str())?;
    let atlas_file = manifest.get("atlas_file").and_then(|v| v.as_str())?;
    if !is_safe_manifest_filename(skel_file)
        || !is_safe_manifest_filename(atlas_file)
        || !dir.join(skel_file).is_file()
        || !dir.join(atlas_file).is_file()
    {
        return None;
    }
    let textures = manifest.get("textures").and_then(|v| v.as_array())?;
    if textures.is_empty() {
        return None;
    }
    for tex in textures {
        let fname = tex.as_str()?;
        if !is_safe_manifest_filename(fname) || !dir.join(fname).is_file() {
            return None;
        }
    }
    let rel = format!("dynchars/{safe_id}/");
    let base_url = if bundled {
        rel_to_bundled_cache_url(&rel, true).ok()?
    } else {
        rel_to_cache_url(&rel, true).ok()?
    };
    Some((safe_id, base_url, manifest))
}

fn try_cached_charart(cache_dir: &Path, id: &str) -> Option<(String, String, Value)> {
    let safe_id = compute_safe_id(id);
    if !is_safe_manifest_filename(&safe_id) {
        return None;
    }
    let dir = cache_dir.join("chararts").join(&safe_id);
    let manifest = read_manifest_v1(&dir)?;
    let variants = manifest.get("variants").and_then(|v| v.as_array())?;
    if variants.is_empty() {
        return None;
    }
    for v in variants {
        let fname = v.get("file").and_then(|x| x.as_str())?;
        if !is_safe_manifest_filename(fname) || !dir.join(fname).is_file() {
            return None;
        }
    }
    let base_url = rel_to_cache_url(&format!("chararts/{safe_id}/"), true).ok()?;
    Some((safe_id, base_url, manifest))
}

fn try_cached_homebg(cache_dir: &Path, id: &str, bundled: bool) -> Option<(String, String, Value)> {
    let safe_id = compute_safe_id(id);
    if !is_safe_manifest_filename(&safe_id) {
        return None;
    }
    let dir = cache_dir.join("homebgs").join(&safe_id);
    let manifest = read_manifest_v1(&dir)?;
    let fname = manifest.get("file").and_then(|v| v.as_str())?;
    if !is_safe_manifest_filename(fname) || !dir.join(fname).is_file() {
        return None;
    }
    let rel = format!("homebgs/{safe_id}/{fname}");
    let url = if bundled {
        rel_to_bundled_cache_url(&rel, false).ok()?
    } else {
        rel_to_cache_url(&rel, false).ok()?
    };
    Some((safe_id, url, manifest))
}

fn try_cached_voice(
    cache_dir: &Path,
    char_id: &str,
    lang: &str,
) -> Option<(String, String, Value)> {
    let safe_char = compute_safe_id(char_id);
    let folder = format!("{safe_char}_{lang}");
    if !is_safe_manifest_filename(&folder) {
        return None;
    }
    let dir = cache_dir.join("voices").join(&folder);
    let manifest = read_manifest_v1(&dir)?;
    let clips = manifest.get("clips").and_then(|v| v.as_array())?;
    if clips.is_empty() {
        return None;
    }
    for c in clips {
        let fname = c.get("file").and_then(|x| x.as_str())?;
        if !is_safe_manifest_filename(fname) || !dir.join(fname).is_file() {
            return None;
        }
    }
    let resolved_lang = manifest
        .get("lang")
        .and_then(|v| v.as_str())
        .unwrap_or(lang)
        .to_string();
    let base_url = rel_to_cache_url(&format!("voices/{folder}/"), true).ok()?;
    Some((resolved_lang, base_url, manifest))
}

#[derive(Debug, Clone)]
struct CachedOfficialBgm {
    bgm_id: String,
    safe_id: String,
    name: String,
    category: String,
    url: String,
}

fn read_bgm_manifest(dir: &Path) -> Option<(Value, String)> {
    if is_reparse_point(dir) {
        return None;
    }
    let mf_path = dir.join("manifest.json");
    if is_reparse_point(&mf_path) {
        return None;
    }
    let raw = fs::read_to_string(&mf_path).ok()?;
    let val: Value = serde_json::from_str(&raw).ok()?;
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
        .filter(|s| !s.is_empty() && is_safe_manifest_filename(s))?
        .to_string();
    let audio_path = dir.join(&audio_file);
    if is_reparse_point(&audio_path) {
        return None;
    }
    let meta = fs::metadata(&audio_path).ok()?;
    if !meta.is_file() || meta.len() == 0 {
        return None;
    }
    Some((val, audio_file))
}

fn try_cached_bgm(cache_dir: &Path, bgm_id: &str) -> Option<CachedOfficialBgm> {
    let safe_id = compute_safe_id(bgm_id);
    if !is_safe_manifest_filename(&safe_id) {
        return None;
    }
    let dir = cache_dir.join("bgms").join(&safe_id);
    let (manifest, audio_file) = read_bgm_manifest(&dir)?;
    let url = rel_to_cache_url(&format!("bgms/{safe_id}/{audio_file}"), false).ok()?;
    let resolved_id = manifest
        .get("bgm_id")
        .or_else(|| manifest.get("id"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(bgm_id)
        .to_string();
    let name = manifest
        .get("name")
        .or_else(|| manifest.get("title"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&resolved_id)
        .to_string();
    let category = manifest
        .get("category")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    Some(CachedOfficialBgm {
        bgm_id: resolved_id,
        safe_id,
        name,
        category,
        url,
    })
}

fn scan_cached_official_bgms(cache_dir: &Path) -> Vec<CachedOfficialBgm> {
    if verify_cache_root_safe(cache_dir).is_err() {
        return Vec::new();
    }
    let bgms_root = cache_dir.join("bgms");
    if !bgms_root.exists() || is_reparse_point(&bgms_root) {
        return Vec::new();
    }
    let Ok(entries) = fs::read_dir(&bgms_root) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() || is_reparse_point(&dir) {
            continue;
        }
        let Some(safe_id) = dir
            .file_name()
            .and_then(|s| s.to_str())
            .filter(|s| is_safe_manifest_filename(s))
        else {
            continue;
        };
        let Some((manifest, audio_file)) = read_bgm_manifest(&dir) else {
            continue;
        };
        let Ok(url) = rel_to_cache_url(&format!("bgms/{safe_id}/{audio_file}"), false) else {
            continue;
        };
        let bgm_id = manifest
            .get("bgm_id")
            .or_else(|| manifest.get("id"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty() && is_safe_asset_id(s))
            .unwrap_or(safe_id)
            .to_string();
        let name = manifest
            .get("name")
            .or_else(|| manifest.get("title"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&bgm_id)
            .to_string();
        let category = manifest
            .get("category")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .unwrap_or("")
            .to_string();
        out.push(CachedOfficialBgm {
            bgm_id,
            safe_id: safe_id.to_string(),
            name,
            category,
            url,
        });
    }
    out.sort_by(|a, b| a.bgm_id.cmp(&b.bgm_id));
    out
}

fn detect_client_assets_ready(exe_path: &str, exe_exists: bool) -> bool {
    if !exe_exists || exe_path.trim().is_empty() {
        return false;
    }
    let p = Path::new(exe_path);
    let game_dir = if p.is_file() {
        match p.parent() {
            Some(dir) => dir,
            None => return false,
        }
    } else if p.is_dir() {
        p
    } else {
        return false;
    };
    let data_dir = game_dir.join("Arknights_Data");
    data_dir
        .join("StreamingAssets")
        .join("AB")
        .join("Windows")
        .join("arts")
        .join("dynchars")
        .is_dir()
        || data_dir
            .join("PersistentData")
            .join("Bundles")
            .join("arts")
            .join("dynchars")
            .is_dir()
}

fn detect_bundled_assets_ready(repo_root: &Path) -> bool {
    let bdir = bundled_cache_dir(repo_root);
    try_cached_dynchar(&bdir, "char_1037_amiya3_sale#13", true).is_some()
        || try_cached_homebg(&bdir, "bg_laterano_1", true).is_some()
}

fn build_bundled_catalog(repo_root: &Path) -> (Vec<Value>, Vec<Value>) {
    let bdir = bundled_cache_dir(repo_root);
    let mut dynchars = Vec::new();
    if let Ok(entries) = fs::read_dir(bdir.join("dynchars")) {
        for entry in entries.flatten() {
            let p = entry.path();
            if !p.is_dir() {
                continue;
            }
            if let Some(m) = read_manifest_v1(&p) {
                let id = m.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let safe_id = m
                    .get("safe_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                if id.is_empty() || safe_id.is_empty() {
                    continue;
                }
                let char_id = m
                    .get("char_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or(&id)
                    .to_string();
                let name = if id == "char_1037_amiya3_sale#13" {
                    "阿米娅(医疗)"
                } else {
                    m.get("name").and_then(|v| v.as_str()).unwrap_or(&char_id)
                };
                let skin_name = if id == "char_1037_amiya3_sale#13" {
                    "寰宇独奏"
                } else {
                    m.get("skin_name").and_then(|v| v.as_str()).unwrap_or("预置动态")
                };
                dynchars.push(json!({
                    "id": id,
                    "safe_id": safe_id,
                    "char_id": char_id,
                    "name": name,
                    "appellation": if id == "char_1037_amiya3_sale#13" { "Amiya (Medic)" } else { "" },
                    "skin_name": skin_name,
                    "skin_group": "预置默认包",
                    "label": format!("{name} · {skin_name}"),
                    "rarity": 5,
                    "profession": "MEDIC",
                    "is_default": id == "char_1037_amiya3_sale#13",
                    "bundled": true,
                }));
            }
        }
    }

    let mut home_bgs = Vec::new();
    if let Ok(entries) = fs::read_dir(bdir.join("homebgs")) {
        for entry in entries.flatten() {
            let p = entry.path();
            if !p.is_dir() {
                continue;
            }
            if let Some(m) = read_manifest_v1(&p) {
                let id = m.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let safe_id = m
                    .get("safe_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                if id.is_empty() || safe_id.is_empty() {
                    continue;
                }
                let (name, desc) = match id.as_str() {
                    "bg_laterano_1" => ("澄空", "拉特兰晴空明昼主界面场景（预置）"),
                    "bg_lonetrail_1" => ("星迹", "孤星观测台主界面场景（预置）"),
                    _ => (
                        m.get("name").and_then(|v| v.as_str()).unwrap_or(&id),
                        "泰拉官方主界面场景（预置）",
                    ),
                };
                let suggested = m
                    .get("suggested_glass")
                    .and_then(|v| v.as_str())
                    .unwrap_or("light");
                home_bgs.push(json!({
                    "id": id,
                    "safe_id": safe_id,
                    "name": name,
                    "desc": desc,
                    "bg_type": suggested,
                    "suggested_glass": suggested,
                    "is_default": id == "bg_laterano_1",
                    "bundled": true,
                }));
            }
        }
    }
    home_bgs.sort_by(|a, b| {
        let ad = a.get("is_default").and_then(|v| v.as_bool()).unwrap_or(false);
        let bd = b.get("is_default").and_then(|v| v.as_bool()).unwrap_or(false);
        bd.cmp(&ad)
    });
    (dynchars, home_bgs)
}

const VERIFIED_CACHE_BUCKETS: [&str; 5] = ["dynchars", "chararts", "homebgs", "voices", "bgms"];

fn verify_cache_root_safe(cache_dir: &Path) -> Result<(), String> {
    if let Some(parent) = cache_dir.parent() {
        let is_app_owned = parent
            .file_name()
            .and_then(|s| s.to_str())
            .map(|n| n.eq_ignore_ascii_case("ArknightsCS"))
            .unwrap_or(false);
        if is_app_owned && is_reparse_point(parent) {
            return Err("应用数据目录为符号链接或联接点，已拒绝操作缓存".to_string());
        }
    }
    if cache_dir.exists() && is_reparse_point(cache_dir) {
        return Err("缓存根目录为符号链接或联接点，已拒绝清理".to_string());
    }
    Ok(())
}

fn dir_size_bytes(dir: &Path) -> u64 {
    if !dir.exists() || is_reparse_point(dir) {
        return 0;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    let mut total = 0u64;
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink()
            || (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
        {
            continue;
        }
        if meta.file_type().is_file() {
            total = total.saturating_add(meta.len());
        } else if meta.file_type().is_dir() {
            total = total.saturating_add(dir_size_bytes(&path));
        }
    }
    total
}

fn remove_dir_tree_no_reparse(dir: &Path) -> Result<(), String> {
    let meta = fs::symlink_metadata(dir)
        .map_err(|e| format!("读取目录元数据失败 {}: {e}", dir.display()))?;
    if meta.file_type().is_symlink()
        || (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
    {
        return Err(format!("拒绝沿联接点/符号链接清理目录: {}", dir.display()));
    }
    if !meta.file_type().is_dir() {
        return Err(format!("非目录路径: {}", dir.display()));
    }
    let entries =
        fs::read_dir(dir).map_err(|e| format!("枚举目录失败 {}: {e}", dir.display()))?;
    let mut first_err: Option<String> = None;
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(cmeta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if cmeta.file_type().is_symlink()
            || (cmeta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
        {
            if first_err.is_none() {
                first_err = Some(format!("跳过重解析点条目: {}", path.display()));
            }
            continue;
        }
        let res = if cmeta.file_type().is_dir() {
            remove_dir_tree_no_reparse(&path)
        } else {
            fs::remove_file(&path).map_err(|e| format!("清理 {} 失败: {e}", path.display()))
        };
        if let Err(e) = res {
            if first_err.is_none() {
                first_err = Some(e);
            }
        }
    }
    if let Some(err) = first_err {
        return Err(err);
    }
    fs::remove_dir(dir).map_err(|e| format!("移除目录 {} 失败: {e}", dir.display()))
}

fn clear_asset_cache_dir(cache_dir: &Path) -> Result<(u64, u64), String> {
    verify_cache_root_safe(cache_dir)?;
    if !cache_dir.exists() {
        return Ok((0, 0));
    }
    let root_meta = fs::symlink_metadata(cache_dir)
        .map_err(|e| format!("读取缓存根目录信息失败: {e}"))?;
    if root_meta.file_type().is_symlink()
        || (root_meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
        || !root_meta.file_type().is_dir()
    {
        return Err("缓存路径不是受信任的常规目录".to_string());
    }

    let before = dir_size_bytes(cache_dir);
    let mut first_err: Option<String> = None;
    for bucket in VERIFIED_CACHE_BUCKETS {
        let sub = cache_dir.join(bucket);
        if !sub.exists() && fs::symlink_metadata(&sub).is_err() {
            continue;
        }
        if let Err(e) = remove_dir_tree_no_reparse(&sub) {
            if first_err.is_none() {
                first_err = Some(e);
            }
        }
    }
    let after = dir_size_bytes(cache_dir);
    let freed = before.saturating_sub(after);
    if let Some(err) = first_err {
        if freed == 0 || after > 0 {
            return Err(err);
        }
    }
    Ok((freed, after))
}

fn rel_to_cache_url(rel: &str, trailing_slash: bool) -> Result<String, String> {
    let encoded = encode_rel_url_path(rel, trailing_slash)
        .ok_or_else(|| format!("非法缓存相对路径: {rel}"))?;
    Ok(format!("/cache/{encoded}"))
}

fn rel_to_bundled_cache_url(rel: &str, trailing_slash: bool) -> Result<String, String> {
    let encoded = encode_rel_url_path(rel, trailing_slash)
        .ok_or_else(|| format!("非法预置缓存相对路径: {rel}"))?;
    Ok(format!("/bundled-cache/{encoded}"))
}

fn acquire_asset_key_file_lock(cache_dir: &Path, canonical_key: &str) -> Result<FileLockGuard, String> {
    verify_cache_root_safe(cache_dir)?;
    let safe_name = compute_safe_id(canonical_key);
    let fname = if safe_name.is_empty() {
        "asset.lock".to_string()
    } else {
        format!("{safe_name}.lock")
    };
    let lock_path = cache_dir.join(".locks").join(fname);
    FileLockGuard::acquire(&lock_path)
}

fn parse_extractor_json(stdout_str: &str) -> Option<Value> {
    let trimmed = stdout_str.trim();
    if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
        if v.is_object() {
            return Some(v);
        }
    }
    trimmed.lines().rev().find_map(|line| {
        let l = line.trim();
        if !l.starts_with('{') {
            return None;
        }
        serde_json::from_str::<Value>(l)
            .ok()
            .filter(|v| v.is_object())
    })
}

fn run_asset_extractor(
    ctx: &LauncherContext,
    subcommand: &str,
    game_dir_arg: &str,
    cache_dir: &Path,
    extra_args: &[String],
) -> Result<Value, String> {
    let repo_root = &ctx.repo_root;
    let py_exe = repo_root
        .join("ak-server")
        .join(".venv")
        .join("Scripts")
        .join("python.exe");
    if !py_exe.is_file() {
        return Err("未找到 ak-server/.venv Python 环境，请先运行初始化脚本".to_string());
    }
    let script = repo_root.join("scripts").join("extract-ak-assets.py");
    if !script.is_file() {
        return Err("未找到 scripts/extract-ak-assets.py 资源提取脚本".to_string());
    }
    verify_cache_root_safe(cache_dir)?;
    let _ = fs::create_dir_all(cache_dir);

    let child = Command::new(&py_exe)
        .current_dir(repo_root)
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUTF8", "1")
        .arg(&script)
        .arg(subcommand)
        .arg("--game-dir")
        .arg(game_dir_arg)
        .arg("--cache-dir")
        .arg(cache_dir)
        .args(extra_args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("启动资源提取进程失败: {e}"))?;
    let child_pid = child.id();
    ctx.child_tracker.register_transient(&child);
    let output_res = child.wait_with_output();
    ctx.child_tracker.unregister_transient(child_pid);
    let output = output_res.map_err(|e| format!("等待资源提取进程失败: {e}"))?;

    let stdout_str = String::from_utf8_lossy(&output.stdout);
    let stderr_str = String::from_utf8_lossy(&output.stderr);

    if let Some(val) = parse_extractor_json(&stdout_str) {
        if val.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
            return Ok(val);
        }
        let err_msg = val
            .get("error")
            .and_then(|v| v.as_str())
            .or_else(|| val.get("message").and_then(|v| v.as_str()))
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("资源提取器返回失败 ({subcommand})"));
        return Err(err_msg);
    }

    let detail = stderr_str
        .lines()
        .rev()
        .find(|l| !l.trim().is_empty())
        .or_else(|| stdout_str.lines().rev().find(|l| !l.trim().is_empty()))
        .unwrap_or("资源提取脚本未返回有效 JSON");
    Err(detail.to_string())
}

fn run_bgm_extractor_args_once(
    ctx: &LauncherContext,
    args: &[String],
) -> Result<(Value, String), (String, String)> {
    let repo_root = &ctx.repo_root;
    let py_exe = resolve_python_exe(repo_root, true).map_err(|e| (e.clone(), e))?;
    let script = repo_root.join("scripts").join("extract-ak-assets.py");
    if !script.is_file() {
        let msg = "未找到 scripts/extract-ak-assets.py 资源提取脚本".to_string();
        return Err((msg.clone(), msg));
    }

    let child = Command::new(&py_exe)
        .current_dir(repo_root)
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUTF8", "1")
        .arg(&script)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| {
            let msg = format!("启动 BGM 资源提取进程失败: {e}");
            (msg.clone(), msg)
        })?;
    let child_pid = child.id();
    ctx.child_tracker.register_transient(&child);
    let output_res = child.wait_with_output();
    ctx.child_tracker.unregister_transient(child_pid);
    let output = output_res.map_err(|e| {
        let msg = format!("等待 BGM 资源提取进程失败: {e}");
        (msg.clone(), msg)
    })?;

    let stdout_str = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr_str = String::from_utf8_lossy(&output.stderr).to_string();

    if let Ok(val) = parse_json_stdout(&stdout_str) {
        if val.get("ok").and_then(|v| v.as_bool()).unwrap_or(output.status.success()) {
            return Ok((val, stderr_str));
        }
        let err_msg = val
            .get("error")
            .and_then(|v| v.as_str())
            .or_else(|| val.get("message").and_then(|v| v.as_str()))
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.to_string())
            .unwrap_or_else(|| "BGM 资源提取器返回失败".to_string());
        return Err((err_msg, stderr_str));
    }

    let detail = stderr_str
        .lines()
        .rev()
        .find(|l| !l.trim().is_empty())
        .or_else(|| stdout_str.lines().rev().find(|l| !l.trim().is_empty()))
        .unwrap_or("BGM 提取脚本未返回有效 JSON")
        .to_string();
    Err((detail, stderr_str))
}

fn run_bgm_extractor_with_fallbacks(
    ctx: &LauncherContext,
    attempts: &[Vec<String>],
) -> Result<Value, String> {
    let mut last_err = "BGM 资源提取调用失败".to_string();
    for (idx, args) in attempts.iter().enumerate() {
        match run_bgm_extractor_args_once(ctx, args) {
            Ok((val, _)) => return Ok(val),
            Err((err, stderr_raw)) => {
                last_err = err;
                let is_cli_flag_mismatch = stderr_raw.contains("unrecognized arguments")
                    || stderr_raw.contains("arguments are required")
                    || stderr_raw.contains("invalid choice");
                if !is_cli_flag_mismatch || idx + 1 >= attempts.len() {
                    break;
                }
            }
        }
    }
    Err(last_err)
}

// ---------------------------------------------------------------------------
// Bounded JSON Subprocess Runner (Version Status, Gamedata Sync & Symbol Sentinel)
// ---------------------------------------------------------------------------

struct AtomicFlagGuard {
    flag: Arc<AtomicBool>,
}

impl Drop for AtomicFlagGuard {
    fn drop(&mut self) {
        self.flag.store(false, Ordering::SeqCst);
    }
}

struct TaskLockGuard {
    ctx: LauncherContext,
    task_id: u64,
    released: bool,
}

impl TaskLockGuard {
    fn new(ctx: LauncherContext, task_id: u64) -> Self {
        Self {
            ctx,
            task_id,
            released: false,
        }
    }

    fn release_now(&mut self) {
        if !self.released {
            self.released = true;
            release_task(&self.ctx, self.task_id);
        }
    }
}

impl Drop for TaskLockGuard {
    fn drop(&mut self) {
        self.release_now();
    }
}

fn resolve_python_exe(repo_root: &Path, allow_system_fallback: bool) -> Result<PathBuf, String> {
    let venv_py = repo_root
        .join("ak-server")
        .join(".venv")
        .join("Scripts")
        .join("python.exe");
    if venv_py.is_file() {
        return Ok(venv_py);
    }
    if allow_system_fallback {
        Ok(PathBuf::from("python"))
    } else {
        Err("未找到 ak-server/.venv Python 环境，请先运行初始化脚本".to_string())
    }
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    let mut out = String::new();
    for (i, ch) in s.chars().enumerate() {
        if i >= max_chars {
            out.push('…');
            break;
        }
        out.push(ch);
    }
    out
}

/// Safely parses a JSON object from subprocess stdout, tolerating UTF-8 BOM,
/// leading/trailing whitespace, or leading progress noise before the JSON payload.
fn parse_json_stdout(stdout_str: &str) -> Result<Value, String> {
    let cleaned = stdout_str.trim_start_matches('\u{feff}').trim();
    if cleaned.is_empty() {
        return Err("脚本未输出任何 JSON 数据".to_string());
    }
    if let Ok(val) = serde_json::from_str::<Value>(cleaned) {
        if val.is_object() {
            return Ok(val);
        }
        return Err("脚本输出不是 JSON 对象".to_string());
    }

    // Probe suffix slices starting at lines beginning with '{' (handles pretty-printed JSON after noise)
    let mut candidate_offsets: Vec<usize> = Vec::new();
    let mut offset = 0usize;
    for line in cleaned.split('\n') {
        let trimmed_start = line.trim_start();
        if trimmed_start.starts_with('{') {
            let leading_ws = line.len() - trimmed_start.len();
            candidate_offsets.push(offset + leading_ws);
        }
        offset += line.len() + 1;
    }

    for start in candidate_offsets.into_iter().rev().take(64) {
        if let Some(slice) = cleaned.get(start..) {
            if let Ok(val) = serde_json::from_str::<Value>(slice.trim()) {
                if val.is_object() {
                    return Ok(val);
                }
            }
        }
    }

    // Probe single-line JSON objects from bottom up (handles trailing non-JSON lines)
    for line in cleaned.lines().rev().take(64) {
        let l = line.trim();
        if l.starts_with('{') && l.ends_with('}') {
            if let Ok(val) = serde_json::from_str::<Value>(l) {
                if val.is_object() {
                    return Ok(val);
                }
            }
        }
    }

    Err("脚本输出不是有效的 JSON 格式".to_string())
}

struct SubprocessJsonOutput {
    exit_code: i32,
    stdout: String,
    stderr_tail: Vec<String>,
}

fn run_json_subprocess<F>(
    ctx: &LauncherContext,
    mut cmd: Command,
    stream_task: Option<(&str, &Arc<F>)>,
    max_stdout_bytes: usize,
) -> Result<SubprocessJsonOutput, String>
where
    F: Fn(LauncherEffect) + Send + Sync + 'static,
{
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动子进程失败: {e}"))?;
    let child_pid = child.id();
    ctx.child_tracker.register_transient(&child);

    let stderr_pipe = child.stderr.take();
    let stdout_pipe = child.stdout.take();

    let stderr_handle = stderr_pipe.map(|stderr| {
        let task_emit = stream_task.map(|(name, f)| (name.to_string(), Arc::clone(f)));
        thread::spawn(move || {
            let mut reader = BufReader::new(stderr);
            let mut raw_line = Vec::<u8>::new();
            let mut tail: Vec<String> = Vec::new();
            let mut emitted_count = 0usize;
            loop {
                raw_line.clear();
                match (&mut reader)
                    .take(MAX_STDERR_LINE_BYTES)
                    .read_until(b'\n', &mut raw_line)
                {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        let line_str = String::from_utf8_lossy(&raw_line);
                        let clean = line_str.trim_end_matches(&['\r', '\n'][..]).trim();
                        if clean.is_empty() {
                            continue;
                        }
                        let clipped = truncate_chars(clean, MAX_STDERR_LINE_CHARS);
                        if tail.len() >= MAX_STDERR_TAIL_LINES {
                            tail.remove(0);
                        }
                        tail.push(clipped.clone());
                        if let Some((ref task_name, ref emit_fn)) = task_emit {
                            if emitted_count < MAX_STDERR_LOG_LINES {
                                emitted_count += 1;
                                let level = classify_log_level(&clipped, false);
                                emit_fn(LauncherEffect::Push(json!({
                                    "type": "task_log",
                                    "task": task_name,
                                    "line": clipped,
                                    "level": level,
                                })));
                            }
                        }
                    }
                }
            }
            tail
        })
    });

    let mut stdout_buf = Vec::<u8>::new();
    let mut stdout_overflow = false;
    if let Some(mut stdout) = stdout_pipe {
        let mut chunk = [0u8; 16384];
        loop {
            match stdout.read(&mut chunk) {
                Ok(0) => break,
                Ok(n) => {
                    if stdout_buf.len().saturating_add(n) > max_stdout_bytes {
                        stdout_overflow = true;
                        drop(stdout);
                        let _ = child.kill();
                        break;
                    }
                    stdout_buf.extend_from_slice(&chunk[..n]);
                }
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        }
    }

    let wait_res = child.wait();
    ctx.child_tracker.unregister_transient(child_pid);

    let stderr_tail = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();

    if stdout_overflow {
        return Err(format!(
            "子进程 JSON 输出超过安全大小上限 ({} MiB)",
            max_stdout_bytes / (1024 * 1024)
        ));
    }

    let status = wait_res.map_err(|e| format!("等待子进程结束失败: {e}"))?;
    let exit_code = status.code().unwrap_or(-1);
    let stdout = String::from_utf8_lossy(&stdout_buf).into_owned();

    Ok(SubprocessJsonOutput {
        exit_code,
        stdout,
        stderr_tail,
    })
}

fn extract_json_error(val: &Value) -> Option<String> {
    val.get("error")
        .and_then(|v| v.as_str())
        .or_else(|| val.get("message").and_then(|v| v.as_str()))
        .or_else(|| {
            val.get("errors")
                .and_then(|v| v.as_array())
                .and_then(|arr| arr.first())
                .and_then(|v| v.as_str())
        })
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
}

// ---------------------------------------------------------------------------
// Async Dispatcher for Launcher IPC Commands
// ---------------------------------------------------------------------------

pub fn dispatch_launcher_ipc<F>(
    ctx: LauncherContext,
    msg: Value,
    companion: CompanionSnapshot,
    emit: F,
) where
    F: Fn(LauncherEffect) + Send + Sync + 'static,
{
    let kind = msg
        .get("type")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let req_id = msg
        .get("reqId")
        .or_else(|| msg.get("req_id"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    match kind.as_str() {
        "get_state" => {
            thread::spawn(move || {
                let state = build_state_payload(&ctx, companion);
                emit(LauncherEffect::Push(json!({
                    "type": "state",
                    "reqId": req_id,
                    "state": state,
                })));
            });
        }
        "save_settings" => {
            let patch = msg
                .get("settings")
                .and_then(|v| v.as_object())
                .cloned()
                .unwrap_or_default();
            let touches_exe = patch.contains_key("exe_path");
            // Enqueue synchronously on the IPC dispatch thread so writes execute in strict FIFO order.
            enqueue_settings_save(&ctx, patch, move |res| match res {
                Ok((saved, rev)) => {
                    emit(LauncherEffect::Push(json!({
                        "type": "settings_saved",
                        "reqId": req_id,
                        "ok": true,
                        "settings_rev": rev,
                        "settings": Value::Object(saved),
                    })));
                    if touches_exe {
                        emit(LauncherEffect::RefreshState);
                    }
                }
                Err(err) => {
                    emit(LauncherEffect::Push(json!({
                        "type": "settings_saved",
                        "reqId": req_id,
                        "ok": false,
                        "error": err,
                    })));
                }
            });
        }
        "ak_set_client_exe" => {
            let raw_path = msg
                .get("path")
                .or_else(|| msg.get("exe_path"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            match validate_arknights_exe_path(&raw_path) {
                Ok(valid_path) => {
                    let path_str = valid_path.to_string_lossy().to_string();
                    let client_type = classify_client_type(&path_str, true);
                    let mut patch = Map::new();
                    patch.insert("exe_path".into(), json!(path_str));
                    enqueue_settings_save(&ctx, patch, move |res| match res {
                        Ok((saved, rev)) => {
                            emit(LauncherEffect::Push(json!({
                                "type": "exe_picked",
                                "reqId": req_id,
                                "ok": true,
                                "cancelled": false,
                                "path": path_str,
                                "client_type": client_type,
                                "settings_rev": rev,
                                "settings": Value::Object(saved),
                            })));
                            emit(LauncherEffect::RefreshState);
                        }
                        Err(err) => {
                            emit(LauncherEffect::Push(json!({
                                "type": "exe_picked",
                                "reqId": req_id,
                                "ok": false,
                                "cancelled": false,
                                "path": Value::Null,
                                "error": err,
                                "message": err,
                            })));
                        }
                    });
                }
                Err(err) => {
                    emit(LauncherEffect::Push(json!({
                        "type": "exe_picked",
                        "reqId": req_id,
                        "ok": false,
                        "cancelled": false,
                        "path": Value::Null,
                        "error": err,
                        "message": err,
                    })));
                }
            }
        }
        "pick_exe_file" => {
            thread::spawn(move || {
                let settings = load_settings_map(&ctx);
                let (cur_exe, cur_exists) = discover_exe_path(&ctx.repo_root, &settings);
                let init_dir = if cur_exists {
                    Path::new(&cur_exe).parent().map(|p| p.to_path_buf())
                } else {
                    None
                };
                let picked = open_native_file_dialog(
                    "选择明日方舟游戏主程序 (Arknights.exe)",
                    &[
                        ("Arknights Executable (Arknights.exe)", "Arknights.exe"),
                        ("Executable (*.exe)", "*.exe"),
                    ],
                    init_dir.as_deref(),
                );
                match picked {
                    Some(path) => match validate_arknights_exe_path(&path.to_string_lossy()) {
                        Ok(valid_path) => {
                            let path_str = valid_path.to_string_lossy().to_string();
                            let client_type = classify_client_type(&path_str, true);
                            let mut patch = Map::new();
                            patch.insert("exe_path".into(), json!(path_str));
                            let _ = save_settings_patch(&ctx, &patch);
                            let _ = write_saved_exe_file(&ctx.repo_root, &path_str);
                            emit(LauncherEffect::Push(json!({
                                "type": "exe_picked",
                                "reqId": req_id,
                                "ok": true,
                                "cancelled": false,
                                "path": path_str,
                                "client_type": client_type,
                            })));
                            emit(LauncherEffect::RefreshState);
                        }
                        Err(err) => {
                            emit(LauncherEffect::Push(json!({
                                "type": "exe_picked",
                                "reqId": req_id,
                                "ok": false,
                                "cancelled": false,
                                "path": Value::Null,
                                "client_type": "",
                                "error": err,
                                "message": err,
                            })));
                        }
                    },
                    None => {
                        emit(LauncherEffect::Push(json!({
                            "type": "exe_picked",
                            "reqId": req_id,
                            "cancelled": true,
                            "path": Value::Null,
                            "client_type": "",
                        })));
                    }
                }
            });
        }
        "pick_media_file" => {
            let target = msg
                .get("target")
                .and_then(|v| v.as_str())
                .unwrap_or("bg")
                .to_string();
            thread::spawn(move || {
                let filters: &[(&str, &str)] = if target == "hero" {
                    &[
                        ("透明立绘 PNG / WebP", "*.png;*.webp"),
                        ("图片与动态视频", "*.png;*.jpg;*.jpeg;*.webp;*.gif;*.mp4;*.webm"),
                    ]
                } else {
                    &[
                        ("壁纸与动态视频", "*.png;*.jpg;*.jpeg;*.webp;*.gif;*.mp4;*.webm"),
                        ("All Files (*.*)", "*.*"),
                    ]
                };
                let title = if target == "hero" {
                    "选择看板娘立绘（推荐透明背景 PNG）"
                } else {
                    "选择自定义背景壁纸或动态视频 (PNG/JPG/WebP/MP4/WebM)"
                };
                let picked = open_native_file_dialog(title, filters, None);
                match picked {
                    Some(path) => match import_media_file(&ctx.repo_root, &path, &target) {
                        Ok((filename, url, kind, eff_target)) => {
                            emit(LauncherEffect::Push(json!({
                                "type": "media_imported",
                                "reqId": req_id,
                                "ok": true,
                                "cancelled": false,
                                "target": eff_target,
                                "filename": filename,
                                "url": url,
                                "kind": kind,
                            })));
                        }
                        Err(err) => {
                            emit(LauncherEffect::Push(json!({
                                "type": "media_imported",
                                "reqId": req_id,
                                "ok": false,
                                "cancelled": false,
                                "target": target,
                                "message": err,
                                "error": err,
                            })));
                        }
                    },
                    None => {
                        emit(LauncherEffect::Push(json!({
                            "type": "media_imported",
                            "reqId": req_id,
                            "ok": false,
                            "cancelled": true,
                            "target": target,
                        })));
                    }
                }
            });
        }
        "import_dropped_file" | "ak_import_dropped_media" | "import_dropped_bgm" => {
            let is_explicit_bgm_cmd = kind == "import_dropped_bgm";
            let path_str = msg
                .get("path")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let drop_token = msg
                .get("drop_token")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let target = msg
                .get("target")
                .and_then(|v| v.as_str())
                .unwrap_or(if is_explicit_bgm_cmd { "bgm" } else { "auto" })
                .to_string();
            thread::spawn(move || {
                let verified = match ctx.consume_drop_token(drop_token.as_deref(), &path_str) {
                    Ok(p) => p,
                    Err(err) => {
                        emit(LauncherEffect::Push(json!({
                            "type": "media_imported",
                            "reqId": req_id,
                            "req_id": req_id,
                            "ok": false,
                            "target": target,
                            "message": err,
                            "error": err,
                        })));
                        return;
                    }
                };
                let ext = verified
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|s| s.to_ascii_lowercase())
                    .unwrap_or_default();
                if is_supported_bgm_ext(&ext) || target.eq_ignore_ascii_case("bgm") {
                    match import_custom_bgm_file_to_dir(&custom_bgm_dir(), &verified) {
                        Ok(track) => {
                            emit(LauncherEffect::Push(json!({
                                "type": "media_imported",
                                "reqId": req_id,
                                "req_id": req_id,
                                "ok": true,
                                "target": "bgm",
                                "id": track["id"],
                                "filename": track["filename"],
                                "name": track["name"],
                                "url": track["url"],
                                "kind": "bgm",
                                "track": track,
                            })));
                        }
                        Err(err) => {
                            emit(LauncherEffect::Push(json!({
                                "type": "media_imported",
                                "reqId": req_id,
                                "req_id": req_id,
                                "ok": false,
                                "target": "bgm",
                                "kind": "bgm",
                                "message": err,
                                "error": err,
                            })));
                        }
                    }
                    return;
                }

                match import_media_file(&ctx.repo_root, &verified, &target) {
                    Ok((filename, url, kind, eff_target)) => {
                        emit(LauncherEffect::Push(json!({
                            "type": "media_imported",
                            "reqId": req_id,
                            "req_id": req_id,
                            "ok": true,
                            "target": eff_target,
                            "filename": filename,
                            "url": url,
                            "kind": kind,
                        })));
                    }
                    Err(err) => {
                        emit(LauncherEffect::Push(json!({
                            "type": "media_imported",
                            "reqId": req_id,
                            "req_id": req_id,
                            "ok": false,
                            "target": target,
                            "message": err,
                            "error": err,
                        })));
                    }
                }
            });
        }
        "delete_custom_media" => {
            let filename = msg
                .get("filename")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            thread::spawn(move || match delete_custom_media_file(&ctx.repo_root, &filename) {
                Ok(()) => {
                    emit(LauncherEffect::Push(json!({
                        "type": "media_deleted",
                        "reqId": req_id,
                        "ok": true,
                        "filename": filename,
                    })));
                }
                Err(err) => {
                    emit(LauncherEffect::Push(json!({
                        "type": "media_deleted",
                        "reqId": req_id,
                        "ok": false,
                        "filename": filename,
                        "message": err,
                        "error": err,
                    })));
                }
            });
        }
        "list_slots" => {
            thread::spawn(move || {
                let (player_id, slots, active_slot_id) = list_slots_sync(&ctx);
                emit(LauncherEffect::Push(json!({
                    "type": "slots_list",
                    "reqId": req_id,
                    "ok": true,
                    "player_id": player_id,
                    "slots": slots,
                    "active_slot_id": active_slot_id,
                })));
            });
        }
        "activate_slot" => {
            let slot_id = msg
                .get("slot_id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let player_id = msg
                .get("player_id")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            thread::spawn(move || {
                match activate_slot_sync(&ctx, &slot_id, player_id.as_deref()) {
                    Ok((sid, message)) => {
                        emit(LauncherEffect::Push(json!({
                            "type": "slot_activated",
                            "reqId": req_id,
                            "ok": true,
                            "slot_id": sid,
                            "message": message,
                        })));
                    }
                    Err(err) => {
                        emit(LauncherEffect::Push(json!({
                            "type": "slot_activated",
                            "reqId": req_id,
                            "ok": false,
                            "slot_id": slot_id,
                            "message": err,
                        })));
                    }
                }
            });
        }
        "launch_game" => {
            let task_id = match try_acquire_task(&ctx, "launch") {
                Ok(id) => id,
                Err(busy) => {
                    emit(LauncherEffect::Push(json!({
                        "type": "task_done",
                        "reqId": req_id,
                        "task": "launch",
                        "ok": false,
                        "exit_code": -1,
                        "message": busy,
                        "error": busy,
                    })));
                    return;
                }
            };
            let settings = load_settings_map(&ctx);
            let mode_raw = msg
                .get("mode")
                .and_then(|v| v.as_str())
                .or_else(|| settings.get("mode").and_then(|v| v.as_str()))
                .or_else(|| settings.get("launch_mode").and_then(|v| v.as_str()));
            let mode = resolve_launch_mode(mode_raw);

            let opts = msg.get("options").and_then(|v| v.as_object());
            let opt_bool = |key: &str| -> bool {
                opts.and_then(|o| o.get(key))
                    .and_then(|v| v.as_bool())
                    .or_else(|| settings.get(key).and_then(|v| v.as_bool()))
                    .unwrap_or(false)
            };

            let disable_imgui = opt_bool("disable_imgui");
            let no_battle_trainer = opt_bool("no_battle_trainer");
            let no_admin = opt_bool("no_admin");
            let keep_server = opt_bool("keep_server");
            let auto_open_hud = opt_bool("auto_open_hud");
            let auto_open_rail = opt_bool("auto_open_rail");
            let auto_open_web_gm = opt_bool("auto_open_web_gm");

            let (exe_path, exe_exists) = discover_exe_path(&ctx.repo_root, &settings);

            let mut params = Map::new();
            params.insert("Mode".into(), json!(mode));
            if exe_exists {
                params.insert("ExePath".into(), json!(exe_path));
            }
            if disable_imgui {
                params.insert("DisableImgui".into(), json!(true));
            }
            if no_battle_trainer {
                params.insert("NoBattleTrainer".into(), json!(true));
            }
            if no_admin {
                params.insert("NoAdmin".into(), json!(true));
            }
            if keep_server {
                params.insert("KeepServer".into(), json!(true));
            }

            let script = ctx.repo_root.join("scripts").join("launch-pc.ps1");
            let cmd = build_ps_script_command(&ctx.repo_root, &script, params);
            run_streaming_command(
                ctx,
                task_id,
                "launch".to_string(),
                req_id,
                cmd,
                true,
                keep_server,
                (auto_open_hud, auto_open_rail, auto_open_web_gm),
                emit,
            );
        }
        "run_action" => {
            let action = msg
                .get("action")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let folder = msg
                .get("folder")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();

            match action.as_str() {
                "open_web_gm" => {
                    let (_, admin_port) = resolve_active_ports(&ctx);
                    let url = format!("http://127.0.0.1:{admin_port}");
                    let res = shell_open_target(&url);
                    let err_msg = res.as_ref().err().cloned();
                    emit(LauncherEffect::Push(json!({
                        "type": "task_done",
                        "reqId": req_id,
                        "task": "open_web_gm",
                        "ok": res.is_ok(),
                        "exit_code": if res.is_ok() { 0 } else { 1 },
                        "message": err_msg,
                        "error": err_msg,
                    })));
                }
                "open_folder" => {
                    let settings = load_settings_map(&ctx);
                    let target_dir: Result<PathBuf, String> = match folder.as_str() {
                        "custom_illusts" => {
                            let d = primary_custom_illusts_dir(&ctx.repo_root);
                            let _ = fs::create_dir_all(&d);
                            Ok(d)
                        }
                        "custom_backgrounds" => {
                            let d = custom_backgrounds_dir(&ctx.repo_root);
                            let _ = fs::create_dir_all(&d);
                            Ok(d)
                        }
                        "asset_cache" => {
                            let d = asset_cache_dir();
                            let _ = fs::create_dir_all(&d);
                            Ok(d)
                        }
                        "game_dir" => {
                            let (exe_path, exe_exists) =
                                discover_exe_path(&ctx.repo_root, &settings);
                            if exe_exists {
                                Path::new(&exe_path)
                                    .parent()
                                    .map(|p| p.to_path_buf())
                                    .ok_or_else(|| "无法解析游戏目录".to_string())
                            } else {
                                Err("尚未配置有效的 Arknights.exe 路径".to_string())
                            }
                        }
                        "repo_root" | "" => Ok(ctx.repo_root.clone()),
                        other => Err(format!("不支持的目录标识: {other}")),
                    };
                    let res = target_dir.and_then(|p| shell_open_target(&p.to_string_lossy()));
                    let err_msg = res.as_ref().err().cloned();
                    emit(LauncherEffect::Push(json!({
                        "type": "task_done",
                        "reqId": req_id,
                        "task": "open_folder",
                        "ok": res.is_ok(),
                        "exit_code": if res.is_ok() { 0 } else { 1 },
                        "message": err_msg,
                        "error": err_msg,
                    })));
                }
                "setup_pc" | "restore_pc" | "check_symbols" | "sync_gamedata" | "build_native" => {
                    let task_id = match try_acquire_task(&ctx, &action) {
                        Ok(id) => id,
                        Err(busy) => {
                            emit(LauncherEffect::Push(json!({
                                "type": "task_done",
                                "reqId": req_id,
                                "task": action,
                                "ok": false,
                                "exit_code": -1,
                                "message": busy,
                                "error": busy,
                            })));
                            return;
                        }
                    };
                    let settings = load_settings_map(&ctx);
                    let (exe_path, exe_exists) = discover_exe_path(&ctx.repo_root, &settings);
                    let py_exe = ctx
                        .repo_root
                        .join("ak-server")
                        .join(".venv")
                        .join("Scripts")
                        .join("python.exe");

                    let cmd_opt: Result<Command, String> = match action.as_str() {
                        "setup_pc" => {
                            let mode_raw = settings
                                .get("mode")
                                .and_then(|v| v.as_str())
                                .or_else(|| settings.get("launch_mode").and_then(|v| v.as_str()));
                            let mode = resolve_launch_mode(mode_raw);
                            let mut params = Map::new();
                            params.insert("Mode".into(), json!(mode));
                            if exe_exists {
                                params.insert("ExePath".into(), json!(exe_path));
                            }
                            if settings
                                .get("disable_imgui")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(false)
                            {
                                params.insert("DisableImgui".into(), json!(true));
                            }
                            if settings
                                .get("no_battle_trainer")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(false)
                            {
                                params.insert("NoBattleTrainer".into(), json!(true));
                            }
                            Ok(build_ps_script_command(
                                &ctx.repo_root,
                                &ctx.repo_root.join("scripts").join("setup-pc.ps1"),
                                params,
                            ))
                        }
                        "restore_pc" => {
                            let mut params = Map::new();
                            if exe_exists {
                                params.insert("ExePath".into(), json!(exe_path));
                            }
                            Ok(build_ps_script_command(
                                &ctx.repo_root,
                                &ctx.repo_root.join("scripts").join("restore-pc.ps1"),
                                params,
                            ))
                        }
                        "build_native" => Ok(build_ps_script_command(
                            &ctx.repo_root,
                            &ctx.repo_root.join("scripts").join("build-native.ps1"),
                            Map::new(),
                        )),
                        "check_symbols" => {
                            if !py_exe.is_file() {
                                Err("未找到 ak-server/.venv Python 环境".to_string())
                            } else {
                                let mut c = Command::new(&py_exe);
                                c.current_dir(&ctx.repo_root)
                                    .env("PYTHONIOENCODING", "utf-8")
                                    .env("PYTHONUTF8", "1")
                                    .arg("-u")
                                    .arg(ctx.repo_root.join("scripts").join("verify-client-symbols.py"));
                                if exe_exists {
                                    c.arg("--exe").arg(&exe_path);
                                }
                                Ok(c)
                            }
                        }
                        "sync_gamedata" => {
                            if !py_exe.is_file() {
                                Err("未找到 ak-server/.venv Python 环境".to_string())
                            } else {
                                let mut c = Command::new(&py_exe);
                                c.current_dir(&ctx.repo_root)
                                    .env("PYTHONIOENCODING", "utf-8")
                                    .env("PYTHONUTF8", "1")
                                    .arg("-u")
                                    .arg(ctx.repo_root.join("scripts").join("sync-gamedata.py"))
                                    .args(["--from-github", "--update-version"]);
                                Ok(c)
                            }
                        }
                        _ => Err(format!("未知操作: {action}")),
                    };

                    match cmd_opt {
                        Ok(cmd) => {
                            run_streaming_command(
                                ctx,
                                task_id,
                                action,
                                req_id,
                                cmd,
                                false,
                                false,
                                (false, false, false),
                                emit,
                            );
                        }
                        Err(err) => {
                            release_task(&ctx, task_id);
                            emit(LauncherEffect::Push(json!({
                                "type": "task_done",
                                "reqId": req_id,
                                "task": action,
                                "ok": false,
                                "exit_code": -1,
                                "message": err,
                                "error": err,
                            })));
                        }
                    }
                }
                other => {
                    emit(LauncherEffect::Push(json!({
                        "type": "task_done",
                        "reqId": req_id,
                        "task": other,
                        "ok": false,
                        "exit_code": -1,
                        "message": format!("不支持的动作: {other}"),
                        "error": format!("不支持的动作: {other}"),
                    })));
                }
            }
        }
        "ak_assets_catalog" => {
            thread::spawn(move || {
                let settings = load_settings_map(&ctx);
                let (exe_path, exe_exists) = discover_exe_path(&ctx.repo_root, &settings);
                if !exe_exists || exe_path.trim().is_empty() {
                    let (bundled_dyn, bundled_bgs) = build_bundled_catalog(&ctx.repo_root);
                    let bundled_ready = !bundled_dyn.is_empty() || !bundled_bgs.is_empty();
                    emit(LauncherEffect::Push(json!({
                        "type": "ak_catalog",
                        "reqId": req_id,
                        "ok": true,
                        "available": false,
                        "bundled_ready": bundled_ready,
                        "reason": "game_not_found",
                        "game_dir": "",
                        "dynchars": bundled_dyn,
                        "chararts": [],
                        "home_bgs": bundled_bgs,
                        "voice_langs": [],
                        "default_dynchar_id": if bundled_ready { "char_1037_amiya3_sale#13" } else { "" },
                        "default_homebg_id": if bundled_ready { "bg_laterano_1" } else { "" },
                    })));
                    return;
                }
                let cache_dir = asset_cache_dir();
                let _cache_guard = ctx.asset_cache_rw.read().ok();
                match run_asset_extractor(&ctx, "catalog", &exe_path, &cache_dir, &[]) {
                    Ok(mut val) => {
                        if let Some(obj) = val.as_object_mut() {
                            obj.insert("type".into(), json!("ak_catalog"));
                            obj.insert("reqId".into(), json!(req_id));
                            obj.insert("ok".into(), json!(true));
                            obj.entry("available").or_insert_with(|| json!(true));
                            obj.entry("game_dir").or_insert_with(|| json!(""));
                            obj.entry("dynchars").or_insert_with(|| json!([]));
                            obj.entry("chararts").or_insert_with(|| json!([]));
                            obj.entry("home_bgs").or_insert_with(|| json!([]));
                            obj.entry("voice_langs").or_insert_with(|| json!([]));
                            obj.entry("default_dynchar_id").or_insert_with(|| json!(""));
                            obj.entry("default_homebg_id").or_insert_with(|| json!(""));
                        }
                        emit(LauncherEffect::Push(val));
                    }
                    Err(err) => {
                        emit(LauncherEffect::Push(json!({
                            "type": "ak_catalog",
                            "reqId": req_id,
                            "ok": false,
                            "available": false,
                            "reason": "extractor_error",
                            "error": err,
                            "message": err,
                            "game_dir": "",
                            "dynchars": [],
                            "chararts": [],
                            "home_bgs": [],
                            "voice_langs": [],
                            "default_dynchar_id": "",
                            "default_homebg_id": "",
                        })));
                    }
                }
            });
        }
        "ak_extract_dynchar" => {
            let id = msg
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let force = msg.get("force").and_then(|v| v.as_bool()).unwrap_or(false);
            thread::spawn(move || {
                if !is_safe_asset_id(&id) {
                    emit(LauncherEffect::Push(json!({
                        "type": "ak_dynchar_ready",
                        "reqId": req_id,
                        "ok": false,
                        "id": id,
                        "cached": false,
                        "error": "非法的动态立绘 ID",
                        "message": "非法的动态立绘 ID",
                    })));
                    return;
                }
                let cache_dir = asset_cache_dir();
                let _cache_guard = ctx.asset_cache_rw.read().ok();
                let canonical_key = format!("dynchar:{}", compute_safe_id(&id));
                let key_lock = ctx.lock_for_asset_key(&canonical_key);
                let _key_guard = key_lock.lock().ok();
                let _proc_lock = acquire_asset_key_file_lock(&cache_dir, &canonical_key).ok();
                if !force {
                    let bundled_dir = bundled_cache_dir(&ctx.repo_root);
                    let hit = try_cached_dynchar(&cache_dir, &id, false)
                        .map(|t| (t, false))
                        .or_else(|| try_cached_dynchar(&bundled_dir, &id, true).map(|t| (t, true)));
                    if let Some(((safe_id, base_url, manifest), from_bundled)) = hit {
                        emit(LauncherEffect::Push(json!({
                            "type": "ak_dynchar_ready",
                            "reqId": req_id,
                            "ok": true,
                            "id": id,
                            "safe_id": safe_id,
                            "cached": true,
                            "bundled": from_bundled,
                            "base_url": base_url,
                            "manifest": manifest,
                        })));
                        return;
                    }
                }
                let settings = load_settings_map(&ctx);
                let (exe_path, exe_exists) = discover_exe_path(&ctx.repo_root, &settings);
                if !exe_exists || exe_path.trim().is_empty() {
                    emit(LauncherEffect::Push(json!({
                        "type": "ak_dynchar_ready",
                        "reqId": req_id,
                        "ok": false,
                        "id": id,
                        "cached": false,
                        "error": "尚未配置有效的 Arknights.exe 路径",
                        "message": "尚未配置有效的 Arknights.exe 路径",
                    })));
                    return;
                }
                let mut extra = vec!["--id".to_string(), id.clone()];
                if force {
                    extra.push("--force".to_string());
                }
                match run_asset_extractor(
                    &ctx,
                    "extract-dynchar",
                    &exe_path,
                    &cache_dir,
                    &extra,
                ) {
                    Ok(val) => {
                        let rel_base = val
                            .get("rel_base")
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        match rel_to_cache_url(rel_base, true) {
                            Ok(base_url) => {
                                let cached = val
                                    .get("cached")
                                    .and_then(|v| v.as_bool())
                                    .unwrap_or(false);
                                let safe_id = val
                                    .get("safe_id")
                                    .and_then(|v| v.as_str())
                                    .map(|s| s.to_string())
                                    .unwrap_or_else(|| compute_safe_id(&id));
                                let manifest = val.get("manifest").cloned().unwrap_or(Value::Null);
                                emit(LauncherEffect::Push(json!({
                                    "type": "ak_dynchar_ready",
                                    "reqId": req_id,
                                    "ok": true,
                                    "id": id,
                                    "safe_id": safe_id,
                                    "cached": cached,
                                    "base_url": base_url,
                                    "manifest": manifest,
                                })));
                            }
                            Err(err) => {
                                emit(LauncherEffect::Push(json!({
                                    "type": "ak_dynchar_ready",
                                    "reqId": req_id,
                                    "ok": false,
                                    "id": id,
                                    "cached": false,
                                    "error": err,
                                    "message": err,
                                })));
                            }
                        }
                    }
                    Err(err) => {
                        emit(LauncherEffect::Push(json!({
                            "type": "ak_dynchar_ready",
                            "reqId": req_id,
                            "ok": false,
                            "id": id,
                            "cached": false,
                            "error": err,
                            "message": err,
                        })));
                    }
                }
            });
        }
        "ak_extract_charart" => {
            let id = msg
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let force = msg.get("force").and_then(|v| v.as_bool()).unwrap_or(false);
            thread::spawn(move || {
                if !is_safe_asset_id(&id) {
                    emit(LauncherEffect::Push(json!({
                        "type": "ak_charart_ready",
                        "reqId": req_id,
                        "ok": false,
                        "id": id,
                        "cached": false,
                        "error": "非法的干员立绘 ID",
                        "message": "非法的干员立绘 ID",
                    })));
                    return;
                }
                let cache_dir = asset_cache_dir();
                let _cache_guard = ctx.asset_cache_rw.read().ok();
                let canonical_key = format!("charart:{}", compute_safe_id(&id));
                let key_lock = ctx.lock_for_asset_key(&canonical_key);
                let _key_guard = key_lock.lock().ok();
                let _proc_lock = acquire_asset_key_file_lock(&cache_dir, &canonical_key).ok();
                if !force {
                    if let Some((safe_id, base_url, manifest)) = try_cached_charart(&cache_dir, &id) {
                        emit(LauncherEffect::Push(json!({
                            "type": "ak_charart_ready",
                            "reqId": req_id,
                            "ok": true,
                            "id": id,
                            "safe_id": safe_id,
                            "cached": true,
                            "base_url": base_url,
                            "manifest": manifest,
                        })));
                        return;
                    }
                }
                let settings = load_settings_map(&ctx);
                let (exe_path, exe_exists) = discover_exe_path(&ctx.repo_root, &settings);
                if !exe_exists || exe_path.trim().is_empty() {
                    emit(LauncherEffect::Push(json!({
                        "type": "ak_charart_ready",
                        "reqId": req_id,
                        "ok": false,
                        "id": id,
                        "cached": false,
                        "error": "尚未配置有效的 Arknights.exe 路径",
                        "message": "尚未配置有效的 Arknights.exe 路径",
                    })));
                    return;
                }
                let mut extra = vec!["--id".to_string(), id.clone()];
                if force {
                    extra.push("--force".to_string());
                }
                match run_asset_extractor(
                    &ctx,
                    "extract-charart",
                    &exe_path,
                    &cache_dir,
                    &extra,
                ) {
                    Ok(val) => {
                        let rel_base = val
                            .get("rel_base")
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        match rel_to_cache_url(rel_base, true) {
                            Ok(base_url) => {
                                let cached = val
                                    .get("cached")
                                    .and_then(|v| v.as_bool())
                                    .unwrap_or(false);
                                let safe_id = val
                                    .get("safe_id")
                                    .and_then(|v| v.as_str())
                                    .map(|s| s.to_string())
                                    .unwrap_or_else(|| compute_safe_id(&id));
                                let manifest = val.get("manifest").cloned().unwrap_or(Value::Null);
                                emit(LauncherEffect::Push(json!({
                                    "type": "ak_charart_ready",
                                    "reqId": req_id,
                                    "ok": true,
                                    "id": id,
                                    "safe_id": safe_id,
                                    "cached": cached,
                                    "base_url": base_url,
                                    "manifest": manifest,
                                })));
                            }
                            Err(err) => {
                                emit(LauncherEffect::Push(json!({
                                    "type": "ak_charart_ready",
                                    "reqId": req_id,
                                    "ok": false,
                                    "id": id,
                                    "cached": false,
                                    "error": err,
                                    "message": err,
                                })));
                            }
                        }
                    }
                    Err(err) => {
                        emit(LauncherEffect::Push(json!({
                            "type": "ak_charart_ready",
                            "reqId": req_id,
                            "ok": false,
                            "id": id,
                            "cached": false,
                            "error": err,
                            "message": err,
                        })));
                    }
                }
            });
        }
        "ak_extract_homebg" => {
            let id = msg
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let force = msg.get("force").and_then(|v| v.as_bool()).unwrap_or(false);
            thread::spawn(move || {
                if !is_safe_asset_id(&id) {
                    emit(LauncherEffect::Push(json!({
                        "type": "ak_homebg_ready",
                        "reqId": req_id,
                        "ok": false,
                        "id": id,
                        "cached": false,
                        "error": "非法的官方场景 ID",
                        "message": "非法的官方场景 ID",
                    })));
                    return;
                }
                let cache_dir = asset_cache_dir();
                let _cache_guard = ctx.asset_cache_rw.read().ok();
                let canonical_key = format!("homebg:{}", compute_safe_id(&id));
                let key_lock = ctx.lock_for_asset_key(&canonical_key);
                let _key_guard = key_lock.lock().ok();
                let _proc_lock = acquire_asset_key_file_lock(&cache_dir, &canonical_key).ok();
                if !force {
                    let bundled_dir = bundled_cache_dir(&ctx.repo_root);
                    let hit = try_cached_homebg(&cache_dir, &id, false)
                        .map(|t| (t, false))
                        .or_else(|| try_cached_homebg(&bundled_dir, &id, true).map(|t| (t, true)));
                    if let Some(((safe_id, url, manifest), from_bundled)) = hit {
                        emit(LauncherEffect::Push(json!({
                            "type": "ak_homebg_ready",
                            "reqId": req_id,
                            "ok": true,
                            "id": id,
                            "safe_id": safe_id,
                            "cached": true,
                            "bundled": from_bundled,
                            "url": url,
                            "manifest": manifest,
                        })));
                        return;
                    }
                }
                let settings = load_settings_map(&ctx);
                let (exe_path, exe_exists) = discover_exe_path(&ctx.repo_root, &settings);
                if !exe_exists || exe_path.trim().is_empty() {
                    emit(LauncherEffect::Push(json!({
                        "type": "ak_homebg_ready",
                        "reqId": req_id,
                        "ok": false,
                        "id": id,
                        "cached": false,
                        "error": "尚未配置有效的 Arknights.exe 路径",
                        "message": "尚未配置有效的 Arknights.exe 路径",
                    })));
                    return;
                }
                let mut extra = vec!["--id".to_string(), id.clone()];
                if force {
                    extra.push("--force".to_string());
                }
                match run_asset_extractor(
                    &ctx,
                    "extract-homebg",
                    &exe_path,
                    &cache_dir,
                    &extra,
                ) {
                    Ok(val) => {
                        let rel_file = val
                            .get("rel_file")
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        match rel_to_cache_url(rel_file, false) {
                            Ok(url) => {
                                let cached = val
                                    .get("cached")
                                    .and_then(|v| v.as_bool())
                                    .unwrap_or(false);
                                let safe_id = val
                                    .get("safe_id")
                                    .and_then(|v| v.as_str())
                                    .map(|s| s.to_string())
                                    .unwrap_or_else(|| compute_safe_id(&id));
                                let manifest = val.get("manifest").cloned().unwrap_or(Value::Null);
                                emit(LauncherEffect::Push(json!({
                                    "type": "ak_homebg_ready",
                                    "reqId": req_id,
                                    "ok": true,
                                    "id": id,
                                    "safe_id": safe_id,
                                    "cached": cached,
                                    "url": url,
                                    "manifest": manifest,
                                })));
                            }
                            Err(err) => {
                                emit(LauncherEffect::Push(json!({
                                    "type": "ak_homebg_ready",
                                    "reqId": req_id,
                                    "ok": false,
                                    "id": id,
                                    "cached": false,
                                    "error": err,
                                    "message": err,
                                })));
                            }
                        }
                    }
                    Err(err) => {
                        emit(LauncherEffect::Push(json!({
                            "type": "ak_homebg_ready",
                            "reqId": req_id,
                            "ok": false,
                            "id": id,
                            "cached": false,
                            "error": err,
                            "message": err,
                        })));
                    }
                }
            });
        }
        "ak_extract_voice" => {
            let char_id = msg
                .get("char_id")
                .or_else(|| msg.get("id"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let lang = msg
                .get("lang")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "cn".to_string());
            let force = msg.get("force").and_then(|v| v.as_bool()).unwrap_or(false);
            thread::spawn(move || {
                if !is_safe_asset_id(&char_id) || !is_safe_voice_lang(&lang) {
                    emit(LauncherEffect::Push(json!({
                        "type": "ak_voice_ready",
                        "reqId": req_id,
                        "ok": false,
                        "char_id": char_id,
                        "lang": lang,
                        "requested_lang": lang,
                        "cached": false,
                        "error": "非法的干员语音参数",
                        "message": "非法的干员语音参数",
                    })));
                    return;
                }
                let cache_dir = asset_cache_dir();
                let _cache_guard = ctx.asset_cache_rw.read().ok();
                let canonical_key = format!("voice:{}:{lang}", compute_safe_id(&char_id));
                let key_lock = ctx.lock_for_asset_key(&canonical_key);
                let _key_guard = key_lock.lock().ok();
                let _proc_lock = acquire_asset_key_file_lock(&cache_dir, &canonical_key).ok();
                if !force {
                    if let Some((resolved_lang, base_url, manifest)) =
                        try_cached_voice(&cache_dir, &char_id, &lang)
                    {
                        emit(LauncherEffect::Push(json!({
                            "type": "ak_voice_ready",
                            "reqId": req_id,
                            "ok": true,
                            "char_id": char_id,
                            "lang": resolved_lang,
                            "requested_lang": lang,
                            "cached": true,
                            "base_url": base_url,
                            "manifest": manifest,
                        })));
                        return;
                    }
                }
                let settings = load_settings_map(&ctx);
                let (exe_path, exe_exists) = discover_exe_path(&ctx.repo_root, &settings);
                if !exe_exists || exe_path.trim().is_empty() {
                    emit(LauncherEffect::Push(json!({
                        "type": "ak_voice_ready",
                        "reqId": req_id,
                        "ok": false,
                        "char_id": char_id,
                        "lang": lang,
                        "requested_lang": lang,
                        "cached": false,
                        "error": "尚未配置有效的 Arknights.exe 路径",
                        "message": "尚未配置有效的 Arknights.exe 路径",
                    })));
                    return;
                }
                let mut extra = vec![
                    "--char-id".to_string(),
                    char_id.clone(),
                    "--lang".to_string(),
                    lang.clone(),
                ];
                if force {
                    extra.push("--force".to_string());
                }
                match run_asset_extractor(
                    &ctx,
                    "extract-voice",
                    &exe_path,
                    &cache_dir,
                    &extra,
                ) {
                    Ok(val) => {
                        let rel_base = val
                            .get("rel_base")
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        let manifest = val.get("manifest").cloned().unwrap_or(Value::Null);
                        let has_clips = manifest
                            .get("clips")
                            .and_then(|v| v.as_array())
                            .map(|a| !a.is_empty())
                            .unwrap_or(false);
                        if !has_clips {
                            let err = "未提取到可用干员语音片段".to_string();
                            emit(LauncherEffect::Push(json!({
                                "type": "ak_voice_ready",
                                "reqId": req_id,
                                "ok": false,
                                "char_id": char_id,
                                "lang": lang,
                                "requested_lang": lang,
                                "cached": false,
                                "error": err,
                                "message": err,
                            })));
                            return;
                        }
                        match rel_to_cache_url(rel_base, true) {
                            Ok(base_url) => {
                                let cached = val
                                    .get("cached")
                                    .and_then(|v| v.as_bool())
                                    .unwrap_or(false);
                                let resolved_lang = val
                                    .get("lang")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or(&lang)
                                    .to_string();
                                let requested_lang = val
                                    .get("requested_lang")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or(&lang)
                                    .to_string();
                                emit(LauncherEffect::Push(json!({
                                    "type": "ak_voice_ready",
                                    "reqId": req_id,
                                    "ok": true,
                                    "char_id": char_id,
                                    "lang": resolved_lang,
                                    "requested_lang": requested_lang,
                                    "cached": cached,
                                    "base_url": base_url,
                                    "manifest": manifest,
                                })));
                            }
                            Err(err) => {
                                emit(LauncherEffect::Push(json!({
                                    "type": "ak_voice_ready",
                                    "reqId": req_id,
                                    "ok": false,
                                    "char_id": char_id,
                                    "lang": lang,
                                    "requested_lang": lang,
                                    "cached": false,
                                    "error": err,
                                    "message": err,
                                })));
                            }
                        }
                    }
                    Err(err) => {
                        emit(LauncherEffect::Push(json!({
                            "type": "ak_voice_ready",
                            "reqId": req_id,
                            "ok": false,
                            "char_id": char_id,
                            "lang": lang,
                            "requested_lang": lang,
                            "cached": false,
                            "error": err,
                            "message": err,
                        })));
                    }
                }
            });
        }
        "ak_clear_cache" => {
            thread::spawn(move || {
                let cache_dir = asset_cache_dir();
                let _write_guard = ctx.asset_cache_rw.write().ok();
                match clear_asset_cache_dir(&cache_dir) {
                    Ok((freed_bytes, remaining_bytes)) => {
                        emit(LauncherEffect::Push(json!({
                            "type": "ak_cache_cleared",
                            "reqId": req_id,
                            "ok": true,
                            "freed_bytes": freed_bytes,
                            "remaining_bytes": remaining_bytes,
                        })));
                        emit(LauncherEffect::RefreshState);
                    }
                    Err(err) => {
                        emit(LauncherEffect::Push(json!({
                            "type": "ak_cache_cleared",
                            "reqId": req_id,
                            "ok": false,
                            "freed_bytes": 0,
                            "error": err,
                            "message": err,
                        })));
                    }
                }
            });
        }
        "check_version_status" | "ak_check_version_status" => {
            if ctx.version_check_running.swap(true, Ordering::SeqCst) {
                emit(LauncherEffect::Push(json!({
                    "type": "version_status_result",
                    "reqId": req_id,
                    "req_id": req_id,
                    "ok": false,
                    "busy": true,
                    "data": Value::Null,
                    "error": "正在检查版本状态，请稍候",
                    "message": "正在检查版本状态，请稍候",
                })));
                return;
            }
            let flag_guard = AtomicFlagGuard {
                flag: Arc::clone(&ctx.version_check_running),
            };
            let emit = Arc::new(emit);
            thread::spawn(move || {
                let _flag_guard = flag_guard;
                let script = ctx.repo_root.join("scripts").join("sync-gamedata.py");
                if !script.is_file() {
                    let err = "未找到 scripts/sync-gamedata.py 脚本".to_string();
                    emit(LauncherEffect::Push(json!({
                        "type": "version_status_result",
                        "reqId": req_id,
                        "req_id": req_id,
                        "ok": false,
                        "data": Value::Null,
                        "error": err,
                        "message": err,
                    })));
                    return;
                }
                let py_exe = match resolve_python_exe(&ctx.repo_root, true) {
                    Ok(p) => p,
                    Err(err) => {
                        emit(LauncherEffect::Push(json!({
                            "type": "version_status_result",
                            "reqId": req_id,
                            "req_id": req_id,
                            "ok": false,
                            "data": Value::Null,
                            "error": err,
                            "message": err,
                        })));
                        return;
                    }
                };
                let mut cmd = Command::new(&py_exe);
                cmd.current_dir(&ctx.repo_root)
                    .env("PYTHONIOENCODING", "utf-8")
                    .env("PYTHONUTF8", "1")
                    .arg("-u")
                    .arg(&script)
                    .args(["--check", "--check-live", "--json"]);

                match run_json_subprocess(
                    &ctx,
                    cmd,
                    Some(("check_version_status", &emit)),
                    MAX_JSON_STDOUT_BYTES,
                ) {
                    Ok(out) => match parse_json_stdout(&out.stdout) {
                        Ok(parsed) => {
                            let ok = parsed
                                .get("ok")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(out.exit_code == 0);
                            let err_opt = if ok {
                                None
                            } else {
                                extract_json_error(&parsed)
                                    .or_else(|| out.stderr_tail.last().cloned())
                                    .or_else(|| {
                                        if out.exit_code != 0 {
                                            Some(format!("版本检查返回退出码 {}", out.exit_code))
                                        } else {
                                            None
                                        }
                                    })
                            };
                            if let Ok(mut cache) = ctx.cached_version_status.lock() {
                                *cache = Some(parsed.clone());
                            }
                            emit(LauncherEffect::Push(json!({
                                "type": "version_status_result",
                                "reqId": req_id,
                                "req_id": req_id,
                                "ok": ok,
                                "exit_code": out.exit_code,
                                "data": parsed,
                                "error": err_opt,
                            })));
                        }
                        Err(parse_err) => {
                            let err_msg = out
                                .stderr_tail
                                .last()
                                .cloned()
                                .unwrap_or_else(|| {
                                    if out.exit_code != 0 {
                                        format!("版本检查失败 (exit {}): {parse_err}", out.exit_code)
                                    } else {
                                        parse_err
                                    }
                                });
                            emit(LauncherEffect::Push(json!({
                                "type": "version_status_result",
                                "reqId": req_id,
                                "req_id": req_id,
                                "ok": false,
                                "exit_code": out.exit_code,
                                "data": Value::Null,
                                "error": err_msg,
                                "message": err_msg,
                            })));
                        }
                    },
                    Err(err_msg) => {
                        emit(LauncherEffect::Push(json!({
                            "type": "version_status_result",
                            "reqId": req_id,
                            "req_id": req_id,
                            "ok": false,
                            "data": Value::Null,
                            "error": err_msg,
                            "message": err_msg,
                        })));
                    }
                }
            });
        }
        "sync_gamedata" | "ak_sync_gamedata" => {
            let task_id = match try_acquire_task(&ctx, "sync_gamedata") {
                Ok(id) => id,
                Err(busy) => {
                    emit(LauncherEffect::Push(json!({
                        "type": "sync_gamedata_result",
                        "reqId": req_id,
                        "req_id": req_id,
                        "ok": false,
                        "busy": true,
                        "data": Value::Null,
                        "error": busy,
                        "message": busy,
                    })));
                    return;
                }
            };
            let emit = Arc::new(emit);
            thread::spawn(move || {
                let mut task_guard = TaskLockGuard::new(ctx.clone(), task_id);
                emit(LauncherEffect::Push(json!({
                    "type": "task_progress",
                    "task": "sync_gamedata",
                    "percent": 15,
                    "label": "正在同步最新游戏数据表...",
                })));

                let script = ctx.repo_root.join("scripts").join("sync-gamedata.py");
                if !script.is_file() {
                    let err = "未找到 scripts/sync-gamedata.py 脚本".to_string();
                    emit(LauncherEffect::Push(json!({
                        "type": "task_log",
                        "task": "sync_gamedata",
                        "line": err,
                        "level": "error",
                    })));
                    task_guard.release_now();
                    emit(LauncherEffect::RefreshState);
                    emit(LauncherEffect::Push(json!({
                        "type": "sync_gamedata_result",
                        "reqId": req_id,
                        "req_id": req_id,
                        "ok": false,
                        "data": Value::Null,
                        "error": err,
                        "message": err,
                    })));
                    return;
                }

                let py_exe = match resolve_python_exe(&ctx.repo_root, true) {
                    Ok(p) => p,
                    Err(err) => {
                        emit(LauncherEffect::Push(json!({
                            "type": "task_log",
                            "task": "sync_gamedata",
                            "line": err,
                            "level": "error",
                        })));
                        task_guard.release_now();
                        emit(LauncherEffect::RefreshState);
                        emit(LauncherEffect::Push(json!({
                            "type": "sync_gamedata_result",
                            "reqId": req_id,
                            "req_id": req_id,
                            "ok": false,
                            "data": Value::Null,
                            "error": err,
                            "message": err,
                        })));
                        return;
                    }
                };

                let mut cmd = Command::new(&py_exe);
                cmd.current_dir(&ctx.repo_root)
                    .env("PYTHONIOENCODING", "utf-8")
                    .env("PYTHONUTF8", "1")
                    .arg("-u")
                    .arg(&script)
                    .args(["--from-github", "--update-version", "--analyze", "--json"]);

                match run_json_subprocess(
                    &ctx,
                    cmd,
                    Some(("sync_gamedata", &emit)),
                    MAX_JSON_STDOUT_BYTES,
                ) {
                    Ok(out) => match parse_json_stdout(&out.stdout) {
                        Ok(parsed) => {
                            let ok = parsed
                                .get("ok")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(out.exit_code == 0)
                                && out.exit_code == 0;
                            let err_opt = if ok {
                                None
                            } else {
                                extract_json_error(&parsed)
                                    .or_else(|| out.stderr_tail.last().cloned())
                                    .or_else(|| Some(format!("数据表同步失败 (exit {})", out.exit_code)))
                            };
                            if ok {
                                if let Ok(mut cache) = ctx.cached_version_status.lock() {
                                    *cache = None;
                                }
                            }
                            task_guard.release_now();
                            emit(LauncherEffect::RefreshState);
                            emit(LauncherEffect::Push(json!({
                                "type": "sync_gamedata_result",
                                "reqId": req_id,
                                "req_id": req_id,
                                "ok": ok,
                                "exit_code": out.exit_code,
                                "data": parsed,
                                "error": err_opt,
                            })));
                        }
                        Err(parse_err) => {
                            let err_msg = out
                                .stderr_tail
                                .last()
                                .cloned()
                                .unwrap_or_else(|| {
                                    if out.exit_code != 0 {
                                        format!("数据表同步失败 (exit {}): {parse_err}", out.exit_code)
                                    } else {
                                        parse_err
                                    }
                                });
                            task_guard.release_now();
                            emit(LauncherEffect::RefreshState);
                            emit(LauncherEffect::Push(json!({
                                "type": "sync_gamedata_result",
                                "reqId": req_id,
                                "req_id": req_id,
                                "ok": false,
                                "exit_code": out.exit_code,
                                "data": Value::Null,
                                "error": err_msg,
                                "message": err_msg,
                            })));
                        }
                    },
                    Err(err_msg) => {
                        emit(LauncherEffect::Push(json!({
                            "type": "task_log",
                            "task": "sync_gamedata",
                            "line": err_msg,
                            "level": "error",
                        })));
                        task_guard.release_now();
                        emit(LauncherEffect::RefreshState);
                        emit(LauncherEffect::Push(json!({
                            "type": "sync_gamedata_result",
                            "reqId": req_id,
                            "req_id": req_id,
                            "ok": false,
                            "data": Value::Null,
                            "error": err_msg,
                            "message": err_msg,
                        })));
                    }
                }
            });
        }
        "verify_client_symbols" | "ak_verify_client_symbols" => {
            if ctx.verify_symbols_running.swap(true, Ordering::SeqCst) {
                emit(LauncherEffect::Push(json!({
                    "type": "verify_symbols_result",
                    "reqId": req_id,
                    "req_id": req_id,
                    "ok": false,
                    "busy": true,
                    "data": Value::Null,
                    "error": "正在校验客户端符号，请稍候",
                    "message": "正在校验客户端符号，请稍候",
                })));
                return;
            }
            let explicit_exe = msg
                .get("exe_path")
                .or_else(|| msg.get("path"))
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let flag_guard = AtomicFlagGuard {
                flag: Arc::clone(&ctx.verify_symbols_running),
            };
            let emit = Arc::new(emit);
            thread::spawn(move || {
                let _flag_guard = flag_guard;
                let missing_exe_err = "请先在控制台选择本机 Arknights.exe 路径".to_string();
                let validated_exe: PathBuf = if let Some(raw) = explicit_exe {
                    match validate_arknights_exe_path(&raw) {
                        Ok(p) => p,
                        Err(err) => {
                            emit(LauncherEffect::Push(json!({
                                "type": "verify_symbols_result",
                                "reqId": req_id,
                                "req_id": req_id,
                                "ok": false,
                                "data": Value::Null,
                                "error": err,
                                "message": err,
                            })));
                            return;
                        }
                    }
                } else {
                    let settings = load_settings_map(&ctx);
                    let (exe_path, exe_exists) = discover_exe_path(&ctx.repo_root, &settings);
                    if !exe_exists || exe_path.trim().is_empty() {
                        emit(LauncherEffect::Push(json!({
                            "type": "verify_symbols_result",
                            "reqId": req_id,
                            "req_id": req_id,
                            "ok": false,
                            "data": Value::Null,
                            "error": missing_exe_err,
                            "message": missing_exe_err,
                        })));
                        return;
                    }
                    match validate_arknights_exe_path(&exe_path) {
                        Ok(p) => p,
                        Err(_) => {
                            emit(LauncherEffect::Push(json!({
                                "type": "verify_symbols_result",
                                "reqId": req_id,
                                "req_id": req_id,
                                "ok": false,
                                "data": Value::Null,
                                "error": missing_exe_err,
                                "message": missing_exe_err,
                            })));
                            return;
                        }
                    }
                };

                let script = ctx
                    .repo_root
                    .join("scripts")
                    .join("verify-client-symbols.py");
                if !script.is_file() {
                    let err = "未找到 scripts/verify-client-symbols.py 脚本".to_string();
                    emit(LauncherEffect::Push(json!({
                        "type": "verify_symbols_result",
                        "reqId": req_id,
                        "req_id": req_id,
                        "ok": false,
                        "data": Value::Null,
                        "error": err,
                        "message": err,
                    })));
                    return;
                }

                let py_exe = match resolve_python_exe(&ctx.repo_root, false) {
                    Ok(p) => p,
                    Err(err) => {
                        emit(LauncherEffect::Push(json!({
                            "type": "verify_symbols_result",
                            "reqId": req_id,
                            "req_id": req_id,
                            "ok": false,
                            "data": Value::Null,
                            "error": err,
                            "message": err,
                        })));
                        return;
                    }
                };

                let mut cmd = Command::new(&py_exe);
                cmd.current_dir(&ctx.repo_root)
                    .env("PYTHONIOENCODING", "utf-8")
                    .env("PYTHONUTF8", "1")
                    .arg("-u")
                    .arg(&script)
                    .arg("--exe")
                    .arg(&validated_exe)
                    .arg("--json");

                match run_json_subprocess(
                    &ctx,
                    cmd,
                    Some(("verify_client_symbols", &emit)),
                    MAX_JSON_STDOUT_BYTES,
                ) {
                    Ok(out) => {
                        if out.exit_code == 0 || out.exit_code == 1 {
                            match parse_json_stdout(&out.stdout) {
                                Ok(parsed) => {
                                    let ok = parsed
                                        .get("ok")
                                        .and_then(|v| v.as_bool())
                                        .unwrap_or(out.exit_code == 0);
                                    emit(LauncherEffect::Push(json!({
                                        "type": "verify_symbols_result",
                                        "reqId": req_id,
                                        "req_id": req_id,
                                        "ok": ok,
                                        "exit_code": out.exit_code,
                                        "data": parsed,
                                        "error": Value::Null,
                                    })));
                                }
                                Err(parse_err) => {
                                    let err_msg = out
                                        .stderr_tail
                                        .last()
                                        .cloned()
                                        .unwrap_or(parse_err);
                                    emit(LauncherEffect::Push(json!({
                                        "type": "verify_symbols_result",
                                        "reqId": req_id,
                                        "req_id": req_id,
                                        "ok": false,
                                        "exit_code": out.exit_code,
                                        "data": Value::Null,
                                        "error": err_msg,
                                        "message": err_msg,
                                    })));
                                }
                            }
                        } else {
                            let err_msg = out.stderr_tail.last().cloned().unwrap_or_else(|| {
                                format!("符号哨兵执行失败 (exit {})", out.exit_code)
                            });
                            emit(LauncherEffect::Push(json!({
                                "type": "verify_symbols_result",
                                "reqId": req_id,
                                "req_id": req_id,
                                "ok": false,
                                "exit_code": out.exit_code,
                                "data": Value::Null,
                                "error": err_msg,
                                "message": err_msg,
                            })));
                        }
                    }
                    Err(err_msg) => {
                        emit(LauncherEffect::Push(json!({
                            "type": "verify_symbols_result",
                            "reqId": req_id,
                            "req_id": req_id,
                            "ok": false,
                            "data": Value::Null,
                            "error": err_msg,
                            "message": err_msg,
                        })));
                    }
                }
            });
        }
        "list_bgm_tracks" | "ak_list_bgm_tracks" => {
            thread::spawn(move || {
                let custom_tracks = scan_custom_bgm_tracks_in_dir(&custom_bgm_dir());
                let cache_dir = asset_cache_dir();
                let _cache_guard = ctx.asset_cache_rw.read().ok();
                let cached_list = scan_cached_official_bgms(&cache_dir);

                let mut by_bgm_id: HashMap<String, CachedOfficialBgm> = HashMap::new();
                let mut by_safe_id: HashMap<String, CachedOfficialBgm> = HashMap::new();
                for item in &cached_list {
                    by_bgm_id.insert(item.bgm_id.clone(), item.clone());
                    by_safe_id.insert(item.safe_id.clone(), item.clone());
                }

                let mut official_tracks: Vec<Value> = Vec::new();
                let mut seen_bgm_ids: HashSet<String> = HashSet::new();

                let settings = load_settings_map(&ctx);
                let (exe_path, exe_exists) = discover_exe_path(&ctx.repo_root, &settings);
                if exe_exists && !exe_path.trim().is_empty() {
                    let cache_str = cache_dir.to_string_lossy().to_string();
                    let attempts = vec![
                        vec![
                            "list-bgms".to_string(),
                            "--exe".to_string(),
                            exe_path.clone(),
                        ],
                        vec![
                            "list-bgms".to_string(),
                            "--exe".to_string(),
                            exe_path.clone(),
                            "--cache-dir".to_string(),
                            cache_str.clone(),
                        ],
                        vec![
                            "list-bgms".to_string(),
                            "--game-dir".to_string(),
                            exe_path.clone(),
                            "--cache-dir".to_string(),
                            cache_str,
                        ],
                    ];
                    if let Ok(val) = run_bgm_extractor_with_fallbacks(&ctx, &attempts) {
                        let arr_opt = val
                            .get("official_tracks")
                            .or_else(|| val.get("tracks"))
                            .or_else(|| val.get("bgms"))
                            .or_else(|| val.get("items"))
                            .and_then(|v| v.as_array());
                        if let Some(arr) = arr_opt {
                            for entry in arr {
                                let raw_id = entry
                                    .get("bgm_id")
                                    .or_else(|| entry.get("id"))
                                    .and_then(|v| v.as_str())
                                    .map(str::trim)
                                    .unwrap_or("");
                                let clean_id = raw_id.strip_prefix("ak:").unwrap_or(raw_id);
                                if !is_safe_asset_id(clean_id) || !seen_bgm_ids.insert(clean_id.to_string()) {
                                    continue;
                                }
                                let safe_id = compute_safe_id(clean_id);
                                let cached_hit = by_bgm_id
                                    .get(clean_id)
                                    .or_else(|| by_safe_id.get(&safe_id));
                                let name = entry
                                    .get("name")
                                    .or_else(|| entry.get("title"))
                                    .or_else(|| entry.get("label"))
                                    .and_then(|v| v.as_str())
                                    .map(str::trim)
                                    .filter(|s| !s.is_empty())
                                    .or_else(|| cached_hit.map(|c| c.name.as_str()))
                                    .unwrap_or(clean_id);
                                let category = entry
                                    .get("category")
                                    .or_else(|| entry.get("group"))
                                    .and_then(|v| v.as_str())
                                    .map(str::trim)
                                    .filter(|s| !s.is_empty())
                                    .or_else(|| cached_hit.map(|c| c.category.as_str()))
                                    .unwrap_or("");
                                let (is_cached, url_val) = match cached_hit {
                                    Some(c) => (true, json!(c.url)),
                                    None => (false, Value::Null),
                                };
                                official_tracks.push(json!({
                                    "id": format!("ak:{clean_id}"),
                                    "bgm_id": clean_id,
                                    "name": name,
                                    "category": category,
                                    "cached": is_cached,
                                    "url": url_val,
                                }));
                            }
                        }
                    }
                }

                for cached in cached_list {
                    if seen_bgm_ids.insert(cached.bgm_id.clone()) {
                        official_tracks.push(json!({
                            "id": format!("ak:{}", cached.bgm_id),
                            "bgm_id": cached.bgm_id,
                            "name": cached.name,
                            "category": cached.category,
                            "cached": true,
                            "url": cached.url,
                        }));
                    }
                }

                emit(LauncherEffect::Push(json!({
                    "type": "bgm_tracks_result",
                    "reqId": req_id,
                    "req_id": req_id,
                    "ok": true,
                    "custom_tracks": custom_tracks,
                    "official_tracks": official_tracks,
                })));
                emit(LauncherEffect::Push(json!({
                    "type": "bgm_tracks_list",
                    "reqId": req_id,
                    "req_id": req_id,
                    "ok": true,
                    "custom_tracks": custom_tracks,
                    "official_tracks": official_tracks,
                })));
            });
        }
        "pick_bgm_file" | "ak_pick_bgm_file" => {
            thread::spawn(move || {
                let picked = open_native_file_dialog(
                    "选择自定义背景音乐 (MP3/OGG/WAV/FLAC/M4A)",
                    &[
                        (
                            "音频文件 (*.mp3;*.ogg;*.oga;*.wav;*.flac;*.m4a)",
                            "*.mp3;*.ogg;*.oga;*.wav;*.flac;*.m4a",
                        ),
                    ],
                    None,
                );
                match picked {
                    Some(path) => match import_custom_bgm_file_to_dir(&custom_bgm_dir(), &path) {
                        Ok(track) => {
                            emit(LauncherEffect::Push(json!({
                                "type": "bgm_imported",
                                "reqId": req_id,
                                "req_id": req_id,
                                "ok": true,
                                "cancelled": false,
                                "id": track["id"],
                                "filename": track["filename"],
                                "name": track["name"],
                                "url": track["url"],
                                "track": track,
                            })));
                        }
                        Err(err) => {
                            emit(LauncherEffect::Push(json!({
                                "type": "bgm_imported",
                                "reqId": req_id,
                                "req_id": req_id,
                                "ok": false,
                                "cancelled": false,
                                "error": err,
                                "message": err,
                            })));
                        }
                    },
                    None => {
                        emit(LauncherEffect::Push(json!({
                            "type": "bgm_imported",
                            "reqId": req_id,
                            "req_id": req_id,
                            "ok": false,
                            "cancelled": true,
                        })));
                    }
                }
            });
        }
        "delete_custom_bgm" | "ak_delete_custom_bgm" | "delete_bgm_file" | "delete_bgm_track" => {
            let filename = msg
                .get("filename")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    msg.get("id")
                        .or_else(|| msg.get("track"))
                        .and_then(|v| v.as_str())
                        .and_then(|s| s.trim().strip_prefix("custom:"))
                        .map(|s| s.to_string())
                })
                .unwrap_or_default();
            thread::spawn(move || match delete_custom_bgm_file_in_dir(&custom_bgm_dir(), &filename) {
                Ok(()) => {
                    emit(LauncherEffect::Push(json!({
                        "type": "bgm_deleted",
                        "reqId": req_id,
                        "req_id": req_id,
                        "ok": true,
                        "filename": filename,
                    })));
                }
                Err(err) => {
                    emit(LauncherEffect::Push(json!({
                        "type": "bgm_deleted",
                        "reqId": req_id,
                        "req_id": req_id,
                        "ok": false,
                        "filename": filename,
                        "error": err,
                        "message": err,
                    })));
                }
            });
        }
        "extract_ak_bgm" | "ak_extract_ak_bgm" => {
            let raw_id = msg
                .get("bgm_id")
                .or_else(|| msg.get("id"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let bgm_id = raw_id.strip_prefix("ak:").unwrap_or(raw_id).trim().to_string();
            let force = msg.get("force").and_then(|v| v.as_bool()).unwrap_or(false);
            thread::spawn(move || {
                if !is_safe_asset_id(&bgm_id) {
                    let err = "非法的官方 BGM ID".to_string();
                    emit(LauncherEffect::Push(json!({
                        "type": "ak_bgm_extracted",
                        "reqId": req_id,
                        "req_id": req_id,
                        "ok": false,
                        "bgm_id": bgm_id,
                        "name": "",
                        "url": Value::Null,
                        "error": err,
                        "message": err,
                    })));
                    return;
                }

                let cache_dir = asset_cache_dir();
                let _cache_guard = ctx.asset_cache_rw.read().ok();
                let canonical_key = format!("bgm:{}", compute_safe_id(&bgm_id));
                let key_lock = ctx.lock_for_asset_key(&canonical_key);
                let _key_guard = key_lock.lock().ok();
                let _proc_lock = acquire_asset_key_file_lock(&cache_dir, &canonical_key).ok();

                if !force {
                    if let Some(hit) = try_cached_bgm(&cache_dir, &bgm_id) {
                        emit(LauncherEffect::Push(json!({
                            "type": "ak_bgm_extracted",
                            "reqId": req_id,
                            "req_id": req_id,
                            "ok": true,
                            "id": format!("ak:{bgm_id}"),
                            "bgm_id": bgm_id,
                            "safe_id": hit.safe_id,
                            "cached": true,
                            "name": hit.name,
                            "url": hit.url,
                            "error": Value::Null,
                        })));
                        return;
                    }
                }

                let settings = load_settings_map(&ctx);
                let (exe_path, exe_exists) = discover_exe_path(&ctx.repo_root, &settings);
                if !exe_exists || exe_path.trim().is_empty() {
                    let err = "尚未配置有效的 Arknights.exe 路径".to_string();
                    emit(LauncherEffect::Push(json!({
                        "type": "ak_bgm_extracted",
                        "reqId": req_id,
                        "req_id": req_id,
                        "ok": false,
                        "bgm_id": bgm_id,
                        "name": "",
                        "url": Value::Null,
                        "error": err,
                        "message": err,
                    })));
                    return;
                }

                if let Err(err) = verify_cache_root_safe(&cache_dir) {
                    emit(LauncherEffect::Push(json!({
                        "type": "ak_bgm_extracted",
                        "reqId": req_id,
                        "req_id": req_id,
                        "ok": false,
                        "bgm_id": bgm_id,
                        "name": "",
                        "url": Value::Null,
                        "error": err,
                        "message": err,
                    })));
                    return;
                }
                let _ = fs::create_dir_all(&cache_dir);
                let cache_str = cache_dir.to_string_lossy().to_string();

                let mut primary = vec![
                    "extract-bgm".to_string(),
                    "--exe".to_string(),
                    exe_path.clone(),
                    "--id".to_string(),
                    bgm_id.clone(),
                    "--cache-dir".to_string(),
                    cache_str.clone(),
                ];
                let mut fallback = vec![
                    "extract-bgm".to_string(),
                    "--game-dir".to_string(),
                    exe_path,
                    "--id".to_string(),
                    bgm_id.clone(),
                    "--cache-dir".to_string(),
                    cache_str,
                ];
                if force {
                    primary.push("--force".to_string());
                    fallback.push("--force".to_string());
                }

                match run_bgm_extractor_with_fallbacks(&ctx, &[primary, fallback]) {
                    Ok(val) => {
                        if let Some(hit) = try_cached_bgm(&cache_dir, &bgm_id) {
                            let name = val
                                .get("name")
                                .or_else(|| val.get("title"))
                                .and_then(|v| v.as_str())
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .unwrap_or(&hit.name)
                                .to_string();
                            let cached = val
                                .get("cached")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(false);
                            emit(LauncherEffect::Push(json!({
                                "type": "ak_bgm_extracted",
                                "reqId": req_id,
                                "req_id": req_id,
                                "ok": true,
                                "id": format!("ak:{bgm_id}"),
                                "bgm_id": bgm_id,
                                "safe_id": hit.safe_id,
                                "cached": cached,
                                "name": name,
                                "url": hit.url,
                                "error": Value::Null,
                            })));
                        } else {
                            let err = "提取完成但未生成有效的 BGM manifest 或音频文件".to_string();
                            emit(LauncherEffect::Push(json!({
                                "type": "ak_bgm_extracted",
                                "reqId": req_id,
                                "req_id": req_id,
                                "ok": false,
                                "bgm_id": bgm_id,
                                "name": "",
                                "url": Value::Null,
                                "error": err,
                                "message": err,
                            })));
                        }
                    }
                    Err(err) => {
                        emit(LauncherEffect::Push(json!({
                            "type": "ak_bgm_extracted",
                            "reqId": req_id,
                            "req_id": req_id,
                            "ok": false,
                            "bgm_id": bgm_id,
                            "name": "",
                            "url": Value::Null,
                            "error": err,
                            "message": err,
                        })));
                    }
                }
            });
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_slot_ids_strictly() {
        assert!(is_safe_slot_id("slot_1735000000_ab12cd"));
        assert!(is_safe_slot_id("preset_all_max.v1"));
        assert!(!is_safe_slot_id(""));
        assert!(!is_safe_slot_id(".."));
        assert!(!is_safe_slot_id("../evil"));
        assert!(!is_safe_slot_id("a/b"));
        assert!(!is_safe_slot_id("a\\b"));
        assert!(!is_safe_slot_id("slot with space"));
    }

    #[test]
    fn extracts_operator_char_hints() {
        assert_eq!(extract_char_hint("illust_char_002_amiya_2.png"), "char_002_amiya");
        assert_eq!(extract_char_hint("char_1035_wisdel_e2.webp"), "char_1035_wisdel");
        assert_eq!(extract_char_hint("my_custom_hero.png"), "my_custom_hero");
    }

    #[test]
    fn sanitizes_filename_stems_safely() {
        assert_eq!(sanitize_filename_stem("Amiya Sky 01!"), "Amiya_Sky_01");
        assert_eq!(sanitize_filename_stem("中文立绘"), "");
        assert_eq!(sanitize_filename_stem("  hero-cutout_v2  "), "hero-cutout_v2");
    }

    #[test]
    fn decodes_http_chunked_json() {
        let chunked = b"7\r\n{\"ok\":t\r\n5\r\nrue}\n\r\n0\r\n\r\n";
        let body = decode_chunked_body(chunked).unwrap();
        let val: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(val["ok"], json!(true));
    }

    #[test]
    fn upgrades_legacy_settings_with_ak_asset_defaults() {
        let mut legacy = Map::new();
        legacy.insert("exe_path".into(), json!(r"D:\Games\Arknights.exe"));
        legacy.insert("mode".into(), json!("Both"));
        legacy.insert("theme".into(), json!("sakura_breeze"));
        legacy.insert("popout_enabled".into(), json!(false));

        let upgraded = merge_settings_with_defaults(Some(legacy));
        // Preserves legacy fields while normalizing legacy "Both" mode to "Native"
        assert_eq!(upgraded["exe_path"], json!(r"D:\Games\Arknights.exe"));
        assert_eq!(upgraded["mode"], json!("Native"));
        assert_eq!(upgraded["theme"], json!("sakura_breeze"));
        assert_eq!(upgraded["popout_enabled"], json!(false));
        // Fills all new official Spine & voice defaults
        assert_eq!(upgraded["visual_mode"], json!("ak_spine"));
        assert_eq!(upgraded["ak_dynchar_id"], json!("char_1037_amiya3_sale#13"));
        assert_eq!(upgraded["ak_charart_id"], json!("char_1037_amiya3"));
        assert_eq!(upgraded["ak_charart_variant"], json!(""));
        assert_eq!(upgraded["ak_homebg_id"], json!("bg_laterano_1"));
        assert_eq!(upgraded["glass_tone"], json!("auto"));
        assert_eq!(upgraded["voice_enabled"], json!(true));
        assert_eq!(upgraded["voice_lang"], json!("cn"));
        assert_eq!(upgraded["voice_volume"], json!(0.85));
        assert_eq!(upgraded["spine_anim_speed"], json!(1.0));
        assert_eq!(upgraded["sidebar_default_open"], json!(false));
    }

    #[test]
    fn minimal_ui_settings_and_hero_transform_clamps() {
        // Default sidebar is collapsed, and legacy popout_enabled=true still loads cleanly
        let defaults = default_settings_map();
        assert_eq!(defaults["sidebar_default_open"], json!(false));

        let mut legacy_with_popout = Map::new();
        legacy_with_popout.insert("popout_enabled".into(), json!(true));
        let merged = merge_settings_with_defaults(Some(legacy_with_popout));
        assert_eq!(merged["popout_enabled"], json!(true));
        assert_eq!(merged["sidebar_default_open"], json!(false));

        // Full mouse drag (-500..=500) + wheel zoom (0.40..=2.40) persists without unexpected clamping
        let mut patch_in_range = Map::new();
        patch_in_range.insert(
            "hero_transform".into(),
            json!({ "x": -480.5, "y": 495.25, "scale": 2.40, "flip_x": true }),
        );
        let applied = apply_settings_patch(merged, &patch_in_range);
        assert_eq!(applied["hero_transform"]["x"], json!(-480.5));
        assert_eq!(applied["hero_transform"]["y"], json!(495.25));
        assert_eq!(applied["hero_transform"]["scale"], json!(2.40));
        assert_eq!(applied["hero_transform"]["flip_x"], json!(true));

        let mut patch_min_scale = Map::new();
        patch_min_scale.insert(
            "hero_transform".into(),
            json!({ "x": 500.0, "y": -500.0, "scale": 0.40, "flip_x": false }),
        );
        let applied_min = apply_settings_patch(applied, &patch_min_scale);
        assert_eq!(applied_min["hero_transform"]["x"], json!(500.0));
        assert_eq!(applied_min["hero_transform"]["y"], json!(-500.0));
        assert_eq!(applied_min["hero_transform"]["scale"], json!(0.40));
        assert_eq!(applied_min["hero_transform"]["flip_x"], json!(false));

        // Out-of-bounds values clamp cleanly to [-500..=500] and [0.40..=2.40]
        let mut patch_oob = Map::new();
        patch_oob.insert(
            "hero_transform".into(),
            json!({ "x": -999.0, "y": 1200.0, "scale": 0.05 }),
        );
        let clamped_low = apply_settings_patch(applied_min, &patch_oob);
        assert_eq!(clamped_low["hero_transform"]["x"], json!(-500.0));
        assert_eq!(clamped_low["hero_transform"]["y"], json!(500.0));
        assert_eq!(clamped_low["hero_transform"]["scale"], json!(0.40));

        let mut patch_high = Map::new();
        patch_high.insert("hero_transform".into(), json!({ "scale": 9.99 }));
        let clamped_high = apply_settings_patch(clamped_low, &patch_high);
        assert_eq!(clamped_high["hero_transform"]["scale"], json!(2.40));
        assert_eq!(clamped_high["hero_transform"]["x"], json!(-500.0));
    }

    #[test]
    fn validates_ak_asset_ids_and_cache_cleanup() {
        assert!(is_safe_asset_id("char_1037_amiya3_sale#13"));
        assert!(is_safe_asset_id("char_1012_skadi2_2"));
        assert!(is_safe_asset_id("bg_lonetrail_1"));
        assert!(!is_safe_asset_id(""));
        assert!(!is_safe_asset_id(".."));
        assert!(!is_safe_asset_id("../evil"));
        assert!(!is_safe_asset_id("a/b"));
        assert!(!is_safe_asset_id("a\\b"));
        assert!(!is_safe_asset_id("C:test"));
        assert!(is_safe_voice_lang("cn"));
        assert!(is_safe_voice_lang("jp"));
        assert!(!is_safe_voice_lang("../cn"));

        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let tmp_cache = env::temp_dir().join(format!("akcs_cache_test_{ts}"));
        let sub = tmp_cache.join("dynchars").join("char_1037_amiya3_sale#13");
        fs::create_dir_all(&sub).unwrap();
        fs::write(sub.join("char.skel"), vec![1u8; 256]).unwrap();
        assert_eq!(dir_size_bytes(&tmp_cache), 256);

        let (freed, rem) = clear_asset_cache_dir(&tmp_cache).unwrap();
        assert_eq!(freed, 256);
        assert_eq!(rem, 0);
        let _ = fs::remove_dir_all(&tmp_cache);
    }

    #[test]
    fn detects_client_assets_ready_and_parses_extractor_json() {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let fake_game = env::temp_dir().join(format!("akcs_game_test_{ts}"));
        let exe_path = fake_game.join("Arknights.exe");
        fs::create_dir_all(&fake_game).unwrap();
        fs::write(&exe_path, b"MZ").unwrap();
        assert!(!detect_client_assets_ready(&exe_path.to_string_lossy(), true));

        let dyn_dir = fake_game
            .join("Arknights_Data")
            .join("StreamingAssets")
            .join("AB")
            .join("Windows")
            .join("arts")
            .join("dynchars");
        fs::create_dir_all(&dyn_dir).unwrap();
        assert!(detect_client_assets_ready(&exe_path.to_string_lossy(), true));
        assert!(!detect_client_assets_ready(&exe_path.to_string_lossy(), false));

        let parsed = parse_extractor_json("warn: something\n{\"ok\": true, \"cached\": true}\n").unwrap();
        assert_eq!(parsed["ok"], json!(true));
        assert_eq!(parsed["cached"], json!(true));

        let _ = fs::remove_dir_all(&fake_game);
    }

    #[test]
    fn fast_path_cache_hits_match_safe_id_and_manifest_v1() {
        assert_eq!(
            compute_safe_id("char_1037_amiya3_sale#13"),
            "char_1037_amiya3_sale__13"
        );
        assert_eq!(
            compute_safe_id("char_002_amiya@winter#1"),
            "char_002_amiya_winter__1"
        );
        assert_eq!(compute_safe_id("char_002_amiya_1+"), "char_002_amiya_1");
        assert_eq!(
            compute_safe_id("char_002_amiya@@+winter#1"),
            "char_002_amiya_winter__1"
        );
        assert_eq!(compute_safe_id("._char_002_amiya_."), "char_002_amiya");
        assert_eq!(compute_safe_id("+++..."), "");

        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let tmp = env::temp_dir().join(format!("akcs_fastcache_test_{ts}"));

        // Dynchar hit
        let dyn_dir = tmp.join("dynchars").join("char_1037_amiya3_sale__13");
        fs::create_dir_all(&dyn_dir).unwrap();
        fs::write(dyn_dir.join("model.skel"), b"SKEL").unwrap();
        fs::write(dyn_dir.join("model.atlas"), b"ATLAS").unwrap();
        fs::write(dyn_dir.join("page_0.png"), b"PNG").unwrap();
        fs::write(
            dyn_dir.join("manifest.json"),
            json!({
                "schema_version": 1,
                "id": "char_1037_amiya3_sale#13",
                "safe_id": "char_1037_amiya3_sale__13",
                "skel_file": "model.skel",
                "atlas_file": "model.atlas",
                "textures": ["page_0.png"],
                "pma": false
            })
            .to_string(),
        )
        .unwrap();
        let (sid, burl, man) = try_cached_dynchar(&tmp, "char_1037_amiya3_sale#13", false).unwrap();
        assert_eq!(sid, "char_1037_amiya3_sale__13");
        assert_eq!(burl, "/cache/dynchars/char_1037_amiya3_sale__13/");
        assert_eq!(man["pma"], json!(false));

        // Bundled hit uses isolated /bundled-cache/ URL
        let (_, bundled_url, _) = try_cached_dynchar(&tmp, "char_1037_amiya3_sale#13", true).unwrap();
        assert_eq!(bundled_url, "/bundled-cache/dynchars/char_1037_amiya3_sale__13/");

        // Missing texture should invalidate fast-path hit
        fs::remove_file(dyn_dir.join("page_0.png")).unwrap();
        assert!(try_cached_dynchar(&tmp, "char_1037_amiya3_sale#13", false).is_none());

        // HomeBG hit
        let bg_dir = tmp.join("homebgs").join("bg_lonetrail_1");
        fs::create_dir_all(&bg_dir).unwrap();
        fs::write(bg_dir.join("bg.webp"), b"WEBP").unwrap();
        fs::write(
            bg_dir.join("manifest.json"),
            json!({
                "schema_version": 1,
                "id": "bg_lonetrail_1",
                "safe_id": "bg_lonetrail_1",
                "file": "bg.webp",
                "suggested_glass": "light"
            })
            .to_string(),
        )
        .unwrap();
        let (_, bg_url, bg_man) = try_cached_homebg(&tmp, "bg_lonetrail_1", false).unwrap();
        assert_eq!(bg_url, "/cache/homebgs/bg_lonetrail_1/bg.webp");
        assert_eq!(bg_man["suggested_glass"], json!("light"));

        // Charart hit
        let art_dir = tmp.join("chararts").join("char_1037_amiya3");
        fs::create_dir_all(&art_dir).unwrap();
        fs::write(art_dir.join("e2.png"), b"PNG").unwrap();
        fs::write(
            art_dir.join("manifest.json"),
            json!({
                "schema_version": 1,
                "id": "char_1037_amiya3",
                "variants": [{ "key": "e2", "label": "精二", "file": "e2.png" }]
            })
            .to_string(),
        )
        .unwrap();
        let (_, art_url, _) = try_cached_charart(&tmp, "char_1037_amiya3").unwrap();
        assert_eq!(art_url, "/cache/chararts/char_1037_amiya3/");

        // Voice hit
        let voice_dir = tmp.join("voices").join("char_1037_amiya3_cn");
        fs::create_dir_all(&voice_dir).unwrap();
        fs::write(voice_dir.join("CN_001.wav"), b"RIFF").unwrap();
        fs::write(
            voice_dir.join("manifest.json"),
            json!({
                "schema_version": 1,
                "char_id": "char_1037_amiya3",
                "lang": "cn",
                "clips": [{ "key": "CN_001", "file": "CN_001.wav" }]
            })
            .to_string(),
        )
        .unwrap();
        let (vlang, vurl, _) = try_cached_voice(&tmp, "char_1037_amiya3", "cn").unwrap();
        assert_eq!(vlang, "cn");
        assert_eq!(vurl, "/cache/voices/char_1037_amiya3_cn/");

        // T2-P2-4: Empty clips array must be rejected
        fs::write(
            voice_dir.join("manifest.json"),
            json!({
                "schema_version": 1,
                "char_id": "char_1037_amiya3",
                "lang": "cn",
                "clips": []
            })
            .to_string(),
        )
        .unwrap();
        assert!(try_cached_voice(&tmp, "char_1037_amiya3", "cn").is_none());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn enforces_loopback_and_trusted_ipc_origins() {
        assert_eq!(
            normalize_loopback_origin("http://127.0.0.1:18445/"),
            Some("http://127.0.0.1:18445".to_string())
        );
        assert_eq!(
            normalize_loopback_origin("HTTP://LOCALHOST:18445"),
            Some("http://localhost:18445".to_string())
        );
        assert_eq!(normalize_loopback_origin("https://127.0.0.1:18445"), None);
        assert_eq!(normalize_loopback_origin("http://evil.example:18445"), None);
        assert_eq!(normalize_loopback_origin("http://127.0.0.1:18445@evil.com"), None);
        assert_eq!(normalize_loopback_origin("http://127.0.0.1:18445/path"), None);
        assert_eq!(normalize_loopback_origin("http://127.0.0.1:0"), None);
        assert_eq!(normalize_loopback_origin("file:///C:/Windows/win.ini"), None);

        assert!(is_trusted_launcher_uri("http://aklauncher.localhost/index.html"));
        assert!(is_trusted_launcher_uri("http://aklauncher.localhost/"));
        assert!(!is_trusted_launcher_uri("http://aklauncher.localhost.evil.com/index.html"));
        assert!(!is_trusted_launcher_uri("http://127.0.0.1:18445/?view=console"));
        assert!(!is_trusted_launcher_uri("https://aklauncher.localhost/index.html"));
        assert!(!is_trusted_launcher_uri("http://user@aklauncher.localhost/index.html"));

        assert!(is_trusted_companion_uri(
            "http://127.0.0.1:18445/?view=hud",
            "http://127.0.0.1:18445"
        ));
        assert!(!is_trusted_companion_uri(
            "http://127.0.0.1:18446/?view=hud",
            "http://127.0.0.1:18445"
        ));
        assert!(!is_trusted_companion_uri(
            "http://evil.com:18445/?view=hud",
            "http://127.0.0.1:18445"
        ));
        assert!(is_allowed_companion_external_url("http://127.0.0.1:8444/", 8443, 8444));
        assert!(!is_allowed_companion_external_url("https://example.com/", 8443, 8444));
        assert!(!is_allowed_companion_external_url("http://127.0.0.1:9999/", 8443, 8444));
    }

    #[test]
    fn validates_canonical_arknights_exe_and_rejects_other_binaries() {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = env::temp_dir().join(format!("akcs_exe_val_{ts}"));
        fs::create_dir_all(&dir).unwrap();
        let good = dir.join("Arknights.exe");
        let evil = dir.join("cmd.exe");
        fs::write(&good, b"MZ").unwrap();
        fs::write(&evil, b"MZ").unwrap();

        assert!(validate_arknights_exe_path(&good.to_string_lossy()).is_ok());
        assert!(validate_arknights_exe_path(&evil.to_string_lossy()).is_err());
        assert!(validate_arknights_exe_path(r"\\attacker\share\Arknights.exe").is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_malformed_and_overflowing_http_chunks() {
        // Overflowing chunk size must return None without panicking
        assert!(decode_chunked_body(b"ffffffffffffffff\r\nabc\r\n0\r\n\r\n").is_none());
        // Missing terminating zero chunk
        assert!(decode_chunked_body(b"4\r\ntest\r\n").is_none());
        // Missing CRLF after chunk payload
        assert!(decode_chunked_body(b"4\r\ntest0\r\n\r\n").is_none());
        // Missing final CRLF after 0 chunk
        assert!(decode_chunked_body(b"4\r\ntest\r\n0\r\n").is_none());
        // Valid chunked payload with chunk extension and trailer
        let ok = decode_chunked_body(b"4;ext=1\r\ntest\r\n0\r\n\r\n").unwrap();
        assert_eq!(ok, b"test");
    }

    #[test]
    fn classifies_timeout_as_indeterminate_and_blocks_offline_replay() {
        use std::net::TcpListener;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = thread::spawn(move || {
            if let Ok((mut sock, _)) = listener.accept() {
                let mut buf = [0u8; 512];
                let _ = sock.read(&mut buf);
                // Hold connection open past client read timeout to simulate slow server commit
                thread::sleep(Duration::from_millis(350));
            }
        });

        let res = activate_slot_via_admin_or_classify(port, "slot_1", None, 120);
        // Must return Err (indeterminate), NOT Ok(None) (which would trigger offline fallback!)
        assert!(res.is_err(), "Expected indeterminate Err on read timeout, got {res:?}");
        let _ = handle.join();

        // Closed port -> Ok(None) allowing safe offline fallback
        let unused_listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let closed_port = unused_listener.local_addr().unwrap().port();
        drop(unused_listener);
        let closed_res = activate_slot_via_admin_or_classify(closed_port, "slot_1", None, 120);
        assert_eq!(closed_res, Ok(None));
    }

    #[test]
    fn task_lock_uses_unique_generation_id_and_ignores_stale_release() {
        let ctx = LauncherContext::new(env::temp_dir(), None);
        let gen1 = try_acquire_task(&ctx, "launch").unwrap();
        assert!(try_acquire_task(&ctx, "launch").is_err());
        assert!(release_task(&ctx, gen1));
        assert!(!release_task(&ctx, gen1));

        let gen2 = try_acquire_task(&ctx, "launch").unwrap();
        assert_ne!(gen1, gen2);
        // Stale release with gen1 must NOT release gen2
        assert!(!release_task(&ctx, gen1));
        assert!(try_acquire_task(&ctx, "launch").is_err());
        assert!(release_task(&ctx, gen2));
        ctx.shutdown_children();
    }

    #[test]
    fn native_and_standalone_launch_progress_excludes_legacy_frida_markers() {
        let (pct_native, _, live_native_pre) =
            detect_launch_progress("==> 正在以纯原生模式直接启动 Arknights.exe (Mode=Native)...")
                .unwrap();
        assert_eq!(pct_native, 94);
        assert!(!live_native_pre);

        let (pct_sa, _, live_sa_pre) = detect_launch_progress(
            "==> 正在以官服独立模式启动 Arknights.exe (Mode=Standalone, 无私服重定向)...",
        )
        .unwrap();
        assert_eq!(pct_sa, 94);
        assert!(!live_sa_pre);

        let (_, _, live_native) =
            detect_launch_progress("[AK_LAUNCH_READY] mode=Native pid=4242").unwrap();
        assert!(live_native);

        let (_, _, live_standalone) =
            detect_launch_progress("[AK_LAUNCH_READY] mode=Standalone pid=5151").unwrap();
        assert!(live_standalone);

        // Legacy Frida / OpenBachelorC markers must no longer match launch progress
        assert!(detect_launch_progress("==> 正在启动 OpenBachelorC PC 客户端启动器 (Mode=Both)...").is_none());
        assert!(detect_launch_progress("info: game started").is_none());
        assert!(detect_launch_progress("info: non-interactive mode, keeping Frida attached").is_none());

        assert_eq!(
            parse_runtime_ports_line("[AK_RUNTIME_PORTS] server=18443 admin=18444"),
            Some((18443, 18444))
        );
        assert_eq!(
            parse_runtime_ports_line("[AK_RUNTIME_PORTS] server=8443 admin=0"),
            Some((8443, 0))
        );
    }

    #[test]
    fn migrates_legacy_both_and_frida_settings_to_native() {
        assert_eq!(resolve_launch_mode(Some("Native")), "Native");
        assert_eq!(resolve_launch_mode(Some("Standalone")), "Standalone");
        assert_eq!(resolve_launch_mode(Some("standalone")), "Standalone");
        assert_eq!(resolve_launch_mode(Some("Both")), "Native");
        assert_eq!(resolve_launch_mode(Some("Frida")), "Native");
        assert_eq!(resolve_launch_mode(Some("unknown")), "Native");
        assert_eq!(resolve_launch_mode(None), "Native");

        // Legacy `mode: "Frida"` + `frida_compat: true`
        let mut legacy_frida = Map::new();
        legacy_frida.insert("mode".into(), json!("Frida"));
        legacy_frida.insert("frida_compat".into(), json!(true));
        let migrated_frida = merge_settings_with_defaults(Some(legacy_frida));
        assert_eq!(migrated_frida["mode"], json!("Native"));
        assert!(!migrated_frida.contains_key("frida_compat"));

        // Legacy `launch_mode: "Both"` + `frida_compat: true` (without `mode`)
        let mut legacy_both = Map::new();
        legacy_both.insert("launch_mode".into(), json!("Both"));
        legacy_both.insert("frida_compat".into(), json!(true));
        let migrated_both = merge_settings_with_defaults(Some(legacy_both));
        assert_eq!(migrated_both["mode"], json!("Native"));
        assert_eq!(migrated_both["launch_mode"], json!("Native"));
        assert!(!migrated_both.contains_key("frida_compat"));

        // Legacy `launch_mode: "Standalone"` without `mode` preserves Standalone
        let mut legacy_sa = Map::new();
        legacy_sa.insert("launch_mode".into(), json!("Standalone"));
        legacy_sa.insert("frida_compat".into(), json!(true));
        let migrated_sa = merge_settings_with_defaults(Some(legacy_sa));
        assert_eq!(migrated_sa["mode"], json!("Standalone"));
        assert_eq!(migrated_sa["launch_mode"], json!("Standalone"));
        assert!(!migrated_sa.contains_key("frida_compat"));

        // Patching with legacy Both / frida_compat normalizes cleanly
        let mut bad_patch = Map::new();
        bad_patch.insert("mode".into(), json!("Both"));
        bad_patch.insert("frida_compat".into(), json!(true));
        let patched = apply_settings_patch(migrated_sa, &bad_patch);
        assert_eq!(patched["mode"], json!("Native"));
        assert_eq!(patched["launch_mode"], json!("Native"));
        assert!(!patched.contains_key("frida_compat"));
    }

    #[test]
    fn parses_json_stdout_safely_across_whitespace_noise_and_errors() {
        // Plain compact JSON
        let ok1 = parse_json_stdout(r#"{"ok":true,"stale":false}"#).unwrap();
        assert_eq!(ok1["ok"], json!(true));
        assert_eq!(ok1["stale"], json!(false));

        // Leading/trailing whitespace, UTF-8 BOM, and multi-line pretty JSON
        let ok2 = parse_json_stdout("\u{feff}  \r\n{\n  \"ok\": false,\n  \"summary\": {\n    \"passed\": 10,\n    \"required_missed\": 1\n  }\n}\r\n  \t").unwrap();
        assert_eq!(ok2["ok"], json!(false));
        assert_eq!(ok2["summary"]["required_missed"], json!(1));

        // Leading progress noise before pretty-printed JSON
        let ok3 = parse_json_stdout("warn: fallback mirror\n{\n  \"ok\": true,\n  \"version\": \"2.8.01\"\n}\n").unwrap();
        assert_eq!(ok3["ok"], json!(true));
        assert_eq!(ok3["version"], json!("2.8.01"));

        // Malformed / empty / non-object outputs must fail cleanly
        assert!(parse_json_stdout("").is_err());
        assert!(parse_json_stdout("   \r\n\t  ").is_err());
        assert!(parse_json_stdout("not json at all").is_err());
        assert!(parse_json_stdout(r#"{"ok": true"#).is_err());
        assert!(parse_json_stdout(r#"[1, 2, 3]"#).is_err());
        assert!(parse_json_stdout("true").is_err());
    }

    #[test]
    fn companion_allowlist_rejects_version_sync_and_symbol_commands() {
        for forbidden in [
            "check_version_status",
            "ak_check_version_status",
            "sync_gamedata",
            "ak_sync_gamedata",
            "verify_client_symbols",
            "ak_verify_client_symbols",
            "launch_game",
            "run_action",
            "save_settings",
        ] {
            assert!(
                !is_companion_allowlisted_action(forbidden),
                "{forbidden} must NOT be allowed on CompanionIpc"
            );
        }
        assert!(is_companion_allowlisted_action("toggle_hud"));
        assert!(is_companion_allowlisted_action("resize_hud"));
        assert!(is_companion_allowlisted_action("open_launcher"));
    }

    #[test]
    fn drop_tokens_are_one_use_and_block_arbitrary_paths_and_bad_deletes() {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = env::temp_dir().join(format!("akcs_drop_test_{ts}"));
        let custom_dir = custom_backgrounds_dir(&root);
        fs::create_dir_all(&custom_dir).unwrap();
        let img = root.join("sample.png");
        fs::write(&img, b"\x89PNG\r\n\x1a\nDATA").unwrap();
        let txt = custom_dir.join("notes.txt");
        fs::write(&txt, b"keep me").unwrap();

        let ctx = LauncherContext::new(root.clone(), None);
        // Unverified arbitrary path must be rejected
        assert!(ctx.consume_drop_token(None, &img.to_string_lossy()).is_err());

        // Mint one-use token
        let (tok, canon_paths) = ctx.mint_drop_token(&[img.clone()]).unwrap();
        assert_eq!(canon_paths.len(), 1);
        assert!(ctx
            .consume_drop_token(Some(&tok), &img.to_string_lossy())
            .is_ok());
        // Replay with same token must fail
        assert!(ctx
            .consume_drop_token(Some(&tok), &img.to_string_lossy())
            .is_err());

        // Non-media deletion must be rejected
        assert!(delete_custom_media_file(&root, "notes.txt").is_err());
        assert!(txt.is_file());

        ctx.shutdown_children();
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn clear_cache_rejects_directory_junction_without_touching_target() {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base = env::temp_dir().join(format!("akcs_junc_test_{ts}"));
        let outside = base.join("outside_victim");
        let outside_dyn = outside.join("dynchars");
        let sentinel = outside_dyn.join("important.txt");
        fs::create_dir_all(&outside_dyn).unwrap();
        fs::write(&sentinel, b"DO_NOT_DELETE").unwrap();

        let junction_cache = base.join("asset_cache");
        let status = Command::new("cmd")
            .args([
                "/C",
                "mklink",
                "/J",
                &junction_cache.to_string_lossy(),
                &outside.to_string_lossy(),
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .unwrap();
        assert!(status.success(), "mklink /J failed");

        assert!(is_reparse_point(&junction_cache));
        assert_eq!(dir_size_bytes(&junction_cache), 0);
        assert!(clear_asset_cache_dir(&junction_cache).is_err());
        assert!(sentinel.is_file(), "Junction target file must remain intact");

        let _ = fs::remove_dir(&junction_cache);
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn atomic_settings_save_preserves_order_and_replaces_atomically() {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base = env::temp_dir().join(format!("akcs_cfg_test_{ts}"));
        fs::create_dir_all(&base).unwrap();
        let cfg_path = base.join("launcher_config.json");
        let lock_path = base.join("launcher_config.lock");
        let mu = Mutex::new(());
        let rev = AtomicU64::new(0);

        let mut p1 = Map::new();
        p1.insert("theme".into(), json!("sakura_breeze"));
        let (s1, r1) = save_settings_patch_at_path(&base, &cfg_path, &lock_path, &mu, &rev, &p1).unwrap();
        assert_eq!(r1, 1);
        assert_eq!(s1["theme"], json!("sakura_breeze"));

        let mut p2 = Map::new();
        p2.insert("voice_volume".into(), json!(0.42));
        let (s2, r2) = save_settings_patch_at_path(&base, &cfg_path, &lock_path, &mu, &rev, &p2).unwrap();
        assert_eq!(r2, 2);
        assert_eq!(s2["theme"], json!("sakura_breeze"));
        assert_eq!(s2["voice_volume"], json!(0.42));

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn tray_favorites_carousel_and_bgm_settings_defaults_and_clamps() {
        // Legacy settings get all new defaults automatically
        let mut legacy = Map::new();
        legacy.insert("theme".into(), json!("sky_academy"));
        let merged = merge_settings_with_defaults(Some(legacy));
        assert_eq!(merged["close_to_tray"], json!(true));
        assert_eq!(merged["auto_companion_on_game"], json!(true));
        assert_eq!(merged["auto_open_rail"], json!(false));
        assert_eq!(merged["favorite_operators"], json!([]));
        assert_eq!(merged["random_fav_on_start"], json!(false));
        assert_eq!(merged["carousel_interval_sec"], json!(0));
        assert_eq!(merged["bgm_enabled"], json!(false));
        assert_eq!(merged["bgm_volume"], json!(0.45));
        assert_eq!(merged["bgm_track"], json!("synth_terra"));
        assert_eq!(merged["mute_bgm_in_game"], json!(true));

        // Out-of-range values clamp cleanly and favorite_operators caps at 200 unique items
        let mut fav_input: Vec<Value> = Vec::new();
        fav_input.push(json!("  char_1037_amiya3  "));
        fav_input.push(json!("char_1037_amiya3")); // duplicate
        fav_input.push(json!("")); // empty
        for idx in 0..250 {
            fav_input.push(json!(format!("char_{idx:04}_op")));
        }

        let mut patch = Map::new();
        patch.insert("close_to_tray".into(), json!(false));
        patch.insert("auto_companion_on_game".into(), json!(false));
        patch.insert("auto_open_rail".into(), json!(true));
        patch.insert("favorite_operators".into(), Value::Array(fav_input));
        patch.insert("random_fav_on_start".into(), json!(true));
        patch.insert("carousel_interval_sec".into(), json!(99999));
        patch.insert("bgm_enabled".into(), json!(true));
        patch.insert("bgm_volume".into(), json!(2.5));
        patch.insert("bgm_track".into(), json!("custom:lone_trail.flac"));
        patch.insert("mute_bgm_in_game".into(), json!(false));

        let applied = apply_settings_patch(merged, &patch);
        assert_eq!(applied["close_to_tray"], json!(false));
        assert_eq!(applied["auto_companion_on_game"], json!(false));
        assert_eq!(applied["auto_open_rail"], json!(true));
        assert_eq!(applied["favorite_operators"].as_array().unwrap().len(), 200);
        assert_eq!(applied["favorite_operators"][0], json!("char_1037_amiya3"));
        assert_eq!(applied["random_fav_on_start"], json!(true));
        assert_eq!(applied["carousel_interval_sec"], json!(3600));
        assert_eq!(applied["bgm_enabled"], json!(true));
        assert_eq!(applied["bgm_volume"], json!(1.0));
        assert_eq!(applied["bgm_track"], json!("custom:lone_trail.flac"));
        assert_eq!(applied["mute_bgm_in_game"], json!(false));

        let mut low_patch = Map::new();
        low_patch.insert("carousel_interval_sec".into(), json!(-30));
        low_patch.insert("bgm_volume".into(), json!(-0.5));
        let clamped_low = apply_settings_patch(applied, &low_patch);
        assert_eq!(clamped_low["carousel_interval_sec"], json!(0));
        assert_eq!(clamped_low["bgm_volume"], json!(0.0));
    }

    #[test]
    fn custom_bgm_import_scan_delete_and_cached_bgm_manifest_validation() {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base = env::temp_dir().join(format!("akcs_bgm_test_{ts}"));
        let bgm_dir = base.join("ArknightsCS").join("custom_media").join("bgm");
        let cache_dir = base.join("ArknightsCS").join("asset_cache");
        fs::create_dir_all(&base).unwrap();

        let src_audio = base.join("Lone Trail Theme.mp3");
        fs::write(&src_audio, b"ID3_FAKE_AUDIO_PAYLOAD").unwrap();

        // Drop token minting accepts audio files
        let ctx = LauncherContext::new(base.clone(), None);
        let (tok, canon_paths) = ctx.mint_drop_token(&[src_audio.clone()]).unwrap();
        assert_eq!(canon_paths.len(), 1);
        let consumed = ctx
            .consume_drop_token(Some(&tok), &src_audio.to_string_lossy())
            .unwrap();

        // Import into custom_media/bgm
        let track = import_custom_bgm_file_to_dir(&bgm_dir, &consumed).unwrap();
        assert_eq!(track["filename"], json!("Lone_Trail_Theme.mp3"));
        assert_eq!(track["id"], json!("custom:Lone_Trail_Theme.mp3"));
        assert_eq!(track["name"], json!("Lone_Trail_Theme"));
        assert_eq!(track["url"], json!("/custom-bgm/Lone_Trail_Theme.mp3"));

        let listed = scan_custom_bgm_tracks_in_dir(&bgm_dir);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0]["id"], json!("custom:Lone_Trail_Theme.mp3"));

        // Path traversal delete must fail; valid delete removes file
        assert!(delete_custom_bgm_file_in_dir(&bgm_dir, "../Lone Trail Theme.mp3").is_err());
        delete_custom_bgm_file_in_dir(&bgm_dir, "Lone_Trail_Theme.mp3").unwrap();
        assert!(scan_custom_bgm_tracks_in_dir(&bgm_dir).is_empty());

        // Cached official BGM manifest validation & cache clear
        let bgm_cache_item = cache_dir.join("bgms").join("m_sys_void");
        fs::create_dir_all(&bgm_cache_item).unwrap();
        fs::write(bgm_cache_item.join("m_sys_void.ogg"), b"OggS_BGM_BYTES").unwrap();
        fs::write(
            bgm_cache_item.join("manifest.json"),
            json!({
                "schema_version": 1,
                "kind": "bgm",
                "bgm_id": "m_sys_void",
                "name": "Void Theme",
                "category": "lobby",
                "audio_file": "m_sys_void.ogg"
            })
            .to_string(),
        )
        .unwrap();

        let hit = try_cached_bgm(&cache_dir, "m_sys_void").unwrap();
        assert_eq!(hit.url, "/cache/bgms/m_sys_void/m_sys_void.ogg");
        assert_eq!(hit.name, "Void Theme");
        assert_eq!(scan_cached_official_bgms(&cache_dir).len(), 1);

        let (freed, rem) = clear_asset_cache_dir(&cache_dir).unwrap();
        assert!(freed > 0);
        assert_eq!(rem, 0);

        ctx.shutdown_children();
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn companion_allowlist_blocks_all_bgm_and_quit_privileged_commands() {
        for forbidden in [
            "quit_app",
            "ak_quit_app",
            "win_close",
            "window_close",
            "list_bgm_tracks",
            "ak_list_bgm_tracks",
            "pick_bgm_file",
            "ak_pick_bgm_file",
            "delete_custom_bgm",
            "ak_delete_custom_bgm",
            "delete_bgm_file",
            "delete_bgm_track",
            "import_dropped_bgm",
            "extract_ak_bgm",
            "ak_extract_ak_bgm",
        ] {
            assert!(
                !is_companion_allowlisted_action(forbidden),
                "{forbidden} must NOT be allowed on CompanionIpc"
            );
        }
    }
}
