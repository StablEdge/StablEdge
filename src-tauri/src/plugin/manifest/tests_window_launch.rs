//! `contributions.windows[].launch`：默认值、签名字节与三条校验规则（正例 + 反例）。
//! 共用夹具在 `tests_surfaces.rs`。

use super::tests_surfaces::{parse, rejected_field, surfaces_manifest};
use super::validate_v3_window_launch::{
    LAUNCH_DUPLICATE_FIELD, LAUNCH_SINGLE_INSTANCE_FIELD, LAUNCH_WINDOW_PANEL_CONFLICT_FIELD,
};
use super::*;
use serde_json::json;

fn second_window(id: &str) -> serde_json::Value {
    json!({
        "id": id,
        "title": "第二个窗口",
        "workspace": "workspace",
        "size": {"width": 480, "height": 360}
    })
}

#[test]
fn launch_defaults_to_workspace_and_is_not_serialized() {
    let manifest = parse(surfaces_manifest()).expect("default launch");
    let windows = &manifest.contributions.as_ref().unwrap().windows;
    assert_eq!(windows[0].launch, PluginWindowLaunch::Workspace);
    let serialized = serde_json::to_value(windows).unwrap();
    assert!(
        serialized[0].get("launch").is_none(),
        "默认 launch 不能进入签名字节：{serialized}"
    );
}

#[test]
fn explicit_workspace_launch_keeps_legacy_signed_bytes() {
    let legacy = parse(surfaces_manifest()).unwrap();
    let mut value = surfaces_manifest();
    value["contributions"]["windows"][0]["launch"] = json!("workspace");
    let explicit = parse(value).unwrap();
    assert_eq!(
        serde_jcs::to_vec(&serde_json::to_value(&explicit.contributions).unwrap()).unwrap(),
        serde_jcs::to_vec(&serde_json::to_value(&legacy.contributions).unwrap()).unwrap()
    );
}

#[test]
fn launch_window_is_parsed_and_serialized() {
    let mut value = surfaces_manifest();
    value["contributions"]["windows"][0]["launch"] = json!("window");
    let manifest = parse(value).expect("launch window");
    let window = &manifest.contributions.as_ref().unwrap().windows[0];
    assert_eq!(window.launch, PluginWindowLaunch::Window);
    assert_eq!(
        serde_json::to_value(window).unwrap()["launch"],
        json!("window")
    );
}

#[test]
fn launch_panel_is_parsed_and_serialized() {
    let mut value = surfaces_manifest();
    value["contributions"]["windows"][0]["launch"] = json!("panel");
    let manifest = parse(value).expect("launch panel");
    let window = &manifest.contributions.as_ref().unwrap().windows[0];
    assert_eq!(window.launch, PluginWindowLaunch::Panel);
    assert_eq!(
        serde_json::to_value(window).unwrap()["launch"],
        json!("panel"),
        "panel 不是默认值，必须进签名字节"
    );
}

#[test]
fn unknown_launch_value_is_rejected() {
    let mut value = surfaces_manifest();
    value["contributions"]["windows"][0]["launch"] = json!("sidebar");
    assert!(parse(value).is_err());
}

#[test]
fn launch_window_requires_single_instance() {
    let mut value = surfaces_manifest();
    value["contributions"]["windows"][0]["launch"] = json!("window");
    value["contributions"]["windows"][0]["single_instance"] = json!(false);
    assert_eq!(rejected_field(value), LAUNCH_SINGLE_INSTANCE_FIELD);

    let mut value = surfaces_manifest();
    value["contributions"]["windows"][0]["launch"] = json!("window");
    value["contributions"]["windows"][0]["single_instance"] = json!(true);
    assert!(parse(value).is_ok());

    // 非 launch 窗口仍可多开。
    let mut value = surfaces_manifest();
    value["contributions"]["windows"][0]["single_instance"] = json!(false);
    assert!(parse(value).is_ok());
}

#[test]
fn only_one_launch_window_per_workspace() {
    let mut value = surfaces_manifest();
    let mut extra = second_window("extra");
    extra["launch"] = json!("window");
    value["contributions"]["windows"][0]["launch"] = json!("window");
    value["contributions"]["windows"]
        .as_array_mut()
        .unwrap()
        .push(extra);
    assert_eq!(rejected_field(value), LAUNCH_DUPLICATE_FIELD);

    // 同一 workspace 一个 launch=window、其余默认：允许。
    let mut value = surfaces_manifest();
    value["contributions"]["windows"][0]["launch"] = json!("window");
    value["contributions"]["windows"]
        .as_array_mut()
        .unwrap()
        .push(second_window("extra"));
    assert!(parse(value).is_ok());
}

#[test]
fn panel_allows_multiple_windows_without_single_instance() {
    let mut value = surfaces_manifest();
    let mut extra = second_window("extra");
    extra["launch"] = json!("panel");
    extra["single_instance"] = json!(false);
    value["contributions"]["windows"][0]["launch"] = json!("panel");
    value["contributions"]["windows"]
        .as_array_mut()
        .unwrap()
        .push(extra);
    assert!(parse(value).is_ok());
}

#[test]
fn window_and_panel_cannot_share_a_workspace() {
    // 顺序无关：window 在前或 panel 在前都拒绝。
    for (first, second) in [("window", "panel"), ("panel", "window")] {
        let mut value = surfaces_manifest();
        let mut extra = second_window("extra");
        extra["launch"] = json!(second);
        value["contributions"]["windows"][0]["launch"] = json!(first);
        value["contributions"]["windows"]
            .as_array_mut()
            .unwrap()
            .push(extra);
        assert_eq!(rejected_field(value), LAUNCH_WINDOW_PANEL_CONFLICT_FIELD);
    }
}

#[test]
fn window_and_panel_on_different_workspaces_are_allowed() {
    let mut value = surfaces_manifest();
    let mut second_workspace = value["contributions"]["workspaces"][0].clone();
    second_workspace["id"] = json!("second");
    value["contributions"]["workspaces"]
        .as_array_mut()
        .unwrap()
        .push(second_workspace);
    let mut extra = second_window("extra");
    extra["workspace"] = json!("second");
    extra["launch"] = json!("panel");
    value["contributions"]["windows"][0]["launch"] = json!("window");
    value["contributions"]["windows"]
        .as_array_mut()
        .unwrap()
        .push(extra);
    let manifest = parse(value).expect("window and panel on different workspaces");
    let windows = &manifest.contributions.as_ref().unwrap().windows;
    assert_eq!(windows[0].launch, PluginWindowLaunch::Window);
    assert_eq!(windows[1].launch, PluginWindowLaunch::Panel);
}
