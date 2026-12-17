//! 示例卡「查看」浮层（`starter_cards[].view` / i18n `view_label`）的清单校验。

use super::limits::{
    MAX_STARTER_VIEW_LABEL_CHARS, MAX_STARTER_VIEW_REF_BYTES, STARTER_VIEW_DEFAULT_HEIGHT,
    STARTER_VIEW_DEFAULT_WIDTH, STARTER_VIEW_MAX_HEIGHT, STARTER_VIEW_MAX_WIDTH,
    STARTER_VIEW_MIN_HEIGHT, STARTER_VIEW_MIN_WIDTH,
};
use super::tests::v3_manifest;
use super::tests_surfaces::{parse, rejected_field};
use super::*;
use serde_json::json;

const ICON: &str = "payload/resources/view.png";
/// `v3_manifest` 声明的 workspace。
const WORKSPACE: &str = "workspace";
const FIELD_VIEW: &str = "contributions.starter_cards.view";

fn with_view(view: serde_json::Value) -> serde_json::Value {
    let mut value = v3_manifest();
    value["files"][ICON] = "e".repeat(64).into();
    value["contributions"]["starter_cards"] =
        json!([{"id": "today", "label": "Today", "view": view}]);
    value
}

fn view(extra: serde_json::Value) -> serde_json::Value {
    let mut view = json!({"workspace": WORKSPACE});
    for (key, item) in extra.as_object().unwrap() {
        view[key] = item.clone();
    }
    view
}

#[test]
fn full_view_validates_and_keeps_ref_name() {
    let manifest = parse(with_view(view(json!({
        "label": "查看",
        "icon": ICON,
        "ref": "doc-42",
        "size": {"width": STARTER_VIEW_MAX_WIDTH, "height": STARTER_VIEW_MIN_HEIGHT}
    }))))
    .expect("valid view");
    let card = &manifest.contributions.unwrap().starter_cards[0];
    let parsed = card.view.as_ref().unwrap();
    assert_eq!(parsed.workspace, WORKSPACE);
    assert_eq!(parsed.reference.as_deref(), Some("doc-42"));
    assert_eq!(parsed.size_or_default().width, STARTER_VIEW_MAX_WIDTH);
}

#[test]
fn minimal_view_serializes_without_optional_fields() {
    let manifest = parse(with_view(view(json!({})))).expect("valid view");
    let serialized = serde_json::to_value(manifest.contributions.unwrap()).unwrap();
    assert_eq!(
        serialized["starter_cards"][0]["view"],
        json!({"workspace": WORKSPACE})
    );
    let card = serde_json::from_value::<PluginStarterCardContribution>(
        serialized["starter_cards"][0].clone(),
    )
    .unwrap();
    let size = card.view.unwrap().size_or_default();
    assert_eq!(
        (size.width, size.height),
        (STARTER_VIEW_DEFAULT_WIDTH, STARTER_VIEW_DEFAULT_HEIGHT)
    );
}

#[test]
fn rejects_views_outside_the_rules() {
    let cases = [
        json!({"workspace": "missing"}),
        view(json!({"label": "  "})),
        view(json!({"label": "一".repeat(MAX_STARTER_VIEW_LABEL_CHARS + 1)})),
        view(json!({"label": "两行\n文字"})),
        view(json!({"icon": "payload/resources/missing.png"})),
        view(json!({"icon": "https://example.com/a.png"})),
        view(json!({"icon": "payload/../outside.png"})),
        view(json!({"ref": "x".repeat(MAX_STARTER_VIEW_REF_BYTES + 1)})),
        view(json!({"ref": "a\u{0007}b"})),
        view(json!({"size": {"width": STARTER_VIEW_MIN_WIDTH - 1, "height": 400}})),
        view(json!({"size": {"width": STARTER_VIEW_MAX_WIDTH + 1, "height": 400}})),
        view(json!({"size": {"width": 400, "height": STARTER_VIEW_MIN_HEIGHT - 1}})),
        view(json!({"size": {"width": 400, "height": STARTER_VIEW_MAX_HEIGHT + 1}})),
    ];
    for case in cases {
        assert_eq!(
            rejected_field(with_view(case.clone())),
            FIELD_VIEW,
            "{case}"
        );
    }
}

#[test]
fn label_limit_counts_characters_and_ref_limit_counts_bytes() {
    let label = "一".repeat(MAX_STARTER_VIEW_LABEL_CHARS);
    assert!(parse(with_view(view(json!({"label": label})))).is_ok());
    // 多字节字符按字节计：86 个「一」是 258 字节，超过 256。
    let wide_ref = "一".repeat(MAX_STARTER_VIEW_REF_BYTES / 3 + 1);
    assert_eq!(
        rejected_field(with_view(view(json!({"ref": wide_ref})))),
        FIELD_VIEW
    );
}

#[test]
fn unknown_view_fields_and_missing_workspace_fail_to_parse() {
    for bad in [
        view(json!({"url": "https://example.com"})),
        json!({"label": "查看"}),
    ] {
        assert!(parse(with_view(bad.clone())).is_err(), "{bad}");
    }
}

#[test]
fn i18n_view_label_follows_the_same_limit() {
    let i18n = |text: serde_json::Value| {
        let mut value = with_view(view(json!({"label": "View"})));
        value["i18n"] = json!({
            "default_locale": "en-US",
            "languages": [{
                "locale": "en-US",
                "label": "English",
                "display_name": "Notes",
                "workspaces": {WORKSPACE: {"title": "Workspace"}},
                "starter_cards": {"today": text}
            }]
        });
        value
    };
    assert!(parse(i18n(json!({"label": "Today", "view_label": "Look"}))).is_ok());
    for bad in [
        json!({"label": "Today", "view_label": ""}),
        json!({"label": "Today", "view_label": "x".repeat(MAX_STARTER_VIEW_LABEL_CHARS + 1)}),
    ] {
        assert!(
            matches!(parse(i18n(bad.clone())), Err(ManifestError::I18nInvalid(_))),
            "{bad}"
        );
    }
}
