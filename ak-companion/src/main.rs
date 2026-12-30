#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod launcher;
mod protocol;

use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tao::dpi::{LogicalPosition, LogicalSize, PhysicalPosition, PhysicalSize};
use tao::event::{Event, StartCause, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget};
use tao::platform::windows::{IconExtWindows, WindowBuilderExtWindows, WindowExtWindows};
use tao::window::{Icon, Window, WindowBuilder};
use wry::{
    DragDropEvent, NewWindowResponse, PageLoadEvent, WebContext, WebView, WebViewBuilder,
};

use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM, POINT, RECT};
use windows_sys::Win32::Graphics::Dwm::{
    DwmGetWindowAttribute, DwmSetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS,
};
use windows_sys::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromPoint, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    MONITOR_DEFAULTTOPRIMARY,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, VK_CONTROL, VK_H, VK_L, VK_R, VK_SHIFT,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetWindowLongPtrW, GetWindowRect, GetWindowThreadProcessId, IsIconic,
    IsWindowVisible, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE, HWND_TOPMOST, SWP_NOACTIVATE,
    SWP_NOZORDER, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
};

use launcher::{
    discover_bridge_status, dispatch_launcher_ipc, find_arknights_pids,
    is_allowed_companion_external_url, is_companion_allowlisted_action, is_trusted_companion_uri,
    is_trusted_launcher_uri, local_app_data_dir, normalize_loopback_origin, resolve_active_ports,
    shell_open_target, CompanionSnapshot, LauncherContext, LauncherEffect,
};
use protocol::ProtocolWorkerPool;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CompanionPaneKind {
    Console,
    Rail,
    Hud,
}

#[derive(Debug, Clone)]
enum UserEvent {
    CompanionIpc { uri: String, body: String },
    LauncherIpc { uri: String, body: String },
    InternalCompanionAction(Value),
    BridgePolled { url: String, ready: bool },
    CompanionPageLoaded { pane: CompanionPaneKind, url: String },
    LauncherEffect(LauncherEffect),
    FileDropped(Vec<PathBuf>),
    DragHover(bool),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RailSide {
    Left,
    Right,
}

struct ManagedPane {
    window: Window,
    webview: WebView,
    visible: bool,
    needs_reload: bool,
}

struct EnumCtx {
    pids: Vec<u32>,
    best_hwnd: HWND,
    best_area: i64,
}

unsafe extern "system" fn enum_windows_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let ctx = &mut *(lparam as *mut EnumCtx);
    if IsWindowVisible(hwnd) == 0 {
        return 1;
    }
    let mut pid: u32 = 0;
    GetWindowThreadProcessId(hwnd, &mut pid);
    if !ctx.pids.contains(&pid) {
        return 1;
    }
    let mut rc: RECT = std::mem::zeroed();
    if GetWindowRect(hwnd, &mut rc) == 0 {
        return 1;
    }
    let w = (rc.right - rc.left) as i64;
    let h = (rc.bottom - rc.top) as i64;
    if w >= 320 && h >= 200 && w * h > ctx.best_area {
        ctx.best_area = w * h;
        ctx.best_hwnd = hwnd;
    }
    1
}

fn find_arknights_window_rect() -> Option<(HWND, RECT, RECT)> {
    let pids = find_arknights_pids();
    if pids.is_empty() {
        return None;
    }
    let mut ctx = EnumCtx {
        pids,
        best_hwnd: std::ptr::null_mut(),
        best_area: 0,
    };
    unsafe {
        EnumWindows(Some(enum_windows_cb), &mut ctx as *mut EnumCtx as LPARAM);
        if ctx.best_hwnd.is_null() {
            return None;
        }
        if IsIconic(ctx.best_hwnd) != 0 {
            return None;
        }
        let mut rc: RECT = std::mem::zeroed();
        let hr = DwmGetWindowAttribute(
            ctx.best_hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS as u32,
            &mut rc as *mut RECT as *mut _,
            std::mem::size_of::<RECT>() as u32,
        );
        if hr != 0 && GetWindowRect(ctx.best_hwnd, &mut rc) == 0 {
            return None;
        }
        let mon = MonitorFromWindow(ctx.best_hwnd, MONITOR_DEFAULTTONEAREST);
        let mut mi: MONITORINFO = std::mem::zeroed();
        mi.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        let work = if GetMonitorInfoW(mon, &mut mi) != 0 {
            mi.rcWork
        } else {
            RECT {
                left: 0,
                top: 0,
                right: 1920,
                bottom: 1080,
            }
        };
        Some((ctx.best_hwnd, rc, work))
    }
}

fn primary_monitor_work_area() -> RECT {
    unsafe {
        let mon = MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY);
        let mut mi: MONITORINFO = std::mem::zeroed();
        mi.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(mon, &mut mi) != 0 {
            mi.rcWork
        } else {
            RECT {
                left: 0,
                top: 0,
                right: 1920,
                bottom: 1080,
            }
        }
    }
}

const LAUNCHER_BASE_W: f64 = 1120.0;
const LAUNCHER_BASE_H: f64 = 640.0;

/// Compute DPI-aware launcher logical size and WebView zoom so the frameless
/// 1120x640 layout fits cleanly within smaller or high-DPI monitor work areas.
fn compute_launcher_geometry(work_w_px: i32, work_h_px: i32, scale_factor: f64) -> (f64, f64, f64) {
    let sf = if scale_factor.is_finite() && scale_factor > 0.25 {
        scale_factor
    } else {
        1.0
    };
    let max_logical_w = (work_w_px.max(320) as f64 / sf).floor();
    let max_logical_h = (work_h_px.max(240) as f64 / sf).floor();
    if LAUNCHER_BASE_W <= max_logical_w && LAUNCHER_BASE_H <= max_logical_h {
        return (LAUNCHER_BASE_W, LAUNCHER_BASE_H, 1.0);
    }
    let fit_w = (max_logical_w - 16.0)
        .max(max_logical_w * 0.96)
        .min(max_logical_w)
        .max(320.0);
    let fit_h = (max_logical_h - 16.0)
        .max(max_logical_h * 0.96)
        .min(max_logical_h)
        .max(240.0);
    let zoom = (fit_w / LAUNCHER_BASE_W)
        .min(fit_h / LAUNCHER_BASE_H)
        .clamp(0.4, 1.0);
    let logical_w = (LAUNCHER_BASE_W * zoom).floor().max(320.0).min(max_logical_w);
    let logical_h = (LAUNCHER_BASE_H * zoom).floor().max(240.0).min(max_logical_h);
    (logical_w, logical_h, zoom)
}

fn center_window_on_primary_work_area(window: &Window) {
    let work = primary_monitor_work_area();
    let outer = window.outer_size();
    let work_w = (work.right - work.left).max(1);
    let work_h = (work.bottom - work.top).max(1);
    let win_w = (outer.width as i32).min(work_w);
    let win_h = (outer.height as i32).min(work_h);
    let max_x = (work.right - win_w).max(work.left);
    let max_y = (work.bottom - win_h).max(work.top);
    let x = (work.left + (work_w - win_w) / 2).clamp(work.left, max_x);
    let y = (work.top + (work_h - win_h) / 2).clamp(work.top, max_y);
    window.set_outer_position(PhysicalPosition::new(x, y));
}

fn apply_ex_style(window: &Window, add_flags: isize) {
    unsafe {
        let hwnd = window.hwnd() as HWND;
        let cur = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, cur | add_flags);
    }
}

const APP_ICON_RESOURCE_ID: u16 = 1;
const FALLBACK_ICON_64_RGBA: &[u8] = include_bytes!("../assets/app_icon_64.rgba");

fn load_fallback_rgba_icon() -> Option<Icon> {
    Icon::from_rgba(FALLBACK_ICON_64_RGBA.to_vec(), 64, 64).ok()
}

fn load_window_icon() -> Option<Icon> {
    Icon::from_resource(APP_ICON_RESOURCE_ID, Some(PhysicalSize::new(32, 32)))
        .or_else(|_| Icon::from_resource(APP_ICON_RESOURCE_ID, None))
        .ok()
        .or_else(load_fallback_rgba_icon)
}

fn load_taskbar_icon() -> Option<Icon> {
    Icon::from_resource(APP_ICON_RESOURCE_ID, Some(PhysicalSize::new(256, 256)))
        .or_else(|_| Icon::from_resource(APP_ICON_RESOURCE_ID, None))
        .ok()
        .or_else(load_fallback_rgba_icon)
}

fn apply_win11_rounded_corners(window: &Window) {
    // Windows 11 native DWM rounded corners + subtle DWM drop shadow.
    // DWMWA_WINDOW_CORNER_PREFERENCE = 33, DWMWCP_ROUND = 2.
    // Silently ignored on Windows 10 (returns E_INVALIDARG).
    unsafe {
        let hwnd = window.hwnd() as HWND;
        let corner_preference: u32 = 2; // DWMWCP_ROUND
        let _ = DwmSetWindowAttribute(
            hwnd,
            33, // DWMWA_WINDOW_CORNER_PREFERENCE
            &corner_preference as *const u32 as *const _,
            std::mem::size_of::<u32>() as u32,
        );
    }
}

fn compute_rail_dock_rect(
    grc: (i32, i32, i32, i32),
    work: (i32, i32, i32, i32),
    side: RailSide,
) -> (i32, i32, i32, i32) {
    let (g_left, g_top, g_right, g_bottom) = grc;
    let (w_left, w_top, w_right, w_bottom) = work;
    let work_w = (w_right - w_left).max(1);
    let work_h = (w_bottom - w_top).max(1);
    let rail_w = 344.min(work_w);
    let gap: i32 = 6;
    let min_h = 420.min(work_h);
    let rail_h = (g_bottom - g_top).clamp(min_h, work_h);
    let max_y = (w_bottom - rail_h).max(w_top);
    let y = g_top.clamp(w_top, max_y);

    let right_x = g_right.saturating_add(gap);
    let left_x = g_left.saturating_sub(gap).saturating_sub(rail_w);
    let can_right = right_x.saturating_add(rail_w) <= w_right;
    let can_left = left_x >= w_left;

    let raw_x = match side {
        RailSide::Right => {
            if can_right {
                right_x
            } else if can_left {
                left_x
            } else {
                w_right - rail_w
            }
        }
        RailSide::Left => {
            if can_left {
                left_x
            } else if can_right {
                right_x
            } else {
                w_left
            }
        }
    };
    let max_x = (w_right - rail_w).max(w_left);
    let x = raw_x.clamp(w_left, max_x);
    (x, y, rail_w, rail_h)
}

fn dock_rail_to_game(rail: &Window, side: RailSide) -> bool {
    let Some((_game_hwnd, grc, work)) = find_arknights_window_rect() else {
        return false;
    };
    let (x, y, rail_w, rail_h) = compute_rail_dock_rect(
        (grc.left, grc.top, grc.right, grc.bottom),
        (work.left, work.top, work.right, work.bottom),
        side,
    );

    unsafe {
        let hwnd = rail.hwnd() as HWND;
        SetWindowPos(
            hwnd,
            HWND_TOPMOST,
            x,
            y,
            rail_w,
            rail_h,
            SWP_NOACTIVATE | SWP_NOZORDER,
        );
    }
    true
}

fn make_companion_webview(
    window: &Window,
    web_ctx: &mut WebContext,
    pane_kind: CompanionPaneKind,
    url: &str,
    active_bridge_origin: Arc<RwLock<String>>,
    transparent: bool,
    proxy: EventLoopProxy<UserEvent>,
) -> WebView {
    let nav_origin = Arc::clone(&active_bridge_origin);
    let ipc_proxy = proxy.clone();
    let load_proxy = proxy;

    let mut builder = WebViewBuilder::new_with_web_context(web_ctx)
        .with_url(url)
        .with_transparent(transparent)
        .with_devtools(cfg!(debug_assertions))
        .with_navigation_handler(move |nav_url| {
            let allowed_base = nav_origin
                .read()
                .map(|g| g.clone())
                .unwrap_or_else(|_| "http://127.0.0.1:18445".to_string());
            is_trusted_companion_uri(&nav_url, &allowed_base)
        })
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        .with_on_page_load_handler(move |event, loaded_url| {
            if matches!(event, PageLoadEvent::Finished) {
                let _ = load_proxy.send_event(UserEvent::CompanionPageLoaded {
                    pane: pane_kind,
                    url: loaded_url,
                });
            }
        })
        .with_ipc_handler(move |req| {
            let _ = ipc_proxy.send_event(UserEvent::CompanionIpc {
                uri: req.uri().to_string(),
                body: req.body().to_string(),
            });
        });
    if transparent {
        builder = builder.with_background_color((0, 0, 0, 0));
    }
    builder
        .build(window)
        .expect("Failed to create companion WebView2 instance")
}

fn create_launcher(
    elwt: &EventLoopWindowTarget<UserEvent>,
    web_ctx: &mut WebContext,
    repo_root: &Path,
    proto_pool: ProtocolWorkerPool,
    proxy: EventLoopProxy<UserEvent>,
) -> ManagedPane {
    let window = WindowBuilder::new()
        .with_title("ArknightsCS")
        .with_window_icon(load_window_icon())
        .with_taskbar_icon(load_taskbar_icon())
        .with_decorations(false)
        .with_transparent(false)
        .with_inner_size(LogicalSize::new(LAUNCHER_BASE_W, LAUNCHER_BASE_H))
        .with_resizable(false)
        .with_visible(false)
        .build(elwt)
        .expect("Failed to create frameless launcher window");

    let work = primary_monitor_work_area();
    let work_w = (work.right - work.left).max(1);
    let work_h = (work.bottom - work.top).max(1);
    let scale_factor = window.scale_factor();
    let (logical_w, logical_h, content_zoom) =
        compute_launcher_geometry(work_w, work_h, scale_factor);
    if content_zoom < 1.0 {
        window.set_inner_size(LogicalSize::new(logical_w, logical_h));
    }

    apply_win11_rounded_corners(&window);
    center_window_on_primary_work_area(&window);

    let proto_root = repo_root.to_path_buf();
    let ipc_proxy = proxy.clone();
    let dnd_proxy = proxy;

    let webview = WebViewBuilder::new_with_web_context(web_ctx)
        .with_transparent(false)
        .with_background_color((15, 23, 42, 255))
        .with_devtools(cfg!(debug_assertions))
        .with_asynchronous_custom_protocol("aklauncher".to_string(), move |_id, req, responder| {
            proto_pool.dispatch(proto_root.clone(), req, responder);
        })
        .with_navigation_handler(|nav_url| is_trusted_launcher_uri(&nav_url))
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        .with_url("http://aklauncher.localhost/index.html")
        .with_ipc_handler(move |req| {
            let _ = ipc_proxy.send_event(UserEvent::LauncherIpc {
                uri: req.uri().to_string(),
                body: req.body().to_string(),
            });
        })
        .with_drag_drop_handler(move |event| match event {
            DragDropEvent::Enter { .. } => {
                let _ = dnd_proxy.send_event(UserEvent::DragHover(true));
                false
            }
            DragDropEvent::Leave => {
                let _ = dnd_proxy.send_event(UserEvent::DragHover(false));
                false
            }
            DragDropEvent::Drop { paths, .. } => {
                let _ = dnd_proxy.send_event(UserEvent::DragHover(false));
                if !paths.is_empty() {
                    let _ = dnd_proxy.send_event(UserEvent::FileDropped(paths));
                }
                true
            }
            _ => false,
        })
        .build(&window)
        .expect("Failed to create launcher WebView2 instance");

    if content_zoom < 1.0 {
        let _ = webview.zoom(content_zoom);
    }

    window.set_visible(true);

    ManagedPane {
        window,
        webview,
        visible: true,
        needs_reload: false,
    }
}

fn create_console(
    elwt: &EventLoopWindowTarget<UserEvent>,
    web_ctx: &mut WebContext,
    base_url: &str,
    active_bridge_origin: Arc<RwLock<String>>,
    bridge_ready: bool,
    proxy: EventLoopProxy<UserEvent>,
    visible: bool,
) -> ManagedPane {
    let window = WindowBuilder::new()
        .with_title("ArknightsCS PRTS 战况台")
        .with_window_icon(load_window_icon())
        .with_taskbar_icon(load_taskbar_icon())
        .with_inner_size(LogicalSize::new(1240.0, 780.0))
        .with_min_inner_size(LogicalSize::new(640.0, 480.0))
        .with_visible(visible)
        .build(elwt)
        .expect("Failed to create console window");
    let url = format!("{base_url}/?view=console");
    let webview = make_companion_webview(
        &window,
        web_ctx,
        CompanionPaneKind::Console,
        &url,
        active_bridge_origin,
        false,
        proxy,
    );
    ManagedPane {
        window,
        webview,
        visible,
        needs_reload: !bridge_ready,
    }
}

fn create_rail(
    elwt: &EventLoopWindowTarget<UserEvent>,
    web_ctx: &mut WebContext,
    base_url: &str,
    active_bridge_origin: Arc<RwLock<String>>,
    bridge_ready: bool,
    proxy: EventLoopProxy<UserEvent>,
    side: RailSide,
) -> ManagedPane {
    let work = primary_monitor_work_area();
    let work_w = (work.right - work.left).max(1);
    let work_h = (work.bottom - work.top).max(1);
    let init_w = 344u32.min(work_w as u32);
    let init_h = 720u32.min(work_h as u32);
    let window = WindowBuilder::new()
        .with_title("ArknightsCS 侧栏")
        .with_window_icon(load_window_icon())
        .with_decorations(false)
        .with_always_on_top(true)
        .with_inner_size(PhysicalSize::new(init_w, init_h))
        .with_position(PhysicalPosition::new(work.left + 40.min(work_w / 4), work.top + 40.min(work_h / 4)))
        .with_visible(true)
        .build(elwt)
        .expect("Failed to create SideRail window");
    apply_ex_style(&window, (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE) as isize);
    let _ = dock_rail_to_game(&window, side);
    let url = format!("{base_url}/?view=rail");
    let webview = make_companion_webview(
        &window,
        web_ctx,
        CompanionPaneKind::Rail,
        &url,
        active_bridge_origin,
        false,
        proxy,
    );
    ManagedPane {
        window,
        webview,
        visible: true,
        needs_reload: !bridge_ready,
    }
}

fn create_hud(
    elwt: &EventLoopWindowTarget<UserEvent>,
    web_ctx: &mut WebContext,
    base_url: &str,
    active_bridge_origin: Arc<RwLock<String>>,
    bridge_ready: bool,
    hud_locked: bool,
    proxy: EventLoopProxy<UserEvent>,
) -> ManagedPane {
    let window = WindowBuilder::new()
        .with_title("ArknightsCS HUD")
        .with_window_icon(load_window_icon())
        .with_decorations(false)
        .with_transparent(true)
        .with_always_on_top(true)
        .with_inner_size(LogicalSize::new(430.0, 340.0))
        .with_position(LogicalPosition::new(36.0, 120.0))
        .with_visible(true)
        .build(elwt)
        .expect("Failed to create transparent HUD window");
    apply_ex_style(&window, WS_EX_TOOLWINDOW as isize);
    let _ = window.set_ignore_cursor_events(hud_locked);
    let url = format!("{base_url}/?view=hud");
    let webview = make_companion_webview(
        &window,
        web_ctx,
        CompanionPaneKind::Hud,
        &url,
        active_bridge_origin,
        true,
        proxy,
    );
    ManagedPane {
        window,
        webview,
        visible: true,
        needs_reload: !bridge_ready,
    }
}

fn json_for_js_eval(payload: &Value) -> String {
    serde_json::to_string(payload)
        .unwrap_or_else(|_| "{}".to_string())
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029")
}

fn broadcast_companion_js(panes: &[Option<&ManagedPane>], payload: &Value) {
    let js = format!(
        "window.dispatchEvent(new CustomEvent('ak-native-msg', {{ detail: {} }}));",
        json_for_js_eval(payload)
    );
    for p in panes.iter().flatten() {
        let _ = p.webview.evaluate_script(&js);
    }
}

fn push_launcher_js(launcher_pane: Option<&ManagedPane>, payload: &Value) {
    if let Some(pane) = launcher_pane {
        let js = format!(
            "window.dispatchEvent(new CustomEvent('ak-launcher-msg', {{ detail: {} }}));",
            json_for_js_eval(payload)
        );
        let _ = pane.webview.evaluate_script(&js);
    }
}

fn make_companion_snapshot(
    console_pane: &Option<ManagedPane>,
    rail_pane: &Option<ManagedPane>,
    hud_pane: &Option<ManagedPane>,
    hud_locked: bool,
) -> CompanionSnapshot {
    CompanionSnapshot {
        console_visible: console_pane.as_ref().map(|p| p.visible).unwrap_or(false),
        rail_visible: rail_pane.as_ref().map(|p| p.visible).unwrap_or(false),
        hud_visible: hud_pane.as_ref().map(|p| p.visible).unwrap_or(false),
        hud_locked,
    }
}

fn push_companion_state_to_launcher(
    launcher_pane: Option<&ManagedPane>,
    snapshot: CompanionSnapshot,
    req_id: Option<&str>,
) {
    push_launcher_js(
        launcher_pane,
        &json!({
            "type": "companion_state",
            "reqId": req_id,
            "companion": snapshot.to_json(),
        }),
    );
}

fn any_pane_visible(
    launcher_pane: &Option<ManagedPane>,
    console_pane: &Option<ManagedPane>,
    rail_pane: &Option<ManagedPane>,
    hud_pane: &Option<ManagedPane>,
) -> bool {
    launcher_pane.as_ref().map(|p| p.visible).unwrap_or(false)
        || console_pane.as_ref().map(|p| p.visible).unwrap_or(false)
        || rail_pane.as_ref().map(|p| p.visible).unwrap_or(false)
        || hud_pane.as_ref().map(|p| p.visible).unwrap_or(false)
}

fn is_key_down(vk: u16) -> bool {
    unsafe { (GetAsyncKeyState(vk as i32) as u16 & 0x8000) != 0 }
}

fn is_supported_drop_media(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    matches!(
        ext.as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "mp4" | "webm"
    )
}

fn is_safe_theme_name(theme: &str) -> bool {
    !theme.is_empty()
        && theme.len() <= 40
        && theme
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
}

#[allow(clippy::too_many_arguments)]
fn apply_companion_window_action(
    v: &Value,
    req_id: Option<&str>,
    elwt: &EventLoopWindowTarget<UserEvent>,
    web_ctx: &mut WebContext,
    repo_root: &Path,
    proto_pool: &ProtocolWorkerPool,
    launcher_ctx: &LauncherContext,
    base_url: &str,
    active_bridge_origin: &Arc<RwLock<String>>,
    bridge_ready: bool,
    proxy: &EventLoopProxy<UserEvent>,
    launcher_pane: &mut Option<ManagedPane>,
    console_pane: &mut Option<ManagedPane>,
    rail_pane: &mut Option<ManagedPane>,
    hud_pane: &mut Option<ManagedPane>,
    rail_side: &mut RailSide,
    hud_locked: &mut bool,
) -> bool {
    let kind = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
    if !is_companion_allowlisted_action(kind) {
        return false;
    }

    match kind {
        "show_launcher" | "open_launcher" => {
            if let Some(l) = launcher_pane.as_mut() {
                l.visible = true;
                l.window.set_visible(true);
                l.window.set_minimized(false);
                l.window.set_focus();
            } else {
                *launcher_pane = Some(create_launcher(
                    elwt,
                    web_ctx,
                    repo_root,
                    proto_pool.clone(),
                    proxy.clone(),
                ));
            }
        }
        "toggle_rail" => {
            if let Some(rail) = rail_pane.as_mut() {
                rail.visible = !rail.visible;
                rail.window.set_visible(rail.visible);
                if rail.visible {
                    let _ = dock_rail_to_game(&rail.window, *rail_side);
                    if rail.needs_reload && bridge_ready {
                        let _ = rail.webview.load_url(&format!("{base_url}/?view=rail"));
                        rail.needs_reload = false;
                    }
                }
            } else {
                *rail_pane = Some(create_rail(
                    elwt,
                    web_ctx,
                    base_url,
                    Arc::clone(active_bridge_origin),
                    bridge_ready,
                    proxy.clone(),
                    *rail_side,
                ));
            }
            let snap = make_companion_snapshot(console_pane, rail_pane, hud_pane, *hud_locked);
            push_companion_state_to_launcher(launcher_pane.as_ref(), snap, req_id);
        }
        "toggle_hud" => {
            if let Some(hud) = hud_pane.as_mut() {
                hud.visible = !hud.visible;
                hud.window.set_visible(hud.visible);
                if hud.visible {
                    let _ = hud.window.set_ignore_cursor_events(*hud_locked);
                    if hud.needs_reload && bridge_ready {
                        let _ = hud.webview.load_url(&format!("{base_url}/?view=hud"));
                        hud.needs_reload = false;
                    }
                    let msg = json!({ "type": "hud_lock_state", "locked": *hud_locked });
                    broadcast_companion_js(&[Some(hud)], &msg);
                }
            } else {
                *hud_pane = Some(create_hud(
                    elwt,
                    web_ctx,
                    base_url,
                    Arc::clone(active_bridge_origin),
                    bridge_ready,
                    *hud_locked,
                    proxy.clone(),
                ));
            }
            let snap = make_companion_snapshot(console_pane, rail_pane, hud_pane, *hud_locked);
            push_companion_state_to_launcher(launcher_pane.as_ref(), snap, req_id);
        }
        "show_console" | "open_console" => {
            if let Some(console) = console_pane.as_mut() {
                console.visible = true;
                console.window.set_visible(true);
                console.window.set_focus();
                if console.needs_reload && bridge_ready {
                    let _ = console
                        .webview
                        .load_url(&format!("{base_url}/?view=console"));
                    console.needs_reload = false;
                }
            } else {
                *console_pane = Some(create_console(
                    elwt,
                    web_ctx,
                    base_url,
                    Arc::clone(active_bridge_origin),
                    bridge_ready,
                    proxy.clone(),
                    true,
                ));
            }
            let snap = make_companion_snapshot(console_pane, rail_pane, hud_pane, *hud_locked);
            push_companion_state_to_launcher(launcher_pane.as_ref(), snap, req_id);
        }
        "toggle_hud_lock" | "set_hud_lock" => {
            *hud_locked = v
                .get("locked")
                .and_then(|x| x.as_bool())
                .unwrap_or(!*hud_locked);
            if let Some(hud) = hud_pane.as_ref() {
                let _ = hud.window.set_ignore_cursor_events(*hud_locked);
            }
            let msg = json!({ "type": "hud_lock_state", "locked": *hud_locked });
            broadcast_companion_js(
                &[console_pane.as_ref(), rail_pane.as_ref(), hud_pane.as_ref()],
                &msg,
            );
            let snap = make_companion_snapshot(console_pane, rail_pane, hud_pane, *hud_locked);
            push_companion_state_to_launcher(launcher_pane.as_ref(), snap, req_id);
        }
        "drag_hud" | "start_drag" => {
            if !*hud_locked {
                if let Some(hud) = hud_pane.as_ref() {
                    let _ = hud.window.drag_window();
                }
            }
        }
        "set_rail_side" | "snap_rail" => {
            let s = v.get("side").and_then(|x| x.as_str()).unwrap_or("right");
            *rail_side = if s.eq_ignore_ascii_case("left") {
                RailSide::Left
            } else {
                RailSide::Right
            };
            if let Some(rail) = rail_pane.as_ref() {
                if rail.visible {
                    let _ = dock_rail_to_game(&rail.window, *rail_side);
                }
            }
        }
        "set_theme" => {
            if let Some(theme) = v.get("theme").and_then(|x| x.as_str()) {
                if is_safe_theme_name(theme) {
                    let msg = json!({ "type": "theme_sync", "theme": theme });
                    broadcast_companion_js(
                        &[console_pane.as_ref(), rail_pane.as_ref(), hud_pane.as_ref()],
                        &msg,
                    );
                }
            }
        }
        "set_hud_opacity" => {
            if let Some(op) = v.get("opacity").and_then(|x| x.as_u64()) {
                let clamped = op.clamp(20, 100);
                let msg = json!({ "type": "hud_opacity", "opacity": clamped });
                broadcast_companion_js(&[hud_pane.as_ref()], &msg);
            }
        }
        "open_external_url" => {
            if let Some(url) = v.get("url").and_then(|x| x.as_str()) {
                let (server_port, admin_port) = resolve_active_ports(launcher_ctx);
                if is_allowed_companion_external_url(url, server_port, admin_port) {
                    let _ = shell_open_target(url);
                }
            }
        }
        _ => {}
    }
    true
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let mut cli_url: Option<String> = None;
    let mut initial_mode = String::from("launcher");

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--url" if i + 1 < args.len() => {
                cli_url = normalize_loopback_origin(&args[i + 1]);
                i += 2;
            }
            "--mode" if i + 1 < args.len() => {
                initial_mode = args[i + 1].to_ascii_lowercase();
                i += 2;
            }
            _ => i += 1,
        }
    }

    let repo_root = protocol::resolve_repo_root();
    let launcher_ctx = LauncherContext::new(repo_root.clone(), cli_url.clone());
    let proto_pool = ProtocolWorkerPool::new();

    let (mut base_url, mut bridge_ready) = discover_bridge_status(&cli_url);
    let active_bridge_origin = Arc::new(RwLock::new(base_url.clone()));

    let data_dir = local_app_data_dir().join("webview2_data");
    let _ = fs::create_dir_all(&data_dir);
    let mut web_ctx = WebContext::new(Some(data_dir));

    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    // Background bridge readiness & port rediscovery poller (never blocks the UI event loop).
    {
        let poll_cli = cli_url.clone();
        let poll_proxy = proxy.clone();
        let _ = thread::Builder::new()
            .name("ak-bridge-poller".to_string())
            .spawn(move || loop {
                thread::sleep(Duration::from_millis(1500));
                let (url, ready) = discover_bridge_status(&poll_cli);
                if poll_proxy
                    .send_event(UserEvent::BridgePolled { url, ready })
                    .is_err()
                {
                    break;
                }
            });
    }

    let mut rail_side = RailSide::Right;
    let mut hud_locked = false;

    let mut launcher_pane: Option<ManagedPane> = if initial_mode == "launcher" {
        Some(create_launcher(
            &event_loop,
            &mut web_ctx,
            &repo_root,
            proto_pool.clone(),
            proxy.clone(),
        ))
    } else {
        None
    };

    let mut console_pane: Option<ManagedPane> = if initial_mode == "console" {
        Some(create_console(
            &event_loop,
            &mut web_ctx,
            &base_url,
            Arc::clone(&active_bridge_origin),
            bridge_ready,
            proxy.clone(),
            true,
        ))
    } else {
        None
    };

    let mut rail_pane: Option<ManagedPane> = if initial_mode == "rail" {
        Some(create_rail(
            &event_loop,
            &mut web_ctx,
            &base_url,
            Arc::clone(&active_bridge_origin),
            bridge_ready,
            proxy.clone(),
            rail_side,
        ))
    } else {
        None
    };

    let mut hud_pane: Option<ManagedPane> = if initial_mode == "hud" {
        Some(create_hud(
            &event_loop,
            &mut web_ctx,
            &base_url,
            Arc::clone(&active_bridge_origin),
            bridge_ready,
            hud_locked,
            proxy.clone(),
        ))
    } else {
        None
    };

    // Fallback: if an unknown --mode was passed, open launcher cleanly
    if launcher_pane.is_none() && console_pane.is_none() && rail_pane.is_none() && hud_pane.is_none() {
        launcher_pane = Some(create_launcher(
            &event_loop,
            &mut web_ctx,
            &repo_root,
            proto_pool.clone(),
            proxy.clone(),
        ));
    }

    let mut last_dock_check = Instant::now();
    let mut prev_hk_lock = false;
    let mut prev_hk_hud = false;
    let mut prev_hk_rail = false;

    event_loop.run(move |event, elwt, control_flow| {
        *control_flow = ControlFlow::WaitUntil(Instant::now() + Duration::from_millis(80));

        match event {
            Event::NewEvents(StartCause::ResumeTimeReached { .. }) => {
                // Global hotkeys: Ctrl+Shift+L (HUD lock), Ctrl+Shift+H (HUD), Ctrl+Shift+R (SideRail)
                let ctrl_shift = is_key_down(VK_CONTROL) && is_key_down(VK_SHIFT);
                let hk_lock = ctrl_shift && is_key_down(VK_L);
                let hk_hud = ctrl_shift && is_key_down(VK_H);
                let hk_rail = ctrl_shift && is_key_down(VK_R);

                if hk_lock && !prev_hk_lock {
                    if let Some(hud) = hud_pane.as_ref() {
                        hud_locked = !hud_locked;
                        let _ = hud.window.set_ignore_cursor_events(hud_locked);
                        let msg = json!({ "type": "hud_lock_state", "locked": hud_locked });
                        broadcast_companion_js(
                            &[console_pane.as_ref(), rail_pane.as_ref(), hud_pane.as_ref()],
                            &msg,
                        );
                        let snap = make_companion_snapshot(
                            &console_pane,
                            &rail_pane,
                            &hud_pane,
                            hud_locked,
                        );
                        push_companion_state_to_launcher(launcher_pane.as_ref(), snap, None);
                    }
                }
                if hk_hud && !prev_hk_hud {
                    let _ = proxy.send_event(UserEvent::InternalCompanionAction(json!({
                        "type": "toggle_hud"
                    })));
                }
                if hk_rail && !prev_hk_rail {
                    let _ = proxy.send_event(UserEvent::InternalCompanionAction(json!({
                        "type": "toggle_rail"
                    })));
                }
                prev_hk_lock = hk_lock;
                prev_hk_hud = hk_hud;
                prev_hk_rail = hk_rail;

                // Track Arknights.exe window geometry for SideRail docking
                if last_dock_check.elapsed() >= Duration::from_millis(160) {
                    last_dock_check = Instant::now();
                    if let Some(rail) = rail_pane.as_ref() {
                        if rail.visible {
                            let _ = dock_rail_to_game(&rail.window, rail_side);
                        }
                    }
                }
            }
            Event::UserEvent(UserEvent::BridgePolled {
                url: next_url,
                ready: next_ready,
            }) => {
                let url_changed = next_url != base_url;
                let became_ready = next_ready && !bridge_ready;
                if url_changed {
                    base_url = next_url;
                    if let Ok(mut guard) = active_bridge_origin.write() {
                        *guard = base_url.clone();
                    }
                }
                bridge_ready = next_ready;

                if let Some(console) = console_pane.as_mut() {
                    if url_changed || (next_ready && (became_ready || console.needs_reload)) {
                        let _ = console
                            .webview
                            .load_url(&format!("{base_url}/?view=console"));
                        console.needs_reload = !next_ready;
                    }
                }
                if let Some(rail) = rail_pane.as_mut() {
                    if url_changed || (next_ready && (became_ready || rail.needs_reload)) {
                        let _ = rail.webview.load_url(&format!("{base_url}/?view=rail"));
                        rail.needs_reload = !next_ready;
                    }
                }
                if let Some(hud) = hud_pane.as_mut() {
                    if url_changed || (next_ready && (became_ready || hud.needs_reload)) {
                        let _ = hud.webview.load_url(&format!("{base_url}/?view=hud"));
                        hud.needs_reload = !next_ready;
                    }
                }
            }
            Event::UserEvent(UserEvent::CompanionPageLoaded { pane, url }) => {
                let trusted_loaded = bridge_ready && is_trusted_companion_uri(&url, &base_url);
                let target_pane = match pane {
                    CompanionPaneKind::Console => console_pane.as_mut(),
                    CompanionPaneKind::Rail => rail_pane.as_mut(),
                    CompanionPaneKind::Hud => hud_pane.as_mut(),
                };
                if let Some(p) = target_pane {
                    p.needs_reload = !trusted_loaded;
                    if trusted_loaded {
                        if matches!(pane, CompanionPaneKind::Hud) {
                            let _ = p.window.set_ignore_cursor_events(hud_locked);
                        }
                        let msg = json!({ "type": "hud_lock_state", "locked": hud_locked });
                        broadcast_companion_js(&[Some(&*p)], &msg);
                    }
                }
            }
            Event::UserEvent(UserEvent::DragHover(active)) => {
                push_launcher_js(
                    launcher_pane.as_ref(),
                    &json!({
                        "type": "drag_hover",
                        "active": active,
                    }),
                );
            }
            Event::UserEvent(UserEvent::FileDropped(paths)) => {
                let supported: Vec<PathBuf> = paths
                    .iter()
                    .filter(|p| is_supported_drop_media(p))
                    .cloned()
                    .collect();
                if !supported.is_empty() {
                    if let Some((drop_token, canon_paths)) =
                        launcher_ctx.mint_drop_token(&supported)
                    {
                        let first_str = canon_paths[0].to_string_lossy().to_string();
                        let all_strs: Vec<String> = canon_paths
                            .iter()
                            .map(|p| p.to_string_lossy().to_string())
                            .collect();
                        push_launcher_js(
                            launcher_pane.as_ref(),
                            &json!({
                                "type": "file_dropped",
                                "drop_token": drop_token,
                                "path": first_str,
                                "paths": all_strs,
                            }),
                        );
                    } else {
                        push_launcher_js(
                            launcher_pane.as_ref(),
                            &json!({
                                "type": "media_imported",
                                "ok": false,
                                "error": "拒绝导入符号链接、重解析点或无效媒体文件",
                            }),
                        );
                    }
                } else if let Some(first) = paths.first() {
                    push_launcher_js(
                        launcher_pane.as_ref(),
                        &json!({
                            "type": "media_imported",
                            "ok": false,
                            "error": format!(
                                "不支持的文件格式: {}",
                                first.file_name().and_then(|s| s.to_str()).unwrap_or("")
                            ),
                        }),
                    );
                }
            }
            Event::UserEvent(UserEvent::LauncherEffect(effect)) => match effect {
                LauncherEffect::Push(payload) => {
                    push_launcher_js(launcher_pane.as_ref(), &payload);
                }
                LauncherEffect::AutoOpen { hud, rail, web_gm } => {
                    let mut changed = false;
                    if hud {
                        if let Some(h) = hud_pane.as_mut() {
                            if !h.visible {
                                h.visible = true;
                                h.window.set_visible(true);
                                let _ = h.window.set_ignore_cursor_events(hud_locked);
                                if h.needs_reload && bridge_ready {
                                    let _ = h.webview.load_url(&format!("{base_url}/?view=hud"));
                                    h.needs_reload = false;
                                }
                                changed = true;
                            }
                        } else {
                            hud_pane = Some(create_hud(
                                elwt,
                                &mut web_ctx,
                                &base_url,
                                Arc::clone(&active_bridge_origin),
                                bridge_ready,
                                hud_locked,
                                proxy.clone(),
                            ));
                            changed = true;
                        }
                    }
                    if rail {
                        if let Some(r) = rail_pane.as_mut() {
                            if !r.visible {
                                r.visible = true;
                                r.window.set_visible(true);
                                let _ = dock_rail_to_game(&r.window, rail_side);
                                if r.needs_reload && bridge_ready {
                                    let _ = r.webview.load_url(&format!("{base_url}/?view=rail"));
                                    r.needs_reload = false;
                                }
                                changed = true;
                            }
                        } else {
                            rail_pane = Some(create_rail(
                                elwt,
                                &mut web_ctx,
                                &base_url,
                                Arc::clone(&active_bridge_origin),
                                bridge_ready,
                                proxy.clone(),
                                rail_side,
                            ));
                            changed = true;
                        }
                    }
                    if web_gm {
                        let (_, admin_port) = resolve_active_ports(&launcher_ctx);
                        if admin_port != 0 {
                            let _ = shell_open_target(&format!("http://127.0.0.1:{admin_port}"));
                        }
                    }
                    if changed {
                        let snap = make_companion_snapshot(
                            &console_pane,
                            &rail_pane,
                            &hud_pane,
                            hud_locked,
                        );
                        push_companion_state_to_launcher(launcher_pane.as_ref(), snap, None);
                    }
                }
                LauncherEffect::RefreshState => {
                    if launcher_pane.is_some() {
                        let snap = make_companion_snapshot(
                            &console_pane,
                            &rail_pane,
                            &hud_pane,
                            hud_locked,
                        );
                        let p = proxy.clone();
                        dispatch_launcher_ipc(
                            launcher_ctx.clone(),
                            json!({ "type": "get_state" }),
                            snap,
                            move |eff| {
                                let _ = p.send_event(UserEvent::LauncherEffect(eff));
                            },
                        );
                    }
                }
            },
            Event::UserEvent(UserEvent::InternalCompanionAction(v)) => {
                let _ = apply_companion_window_action(
                    &v,
                    None,
                    elwt,
                    &mut web_ctx,
                    &repo_root,
                    &proto_pool,
                    &launcher_ctx,
                    &base_url,
                    &active_bridge_origin,
                    bridge_ready,
                    &proxy,
                    &mut launcher_pane,
                    &mut console_pane,
                    &mut rail_pane,
                    &mut hud_pane,
                    &mut rail_side,
                    &mut hud_locked,
                );
            }
            Event::UserEvent(UserEvent::CompanionIpc { uri, body }) => {
                // Strictly validate sender origin against the active loopback bridge origin
                // and restrict companion panes to the explicit window-management allowlist.
                if !is_trusted_companion_uri(&uri, &base_url) {
                    return;
                }
                if let Ok(v) = serde_json::from_str::<Value>(&body) {
                    let req_id = v.get("reqId").and_then(|x| x.as_str());
                    let _ = apply_companion_window_action(
                        &v,
                        req_id,
                        elwt,
                        &mut web_ctx,
                        &repo_root,
                        &proto_pool,
                        &launcher_ctx,
                        &base_url,
                        &active_bridge_origin,
                        bridge_ready,
                        &proxy,
                        &mut launcher_pane,
                        &mut console_pane,
                        &mut rail_pane,
                        &mut hud_pane,
                        &mut rail_side,
                        &mut hud_locked,
                    );
                }
            }
            Event::UserEvent(UserEvent::LauncherIpc { uri, body }) => {
                // Privileged launcher commands are accepted ONLY from the trusted custom-protocol document.
                if !is_trusted_launcher_uri(&uri) {
                    return;
                }
                if let Ok(v) = serde_json::from_str::<Value>(&body) {
                    let kind = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
                    let req_id = v
                        .get("reqId")
                        .or_else(|| v.get("req_id"))
                        .and_then(|x| x.as_str());
                    match kind {
                        // --- Window management for frameless launcher ---
                        "window_drag" => {
                            if let Some(l) = launcher_pane.as_ref() {
                                let _ = l.window.drag_window();
                            }
                        }
                        "window_minimize" => {
                            if let Some(l) = launcher_pane.as_ref() {
                                l.window.set_minimized(true);
                            }
                        }
                        "window_close" => {
                            let keep_companion = v
                                .get("keep_companion")
                                .and_then(|x| x.as_bool())
                                .unwrap_or(false);
                            let any_companion_visible =
                                console_pane.as_ref().map(|p| p.visible).unwrap_or(false)
                                    || rail_pane.as_ref().map(|p| p.visible).unwrap_or(false)
                                    || hud_pane.as_ref().map(|p| p.visible).unwrap_or(false);
                            if keep_companion && any_companion_visible {
                                if let Some(l) = launcher_pane.as_mut() {
                                    l.visible = false;
                                    l.window.set_visible(false);
                                }
                            } else {
                                launcher_ctx.shutdown_children();
                                *control_flow = ControlFlow::Exit;
                            }
                        }

                        // --- Shared Companion Panes ---
                        k if is_companion_allowlisted_action(k) => {
                            let _ = apply_companion_window_action(
                                &v,
                                req_id,
                                elwt,
                                &mut web_ctx,
                                &repo_root,
                                &proto_pool,
                                &launcher_ctx,
                                &base_url,
                                &active_bridge_origin,
                                bridge_ready,
                                &proxy,
                                &mut launcher_pane,
                                &mut console_pane,
                                &mut rail_pane,
                                &mut hud_pane,
                                &mut rail_side,
                                &mut hud_locked,
                            );
                        }

                        // --- Async Privileged Launcher IPC Commands ---
                        "get_state"
                        | "save_settings"
                        | "ak_set_client_exe"
                        | "pick_exe_file"
                        | "pick_media_file"
                        | "import_dropped_file"
                        | "ak_import_dropped_media"
                        | "delete_custom_media"
                        | "list_slots"
                        | "activate_slot"
                        | "launch_game"
                        | "run_action"
                        | "check_version_status"
                        | "ak_check_version_status"
                        | "sync_gamedata"
                        | "ak_sync_gamedata"
                        | "verify_client_symbols"
                        | "ak_verify_client_symbols"
                        | "ak_assets_catalog"
                        | "ak_extract_dynchar"
                        | "ak_extract_charart"
                        | "ak_extract_homebg"
                        | "ak_extract_voice"
                        | "ak_clear_cache" => {
                            let snap = make_companion_snapshot(
                                &console_pane,
                                &rail_pane,
                                &hud_pane,
                                hud_locked,
                            );
                            let p = proxy.clone();
                            dispatch_launcher_ipc(
                                launcher_ctx.clone(),
                                v,
                                snap,
                                move |eff| {
                                    let _ = p.send_event(UserEvent::LauncherEffect(eff));
                                },
                            );
                        }
                        _ => {}
                    }
                }
            }
            Event::WindowEvent {
                window_id,
                event: WindowEvent::CloseRequested,
                ..
            } => {
                let is_launcher = launcher_pane
                    .as_ref()
                    .map(|p| p.window.id() == window_id)
                    .unwrap_or(false);
                let is_console = console_pane
                    .as_ref()
                    .map(|p| p.window.id() == window_id)
                    .unwrap_or(false);
                let is_rail = rail_pane
                    .as_ref()
                    .map(|p| p.window.id() == window_id)
                    .unwrap_or(false);
                let is_hud = hud_pane
                    .as_ref()
                    .map(|p| p.window.id() == window_id)
                    .unwrap_or(false);

                if is_launcher {
                    launcher_ctx.shutdown_children();
                    *control_flow = ControlFlow::Exit;
                } else if is_console {
                    if launcher_pane.as_ref().map(|p| p.visible).unwrap_or(false) {
                        if let Some(c) = console_pane.as_mut() {
                            c.visible = false;
                            c.window.set_visible(false);
                        }
                        let snap = make_companion_snapshot(
                            &console_pane,
                            &rail_pane,
                            &hud_pane,
                            hud_locked,
                        );
                        push_companion_state_to_launcher(launcher_pane.as_ref(), snap, None);
                    } else {
                        launcher_ctx.shutdown_children();
                        *control_flow = ControlFlow::Exit;
                    }
                } else if is_rail {
                    if let Some(rail) = rail_pane.as_mut() {
                        rail.visible = false;
                        rail.window.set_visible(false);
                    }
                    let snap = make_companion_snapshot(
                        &console_pane,
                        &rail_pane,
                        &hud_pane,
                        hud_locked,
                    );
                    push_companion_state_to_launcher(launcher_pane.as_ref(), snap, None);
                    if !any_pane_visible(&launcher_pane, &console_pane, &rail_pane, &hud_pane) {
                        launcher_ctx.shutdown_children();
                        *control_flow = ControlFlow::Exit;
                    }
                } else if is_hud {
                    if let Some(hud) = hud_pane.as_mut() {
                        hud.visible = false;
                        hud.window.set_visible(false);
                    }
                    let snap = make_companion_snapshot(
                        &console_pane,
                        &rail_pane,
                        &hud_pane,
                        hud_locked,
                    );
                    push_companion_state_to_launcher(launcher_pane.as_ref(), snap, None);
                    if !any_pane_visible(&launcher_pane, &console_pane, &rail_pane, &hud_pane) {
                        launcher_ctx.shutdown_children();
                        *control_flow = ControlFlow::Exit;
                    }
                }
            }
            Event::LoopDestroyed => {
                launcher_ctx.shutdown_children();
            }
            _ => {}
        }
    });
}

#[cfg(test)]
mod icon_tests {
    use super::*;

    #[test]
    fn fallback_rgba_icon_has_exact_64x64_dimensions() {
        assert_eq!(FALLBACK_ICON_64_RGBA.len(), 64 * 64 * 4);
        assert!(load_fallback_rgba_icon().is_some());
    }

    #[test]
    fn constrains_launcher_geometry_on_small_or_high_dpi_displays() {
        // 1920x1080 @ 100% fits full 1120x640 at 1.0 zoom
        assert_eq!(compute_launcher_geometry(1920, 1040, 1.0), (1120.0, 640.0, 1.0));

        // 1366x768 @ 125% scaling (work area ~1366x728 px = 1092x582 logical) must shrink & zoom
        let (lw, lh, zoom) = compute_launcher_geometry(1366, 728, 1.25);
        assert!(zoom < 1.0 && zoom >= 0.4);
        assert!(lw * 1.25 <= 1366.0);
        assert!(lh * 1.25 <= 728.0);
    }

    #[test]
    fn rail_docking_never_panics_on_short_or_narrow_work_areas() {
        // Short work area (< 420px) previously panicked in clamp(420, work_h)
        let (x, y, w, h) = compute_rail_dock_rect((100, 20, 900, 300), (0, 0, 1280, 360), RailSide::Right);
        assert!(h <= 360 && h > 0);
        assert!(w <= 1280 && w > 0);
        assert!(x >= 0 && x + w <= 1280);
        assert!(y >= 0 && y + h <= 360);

        // Degenerate tiny work area still produces bounded geometry without panicking
        let (x2, y2, w2, h2) = compute_rail_dock_rect((0, 0, 100, 100), (0, 0, 200, 150), RailSide::Left);
        assert_eq!(w2, 200);
        assert_eq!(h2, 150);
        assert_eq!(x2, 0);
        assert_eq!(y2, 0);
    }

    #[test]
    fn companion_ipc_allowlist_blocks_privileged_launcher_commands() {
        for allowed in [
            "toggle_rail",
            "toggle_hud",
            "toggle_hud_lock",
            "set_hud_lock",
            "snap_rail",
            "start_drag",
            "open_console",
            "open_launcher",
            "open_external_url",
        ] {
            assert!(is_companion_allowlisted_action(allowed), "{allowed} should be allowlisted");
        }
        for forbidden in [
            "launch_game",
            "run_action",
            "save_settings",
            "pick_exe_file",
            "ak_set_client_exe",
            "import_dropped_file",
            "ak_import_dropped_media",
            "delete_custom_media",
            "ak_clear_cache",
            "activate_slot",
            "check_version_status",
            "ak_check_version_status",
            "sync_gamedata",
            "ak_sync_gamedata",
            "verify_client_symbols",
            "ak_verify_client_symbols",
            "window_close",
        ] {
            assert!(!is_companion_allowlisted_action(forbidden), "{forbidden} must NOT be allowlisted");
        }
    }
}
