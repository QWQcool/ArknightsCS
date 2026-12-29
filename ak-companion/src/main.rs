#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod launcher;
mod protocol;

use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tao::dpi::{LogicalPosition, LogicalSize, PhysicalPosition, PhysicalSize};
use tao::event::{Event, StartCause, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget};
use tao::platform::windows::{IconExtWindows, WindowBuilderExtWindows, WindowExtWindows};
use tao::window::{Icon, Window, WindowBuilder};
use wry::{DragDropEvent, WebContext, WebView, WebViewBuilder};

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
    discover_bridge_url, dispatch_launcher_ipc, find_arknights_pids, local_app_data_dir,
    read_configured_ports, shell_open_target, CompanionSnapshot, LauncherContext, LauncherEffect,
};

#[derive(Debug, Clone)]
enum UserEvent {
    CompanionIpc(String),
    LauncherIpc(String),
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

fn center_window_on_primary_work_area(window: &Window) {
    let work = primary_monitor_work_area();
    let outer = window.outer_size();
    let work_w = (work.right - work.left).max(1);
    let work_h = (work.bottom - work.top).max(1);
    let win_w = outer.width as i32;
    let win_h = outer.height as i32;
    let x = work.left + ((work_w - win_w) / 2).max(0);
    let y = work.top + ((work_h - win_h) / 2).max(0);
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

fn dock_rail_to_game(rail: &Window, side: RailSide) -> bool {
    let Some((_game_hwnd, grc, work)) = find_arknights_window_rect() else {
        return false;
    };
    let rail_w: i32 = 344;
    let gap: i32 = 6;
    let rail_h = (grc.bottom - grc.top).clamp(420, work.bottom - work.top);
    let y = grc.top.clamp(work.top, (work.bottom - rail_h).max(work.top));

    let right_x = grc.right + gap;
    let left_x = grc.left - gap - rail_w;
    let can_right = right_x + rail_w <= work.right;
    let can_left = left_x >= work.left;

    let x = match side {
        RailSide::Right => {
            if can_right {
                right_x
            } else if can_left {
                left_x
            } else {
                work.right - rail_w
            }
        }
        RailSide::Left => {
            if can_left {
                left_x
            } else if can_right {
                right_x
            } else {
                work.left
            }
        }
    };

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
    url: &str,
    transparent: bool,
    proxy: EventLoopProxy<UserEvent>,
) -> WebView {
    let mut builder = WebViewBuilder::new_with_web_context(web_ctx)
        .with_url(url)
        .with_transparent(transparent)
        .with_devtools(cfg!(debug_assertions))
        .with_ipc_handler(move |req| {
            let _ = proxy.send_event(UserEvent::CompanionIpc(req.body().to_string()));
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
    proxy: EventLoopProxy<UserEvent>,
) -> ManagedPane {
    let window = WindowBuilder::new()
        .with_title("ArknightsCS")
        .with_window_icon(load_window_icon())
        .with_taskbar_icon(load_taskbar_icon())
        .with_decorations(false)
        .with_transparent(false)
        .with_inner_size(LogicalSize::new(1120.0, 640.0))
        .with_resizable(false)
        .with_visible(false)
        .build(elwt)
        .expect("Failed to create frameless launcher window");

    apply_win11_rounded_corners(&window);
    center_window_on_primary_work_area(&window);

    let proto_root = repo_root.to_path_buf();
    let ipc_proxy = proxy.clone();
    let dnd_proxy = proxy;

    let webview = WebViewBuilder::new_with_web_context(web_ctx)
        .with_transparent(false)
        .with_background_color((15, 23, 42, 255))
        .with_devtools(cfg!(debug_assertions))
        .with_custom_protocol("aklauncher".to_string(), move |_id, req| {
            protocol::handle_aklauncher_request(&proto_root, req)
        })
        .with_url("http://aklauncher.localhost/index.html")
        .with_ipc_handler(move |req| {
            let _ = ipc_proxy.send_event(UserEvent::LauncherIpc(req.body().to_string()));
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

    window.set_visible(true);

    ManagedPane {
        window,
        webview,
        visible: true,
    }
}

fn create_console(
    elwt: &EventLoopWindowTarget<UserEvent>,
    web_ctx: &mut WebContext,
    base_url: &str,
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
    let webview = make_companion_webview(&window, web_ctx, &url, false, proxy);
    ManagedPane {
        window,
        webview,
        visible,
    }
}

fn create_rail(
    elwt: &EventLoopWindowTarget<UserEvent>,
    web_ctx: &mut WebContext,
    base_url: &str,
    proxy: EventLoopProxy<UserEvent>,
    side: RailSide,
) -> ManagedPane {
    let window = WindowBuilder::new()
        .with_title("ArknightsCS 侧栏")
        .with_window_icon(load_window_icon())
        .with_decorations(false)
        .with_always_on_top(true)
        .with_inner_size(PhysicalSize::new(344u32, 720u32))
        .with_position(PhysicalPosition::new(40i32, 80i32))
        .with_visible(true)
        .build(elwt)
        .expect("Failed to create SideRail window");
    apply_ex_style(&window, (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE) as isize);
    let _ = dock_rail_to_game(&window, side);
    let url = format!("{base_url}/?view=rail");
    let webview = make_companion_webview(&window, web_ctx, &url, false, proxy);
    ManagedPane {
        window,
        webview,
        visible: true,
    }
}

fn create_hud(
    elwt: &EventLoopWindowTarget<UserEvent>,
    web_ctx: &mut WebContext,
    base_url: &str,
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
    let url = format!("{base_url}/?view=hud");
    let webview = make_companion_webview(&window, web_ctx, &url, true, proxy);
    ManagedPane {
        window,
        webview,
        visible: true,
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

fn main() {
    let args: Vec<String> = env::args().collect();
    let mut cli_url: Option<String> = None;
    let mut initial_mode = String::from("launcher");

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--url" if i + 1 < args.len() => {
                cli_url = Some(args[i + 1].clone());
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

    let mut base_url = discover_bridge_url(&cli_url);
    let data_dir = local_app_data_dir().join("webview2_data");
    let _ = fs::create_dir_all(&data_dir);
    let mut web_ctx = WebContext::new(Some(data_dir));

    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    let mut rail_side = RailSide::Right;
    let mut hud_locked = false;

    let mut launcher_pane: Option<ManagedPane> = if initial_mode == "launcher" {
        Some(create_launcher(
            &event_loop,
            &mut web_ctx,
            &repo_root,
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
            proxy.clone(),
        ));
    }

    let mut last_dock_check = Instant::now();
    let mut last_bridge_check = Instant::now();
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
                    let _ = proxy.send_event(UserEvent::CompanionIpc(
                        r#"{"type":"toggle_hud"}"#.into(),
                    ));
                }
                if hk_rail && !prev_hk_rail {
                    let _ = proxy.send_event(UserEvent::CompanionIpc(
                        r#"{"type":"toggle_rail"}"#.into(),
                    ));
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

                // Auto-rediscover bridge port if Arknights restarted on a new port
                if last_bridge_check.elapsed() >= Duration::from_secs(2) {
                    last_bridge_check = Instant::now();
                    let next_url = discover_bridge_url(&cli_url);
                    if next_url != base_url {
                        base_url = next_url;
                        if let Some(console) = console_pane.as_ref() {
                            let _ = console
                                .webview
                                .load_url(&format!("{base_url}/?view=console"));
                        }
                        if let Some(rail) = rail_pane.as_ref() {
                            let _ = rail.webview.load_url(&format!("{base_url}/?view=rail"));
                        }
                        if let Some(hud) = hud_pane.as_ref() {
                            let _ = hud.webview.load_url(&format!("{base_url}/?view=hud"));
                        }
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
                if let Some(first) = paths.iter().find(|p| is_supported_drop_media(p)) {
                    let path_str = first.to_string_lossy().to_string();
                    let all_strs: Vec<String> = paths
                        .iter()
                        .filter(|p| is_supported_drop_media(p))
                        .map(|p| p.to_string_lossy().to_string())
                        .collect();
                    push_launcher_js(
                        launcher_pane.as_ref(),
                        &json!({
                            "type": "file_dropped",
                            "path": path_str,
                            "paths": all_strs,
                        }),
                    );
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
                                changed = true;
                            }
                        } else {
                            hud_pane =
                                Some(create_hud(elwt, &mut web_ctx, &base_url, proxy.clone()));
                            changed = true;
                        }
                    }
                    if rail {
                        if let Some(r) = rail_pane.as_mut() {
                            if !r.visible {
                                r.visible = true;
                                r.window.set_visible(true);
                                let _ = dock_rail_to_game(&r.window, rail_side);
                                changed = true;
                            }
                        } else {
                            rail_pane = Some(create_rail(
                                elwt,
                                &mut web_ctx,
                                &base_url,
                                proxy.clone(),
                                rail_side,
                            ));
                            changed = true;
                        }
                    }
                    if web_gm {
                        let (_, admin_port) = read_configured_ports(&repo_root);
                        let _ = shell_open_target(&format!("http://127.0.0.1:{admin_port}"));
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
            Event::UserEvent(UserEvent::CompanionIpc(raw))
            | Event::UserEvent(UserEvent::LauncherIpc(raw)) => {
                if let Ok(v) = serde_json::from_str::<Value>(&raw) {
                    let kind = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
                    let req_id = v.get("reqId").and_then(|x| x.as_str());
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
                                *control_flow = ControlFlow::Exit;
                            }
                        }
                        "show_launcher" => {
                            if let Some(l) = launcher_pane.as_mut() {
                                l.visible = true;
                                l.window.set_visible(true);
                                l.window.set_minimized(false);
                                l.window.set_focus();
                            } else {
                                launcher_pane = Some(create_launcher(
                                    elwt,
                                    &mut web_ctx,
                                    &repo_root,
                                    proxy.clone(),
                                ));
                            }
                        }

                        // --- Shared Companion Panes (preserved 100% + synced to launcher) ---
                        "toggle_rail" => {
                            if let Some(rail) = rail_pane.as_mut() {
                                rail.visible = !rail.visible;
                                rail.window.set_visible(rail.visible);
                                if rail.visible {
                                    let _ = dock_rail_to_game(&rail.window, rail_side);
                                }
                            } else {
                                rail_pane = Some(create_rail(
                                    elwt,
                                    &mut web_ctx,
                                    &base_url,
                                    proxy.clone(),
                                    rail_side,
                                ));
                            }
                            let snap = make_companion_snapshot(
                                &console_pane,
                                &rail_pane,
                                &hud_pane,
                                hud_locked,
                            );
                            push_companion_state_to_launcher(launcher_pane.as_ref(), snap, req_id);
                        }
                        "toggle_hud" => {
                            if let Some(hud) = hud_pane.as_mut() {
                                hud.visible = !hud.visible;
                                hud.window.set_visible(hud.visible);
                            } else {
                                hud_pane =
                                    Some(create_hud(elwt, &mut web_ctx, &base_url, proxy.clone()));
                            }
                            let snap = make_companion_snapshot(
                                &console_pane,
                                &rail_pane,
                                &hud_pane,
                                hud_locked,
                            );
                            push_companion_state_to_launcher(launcher_pane.as_ref(), snap, req_id);
                        }
                        "show_console" => {
                            if let Some(console) = console_pane.as_mut() {
                                console.visible = true;
                                console.window.set_visible(true);
                                console.window.set_focus();
                            } else {
                                console_pane = Some(create_console(
                                    elwt,
                                    &mut web_ctx,
                                    &base_url,
                                    proxy.clone(),
                                    true,
                                ));
                            }
                            let snap = make_companion_snapshot(
                                &console_pane,
                                &rail_pane,
                                &hud_pane,
                                hud_locked,
                            );
                            push_companion_state_to_launcher(launcher_pane.as_ref(), snap, req_id);
                        }
                        "toggle_hud_lock" => {
                            hud_locked = v
                                .get("locked")
                                .and_then(|x| x.as_bool())
                                .unwrap_or(!hud_locked);
                            if let Some(hud) = hud_pane.as_ref() {
                                let _ = hud.window.set_ignore_cursor_events(hud_locked);
                            }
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
                            push_companion_state_to_launcher(launcher_pane.as_ref(), snap, req_id);
                        }
                        "drag_hud" => {
                            if !hud_locked {
                                if let Some(hud) = hud_pane.as_ref() {
                                    let _ = hud.window.drag_window();
                                }
                            }
                        }
                        "set_rail_side" => {
                            let s = v.get("side").and_then(|x| x.as_str()).unwrap_or("right");
                            rail_side = if s == "left" {
                                RailSide::Left
                            } else {
                                RailSide::Right
                            };
                            if let Some(rail) = rail_pane.as_ref() {
                                if rail.visible {
                                    let _ = dock_rail_to_game(&rail.window, rail_side);
                                }
                            }
                        }
                        "set_theme" => {
                            if let Some(theme) = v.get("theme").and_then(|x| x.as_str()) {
                                let msg = json!({ "type": "theme_sync", "theme": theme });
                                broadcast_companion_js(
                                    &[console_pane.as_ref(), rail_pane.as_ref(), hud_pane.as_ref()],
                                    &msg,
                                );
                            }
                        }
                        "set_hud_opacity" => {
                            if let Some(op) = v.get("opacity").and_then(|x| x.as_u64()) {
                                let msg = json!({ "type": "hud_opacity", "opacity": op });
                                broadcast_companion_js(&[hud_pane.as_ref()], &msg);
                            }
                        }

                        // --- Async Launcher IPC Commands ---
                        "get_state"
                        | "save_settings"
                        | "pick_exe_file"
                        | "pick_media_file"
                        | "import_dropped_file"
                        | "delete_custom_media"
                        | "list_slots"
                        | "activate_slot"
                        | "launch_game"
                        | "run_action"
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
                        *control_flow = ControlFlow::Exit;
                    }
                }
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
}
