use super::*;
use crate::plugin::manifest::PluginWindowContribution;
use crate::plugin::window::spec::{self, PlatformCaps, WindowGrants};

const ALL_CAPS: PlatformCaps = PlatformCaps {
    transparency: true,
    rounded_corners: true,
};
const ALL_GRANTS: WindowGrants = WindowGrants {
    always_on_top: true,
    hide_taskbar: true,
    transparent: true,
    position: true,
};

fn declared(chrome: &str) -> PluginWindowContribution {
    serde_json::from_value(serde_json::json!({
        "id": "pet",
        "title": "小伙伴",
        "workspace": "main",
        "chrome": chrome,
        "always_on_top": true,
        "transparent": chrome == "none",
        "shadow": false,
        "size": { "width": 160, "height": 180 }
    }))
    .expect("window fixture")
}

fn params(chrome: &str, grants: WindowGrants) -> BuildParams {
    let spec = spec::resolve(&declared(chrome), "Pet", grants, ALL_CAPS);
    build_params(&spec, true, false)
}

#[test]
fn granted_transparent_frameless_window_is_fully_transparent_and_hidden() {
    let params = params("none", ALL_GRANTS);
    assert!(params.transparent);
    assert!(!params.visible);
    assert!(!params.backdrop);
    assert!(!params.decorations);
    assert!(!params.shadow);
    assert!(!params.rounded_corners);
    assert_eq!(params.webview_background, Some(Color(0, 0, 0, 0)));
}

#[test]
fn ungranted_frameless_window_degrades_to_opaque_rounded_without_backdrop() {
    let params = params("none", WindowGrants::default());
    assert!(!params.transparent);
    assert!(!params.visible);
    assert!(!params.backdrop);
    assert!(params.rounded_corners);
    assert_eq!(params.webview_background, None);
}

#[test]
fn app_chrome_keeps_its_backdrop_and_starts_hidden() {
    let params = params("app", ALL_GRANTS);
    assert!(params.backdrop);
    assert!(!params.visible);
    assert_eq!(params.webview_background, None);
}

#[test]
fn yielded_topmost_is_not_applied_at_build_time() {
    let spec = spec::resolve(&declared("none"), "Pet", ALL_GRANTS, ALL_CAPS);
    assert!(build_params(&spec, false, false).always_on_top);
    assert!(!build_params(&spec, false, true).always_on_top);
    assert!(!build_params(&spec, false, false).focused);
}
