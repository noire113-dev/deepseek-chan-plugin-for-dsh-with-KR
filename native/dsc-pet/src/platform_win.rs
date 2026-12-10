#![cfg(target_os = "windows")]

use crate::display::{DisplayLayout, RawMonitor, RectI};
use std::ffi::c_void;
use std::sync::Arc;
use tauri::WebviewWindow;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Controller2, COREWEBVIEW2_COLOR,
    COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
};
use webview2_com::ProcessFailedEventHandler;
use windows::Win32::Foundation::{HWND, LPARAM, POINT, RECT};
use windows::Win32::Graphics::Gdi::{
    EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFOEXW,
};
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetWindowRect, IsWindowVisible, SetForegroundWindow, SetWindowPos, ShowWindow,
    HWND_TOPMOST, MONITORINFOF_PRIMARY, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
    SW_HIDE, SW_SHOWNOACTIVATE,
};
use windows_core::{Interface, BOOL};

unsafe extern "system" fn enum_monitor_proc(
    hmon: HMONITOR,
    _hdc: HDC,
    _rect: *mut RECT,
    data: LPARAM,
) -> BOOL {
    let list = &mut *(data.0 as *mut Vec<RawMonitor>);
    let mut info = MONITORINFOEXW::default();
    info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
    if !GetMonitorInfoW(hmon, &mut info.monitorInfo as *mut _ as *mut _).as_bool() {
        return BOOL(1);
    }

    let mut dpi_x: u32 = 96;
    let mut dpi_y: u32 = 96;
    let scale_factor = if GetDpiForMonitor(hmon, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y).is_ok()
        && dpi_x > 0
    {
        f64::from(dpi_x) / 96.0
    } else {
        1.0
    };

    let nul = info
        .szDevice
        .iter()
        .position(|&c| c == 0)
        .unwrap_or(info.szDevice.len());
    let device_name = String::from_utf16_lossy(&info.szDevice[..nul]);
    let id = if device_name.is_empty() {
        format!("win-mon-{}", list.len() + 1)
    } else {
        device_name
    };

    let rc = info.monitorInfo.rcMonitor;
    let wk = info.monitorInfo.rcWork;
    let is_primary = (info.monitorInfo.dwFlags & MONITORINFOF_PRIMARY) != 0;

    list.push(RawMonitor {
        id,
        is_primary,
        scale_factor,
        phys_bounds: RectI::new(rc.left, rc.top, rc.right - rc.left, rc.bottom - rc.top),
        phys_work_area: RectI::new(wk.left, wk.top, wk.right - wk.left, wk.bottom - wk.top),
    });
    BOOL(1)
}

pub fn enumerate_displays() -> DisplayLayout {
    let mut monitors: Vec<RawMonitor> = Vec::new();
    unsafe {
        let _ = EnumDisplayMonitors(
            None,
            None,
            Some(enum_monitor_proc),
            LPARAM(&mut monitors as *mut Vec<RawMonitor> as isize),
        );
    }
    DisplayLayout::from_windows_monitors(&monitors)
}

pub fn get_cursor_dip(layout: &DisplayLayout) -> Option<(i32, i32)> {
    let mut pt = POINT::default();
    unsafe {
        if GetCursorPos(&mut pt).is_ok() {
            return Some(layout.phys_point_to_dip(pt.x, pt.y));
        }
    }
    None
}

fn hwnd_of(window: &WebviewWindow) -> Option<HWND> {
    let raw: *mut c_void = window.hwnd().ok()?.0;
    Some(HWND(raw))
}

/// Shows the pet window WITHOUT activating or stealing focus from DSH (`SW_SHOWNOACTIVATE`),
/// matching Electron `BrowserWindow.showInactive()`.
pub fn show_inactive(window: &WebviewWindow) {
    if let Some(hwnd) = hwnd_of(window) {
        unsafe {
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
    }
}

pub fn hide_window(window: &WebviewWindow) {
    if let Some(hwnd) = hwnd_of(window) {
        unsafe {
            let _ = ShowWindow(hwnd, SW_HIDE);
        }
    } else {
        let _ = window.hide();
    }
}

pub fn is_window_visible(window: &WebviewWindow) -> bool {
    if let Some(hwnd) = hwnd_of(window) {
        unsafe { IsWindowVisible(hwnd).as_bool() }
    } else {
        window.is_visible().unwrap_or(false)
    }
}

/// Atomically sets position and size in a SINGLE Win32 `SetWindowPos` call using physical
/// coordinates converted from Chromium DIP space (M9: avoids separate set_position + set_size
/// that trigger `WM_DPICHANGED` desync across mixed-DPI monitors).
pub fn set_window_bounds_dip(window: &WebviewWindow, rect: RectI, layout: &DisplayLayout) {
    if let Some(hwnd) = hwnd_of(window) {
        let phys = layout.dip_rect_to_phys(rect);
        unsafe {
            let _ = SetWindowPos(
                hwnd,
                None,
                phys.x,
                phys.y,
                phys.width.max(1),
                phys.height.max(1),
                SWP_NOZORDER | SWP_NOACTIVATE,
            );
        }
    }
}

pub fn get_window_bounds_dip(window: &WebviewWindow, layout: &DisplayLayout) -> Option<RectI> {
    let hwnd = hwnd_of(window)?;
    let mut rc = RECT::default();
    unsafe {
        GetWindowRect(hwnd, &mut rc).ok()?;
    }
    let phys = RectI::new(rc.left, rc.top, rc.right - rc.left, rc.bottom - rc.top);
    Some(layout.phys_rect_to_dip(phys))
}

/// Ensures Win32 popup menus dismiss properly when clicking outside.
pub fn prepare_menu_popup(window: &WebviewWindow) {
    if let Some(hwnd) = hwnd_of(window) {
        unsafe {
            let _ = SetForegroundWindow(hwnd);
        }
    }
}

/// Configures WebView2 transparency, disables default browser context menu,
/// and hooks `ICoreWebView2::add_ProcessFailed` (M10) for crash detection.
pub fn configure_pet_window<F>(window: &WebviewWindow, on_process_failed: F)
where
    F: Fn(String, bool) + Send + Sync + 'static,
{
    let callback = Arc::new(on_process_failed);
    let _ = window.with_webview(move |webview| {
        let controller = webview.controller();
        unsafe {
            // Explicitly force fully transparent WebView2 background (S11).
            if let Ok(ctrl2) = controller.cast::<ICoreWebView2Controller2>() {
                let _ = ctrl2.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR {
                    A: 0,
                    R: 0,
                    G: 0,
                    B: 0,
                });
            }

            if let Ok(core) = controller.CoreWebView2() {
                if let Ok(settings) = core.Settings() {
                    let _ = settings.SetAreDefaultContextMenusEnabled(false);
                }

                let cb = callback.clone();
                let handler = ProcessFailedEventHandler::create(Box::new(move |_sender, args| {
                    if let Some(args) = args {
                        let mut kind = Default::default();
                        if args.ProcessFailedKind(&mut kind).is_ok() {
                            let fatal = kind
                                == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED
                                || kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                                || kind
                                    == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE;
                            cb(format!("pet webview2 process failed (kind={:?})", kind.0), fatal);
                        }
                    }
                    Ok(())
                }));
                let mut token: i64 = 0;
                let _ = core.add_ProcessFailed(&handler, &mut token);
            }
        }
    });
}
