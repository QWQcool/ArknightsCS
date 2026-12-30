#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod launcher;
mod protocol;

use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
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

use windows_sys::Win32::Foundation::{
    BOOL, HINSTANCE, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM,
};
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
use windows_sys::Win32::UI::Shell::{
    Shell_NotifyIconW, NIF_ICON, NIF_MESSAGE, NIF_TIP, NIM_ADD, NIM_DELETE, NOTIFYICONDATAW,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    AppendMenuW, CreatePopupMenu, CreateWindowExW, DefWindowProcW, DestroyIcon, DestroyMenu,
    DestroyWindow, EnumWindows, GetCursorPos, GetSystemMetrics, GetWindowLongPtrW, GetWindowRect,
    GetWindowThreadProcessId, IsIconic, IsWindowVisible, LoadIconW, LoadImageW, PostMessageW,
    RegisterClassW, RegisterWindowMessageW, SetForegroundWindow, SetWindowLongPtrW, SetWindowPos,
    TrackPopupMenu, UnregisterClassW, GWLP_USERDATA, GWL_EXSTYLE, HICON, HWND_TOPMOST,
    IDI_APPLICATION, IMAGE_ICON, LR_DEFAULTSIZE, MF_CHECKED, MF_SEPARATOR, MF_STRING,
    MF_UNCHECKED, SM_CXSMICON, SM_CYSMICON, SWP_NOACTIVATE, SWP_NOZORDER, TPM_NONOTIFY,
    TPM_RETURNCMD, TPM_RIGHTBUTTON, WM_APP, WM_CONTEXTMENU, WM_LBUTTONDBLCLK, WM_LBUTTONUP,
    WM_NULL, WM_RBUTTONUP, WNDCLASSW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_POPUP,
};

use launcher::{
    discover_bridge_status, dispatch_launcher_ipc, find_arknights_pids,
    is_allowed_companion_external_url, is_companion_allowlisted_action, is_trusted_companion_uri,
    is_trusted_launcher_uri, load_settings_map, local_app_data_dir, normalize_loopback_origin,
    resolve_active_ports, shell_open_target, CompanionSnapshot, LauncherContext, LauncherEffect,
};
use protocol::{is_supported_bgm_ext, ProtocolWorkerPool};

#[link(name = "kernel32")]
extern "system" {
    fn GetModuleHandleW(lpmodulename: *const u16) -> HINSTANCE;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CompanionPaneKind {
    Console,
    Rail,
    Hud,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TrayAction {
    OpenLauncher,
    OpenConsole,
    ToggleHud,
    ToggleRail,
    QuitApp,
}

#[derive(Debug, Clone)]
enum UserEvent {
    CompanionIpc { uri: String, body: String },
    LauncherIpc { uri: String, body: String },
    InternalCompanionAction(Value),
    TrayAction(TrayAction),
    BridgePolled {
        url: String,
        ready: bool,
        game_running: bool,
    },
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

// ---------------------------------------------------------------------------
// Native Win32 System Tray (Shell_NotifyIconW)
// ---------------------------------------------------------------------------

const WM_TRAYICON: u32 = WM_APP + 1;
const TRAY_ICON_UID: u32 = 1;
const TRAY_TOOLTIP: &str = "ArknightsCS 启动器 & 战术伴侣";

const IDM_TRAY_OPEN_LAUNCHER: usize = 1001;
const IDM_TRAY_OPEN_CONSOLE: usize = 1002;
const IDM_TRAY_TOGGLE_HUD: usize = 1003;
const IDM_TRAY_TOGGLE_RAIL: usize = 1004;
const IDM_TRAY_QUIT_APP: usize = 1005;

fn wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn build_tray_nid(hwnd: HWND, hicon: HICON) -> NOTIFYICONDATAW {
    let mut nid: NOTIFYICONDATAW = unsafe { std::mem::zeroed() };
    nid.cbSize = std::mem::size_of::<NOTIFYICONDATAW>() as u32;
    nid.hWnd = hwnd;
    nid.uID = TRAY_ICON_UID;
    nid.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
    nid.uCallbackMessage = WM_TRAYICON;
    nid.hIcon = hicon;
    let tip_utf16: Vec<u16> = TRAY_TOOLTIP.encode_utf16().collect();
    let copy_len = tip_utf16.len().min(nid.szTip.len().saturating_sub(1));
    nid.szTip[..copy_len].copy_from_slice(&tip_utf16[..copy_len]);
    nid.szTip[copy_len] = 0;
    nid
}

struct TraySharedState {
    proxy: EventLoopProxy<UserEvent>,
    hud_visible: AtomicBool,
    rail_visible: AtomicBool,
    menu_open: AtomicBool,
    active: AtomicBool,
    taskbar_created_msg: u32,
    hicon: usize,
}

unsafe fn show_tray_popup_menu(hwnd: HWND, state: &TraySharedState) {
    let mut pt: POINT = std::mem::zeroed();
    if GetCursorPos(&mut pt) == 0 {
        return;
    }
    let hmenu = CreatePopupMenu();
    if hmenu.is_null() {
        return;
    }

    let lbl_launcher = wide_null("打开主启动器");
    let lbl_console = wide_null("打开 PRTS 战况台");
    let lbl_hud = wide_null("切换悬浮 DPS HUD");
    let lbl_rail = wide_null("切换战术侧栏");
    let lbl_quit = wide_null("彻底退出 ArknightsCS");

    let hud_flag = MF_STRING
        | if state.hud_visible.load(Ordering::Relaxed) {
            MF_CHECKED
        } else {
            MF_UNCHECKED
        };
    let rail_flag = MF_STRING
        | if state.rail_visible.load(Ordering::Relaxed) {
            MF_CHECKED
        } else {
            MF_UNCHECKED
        };

    let _ = AppendMenuW(
        hmenu,
        MF_STRING,
        IDM_TRAY_OPEN_LAUNCHER,
        lbl_launcher.as_ptr(),
    );
    let _ = AppendMenuW(
        hmenu,
        MF_STRING,
        IDM_TRAY_OPEN_CONSOLE,
        lbl_console.as_ptr(),
    );
    let _ = AppendMenuW(hmenu, hud_flag, IDM_TRAY_TOGGLE_HUD, lbl_hud.as_ptr());
    let _ = AppendMenuW(hmenu, rail_flag, IDM_TRAY_TOGGLE_RAIL, lbl_rail.as_ptr());
    let _ = AppendMenuW(hmenu, MF_SEPARATOR, 0, std::ptr::null());
    let _ = AppendMenuW(hmenu, MF_STRING, IDM_TRAY_QUIT_APP, lbl_quit.as_ptr());

    let _ = SetForegroundWindow(hwnd);
    let selected = TrackPopupMenu(
        hmenu,
        TPM_RETURNCMD | TPM_NONOTIFY | TPM_RIGHTBUTTON,
        pt.x,
        pt.y,
        0,
        hwnd,
        std::ptr::null(),
    );
    let _ = PostMessageW(hwnd, WM_NULL, 0, 0);
    let _ = DestroyMenu(hmenu);

    let action = match selected as usize {
        IDM_TRAY_OPEN_LAUNCHER => Some(TrayAction::OpenLauncher),
        IDM_TRAY_OPEN_CONSOLE => Some(TrayAction::OpenConsole),
        IDM_TRAY_TOGGLE_HUD => Some(TrayAction::ToggleHud),
        IDM_TRAY_TOGGLE_RAIL => Some(TrayAction::ToggleRail),
        IDM_TRAY_QUIT_APP => Some(TrayAction::QuitApp),
        _ => None,
    };
    if let Some(act) = action {
        let _ = state.proxy.send_event(UserEvent::TrayAction(act));
    }
}

unsafe extern "system" fn tray_wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const TraySharedState;
    if !ptr.is_null() {
        let state = &*ptr;
        if msg == WM_TRAYICON {
            let ev = (lparam as u32) & 0xFFFF;
            if ev == WM_LBUTTONUP || ev == WM_LBUTTONDBLCLK {
                let _ = state
                    .proxy
                    .send_event(UserEvent::TrayAction(TrayAction::OpenLauncher));
                return 0;
            }
            if ev == WM_RBUTTONUP || ev == WM_CONTEXTMENU {
                if !state.menu_open.swap(true, Ordering::SeqCst) {
                    show_tray_popup_menu(hwnd, state);
                    state.menu_open.store(false, Ordering::SeqCst);
                }
                return 0;
            }
        } else if state.taskbar_created_msg != 0
            && msg == state.taskbar_created_msg
            && state.active.load(Ordering::SeqCst)
        {
            let nid = build_tray_nid(hwnd, state.hicon as HICON);
            let _ = Shell_NotifyIconW(NIM_ADD, &nid);
            return 0;
        }
    }
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

struct SystemTray {
    hwnd: HWND,
    hinstance: HINSTANCE,
    class_name: Vec<u16>,
    hicon: HICON,
    owns_icon: bool,
    nid: NOTIFYICONDATAW,
    shared: Arc<TraySharedState>,
}

impl SystemTray {
    fn new(proxy: EventLoopProxy<UserEvent>) -> Option<Self> {
        unsafe {
            let hinstance = GetModuleHandleW(std::ptr::null());
            let class_name = wide_null(&format!("ArknightsCSTrayHost_{}", std::process::id()));
            let window_title = wide_null("ArknightsCSTrayHost");

            let mut wc: WNDCLASSW = std::mem::zeroed();
            wc.lpfnWndProc = Some(tray_wnd_proc);
            wc.hInstance = hinstance;
            wc.lpszClassName = class_name.as_ptr();

            if RegisterClassW(&wc) == 0 {
                return None;
            }

            // Hidden 0x0 top-level tool window so SetForegroundWindow + TrackPopupMenu
            // outside-click dismissal and TaskbarCreated broadcasts work reliably on Win10/11.
            let hwnd = CreateWindowExW(
                WS_EX_TOOLWINDOW,
                class_name.as_ptr(),
                window_title.as_ptr(),
                WS_POPUP,
                0,
                0,
                0,
                0,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                hinstance,
                std::ptr::null_mut(),
            );
            if hwnd.is_null() {
                let _ = UnregisterClassW(class_name.as_ptr(), hinstance);
                return None;
            }

            let cx = GetSystemMetrics(SM_CXSMICON).max(16);
            let cy = GetSystemMetrics(SM_CYSMICON).max(16);
            let mut owns_icon = true;
            let mut hicon = LoadImageW(
                hinstance,
                APP_ICON_RESOURCE_ID as usize as *const u16,
                IMAGE_ICON,
                cx,
                cy,
                0,
            ) as HICON;
            if hicon.is_null() {
                hicon = LoadImageW(
                    hinstance,
                    APP_ICON_RESOURCE_ID as usize as *const u16,
                    IMAGE_ICON,
                    0,
                    0,
                    LR_DEFAULTSIZE,
                ) as HICON;
            }
            if hicon.is_null() {
                owns_icon = false;
                hicon = LoadIconW(std::ptr::null_mut(), IDI_APPLICATION);
            }

            let taskbar_msg_name = wide_null("TaskbarCreated");
            let taskbar_created_msg = RegisterWindowMessageW(taskbar_msg_name.as_ptr());

            let shared = Arc::new(TraySharedState {
                proxy,
                hud_visible: AtomicBool::new(false),
                rail_visible: AtomicBool::new(false),
                menu_open: AtomicBool::new(false),
                active: AtomicBool::new(true),
                taskbar_created_msg,
                hicon: hicon as usize,
            });
            let raw_ptr = Arc::into_raw(Arc::clone(&shared));
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, raw_ptr as isize);

            let nid = build_tray_nid(hwnd, hicon);
            if Shell_NotifyIconW(NIM_ADD, &nid) == 0 {
                shared.active.store(false, Ordering::SeqCst);
                let prev = SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
                let _ = DestroyWindow(hwnd);
                if prev != 0 {
                    let _ = Arc::from_raw(prev as *const TraySharedState);
                }
                if owns_icon && !hicon.is_null() {
                    let _ = DestroyIcon(hicon);
                }
                let _ = UnregisterClassW(class_name.as_ptr(), hinstance);
                return None;
            }

            Some(Self {
                hwnd,
                hinstance,
                class_name,
                hicon,
                owns_icon,
                nid,
                shared,
            })
        }
    }

    fn sync_pane_visibility(&self, hud_visible: bool, rail_visible: bool) {
        self.shared.hud_visible.store(hud_visible, Ordering::Relaxed);
        self.shared
            .rail_visible
            .store(rail_visible, Ordering::Relaxed);
    }

    fn cleanup(&mut self) {
        if !self.shared.active.swap(false, Ordering::SeqCst) {
            return;
        }
        unsafe {
            let _ = Shell_NotifyIconW(NIM_DELETE, &self.nid);
            if !self.hwnd.is_null() {
                let prev = SetWindowLongPtrW(self.hwnd, GWLP_USERDATA, 0);
                let _ = DestroyWindow(self.hwnd);
                self.hwnd = std::ptr::null_mut();
                if prev != 0 {
                    let _ = Arc::from_raw(prev as *const TraySharedState);
                }
            }
            if self.owns_icon && !self.hicon.is_null() {
                let _ = DestroyIcon(self.hicon);
                self.hicon = std::ptr::null_mut();
            }
            let _ = UnregisterClassW(self.class_name.as_ptr(), self.hinstance);
        }
    }
}

impl Drop for SystemTray {
    fn drop(&mut self) {
        self.cleanup();
    }
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
struct AutoLinkState {
    session_linked: bool,
    auto_opened_hud: bool,
    auto_opened_rail: bool,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
struct AutoLinkDecision {
    open_hud: bool,
    open_rail: bool,
    close_hud: bool,
    close_rail: bool,
}

#[allow(clippy::too_many_arguments)]
fn evaluate_auto_companion_transition(
    state: &mut AutoLinkState,
    prev_game_running: bool,
    cur_game_running: bool,
    bridge_ready: bool,
    auto_companion_on_game: bool,
    auto_open_rail: bool,
    hud_currently_visible: bool,
    rail_currently_visible: bool,
) -> AutoLinkDecision {
    let mut decision = AutoLinkDecision::default();
    if !cur_game_running {
        if prev_game_running
            || state.session_linked
            || state.auto_opened_hud
            || state.auto_opened_rail
        {
            if state.auto_opened_hud && hud_currently_visible {
                decision.close_hud = true;
            }
            if state.auto_opened_rail && rail_currently_visible {
                decision.close_rail = true;
            }
            state.session_linked = false;
            state.auto_opened_hud = false;
            state.auto_opened_rail = false;
        }
        return decision;
    }

    if !state.session_linked && bridge_ready {
        state.session_linked = true;
        if auto_companion_on_game {
            if !hud_currently_visible {
                decision.open_hud = true;
                state.auto_opened_hud = true;
            }
            if auto_open_rail && !rail_currently_visible {
                decision.open_rail = true;
                state.auto_opened_rail = true;
            }
        }
    }
    decision
}

fn should_hide_launcher_on_close(
    force_quit: bool,
    close_to_tray: bool,
    tray_initialized: bool,
    keep_companion: bool,
    any_companion_visible: bool,
) -> bool {
    !force_quit && ((close_to_tray && tray_initialized) || (keep_companion && any_companion_visible))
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

const HUD_LOGICAL_WIDTH: f64 = 430.0;
const HUD_INITIAL_HEIGHT: f64 = 96.0;
const HUD_MIN_HEIGHT: f64 = 72.0;
const HUD_MAX_HEIGHT: f64 = 440.0;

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
        .with_undecorated_shadow(false)
        .with_resizable(false)
        .with_skip_taskbar(true)
        .with_always_on_top(true)
        .with_inner_size(LogicalSize::new(HUD_LOGICAL_WIDTH, HUD_INITIAL_HEIGHT))
        .with_position(LogicalPosition::new(36.0, 120.0))
        .with_visible(true)
        .build(elwt)
        .expect("Failed to create transparent HUD window");
    apply_ex_style(&window, WS_EX_TOOLWINDOW as isize);
    if hud_locked {
        let _ = window.set_ignore_cursor_events(true);
    }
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
    system_tray: Option<&SystemTray>,
    snapshot: CompanionSnapshot,
    req_id: Option<&str>,
) {
    if let Some(tray) = system_tray {
        tray.sync_pane_visibility(snapshot.hud_visible, snapshot.rail_visible);
    }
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
    ) || is_supported_bgm_ext(&ext)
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
    system_tray: Option<&SystemTray>,
    auto_link_state: &mut AutoLinkState,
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
                let was_hidden = !l.visible;
                l.visible = true;
                l.window.set_visible(true);
                l.window.set_minimized(false);
                l.window.set_focus();
                unsafe {
                    let _ = SetForegroundWindow(l.window.hwnd() as HWND);
                }
                if was_hidden {
                    push_launcher_js(
                        Some(&*l),
                        &json!({
                            "type": "window_visibility_changed",
                            "visible": true,
                        }),
                    );
                }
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
                } else {
                    auto_link_state.auto_opened_rail = false;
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
            push_companion_state_to_launcher(launcher_pane.as_ref(), system_tray, snap, req_id);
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
                    let vis_msg = json!({ "type": "hud_visibility", "visible": true });
                    broadcast_companion_js(&[Some(hud)], &vis_msg);
                } else {
                    auto_link_state.auto_opened_hud = false;
                    let vis_msg = json!({ "type": "hud_visibility", "visible": false });
                    broadcast_companion_js(&[Some(hud)], &vis_msg);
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
            push_companion_state_to_launcher(launcher_pane.as_ref(), system_tray, snap, req_id);
        }
        "show_console" | "open_console" => {
            if let Some(console) = console_pane.as_mut() {
                console.visible = true;
                console.window.set_visible(true);
                console.window.set_minimized(false);
                console.window.set_focus();
                unsafe {
                    let _ = SetForegroundWindow(console.window.hwnd() as HWND);
                }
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
            push_companion_state_to_launcher(launcher_pane.as_ref(), system_tray, snap, req_id);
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
            push_companion_state_to_launcher(launcher_pane.as_ref(), system_tray, snap, req_id);
        }
        "drag_hud" | "start_drag" => {
            if !*hud_locked {
                if let Some(hud) = hud_pane.as_ref() {
                    let _ = hud.window.drag_window();
                }
            }
        }
        "resize_hud" => {
            if let Some(h_raw) = v.get("height").and_then(|x| x.as_f64()) {
                if h_raw.is_finite() {
                    let h = h_raw.clamp(HUD_MIN_HEIGHT, HUD_MAX_HEIGHT).ceil();
                    if let Some(hud) = hud_pane.as_ref() {
                        hud.window
                            .set_inner_size(LogicalSize::new(HUD_LOGICAL_WIDTH, h));
                    }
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
    let mut game_running = !find_arknights_pids().is_empty();
    let active_bridge_origin = Arc::new(RwLock::new(base_url.clone()));

    let data_dir = local_app_data_dir().join("webview2_data");
    let _ = fs::create_dir_all(&data_dir);
    let mut web_ctx = WebContext::new(Some(data_dir));

    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    let mut system_tray = SystemTray::new(proxy.clone());
    let tray_initialized = system_tray.is_some();

    // Background bridge readiness, port rediscovery & game process poller (never blocks the UI event loop).
    {
        let poll_cli = cli_url.clone();
        let poll_proxy = proxy.clone();
        let _ = thread::Builder::new()
            .name("ak-bridge-poller".to_string())
            .spawn(move || loop {
                thread::sleep(Duration::from_millis(1500));
                let (url, ready) = discover_bridge_status(&poll_cli);
                let running = !find_arknights_pids().is_empty();
                if poll_proxy
                    .send_event(UserEvent::BridgePolled {
                        url,
                        ready,
                        game_running: running,
                    })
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

    if let Some(tray) = system_tray.as_ref() {
        tray.sync_pane_visibility(
            hud_pane.as_ref().map(|p| p.visible).unwrap_or(false),
            rail_pane.as_ref().map(|p| p.visible).unwrap_or(false),
        );
    }

    let mut auto_link_state = AutoLinkState::default();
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
                        push_companion_state_to_launcher(
                            launcher_pane.as_ref(),
                            system_tray.as_ref(),
                            snap,
                            None,
                        );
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
            Event::UserEvent(UserEvent::TrayAction(tray_action)) => match tray_action {
                TrayAction::OpenLauncher => {
                    let _ = apply_companion_window_action(
                        &json!({ "type": "open_launcher" }),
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
                        system_tray.as_ref(),
                        &mut auto_link_state,
                        &mut launcher_pane,
                        &mut console_pane,
                        &mut rail_pane,
                        &mut hud_pane,
                        &mut rail_side,
                        &mut hud_locked,
                    );
                }
                TrayAction::OpenConsole => {
                    let _ = apply_companion_window_action(
                        &json!({ "type": "open_console" }),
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
                        system_tray.as_ref(),
                        &mut auto_link_state,
                        &mut launcher_pane,
                        &mut console_pane,
                        &mut rail_pane,
                        &mut hud_pane,
                        &mut rail_side,
                        &mut hud_locked,
                    );
                }
                TrayAction::ToggleHud => {
                    let _ = apply_companion_window_action(
                        &json!({ "type": "toggle_hud" }),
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
                        system_tray.as_ref(),
                        &mut auto_link_state,
                        &mut launcher_pane,
                        &mut console_pane,
                        &mut rail_pane,
                        &mut hud_pane,
                        &mut rail_side,
                        &mut hud_locked,
                    );
                }
                TrayAction::ToggleRail => {
                    let _ = apply_companion_window_action(
                        &json!({ "type": "toggle_rail" }),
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
                        system_tray.as_ref(),
                        &mut auto_link_state,
                        &mut launcher_pane,
                        &mut console_pane,
                        &mut rail_pane,
                        &mut hud_pane,
                        &mut rail_side,
                        &mut hud_locked,
                    );
                }
                TrayAction::QuitApp => {
                    if let Some(tray) = system_tray.as_mut() {
                        tray.cleanup();
                    }
                    launcher_ctx.shutdown_children();
                    *control_flow = ControlFlow::Exit;
                }
            },
            Event::UserEvent(UserEvent::BridgePolled {
                url: next_url,
                ready: next_ready,
                game_running: next_game_running,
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

                let prev_game_running = game_running;
                game_running = next_game_running;
                if prev_game_running != game_running {
                    push_launcher_js(
                        launcher_pane.as_ref(),
                        &json!({
                            "type": "game_running_changed",
                            "running": game_running,
                        }),
                    );
                }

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

                // Automatic Companion Auto-Link when Arknights.exe starts (and bridge connects) or exits.
                let need_auto_eval = prev_game_running != game_running
                    || (game_running && bridge_ready && !auto_link_state.session_linked)
                    || (!game_running
                        && (auto_link_state.session_linked
                            || auto_link_state.auto_opened_hud
                            || auto_link_state.auto_opened_rail));
                if need_auto_eval {
                    let (auto_companion_on_game, auto_open_rail) = if game_running {
                        let settings = load_settings_map(&launcher_ctx);
                        (
                            settings
                                .get("auto_companion_on_game")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(true),
                            settings
                                .get("auto_open_rail")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(false),
                        )
                    } else {
                        (true, false)
                    };
                    let hud_vis = hud_pane.as_ref().map(|p| p.visible).unwrap_or(false);
                    let rail_vis = rail_pane.as_ref().map(|p| p.visible).unwrap_or(false);
                    let decision = evaluate_auto_companion_transition(
                        &mut auto_link_state,
                        prev_game_running,
                        game_running,
                        bridge_ready,
                        auto_companion_on_game,
                        auto_open_rail,
                        hud_vis,
                        rail_vis,
                    );

                    let mut companion_changed = false;
                    if decision.open_hud {
                        if let Some(h) = hud_pane.as_mut() {
                            if !h.visible {
                                h.visible = true;
                                h.window.set_visible(true);
                                let _ = h.window.set_ignore_cursor_events(hud_locked);
                                if h.needs_reload && bridge_ready {
                                    let _ = h.webview.load_url(&format!("{base_url}/?view=hud"));
                                    h.needs_reload = false;
                                }
                                let msg = json!({ "type": "hud_lock_state", "locked": hud_locked });
                                broadcast_companion_js(&[Some(&*h)], &msg);
                                let vis_msg = json!({ "type": "hud_visibility", "visible": true });
                                broadcast_companion_js(&[Some(&*h)], &vis_msg);
                                companion_changed = true;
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
                            companion_changed = true;
                        }
                    }
                    if decision.open_rail {
                        if let Some(r) = rail_pane.as_mut() {
                            if !r.visible {
                                r.visible = true;
                                r.window.set_visible(true);
                                let _ = dock_rail_to_game(&r.window, rail_side);
                                if r.needs_reload && bridge_ready {
                                    let _ = r.webview.load_url(&format!("{base_url}/?view=rail"));
                                    r.needs_reload = false;
                                }
                                companion_changed = true;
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
                            companion_changed = true;
                        }
                    }
                    if decision.close_hud {
                        if let Some(h) = hud_pane.as_mut() {
                            if h.visible {
                                h.visible = false;
                                h.window.set_visible(false);
                                let vis_msg = json!({ "type": "hud_visibility", "visible": false });
                                broadcast_companion_js(&[Some(&*h)], &vis_msg);
                                companion_changed = true;
                            }
                        }
                    }
                    if decision.close_rail {
                        if let Some(r) = rail_pane.as_mut() {
                            if r.visible {
                                r.visible = false;
                                r.window.set_visible(false);
                                companion_changed = true;
                            }
                        }
                    }
                    if companion_changed {
                        let snap = make_companion_snapshot(
                            &console_pane,
                            &rail_pane,
                            &hud_pane,
                            hud_locked,
                        );
                        push_companion_state_to_launcher(
                            launcher_pane.as_ref(),
                            system_tray.as_ref(),
                            snap,
                            None,
                        );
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
                            if hud_locked {
                                let _ = p.window.set_ignore_cursor_events(true);
                            }
                            let vis_msg = json!({ "type": "hud_visibility", "visible": p.visible });
                            broadcast_companion_js(&[Some(&*p)], &vis_msg);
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
                                let vis_msg = json!({ "type": "hud_visibility", "visible": true });
                                broadcast_companion_js(&[Some(&*h)], &vis_msg);
                                auto_link_state.auto_opened_hud = true;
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
                            auto_link_state.auto_opened_hud = true;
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
                                auto_link_state.auto_opened_rail = true;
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
                            auto_link_state.auto_opened_rail = true;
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
                        push_companion_state_to_launcher(
                            launcher_pane.as_ref(),
                            system_tray.as_ref(),
                            snap,
                            None,
                        );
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
                    system_tray.as_ref(),
                    &mut auto_link_state,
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
                        system_tray.as_ref(),
                        &mut auto_link_state,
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
                        "window_close" | "win_close" => {
                            let force_quit = v
                                .get("force_quit")
                                .and_then(|x| x.as_bool())
                                .unwrap_or(false);
                            let settings = load_settings_map(&launcher_ctx);
                            let close_to_tray = settings
                                .get("close_to_tray")
                                .and_then(|x| x.as_bool())
                                .unwrap_or(true);
                            let keep_companion = v
                                .get("keep_companion")
                                .and_then(|x| x.as_bool())
                                .unwrap_or(false);
                            let any_companion_visible =
                                console_pane.as_ref().map(|p| p.visible).unwrap_or(false)
                                    || rail_pane.as_ref().map(|p| p.visible).unwrap_or(false)
                                    || hud_pane.as_ref().map(|p| p.visible).unwrap_or(false);
                            if should_hide_launcher_on_close(
                                force_quit,
                                close_to_tray,
                                tray_initialized,
                                keep_companion,
                                any_companion_visible,
                            ) {
                                if let Some(l) = launcher_pane.as_mut() {
                                    l.visible = false;
                                    l.window.set_visible(false);
                                    push_launcher_js(
                                        Some(&*l),
                                        &json!({
                                            "type": "window_visibility_changed",
                                            "visible": false,
                                        }),
                                    );
                                }
                            } else {
                                if let Some(tray) = system_tray.as_mut() {
                                    tray.cleanup();
                                }
                                launcher_ctx.shutdown_children();
                                *control_flow = ControlFlow::Exit;
                            }
                        }
                        "quit_app" | "ak_quit_app" => {
                            if let Some(tray) = system_tray.as_mut() {
                                tray.cleanup();
                            }
                            launcher_ctx.shutdown_children();
                            *control_flow = ControlFlow::Exit;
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
                                system_tray.as_ref(),
                                &mut auto_link_state,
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
                        | "import_dropped_bgm"
                        | "delete_custom_media"
                        | "list_bgm_tracks"
                        | "ak_list_bgm_tracks"
                        | "pick_bgm_file"
                        | "ak_pick_bgm_file"
                        | "delete_custom_bgm"
                        | "ak_delete_custom_bgm"
                        | "delete_bgm_file"
                        | "delete_bgm_track"
                        | "extract_ak_bgm"
                        | "ak_extract_ak_bgm"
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

                let close_to_tray = load_settings_map(&launcher_ctx)
                    .get("close_to_tray")
                    .and_then(|x| x.as_bool())
                    .unwrap_or(true);
                let stay_in_tray = close_to_tray && tray_initialized;

                if is_launcher {
                    if stay_in_tray {
                        if let Some(l) = launcher_pane.as_mut() {
                            l.visible = false;
                            l.window.set_visible(false);
                            push_launcher_js(
                                Some(&*l),
                                &json!({
                                    "type": "window_visibility_changed",
                                    "visible": false,
                                }),
                            );
                        }
                    } else {
                        if let Some(tray) = system_tray.as_mut() {
                            tray.cleanup();
                        }
                        launcher_ctx.shutdown_children();
                        *control_flow = ControlFlow::Exit;
                    }
                } else if is_console {
                    if stay_in_tray || launcher_pane.as_ref().map(|p| p.visible).unwrap_or(false) {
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
                        push_companion_state_to_launcher(
                            launcher_pane.as_ref(),
                            system_tray.as_ref(),
                            snap,
                            None,
                        );
                    } else {
                        if let Some(tray) = system_tray.as_mut() {
                            tray.cleanup();
                        }
                        launcher_ctx.shutdown_children();
                        *control_flow = ControlFlow::Exit;
                    }
                } else if is_rail {
                    if let Some(rail) = rail_pane.as_mut() {
                        rail.visible = false;
                        rail.window.set_visible(false);
                    }
                    auto_link_state.auto_opened_rail = false;
                    let snap = make_companion_snapshot(
                        &console_pane,
                        &rail_pane,
                        &hud_pane,
                        hud_locked,
                    );
                    push_companion_state_to_launcher(
                        launcher_pane.as_ref(),
                        system_tray.as_ref(),
                        snap,
                        None,
                    );
                    if !stay_in_tray
                        && !any_pane_visible(&launcher_pane, &console_pane, &rail_pane, &hud_pane)
                    {
                        if let Some(tray) = system_tray.as_mut() {
                            tray.cleanup();
                        }
                        launcher_ctx.shutdown_children();
                        *control_flow = ControlFlow::Exit;
                    }
                } else if is_hud {
                    if let Some(hud) = hud_pane.as_mut() {
                        hud.visible = false;
                        hud.window.set_visible(false);
                        let vis_msg = json!({ "type": "hud_visibility", "visible": false });
                        broadcast_companion_js(&[Some(&*hud)], &vis_msg);
                    }
                    auto_link_state.auto_opened_hud = false;
                    let snap = make_companion_snapshot(
                        &console_pane,
                        &rail_pane,
                        &hud_pane,
                        hud_locked,
                    );
                    push_companion_state_to_launcher(
                        launcher_pane.as_ref(),
                        system_tray.as_ref(),
                        snap,
                        None,
                    );
                    if !stay_in_tray
                        && !any_pane_visible(&launcher_pane, &console_pane, &rail_pane, &hud_pane)
                    {
                        if let Some(tray) = system_tray.as_mut() {
                            tray.cleanup();
                        }
                        launcher_ctx.shutdown_children();
                        *control_flow = ControlFlow::Exit;
                    }
                }
            }
            Event::LoopDestroyed => {
                if let Some(tray) = system_tray.as_mut() {
                    tray.cleanup();
                }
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
            "win_close",
            "quit_app",
            "ak_quit_app",
            "list_bgm_tracks",
            "ak_list_bgm_tracks",
            "pick_bgm_file",
            "ak_pick_bgm_file",
            "delete_custom_bgm",
            "ak_delete_custom_bgm",
            "extract_ak_bgm",
            "ak_extract_ak_bgm",
        ] {
            assert!(!is_companion_allowlisted_action(forbidden), "{forbidden} must NOT be allowlisted");
        }
    }

    #[test]
    fn close_to_tray_and_auto_companion_state_machine_behave_deterministically() {
        // Close-to-tray hides launcher unless force_quit is true or tray is disabled/uninitialized
        assert!(should_hide_launcher_on_close(false, true, true, false, false));
        assert!(!should_hide_launcher_on_close(true, true, true, true, true));
        assert!(!should_hide_launcher_on_close(false, false, true, false, false));
        assert!(!should_hide_launcher_on_close(false, true, false, false, false));
        assert!(should_hide_launcher_on_close(false, false, true, true, true));

        // Supported drop media includes visual and BGM audio formats
        assert!(is_supported_drop_media(Path::new("track.flac")));
        assert!(is_supported_drop_media(Path::new("song.mp3")));
        assert!(is_supported_drop_media(Path::new("clip.oga")));
        assert!(!is_supported_drop_media(Path::new("malicious.exe")));

        // Auto-link waits for bridge_ready, opens HUD (+ Rail if configured), and hides auto-opened panes on exit
        let mut st = AutoLinkState::default();
        let d0 = evaluate_auto_companion_transition(&mut st, false, true, false, true, true, false, false);
        assert_eq!(d0, AutoLinkDecision::default());
        assert!(!st.session_linked);

        let d1 = evaluate_auto_companion_transition(&mut st, true, true, true, true, true, false, false);
        assert!(d1.open_hud && d1.open_rail && !d1.close_hud && !d1.close_rail);
        assert!(st.session_linked && st.auto_opened_hud && st.auto_opened_rail);

        // User manually hides HUD mid-session: poller does NOT force-reopen
        st.auto_opened_hud = false;
        let d2 = evaluate_auto_companion_transition(&mut st, true, true, true, true, true, false, true);
        assert_eq!(d2, AutoLinkDecision::default());

        // Game exits: only still-auto-opened Rail hides cleanly, state resets
        let d3 = evaluate_auto_companion_transition(&mut st, true, false, false, true, true, false, true);
        assert!(!d3.close_hud && d3.close_rail);
        assert_eq!(st, AutoLinkState::default());
    }
}
