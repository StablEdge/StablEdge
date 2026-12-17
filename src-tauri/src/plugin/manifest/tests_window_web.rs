//! 网页窗口（`windows[].content`）的安装校验与签名字节。

use super::*;
use serde_json::json;

const DOCS_URL: &str = "https://docs.example.com/guide";
const DOCS_ORIGIN: &str = "https://docs.example.com";

fn with_permissions(mut value: serde_json::Value, extra: &[&str]) -> serde_json::Value {
    let permissions = value["requested_permissions"].as_array_mut().unwrap();
    for permission in extra {
        permissions.push(json!({"permission": permission, "worker": "host", "optional": true}));
    }
    value
}

fn web_window() -> serde_json::Value {
    json!({
        "id": "docs",
        "title": "文档",
        "workspace": "workspace",
        "chrome": "system",
        "size": {"width": 960, "height": 720},
        "content": {
            "kind": "web_allowlist",
            "url": DOCS_URL,
            "allowed_origins": [DOCS_ORIGIN]
        }
    })
}

fn web_manifest() -> serde_json::Value {
    let mut value = with_permissions(super::tests::v3_manifest(), &["ui.window", "ui.window.web"]);
    value["contributions"]
        .as_object_mut()
        .unwrap()
        .insert("windows".into(), json!([web_window()]));
    value
}

fn parse(value: serde_json::Value) -> Result<PluginManifest, ManifestError> {
    PluginManifest::parse(&serde_json::to_vec(&value).unwrap())
}

fn rejected_field(value: serde_json::Value) -> &'static str {
    match parse(value) {
        Err(ManifestError::InvalidField(field)) => field,
        other => panic!("expected InvalidField, got {other:?}"),
    }
}

#[test]
fn allowlist_web_window_parses_with_anchor_workspace() {
    let manifest = parse(web_manifest()).expect("valid web window");
    let contributions = manifest.contributions.unwrap();
    let window = &contributions.windows[0];
    match window.content() {
        PluginWindowContent::Web {
            anchor_workspace,
            web,
        } => {
            assert_eq!(anchor_workspace, "workspace");
            assert_eq!(web.kind, PluginWindowWebKind::WebAllowlist);
            assert_eq!(web.allowed_origins, vec![DOCS_ORIGIN.to_string()]);
        }
        other => panic!("expected web content, got {other:?}"),
    }
    assert_eq!(window.content().anchor_workspace(), "workspace");
}

#[test]
fn web_window_requires_explicit_system_chrome() {
    let mut value = web_manifest();
    value["contributions"]["windows"][0]
        .as_object_mut()
        .unwrap()
        .remove("chrome");
    let field = rejected_field(value);
    assert!(field.contains(r#"chrome: "system""#), "{field}");
    for chrome in ["app", "none"] {
        let mut value = web_manifest();
        value["contributions"]["windows"][0]["chrome"] = json!(chrome);
        assert!(rejected_field(value).starts_with("contributions.windows[].chrome"));
    }
}

#[test]
fn web_window_excludes_topmost_and_transparency() {
    let mut value = with_permissions(web_manifest(), &["ui.window.always_on_top"]);
    value["contributions"]["windows"][0]["always_on_top"] = json!(true);
    assert!(rejected_field(value).starts_with("contributions.windows[].always_on_top"));
}

#[test]
fn web_allowlist_requires_its_permission_and_vice_versa() {
    let mut value = web_manifest();
    value["requested_permissions"]
        .as_array_mut()
        .unwrap()
        .retain(|request| request["permission"] != "ui.window.web");
    assert!(rejected_field(value).starts_with("contributions.windows[].content"));

    let mut value = web_manifest();
    value["contributions"]["windows"][0]
        .as_object_mut()
        .unwrap()
        .remove("content");
    assert!(rejected_field(value).starts_with("requested_permissions (ui.window.web"));
}

#[test]
fn allowed_origins_reject_wildcards_paths_public_suffixes_and_private_hosts() {
    for origin in [
        "https://*.example.com",
        "https://docs.example.com/path",
        "http://docs.example.com",
        "https://Docs.Example.com",
        "https://docs.example.com:443",
        "https://co.uk",
        "https://github.io",
        "https://localhost",
        "https://192.168.1.10",
    ] {
        let mut value = web_manifest();
        value["contributions"]["windows"][0]["content"]["allowed_origins"] =
            json!([DOCS_ORIGIN, origin]);
        assert!(
            rejected_field(value).starts_with("contributions.windows[].content.allowed_origins"),
            "{origin}"
        );
    }
    let mut value = web_manifest();
    value["contributions"]["windows"][0]["content"]["allowed_origins"] = json!([]);
    assert!(rejected_field(value).starts_with("contributions.windows[].content.allowed_origins"));
}

#[test]
fn start_url_must_be_public_https_inside_the_allowlist() {
    for url in [
        "http://docs.example.com/",
        "https://other.example.com/",
        "file:///C:/index.html",
        "stabledge://plugin/index.html",
    ] {
        let mut value = web_manifest();
        value["contributions"]["windows"][0]["content"]["url"] = json!(url);
        assert!(
            rejected_field(value).starts_with("contributions.windows[].content.url"),
            "{url}"
        );
    }
}

#[test]
fn unknown_content_fields_and_kinds_are_rejected() {
    let mut value = web_manifest();
    value["contributions"]["windows"][0]["content"]["script"] = json!("x.js");
    assert!(parse(value).is_err());
    let mut value = web_manifest();
    value["contributions"]["windows"][0]["content"]["kind"] = json!("workspace");
    assert!(parse(value).is_err());
}

#[test]
fn web_window_anchor_workspace_must_exist() {
    let mut value = web_manifest();
    value["contributions"]["windows"][0]["workspace"] = json!("missing");
    assert_eq!(rejected_field(value), "contributions.windows[].workspace");
}

fn web_any_manifest() -> serde_json::Value {
    let mut value = with_permissions(
        super::tests::v3_manifest(),
        &["ui.window", "ui.window.web_any"],
    );
    let mut window = web_window();
    window["content"] = json!({"kind": "web_any", "url": "https://news.example.org/"});
    value["contributions"]
        .as_object_mut()
        .unwrap()
        .insert("windows".into(), json!([window]));
    value
}

#[test]
fn web_any_window_parses_and_requires_its_permission() {
    let manifest = parse(web_any_manifest()).expect("valid web_any window");
    let window = &manifest.contributions.unwrap().windows[0];
    assert_eq!(
        window.content.as_ref().unwrap().kind,
        PluginWindowWebKind::WebAny
    );

    let mut value = web_any_manifest();
    value["requested_permissions"]
        .as_array_mut()
        .unwrap()
        .retain(|request| request["permission"] != "ui.window.web_any");
    assert!(rejected_field(value).contains("ui.window.web_any"));

    let mut value = web_any_manifest();
    value["contributions"]["windows"][0]
        .as_object_mut()
        .unwrap()
        .remove("content");
    assert!(rejected_field(value).starts_with("requested_permissions (ui.window.web_any"));
}

#[test]
fn web_any_excludes_custom_position_and_allowlist() {
    let value = with_permissions(web_any_manifest(), &["ui.window.position"]);
    assert!(rejected_field(value).contains("ui.window.position"));

    let mut value = web_any_manifest();
    value["contributions"]["windows"][0]["content"]["allowed_origins"] = json!([DOCS_ORIGIN]);
    assert!(rejected_field(value).starts_with("contributions.windows[].content.allowed_origins"));

    for url in ["http://news.example.org/", "https://127.0.0.1/"] {
        let mut value = web_any_manifest();
        value["contributions"]["windows"][0]["content"]["url"] = json!(url);
        assert!(
            rejected_field(value).starts_with("contributions.windows[].content.url"),
            "{url}"
        );
    }
}

/// 旧包（无 content）签名字节不变；带 content 的窗口按声明原样进入签名字节。
#[test]
fn content_is_absent_from_signed_bytes_unless_declared() {
    let plain: PluginWindowContribution = serde_json::from_value(json!({
        "id": "float",
        "title": "t",
        "workspace": "main",
        "size": {"width": 200, "height": 200}
    }))
    .unwrap();
    let serialized = serde_json::to_value(&plain).unwrap();
    assert!(serialized.get("content").is_none());

    let mut web = web_window();
    web["workspace"] = json!("main");
    let window: PluginWindowContribution = serde_json::from_value(web).unwrap();
    let serialized = serde_json::to_value(&window).unwrap();
    assert_eq!(
        serialized["content"],
        json!({"kind": "web_allowlist", "url": DOCS_URL, "allowed_origins": [DOCS_ORIGIN]})
    );
}
