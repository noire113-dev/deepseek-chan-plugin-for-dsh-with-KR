pub mod app;
pub mod display;
pub mod ipc;
pub mod menu;
pub mod preload;
pub mod profile;
pub mod protocol;
pub mod state;

#[cfg(target_os = "windows")]
pub mod platform_win;
#[cfg(target_os = "macos")]
pub mod platform_mac;
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub mod platform_other;
