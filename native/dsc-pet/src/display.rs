use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct RectI {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl RectI {
    pub const fn new(x: i32, y: i32, width: i32, height: i32) -> Self {
        Self { x, y, width, height }
    }

    pub const fn right(&self) -> i32 {
        self.x.saturating_add(self.width)
    }

    pub const fn bottom(&self) -> i32 {
        self.y.saturating_add(self.height)
    }

    pub const fn contains_point(&self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
    }

    pub fn intersection_area(&self, other: &RectI) -> i64 {
        let l = i64::from(self.x.max(other.x));
        let t = i64::from(self.y.max(other.y));
        let r = i64::from(self.right().min(other.right()));
        let b = i64::from(self.bottom().min(other.bottom()));
        if r <= l || b <= t {
            0
        } else {
            (r - l) * (b - t)
        }
    }

    pub fn distance_sq_to_point(&self, px: i32, py: i32) -> i64 {
        let clamped_x = px.clamp(self.x, self.right().saturating_sub(1));
        let clamped_y = py.clamp(self.y, self.bottom().saturating_sub(1));
        let dx = i64::from(px) - i64::from(clamped_x);
        let dy = i64::from(py) - i64::from(clamped_y);
        dx * dx + dy * dy
    }

    pub fn center(&self) -> (i32, i32) {
        (self.x + self.width / 2, self.y + self.height / 2)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct RawMonitor {
    pub id: String,
    pub is_primary: bool,
    pub scale_factor: f64,
    pub phys_bounds: RectI,
    pub phys_work_area: RectI,
}

#[derive(Debug, Clone, PartialEq)]
pub struct DisplayInfo {
    pub id: String,
    pub is_primary: bool,
    pub scale_factor: f64,
    pub phys_bounds: RectI,
    pub phys_work_area: RectI,
    pub dip_bounds: RectI,
    pub dip_work_area: RectI,
}

impl DisplayInfo {
    /// Matches `pet/main.cjs:displayView`.
    pub fn to_view_json(&self) -> Value {
        json!({
            "id": self.id,
            "scaleFactor": self.scale_factor,
            "bounds": {
                "x": self.dip_bounds.x,
                "y": self.dip_bounds.y,
                "width": self.dip_bounds.width,
                "height": self.dip_bounds.height,
            },
            "workArea": {
                "x": self.dip_work_area.x,
                "y": self.dip_work_area.y,
                "width": self.dip_work_area.width,
                "height": self.dip_work_area.height,
            },
        })
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct DisplayLayout {
    pub displays: Vec<DisplayInfo>,
}

/// Pure Cocoa (bottom-left origin, Y upward) -> top-left DIP Y-flip helpers for macOS.
pub fn flip_cocoa_y(cocoa_y: f64, primary_height: f64) -> f64 {
    primary_height - cocoa_y
}

pub fn cocoa_rect_to_dip(x: f64, y: f64, w: f64, h: f64, primary_height: f64) -> RectI {
    RectI {
        x: x.round() as i32,
        y: (primary_height - (y + h)).round() as i32,
        width: w.round() as i32,
        height: h.round() as i32,
    }
}

pub fn dip_rect_to_cocoa(rect: RectI, primary_height: f64) -> (f64, f64, f64, f64) {
    let cocoa_y = primary_height - (f64::from(rect.y) + f64::from(rect.height));
    (
        f64::from(rect.x),
        cocoa_y,
        f64::from(rect.width),
        f64::from(rect.height),
    )
}

fn sanitize_scale(scale: f64) -> f64 {
    if scale.is_finite() && scale > 0.1 {
        scale
    } else {
        1.0
    }
}

fn scale_div(v: i32, scale: f64) -> i32 {
    (f64::from(v) / scale).round() as i32
}

fn scale_mul(v: i32, scale: f64) -> i32 {
    (f64::from(v) * scale).round() as i32
}

fn compute_dip_work_area(phys_bounds: RectI, phys_work: RectI, dip_bounds: RectI, scale: f64) -> RectI {
    RectI {
        x: dip_bounds.x + scale_div(phys_work.x - phys_bounds.x, scale),
        y: dip_bounds.y + scale_div(phys_work.y - phys_bounds.y, scale),
        width: scale_div(phys_work.width, scale),
        height: scale_div(phys_work.height, scale),
    }
}

fn place_adjacent(anchor: &DisplayInfo, next: &RawMonitor, next_scale: f64, next_dip_w: i32, next_dip_h: i32) -> Option<(i32, i32)> {
    let a = anchor.phys_bounds;
    let b = next.phys_bounds;

    // Vertical overlap check (for left/right adjacency)
    let v_overlap = b.y.max(a.y) < b.bottom().min(a.bottom());
    // Horizontal overlap check (for top/bottom adjacency)
    let h_overlap = b.x.max(a.x) < b.right().min(a.right());

    if b.right() == a.x && v_overlap {
        // B is directly to the left of A
        let shared_y = b.y.max(a.y);
        let dip_x = anchor.dip_bounds.x - next_dip_w;
        let dip_y = anchor.dip_bounds.y
            + scale_div(shared_y - a.y, anchor.scale_factor)
            - scale_div(shared_y - b.y, next_scale);
        return Some((dip_x, dip_y));
    }
    if b.x == a.right() && v_overlap {
        // B is directly to the right of A
        let shared_y = b.y.max(a.y);
        let dip_x = anchor.dip_bounds.right();
        let dip_y = anchor.dip_bounds.y
            + scale_div(shared_y - a.y, anchor.scale_factor)
            - scale_div(shared_y - b.y, next_scale);
        return Some((dip_x, dip_y));
    }
    if b.bottom() == a.y && h_overlap {
        // B is directly above A
        let shared_x = b.x.max(a.x);
        let dip_y = anchor.dip_bounds.y - next_dip_h;
        let dip_x = anchor.dip_bounds.x
            + scale_div(shared_x - a.x, anchor.scale_factor)
            - scale_div(shared_x - b.x, next_scale);
        return Some((dip_x, dip_y));
    }
    if b.y == a.bottom() && h_overlap {
        // B is directly below A
        let shared_x = b.x.max(a.x);
        let dip_y = anchor.dip_bounds.bottom();
        let dip_x = anchor.dip_bounds.x
            + scale_div(shared_x - a.x, anchor.scale_factor)
            - scale_div(shared_x - b.x, next_scale);
        return Some((dip_x, dip_y));
    }
    None
}

#[derive(Debug, Clone, PartialEq)]
pub struct MacScreenSpec {
    pub id: String,
    pub is_primary: bool,
    pub scale_factor: f64,
    pub frame: (f64, f64, f64, f64),
    pub visible_frame: (f64, f64, f64, f64),
}

impl DisplayLayout {
    /// Builds a Chromium-compatible DIP display layout from Windows physical monitor rects + DPIs.
    /// Uses BFS edge-stitching from the primary display so mixed-DPI monitors (including negative
    /// coordinates to the left/top of primary) have contiguous DIP bounds matching Electron `screen`.
    pub fn from_windows_monitors(raw: &[RawMonitor]) -> Self {
        if raw.is_empty() {
            return Self { displays: Vec::new() };
        }

        let primary_idx = raw
            .iter()
            .position(|m| m.is_primary)
            .or_else(|| raw.iter().position(|m| m.phys_bounds.x == 0 && m.phys_bounds.y == 0))
            .unwrap_or(0);

        let mut placed: Vec<Option<DisplayInfo>> = vec![None; raw.len()];
        let mut placed_order: Vec<usize> = Vec::with_capacity(raw.len());

        // Place primary monitor at DIP (0, 0)
        {
            let m = &raw[primary_idx];
            let scale = sanitize_scale(m.scale_factor);
            let dip_bounds = RectI {
                x: 0,
                y: 0,
                width: scale_div(m.phys_bounds.width, scale),
                height: scale_div(m.phys_bounds.height, scale),
            };
            let dip_work_area = compute_dip_work_area(m.phys_bounds, m.phys_work_area, dip_bounds, scale);
            placed[primary_idx] = Some(DisplayInfo {
                id: m.id.clone(),
                is_primary: true,
                scale_factor: scale,
                phys_bounds: m.phys_bounds,
                phys_work_area: m.phys_work_area,
                dip_bounds,
                dip_work_area,
            });
            placed_order.push(primary_idx);
        }

        // BFS: stitch adjacent monitors onto already-placed monitors
        let mut cursor = 0;
        while placed_order.len() < raw.len() {
            let mut progress = false;
            while cursor < placed_order.len() {
                let anchor_idx = placed_order[cursor];
                cursor += 1;
                let anchor = placed[anchor_idx].clone().unwrap();

                for idx in 0..raw.len() {
                    if placed[idx].is_some() {
                        continue;
                    }
                    let m = &raw[idx];
                    let scale = sanitize_scale(m.scale_factor);
                    let dip_w = scale_div(m.phys_bounds.width, scale);
                    let dip_h = scale_div(m.phys_bounds.height, scale);
                    if let Some((dip_x, dip_y)) = place_adjacent(&anchor, m, scale, dip_w, dip_h) {
                        let dip_bounds = RectI::new(dip_x, dip_y, dip_w, dip_h);
                        let dip_work_area =
                            compute_dip_work_area(m.phys_bounds, m.phys_work_area, dip_bounds, scale);
                        placed[idx] = Some(DisplayInfo {
                            id: m.id.clone(),
                            is_primary: false,
                            scale_factor: scale,
                            phys_bounds: m.phys_bounds,
                            phys_work_area: m.phys_work_area,
                            dip_bounds,
                            dip_work_area,
                        });
                        placed_order.push(idx);
                        progress = true;
                    }
                }
            }

            if !progress {
                // Fallback for diagonal-only corner touch or disconnected virtual monitor:
                // anchor relative to primary's scale/origin.
                if let Some(idx) = placed.iter().position(|p| p.is_none()) {
                    let m = &raw[idx];
                    let scale = sanitize_scale(m.scale_factor);
                    let dip_w = scale_div(m.phys_bounds.width, scale);
                    let dip_h = scale_div(m.phys_bounds.height, scale);
                    let dip_x = scale_div(m.phys_bounds.x, scale);
                    let dip_y = scale_div(m.phys_bounds.y, scale);
                    let dip_bounds = RectI::new(dip_x, dip_y, dip_w, dip_h);
                    let dip_work_area =
                        compute_dip_work_area(m.phys_bounds, m.phys_work_area, dip_bounds, scale);
                    placed[idx] = Some(DisplayInfo {
                        id: m.id.clone(),
                        is_primary: false,
                        scale_factor: scale,
                        phys_bounds: m.phys_bounds,
                        phys_work_area: m.phys_work_area,
                        dip_bounds,
                        dip_work_area,
                    });
                    placed_order.push(idx);
                } else {
                    break;
                }
            }
        }

        let displays = placed.into_iter().flatten().collect();
        Self { displays }
    }

    /// Builds a top-left DIP display layout from macOS Cocoa `NSScreen` frames (bottom-left origin).
    pub fn from_macos_screens(screens: &[MacScreenSpec]) -> Self {
        if screens.is_empty() {
            return Self { displays: Vec::new() };
        }
        let primary_height = screens
            .iter()
            .find(|s| s.is_primary)
            .or_else(|| screens.first())
            .map(|s| s.frame.3)
            .unwrap_or(1080.0);

        let displays = screens
            .iter()
            .map(|spec| {
                let s = sanitize_scale(spec.scale_factor);
                let dip_bounds = cocoa_rect_to_dip(
                    spec.frame.0,
                    spec.frame.1,
                    spec.frame.2,
                    spec.frame.3,
                    primary_height,
                );
                let dip_work_area = cocoa_rect_to_dip(
                    spec.visible_frame.0,
                    spec.visible_frame.1,
                    spec.visible_frame.2,
                    spec.visible_frame.3,
                    primary_height,
                );
                let phys_bounds = RectI::new(
                    scale_mul(dip_bounds.x, s),
                    scale_mul(dip_bounds.y, s),
                    scale_mul(dip_bounds.width, s),
                    scale_mul(dip_bounds.height, s),
                );
                let phys_work_area = RectI::new(
                    scale_mul(dip_work_area.x, s),
                    scale_mul(dip_work_area.y, s),
                    scale_mul(dip_work_area.width, s),
                    scale_mul(dip_work_area.height, s),
                );
                DisplayInfo {
                    id: spec.id.clone(),
                    is_primary: spec.is_primary,
                    scale_factor: s,
                    phys_bounds,
                    phys_work_area,
                    dip_bounds,
                    dip_work_area,
                }
            })
            .collect();
        Self { displays }
    }

    pub fn primary(&self) -> Option<&DisplayInfo> {
        self.displays
            .iter()
            .find(|d| d.is_primary)
            .or_else(|| self.displays.first())
    }

    pub fn display_nearest_dip_point(&self, x: i32, y: i32) -> Option<&DisplayInfo> {
        self.displays
            .iter()
            .find(|d| d.dip_bounds.contains_point(x, y))
            .or_else(|| {
                self.displays
                    .iter()
                    .min_by_key(|d| d.dip_bounds.distance_sq_to_point(x, y))
            })
    }

    pub fn display_nearest_phys_point(&self, px: i32, py: i32) -> Option<&DisplayInfo> {
        self.displays
            .iter()
            .find(|d| d.phys_bounds.contains_point(px, py))
            .or_else(|| {
                self.displays
                    .iter()
                    .min_by_key(|d| d.phys_bounds.distance_sq_to_point(px, py))
            })
    }

    pub fn display_matching_dip_rect(&self, rect: RectI) -> Option<&DisplayInfo> {
        let best_overlap = self
            .displays
            .iter()
            .map(|d| (d, d.dip_bounds.intersection_area(&rect)))
            .filter(|(_, area)| *area > 0)
            .max_by_key(|(_, area)| *area)
            .map(|(d, _)| d);
        if best_overlap.is_some() {
            return best_overlap;
        }
        let (cx, cy) = rect.center();
        self.display_nearest_dip_point(cx, cy)
    }

    pub fn display_matching_phys_rect(&self, rect: RectI) -> Option<&DisplayInfo> {
        let best_overlap = self
            .displays
            .iter()
            .map(|d| (d, d.phys_bounds.intersection_area(&rect)))
            .filter(|(_, area)| *area > 0)
            .max_by_key(|(_, area)| *area)
            .map(|(d, _)| d);
        if best_overlap.is_some() {
            return best_overlap;
        }
        let (cx, cy) = rect.center();
        self.display_nearest_phys_point(cx, cy)
    }

    pub fn phys_point_to_dip(&self, px: i32, py: i32) -> (i32, i32) {
        let Some(d) = self.display_nearest_phys_point(px, py) else {
            return (px, py);
        };
        let dx = d.dip_bounds.x + scale_div(px - d.phys_bounds.x, d.scale_factor);
        let dy = d.dip_bounds.y + scale_div(py - d.phys_bounds.y, d.scale_factor);
        (dx, dy)
    }

    pub fn dip_point_to_phys(&self, x: i32, y: i32) -> (i32, i32) {
        let Some(d) = self.display_nearest_dip_point(x, y) else {
            return (x, y);
        };
        let px = d.phys_bounds.x + scale_mul(x - d.dip_bounds.x, d.scale_factor);
        let py = d.phys_bounds.y + scale_mul(y - d.dip_bounds.y, d.scale_factor);
        (px, py)
    }

    pub fn dip_rect_to_phys(&self, rect: RectI) -> RectI {
        let Some(d) = self.display_matching_dip_rect(rect) else {
            return rect;
        };
        RectI {
            x: d.phys_bounds.x + scale_mul(rect.x - d.dip_bounds.x, d.scale_factor),
            y: d.phys_bounds.y + scale_mul(rect.y - d.dip_bounds.y, d.scale_factor),
            width: scale_mul(rect.width, d.scale_factor),
            height: scale_mul(rect.height, d.scale_factor),
        }
    }

    pub fn phys_rect_to_dip(&self, rect: RectI) -> RectI {
        let Some(d) = self.display_matching_phys_rect(rect) else {
            return rect;
        };
        RectI {
            x: d.dip_bounds.x + scale_div(rect.x - d.phys_bounds.x, d.scale_factor),
            y: d.dip_bounds.y + scale_div(rect.y - d.phys_bounds.y, d.scale_factor),
            width: scale_div(rect.width, d.scale_factor),
            height: scale_div(rect.height, d.scale_factor),
        }
    }

    pub fn all_views_json(&self) -> Vec<Value> {
        self.displays.iter().map(DisplayInfo::to_view_json).collect()
    }

    pub fn fingerprint(&self) -> String {
        self.displays
            .iter()
            .map(|d| {
                format!(
                    "{}:{:.3}:{},{},{},{}:{},{},{},{}",
                    d.id,
                    d.scale_factor,
                    d.dip_bounds.x,
                    d.dip_bounds.y,
                    d.dip_bounds.width,
                    d.dip_bounds.height,
                    d.dip_work_area.x,
                    d.dip_work_area.y,
                    d.dip_work_area.width,
                    d.dip_work_area.height
                )
            })
            .collect::<Vec<_>>()
            .join("|")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mixed_dpi_primary_150_right_100() {
        let raw = vec![
            RawMonitor {
                id: "1".into(),
                is_primary: true,
                scale_factor: 1.5,
                phys_bounds: RectI::new(0, 0, 1920, 1080),
                phys_work_area: RectI::new(0, 0, 1920, 1020),
            },
            RawMonitor {
                id: "2".into(),
                is_primary: false,
                scale_factor: 1.0,
                phys_bounds: RectI::new(1920, 0, 1920, 1080),
                phys_work_area: RectI::new(1920, 0, 1920, 1040),
            },
        ];
        let layout = DisplayLayout::from_windows_monitors(&raw);
        assert_eq!(layout.displays[0].dip_bounds, RectI::new(0, 0, 1280, 720));
        assert_eq!(layout.displays[0].dip_work_area, RectI::new(0, 0, 1280, 680));
        // Secondary touches primary's right DIP edge (1280), NOT 1920!
        assert_eq!(layout.displays[1].dip_bounds, RectI::new(1280, 0, 1920, 1080));
        assert_eq!(layout.displays[1].dip_work_area, RectI::new(1280, 0, 1920, 1040));

        // Round-trip point on primary
        let p1 = layout.dip_point_to_phys(640, 360);
        assert_eq!(p1, (960, 540));
        assert_eq!(layout.phys_point_to_dip(p1.0, p1.1), (640, 360));

        // Round-trip point on secondary
        let p2 = layout.dip_point_to_phys(1380, 200);
        assert_eq!(p2, (2020, 200));
        assert_eq!(layout.phys_point_to_dip(p2.0, p2.1), (1380, 200));
    }

    #[test]
    fn mixed_dpi_negative_left_and_top_monitors() {
        // Left monitor: 2560x1440 @ 1.25x (DIP: 2048x1152), phys (-2560, 0)
        // Primary monitor: 1920x1080 @ 1.0x (DIP: 1920x1080), phys (0, 0)
        // Top monitor above primary: 3840x2160 @ 2.0x (DIP: 1920x1080), phys (0, -2160)
        let raw = vec![
            RawMonitor {
                id: "left".into(),
                is_primary: false,
                scale_factor: 1.25,
                phys_bounds: RectI::new(-2560, 0, 2560, 1440),
                phys_work_area: RectI::new(-2560, 0, 2560, 1390),
            },
            RawMonitor {
                id: "primary".into(),
                is_primary: true,
                scale_factor: 1.0,
                phys_bounds: RectI::new(0, 0, 1920, 1080),
                phys_work_area: RectI::new(0, 0, 1920, 1040),
            },
            RawMonitor {
                id: "top".into(),
                is_primary: false,
                scale_factor: 2.0,
                phys_bounds: RectI::new(0, -2160, 3840, 2160),
                phys_work_area: RectI::new(0, -2160, 3840, 2080),
            },
        ];
        let layout = DisplayLayout::from_windows_monitors(&raw);
        let left = layout.displays.iter().find(|d| d.id == "left").unwrap();
        let top = layout.displays.iter().find(|d| d.id == "top").unwrap();

        assert_eq!(left.dip_bounds, RectI::new(-2048, 0, 2048, 1152));
        assert_eq!(left.dip_work_area, RectI::new(-2048, 0, 2048, 1112));
        assert_eq!(top.dip_bounds, RectI::new(0, -1080, 1920, 1080));
        assert_eq!(top.dip_work_area, RectI::new(0, -1080, 1920, 1040));

        // Negative coordinate point & rect round-trip on left monitor
        let left_phys = layout.dip_point_to_phys(-100, 100);
        assert_eq!(left_phys, (-125, 125));
        assert_eq!(layout.phys_point_to_dip(left_phys.0, left_phys.1), (-100, 100));

        let win_dip = RectI::new(-1200, 100, 820, 1160);
        let win_phys = layout.dip_rect_to_phys(win_dip);
        assert_eq!(win_phys, RectI::new(-1500, 125, 1025, 1450));
        assert_eq!(layout.phys_rect_to_dip(win_phys), win_dip);

        // Negative coordinate rect round-trip on top 2.0x monitor
        let top_dip = RectI::new(200, -900, 820, 800);
        let top_phys = layout.dip_rect_to_phys(top_dip);
        assert_eq!(top_phys, RectI::new(400, -1800, 1640, 1600));
        assert_eq!(layout.phys_rect_to_dip(top_phys), top_dip);
    }

    #[test]
    fn macos_cocoa_y_flip_converts_screens_and_windows() {
        // Primary: 1440x900 (menu bar 25px at top, dock 70px at bottom -> visibleFrame y=70, h=805)
        // Secondary on left: 1920x1080 aligned at bottom (cocoa x=-1920, y=0)
        let screens = vec![
            MacScreenSpec {
                id: "1".into(),
                is_primary: true,
                scale_factor: 2.0,
                frame: (0.0, 0.0, 1440.0, 900.0),
                visible_frame: (0.0, 70.0, 1440.0, 805.0),
            },
            MacScreenSpec {
                id: "2".into(),
                is_primary: false,
                scale_factor: 1.0,
                frame: (-1920.0, 0.0, 1920.0, 1080.0),
                visible_frame: (-1920.0, 0.0, 1920.0, 1055.0),
            },
        ];
        let layout = DisplayLayout::from_macos_screens(&screens);
        assert_eq!(layout.displays[0].dip_bounds, RectI::new(0, 0, 1440, 900));
        assert_eq!(layout.displays[0].dip_work_area, RectI::new(0, 25, 1440, 805));
        assert_eq!(layout.displays[1].dip_bounds, RectI::new(-1920, -180, 1920, 1080));
        assert_eq!(layout.displays[1].dip_work_area, RectI::new(-1920, -155, 1920, 1055));

        let cocoa = dip_rect_to_cocoa(RectI::new(100, 50, 820, 600), 900.0);
        assert_eq!(cocoa, (100.0, 250.0, 820.0, 600.0));
        assert_eq!(
            cocoa_rect_to_dip(cocoa.0, cocoa.1, cocoa.2, cocoa.3, 900.0),
            RectI::new(100, 50, 820, 600)
        );
        assert_eq!(flip_cocoa_y(250.0, 900.0), 650.0);
    }
}
