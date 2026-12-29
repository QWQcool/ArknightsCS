use std::collections::{HashMap, HashSet};
use std::env;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::{json, Map, Value};
use windows_sys::Win32::Foundation::CloseHandle;
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
use windows_sys::Win32::UI::Controls::Dialogs::{
    GetOpenFileNameW, OFN_EXPLORER, OFN_FILEMUSTEXIST, OFN_NOCHANGEDIR, OFN_PATHMUSTEXIST,
    OPENFILENAMEW,
};
use windows_sys::Win32::UI::Shell::ShellExecuteW;
use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

use crate::protocol::{
    asset_cache_dir, bundled_cache_dir, custom_backgrounds_dir, custom_illusts_dirs,
    encode_rel_url_path, encode_uri_component, primary_custom_illusts_dir,
};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const MAX_IMPORT_BYTES: u64 = 200 * 1024 * 1024; // 200 MiB safety limit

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

#[derive(Clone)]
pub struct LauncherContext {
    pub repo_root: PathBuf,
    pub cli_bridge_url: Option<String>,
    pub active_task: Arc<Mutex<Option<String>>>,
    pub settings_lock: Arc<Mutex<()>>,
    pub asset_cache_rw: Arc<RwLock<()>>,
    pub asset_key_locks: Arc<Mutex<HashMap<String, Arc<Mutex<()>>>>>,
}

impl LauncherContext {
    pub fn new(repo_root: PathBuf, cli_bridge_url: Option<String>) -> Self {
        Self {
            repo_root,
            cli_bridge_url,
            active_task: Arc::new(Mutex::new(None)),
            settings_lock: Arc::new(Mutex::new(())),
            asset_cache_rw: Arc::new(RwLock::new(())),
            asset_key_locks: Arc::new(Mutex::new(HashMap::new())),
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

pub fn discover_bridge_url(cli_override: &Option<String>) -> String {
    if let Some(u) = cli_override {
        return u.trim_end_matches('/').to_string();
    }
    let state_path = local_app_data_dir().join("bridge_state.json");
    if let Ok(raw) = fs::read_to_string(&state_path) {
        if let Ok(v) = serde_json::from_str::<Value>(&raw) {
            let pid = v.get("pid").and_then(|x| x.as_u64()).unwrap_or(0) as u32;
            if is_pid_alive(pid) {
                if let Some(url) = v.get("url").and_then(|x| x.as_str()) {
                    if !url.is_empty() {
                        return url.trim_end_matches('/').to_string();
                    }
                }
            }
        }
    }
    "http://127.0.0.1:18445".to_string()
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
    m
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

fn merge_settings_with_defaults(existing: Option<Map<String, Value>>) -> Map<String, Value> {
    let mut merged = default_settings_map();
    if let Some(obj) = existing {
        for (k, v) in obj {
            merged.insert(k, v);
        }
    }
    let sanitized_ht = sanitize_hero_transform(merged.get("hero_transform"), None);
    merged.insert("hero_transform".into(), sanitized_ht);
    merged
}

fn apply_settings_patch(mut base: Map<String, Value>, patch: &Map<String, Value>) -> Map<String, Value> {
    for (k, v) in patch {
        if k == "hero_transform" {
            let sanitized_ht = sanitize_hero_transform(Some(v), base.get("hero_transform"));
            base.insert(k.clone(), sanitized_ht);
        } else {
            base.insert(k.clone(), v.clone());
        }
    }
    let sanitized_ht = sanitize_hero_transform(base.get("hero_transform"), None);
    base.insert("hero_transform".into(), sanitized_ht);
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

pub fn save_settings_patch(
    ctx: &LauncherContext,
    patch: &Map<String, Value>,
) -> Result<Map<String, Value>, String> {
    let _guard = ctx.settings_lock.lock().ok();
    let path = config_file_path();
    let existing = fs::read_to_string(&path)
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
        .to_string();

    let merged = apply_settings_patch(base, patch);

    let serialized = serde_json::to_string_pretty(&Value::Object(merged.clone()))
        .map_err(|e| format!("Failed to serialize settings: {e}"))?;

    let tmp_path = path.with_extension("json.tmp");
    fs::write(&tmp_path, serialized.as_bytes())
        .map_err(|e| format!("Failed to write temp settings: {e}"))?;
    if fs::rename(&tmp_path, &path).is_err() {
        fs::write(&path, serialized.as_bytes())
            .map_err(|e| format!("Failed to save settings: {e}"))?;
        let _ = fs::remove_file(&tmp_path);
    }

    if let Some(new_exe) = merged.get("exe_path").and_then(|v| v.as_str()) {
        let trimmed = new_exe.trim();
        if !trimmed.is_empty() && trimmed != prev_exe {
            let _ = write_saved_exe_file(&ctx.repo_root, trimmed);
        }
    }

    Ok(merged)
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

    if !saved_in_cfg.is_empty() && Path::new(&saved_in_cfg).is_file() {
        return (saved_in_cfg, true);
    }

    for txt in [
        repo_root.join("ak_exe_filepath.txt"),
        repo_root.join("client").join("ak_exe_filepath.txt"),
    ] {
        if let Some(p) = read_trimmed_file(&txt) {
            if Path::new(&p).is_file() {
                return (p, true);
            }
        }
    }

    let common_explicit = [
        r"D:\Arknights bilibili\games\Arknights\Arknights.exe",
        r"C:\Program Files\Hypergryph\Arknights\Arknights.exe",
        r"C:\Program Files\Hypergryph Launcher\games\Arknights\Arknights.exe",
        r"C:\Program Files\Arknights bilibili\games\Arknights\Arknights.exe",
    ];
    for cand in common_explicit {
        if Path::new(cand).is_file() {
            return (cand.to_string(), true);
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
            if Path::new(&cand).is_file() {
                return (cand, true);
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

fn parse_port_from_url(url: &str, default_port: u16) -> u16 {
    let trimmed = url
        .trim()
        .trim_start_matches("http://")
        .trim_start_matches("https://");
    let host_port = trimmed.split('/').next().unwrap_or("");
    if let Some((_, p_str)) = host_port.rsplit_once(':') {
        if let Ok(p) = p_str.parse::<u16>() {
            return p;
        }
    }
    default_port
}

fn probe_tcp_local(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&addr, Duration::from_millis(40)).is_ok()
}

fn media_kind_for_ext(ext_lower: &str) -> Option<&'static str> {
    match ext_lower {
        "png" | "jpg" | "jpeg" | "webp" | "gif" => Some("image"),
        "mp4" | "webm" => Some("video"),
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

    let (game_port, admin_port) = read_configured_ports(&ctx.repo_root);
    let bridge_url = discover_bridge_url(&ctx.cli_bridge_url);
    let bridge_port = parse_port_from_url(&bridge_url, 18445);

    let server_running = probe_tcp_local(game_port) || (game_port != 8443 && probe_tcp_local(8443));
    let admin_running = probe_tcp_local(admin_port) || (admin_port != 8444 && probe_tcp_local(8444));
    let bridge_running =
        probe_tcp_local(bridge_port) || (bridge_port != 18445 && probe_tcp_local(18445));
    let game_running = !find_arknights_pids().is_empty();

    let active_task = ctx
        .active_task
        .lock()
        .ok()
        .and_then(|g| g.clone());

    let custom_media = scan_custom_media(&ctx.repo_root);
    let illust_gallery = scan_illust_gallery(&ctx.repo_root);
    let ak_cache_bytes = dir_size_bytes(&asset_cache_dir());
    let ak_client_assets_ready = detect_client_assets_ready(&exe_path, exe_exists);
    let ak_bundled_assets_ready = detect_bundled_assets_ready(&ctx.repo_root);

    json!({
        "repo_root": ctx.repo_root.to_string_lossy(),
        "exe_path": exe_path,
        "exe_exists": exe_exists,
        "client_type": client_type,
        "dll_boot_ok": dll_boot_ok,
        "dll_mod_ok": dll_mod_ok,
        "dll_patched_in_game": dll_patched_in_game,
        "server_running": server_running,
        "admin_running": admin_running,
        "bridge_running": bridge_running,
        "game_running": game_running,
        "active_task": active_task,
        "ak_cache_bytes": ak_cache_bytes,
        "ak_client_assets_ready": ak_client_assets_ready,
        "ak_bundled_assets_ready": ak_bundled_assets_ready,
        "settings": Value::Object(settings),
        "custom_media": custom_media,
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
    if !src_path.is_file() {
        return Err(format!("文件不存在: {}", src_path.display()));
    }
    let meta = fs::metadata(src_path).map_err(|e| format!("无法读取文件信息: {e}"))?;
    if meta.len() == 0 {
        return Err("文件为空".to_string());
    }
    if meta.len() > MAX_IMPORT_BYTES {
        return Err("文件过大（上限 200 MB）".to_string());
    }

    let ext = src_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let Some(kind) = media_kind_for_ext(&ext) else {
        return Err(format!(
            "不支持的媒体格式 .{ext}（仅支持 PNG/JPG/WebP/GIF/MP4/WebM）"
        ));
    };

    let dest_dir = custom_backgrounds_dir(repo_root);
    fs::create_dir_all(&dest_dir).map_err(|e| format!("无法创建自定义素材目录: {e}"))?;

    let stem = src_path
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

    fs::copy(src_path, &dest_path).map_err(|e| format!("复制媒体文件失败: {e}"))?;

    let effective_target = match requested_target {
        "bg" | "hero" => requested_target.to_string(),
        _ => {
            if kind == "video" {
                "bg".to_string()
            } else {
                "bg".to_string()
            }
        }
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
    let dir = custom_backgrounds_dir(repo_root);
    let canon_dir = fs::canonicalize(&dir).map_err(|_| "素材目录不存在".to_string())?;
    let target = dir.join(filename);
    let canon_target = fs::canonicalize(&target).map_err(|_| "目标文件不存在".to_string())?;
    if canon_target.parent() != Some(canon_dir.as_path()) || !canon_target.is_file() {
        return Err("禁止访问目录外文件".to_string());
    }
    fs::remove_file(&canon_target).map_err(|e| format!("删除文件失败: {e}"))
}

// ---------------------------------------------------------------------------
// Minimal zero-crate HTTP/1.1 localhost JSON client (for :8444 Admin API)
// ---------------------------------------------------------------------------

fn decode_chunked_body(raw: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    while pos < raw.len() {
        let rel_end = raw[pos..].windows(2).position(|w| w == b"\r\n")?;
        let size_str = std::str::from_utf8(&raw[pos..pos + rel_end]).ok()?;
        let size_hex = size_str.split(';').next()?.trim();
        let chunk_size = usize::from_str_radix(size_hex, 16).ok()?;
        pos += rel_end + 2;
        if chunk_size == 0 {
            break;
        }
        if pos + chunk_size > raw.len() {
            return None;
        }
        out.extend_from_slice(&raw[pos..pos + chunk_size]);
        pos += chunk_size;
        if pos + 2 <= raw.len() && &raw[pos..pos + 2] == b"\r\n" {
            pos += 2;
        }
    }
    Some(out)
}

fn http_localhost_json(
    method: &str,
    port: u16,
    path: &str,
    body_json: Option<&str>,
    timeout_ms: u64,
) -> Option<(u16, Value)> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(timeout_ms.min(250)))
        .ok()?;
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

    stream.write_all(req.as_bytes()).ok()?;
    if !body_bytes.is_empty() {
        stream.write_all(body_bytes).ok()?;
    }
    let _ = stream.flush();

    let mut resp_bytes = Vec::new();
    let _ = stream.read_to_end(&mut resp_bytes);
    let header_end = resp_bytes.windows(4).position(|w| w == b"\r\n\r\n")?;
    let header_str = std::str::from_utf8(&resp_bytes[..header_end]).ok()?;
    let mut lines = header_str.lines();
    let status_line = lines.next()?;
    let status_code: u16 = status_line.split_whitespace().nth(1)?.parse().ok()?;

    let mut is_chunked = false;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("transfer-encoding")
                && v.to_ascii_lowercase().contains("chunked")
            {
                is_chunked = true;
            }
        }
    }

    let raw_body = &resp_bytes[header_end + 4..];
    let body = if is_chunked {
        decode_chunked_body(raw_body)?
    } else {
        raw_body.to_vec()
    };
    let parsed: Value = serde_json::from_slice(&body).ok()?;
    Some((status_code, parsed))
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
    let (_, admin_port) = read_configured_ports(&ctx.repo_root);

    let (player_id, mut slots) = if let Some((200, val)) =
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
    };

    for slot in &mut slots {
        if let Some(obj) = slot.as_object_mut() {
            let sid = obj.get("slot_id").and_then(|v| v.as_str()).unwrap_or("");
            obj.insert("active".into(), json!(!active_slot_id.is_empty() && sid == active_slot_id));
        }
    }

    (player_id, slots, active_slot_id)
}

fn activate_slot_sync(
    ctx: &LauncherContext,
    slot_id: &str,
    player_id: Option<&str>,
) -> Result<(String, String), String> {
    if !is_safe_slot_id(slot_id) {
        return Err("无效的存档槽位 ID".to_string());
    }

    let (_, admin_port) = read_configured_ports(&ctx.repo_root);
    let body = json!({
        "player_id": player_id.filter(|s| !s.trim().is_empty()),
        "create_backup": true,
    })
    .to_string();
    let api_path = format!("/api/admin/slots/{}/activate", encode_uri_component(slot_id));

    if let Some((status, val)) =
        http_localhost_json("POST", admin_port, &api_path, Some(&body), 8000)
    {
        if status == 200 && val.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
            let mut patch = Map::new();
            patch.insert("active_slot_id".into(), json!(slot_id));
            let _ = save_settings_patch(ctx, &patch);
            let backup_id = val
                .get("backup_id")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let msg = if backup_id.is_empty() {
                "存档槽位已热切换".to_string()
            } else {
                format!("存档槽位已切换（自动备份: {backup_id}）")
            };
            return Ok((slot_id.to_string(), msg));
        } else if status >= 400 {
            let detail = val
                .get("detail")
                .and_then(|v| v.as_str())
                .unwrap_or("Admin 接口返回错误");
            return Err(detail.to_string());
        }
    }

    // Offline activation via ak-server venv Python (hidden window, safe argv passing)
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
    let output = Command::new(&py_exe)
        .current_dir(&server_dir)
        .env("PYTHONPATH", server_dir.join("src"))
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUTF8", "1")
        .args(["-c", py_code, slot_id, pid_arg])
        .stdin(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("启动 Python 切档助手失败: {e}"))?;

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
        || upper.contains("[MISSING]")
        || upper.contains("FAILED")
        || upper.contains("EXCEPTION")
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
    if line.contains("虚拟环境") {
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
    } else if line.contains("游戏已启动") || line.contains("OpenBachelorC PC 客户端启动器") {
        Some((100, "游戏已启动", true))
    } else {
        None
    }
}

fn try_acquire_task(ctx: &LauncherContext, task_name: &str) -> Result<(), String> {
    let mut guard = ctx
        .active_task
        .lock()
        .map_err(|_| "内部任务锁异常".to_string())?;
    if let Some(cur) = guard.as_ref() {
        return Err(format!("已有任务 ({cur}) 正在执行，请稍候"));
    }
    *guard = Some(task_name.to_string());
    Ok(())
}

fn release_task(ctx: &LauncherContext, task_name: &str) {
    if let Ok(mut guard) = ctx.active_task.lock() {
        if guard.as_deref() == Some(task_name) {
            *guard = None;
        }
    }
}

fn run_streaming_command<F>(
    ctx: LauncherContext,
    task_name: String,
    req_id: Option<String>,
    mut cmd: Command,
    is_launch: bool,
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
                release_task(&ctx, &task_name);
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

        let launched_signaled = Arc::new(AtomicBool::new(false));
        let mut handles = Vec::new();

        if let Some(stdout) = child.stdout.take() {
            let emit_out = Arc::clone(&emit);
            let task_out = task_name.clone();
            let req_out = req_id.clone();
            let ctx_out = ctx.clone();
            let sig_out = Arc::clone(&launched_signaled);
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
                                release_task(&ctx_out, &task_out);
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
        for h in handles {
            let _ = h.join();
        }

        release_task(&ctx, &task_name);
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
                "exit_code": exit_code,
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

fn try_cached_dynchar(cache_dir: &Path, id: &str) -> Option<(String, String, Value)> {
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
    let base_url = rel_to_cache_url(&format!("dynchars/{safe_id}/"), true).ok()?;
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

fn try_cached_homebg(cache_dir: &Path, id: &str) -> Option<(String, String, Value)> {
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
    let url = rel_to_cache_url(&format!("homebgs/{safe_id}/{fname}"), false).ok()?;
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
    try_cached_dynchar(&bdir, "char_1037_amiya3_sale#13").is_some()
        || try_cached_homebg(&bdir, "bg_laterano_1").is_some()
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

fn dir_size_bytes(dir: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    let mut total = 0u64;
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        if ft.is_file() {
            if let Ok(meta) = entry.metadata() {
                total = total.saturating_add(meta.len());
            }
        } else if ft.is_dir() {
            total = total.saturating_add(dir_size_bytes(&entry.path()));
        }
    }
    total
}

fn clear_asset_cache_dir(cache_dir: &Path) -> Result<(u64, u64), String> {
    let before = dir_size_bytes(cache_dir);
    if !cache_dir.exists() {
        return Ok((0, 0));
    }
    if !cache_dir.is_dir() {
        return Err("缓存路径不是有效目录".to_string());
    }
    let entries = fs::read_dir(cache_dir).map_err(|e| format!("读取缓存目录失败: {e}"))?;
    let mut first_err: Option<String> = None;
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        let res = if ft.is_dir() && !ft.is_symlink() {
            fs::remove_dir_all(&path)
        } else {
            fs::remove_file(&path)
        };
        if let Err(e) = res {
            if first_err.is_none() {
                first_err = Some(format!("清理 {} 失败: {e}", path.display()));
            }
        }
    }
    let after = dir_size_bytes(cache_dir);
    let freed = before.saturating_sub(after);
    if let Some(err) = first_err {
        if freed == 0 && after > 0 {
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
    repo_root: &Path,
    subcommand: &str,
    game_dir_arg: &str,
    cache_dir: &Path,
    extra_args: &[String],
) -> Result<Value, String> {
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
    let _ = fs::create_dir_all(cache_dir);

    let output = Command::new(&py_exe)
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
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("启动资源提取进程失败: {e}"))?;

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
            thread::spawn(move || match save_settings_patch(&ctx, &patch) {
                Ok(saved) => {
                    emit(LauncherEffect::Push(json!({
                        "type": "settings_saved",
                        "reqId": req_id,
                        "ok": true,
                        "settings": Value::Object(saved),
                    })));
                    if patch.contains_key("exe_path") {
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
                        ("Arknights Executable (*.exe)", "*.exe"),
                        ("All Files (*.*)", "*.*"),
                    ],
                    init_dir.as_deref(),
                );
                match picked {
                    Some(path) => {
                        let path_str = path.to_string_lossy().to_string();
                        let client_type = classify_client_type(&path_str, path.is_file());
                        let mut patch = Map::new();
                        patch.insert("exe_path".into(), json!(path_str));
                        let _ = save_settings_patch(&ctx, &patch);
                        let _ = write_saved_exe_file(&ctx.repo_root, &path_str);
                        emit(LauncherEffect::Push(json!({
                            "type": "exe_picked",
                            "reqId": req_id,
                            "cancelled": false,
                            "path": path_str,
                            "client_type": client_type,
                        })));
                        emit(LauncherEffect::RefreshState);
                    }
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
        "import_dropped_file" => {
            let path_str = msg
                .get("path")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let target = msg
                .get("target")
                .and_then(|v| v.as_str())
                .unwrap_or("auto")
                .to_string();
            thread::spawn(move || {
                match import_media_file(&ctx.repo_root, Path::new(&path_str), &target) {
                    Ok((filename, url, kind, eff_target)) => {
                        emit(LauncherEffect::Push(json!({
                            "type": "media_imported",
                            "reqId": req_id,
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
            if let Err(busy) = try_acquire_task(&ctx, "launch") {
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
            let settings = load_settings_map(&ctx);
            let mode_raw = msg
                .get("mode")
                .and_then(|v| v.as_str())
                .or_else(|| settings.get("mode").and_then(|v| v.as_str()))
                .or_else(|| settings.get("launch_mode").and_then(|v| v.as_str()))
                .unwrap_or("Native");
            let mode = match mode_raw {
                "Native" | "Both" | "Standalone" | "Frida" => mode_raw,
                _ => "Native",
            };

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
                "launch".to_string(),
                req_id,
                cmd,
                true,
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
                    let (_, admin_port) = read_configured_ports(&ctx.repo_root);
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
                    if let Err(busy) = try_acquire_task(&ctx, &action) {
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
                            let mode = settings
                                .get("mode")
                                .and_then(|v| v.as_str())
                                .or_else(|| settings.get("launch_mode").and_then(|v| v.as_str()))
                                .filter(|m| matches!(*m, "Native" | "Both" | "Standalone" | "Frida"))
                                .unwrap_or("Native");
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
                                action,
                                req_id,
                                cmd,
                                false,
                                (false, false, false),
                                emit,
                            );
                        }
                        Err(err) => {
                            release_task(&ctx, &action);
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
                match run_asset_extractor(&ctx.repo_root, "catalog", &exe_path, &cache_dir, &[]) {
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
                let key_lock = ctx.lock_for_asset_key(&format!("dynchar:{id}"));
                let _key_guard = key_lock.lock().ok();
                if !force {
                    let bundled_dir = bundled_cache_dir(&ctx.repo_root);
                    let hit = try_cached_dynchar(&cache_dir, &id)
                        .map(|t| (t, false))
                        .or_else(|| try_cached_dynchar(&bundled_dir, &id).map(|t| (t, true)));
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
                    &ctx.repo_root,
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
                let key_lock = ctx.lock_for_asset_key(&format!("charart:{id}"));
                let _key_guard = key_lock.lock().ok();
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
                    &ctx.repo_root,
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
                let key_lock = ctx.lock_for_asset_key(&format!("homebg:{id}"));
                let _key_guard = key_lock.lock().ok();
                if !force {
                    let bundled_dir = bundled_cache_dir(&ctx.repo_root);
                    let hit = try_cached_homebg(&cache_dir, &id)
                        .map(|t| (t, false))
                        .or_else(|| try_cached_homebg(&bundled_dir, &id).map(|t| (t, true)));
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
                    &ctx.repo_root,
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
                let key_lock = ctx.lock_for_asset_key(&format!("voice:{char_id}:{lang}"));
                let _key_guard = key_lock.lock().ok();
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
                    &ctx.repo_root,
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
                                let manifest = val.get("manifest").cloned().unwrap_or(Value::Null);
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
        // Preserves legacy fields
        assert_eq!(upgraded["exe_path"], json!(r"D:\Games\Arknights.exe"));
        assert_eq!(upgraded["mode"], json!("Both"));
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
        let (sid, burl, man) = try_cached_dynchar(&tmp, "char_1037_amiya3_sale#13").unwrap();
        assert_eq!(sid, "char_1037_amiya3_sale__13");
        assert_eq!(burl, "/cache/dynchars/char_1037_amiya3_sale__13/");
        assert_eq!(man["pma"], json!(false));

        // Missing texture should invalidate fast-path hit
        fs::remove_file(dyn_dir.join("page_0.png")).unwrap();
        assert!(try_cached_dynchar(&tmp, "char_1037_amiya3_sale#13").is_none());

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
        let (_, bg_url, bg_man) = try_cached_homebg(&tmp, "bg_lonetrail_1").unwrap();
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

        let _ = fs::remove_dir_all(&tmp);
    }
}
