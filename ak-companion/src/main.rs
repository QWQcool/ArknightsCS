#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::env;
use std::fs;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use serde_json::Value;
use tao::dpi::{LogicalPosition, LogicalSize, PhysicalPosition, PhysicalSize};
use tao::event::{Event, StartCause, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget};
use tao::platform::windows::WindowExtWindows;
use tao::window::{Window, WindowBuilder};
use wry::{WebContext, WebView, WebViewBuilder};

use windows_sys::Win32::Foundation::{BOOL, CloseHandle, HWND, LPARAM, RECT};
use windows_sys::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS};
use windows_sys::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, VK_CONTROL, VK_H, VK_L, VK_R, VK_SHIFT,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetWindowLongPtrW, GetWindowRect, GetWindowThreadProcessId, IsIconic,
    IsWindowVisible, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE, HWND_TOPMOST, SWP_NOACTIVATE,
    SWP_NOZORDER, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
};

#[derive(Debug, Clone)]
enum UserEvent {
    Ipc(String),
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

fn local_app_data_dir() -> PathBuf {
    let base = env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(env::temp_dir);
    let dir = base.join("ArknightsCS");
    let _ = fs::create_dir_all(&dir);
    dir
}

fn is_pid_alive(pid: u32) -> bool {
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

fn discover_bridge_url(cli_override: &Option<String>) -> String {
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

fn find_arknights_pids() -> Vec<u32> {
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
        if hr != 0 {
            if GetWindowRect(ctx.best_hwnd, &mut rc) == 0 {
                return None;
            }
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

fn apply_ex_style(window: &Window, add_flags: isize) {
    unsafe {
        let hwnd = window.hwnd() as HWND;
        let cur = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, cur | add_flags);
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

fn make_webview(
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
            let _ = proxy.send_event(UserEvent::Ipc(req.body().to_string()));
        });
    if transparent {
        builder = builder.with_background_color((0, 0, 0, 0));
    }
    builder.build(window).expect("Failed to create WebView2 instance")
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
        .with_inner_size(LogicalSize::new(1240.0, 780.0))
        .with_min_inner_size(LogicalSize::new(640.0, 480.0))
        .with_visible(visible)
        .build(elwt)
        .expect("Failed to create console window");
    let url = format!("{base_url}/?view=console");
    let webview = make_webview(&window, web_ctx, &url, false, proxy);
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
    let webview = make_webview(&window, web_ctx, &url, false, proxy);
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
    let webview = make_webview(&window, web_ctx, &url, true, proxy);
    ManagedPane {
        window,
        webview,
        visible: true,
    }
}

fn broadcast_js(panes: &[Option<&ManagedPane>], payload: &Value) {
    let js = format!(
        "window.dispatchEvent(new CustomEvent('ak-native-msg', {{ detail: {} }}));",
        payload
    );
    for p in panes.iter().flatten() {
        let _ = p.webview.evaluate_script(&js);
    }
}

fn is_key_down(vk: u16) -> bool {
    unsafe { (GetAsyncKeyState(vk as i32) as u16 & 0x8000) != 0 }
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let mut cli_url: Option<String> = None;
    let mut initial_mode = String::from("console");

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

    let mut base_url = discover_bridge_url(&cli_url);
    let data_dir = local_app_data_dir().join("webview2_data");
    let _ = fs::create_dir_all(&data_dir);
    let mut web_ctx = WebContext::new(Some(data_dir));

    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    let show_console_initially = initial_mode == "console";
    let mut console_pane = create_console(
        &event_loop,
        &mut web_ctx,
        &base_url,
        proxy.clone(),
        show_console_initially,
    );
    let mut rail_side = RailSide::Right;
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
        Some(create_hud(&event_loop, &mut web_ctx, &base_url, proxy.clone()))
    } else {
        None
    };
    let mut hud_locked = false;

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
                        let msg = serde_json::json!({ "type": "hud_lock_state", "locked": hud_locked });
                        broadcast_js(
                            &[Some(&console_pane), rail_pane.as_ref(), hud_pane.as_ref()],
                            &msg,
                        );
                    }
                }
                if hk_hud && !prev_hk_hud {
                    let _ = proxy.send_event(UserEvent::Ipc(r#"{"type":"toggle_hud"}"#.into()));
                }
                if hk_rail && !prev_hk_rail {
                    let _ = proxy.send_event(UserEvent::Ipc(r#"{"type":"toggle_rail"}"#.into()));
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
                        let _ = console_pane.webview.load_url(&format!("{base_url}/?view=console"));
                        if let Some(rail) = rail_pane.as_ref() {
                            let _ = rail.webview.load_url(&format!("{base_url}/?view=rail"));
                        }
                        if let Some(hud) = hud_pane.as_ref() {
                            let _ = hud.webview.load_url(&format!("{base_url}/?view=hud"));
                        }
                    }
                }
            }
            Event::UserEvent(UserEvent::Ipc(raw)) => {
                if let Ok(v) = serde_json::from_str::<Value>(&raw) {
                    let kind = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
                    match kind {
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
                        }
                        "toggle_hud" => {
                            if let Some(hud) = hud_pane.as_mut() {
                                hud.visible = !hud.visible;
                                hud.window.set_visible(hud.visible);
                            } else {
                                hud_pane = Some(create_hud(elwt, &mut web_ctx, &base_url, proxy.clone()));
                            }
                        }
                        "show_console" => {
                            console_pane.visible = true;
                            console_pane.window.set_visible(true);
                            console_pane.window.set_focus();
                        }
                        "toggle_hud_lock" => {
                            hud_locked = v
                                .get("locked")
                                .and_then(|x| x.as_bool())
                                .unwrap_or(!hud_locked);
                            if let Some(hud) = hud_pane.as_ref() {
                                let _ = hud.window.set_ignore_cursor_events(hud_locked);
                            }
                            let msg = serde_json::json!({ "type": "hud_lock_state", "locked": hud_locked });
                            broadcast_js(
                                &[Some(&console_pane), rail_pane.as_ref(), hud_pane.as_ref()],
                                &msg,
                            );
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
                                let msg = serde_json::json!({ "type": "theme_sync", "theme": theme });
                                broadcast_js(
                                    &[Some(&console_pane), rail_pane.as_ref(), hud_pane.as_ref()],
                                    &msg,
                                );
                            }
                        }
                        "set_hud_opacity" => {
                            if let Some(op) = v.get("opacity").and_then(|x| x.as_u64()) {
                                let msg = serde_json::json!({ "type": "hud_opacity", "opacity": op });
                                broadcast_js(&[hud_pane.as_ref()], &msg);
                            }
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
                let is_console = window_id == console_pane.window.id();
                let is_rail = rail_pane
                    .as_ref()
                    .map(|p| p.window.id() == window_id)
                    .unwrap_or(false);
                let is_hud = hud_pane
                    .as_ref()
                    .map(|p| p.window.id() == window_id)
                    .unwrap_or(false);

                if is_console {
                    *control_flow = ControlFlow::Exit;
                } else if is_rail {
                    if let Some(rail) = rail_pane.as_mut() {
                        rail.visible = false;
                        rail.window.set_visible(false);
                        if !console_pane.visible && !hud_pane.as_ref().map(|h| h.visible).unwrap_or(false) {
                            *control_flow = ControlFlow::Exit;
                        }
                    }
                } else if is_hud {
                    if let Some(hud) = hud_pane.as_mut() {
                        hud.visible = false;
                        hud.window.set_visible(false);
                        if !console_pane.visible && !rail_pane.as_ref().map(|r| r.visible).unwrap_or(false) {
                            *control_flow = ControlFlow::Exit;
                        }
                    }
                }
            }
            _ => {}
        }
    });
}
