use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

pub const PROTOCOL_VERSION: u32 = 1;
pub const APP_VERSION: &str = "0.11.2";
pub const WIN_W: i32 = 820;
pub const WIN_H: i32 = 1160;
pub const AVATAR_WAIT_MS: u64 = 3000;
pub const ATTACH_WAIT_MS: u64 = 1000;
pub const LOG_CHAR_LIMIT: usize = 500;
pub const LOG_MAX_UNIQUE: usize = 100;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CliArgs {
    pub pipe: String,
    pub assets: PathBuf,
}

impl CliArgs {
    pub fn parse<I: IntoIterator<Item = String>>(args: I) -> Option<Self> {
        let mut pipe = String::new();
        let mut assets = String::new();
        for arg in args {
            if let Some(val) = arg.strip_prefix("--dsc-pipe=") {
                pipe = val.to_string();
            } else if let Some(val) = arg.strip_prefix("--dsc-assets=") {
                assets = val.to_string();
            }
        }
        if pipe.is_empty() || assets.is_empty() {
            return None;
        }
        Some(Self {
            pipe,
            assets: PathBuf::from(assets),
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AvatarConfig {
    pub dir: String,
    pub outline: String,
}

impl Default for AvatarConfig {
    fn default() -> Self {
        Self {
            dir: String::new(),
            outline: "smooth".to_string(),
        }
    }
}

impl AvatarConfig {
    /// Matches `pet/avatar.cjs:normalizeAvatar`:
    /// `dir` is kept only if it is an absolute path; `outline` is `"model"` or `"smooth"`.
    pub fn normalize(message: Option<&Value>) -> Self {
        let obj = message.and_then(|v| v.as_object());
        let dir = obj
            .and_then(|m| m.get("dir"))
            .and_then(|v| v.as_str())
            .map(|s| s.trim())
            .filter(|s| !s.is_empty() && is_absolute_avatar_dir(s))
            .unwrap_or("")
            .to_string();
        let outline = match obj.and_then(|m| m.get("outline")).and_then(|v| v.as_str()) {
            Some("model") => "model".to_string(),
            _ => "smooth".to_string(),
        };
        Self { dir, outline }
    }

    /// Matches `pet/avatar.cjs:avatarKey`.
    pub fn boot_key(&self) -> String {
        if self.dir.is_empty() {
            json!([""]).to_string()
        } else {
            json!([self.dir, self.outline]).to_string()
        }
    }

    /// Matches `pet/avatar.cjs:avatarBoot`.
    pub fn boot_json(&self) -> Value {
        if self.dir.is_empty() {
            json!({ "enabled": false })
        } else {
            json!({ "enabled": true, "outline": self.outline })
        }
    }
}

fn is_absolute_avatar_dir(s: &str) -> bool {
    // Path::is_absolute handles native paths; also recognize POSIX `/...` and Windows `C:\...`
    // consistently across platforms for unit testing.
    if Path::new(s).is_absolute() {
        return true;
    }
    if s.starts_with('/') {
        return true;
    }
    let bytes = s.as_bytes();
    bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PerfConfig {
    pub texture_quality: String,
    pub render_scale: String,
    pub fps_mode: String,
}

impl Default for PerfConfig {
    fn default() -> Self {
        Self {
            texture_quality: "original".to_string(),
            render_scale: "sharp".to_string(),
            fps_mode: "unlimited".to_string(),
        }
    }
}

impl PerfConfig {
    /// Matches `pet/perf.cjs:normalizePerf`.
    pub fn normalize(message: Option<&Value>) -> Self {
        let obj = message.and_then(|v| v.as_object());
        let texture_quality = match obj
            .and_then(|m| m.get("textureQuality"))
            .and_then(|v| v.as_str())
        {
            Some("balanced") => "balanced",
            Some("eco") => "eco",
            _ => "original",
        }
        .to_string();
        let render_scale = match obj
            .and_then(|m| m.get("renderScale"))
            .and_then(|v| v.as_str())
        {
            Some("balanced") => "balanced",
            Some("eco") => "eco",
            _ => "sharp",
        }
        .to_string();
        let fps_mode = match obj.and_then(|m| m.get("fpsMode")).and_then(|v| v.as_str()) {
            Some("adaptive") => "adaptive",
            Some("eco30") => "eco30",
            _ => "unlimited",
        }
        .to_string();
        Self {
            texture_quality,
            render_scale,
            fps_mode,
        }
    }

    /// Matches `pet/perf.cjs:perfBootKey` (only textureQuality requires rig reload).
    pub fn boot_key(&self) -> String {
        self.texture_quality.clone()
    }

    /// Matches `pet/perf.cjs:perfBoot`.
    pub fn boot_json(&self) -> Value {
        json!({
            "textureQuality": self.texture_quality,
            "renderScale": self.render_scale,
            "fpsMode": self.fps_mode,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Hitbox {
    pub l: f64,
    pub t: f64,
    pub r: f64,
    pub b: f64,
}

impl Hitbox {
    pub fn from_json(value: Option<&Value>) -> Option<Self> {
        let obj = value?.as_object()?;
        let l = obj.get("l")?.as_f64()?;
        let t = obj.get("t")?.as_f64()?;
        let r = obj.get("r")?.as_f64()?;
        let b = obj.get("b")?.as_f64()?;
        if [l, t, r, b].iter().all(|v| v.is_finite()) {
            Some(Self { l, t, r, b })
        } else {
            None
        }
    }

    pub fn contains_window_point(&self, cursor_x: f64, cursor_y: f64, win_x: f64, win_y: f64) -> bool {
        cursor_x >= win_x + self.l
            && cursor_x <= win_x + self.r
            && cursor_y >= win_y + self.t
            && cursor_y <= win_y + self.b
    }
}

#[derive(Debug, Clone)]
pub struct MenuState {
    pub size: f64,
    pub outfit: Map<String, Value>,
}

impl Default for MenuState {
    fn default() -> Self {
        Self {
            size: 1.0,
            outfit: Map::new(),
        }
    }
}

impl MenuState {
    pub fn update_from_value(&mut self, value: &Value) {
        if let Some(obj) = value.as_object() {
            if let Some(size) = obj.get("size").and_then(|v| v.as_f64()) {
                if size.is_finite() && size > 0.0 {
                    self.size = size;
                }
            }
            if let Some(outfit) = obj.get("outfit").and_then(|v| v.as_object()) {
                self.outfit = outfit.clone();
            }
        }
    }
}

#[derive(Debug, Clone, Copy, Default)]
pub struct TrackState {
    pub active: bool,
    pub grab_x: f64,
    pub grab_y: f64,
    pub off_x: f64,
    pub off_y: f64,
}

#[derive(Debug, Default)]
pub struct LogDeduper {
    sent: HashSet<String>,
}

impl LogDeduper {
    pub fn new() -> Self {
        Self::default()
    }

    /// Truncates to `LOG_CHAR_LIMIT` chars and deduplicates up to `LOG_MAX_UNIQUE` distinct entries.
    pub fn accept(&mut self, text: &str) -> Option<String> {
        let line: String = text.chars().take(LOG_CHAR_LIMIT).collect();
        if self.sent.len() >= LOG_MAX_UNIQUE || self.sent.contains(&line) {
            return None;
        }
        self.sent.insert(line.clone());
        Some(line)
    }
}

#[derive(Debug)]
pub struct StaleTracker {
    dsc_file: PathBuf,
    last_mtime: Option<SystemTime>,
    stale: bool,
}

impl StaleTracker {
    pub fn new(assets_dir: &Path) -> Self {
        let dsc_file = assets_dir.join("dsc.js");
        let last_mtime = read_mtime(&dsc_file);
        Self {
            dsc_file,
            last_mtime,
            stale: false,
        }
    }

    pub fn check_dsc_stale(&mut self) {
        let now = read_mtime(&self.dsc_file);
        match (now, self.last_mtime) {
            (Some(n), Some(prev)) if n != prev => {
                self.last_mtime = Some(n);
                self.stale = true;
            }
            (Some(n), None) => {
                self.last_mtime = Some(n);
            }
            _ => {}
        }
    }

    pub fn mark_stale(&mut self) {
        self.stale = true;
    }

    pub fn is_stale(&self) -> bool {
        self.stale
    }

    pub fn clear_stale(&mut self) {
        self.stale = false;
    }
}

fn read_mtime(path: &Path) -> Option<SystemTime> {
    std::fs::metadata(path).ok()?.modified().ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread;
    use std::time::Duration;

    #[test]
    fn cli_args_parses_pipe_and_assets() {
        let args = vec![
            "dsc-pet-native.exe".to_string(),
            "--dsc-pipe=\\\\.\\pipe\\dsc-pet-123".to_string(),
            "--dsc-assets=D:\\assets".to_string(),
        ];
        let parsed = CliArgs::parse(args).expect("valid args");
        assert_eq!(parsed.pipe, "\\\\.\\pipe\\dsc-pet-123");
        assert_eq!(parsed.assets, PathBuf::from("D:\\assets"));
    }

    #[test]
    fn cli_args_rejects_missing() {
        assert!(CliArgs::parse(vec!["dsc-pet-native".into(), "--dsc-pipe=foo".into()]).is_none());
        assert!(CliArgs::parse(vec!["dsc-pet-native".into(), "--dsc-assets=bar".into()]).is_none());
    }

    #[test]
    fn avatar_normalize_and_boot_key() {
        let empty = AvatarConfig::normalize(None);
        assert_eq!(empty.dir, "");
        assert_eq!(empty.outline, "smooth");
        assert_eq!(empty.boot_key(), "[\"\"]");
        assert_eq!(empty.boot_json(), json!({ "enabled": false }));

        // Relative dir is ignored; outline still normalized, boot_key ignores outline when disabled
        let rel = AvatarConfig::normalize(Some(&json!({ "dir": "relative/model", "outline": "model" })));
        assert_eq!(rel.dir, "");
        assert_eq!(rel.outline, "model");
        assert_eq!(rel.boot_key(), "[\"\"]");

        // Absolute dir enabled
        let abs = AvatarConfig::normalize(Some(&json!({ "dir": "C:\\models\\vrm", "outline": "model" })));
        assert_eq!(abs.dir, "C:\\models\\vrm");
        assert_eq!(abs.outline, "model");
        assert_eq!(abs.boot_key(), json!(["C:\\models\\vrm", "model"]).to_string());
        assert_eq!(abs.boot_json(), json!({ "enabled": true, "outline": "model" }));

        let abs_smooth = AvatarConfig::normalize(Some(&json!({ "dir": "C:\\models\\vrm", "outline": "unknown" })));
        assert_eq!(abs_smooth.outline, "smooth");
        assert_ne!(abs.boot_key(), abs_smooth.boot_key());
    }

    #[test]
    fn perf_normalize_and_boot_key() {
        let def = PerfConfig::normalize(None);
        assert_eq!(def.texture_quality, "original");
        assert_eq!(def.render_scale, "sharp");
        assert_eq!(def.fps_mode, "unlimited");
        assert_eq!(def.boot_key(), "original");

        // Changing renderScale/fpsMode keeps same boot_key (no reload required)
        let p1 = PerfConfig::normalize(Some(&json!({
            "textureQuality": "balanced",
            "renderScale": "eco",
            "fpsMode": "adaptive"
        })));
        let p2 = PerfConfig::normalize(Some(&json!({
            "textureQuality": "balanced",
            "renderScale": "sharp",
            "fpsMode": "eco30"
        })));
        assert_eq!(p1.boot_key(), p2.boot_key());

        // Changing textureQuality changes boot_key (reload required)
        let p3 = PerfConfig::normalize(Some(&json!({ "textureQuality": "eco" })));
        assert_ne!(p1.boot_key(), p3.boot_key());
        assert_eq!(p3.boot_json(), json!({
            "textureQuality": "eco",
            "renderScale": "sharp",
            "fpsMode": "unlimited"
        }));
    }

    #[test]
    fn log_deduper_truncates_and_caps_at_100() {
        let mut d = LogDeduper::new();
        let long = "가".repeat(600);
        let accepted = d.accept(&long).expect("first accepted");
        assert_eq!(accepted.chars().count(), 500);
        assert!(d.accept(&long).is_none(), "duplicate rejected");

        for i in 1..100 {
            assert!(d.accept(&format!("unique-{i}")).is_some());
        }
        assert!(d.accept("over-limit-101").is_none());
    }

    #[test]
    fn hitbox_containment_and_validation() {
        assert!(Hitbox::from_json(None).is_none());
        assert!(Hitbox::from_json(Some(&json!({ "l": 10, "t": 20 }))).is_none());
        let hb = Hitbox::from_json(Some(&json!({ "l": 100, "t": 200, "r": 300, "b": 500 }))).unwrap();
        assert!(hb.contains_window_point(150.0, 250.0, 0.0, 0.0));
        assert!(hb.contains_window_point(100.0, 200.0, 0.0, 0.0));
        assert!(!hb.contains_window_point(99.0, 250.0, 0.0, 0.0));
        assert!(hb.contains_window_point(-850.0, 300.0, -1000.0, 100.0));
    }

    #[test]
    fn stale_tracker_detects_dsc_js_change() {
        let dir = tempfile::tempdir().unwrap();
        let dsc = dir.path().join("dsc.js");
        std::fs::write(&dsc, "console.log(1);").unwrap();
        let mut tracker = StaleTracker::new(dir.path());
        tracker.check_dsc_stale();
        assert!(!tracker.is_stale());

        thread::sleep(Duration::from_millis(50));
        std::fs::write(&dsc, "console.log(2);").unwrap();
        tracker.check_dsc_stale();
        assert!(tracker.is_stale());
        tracker.clear_stale();
        assert!(!tracker.is_stale());
    }
}
