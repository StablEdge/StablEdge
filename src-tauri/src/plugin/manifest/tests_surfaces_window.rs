//! 插件独立窗口（`contributions.windows`）的清单校验：外观、敏感开关、权限成对与尺寸边界。
//! 共用夹具在 `tests_surfaces.rs`。

use super::tests_surfaces::{parse, rejected_field, surfaces_manifest, with_permissions};
use super::*;
use serde_json::json;

#[test]
fn transparent_requires_frameless_chrome() {
    for chrome in ["app", "system"] {
        let mut value = with_permissions(surfaces_manifest(), &["ui.window.transparent"]);
        value["contributions"]["windows"][0]["chrome"] = json!(chrome);
        value["contributions"]["windows"][0]["transparent"] = json!(true);
        assert_eq!(
            rejected_field(value),
            "contributions.windows[].transparent (requires chrome none)"
        );
    }
    let mut value = with_permissions(surfaces_manifest(), &["ui.window.transparent"]);
    value["contributions"]["windows"][0]["chrome"] = json!("none");
    value["contributions"]["windows"][0]["transparent"] = json!(true);
    assert!(parse(value).is_ok());
}

#[test]
fn system_chrome_is_accepted_without_transparency() {
    let mut value = surfaces_manifest();
    value["contributions"]["windows"][0]["chrome"] = json!("system");
    let manifest = parse(value).expect("system chrome");
    assert_eq!(
        manifest.contributions.unwrap().windows[0].chrome,
        PluginWindowChrome::System
    );
}

#[test]
fn sensitive_window_flags_require_their_permissions() {
    let cases = [
        ("always_on_top", json!(true), "ui.window.always_on_top"),
        ("taskbar", json!(false), "ui.window.hide_taskbar"),
        ("transparent", json!(true), "ui.window.transparent"),
    ];
    for (field, flag, permission) in cases {
        let mut value = surfaces_manifest();
        value["contributions"]["windows"][0]["chrome"] = json!("none");
        value["contributions"]["windows"][0][field] = flag.clone();
        assert!(
            parse(value.clone()).is_err(),
            "{field} without {permission}"
        );
        let value = with_permissions(value, &[permission]);
        assert!(parse(value).is_ok(), "{field} with {permission}");
    }
}

#[test]
fn windows_and_window_permissions_come_in_pairs() {
    let mut value = surfaces_manifest();
    value["requested_permissions"]
        .as_array_mut()
        .unwrap()
        .retain(|request| request["permission"] != "ui.window");
    assert_eq!(
        rejected_field(value),
        "contributions.windows (requires ui.window)"
    );

    let mut value = with_permissions(super::tests::v3_manifest(), &["ui.window.position"]);
    value["contributions"]
        .as_object_mut()
        .unwrap()
        .remove("windows");
    assert!(matches!(
        parse(value),
        Err(ManifestError::InvalidField(field)) if field.starts_with("requested_permissions")
    ));
}

/// 0.4.5 取消成对规则：`open_on_startup` 与 `ui.window.autostart` 各自独立，缺哪一半都能装。
#[test]
fn open_on_startup_and_autostart_permission_are_independent() {
    let mut value = surfaces_manifest();
    value["contributions"]["windows"][0]["open_on_startup"] = json!(true);
    let manifest = parse(value).expect("open_on_startup without ui.window.autostart");
    assert!(manifest.contributions.unwrap().windows[0].open_on_startup);

    let value = with_permissions(surfaces_manifest(), &["ui.window.autostart"]);
    let manifest = parse(value).expect("ui.window.autostart without open_on_startup");
    assert!(!manifest.contributions.unwrap().windows[0].open_on_startup);

    let mut value = with_permissions(surfaces_manifest(), &["ui.window.autostart"]);
    value["contributions"]["windows"][0]["open_on_startup"] = json!(true);
    let manifest = parse(value).expect("autostart pair");
    assert!(manifest.contributions.unwrap().windows[0].open_on_startup);
}

#[test]
fn window_sizes_respect_chrome_floors_and_declared_range() {
    let mut value = surfaces_manifest();
    value["contributions"]["windows"][0]["size"] = json!({"width": 64, "height": 64});
    assert_eq!(
        rejected_field(value),
        "contributions.windows[].size (out of bounds)"
    );

    let mut value = surfaces_manifest();
    value["contributions"]["windows"][0]["chrome"] = json!("none");
    value["contributions"]["windows"][0]["size"] = json!({"width": 64, "height": 64});
    value["contributions"]["windows"][0]["min_size"] = json!({"width": 64, "height": 64});
    assert!(parse(value).is_ok());

    let mut value = surfaces_manifest();
    value["contributions"]["windows"][0]["size"] = json!({"width": 3841, "height": 360});
    assert_eq!(
        rejected_field(value),
        "contributions.windows[].size (out of bounds)"
    );

    let mut value = surfaces_manifest();
    value["contributions"]["windows"][0]["min_size"] = json!({"width": 500, "height": 160});
    assert_eq!(
        rejected_field(value),
        "contributions.windows[].size (min_size <= size <= max_size)"
    );

    let mut value = surfaces_manifest();
    value["contributions"]["windows"][0]["max_size"] = json!({"width": 640, "height": 480});
    value["contributions"]["windows"][0]["layouts"] = json!([
        {"id": "wide", "size": {"width": 800, "height": 200}, "anchor": "center"}
    ]);
    assert_eq!(
        rejected_field(value),
        "contributions.windows[].layouts[].size"
    );
}

#[test]
fn window_permission_constants_are_workspace_scoped() {
    use super::super::registry_permissions::{
        is_workspace_scoped_permission, PERMISSION_UI_WINDOW_POSITION, WINDOW_PERMISSIONS,
    };
    assert_eq!(PERMISSION_UI_WINDOW_POSITION, "ui.window.position");
    assert_eq!(WINDOW_PERMISSIONS.len(), 8);
    assert!(WINDOW_PERMISSIONS
        .iter()
        .all(|permission| is_workspace_scoped_permission(permission)));
}
