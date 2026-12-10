use crate::display::{DisplayLayout, RectI};
use crate::ipc::{attach_seq, run_ipc_client};
use crate::menu::{build_context_menu, resolve_menu_action, MenuAction};
use crate::preload::PRELOAD_SCRIPT;
use crate::profile::{acquire_profile_dir, default_profile_base, PROFILE_LIMIT};
use crate::protocol::{handle_protocol_request, is_allowed_navigation_url, start_url};
use crate::state::{
    AvatarConfig, CliArgs, Hitbox, LogDeduper, MenuState, PerfConfig, StaleTracker, TrackState,
    ATTACH_WAIT_MS, AVATAR_WAIT_MS, WIN_H, WIN_W,
};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tokio::sync::{mpsc, Notify};

#[cfg(target_os = "windows")]
use crate::platform_win as platform;
#[cfg(target_os = "macos")]
use crate::platform_mac as platform;
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
use crate::platform_other as platform;

const PLACE_SETTLE_DELAY_MS: u64 = 60;
const PLACE_SETTLE_MAX_TRIES: u32 = 8;

struct InnerState {
    seq: Option<i64>,
    wanted: bool,
    page_ready: bool,
    pending_to_page: Vec<Value>,
    avatar: AvatarConfig,
    avatar_known: bool,
    booted_avatar_key: Option<String>,
    perf: PerfConfig,
    booted_perf_key: Option<String>,
    stale: StaleTracker,
    log_deduper: LogDeduper,
    menu_state: MenuState,
    hitbox: Option<Hitbox>,
    force_accept: bool,
    accepting: bool,
    track: TrackState,
    win_size: (i32, i32),
    target_bounds: Option<RectI>,
    applied_bounds: Option<RectI>,
    last_bounds: RectI,
    last_heartbeat: Instant,
}

pub struct AppRuntime {
    assets_dir: PathBuf,
    tx_host: mpsc::UnboundedSender<String>,
    inner: Mutex<InnerState>,
    layout: Mutex<DisplayLayout>,
    avatar_notify: Notify,
    visible: AtomicBool,
    exiting: AtomicBool,
    attach_gen: AtomicU64,
    place_gen: AtomicU64,
    track_gen: AtomicU64,
}

impl AppRuntime {
    fn new(assets_dir: PathBuf, tx_host: mpsc::UnboundedSender<String>, initial_layout: DisplayLayout) -> Self {
        let stale = StaleTracker::new(&assets_dir);
        Self {
            assets_dir,
            tx_host,
            inner: Mutex::new(InnerState {
                seq: None,
                wanted: false,
                page_ready: false,
                pending_to_page: Vec::new(),
                avatar: AvatarConfig::default(),
                avatar_known: false,
                booted_avatar_key: None,
                perf: PerfConfig::default(),
                booted_perf_key: None,
                stale,
                log_deduper: LogDeduper::new(),
                menu_state: MenuState::default(),
                hitbox: None,
                force_accept: false,
                accepting: false,
                track: TrackState::default(),
                win_size: (WIN_W, WIN_H),
                target_bounds: None,
                applied_bounds: None,
                last_bounds: RectI::new(0, 0, WIN_W, WIN_H),
                last_heartbeat: Instant::now(),
            }),
            layout: Mutex::new(initial_layout),
            avatar_notify: Notify::new(),
            visible: AtomicBool::new(false),
            exiting: AtomicBool::new(false),
            attach_gen: AtomicU64::new(0),
            place_gen: AtomicU64::new(0),
            track_gen: AtomicU64::new(0),
        }
    }

    pub fn avatar_dir(&self) -> String {
        self.inner.lock().unwrap().avatar.dir.clone()
    }

    pub fn to_host(&self, message: Value) {
        let seq = self.inner.lock().unwrap().seq;
        let payload = attach_seq(message, seq);
        let mut line = payload.to_string();
        line.push('\n');
        let _ = self.tx_host.send(line);
    }

    pub fn log_to_host(&self, level: &str, text: &str) {
        let accepted = self.inner.lock().unwrap().log_deduper.accept(text);
        if let Some(line) = accepted {
            let lvl = if level == "error" { "error" } else { "warn" };
            self.to_host(json!({ "type": "log", "level": lvl, "text": line }));
        }
    }

    fn eval_page_message(window: &WebviewWindow, message: &Value) {
        if let Ok(raw) = serde_json::to_string(message) {
            let safe = raw.replace('\u{2028}', "\\u2028").replace('\u{2029}', "\\u2029");
            let js = format!("window.__dscPetRecv&&window.__dscPetRecv({safe});");
            let _ = window.eval(&js);
        }
    }

    pub fn to_page(&self, app: &AppHandle, message: Value) {
        let ready = {
            let mut inner = self.inner.lock().unwrap();
            if inner.page_ready {
                true
            } else {
                inner.pending_to_page.push(message.clone());
                false
            }
        };
        if ready {
            if let Some(win) = app.get_webview_window("main") {
                Self::eval_page_message(&win, &message);
            }
        }
    }

    fn set_accept(&self, window: &WebviewWindow, on: bool) {
        let should_apply = {
            let mut inner = self.inner.lock().unwrap();
            if inner.accepting != on {
                inner.accepting = on;
                true
            } else {
                false
            }
        };
        if should_apply {
            let _ = window.set_ignore_cursor_events(!on);
        }
    }

    pub fn check_cursor_once(&self, app: &AppHandle) {
        let Some(win) = app.get_webview_window("main") else {
            return;
        };
        if !self.visible.load(Ordering::Relaxed) {
            self.set_accept(&win, false);
            return;
        }
        let (force, hitbox, cached_bounds) = {
            let inner = self.inner.lock().unwrap();
            (inner.force_accept, inner.hitbox, inner.last_bounds)
        };
        if force {
            self.set_accept(&win, true);
            return;
        }
        let Some(hb) = hitbox else {
            self.set_accept(&win, false);
            return;
        };

        let layout = self.layout.lock().unwrap().clone();
        let Some((cx, cy)) = platform::get_cursor_dip(&layout) else {
            return;
        };
        #[cfg(target_os = "windows")]
        let bounds = platform::get_window_bounds_dip(&win, &layout).unwrap_or(cached_bounds);
        #[cfg(not(target_os = "windows"))]
        let bounds = cached_bounds;

        let inside = hb.contains_window_point(
            f64::from(cx),
            f64::from(cy),
            f64::from(bounds.x),
            f64::from(bounds.y),
        );
        self.set_accept(&win, inside);
    }

    fn refresh_layout_sync(&self) -> DisplayLayout {
        #[cfg(target_os = "windows")]
        {
            let next = platform::enumerate_displays();
            if !next.displays.is_empty() {
                *self.layout.lock().unwrap() = next.clone();
                return next;
            }
        }
        #[cfg(target_os = "macos")]
        {
            let next = platform::enumerate_displays();
            if !next.displays.is_empty() {
                *self.layout.lock().unwrap() = next.clone();
                return next;
            }
        }
        self.layout.lock().unwrap().clone()
    }

    fn send_display(&self, app: &AppHandle, changed: bool, point: Option<(i32, i32)>, request: Option<Value>) {
        let layout = self.refresh_layout_sync();
        if layout.displays.is_empty() {
            return;
        }

        let bounds = {
            let cached = self.inner.lock().unwrap().last_bounds;
            app.get_webview_window("main")
                .and_then(|win| platform::get_window_bounds_dip(&win, &layout))
                .unwrap_or(cached)
        };

        let display = match point {
            Some((px, py)) => layout.display_nearest_dip_point(px, py),
            None => layout.display_matching_dip_rect(bounds),
        };
        let Some(display) = display else {
            return;
        };

        let mut msg = json!({
            "type": "display",
            "display": display.to_view_json(),
            "displays": layout.all_views_json(),
        });
        if changed {
            msg["changed"] = json!(true);
        }
        if let Some(req) = request {
            if !req.is_null() {
                msg["request"] = req;
            }
        }
        self.to_page(app, msg);
    }

    fn reload_if_stale(&self, app: &AppHandle) {
        let should_reload = {
            let mut inner = self.inner.lock().unwrap();
            inner.stale.check_dsc_stale();
            if inner.stale.is_stale() && !self.visible.load(Ordering::Relaxed) {
                inner.stale.clear_stale();
                inner.page_ready = false;
                true
            } else {
                false
            }
        };
        if should_reload {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.eval("location.reload();");
            }
        }
    }

    fn stop_track(&self) {
        self.track_gen.fetch_add(1, Ordering::SeqCst);
        self.inner.lock().unwrap().track.active = false;
    }

    fn start_track(self: &Arc<Self>, app: &AppHandle, grab_x: f64, grab_y: f64, off_x: f64, off_y: f64) {
        {
            let mut inner = self.inner.lock().unwrap();
            if inner.track.active {
                return;
            }
            inner.track = TrackState {
                active: true,
                grab_x,
                grab_y,
                off_x,
                off_y,
            };
        }

        let gen = self.track_gen.fetch_add(1, Ordering::SeqCst) + 1;

        // First tick immediately so window moves to cursor before being shown.
        let initial_cursor = {
            let layout = self.layout.lock().unwrap().clone();
            platform::get_cursor_dip(&layout)
        };
        if let Some((cx, cy)) = initial_cursor {
            let nx = (f64::from(cx) - grab_x - off_x).round() as i32;
            let ny = (f64::from(cy) - grab_y - off_y).round() as i32;
            self.place(app, nx, ny, false);
            self.to_page(app, json!({ "type": "cursor", "x": cx, "y": cy }));
        }

        let rt = Arc::clone(self);
        let app_clone = app.clone();
        std::thread::spawn(move || {
            let mut last = initial_cursor;
            let mut last_cursor_emit = Instant::now();
            while rt.track_gen.load(Ordering::SeqCst) == gen && !rt.exiting.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_millis(4));
                if rt.track_gen.load(Ordering::SeqCst) != gen {
                    break;
                }
                let layout = rt.layout.lock().unwrap().clone();
                let Some((cx, cy)) = platform::get_cursor_dip(&layout) else {
                    continue;
                };
                if last == Some((cx, cy)) {
                    continue;
                }
                last = Some((cx, cy));
                let nx = (f64::from(cx) - grab_x - off_x).round() as i32;
                let ny = (f64::from(cy) - grab_y - off_y).round() as i32;
                rt.place(&app_clone, nx, ny, false);

                // Coalesce cursor IPC to JS (~120Hz cap on Rust + rAF coalescing in preload)
                // while keeping native window placement at full 250Hz (4ms) responsiveness.
                if last_cursor_emit.elapsed() >= Duration::from_millis(8) {
                    last_cursor_emit = Instant::now();
                    rt.to_page(&app_clone, json!({ "type": "cursor", "x": cx, "y": cy }));
                }
            }
        });
    }

    fn apply_bounds_on_main(&self, app: &AppHandle, target: RectI, notify_walk: bool) {
        let app_clone = app.clone();
        let layout = self.layout.lock().unwrap().clone();
        let rt_bounds_cb = if notify_walk {
            Some(app.state::<Arc<AppRuntime>>().inner().clone())
        } else {
            None
        };
        let _ = app.run_on_main_thread(move || {
            if let Some(win) = app_clone.get_webview_window("main") {
                platform::set_window_bounds_dip(&win, target, &layout);
                let actual = platform::get_window_bounds_dip(&win, &layout).unwrap_or(target);
                if let Some(rt) = rt_bounds_cb {
                    rt.inner.lock().unwrap().last_bounds = actual;
                    rt.to_page(
                        &app_clone,
                        json!({
                            "type": "bounds",
                            "bounds": {
                                "x": actual.x,
                                "y": actual.y,
                                "width": actual.width,
                                "height": actual.height,
                            }
                        }),
                    );
                }
            }
        });
    }

    /// Mirrors `pet/placement.cjs`: single atomic `SetWindowPos` + 60ms settle verification
    /// (up to 8 retries) to guard against mixed-DPI `WM_DPICHANGED` drift.
    pub fn place(self: &Arc<Self>, app: &AppHandle, x: i32, y: i32, notify_walk: bool) {
        let target = {
            let mut inner = self.inner.lock().unwrap();
            let (w, h) = inner.win_size;
            let rect = RectI::new(x, y, w, h);
            inner.target_bounds = Some(rect);
            inner.applied_bounds = Some(rect);
            inner.last_bounds = rect;
            rect
        };
        let gen = self.place_gen.fetch_add(1, Ordering::SeqCst) + 1;
        self.apply_bounds_on_main(app, target, notify_walk);
        self.spawn_settle(app, gen, notify_walk);
    }

    pub fn resize(self: &Arc<Self>, app: &AppHandle, w: i32, h: i32) {
        let next_pos = {
            let mut inner = self.inner.lock().unwrap();
            inner.win_size = (w, h);
            let cur = inner.last_bounds;
            if (cur.width - w).abs() <= 1 && (cur.height - h).abs() <= 1 {
                return;
            }
            if let Some(t) = inner.target_bounds {
                (t.x, t.y)
            } else {
                (cur.x, cur.y)
            }
        };
        self.place(app, next_pos.0, next_pos.1, false);
    }

    fn spawn_settle(self: &Arc<Self>, app: &AppHandle, gen: u64, notify_walk: bool) {
        let rt = Arc::clone(self);
        let app_clone = app.clone();
        tauri::async_runtime::spawn(async move {
            for attempt in 1..=PLACE_SETTLE_MAX_TRIES {
                tokio::time::sleep(Duration::from_millis(PLACE_SETTLE_DELAY_MS)).await;
                if rt.place_gen.load(Ordering::SeqCst) != gen || rt.exiting.load(Ordering::Relaxed) {
                    return;
                }
                let (target, applied) = {
                    let inner = rt.inner.lock().unwrap();
                    match (inner.target_bounds, inner.applied_bounds) {
                        (Some(t), Some(a)) => (t, a),
                        _ => return,
                    }
                };

                let layout = rt.layout.lock().unwrap().clone();
                let current = {
                    let (tx, rx) = tokio::sync::oneshot::channel();
                    let app_main = app_clone.clone();
                    let layout_main = layout.clone();
                    let _ = app_clone.run_on_main_thread(move || {
                        let actual = app_main
                            .get_webview_window("main")
                            .and_then(|win| platform::get_window_bounds_dip(&win, &layout_main));
                        let _ = tx.send(actual);
                    });
                    match rx.await {
                        Ok(Some(c)) => c,
                        _ => return,
                    }
                };

                rt.inner.lock().unwrap().last_bounds = current;

                let same = (current.x - target.x).abs() <= 1
                    && (current.y - target.y).abs() <= 1
                    && (current.width - target.width).abs() <= 1
                    && (current.height - target.height).abs() <= 1;
                if same {
                    return;
                }

                let next_applied = if attempt <= 2 {
                    target
                } else {
                    RectI::new(
                        target.x - (current.x - applied.x),
                        target.y - (current.y - applied.y),
                        target.width,
                        target.height,
                    )
                };
                rt.inner.lock().unwrap().applied_bounds = Some(next_applied);
                rt.apply_bounds_on_main(&app_clone, next_applied, notify_walk);
            }
        });
    }

    pub fn hide(&self, app: &AppHandle) {
        self.attach_gen.fetch_add(1, Ordering::SeqCst);
        let was_visible = self.visible.swap(false, Ordering::SeqCst);
        if was_visible {
            let app_clone = app.clone();
            let _ = app.run_on_main_thread(move || {
                if let Some(win) = app_clone.get_webview_window("main") {
                    platform::hide_window(&win);
                    let _ = win.set_ignore_cursor_events(true);
                }
            });
            self.inner.lock().unwrap().accepting = false;
            self.to_host(json!({ "type": "hidden" }));
        }
        self.stop_track();
        self.to_page(app, json!({ "type": "power", "on": false }));
        self.reload_if_stale(app);
    }

    pub fn handle_host_message(self: &Arc<Self>, app: &AppHandle, message: Value) {
        let Some(msg_type) = message.get("type").and_then(|t| t.as_str()) else {
            return;
        };
        match msg_type {
            "avatar" => {
                let next = AvatarConfig::normalize(Some(&message));
                let became_stale = {
                    let mut inner = self.inner.lock().unwrap();
                    inner.avatar = next;
                    inner.avatar_known = true;
                    if let Some(ref booted) = inner.booted_avatar_key {
                        if *booted != inner.avatar.boot_key() {
                            inner.stale.mark_stale();
                            true
                        } else {
                            false
                        }
                    } else {
                        false
                    }
                };
                self.avatar_notify.notify_waiters();
                if became_stale {
                    self.reload_if_stale(app);
                }
            }
            "perf" => {
                let next = PerfConfig::normalize(Some(&message));
                let boot_val = next.boot_json();
                let became_stale = {
                    let mut inner = self.inner.lock().unwrap();
                    inner.perf = next;
                    if let Some(ref booted) = inner.booted_perf_key {
                        if *booted != inner.perf.boot_key() {
                            inner.stale.mark_stale();
                            true
                        } else {
                            false
                        }
                    } else {
                        false
                    }
                };
                if became_stale {
                    self.reload_if_stale(app);
                }
                self.to_page(app, json!({ "type": "cmd", "list": [["perf", [boot_val]]] }));
            }
            "quit" => {
                self.inner.lock().unwrap().wanted = false;
                self.exiting.store(true, Ordering::SeqCst);
                self.stop_track();
                app.exit(0);
            }
            "hide" => {
                self.inner.lock().unwrap().wanted = false;
                self.hide(app);
            }
            "warm" => {
                self.reload_if_stale(app);
            }
            "open" => {
                {
                    let mut inner = self.inner.lock().unwrap();
                    inner.wanted = true;
                    inner.seq = message.get("seq").and_then(|v| v.as_i64());
                }
                self.attach_gen.fetch_add(1, Ordering::SeqCst);
                self.reload_if_stale(app);
                self.to_page(app, message);
            }
            "ping" => {
                self.to_host(json!({ "type": "heartbeat" }));
            }
            _ => {
                // `cmd` and any future host->page messages
                self.to_page(app, message);
            }
        }
    }

    pub fn handle_page_message(self: &Arc<Self>, app: &AppHandle, message: Value) {
        let Some(msg_type) = message.get("type").and_then(|t| t.as_str()) else {
            return;
        };
        match msg_type {
            "move" => {
                let x = message.get("x").and_then(|v| v.as_f64());
                let y = message.get("y").and_then(|v| v.as_f64());
                let walk = message.get("walk").and_then(|v| v.as_bool()).unwrap_or(false);
                if let (Some(xf), Some(yf)) = (x, y) {
                    if xf.is_finite() && yf.is_finite() {
                        self.place(app, xf.round() as i32, yf.round() as i32, walk);
                    }
                }
            }
            "display" => {
                let point = message.get("point").and_then(|p| {
                    let px = p.get("x")?.as_f64()?;
                    let py = p.get("y")?.as_f64()?;
                    if px.is_finite() && py.is_finite() {
                        Some((px.round() as i32, py.round() as i32))
                    } else {
                        None
                    }
                });
                let request = message.get("request").cloned();
                self.send_display(app, false, point, request);
            }
            "track" => {
                let on = message.get("on").and_then(|v| v.as_bool()).unwrap_or(false);
                if !on {
                    self.stop_track();
                } else {
                    let grab_x = message
                        .get("grab")
                        .and_then(|g| g.get("x"))
                        .and_then(|v| v.as_f64())
                        .filter(|v| v.is_finite())
                        .unwrap_or(0.0);
                    let grab_y = message
                        .get("grab")
                        .and_then(|g| g.get("y"))
                        .and_then(|v| v.as_f64())
                        .filter(|v| v.is_finite())
                        .unwrap_or(0.0);
                    let off_x = message
                        .get("off")
                        .and_then(|o| o.get("x"))
                        .and_then(|v| v.as_f64())
                        .filter(|v| v.is_finite())
                        .unwrap_or(0.0);
                    let off_y = message
                        .get("off")
                        .and_then(|o| o.get("y"))
                        .and_then(|v| v.as_f64())
                        .filter(|v| v.is_finite())
                        .unwrap_or(0.0);
                    self.start_track(app, grab_x, grab_y, off_x, off_y);
                }
            }
            "press" => {
                let on = message.get("on").and_then(|v| v.as_bool()).unwrap_or(false);
                self.inner.lock().unwrap().force_accept = on;
                self.check_cursor_once(app);
            }
            "hitbox" => {
                let hb = Hitbox::from_json(message.get("box"));
                self.inner.lock().unwrap().hitbox = hb;
                self.check_cursor_once(app);
            }
            "fit" => {
                let w_raw = message.get("w").and_then(|v| v.as_f64());
                let h_raw = message.get("h").and_then(|v| v.as_f64());
                if let (Some(wf), Some(hf)) = (w_raw, h_raw) {
                    if wf.is_finite() && hf.is_finite() {
                        let layout = self.refresh_layout_sync();
                        let (max_w, max_h) = layout
                            .primary()
                            .map(|d| (d.dip_work_area.width, d.dip_work_area.height))
                            .unwrap_or((1920, 1080));
                        let w = (wf.round() as i32).min(max_w);
                        let h = (hf.round() as i32).min(max_h);
                        if w >= 80 && h >= 80 {
                            self.resize(app, w, h);
                        }
                    }
                }
            }
            "placed" => {
                let wanted = self.inner.lock().unwrap().wanted;
                if wanted {
                    let was_visible = self.visible.swap(true, Ordering::SeqCst);
                    if !was_visible {
                        let app_clone = app.clone();
                        let rt = Arc::clone(self);
                        let _ = app.run_on_main_thread(move || {
                            if let Some(win) = app_clone.get_webview_window("main") {
                                platform::show_inactive(&win);
                                rt.check_cursor_once(&app_clone);
                            }
                        });
                    }
                    self.to_host(json!({ "type": "shown" }));
                }
            }
            "menu" => {
                let snapshot = self.inner.lock().unwrap().menu_state.clone();
                let app_clone = app.clone();
                let _ = app.run_on_main_thread(move || {
                    if let (Some(win), Ok(menu)) = (
                        app_clone.get_webview_window("main"),
                        build_context_menu(&app_clone, &snapshot),
                    ) {
                        platform::prepare_menu_popup(&win);
                        let _ = win.popup_menu(&menu);
                    }
                });
            }
            "state" => {
                if let Some(val) = message.get("value") {
                    self.inner.lock().unwrap().menu_state.update_from_value(val);
                }
            }
            "attach" => {
                self.inner.lock().unwrap().wanted = false;
                self.to_host(message);
                let gen = self.attach_gen.fetch_add(1, Ordering::SeqCst) + 1;
                let rt = Arc::clone(self);
                let app_clone = app.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(ATTACH_WAIT_MS)).await;
                    if rt.attach_gen.load(Ordering::SeqCst) == gen && !rt.exiting.load(Ordering::Relaxed) {
                        rt.hide(&app_clone);
                    }
                });
            }
            "ready" => {
                let queued = {
                    let mut inner = self.inner.lock().unwrap();
                    inner.page_ready = true;
                    std::mem::take(&mut inner.pending_to_page)
                };
                if let Some(win) = app.get_webview_window("main") {
                    for msg in queued {
                        Self::eval_page_message(&win, &msg);
                    }
                }
                self.to_host(message);
            }
            "log" => {
                let level = message.get("level").and_then(|v| v.as_str()).unwrap_or("warn");
                let text = message.get("text").and_then(|v| v.as_str()).unwrap_or("");
                self.log_to_host(level, text);
            }
            _ => {
                // Relay `config` and any unknown messages straight to host (`pet/main.cjs:326`).
                self.to_host(message);
            }
        }
    }

    pub async fn page_config(&self) -> Value {
        let already_known = self.inner.lock().unwrap().avatar_known;
        if !already_known {
            let notified = self.avatar_notify.notified();
            // Re-check after creating notified future to avoid missed wakeups.
            if !self.inner.lock().unwrap().avatar_known {
                let _ = tokio::time::timeout(Duration::from_millis(AVATAR_WAIT_MS), notified).await;
            }
        }
        let mut inner = self.inner.lock().unwrap();
        let avatar_boot = inner.avatar.boot_json();
        let perf_boot = inner.perf.boot_json();
        inner.booted_avatar_key = Some(inner.avatar.boot_key());
        inner.booted_perf_key = Some(inner.perf.boot_key());
        json!({
            "avatar": avatar_boot,
            "perf": perf_boot,
        })
    }

    pub fn record_heartbeat(&self) {
        self.inner.lock().unwrap().last_heartbeat = Instant::now();
        self.to_host(json!({ "type": "heartbeat" }));
    }
}

#[tauri::command]
fn dsc_send(app: AppHandle, state: tauri::State<'_, Arc<AppRuntime>>, message: Value) {
    state.inner().handle_page_message(&app, message);
}

#[tauri::command]
async fn dsc_config(state: tauri::State<'_, Arc<AppRuntime>>) -> Result<Value, String> {
    Ok(state.inner().page_config().await)
}

#[tauri::command]
fn dsc_heartbeat(state: tauri::State<'_, Arc<AppRuntime>>) {
    state.inner().record_heartbeat();
}

fn spawn_cursor_and_display_watcher(runtime: Arc<AppRuntime>, app: AppHandle) {
    std::thread::spawn(move || {
        let mut ticks: u32 = 0;
        let mut last_fingerprint = runtime.layout.lock().unwrap().fingerprint();

        while !runtime.exiting.load(Ordering::Relaxed) {
            if runtime.visible.load(Ordering::Relaxed) {
                runtime.check_cursor_once(&app);
                ticks = ticks.wrapping_add(1);

                // Every ~500ms while visible, detect display add/remove/DPI/workArea changes.
                if ticks.is_multiple_of(17) {
                    #[cfg(target_os = "windows")]
                    {
                        let next = platform::enumerate_displays();
                        if !next.displays.is_empty() {
                            let fp = next.fingerprint();
                            if fp != last_fingerprint {
                                last_fingerprint = fp;
                                *runtime.layout.lock().unwrap() = next;
                                runtime.send_display(&app, true, None, None);
                            }
                        }
                    }
                    #[cfg(target_os = "macos")]
                    {
                        let rt_mac = Arc::clone(&runtime);
                        let app_mac = app.clone();
                        let prev_fp = last_fingerprint.clone();
                        let _ = app.run_on_main_thread(move || {
                            let next = platform::enumerate_displays_main_thread();
                            if !next.displays.is_empty() {
                                let fp = next.fingerprint();
                                if fp != prev_fp {
                                    *rt_mac.layout.lock().unwrap() = next;
                                    rt_mac.send_display(&app_mac, true, None, None);
                                }
                            }
                        });
                        last_fingerprint = runtime.layout.lock().unwrap().fingerprint();
                    }
                }

                std::thread::sleep(Duration::from_millis(30));
            } else {
                // Ensure click-through stays engaged while hidden.
                if let Some(win) = app.get_webview_window("main") {
                    runtime.set_accept(&win, false);
                }
                std::thread::sleep(Duration::from_millis(50));
            }
        }
    });
}

pub fn run_app(args: CliArgs, secret: String) {
    // Acquire exclusive multi-instance WebView user-data directory before creating WebView2.
    let profile_base = default_profile_base();
    let _profile_lock = acquire_profile_dir(&profile_base, PROFILE_LIMIT);
    #[cfg(target_os = "windows")]
    let profile_dir = _profile_lock.dir.clone();

    let (tx_host, rx_host) = mpsc::unbounded_channel::<String>();

    #[cfg(target_os = "windows")]
    let initial_layout = platform::enumerate_displays();
    #[cfg(not(target_os = "windows"))]
    let initial_layout = DisplayLayout::default();

    let runtime = Arc::new(AppRuntime::new(args.assets.clone(), tx_host, initial_layout));
    let runtime_protocol = Arc::clone(&runtime);
    let runtime_setup = Arc::clone(&runtime);
    let runtime_menu = Arc::clone(&runtime);
    let pipe_path = args.pipe;

    let app = tauri::Builder::default()
        .manage(Arc::clone(&runtime))
        .invoke_handler(tauri::generate_handler![dsc_send, dsc_config, dsc_heartbeat])
        .register_asynchronous_uri_scheme_protocol("dscpet", move |_ctx, request, responder| {
            let raw_path = request.uri().path().to_string();
            let assets_root = runtime_protocol.assets_dir.clone();
            let avatar_dir = runtime_protocol.avatar_dir();
            tauri::async_runtime::spawn(async move {
                let response = handle_protocol_request(&raw_path, assets_root, avatar_dir).await;
                responder.respond(response);
            });
        })
        .on_menu_event(move |app, event| {
            let state_snapshot = runtime_menu.inner.lock().unwrap().menu_state.clone();
            if let Some(action) = resolve_menu_action(event.id().as_ref(), &state_snapshot) {
                match action {
                    MenuAction::ToPage(msg) => runtime_menu.to_page(app, msg),
                    MenuAction::ToHost(msg) => runtime_menu.to_host(msg),
                }
            }
        })
        .setup(move |app| {
            #[cfg(target_os = "macos")]
            {
                app.set_activation_policy(tauri::ActivationPolicy::Accessory);
                let mac_layout = platform::enumerate_displays_main_thread();
                if !mac_layout.displays.is_empty() {
                    *runtime_setup.layout.lock().unwrap() = mac_layout;
                }
            }

            let url: tauri::Url = start_url()
                .parse()
                .expect("valid custom protocol start URL");

            #[allow(unused_mut)]
            let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("DeepSeekChan")
                .inner_size(f64::from(WIN_W), f64::from(WIN_H))
                .visible(false)
                .focused(false)
                .decorations(false)
                .transparent(true)
                .shadow(false)
                .always_on_top(true)
                .skip_taskbar(true)
                .resizable(false)
                .maximizable(false)
                .minimizable(false)
                .initialization_script(PRELOAD_SCRIPT)
                .on_navigation(|nav_url| is_allowed_navigation_url(nav_url.as_str()))
                .on_new_window(|_url, _features| tauri::webview::NewWindowResponse::Deny);

            #[cfg(target_os = "windows")]
            {
                builder = builder
                    .data_directory(profile_dir.clone())
                    .additional_browser_args(
                        "--disable-renderer-backgrounding --disable-background-timer-throttling --disable-backgrounding-occluded-windows",
                    );
            }

            let window = builder.build()?;
            let _ = window.set_ignore_cursor_events(true);

            let rt_fail = Arc::clone(&runtime_setup);
            let app_fail = app.handle().clone();
            platform::configure_pet_window(&window, move |reason, fatal| {
                rt_fail.log_to_host("error", &reason);
                if fatal {
                    rt_fail.exiting.store(true, Ordering::SeqCst);
                    app_fail.exit(1);
                }
            });

            // Start 30ms local hitbox click-through & display topology watcher thread.
            spawn_cursor_and_display_watcher(Arc::clone(&runtime_setup), app.handle().clone());

            // Start asynchronous IPC client (overlapped Named Pipe on Windows / UnixStream on macOS).
            let rt_ipc_msg = Arc::clone(&runtime_setup);
            let app_ipc_msg = app.handle().clone();
            let rt_ipc_disc = Arc::clone(&runtime_setup);
            let app_ipc_disc = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                run_ipc_client(
                    pipe_path,
                    secret,
                    rx_host,
                    move |msg| {
                        rt_ipc_msg.handle_host_message(&app_ipc_msg, msg);
                    },
                    move |reason| {
                        if !rt_ipc_disc.exiting.swap(true, Ordering::SeqCst) {
                            eprintln!("dsc-pet-native: {reason}");
                            rt_ipc_disc.stop_track();
                            app_ipc_disc.exit(0);
                        }
                    },
                )
                .await;
            });

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to build dsc-pet-native Tauri app");

    app.run(|_app_handle, event| {
        if let tauri::RunEvent::ExitRequested { .. } = event {
            // Allow clean exit when triggered by quit or pipe disconnect.
        }
    });
}
