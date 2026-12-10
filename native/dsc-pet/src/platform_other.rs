#![cfg(not(any(target_os = "windows", target_os = "macos")))]

use crate::display::{DisplayLayout, RectI};
use tauri::{LogicalPosition, LogicalSize, Position, Size, WebviewWindow};

pub fn enumerate_displays() -> DisplayLayout {
    DisplayLayout::default()
}

pub fn get_cursor_dip(_layout: &DisplayLayout) -> Option<(i32, i32)> {
    None
}

pub fn configure_pet_window<F>(_window: &WebviewWindow, _on_process_failed: F)
where
    F: Fn(String, bool) + Send + Sync + 'static,
{
}

pub fn show_inactive(window: &WebviewWindow) {
    let _ = window.show();
}

pub fn hide_window(window: &WebviewWindow) {
    let _ = window.hide();
}

pub fn is_window_visible(window: &WebviewWindow) -> bool {
    window.is_visible().unwrap_or(false)
}

pub fn set_window_bounds_dip(window: &WebviewWindow, rect: RectI, _layout: &DisplayLayout) {
    let _ = window.set_position(Position::Logical(LogicalPosition::new(
        f64::from(rect.x),
        f64::from(rect.y),
    )));
    let _ = window.set_size(Size::Logical(LogicalSize::new(
        f64::from(rect.width.max(1)),
        f64::from(rect.height.max(1)),
    )));
}

pub fn get_window_bounds_dip(window: &WebviewWindow, _layout: &DisplayLayout) -> Option<RectI> {
    let scale = window.scale_factor().unwrap_or(1.0);
    let pos = window.outer_position().ok()?;
    let size = window.outer_size().ok()?;
    Some(RectI::new(
        (f64::from(pos.x) / scale).round() as i32,
        (f64::from(pos.y) / scale).round() as i32,
        (f64::from(size.width) / scale).round() as i32,
        (f64::from(size.height) / scale).round() as i32,
    ))
}

pub fn prepare_menu_popup(_window: &WebviewWindow) {}
