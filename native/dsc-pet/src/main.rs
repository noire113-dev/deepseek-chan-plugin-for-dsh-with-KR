#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use dsc_pet_native::app::run_app;
use dsc_pet_native::state::CliArgs;

fn main() {
    // SECURITY (M10/S11): Read and immediately scrub DSC_PET_SECRET on the very first lines
    // of main() BEFORE creating any threads or WebView2 (WebView2 child processes inherit env vars).
    let secret = std::env::var("DSC_PET_SECRET").unwrap_or_default();
    std::env::remove_var("DSC_PET_SECRET");

    let args = CliArgs::parse(std::env::args());
    let Some(cli) = args else {
        eprintln!("dsc-pet-native: missing --dsc-pipe, --dsc-assets or DSC_PET_SECRET");
        std::process::exit(1);
    };
    if secret.is_empty() {
        eprintln!("dsc-pet-native: missing --dsc-pipe, --dsc-assets or DSC_PET_SECRET");
        std::process::exit(1);
    }

    run_app(cli, secret);
}
