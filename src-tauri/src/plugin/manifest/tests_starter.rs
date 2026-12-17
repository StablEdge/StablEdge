//! 新对话示例卡（`starter_cards` / `starter_provider` / i18n 卡片文字）的清单校验。

use super::tests::v3_manifest;
use super::tests_surfaces::{parse, rejected_field};
use super::*;
use serde_json::json;

const IMAGE: &str = "payload/resources/starter.webp";

fn with_cards(cards: serde_json::Value) -> serde_json::Value {
    let mut value = v3_manifest();
    value["files"][IMAGE] = "e".repeat(64).into();
    value["contributions"]["starter_cards"] = cards;
    value
}

fn card(extra: serde_json::Value) -> serde_json::Value {
    let mut card = json!({"id": "today", "label": "今天的待办"});
    for (key, item) in extra.as_object().unwrap() {
        card[key] = item.clone();
    }
    card
}

#[test]
fn static_cards_with_all_background_kinds_validate() {
    let value = with_cards(json!([
        card(json!({"background": {"light": {"image": IMAGE}, "position": "top"}})),
        card(json!({
            "id": "send",
            "action": "send",
            "prompt": "帮我整理今天的待办\n按优先级排",
            "priority": 10,
            "background": {
                "light": {"gradient": {"angle": 135, "stops": ["#FFE8D6", "#FFD1B3"]}},
                "dark": {"color": "#2A1F1A"}
            }
        })),
        card(json!({
            "id": "resume",
            "action": "invoke",
            "worker": "main",
            "method": "starter.open_last"
        })),
    ]));
    let manifest = parse(value).expect("valid starter cards");
    let cards = &manifest.contributions.unwrap().starter_cards;
    assert_eq!(cards.len(), 3);
    assert_eq!(cards[0].action_or_default(), PluginStarterAction::Fill);
    assert!(cards[0].has_background_image());
    assert_eq!(cards[2].action_or_default(), PluginStarterAction::Invoke);
}

#[test]
fn defaults_are_not_serialized_into_signing_bytes() {
    let manifest = parse(with_cards(json!([card(json!({}))]))).unwrap();
    let serialized = serde_json::to_value(manifest.contributions.unwrap()).unwrap();
    assert_eq!(
        serialized["starter_cards"],
        json!([{"id": "today", "label": "今天的待办"}])
    );
    assert!(serialized.get("starter_provider").is_none());
}

#[test]
fn rejects_more_than_three_cards_and_duplicate_ids() {
    let four: Vec<_> = (0..4)
        .map(|index| card(json!({"id": format!("card-{index}")})))
        .collect();
    assert_eq!(
        rejected_field(with_cards(json!(four))),
        "contributions.starter_cards"
    );
    assert_eq!(
        rejected_field(with_cards(json!([card(json!({})), card(json!({}))]))),
        "contributions.starter_cards"
    );
}

#[test]
fn rejects_bad_text_and_action_fields() {
    let cases = [
        json!({"label": ""}),
        json!({"label": "一".repeat(41)}),
        json!({"label": "两行\n标题"}),
        json!({"prompt": "x".repeat(2001)}),
        json!({"priority": 101}),
        json!({"action": "invoke", "worker": "main"}),
        json!({"action": "invoke", "worker": "missing", "method": "starter.open"}),
        json!({"action": "invoke", "worker": "main", "method": "topbar.open"}),
        json!({"action": "fill", "worker": "main", "method": "starter.open"}),
    ];
    for extra in cases {
        assert_eq!(
            rejected_field(with_cards(json!([card(extra.clone())]))),
            "contributions.starter_cards",
            "{extra}"
        );
    }
}

#[test]
fn rejects_backgrounds_outside_the_rules() {
    let cases = [
        json!({"image": "https://example.com/a.png"}),
        json!({"image": "data:image/png;base64,AAAA"}),
        json!({"image": "payload/../outside.png"}),
        json!({"image": "payload/resources/missing.png"}),
        json!({"image": "payload\\resources\\starter.webp"}),
        json!({"color": "red"}),
        json!({"color": "#FFF"}),
        json!({"gradient": {"angle": 360, "stops": ["#000000", "#FFFFFF"]}}),
        json!({"gradient": {"angle": 0, "stops": ["#000000"]}}),
        json!({"gradient": {"angle": 0, "stops": ["#000000", "#111111", "#222222", "#333333"]}}),
    ];
    for layer in cases {
        assert_eq!(
            rejected_field(with_cards(json!([card(
                json!({"background": {"light": layer.clone()}})
            )]))),
            "contributions.starter_cards.background",
            "{layer}"
        );
    }
}

#[test]
fn background_layer_must_have_exactly_one_kind() {
    for layer in [
        json!({}),
        json!({"color": "#000000", "image": IMAGE}),
        json!({"css": "url(x)"}),
    ] {
        assert!(
            parse(with_cards(json!([card(
                json!({"background": {"light": layer.clone()}})
            )])))
            .is_err(),
            "{layer}"
        );
    }
}

#[test]
fn svg_and_gif_paths_are_rejected_by_extension() {
    for path in ["payload/resources/a.svg", "payload/resources/a.gif"] {
        let mut value = with_cards(json!([card(
            json!({"background": {"light": {"image": path}}})
        )]));
        value["files"][path] = "f".repeat(64).into();
        assert_eq!(
            rejected_field(value),
            "contributions.starter_cards.background",
            "{path}"
        );
    }
}

#[test]
fn provider_needs_declared_worker_starter_method_and_minimum_interval() {
    let provider = |value: serde_json::Value| {
        let mut manifest = v3_manifest();
        manifest["contributions"]["starter_provider"] = value;
        manifest
    };
    assert!(parse(provider(
        json!({"worker": "main", "method": "starter.list"})
    ))
    .is_ok());
    for bad in [
        json!({"worker": "missing", "method": "starter.list"}),
        json!({"worker": "main", "method": "list"}),
        json!({"worker": "main", "method": "starter.list", "refresh_seconds": 299}),
    ] {
        assert_eq!(
            rejected_field(provider(bad.clone())),
            "contributions.starter_provider",
            "{bad}"
        );
    }
}

#[test]
fn starter_only_plugin_without_files_is_accepted() {
    let mut value = v3_manifest();
    value["contributions"] = json!({"starter_cards": [card(json!({}))]});
    value["workers"] = json!([]);
    value["requested_permissions"] = json!([]);
    value["required_services"] = json!([]);
    value["files"] = json!({});
    assert!(parse(value).is_ok());
}

#[test]
fn i18n_may_only_translate_declared_cards() {
    let i18n = |cards: serde_json::Value| {
        let mut value = with_cards(json!([card(json!({}))]));
        value["i18n"] = json!({
            // 既有 i18n 规则：default_locale 必须在 languages 里，且每种语言都要给 v3_manifest 那个工作区的标题。
            "default_locale": "en-US",
            "languages": [{
                "locale": "en-US",
                "label": "English",
                "display_name": "Notes",
                "workspaces": {"workspace": {"title": "Workspace"}},
                "starter_cards": cards
            }]
        });
        value
    };
    assert!(parse(i18n(json!({"today": {"label": "Today's todos"}}))).is_ok());
    for bad in [
        json!({"missing": {"label": "Missing"}}),
        json!({"today": {"label": ""}}),
    ] {
        assert!(
            matches!(parse(i18n(bad.clone())), Err(ManifestError::I18nInvalid(_))),
            "{bad}"
        );
    }
}
