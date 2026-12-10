use crate::state::MenuState;
use serde_json::{json, Value};
use tauri::menu::{CheckMenuItemBuilder, Menu, MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::AppHandle;

pub const MENU_SIZES: &[(&str, &str, f64)] = &[
    ("size:75", "75%", 0.75),
    ("size:100", "100%", 1.0),
    ("size:125", "125%", 1.25),
    ("size:150", "150%", 1.5),
];

/// Matches `shared/settings.js:OUTFIT_ITEMS`.
pub const MENU_OUTFIT: &[(&str, &str)] = &[
    ("glasses", "뿔테 안경"),
    ("monocle", "외눈 안경"),
    ("skirt", "치마 길이 바꾸기"),
    ("chestClothes", "상의 바꾸기"),
    ("shoesOff", "신발 벗기"),
    ("tailHide", "꼬리 숨기기"),
    ("earHide", "동물귀 숨기기"),
];

/// Matches `shared/settings.js:BODY_TYPES`.
pub const MENU_BODY: &[(&str, &str)] = &[
    ("default", "기본 체형"),
    ("type1", "체형 1"),
    ("type2", "체형 2 (꼬마)"),
];

pub enum MenuAction {
    ToPage(Value),
    ToHost(Value),
}

pub fn build_context_menu(app: &AppHandle, state: &MenuState) -> tauri::Result<Menu<tauri::Wry>> {
    let size = if state.size.is_finite() && state.size > 0.0 {
        state.size
    } else {
        1.0
    };

    let settings_item = MenuItemBuilder::with_id("settings", "설정…").build(app)?;

    let mut size_sub = SubmenuBuilder::new(app, "크기");
    for &(id, label, ratio) in MENU_SIZES {
        let checked = (size - ratio).abs() < 0.02;
        let item = CheckMenuItemBuilder::with_id(id, label)
            .checked(checked)
            .build(app)?;
        size_sub = size_sub.item(&item);
    }
    let slider_item = MenuItemBuilder::with_id("size:slider", "슬라이더로 조절…").build(app)?;
    let size_submenu = size_sub.separator().item(&slider_item).build()?;

    let home_item = MenuItemBuilder::with_id("home", "Harness로 돌아가기").build(app)?;
    let hide_char_item = MenuItemBuilder::with_id("hide_character", "캐릭터 잠시 숨기기").build(app)?;

    let mut outfit_sub = SubmenuBuilder::new(app, "소품·옷");
    for &(key, label) in MENU_OUTFIT {
        let checked = state
            .outfit
            .get(key)
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let item = CheckMenuItemBuilder::with_id(format!("outfit:{key}"), label)
            .checked(checked)
            .build(app)?;
        outfit_sub = outfit_sub.item(&item);
    }
    let outfit_submenu = outfit_sub.build()?;

    let current_body = state
        .outfit
        .get("bodyType")
        .and_then(|v| v.as_str())
        .unwrap_or("default");
    let mut body_sub = SubmenuBuilder::new(app, "체형");
    for &(key, label) in MENU_BODY {
        let checked = current_body == key;
        let item = CheckMenuItemBuilder::with_id(format!("body:{key}"), label)
            .checked(checked)
            .build(app)?;
        body_sub = body_sub.item(&item);
    }
    let body_submenu = body_sub.build()?;

    MenuBuilder::new(app)
        .item(&settings_item)
        .item(&size_submenu)
        .separator()
        .item(&home_item)
        .item(&hide_char_item)
        .separator()
        .item(&outfit_submenu)
        .item(&body_submenu)
        .build()
}

pub fn resolve_menu_action(id: &str, state: &MenuState) -> Option<MenuAction> {
    if id == "settings" {
        return Some(MenuAction::ToPage(json!({ "type": "panel", "open": true })));
    }
    if id == "size:slider" {
        return Some(MenuAction::ToPage(json!({ "type": "panel", "open": true, "focus": "size" })));
    }
    for &(size_id, _, ratio) in MENU_SIZES {
        if id == size_id {
            return Some(MenuAction::ToPage(json!({ "type": "size", "ratio": ratio })));
        }
    }
    if id == "home" {
        return Some(MenuAction::ToPage(json!({ "type": "home" })));
    }
    if id == "hide_character" {
        return Some(MenuAction::ToHost(json!({ "type": "config", "list": [["character", false]] })));
    }
    if let Some(key) = id.strip_prefix("outfit:") {
        if MENU_OUTFIT.iter().any(|(k, _)| *k == key) {
            let current = state
                .outfit
                .get(key)
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            return Some(MenuAction::ToHost(json!({
                "type": "config",
                "list": [[key, !current]]
            })));
        }
    }
    if let Some(key) = id.strip_prefix("body:") {
        if MENU_BODY.iter().any(|(k, _)| *k == key) {
            return Some(MenuAction::ToHost(json!({
                "type": "config",
                "list": [["bodyType", key]]
            })));
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn menu_actions_match_electron_pet_spec() {
        let mut st = MenuState::default();
        st.outfit.insert("glasses".into(), json!(true));

        match resolve_menu_action("settings", &st) {
            Some(MenuAction::ToPage(v)) => assert_eq!(v, json!({ "type": "panel", "open": true })),
            _ => panic!("expected ToPage for settings"),
        }
        match resolve_menu_action("size:125", &st) {
            Some(MenuAction::ToPage(v)) => assert_eq!(v, json!({ "type": "size", "ratio": 1.25 })),
            _ => panic!("expected ToPage for size:125"),
        }
        match resolve_menu_action("size:slider", &st) {
            Some(MenuAction::ToPage(v)) => assert_eq!(v, json!({ "type": "panel", "open": true, "focus": "size" })),
            _ => panic!("expected ToPage for size:slider"),
        }
        match resolve_menu_action("home", &st) {
            Some(MenuAction::ToPage(v)) => assert_eq!(v, json!({ "type": "home" })),
            _ => panic!("expected ToPage for home"),
        }
        match resolve_menu_action("hide_character", &st) {
            Some(MenuAction::ToHost(v)) => assert_eq!(v, json!({ "type": "config", "list": [["character", false]] })),
            _ => panic!("expected ToHost for hide_character"),
        }
        match resolve_menu_action("outfit:glasses", &st) {
            Some(MenuAction::ToHost(v)) => assert_eq!(v, json!({ "type": "config", "list": [["glasses", false]] })),
            _ => panic!("expected toggle off for glasses"),
        }
        match resolve_menu_action("outfit:skirt", &st) {
            Some(MenuAction::ToHost(v)) => assert_eq!(v, json!({ "type": "config", "list": [["skirt", true]] })),
            _ => panic!("expected toggle on for skirt"),
        }
        match resolve_menu_action("body:type2", &st) {
            Some(MenuAction::ToHost(v)) => assert_eq!(v, json!({ "type": "config", "list": [["bodyType", "type2"]] })),
            _ => panic!("expected bodyType update"),
        }
    }
}
