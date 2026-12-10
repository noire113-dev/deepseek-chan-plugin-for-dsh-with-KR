#![cfg(target_os = "macos")]

use crate::display::{
    cocoa_rect_to_dip, dip_rect_to_cocoa, flip_cocoa_y, DisplayLayout, MacScreenSpec, RectI,
};
use objc2::MainThreadMarker;
use objc2_app_kit::{NSColor, NSEvent, NSScreen, NSWindow, NSWindowCollectionBehavior};
use objc2_foundation::{NSPoint, NSRect, NSSize};
use std::ffi::c_void;
use tauri::WebviewWindow;

const NS_SCREEN_SAVER_WINDOW_LEVEL: isize = 1000;

#[repr(C)]
#[derive(Clone, Copy)]
struct CGPoint {
    x: f64,
    y: f64,
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGEventCreate(source: *const c_void) -> *const c_void;
    fn CGEventGetLocation(event: *const c_void) -> CGPoint;
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFRelease(cf: *const c_void);
}

/// Enumerates screens via `NSScreen` (must run on main thread).
/// Converts Cocoa bottom-left frames/visibleFrames into top-left DIP bounds/workAreas.
pub fn enumerate_displays_main_thread() -> DisplayLayout {
    let Some(mtm) = MainThreadMarker::new() else {
        return DisplayLayout::default();
    };
    let screens = NSScreen::screens(mtm);
    let count = screens.count();
    let mut raw = Vec::with_capacity(count);
    for i in 0..count {
        let screen = screens.objectAtIndex(i);
        let frame = screen.frame();
        let visible = screen.visibleFrame();
        let scale = screen.backingScaleFactor();
        let is_primary = frame.origin.x == 0.0 && frame.origin.y == 0.0;
        let id = format!(
            "mac-{}-{}x{}",
            i + 1,
            frame.size.width.round() as i32,
            frame.size.height.round() as i32
        );
        raw.push(MacScreenSpec {
            id,
            is_primary,
            scale_factor: scale,
            frame: (frame.origin.x, frame.origin.y, frame.size.width, frame.size.height),
            visible_frame: (
                visible.origin.x,
                visible.origin.y,
                visible.size.width,
                visible.size.height,
            ),
        });
    }
    DisplayLayout::from_macos_screens(&raw)
}

pub fn enumerate_displays() -> DisplayLayout {
    enumerate_displays_main_thread()
}

/// Reads global cursor position in top-left DIP coordinates.
/// Uses `CGEventGetLocation` (thread-safe, top-left Quartz global coords), with fallback
/// to `NSEvent::mouseLocation` flipped against the primary screen height.
pub fn get_cursor_dip(layout: &DisplayLayout) -> Option<(i32, i32)> {
    let cg_pt = unsafe {
        let ev = CGEventCreate(std::ptr::null());
        if !ev.is_null() {
            let pt = CGEventGetLocation(ev);
            CFRelease(ev);
            Some(pt)
        } else {
            None
        }
    };
    if let Some(pt) = cg_pt {
        if pt.x.is_finite() && pt.y.is_finite() {
            return Some((pt.x.round() as i32, pt.y.round() as i32));
        }
    }
    let primary_h = layout
        .primary()
        .map(|d| f64::from(d.dip_bounds.height))
        .unwrap_or(1080.0);
    let loc = NSEvent::mouseLocation();
    let flipped_y = flip_cocoa_y(loc.y, primary_h);
    Some((loc.x.round() as i32, flipped_y.round() as i32))
}

fn with_ns_window<R>(window: &WebviewWindow, f: impl FnOnce(&NSWindow) -> R) -> Option<R> {
    let ptr = window.ns_window().ok()?;
    if ptr.is_null() {
        return None;
    }
    let ns_win: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
    Some(f(ns_win))
}

/// Configures transparent floating overlay behavior matching Electron macOS pet:
/// `screen-saver` window level, `canJoinAllSpaces | fullScreenAuxiliary`, clear background, no shadow.
pub fn configure_pet_window<F>(window: &WebviewWindow, _on_process_failed: F)
where
    F: Fn(String, bool) + Send + Sync + 'static,
{
    let _ = with_ns_window(window, |ns_win| {
        ns_win.setLevel(NS_SCREEN_SAVER_WINDOW_LEVEL);
        ns_win.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::FullScreenAuxiliary,
        );
        ns_win.setHasShadow(false);
        ns_win.setOpaque(false);
        let clear = NSColor::clearColor();
        ns_win.setBackgroundColor(Some(&clear));
        ns_win.setAcceptsMouseMovedEvents(true);
    });
}

/// Shows the pet window without activating or stealing focus from DSH.
pub fn show_inactive(window: &WebviewWindow) {
    if with_ns_window(window, |ns_win| {
        ns_win.setLevel(NS_SCREEN_SAVER_WINDOW_LEVEL);
        ns_win.orderFrontRegardless();
    })
    .is_none()
    {
        let _ = window.show();
    }
}

pub fn hide_window(window: &WebviewWindow) {
    let _ = window.hide();
}

pub fn is_window_visible(window: &WebviewWindow) -> bool {
    window.is_visible().unwrap_or(false)
}

pub fn set_window_bounds_dip(window: &WebviewWindow, rect: RectI, layout: &DisplayLayout) {
    let primary_h = layout
        .primary()
        .map(|d| f64::from(d.dip_bounds.height))
        .unwrap_or(1080.0);
    let (cx, cy, cw, ch) = dip_rect_to_cocoa(rect, primary_h);
    let frame = NSRect::new(NSPoint::new(cx, cy), NSSize::new(cw.max(1.0), ch.max(1.0)));
    let _ = with_ns_window(window, |ns_win| {
        ns_win.setFrame_display(frame, true);
    });
}

pub fn get_window_bounds_dip(window: &WebviewWindow, layout: &DisplayLayout) -> Option<RectI> {
    let primary_h = layout
        .primary()
        .map(|d| f64::from(d.dip_bounds.height))
        .unwrap_or(1080.0);
    with_ns_window(window, |ns_win| {
        let frame = ns_win.frame();
        cocoa_rect_to_dip(
            frame.origin.x,
            frame.origin.y,
            frame.size.width,
            frame.size.height,
            primary_h,
        )
    })
}

pub fn prepare_menu_popup(_window: &WebviewWindow) {}
