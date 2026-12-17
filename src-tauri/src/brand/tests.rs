//! 默认品牌下宿主显示名与改造前的字面量逐字一致；非默认品牌由 helper 换成品牌显示名。
//! 已提交的 `generated.rs` 是默认品牌的生成物（check:brand 保证不漂移）。

use super::*;

/// 改造前各调用点写死的产品名。
const ORIGINAL_NAME: &str = "StablEdge";
const TAURI_CONF: &str = include_str!("../../tauri.conf.json");

#[test]
fn default_brand_display_name_is_the_original_name() {
    assert_eq!(DISPLAY_NAME, ORIGINAL_NAME);
}

/// 托盘提示、工作区窗口标题在调用点仍写原字面量（内部版那条线上是 flavor）：helper 不覆盖。
#[test]
fn default_brand_helpers_leave_titles_alone() {
    assert_eq!(resolve_title(IS_DEFAULT, DISPLAY_NAME), None);
}

#[test]
fn non_default_brand_resolves_to_its_display_name() {
    assert_eq!(resolve_title(false, "Northwind"), Some("Northwind"));
    assert_eq!(resolve_title(true, "Northwind"), None);
}

#[test]
fn placeholder_is_replaced_everywhere() {
    assert_eq!(
        with_display_name("{app} / {app}"),
        format!("{DISPLAY_NAME} / {DISPLAY_NAME}")
    );
    assert_eq!(with_display_name("no placeholder"), "no placeholder");
}

#[test]
fn default_brand_tray_exit_fallback_is_verbatim() {
    assert_eq!(
        with_display_name(crate::commands::window::TRAY_DEFAULT_EXIT),
        "退出 StablEdge"
    );
}

#[test]
fn default_brand_main_window_title_matches_tauri_conf() {
    let conf: serde_json::Value = serde_json::from_str(TAURI_CONF).expect("tauri.conf.json");
    let title = conf["app"]["windows"][0]["title"].as_str();
    assert_eq!(title, Some(ORIGINAL_NAME));
    assert_eq!(title, Some(DISPLAY_NAME));
}
